// Supabase Edge Function: kugle-tasks
//
// Kun læsning. Giver Kuglen (ESP32) et lille overblik over Nootys åbne opgaver til
// Hvile-skærmen og Opgaver-visningen (firmware-spec afsnit 9).
//
//   GET /functions/v1/kugle-tasks
//   Authorization: Bearer <KUGLE_API_KEY>      (samme nøgle som voice-process)
//
// Svar:
//   { generated_at, open_tasks, due_week, due_today,
//     categories: [ { id, name, open_count,
//       tasks: [ { id, title, deadline, due, subtasks_done, subtasks_total,
//                  desc, subtasks: [ { title, done } ] } ] } ] }
//
// - Kategorier = Nootys opgavetyper i samme rækkefølge som i index.html, plus "Indbakke"
//   for opgaver uden type (kun hvis der er nogen). Højst 8 kategorier.
// - Kun hovedopgaver tælles som opgaver. Delopgaver indgår som subtasks_done/total.
// - Højst 30 opgaver pr. kategori, mest presserende først: overskredet, tidligste frist,
//   uden frist efter prioritet, ellers ældste først. Kuglen kan rulle gennem dem (2026-12-17).
// - desc (Nootys beskrivelse) afkortes til 300 tegn, og højst 8 delopgaver sendes med titel
//   (højst 80 tegn) og done, ældste først. Til detaljevisningen på Kuglen.
// - due og due_week beregnes i Europe/Copenhagen. due_week = frist fra i dag t.o.m. søndag.
// - id'er sendes som tekst, fordi Nootys 16-cifrede id'er ikke kan rummes i et 32-bit tal.
//
// Deploy UDEN JWT-tjek: supabase functions deploy kugle-tasks --no-verify-jwt
// Funktionen skriver aldrig i databasen.

// Kopi af OPGAVE_TYPES i index.html (samme liste som i voice-process). Ret alle steder,
// hvis der kommer nye typer.
const OPGAVE_TYPES = [
  { id: "vaeresteds", navn: "Værestedsavisen" },
  { id: "projekt", navn: "Projekt" },
  { id: "aktivitet", navn: "Aktivitet" },
  { id: "kommunikation", navn: "Kommunikation" },
  { id: "andet", navn: "Andet" },
];
const INBOX = { id: "indbakke", navn: "Indbakke" };
const MAX_CATEGORIES = 8;
const TASKS_PER_CATEGORY = 30;
const DESC_MAX = 300;
const SUBTASKS_MAX = 8;
const SUBTASK_TITLE_MAX = 80;
const cut = (s: unknown, n: number) => {
  const t = typeof s === "string" ? s.trim() : "";
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};
const send = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
const fail = (status: number, error: string) => send({ ok: false, error }, status);

