// Supabase Edge Function: voice-process
//
// Kuglen (ESP32) sender en WAV-optagelse hertil. Funktionen henter selv Nootys åbne
// opgaver, lader Gemini (gemini.ts) afgøre handlingen, validerer svaret og skriver
// resultatet i databasen. Svaret er det kompakte JSON fra spec 4.7.
//
//   POST /functions/v1/voice-process
//   Authorization: Bearer <KUGLE_API_KEY>
//   multipart/form-data: audio = WAV (16 kHz mono 16-bit)  — eller text = "..." til test
//
// Secrets: GEMINI_API_KEY, KUGLE_API_KEY (krævet), GEMINI_MODEL, GEMINI_FALLBACK_MODEL,
// KUGLE_SIGNATURE (navn under mailudkast). SUPABASE_URL og SUPABASE_SERVICE_ROLE_KEY
// leveres af Supabase. Se .env.example og DEPLOY.md.
//
// VIGTIGT: Funktionen skal køre UDEN Supabase's JWT-tjek (verify_jwt = false), ellers
// afvises Kuglens nøgle, før den når hertil. Nøglen tjekkes i stedet nedenfor.

import { askModel, buildPrompt, ModelAnswer, ModelError, PromptTask } from "./gemini.ts";

// Kopi af OPGAVE_TYPES i index.html (id, navn, underkategorier). Typerne ligger kun i
// HTML-filen, ikke i databasen — ret begge steder, hvis der kommer nye.
const OPGAVE_TYPES = [
  { id: "vaeresteds", navn: "Værestedsavisen", color: "#F0E175", underkategorier: ["Artikel", "Administrativt", "Andet"] },
  { id: "projekt", navn: "Projekt", color: "#a9c692", underkategorier: ["Craft", "Sundhed", "Natur", "Det Digitale Værested", "Andet"] },
  { id: "aktivitet", navn: "Aktivitet", color: "#C5B7DC", underkategorier: ["Sport for Livet", "Ferie Camp", "Royal Side Run", "Landsmøde", "Folkemøde", "Den Nationale Værestedsdag", "Temadage", "Andet"] },
  { id: "kommunikation", navn: "Kommunikation", color: "#f69d6c", underkategorier: ["Website", "Nyhedsbrev", "Presse", "Intern", "SoMe"] },
  { id: "andet", navn: "Andet", color: "#dbd4c4", underkategorier: ["Andet"] },
];
const getType = (id?: string) => OPGAVE_TYPES.find((t) => t.id === id) || OPGAVE_TYPES[OPGAVE_TYPES.length - 1];

const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // ~5 min ved 16 kHz mono 16-bit
const MAX_SUBTASKS = 12;
const MAX_TITLE = 120;
const MAX_TASKS_IN_PROMPT = 300;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// ── Svar (spec 4.7) ──
type Reply = {
  ok: boolean;
  intent: "create_task" | "update_status" | "unclear" | null;
  task_id: number | null;
  title: string | null;
  deadline: string | null;
  subtasks_preview: string[];
  subtasks_total: number;
  message: string | null;
  email_available: boolean;
  question: string | null;
  error: string | null;
};
const emptyReply = (): Reply => ({
  ok: true, intent: null, task_id: null, title: null, deadline: null, subtasks_preview: [],
  subtasks_total: 0, message: null, email_available: false, question: null, error: null,
});
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

