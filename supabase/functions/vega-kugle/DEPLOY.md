# vega-kugle

Kræver, at `vega-command` kører.

1. Supabase → Edge Functions → Secrets → tilføj `VEGA_KUGLE_NOEGLE` med en tilfældig nøgle på mindst 32 tegn. Den må kun stå i Supabase og i Kuglen.
2. Edge Functions → Deploy a new function → Via Editor → navn `vega-kugle` → indsæt `index.ts` → Deploy.
3. Slå JWT-tjekket fra på funktionen. Kuglen bruger sin egen nøgle, som funktionen selv kontrollerer.

Bliver Kuglen væk, så skift `VEGA_KUGLE_NOEGLE`. Så virker den gamle nøgle ikke længere.

Fejl ses under Logs. Loggen viser fejltyper, aldrig indhold.
