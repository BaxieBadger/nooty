// Gemini-modulet til voice-process. Alt, der har med sprogmodellen at gøre, ligger her,
// så Claude API (eller en anden model) kan skiftes ind senere uden at røre index.ts.
// Prompt og genforsøg bygger på supabase/functions/voice-command.

export type PromptTask = {
  alias: string; title: string; parentAlias?: string; kids: number;
  deadline?: string; type?: string; underkat?: string;
};
export type PromptType = { id: string; navn: string; underkategorier: string[] };
export type PromptContact = { navn: string; email: string };

export type ModelAnswer = {
  transcript?: string;
  intent?: string;
  title?: string;
  deadline?: string;
  type?: string;
  underkat?: string;
  prio?: string;
  subtasks?: { title?: string; deadline?: string }[];
  parent_task_id?: string;
  matched_task_id?: string;
  completed_subtask_ids?: string[];
  mark_task_completed?: boolean;
  status_summary?: string;
  email_draft?: { to_name?: string; to_email?: string; subject?: string; body?: string };
  question?: string;
};

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    transcript: { type: "STRING", description: "Ordret transskription af det sagte, på dansk." },
    intent: { type: "STRING", enum: ["create_task", "update_status", "unclear"] },
    title: { type: "STRING", description: "create_task: kort titel på den nye opgave." },
    deadline: { type: "STRING", description: "create_task: YYYY-MM-DD, kun hvis brugeren nævner en dato." },
    type: { type: "STRING", description: "create_task: typens id fra listen, kun hvis tydeligt." },
    underkat: { type: "STRING", description: "create_task: underkategori fra listen, kun hvis tydeligt." },
    prio: { type: "STRING", enum: ["high", "mid", "low"] },
    subtasks: {
      type: "ARRAY",
      description: "create_task: delopgaver i den rækkefølge, de skal udføres.",
      items: {
        type: "OBJECT",
        properties: {
          title: { type: "STRING" },
          deadline: { type: "STRING", description: "YYYY-MM-DD eller udeladt." },
        },
        required: ["title"],
      },
    },
    parent_task_id: { type: "STRING", description: "create_task: id (fx T3), hvis delopgaverne skal under en EKSISTERENDE opgave." },
    matched_task_id: { type: "STRING", description: "update_status: id (fx T3) på opgaven, brugeren taler om." },
    completed_subtask_ids: {
      type: "ARRAY", items: { type: "STRING" },
      description: "update_status: id'er på delopgaver under matched_task_id, som brugeren siger er gjort.",
    },
    mark_task_completed: { type: "BOOLEAN", description: "update_status: true hvis brugeren siger, at hele opgaven er færdig." },
    status_summary: { type: "STRING", description: "update_status: kort dansk opsummering af status." },
    email_draft: {
      type: "OBJECT",
      description: "update_status: mailudkast til opgavens kontaktperson, hvis der er en. Ellers udelad.",
      properties: {
        to_name: { type: "STRING" },
        to_email: { type: "STRING", description: "Kun en mail fra kontaktlisten. Ellers udelad." },
        subject: { type: "STRING" },
        body: { type: "STRING" },
      },
    },
    question: { type: "STRING", description: "unclear: kort opklarende spørgsmål på dansk." },
  },
  // Alle felter er påkrævede (men må være null/tomme): ellers springer Gemini valgfrie
  // felter som deadline og subtasks over, selv når brugeren nævner dem.
  required: [
    "transcript", "intent", "title", "deadline", "type", "underkat", "prio", "subtasks",
    "parent_task_id", "matched_task_id", "completed_subtask_ids", "mark_task_completed",
    "status_summary", "email_draft", "question",
  ],
  propertyOrdering: [
    "transcript", "intent", "title", "deadline", "type", "underkat", "prio", "subtasks",
    "parent_task_id", "matched_task_id", "completed_subtask_ids", "mark_task_completed",
    "status_summary", "email_draft", "question",
  ],
};
// Felter, der ikke er relevante for den valgte handling, sættes til null.
for (const [k, v] of Object.entries(RESPONSE_SCHEMA.properties)) {
  if (k !== "transcript" && k !== "intent") (v as Record<string, unknown>).nullable = true;
}