function send(body: Reply, status = 200) {
  if (body.message) body.message = clip(body.message, 100);
  if (body.question) body.question = clip(body.question, 160);
  return new Response(JSON.stringify(body), {
    status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}
const fail = (status: number, error: string) => send({ ...emptyReply(), ok: false, error }, status);

// ── Auth: konstant-tids-sammenligning af nøglen ──
async function sha256(s: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
async function keyMatches(given: string, expected: string) {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ── Database (PostgREST med service-nøglen; den forlader aldrig serveren) ──
// NOOTY_URL / NOOTY_SERVICE_KEY bruges kun ved lokal test mod det rigtige projekt,
// fordi `supabase functions serve` selv sætter SUPABASE_* til den lokale database.
function db() {
  const url = Deno.env.get("NOOTY_URL") || Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("NOOTY_SERVICE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  const headers: Record<string, string> = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`; // gammel JWT-nøgle
  return {
    async get(path: string) {
      const r = await fetch(`${url}/rest/v1/${path}`, { headers, signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`DB ${r.status} på ${path.split("?")[0]}: ${(await r.text()).slice(0, 200)}`);
      return await r.json();
    },
    // Én POST = én transaktion i PostgREST, så alle rækker gemmes samlet eller slet ikke.
    async upsert(table: string, rows: unknown[]) {
      const r = await fetch(`${url}/rest/v1/${table}`, {
        method: "POST",
        headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(rows),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) throw new Error(`DB ${r.status} ved skrivning til ${table}: ${(await r.text()).slice(0, 200)}`);
    },
  };
}

// deno-lint-ignore no-explicit-any
type Task = Record<string, any> & { id: number; title: string; parentId?: number | null; done?: boolean };

function parseData(row: { id: number; data: unknown }): Task | null {
  let d = row.data;
  if (typeof d === "string") { try { d = JSON.parse(d); } catch { return null; } }
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;
  return { ...(d as Task), id: row.id };
}

// Samme id-format som newId() i index.html.
let lastId = 0;
function newId() {
  let id = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  if (id <= lastId) id = lastId + 1;
  lastId = id;
  return id;
}

// ── Dato i Europe/Copenhagen ──
function todayCph() {
  const now = new Date();
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Copenhagen" }).format(now); // YYYY-MM-DD
  const weekday = new Intl.DateTimeFormat("da-DK", { timeZone: "Europe/Copenhagen", weekday: "long" }).format(now);
  const long = new Intl.DateTimeFormat("da-DK", { timeZone: "Europe/Copenhagen", day: "numeric", month: "long", year: "numeric" }).format(now);
  return { iso, weekday, long };
}
function validDate(s: unknown, todayIso: string): string | null {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + "T12:00:00Z");
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  return s < todayIso ? null : s;
}

function toBase64(bytes: Uint8Array) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const cleanTitle = (s: unknown) => (typeof s === "string" ? clip(s.trim().replace(/\s+/g, " "), MAX_TITLE) : "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail(405, "Kun POST");

  // 1) Auth
  const expected = Deno.env.get("KUGLE_API_KEY");
  if (!expected) { console.error("KUGLE_API_KEY er ikke sat"); return fail(500, "Serveren mangler opsætning"); }
  const auth = req.headers.get("authorization") || "";
  const given = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!given || !(await keyMatches(given, expected))) return fail(401, "Nøgle afvist");

  const store = db();
  if (!store) { console.error("Database-URL/nøgle mangler"); return fail(500, "Serveren mangler opsætning"); }

  // 2) Input: multipart med audio (WAV) eller text
  let audio: { base64: string; mimeType: string } | undefined;
  let text: string | undefined;
  try {
    const form = await req.formData();
    const f = form.get("audio");
    const t = form.get("text");
    if (f && typeof f !== "string") {
      if (f.size > MAX_AUDIO_BYTES) return fail(413, "Optagelsen er for lang");
      const bytes = new Uint8Array(await f.arrayBuffer());
      const isWav = bytes.length > 44 && new TextDecoder().decode(bytes.subarray(0, 4)) === "RIFF";
      if (!isWav) return fail(400, "Lyden skal være WAV");
      if (bytes.length < 44 + 16000) return fail(400, "Optagelsen er for kort"); // < ~0,5 s
      audio = { base64: toBase64(bytes), mimeType: "audio/wav" };
    } else if (typeof t === "string" && t.trim()) {
      text = t.trim().slice(0, 2000);
    } else {
      return fail(400, "Ingen lyd modtaget");
    }
  } catch {
    return fail(400, "Ingen lyd modtaget");
  }

  // 3) Hent åbne opgaver, slettede id'er og kontakter fra Nooty
  let open: Task[];
  let contacts: { navn: string; email: string }[] = [];
  try {
    const [rows, sys] = await Promise.all([
      store.get("projects?select=id,data&limit=5000"),
      store.get("system_state?select=value&key=eq.meta"),
    ]);
    let meta = sys?.[0]?.value;
    if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch { meta = null; } }
    const deleted = new Set(((meta?.deletedIds as unknown[]) || []).map(String));
    contacts = ((meta?.kilder as { navn?: string; email?: string }[]) || [])
      .filter((k) => k?.navn && k?.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(k.email))
      .map((k) => ({ navn: String(k.navn).slice(0, 80), email: String(k.email).trim() }))
      .slice(0, 150);
    open = (rows as { id: number; data: unknown }[])
      .map(parseData)
      .filter((t): t is Task => !!t && !t.done && !deleted.has(String(t.id)) && !!t.title);
  } catch (e) {
    console.error("Kunne ikke hente opgaver:", String(e));
    return fail(502, "Kunne ikke hente opgaver fra Nooty");
  }

  // Seneste først, så de nyeste opgaver altid kommer med i prompten
  open.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  open = open.slice(0, MAX_TASKS_IN_PROMPT);
  const byId = new Map(open.map((t) => [String(t.id), t]));
  const kidsOf = (id: number | string) => open.filter((t) => String(t.parentId) === String(id));

  // Nootys id'er er 16-cifrede tal, som modellen let ændrer et ciffer i. Gemini ser
  // derfor korte aliaser (T1, T2, …), som oversættes tilbage efter svaret.
  const toAlias = new Map<string, string>();
  const fromAlias = new Map<string, string>();
  open.forEach((t, i) => { toAlias.set(String(t.id), `T${i + 1}`); fromAlias.set(`T${i + 1}`, String(t.id)); });
  const unalias = (v: unknown): Task | undefined => {
    if (v == null || v === "") return undefined;
    const s = String(v).trim().replace(/^id=/i, "").toUpperCase();
    return byId.get(fromAlias.get(s) ?? String(v));
  };
  const promptTasks: PromptTask[] = open.map((t) => ({
    alias: toAlias.get(String(t.id))!,
    title: String(t.title).slice(0, 150),
    parentAlias: t.parentId != null ? toAlias.get(String(t.parentId)) : undefined,
    kids: kidsOf(t.id).length,
    deadline: t.deadline || undefined,
    type: t.type || undefined,
    underkat: t.underkat || undefined,
  }));

  // 4) Spørg modellen
  const day = todayCph();
  let ans: ModelAnswer;
  try {
    ans = await askModel({
      prompt: buildPrompt({
        today: day.long, weekday: day.weekday, tasks: promptTasks, types: OPGAVE_TYPES,
        contacts, signature: (Deno.env.get("KUGLE_SIGNATURE") || "").trim(),
      }),
      audio, text,
    });
  } catch (e) {
    const status = e instanceof ModelError ? e.status : 502;
    console.error("Modelfejl:", String(e));
    return fail(status, "Talegenkendelsen svarer ikke, prøv igen");
  }
  console.log("Model:", JSON.stringify({
    intent: ans.intent, transcript: clip(String(ans.transcript || ""), 200),
    matched: ans.matched_task_id, parent: ans.parent_task_id, subtasks: ans.subtasks?.length || 0,
    tasksSent: open.length,
  }));

  const unclear = (question: string) => send({
    ...emptyReply(), intent: "unclear", question, message: question,
  });

  // Reserve fra voice-command: passer id'et ikke, så find opgaven ud fra en titel,
  // der står ordret i det sagte.
  const byTranscript = (): Task | undefined => {
    const said = String(ans.transcript || "").toLowerCase();
    let hits = open.filter((t) => t.title.length >= 4 && said.includes(t.title.toLowerCase()));
    hits = hits.filter((h) => !hits.some((o) => o !== h && o.title.length > h.title.length && o.title.toLowerCase().includes(h.title.toLowerCase())));
    if (hits.length > 1) { const top = hits.filter((t) => t.parentId == null); if (top.length) hits = top; }
    return hits.length === 1 ? hits[0] : undefined;
  };

  const nowIso = new Date().toISOString();

  // 5a) Opret opgave (+ delopgaver)
  if (ans.intent === "create_task") {
    const parent = unalias(ans.parent_task_id);
    const subs = (Array.isArray(ans.subtasks) ? ans.subtasks : [])
      .map((s) => ({ title: cleanTitle(s?.title), deadline: validDate(s?.deadline, day.iso) }))
      .filter((s) => s.title)
      .slice(0, MAX_SUBTASKS);
    const title = cleanTitle(ans.title);
    const addsToExisting = !!parent && subs.length > 0 && !title;
    if (!title && !addsToExisting) return unclear("Hvad skal opgaven hedde?");

    const deadlineSaid = !!ans.deadline;
    const deadline = validDate(ans.deadline, day.iso);
    const typeId = OPGAVE_TYPES.some((t) => t.id === ans.type) ? ans.type! : (parent?.type || "andet");
    const type = getType(typeId);
    const underkat = ans.underkat && type.underkategorier.includes(ans.underkat)
      ? ans.underkat : (parent?.type === type.id && parent?.underkat) || type.underkategorier[0];
    const prio = ["high", "mid", "low"].includes(String(ans.prio)) ? ans.prio! : "mid";

    // Samme felter som create() i index.html (NootyVoice.init)
    const makeTask = (t: string, parentId: number | null, dl: string | null, p: string) => ({
      id: newId(), title: t, desc: "", prio: p, procestrin: "", type: type.id, underkat,
      parentId, deadline: dl || "", deadlineFinal: "", color: type.color, links: [], onedrive: "",
      done: false, createdAt: nowIso, source: "kuglen",
    });
    const rows: Task[] = [];
    const main = addsToExisting ? parent! : makeTask(title, parent ? parent.id : null, deadline, prio) as Task;
    if (!addsToExisting) rows.push(main);
    subs.forEach((s) => rows.push(makeTask(s.title, main.id, s.deadline, "mid") as Task));

    try {
      await store.upsert("projects", rows.map((r) => ({ id: r.id, data: r })));
    } catch (e) {
      console.error("Kunne ikke gemme:", String(e));
      return fail(502, "Kunne ikke gemme i Nooty");
    }

    const n = subs.length;
    let message = addsToExisting
      ? `${n} delopgave${n === 1 ? "" : "r"} tilføjet`
      : n ? `Opgaven er oprettet med ${n} delopgave${n === 1 ? "" : "r"}` : "Opgaven er oprettet";
    if (deadlineSaid && !deadline) message += " (deadline ikke forstået)";
    return send({
      ...emptyReply(), intent: "create_task", task_id: main.id, title: main.title,
      deadline: addsToExisting ? (main.deadline || null) : deadline,
      subtasks_preview: subs.slice(0, 3).map((s) => s.title), subtasks_total: n, message,
    });
  }

  // 5b) Statusopdatering
  if (ans.intent === "update_status") {
    const task = unalias(ans.matched_task_id) || byTranscript();
    if (!task) return unclear(ans.question || "Hvilken opgave mener du?");

    const kids = kidsOf(task.id);
    const kidIds = new Set(kids.map((k) => String(k.id)));
    const completed = (Array.isArray(ans.completed_subtask_ids) ? ans.completed_subtask_ids : [])
      .map(unalias)
      .filter((k): k is Task => !!k && kidIds.has(String(k.id)));
    const uniq = [...new Map(completed.map((k) => [String(k.id), k])).values()];

    const changed: Task[] = [];
    uniq.forEach((k) => changed.push({ ...k, done: true, doneAt: nowIso }));

    const isSubtask = task.parentId != null;
    const allKidsDone = kids.length > 0 && uniq.length === kids.length; // uniq ⊆ kids
    const updated: Task = { ...task };
    let touchedTask = false;
    let message: string;

    if (isSubtask && ans.mark_task_completed) {
      // En delopgave må gerne krydses af direkte
      updated.done = true; updated.doneAt = nowIso; touchedTask = true;
      message = "Delopgaven er markeret som færdig";
    } else if (ans.mark_task_completed || allKidsDone) {
      // Spec 4.6: hovedopgaver afsluttes aldrig automatisk — Brian bekræfter i Nooty
      updated.klarTilAfslutning = true; touchedTask = true;
      message = uniq.length
        ? `${uniq.length} delopgave${uniq.length === 1 ? "" : "r"} ${uniq.length === 1 ? "færdig" : "færdige"} – klar til afslutning`
        : "Klar til afslutning – bekræft i Nooty";
    } else if (uniq.length) {
      const left = kids.length - uniq.length;
      message = `${uniq.length} delopgave${uniq.length === 1 ? "" : "r"} ${uniq.length === 1 ? "færdig" : "færdige"}, ${left} tilbage`;
    } else {
      message = clip(String(ans.status_summary || "Status noteret"), 100);
    }

    // Mailudkast gemmes på opgaven (spec 4.8). Mailadressen skal komme fra kontaktlisten.
    const d = ans.email_draft;
    let emailAvailable = false;
    if (d && typeof d.body === "string" && d.body.trim()) {
      const known = contacts.find((c) => c.email.toLowerCase() === String(d.to_email || "").trim().toLowerCase());
      updated.email_draft = {
        to_name: String(d.to_name || known?.navn || "").slice(0, 80),
        to_email: known ? known.email : "",
        subject: String(d.subject || `Opdatering: ${task.title}`).slice(0, 150),
        body: d.body.slice(0, 4000),
      };
      touchedTask = true; emailAvailable = true;
    }
    if (touchedTask) changed.push(updated);

    if (!changed.length) {
      return send({ ...emptyReply(), intent: "update_status", task_id: task.id, title: task.title, deadline: task.deadline || null, message });
    }
    try {
      await store.upsert("projects", changed.map((r) => ({ id: r.id, data: r })));
    } catch (e) {
      console.error("Kunne ikke gemme:", String(e));
      return fail(502, "Kunne ikke gemme i Nooty");
    }
    return send({
      ...emptyReply(), intent: "update_status", task_id: task.id, title: task.title,
      deadline: task.deadline || null,
      subtasks_preview: uniq.slice(0, 3).map((k) => k.title), subtasks_total: uniq.length,
      message, email_available: emailAvailable,
    });
  }

  // 5c) Uklart (eller ukendt intent)
  return unclear(clip(String(ans.question || "Det fangede jeg ikke. Prøv igen."), 160));
});
