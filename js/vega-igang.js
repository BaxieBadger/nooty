// "Jeg har 20 minutter": forstår tiden og vælger opgaven. Ren kode, ingen AI. Bruges af vega.html.
const VegaIgang = (() => {
  const WORDS = { et: 1, en: 1, to: 2, tre: 3, fire: 4, fem: 5, ti: 10, femten: 15, tyve: 20, femogtyve: 25, tredive: 30, fyrre: 40, femogfyrre: 45, halvtreds: 50 };
  const num = s => WORDS[s] || Number(s);
  // Hele sætningen skal handle om tiden, så "Jeg har 20 minutter til mødet om folderen" ikke bliver fanget
  function minutes(text) {
    const m = text.toLowerCase().trim().match(/^(?:jeg )?har (?:(?:lige|kun|nu|cirka|omkring|ca\.?) )*(.+?)(?: (?:lige nu|nu|til rådighed|tilovers|til overs|fri))?[\s.!?]*$/);
    if (!m) return 0;
    const s = m[1].replace(/\.$/, '');
    if (/^(en|1\/2|½) ?halv time$|^½ time$/.test(s)) return 30;
    if (s === 'et kvarter') return 15;
    if (s === 'tre kvarter') return 45;
    if (/^(halvanden|1½|1,5) time(r)?$/.test(s)) return 90;
    const x = s.match(/^(\d{1,3}|[a-zæøå]+) ?(min|minut|minutter|time|timer)$/);
    const n = x ? num(x[1]) * (x[2].startsWith('t') ? 60 : 1) : 0;
    return n > 0 && n <= 600 ? n : 0;
  }
  // Opgaver, der kan gøres nu: ikke på vent, ikke parkeret og ikke en hovedopgave med åbne delopgaver.
  // Nærmeste frist først. Opgaver, hvor tiden ikke er kendt, kommer sidst.
  function pick(tasks, info, waiting, time) {
    const parents = new Set(tasks.filter(t => t.parentId && !t.done).map(t => String(t.parentId)));
    const by = (a, b) => (a.deadline || '9').localeCompare(b.deadline || '9') || String(a.id).localeCompare(String(b.id));
    const est = t => info.get(String(t.id))?.estimated_minutes;
    const free = tasks.filter(t => t.title && !t.done && (t.type || t.parentId) && !parents.has(String(t.id)) && !waiting.has(String(t.id))
      && !(t.parentId && waiting.has(String(t.parentId))) && !info.get(String(t.id))?.parked_at && !(t.parentId && info.get(String(t.parentId))?.parked_at));
    return [...free.filter(t => est(t) && est(t) <= time).sort(by), ...free.filter(t => !est(t)).sort(by)];
  }
  return { minutes, pick };
})();
if (typeof module !== 'undefined') module.exports = VegaIgang;
