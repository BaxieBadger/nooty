// Vegas stemme. Edge Function vega-voice sender rå lyd (24 kHz, mono, 16 bit), efterhånden som den
// bliver lavet, og den afspilles med det samme.
//
//   VegaStemme.unlock();                      // i selve trykket, ellers må Safari ikke afspille lyd senere
//   await VegaStemme.say(text, { volume });   // sandt, når lyden er i gang. Kaster en fejl, hvis den ikke kom
//   VegaStemme.playing();                     // sandt, mens der er lyd
//   VegaStemme.pending();                     // sandt, mens lyden er på vej
//   VegaStemme.stop();                        // stopper lyden, også hvis den er på vej
//   VegaStemme.ready();                       // sandt, når browseren tillader lyd
//   VegaStemme.phrase({ message, title, deadline, question, when }); // et svar fra Vega som én sætning
(function () {
  const RATE = 24000;
  const MAX = 300;            // et svar. En opsamling må være 1.000, som er loftet i vega-voice
  const TIMEOUT_MS = 20000;   // så længe ventes der på den første lyd
  const LEAD = 0.15;          // sekunder i forvejen, så små ophold på nettet ikke høres
  let ctx = null, current = null; // current: { request, out, end }

  function stop() {
    current?.request.abort();
    current?.out?.disconnect();
    current = null;
  }

  function unlock() {
    stop();
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback'; // iPhone: lyd, selv om den står på lydløs
      ctx ||= new (window.AudioContext || window.webkitAudioContext)({ sampleRate: RATE });
      ctx.resume();
    } catch (e) { console.warn('VegaStemme:', e); }
  }

  const playing = () => !!current?.end && ctx.currentTime < current.end;
  const pending = () => !!current && !current.end;
  const ready = () => ctx?.state === 'running';
  const short = (text, max) => text.length <= max ? text : text.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';

  // Lægger et stykke lyd i forlængelse af det forrige
  function add(mine, bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), n = bytes.length / 2;
    const buffer = ctx.createBuffer(1, n, RATE), samples = buffer.getChannelData(0);
    for (let i = 0; i < n; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    const source = ctx.createBufferSource(), at = Math.max(mine.end, ctx.currentTime + (mine.end ? 0.02 : LEAD));
    source.buffer = buffer; source.connect(mine.out); source.start(at);
    mine.end = at + buffer.duration;
  }

  async function say(text, { volume = 1, max = MAX } = {}) {
    stop();
    const mine = current = { request: new AbortController(), out: null, end: 0 };
    const timer = setTimeout(() => mine.request.abort(), TIMEOUT_MS);
    try {
      const key = localStorage.getItem('fb_sb_key') || '';
      const r = await NootyLogin.fetch((localStorage.getItem('fb_sb_url') || '').replace(/\/$/, '') + '/functions/v1/vega-voice', {
        method: 'POST', signal: mine.request.signal, headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: short(text, max) }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `Stemmen svarer ikke, som den skal (${r.status}).`);
      if (current !== mine) return false;
      if (ctx?.state !== 'running') throw new Error('Browseren tillod ikke lyden.');
      mine.out = ctx.createGain(); mine.out.gain.value = volume; mine.out.connect(ctx.destination);
      const reader = r.body.getReader();
      let odd = new Uint8Array(0); // et stykke kan slutte midt i en prøve på to bytes
      const next = async () => {
        const { done, value } = await reader.read();
        if (done || current !== mine) return false;
        const all = new Uint8Array(odd.length + value.length);
        all.set(odd); all.set(value, odd.length);
        const even = all.length - all.length % 2;
        odd = all.slice(even);
        if (even) add(mine, all.slice(0, even));
        return true;
      };
      while (!mine.end) if (!(await next())) { if (current !== mine) return false; throw new Error('Der kom ingen lyd.'); }
      (async () => { while (await next()); })().catch(e => { if (current === mine) console.warn('VegaStemme:', e); });
      return true;
    } catch (e) {
      if (current !== mine) return false; // stoppet med vilje
      current = null;
      throw e.name === 'AbortError' ? new Error('Stemmen svarede ikke i tide.') : e;
    } finally { clearTimeout(timer); }
  }

  function dateText(iso) {
    const d = new Date(iso + 'T12:00:00');
    if (isNaN(d)) return iso;
    const o = { weekday: 'long', day: 'numeric', month: 'long' };
    if (d.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    return d.toLocaleDateString('da-DK', o);
  }
  function phrase({ message, title, deadline, question, when }) {
    const what = title ? title.replace(/[.\s]+$/, '') + (deadline ? `, frist ${dateText(deadline)}` : '') : '';
    const first = !what || !message ? message : /[?!]$/.test(message) ? `${message} ${what}.` : `${message.replace(/\.$/, '')}: ${what}.`;
    return [first, when && `Tidspunkt: ${when.replace(/[.\s]+$/, '')}.`, question !== message && question].filter(Boolean).join(' ');
  }

  window.VegaStemme = { say, stop, unlock, playing, pending, ready, phrase };
})();
