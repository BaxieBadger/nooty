// Supabase Edge Function: vega-kugle
//
// Kuglens vej til Vega. Tager imod talen, lader vega-command skrive den ned og udføre den og sender
// et kort svar til Kuglens skærm. Skal svaret læses højt, får vægskærmen (wall.html) besked om det.
//
// Kald (Authorization: Bearer <VEGA_KUGLE_NOEGLE>):
//   GET                         Svar: { ok }. Vækker funktionen, mens der bliver talt.
//   POST med WAV som indhold    Højst 60 sek. Headers, alle valgfrie:
//     X-Id: <id>                samme id to gange udføres kun én gang
//     X-Lyd: 1                  svaret skal læses højt
//     X-Sted: kontor | hjemme   hvilken vægskærm der skal læse op
//   Svar: { ok, heard, text, question, state } eller { ok: false, error, heard? }
//
// Kuglens nøgle kan kun bruges her. Vega kræver ejerens login, så funktionen henter selv ét, der
// udløber efter en time. Det forlader aldrig serveren. Deploy UDEN JWT-tjek. Se DEPLOY.md.

const MAX_BYTES = 2_600_000; // godt 60 sek. WAV i 16 kHz mono
const TIMEOUT_MS = 45_000;
const MAX_SCREEN = 280;      // så meget tekst er der plads til på Kuglen
const PLACES = ["kontor", "hjemme"];

// Kuglen har ikke brug for CORS. Det har testsiden, og nøglen kræves under alle omstændigheder.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-id, x-lyd, x-sted",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const send = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const fail = (status: number, error: string, more = {}) => send({ ok: false, error, ...more }, status);

type Reply = { intent?: string; title?: string; message?: string; question?: string; options?: unknown[]; deadline?: string; when?: string };
type Login = { token: string; owner: string; expires: number };

const env = (name: string) => Deno.env.get(name) || "";
const sha256 = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
async function keyMatches(given: string, expected: string) {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  return a.reduce((diff, x, i) => diff | (x ^ b[i]), 0) === 0;
}