async function sha256(s: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
async function keyMatches(given: string, expected: string) {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// NOOTY_URL / NOOTY_SERVICE_KEY bruges kun ved lokal test mod det rigtige projekt.
async function dbGet(path: string) {
  const url = Deno.env.get("NOOTY_URL") || Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("NOOTY_SERVICE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Database-URL/nøgle mangler");
  const headers: Record<string, string> = { apikey: key };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;
  const r = await fetch(`${url}/rest/v1/${path}`, { headers, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`DB ${r.status} på ${path.split("?")[0]}`);
  return await r.json();
}

// deno-lint-ignore no-explicit-any
type Task = Record<string, any> & { id: number };
function parseData(row: { id: number; data: unknown }): Task | null {
  let d = row.data;
  if (typeof d === "string") { try { d = JSON.parse(d); } catch { return null; } }
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  return { ...(d as Task), id: row.id };
}

// ── Datoer i Europe/Copenhagen ──
const TZ = "Europe/Copenhagen";
const isoDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
function addDays(iso: string, n: number) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function localTimestamp(now: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const offset = String(parts.timeZoneName).replace("GMT", "") || "+00:00";
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${offset}`;
}
const validDeadline = (s: unknown) =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;

const PRIO_RANK: Record<string, number> = { high: 0, mid: 1, low: 2 };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "GET") return fail(405, "Kun GET");

  const expected = Deno.env.get("KUGLE_API_KEY");
  if (!expected) { console.error("KUGLE_API_KEY er ikke sat"); return fail(500, "Serveren mangler opsætning"); }
  const auth = req.headers.get("authorization") || "";
  const given = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!given || !(await keyMatches(given, expected))) return fail(401, "Nøgle afvist");

  let all: Task[];
  let deleted: Set<string>;
  try {
    const [rows, sys] = await Promise.all([
      dbGet("projects?select=id,data&limit=5000"),
      dbGet("system_state?select=value&key=eq.meta"),
    ]);
    let meta = sys?.[0]?.value;
    if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = null; } }
    deleted = new Set(((meta?.deletedIds as unknown[]) || []).map(String));
    all = (rows as { id: number; data: unknown }[])
      .map(parseData)
      .filter((t): t is Task => !!t && !deleted.has(String(t.id)));
  } catch (e) {
    console.error("Kunne ikke hente opgaver:", String(e));
    return fail(502, "Kunne ikke hente opgaver fra Nooty");
  }

  const now = new Date();
  const today = isoDay(now);
  const tomorrow = addDays(today, 1);
  const dow = new Date(today + "T12:00:00Z").getUTCDay(); // 0 = søndag
  const sunday = addDays(today, dow === 0 ? 0 : 7 - dow);

  // Delopgaver pr. hovedopgave (åbne og færdige)
  const subs = new Map<string, { done: number; total: number; list: Task[] }>();
  for (const t of all) {
    if (t.parentId == null || t.parentId === "") continue;
    const k = String(t.parentId);
    const s = subs.get(k) || { done: 0, total: 0, list: [] };
    s.total++;
    if (t.done) s.done++;
    s.list.push(t);
    subs.set(k, s);
  }

  const open = all.filter((t) => !t.done && (t.parentId == null || t.parentId === "") && t.title);
  const items = open.map((t) => {
    const deadline = validDeadline(t.deadline);
    const due = !deadline ? "none"
      : deadline < today ? "overdue"
      : deadline === today ? "today"
      : deadline === tomorrow ? "tomorrow" : "later";
    const s = subs.get(String(t.id)) || { done: 0, total: 0, list: [] };
    const subtasks = [...s.list]
      .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))
      .slice(0, SUBTASKS_MAX)
      .map((x) => ({ title: cut(x.title, SUBTASK_TITLE_MAX), done: !!x.done }));
    const known = OPGAVE_TYPES.some((x) => x.id === t.type);
    return {
      cat: t.type ? (known ? t.type : "andet") : INBOX.id,
      prio: PRIO_RANK[String(t.prio)] ?? 1,
      createdAt: String(t.createdAt || ""),
      out: {
        id: String(t.id), title: String(t.title), deadline, due,
        subtasks_done: s.done, subtasks_total: s.total,
        desc: cut(t.desc, DESC_MAX), subtasks,
      },
    };
  });

  // Mest presserende først. Overskredne har tidligste frist og kommer derfor øverst.
  items.sort((a, b) => {
    const da = a.out.deadline, db = b.out.deadline;
    if (da && db && da !== db) return da < db ? -1 : 1;
    if (da && !db) return -1;
    if (!da && db) return 1;
    if (a.prio !== b.prio) return a.prio - b.prio;
    return a.createdAt.localeCompare(b.createdAt);
  });

  const cats = [...OPGAVE_TYPES];
  if (items.some((i) => i.cat === INBOX.id)) cats.push(INBOX);
  const categories = cats.slice(0, MAX_CATEGORIES).map((c) => {
    const mine = items.filter((i) => i.cat === c.id);
    return { id: c.id, name: c.navn, open_count: mine.length, tasks: mine.slice(0, TASKS_PER_CATEGORY).map((i) => i.out) };
  });

  return send({
    generated_at: localTimestamp(now),
    open_tasks: items.length,
    due_week: items.filter((i) => i.out.deadline && i.out.deadline >= today && i.out.deadline <= sunday).length,
    due_today: items.filter((i) => i.out.due === "today").length,
    categories,
  });
});
