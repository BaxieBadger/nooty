# vega-voice

1. Supabase → Edge Functions → `vega-voice` → Code → erstat indholdet med `index.ts` → Deploy.
2. JWT-tjekket skal stå, som det gør på `vega-command`. Funktionen kontrollerer også selv, at det er ejeren, der er logget ind.
3. Den bruger `GEMINI_API_KEY`, som findes i forvejen.

Fejl ses under Logs. Loggen viser fejltyper, aldrig tekst eller lyd.