// ── Ejerens login. Gemmes kun i hukommelsen, og sessionen lukkes med det samme igen ──
async function auth(path: string, method: string, bearer: string, apikey: string, body?: unknown) {
  const r = await fetch(`${env("SUPABASE_URL")}/auth/v1/${path}`, {
    method, signal: AbortSignal.timeout(10_000),
    headers: { apikey, "Content-Type": "application/json", ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`login ${path.split("?")[0]} ${r.status}`);
  return text ? JSON.parse(text) : {};
}
async function signIn(): Promise<Login> {
  const service = env("SUPABASE_SERVICE_ROLE_KEY"), anon = env("SUPABASE_ANON_KEY");
  const { users } = await auth("admin/users?per_page=2", "GET", service, service);
  if (users?.length !== 1 || !users[0].email) throw new Error("login: der skal være præcis én bruger");
  // Linket bliver ikke sendt til nogen. Det bruges kun her.
  const link = await auth("admin/generate_link", "POST", service, service, { type: "magiclink", email: users[0].email });
  const session = await auth("verify", "POST", "", anon, { type: "magiclink", token_hash: link.hashed_token });
  if (!session.access_token || session.user?.id !== users[0].id) throw new Error("login: intet svar");
  auth("logout?scope=local", "POST", session.access_token, anon, {}).catch(() => {});
  return { token: session.access_token, owner: users[0].id, expires: Date.now() + (session.expires_in || 3600) * 1000 };
}
let current: Promise<Login> | null = null;
async function login(): Promise<Login> {
  const known = await current?.catch(() => null);
  if (known && known.expires - Date.now() > 5 * 60_000) return known;
  const mine = current = signIn();
  mine.catch(() => { if (current === mine) current = null; });
  return mine;
}

type Answer = { text?: string; state?: string; reply?: Reply; error?: string; status?: number }; // status kun ved fejl
async function vega(token: string, body: unknown, deadline: AbortSignal): Promise<Answer> {
  const r = await fetch(`${env("SUPABASE_URL")}/functions/v1/vega-command`, {
    method: "POST", signal: deadline,
    headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await r.json().catch(() => null);
  if (!r.ok || !answer?.ok) return { error: String(answer?.error || "Vega svarer ikke lige nu. Prøv igen."), status: r.status };
  return answer;
}

// Kun et id, aldrig selve svaret. Vægskærmen henter svaret med sit eget login.
async function tellWall(l: Login, id: string, place: string) {
  const r = await fetch(`${env("SUPABASE_URL")}/realtime/v1/api/broadcast`, {
    method: "POST", signal: AbortSignal.timeout(5_000),
    headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${l.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ topic: `vega-kugle-${l.owner}`, event: "svar", payload: { id, place }, private: false }] }),
  });
  await r.body?.cancel();
  if (!r.ok) console.warn(`Besked til vægskærmen: ${r.status}`);
}

// ── Teksten til Kuglens skærm ──
const cut = (s: string, max: number) => s.length <= max ? s : s.slice(0, max - 1).replace(/\s+\S*$/, "") + "…";
function date(iso: string) {
  const d = new Date(iso + "T12:00:00Z");
  return isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat("da-DK", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(d);
}
function screenText(state: string | undefined, r: Reply | undefined) {
  if (!r) return state === "behandles" ? "Der var flere punkter. Se dem i Vega." : "Beskeden er gemt i Vega.";
  const next = r.options?.length ? "Vælg i Vega." : r.intent === "færdig" ? "Luk den i Vega." : "";
  const question = r.question && r.question !== r.message ? r.question : "";
  return [r.message, r.title && cut(r.title, 90), r.deadline && `Frist ${date(r.deadline)}`, r.when && cut(r.when, 60), question, next]
    .filter(Boolean).join("\n");
}

function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const key = env("VEGA_KUGLE_NOEGLE");
  if (key.length < 32) return fail(500, "Kuglens nøgle mangler i Supabase.");
  const given = (req.headers.get("authorization") || "").replace(/^bearer\s+/i, "");
  if (!(await keyMatches(given, key))) return fail(401, "Kuglens nøgle passer ikke.");
  if (req.method !== "GET" && req.method !== "POST") return fail(405, "Kun GET og POST");

  const signedIn = login();
  signedIn.catch((e) => console.error("vega-kugle:", e instanceof Error ? e.message : "ukendt"));
  const NO_LOGIN = "Kuglen kunne ikke logge ind i Vega. Prøv igen.";
  if (req.method === "GET") return await signedIn.then(() => send({ ok: true }), () => fail(503, NO_LOGIN));

  if (Number(req.headers.get("content-length")) > MAX_BYTES) return fail(413, "Optagelsen er for lang. Højst et minut ad gangen.");
  const wav = new Uint8Array(await req.arrayBuffer());
  if (wav.length > MAX_BYTES) return fail(413, "Optagelsen er for lang. Højst et minut ad gangen.");
  if (String.fromCharCode(...wav.subarray(0, 4)) !== "RIFF") return fail(400, "Der mangler lyd.");
  const id = req.headers.get("x-id") || "";
  const request_id = "kugle:" + (/^[\w-]{8,64}$/.test(id) ? id : crypto.randomUUID());
  const place = PLACES.find((p) => p === req.headers.get("x-sted")) || PLACES[0];

  let l: Login;
  try { l = await signedIn; } catch { return fail(503, NO_LOGIN); }
  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  let heard = "";
  try {
    const written = await vega(l.token, { audio: toBase64(wav) }, deadline);
    if (written.error || !written.text) return fail(written.status === 422 ? 422 : 502, written.error || "Jeg kunne ikke høre, hvad du sagde.");
    heard = written.text;
    // En lang besked kan vega-command ikke tage som én kommando
    if (heard.length > 1_000) return fail(413, "Beskeden er for lang til Kuglen. Brug Vega på telefonen.", { heard: cut(heard, MAX_SCREEN) });
    const done = await vega(l.token, { request_id, text: heard, spoken: true }, deadline);
    if (done.status) return fail(502, done.error!, { heard: cut(heard, MAX_SCREEN) });
    if (req.headers.get("x-lyd") === "1") {
      const told = tellWall(l, request_id, place).catch(() => console.warn("Vægskærmen fik ikke besked"));
      (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(told);
    }
    if (done.state === "fejlet") return fail(502, done.error || "Noget gik galt. Beskeden er gemt i Vega.", { heard: cut(heard, MAX_SCREEN) });
    return send({ ok: true, heard: cut(heard, MAX_SCREEN), text: cut(screenText(done.state, done.reply), MAX_SCREEN), question: !!done.reply?.question, state: done.state });
  } catch (e) {
    console.error("vega-kugle:", e instanceof Error ? e.name : "ukendt");
    return fail(504, "Vega svarede ikke i tide. Prøv igen.", heard ? { heard: cut(heard, MAX_SCREEN) } : {});
  }
});
