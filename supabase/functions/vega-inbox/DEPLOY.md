# vega-inbox: opsætning

Kræver, at Vegas tabeller (`vega_captures`, `vega_proposals` m.fl.) er oprettet i databasen.

## 1. Secrets

Supabase → Edge Functions → Secrets:

| Navn | Værdi |
|---|---|
| `GEMINI_API_KEY` | findes allerede, hvis `voice-command` kører |
| `GEMINI_MODEL` | valgfri, standard `gemini-3.8-flash`. Deles med stemmeknappen |
| `VEGA_NAVN` | dit fornavn, som det står i mødereferater |
| `VEGA_DAILY_LIMIT` | valgfri, højst antal AI-kald pr. døgn. Standard 100 |
| `VEGA_RAW_DAYS` | valgfri, antal dage før rå tekst slettes. Uden den slettes intet |

## 2. Udrul

Edge Functions → Deploy a new function → Via Editor → navn `vega-inbox` → erstat indholdet med
`index.ts` → Deploy. JWT-tjekket skal stå, som det gør på `voice-command`. Funktionen kontrollerer
også selv, at kaldet kommer fra ejerens login, før den læser noget.

## 3. Fejl

Supabase → Edge Functions → `vega-inbox` → Logs. Loggen viser fejltyper, aldrig indhold.