export function buildPrompt(opts: {
  today: string; weekday: string; tasks: PromptTask[]; types: PromptType[];
  contacts: PromptContact[]; signature: string;
}) {
  const typeLines = opts.types
    .map((t) => `- ${t.id} (${t.navn}): underkategorier ${t.underkategorier.join(", ")}`)
    .join("\n");
  const taskLines = opts.tasks
    .map((t) => {
      const bits = [`id=${t.alias}`, `"${t.title}"`];
      if (t.parentAlias) bits.push(`delopgave af id=${t.parentAlias}`);
      if (t.kids) bits.push(`har ${t.kids} åben${t.kids === 1 ? "" : "e"} delopgave${t.kids === 1 ? "" : "r"}`);
      if (t.deadline) bits.push(`deadline ${t.deadline}`);
      if (t.type) bits.push(`type ${t.type}${t.underkat ? "/" + t.underkat : ""}`);
      return "- " + bits.join(", ");
    })
    .join("\n");
  const contactLines = opts.contacts.map((c) => `- ${c.navn}: ${c.email}`).join("\n");
  const sign = opts.signature
    ? `Underskriv mailen "Venlig hilsen\\n${opts.signature}".`
    : `Underskriv mailen "Venlig hilsen" uden navn.`;

  return `Du er stemmestyringen "Kuglen" i opgaveappen Nooty. Lyt til optagelsen (dansk) og omsæt den til PRÆCIS ÉN handling.

I dag er ${opts.weekday} ${opts.today}. Omregn relative datoer ("fredag", "i morgen", "om en uge", "næste tirsdag", "d. 3.") til YYYY-MM-DD. En ugedag uden "næste" betyder den førstkommende (aldrig i dag eller fortiden).

Handlinger:
- create_task: ny opgave. "Ny opgave", "opret", "husk at", "jeg skal" osv.
  - Nævner brugeren delopgaver eller trin ("rettelser på side 3, nyt billede, skift farver"), læg dem i subtasks – én pr. trin, korte og handlingsorienterede, i den rækkefølge de skal udføres.
  - Vil brugeren tilføje delopgaver til en EKSISTERENDE opgave: parent_task_id = den opgaves id, title udelades, og delopgaverne lægges i subtasks.
- update_status: brugeren fortæller, hvordan det går med en eksisterende opgave ("jeg er færdig med...", "farverne er skiftet", "jeg har ringet til...").
  - matched_task_id er opgaven, der tales om. Er det en delopgave, så vælg delopgaven selv.
  - completed_subtask_ids er de delopgaver under matched_task_id, brugeren siger er gjort.
  - mark_task_completed = true kun hvis brugeren siger, at hele opgaven er færdig.
  - Har opgaven en kontaktperson (nævnt i titlen eller i det sagte), skriv et kort mailudkast på dansk i en professionel, venlig tone med status. ${sign}
- unclear: hvis du ikke kan høre det, det ikke er en opgavekommando, eller flere opgaver passer lige godt. Stil et kort spørgsmål i question, fx "Mener du rekrutteringsfolderen eller jubilæumsfolderen?".

Regler:
- Vælg unclear frem for at gætte.
- matched_task_id, parent_task_id og completed_subtask_ids SKAL være id'er fra listen nedenfor (fx "T3"). Match på betydning, ikke kun ordret titel. Gæt aldrig et id, der ikke står på listen.
- Opfind ikke kontaktpersoner, mailadresser, opgaver, deadlines eller prioritet. to_email må kun være en adresse fra kontaktlisten.
- Brugeren kalder typen for "kategori", "type" eller "område". type skal være typens id (fx "kommunikation"). underkat kun fra listen.
- Titler skrives kort og naturligt med stort begyndelsesbogstav, uden "ny opgave:" foran.
- prio: "vigtig/haster/høj" → high, "lav/ikke vigtig" → low, ellers udelad.

Opgavetyper:
${typeLines}

Kontakter:
${contactLines || "(ingen)"}

Åbne opgaver:
${taskLines || "(ingen)"}`;
}

export class ModelError extends Error {
  constructor(message: string, public status = 502) { super(message); }
}

// Sender lyd (eller tekst, til test) + prompt til Gemini og returnerer det strukturerede svar.
export async function askModel(opts: {
  prompt: string; audio?: { base64: string; mimeType: string }; text?: string;
}): Promise<ModelAnswer> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) throw new ModelError("GEMINI_API_KEY mangler", 500);
  const model = Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash";
  const fallback = Deno.env.get("GEMINI_FALLBACK_MODEL") || "gemini-3.5-flash-lite";

  const parts: Record<string, unknown>[] = [{ text: opts.prompt }];
  if (opts.audio) parts.push({ inline_data: { mime_type: opts.audio.mimeType, data: opts.audio.base64 } });
  else parts.push({ text: `Brugeren skrev (i stedet for at tale): ${opts.text}` });

  const requestBody = JSON.stringify({
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
      responseSchema: RESPONSE_SCHEMA,
    },
  });
  const call = (m: string) =>
    fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: requestBody,
      signal: AbortSignal.timeout(25000),
    });

  // Gemini svarer 503/429/500 i perioder: prøv igen efter en kort pause, og skift
  // derefter til reservemodellen (samme mønster som voice-command).
  const attempts = [model, model, fallback];
  let res!: Response;
  for (let i = 0; i < attempts.length; i++) {
    try {
      res = await call(attempts[i]);
    } catch (e) {
      console.warn(`Gemini netværksfejl på ${attempts[i]} (forsøg ${i + 1}):`, String(e));
      if (i === attempts.length - 1) throw new ModelError("Gemini svarer ikke");
      continue;
    }
    if (res.status !== 503 && res.status !== 429 && res.status !== 500) break;
    console.warn(`Gemini ${res.status} på ${attempts[i]} (forsøg ${i + 1})`);
    if (i < attempts.length - 1) {
      await res.body?.cancel();
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.error("Gemini fejl", res.status, detail.slice(0, 500));
    throw new ModelError(`Gemini svarede ${res.status}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || "").join("") || "";
  try {
    return JSON.parse(text) as ModelAnswer;
  } catch {
    console.error("Kunne ikke læse Gemini-svar:", text.slice(0, 500));
    throw new ModelError("Kunne ikke læse svaret fra Gemini");
  }
}
