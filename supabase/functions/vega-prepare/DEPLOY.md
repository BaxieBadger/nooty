# vega-prepare

Kræver, at `vega_prep_claim` og tabellen `vega_prep` er oprettet i databasen.

1. Supabase → Edge Functions → Deploy a new function → Via Editor → navn `vega-prepare` → erstat indholdet med `index.ts` → Deploy.
2. JWT-tjekket skal stå, som det gør på `vega-inbox`. Funktionen kontrollerer også selv, at det er ejeren, der er logget ind.
3. Secrets er de samme som til `vega-inbox`. Valgfri: `VEGA_PREP_DAILY_LIMIT`, højst antal opgaver pr. døgn (standard 40). Loftet er adskilt fra `VEGA_DAILY_LIMIT`, så det aldrig bruger af talens.

Der er intet planlagt job. `js/vega-klar.js` kalder funktionen, når Nooty, vægskærmen eller Vega er åben.

Fejl ses under Logs. Loggen viser fejltyper, aldrig indhold.
