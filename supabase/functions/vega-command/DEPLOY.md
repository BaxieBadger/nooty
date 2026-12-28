# vega-command

Kræver, at `vega_do` og `followups` er oprettet i databasen, og at `vega-inbox` kører.

1. Supabase → Edge Functions → `vega-command` → Code → erstat indholdet med `index.ts` → Deploy.
2. JWT-tjekket skal stå, som det gør på `vega-inbox`. Funktionen kontrollerer også selv, at det er ejeren, der er logget ind.
3. Secrets er de samme som til `vega-inbox`. `GEMINI_FALLBACK_MODEL` skriver talen ned, og `GEMINI_MODEL` forstår kommandoen. Svarer den ene ikke inden 5 sekunder, spørges den anden også.

Fejl ses under Logs. Loggen viser fejltyper, aldrig indhold.
