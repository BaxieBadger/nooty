// Supabase Edge Function: vega-voice
//
// Vegas stemme. Laver én kort tekst om til lyd. Lyden sendes videre, efterhånden som Gemini laver
// den, så Vega kan begynde at tale, før den er færdig. Intet gemmes.
//
// Kald:  { text }    Svar: rå lyd (24 kHz, mono, 16 bit), eller { ok: false, error }
//
// Adgang: brugerens Supabase-login, kontrolleret med er_ejer(). Se DEPLOY.md.

const MODEL = "gemini-3.8-flash-tts";
const VOICE = "Sulafat"; // valgt af Brian efter lytteprøven
const MAX_TEXT = 1_000; // et svar er højst 300 tegn, en opsamling højst 1.000
const FIRST_SOUND_MS = 15_000; // så længe ventes der på den første lyd
const TOTAL_MS = 120_000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const send = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const fail = (status: number, error: string) => send({ ok: false, error }, status);

// En fejl, hvis tekst må vises til brugeren
class UserError extends Error {}

async function isOwner(authorization: string, apikey: string) {
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/er_ejer`, {
    method: "POST",
    headers: { apikey, Authorization: authorization, "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) { await r.body?.cancel(); return false; }
  return (await r.json()) === true;
}

// Lyden fra Gemini, stykke for stykke
async function* speak(text: string, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw new UserError("Der mangler GEMINI_API_KEY i Supabase.");
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice: VOICE } } },
    }),
    signal,
  });
  if (!r.ok) {
    const detail = await r.text();
    console.warn(`Gemini ${r.status}`);
    if ([401, 403].includes(r.status) || detail.includes("API_KEY")) throw new UserError("Gemini afviste nøglen. Tjek GEMINI_API_KEY i Supabase.");
    if (r.status === 429) throw new UserError("Gemini har travlt, eller kvoten er brugt.");
    throw new UserError(`Gemini kunne ikke lave lyden (${r.status}).`);
  }
  let rest = "";
  for await (const piece of r.body!.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + piece).split("\n");
    rest = lines.pop()!;
    yield* sounds(lines);
  }
  yield* sounds([rest]);
}
function* sounds(lines: string[]) {
  for (const line of lines) {
    if (!line.startsWith("data:")) continue;
    for (const part of JSON.parse(line.slice(5))?.candidates?.[0]?.content?.parts ?? []) {
      if (part.inlineData?.data) yield Uint8Array.from(atob(part.inlineData.data), (c) => c.charCodeAt(0));
    }
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail(405, "Kun POST");
  const authorization = req.headers.get("authorization") || "";
  const apikey = req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "";
  try {
    if (!/^bearer .+/i.test(authorization) || !(await isOwner(authorization, apikey))) return fail(401, "Du er ikke logget ind.");
  } catch { return fail(503, "Databasen svarer ikke lige nu."); }

  let text = "";
  try { text = String((await req.json())?.text ?? "").trim(); } catch { return fail(400, "Ugyldigt kald."); }
  if (!text) return fail(400, "Der mangler tekst.");
  if (text.length > MAX_TEXT) return fail(413, "Teksten er for lang til at blive læst op.");

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), FIRST_SOUND_MS);
  const audio = speak(text, AbortSignal.any([stop.signal, req.signal, AbortSignal.timeout(TOTAL_MS)]));
  try {
    // Den første lyd afventes, så en fejl kan sendes som en fejl
    const first = await audio.next();
    if (first.done) throw new UserError("Gemini sendte ingen lyd.");
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(first.value); },
      async pull(c) {
        const next = await audio.next();
        if (next.done) c.close(); else c.enqueue(next.value);
      },
      cancel() { stop.abort(); },
    });
    return new Response(body, { headers: { ...CORS, "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof UserError) return fail(502, e.message);
    console.error("vega-voice:", e instanceof Error ? e.name : "ukendt");
    return fail(502, stop.signal.aborted ? "Gemini svarede ikke i tide." : "Noget gik galt med lyden.");
  } finally { clearTimeout(timer); }
});
