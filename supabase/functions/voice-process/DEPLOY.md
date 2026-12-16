# voice-process – secrets og deploy

Kuglen sender `POST https://<projekt>.supabase.co/functions/v1/voice-process` med
`Authorization: Bearer <KUGLE_API_KEY>` og en WAV i feltet `audio`.

## 1. Lav en nøgle til Kuglen

```powershell
[Convert]::ToBase64String((1..32 | % { Get-Random -Max 256 }) -as [byte[]]).TrimEnd('=').Replace('+','-').Replace('/','_')
```

Den samme nøgle skal både i Supabase (trin 2) og i Kuglens firmware. Den må ikke ligge i git.

## 2. Sæt secrets

**Dashboard:** Nooty-projektet → Edge Functions → Secrets → tilføj:

| Navn | Værdi |
|---|---|
| `KUGLE_API_KEY` | nøglen fra trin 1 |
| `GEMINI_API_KEY` | findes allerede, hvis voice-command kører |
| `KUGLE_SIGNATURE` | navnet under mailudkast, fx dit fornavn (valgfri) |
| `GEMINI_MODEL` | valgfri, standard `gemini-3.8-flash` |

**Eller med CLI:** `supabase secrets set KUGLE_API_KEY=... KUGLE_SIGNATURE=...`

## 3. Deploy

**VIGTIGT:** JWT-tjekket skal være slået FRA. Kuglens nøgle er ikke et Supabase-login,
så med tjekket slået til afviser Supabase kaldet med 401, før funktionen overhovedet kører.
Funktionen tjekker selv `KUGLE_API_KEY`.

**CLI (fra Nooty-mappen):**

```powershell
supabase functions deploy voice-process --no-verify-jwt --project-ref <projekt-ref>
```

**Dashboard:** Edge Functions → Deploy a new function → navn `voice-process` → indsæt
`index.ts` og `gemini.ts` som to filer → under funktionens Details: slå
"Verify JWT with legacy secret" / "Enforce JWT verification" FRA.

**Læse-funktionen `kugle-tasks`** (opgaveoverblik til Kuglens Hvile- og Opgaver-skærm) bruger
samme nøgle og deployes på samme måde:

```powershell
supabase functions deploy kugle-tasks --no-verify-jwt --project-ref <projekt-ref>
```

## 4. Test

```powershell
curl.exe -s -X POST "https://<projekt>.supabase.co/functions/v1/voice-process" -H "Authorization: Bearer <KUGLE_API_KEY>" -F "audio=@C:\sti\til\optagelse.wav;type=audio/wav"
```

Til test uden lyd kan `-F "audio=..."` skiftes til `-F "text=Opret en opgave: ..."`.
Forkert nøgle skal give HTTP 401 og `{"ok":false,...,"error":"Nøgle afvist"}`.

## Lokal test

`supabase functions serve` sætter selv `SUPABASE_URL` til en lokal database. For at teste
mod den rigtige Nooty-database lægges en env-fil UDEN for repoet (se `.env.example`) med
`NOOTY_URL` og `NOOTY_SERVICE_KEY` (Project Settings → API → service_role/secret key):

```powershell
supabase functions serve voice-process --no-verify-jwt --env-file C:\Users\<dig>\kuglen-local.env
```

Uden Docker/Supabase CLI kan samme kode køres direkte med Deno (svarer på http://localhost:8000/):

```powershell
npx -y deno run --allow-net --allow-env --env-file=C:\Users\<dig>\kuglen-local.env supabase\functions\voice-process\index.ts
```

Bemærk: lokal test skriver i den rigtige database, så slet testopgaverne bagefter.

## Hvad funktionen skriver i Nooty

- Nye opgaver og delopgaver i `projects` med samme felter som stemmestyringen i index.html, plus `source: "kuglen"`.
- Afkrydsede delopgaver får `done: true`.
- Hovedopgaver lukkes ikke automatisk. De får `klarTilAfslutning: true`, og du bekræfter i Nooty.
  Nooty viser ikke feltet endnu.
- Mailudkast gemmes i `email_draft` på opgaven. Der sendes ingen mail.
