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
  const by = (a, b) => (a.deadline || '9').localeCompare(b.deadline || '9') || String(a.id).localeCompare(String(b.id));
  const estimate = (info, t) => info.get(String(t.id))?.estimated_minutes;
  function free(tasks, info, waiting) {
    const parents = new Set(tasks.filter(t => t.parentId && !t.done).map(t => String(t.parentId)));
    return tasks.filter(t => t.title && !t.done && (t.type || t.parentId) && !parents.has(String(t.id)) && !waiting.has(String(t.id))
      && !(t.parentId && waiting.has(String(t.parentId))) && !info.get(String(t.id))?.parked_at && !(t.parentId && info.get(String(t.parentId))?.parked_at));
  }
  function pick(tasks, info, waiting, time) {
    const all = free(tasks, info, waiting), est = t => estimate(info, t);
    return [...all.filter(t => est(t) && est(t) <= time).sort(by), ...all.filter(t => !est(t)).sort(by)];
  }

  // ── Opsamlinger på hverdage. Tider i minutter efter midnat ──
  const TIMES = { morgen: [8 * 60, 12 * 60], eftermiddag: [15 * 60 + 15, 18 * 60] };
  const SMALL = 15; // højst så mange minutter tager en hurtig opgave
  function dayPart(now) {
    const m = now.getHours() * 60 + now.getMinutes();
    return Object.keys(TIMES).find(k => m >= TIMES[k][0] && m < TIMES[k][1]) || null;
  }
  // Dagens frister først, så de overskredne og så de næste. De hurtige er dem, der ikke allerede er blandt de tre
  function morning(tasks, info, waiting, today) {
    const all = free(tasks, info, waiting), rank = t => t.deadline === today ? 0 : t.deadline && t.deadline < today ? 1 : 2;
    const sorted = all.sort((a, b) => rank(a) - rank(b) || by(a, b)), top = sorted.slice(0, 3), rest = sorted.slice(3);
    const quick = rest.filter(t => estimate(info, t) && estimate(info, t) <= SMALL).slice(0, 3);
    return { top, quick, later: rest.filter(t => !quick.includes(t)) };
  }
  // Lukkes en opgave, lukkes dens delopgaver også, så de nævnes ikke hver for sig
  function afternoon(tasks, info, waiting, today, tomorrow) {
    const closed = t => t.done && t.doneAt && new Date(t.doneAt).toDateString() === new Date(today + 'T12:00:00').toDateString();
    const done = tasks.filter(t => t.title && closed(t)), ids = new Set(done.map(t => String(t.id)));
    const parents = new Set(tasks.filter(t => t.parentId && !t.done).map(t => String(t.parentId)));
    const move = tasks.filter(t => t.title && !t.done && t.deadline === today && !parents.has(String(t.id)) && !info.get(String(t.id))?.parked_at);
    return { done: done.filter(t => !ids.has(String(t.parentId))), move, next: morning(tasks, info, waiting, tomorrow).top[0] || null };
  }

  // ── Udskudte opgaver: fristen er rykket mange gange, eller Brian er gået i stå ──
  // Kun opgaver, han har arbejdet på, kan gå i stå. Ellers ville alle de gamle blive det på samme dag
  const LIMITS = { times: 3, days: 7 };
  function deferred(tasks, info, waiting, today, limits = LIMITS) {
    if ([...info.values()].some(m => m.asked_on === today)) return null; // højst én om dagen
    const midday = iso => new Date(iso + 'T12:00:00'), latest = midday(today);
    latest.setDate(latest.getDate() - limits.days + 1); latest.setHours(0);
    return free(tasks, info, waiting).map(t => {
      const m = info.get(String(t.id)), times = m?.defer_count || 0, since = m?.last_progress_at || null;
      return times >= limits.times ? { task: t, times, since } : since && new Date(since) < latest ? { task: t, times: 0, since } : null;
    }).filter(Boolean).sort((a, b) => b.times - a.times || String(a.since).localeCompare(String(b.since)) || by(a.task, b.task))[0] || null;
  }
  return { LIMITS, deferred, minutes, pick, dayPart, morning, afternoon };
})();
if (typeof module !== 'undefined') module.exports = VegaIgang;
