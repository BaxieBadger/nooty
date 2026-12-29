// Vegas hul-liste: finder aktiviteter, der mangler en historie. Ren kode, ingen AI.
// Bruges af vega.html. Aktiviteterne ligger i tabellen activities, aldrig her i filen.
const VegaHuller = (() => {
  const DAYS = { before: 30, during: 5, after: 5 };   // kan ændres under Indstillinger
  const MAX = 5;
  const time = iso => Date.parse(iso + 'T00:00:00Z');
  const between = (from, to) => Math.round((time(to) - time(from)) / 86400000);
  const add = (iso, n) => new Date(time(iso) + n * 86400000).toISOString().slice(0, 10);
  function easter(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
    const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
    return `${y}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String(n % 31 + 1).padStart(2, '0')}`;
  }
  // Skærtorsdag, langfredag, 2. påskedag, Kristi himmelfart, 2. pinsedag, nytår, jul
  const isHoliday = iso => ['01-01', '12-25', '12-26'].includes(iso.slice(5)) || [-3, -2, 1, 39, 50].includes(between(easter(+iso.slice(0, 4)), iso));
  const isWorkday = iso => ![0, 6].includes(new Date(time(iso)).getUTCDay()) && !isHoliday(iso);
  function workdays(iso, n) {
    while (n > 0) { iso = add(iso, 1); if (isWorkday(iso)) n--; }
    return iso;
  }

  const isPaper = a => /^URO\b/.test(a.title);
  const isCatalog = a => /^(Temadag|Ledernetværk)/.test(a.title); // står i kataloget og får ingen invitation
  const isContest = a => /^(DM|Backgammon|Fodbold|Fiskekonkurrence|Mulig finale)/.test(a.title);
  const name = a => a.title + (a.place ? `, ${a.place}` : '') + (a.round ? ` (${a.round}. runde)` : '');

  // Et hul er en fase uden historie. En invitation, der er kommet (klar), mangler stadig at blive lagt op.
  function find(activities, stories, today, days = DAYS) {
    const holes = [];
    for (const a of activities) {
      const toStart = between(today, a.start_date), sinceEnd = between(a.end_date, today);
      const check = (phase, open, due) => {
        const story = stories.find(s => s.activity_id === a.id && s.phase === phase);
        const received = phase === 'før' && !isPaper(a) && !isCatalog(a) && story?.state === 'klar';
        if (open && (!story || received)) holes.push({ key: `${a.id}:${phase}`, activity: a, phase, story: received ? story : null, due });
      };
      check('før', toStart > 0 && toStart <= days.before, a.start_date);
      if (isPaper(a)) continue; // et blad skal omtales, men ikke dækkes
      check('under', toStart <= days.during && sinceEnd <= 0, a.start_date);
      check('efter', sinceEnd >= 1 && sinceEnd <= days.after, add(a.end_date, days.after));
    }
    return holes.sort((x, y) => x.due.localeCompare(y.due) || x.activity.title.localeCompare(y.activity.title, 'da'));
  }

  function texts({ activity: a, phase, story }) {
    if (phase === 'før' && isPaper(a)) return { ask: 'Er omtalen af det nye nummer på plads?', what: 'omtale',
      questions: ['Holder udgivelsesdatoen?', 'Hvad er den vigtigste historie i nummeret?', 'Må jeg få et billede af forsiden?'] };
    if (phase === 'før' && isCatalog(a)) return { ask: 'Er der styr på det?', what: 'forberedelse', done: 'Ja',
      questions: ['Er alt på plads til dagen?', 'Er der noget, jeg skal lave eller lægge op?'] };
    if (phase === 'før') return { ask: story ? 'Invitationen er kommet. Er den lagt op?' : 'Er invitationen lagt op?', what: 'invitation', invitation: true,
      questions: ['Hvornår er invitationen klar?', 'Vil du sende den til mig, så jeg kan lægge den op?'] };
    if (phase === 'under') return { ask: 'Hvem dækker, og hvem tager billeder?', what: 'dækning og billeder',
      questions: ['Hvem er med på dagen og kan fortælle om den?', 'Hvem tager billeder?', 'Er der noget særligt, vi skal have med?'] };
    return { ask: isContest(a) ? 'Mangler du resultat og billeder?' : 'Mangler du en historie og billeder?', what: isContest(a) ? 'resultat og billeder' : 'historie og billeder',
      questions: [isContest(a) ? 'Hvem vandt?' : 'Hvordan gik det?', 'Hvad var det bedste øjeblik?', 'Har du et billede?'] };
  }
  function letter(hole, person, dateText) {
    const a = hole.activity, when = dateText(a.start_date) + (a.end_date > a.start_date ? ` til ${dateText(a.end_date)}` : '');
    const { questions } = texts(hole);
    return { subject: name(a), body: `Hej${person ? ' ' + person : ''}\n\nDet handler om ${name(a)}, ${when}.\n\n${questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n\nHilsen Brian` };
  }

  // ── Mandagsmødet: højst fem ting at spørge om. Det, der haster mest, kommer først ──
  const MEETING = { day: 1, from: 7, to: 12, start: 'kl. 10' }; // listen er klar fra kl. 7 og vises til kl. 12
  const isMeetingTime = (now, iso) => now.getDay() === MEETING.day && now.getHours() >= MEETING.from && now.getHours() < MEETING.to && !isHoliday(iso);
  function holeQuestion({ activity: a, phase }) {
    if (phase === 'før' && isCatalog(a)) return 'Er der styr på det?';
    if (phase === 'før') return isPaper(a) ? 'Hvad er den vigtigste historie i det nye nummer?' : 'Hvornår kommer invitationen?';
    if (phase === 'under') return 'Hvem dækker, og hvem tager billeder?';
    return isContest(a) ? 'Hvem vandt, og hvem har billeder?' : 'Hvordan gik det, og hvem har billeder?';
  }
  // asks: ubesvarede spørgsmål som { id, person, title, due }. stories: spottede historier.
  // En invitation, der er kommet, skal Brian selv lægge op, så den er ikke et spørgsmål til mødet.
  function agenda(holes, asks, stories, today) {
    const recent = s => s.event_date ? s.event_date >= add(today, -5) : s.created_at.slice(0, 10) >= add(today, -30);
    return [
      ...holes.filter(h => !h.story).map(h => ({ key: h.key, kind: 'punkt', title: name(h.activity), date: h.activity.start_date, question: holeQuestion(h), due: h.due, ref: h })),
      ...asks.map(f => ({ key: f.id, kind: 'svar', title: f.title, question: `Har ${f.person} et svar?`, due: f.due, ref: f })),
      ...stories.filter(s => recent(s) && (s.missing?.length || s.may_publish === 'ukendt')).map(s => ({ key: s.id, kind: 'historie', title: s.title, date: s.event_date,
        question: s.missing?.length ? `Mangler: ${s.missing.join(', ')}` : 'Må den komme ud?', due: s.event_date || '9999', ref: s })),
    ].sort((x, y) => x.due.localeCompare(y.due)).slice(0, MAX);
  }
  // Mandag til søndag. I weekenden er det den kommende uge
  function week(today) {
    const day = new Date(time(today)).getUTCDay(), monday = add(today, day === 6 ? 2 : day === 0 ? 1 : 1 - day);
    return { from: monday, to: add(monday, 6), next: monday > today };
  }
  // Den linje i mødeteksten, hvor noget nævnes. Alle ordene skal stå i teksten, og mindst ét i linjen
  function mention(text, words) {
    const has = (s, w) => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'iu').test(s);
    words = words.filter(Boolean);
    if (!text || !words.length) return '';
    const lines = text.split('\n').filter(l => l.trim()), near = lines.map((l, i) => lines.slice(i, i + 2).join('\n'));
    return (lines.find(l => words.every(w => has(l, w))) || near.find(l => words.every(w => has(l, w))) || '').slice(0, 400);
  }
  const words = a => [a.title.replace(/^(DM|Temadag:)\s+/, ''), (a.place || '').split(',')[0]];
  return { DAYS, MAX, MEETING, between, workdays, isWorkday, name, find, texts, letter, isMeetingTime, agenda, week, mention, words };
})();
if (typeof module !== 'undefined') module.exports = VegaHuller;
