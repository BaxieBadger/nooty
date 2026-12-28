# vega-command

1. Supabase → Edge Functions → Deploy a new function → navn `vega-command` → indsæt `index.ts`.
2. JWT-tjekket skal stå, som det gør på `vega-inbox`. Funktionen kontrollerer også selv, at det er ejeren, der er logget ind.
3. Secrets er de samme som til de andre funktioner: `GEMINI_API_KEY`, og valgfrit `GEMINI_MODEL` og `GEMINI_FALLBACK_MODEL`.

Prøv den i `vega-taletest.html`.
