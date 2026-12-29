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
  function workdays(iso, n) {
    while (n > 0) { iso = add(iso, 1); if (![0, 6].includes(new Date(time(iso)).getUTCDay()) && !isHoliday(iso)) n--; }
    return iso;
  }

  const isPaper = a => /^URO\b/.test(a.title);
  const isContest = a => /^(DM|Backgammon|Fodbold|Fiskekonkurrence|Mulig finale)/.test(a.title);
  const name = a => a.title + (a.place ? `, ${a.place}` : '') + (a.round ? ` (${a.round}. runde)` : '');

  // Et hul er en fase uden historie. En invitation, der er kommet (klar), mangler stadig at blive lagt op.
  function find(activities, stories, today, days = DAYS) {
    const holes = [];
    for (const a of activities) {
      const toStart = between(today, a.start_date), sinceEnd = between(a.end_date, today);
      const check = (phase, open, due) => {
        const story = stories.find(s => s.activity_id === a.id && s.phase === phase);
        const received = phase === 'før' && !isPaper(a) && story?.state === 'klar';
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
  return { DAYS, MAX, between, workdays, name, find, texts, letter };
})();
if (typeof module !== 'undefined') module.exports = VegaHuller;
