// Optagelse af tale til Vega. Bruges af vega-taletest.html og senere af vega.html.
//
//   await VegaTale.start({ onLimit });   // spørger om mikrofonen og begynder at optage
//   const { audio, seconds } = await VegaTale.stop();   // audio: WAV (16 kHz mono) som base64
//   VegaTale.cancel();                   // stop uden at bruge optagelsen
//
// Fejl har en dansk tekst i message, som kan vises direkte. Lydbehandlingen er den samme som i voice.js.
(function () {
  const RATE = 16000;
  const SILENCE = 0.004;   // under denne lydstyrke (0-1) regnes optagelsen for tavs
  const MIN_SECONDS = 0.6;
  const MAX_SECONDS = 60;
  let current = null;

  async function start({ onLimit } = {}) {
    if (current) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Denne browser kan ikke optage lyd.');
    const mine = current = { chunks: [] };
    try {
      mine.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (current !== mine) { release(mine); return; } // fortrudt, mens der blev spurgt om lov
      mine.recorder = new MediaRecorder(mine.stream);
      mine.recorder.ondataavailable = e => { if (e.data.size) mine.chunks.push(e.data); };
      mine.recorder.start();
      mine.startedAt = Date.now();
      mine.limit = setTimeout(() => onLimit?.(), MAX_SECONDS * 1000);
    } catch (e) {
      release(mine);
      if (current === mine) current = null;
      throw new Error(e.name === 'NotAllowedError' ? 'Giv siden lov til at bruge mikrofonen, og prøv igen.'
        : e.name === 'NotFoundError' ? 'Jeg kan ikke finde en mikrofon.'
        : 'Optagelsen kunne ikke starte. Tjek, at mikrofonen ikke bruges af et andet program.');
    }
  }

  function release(r) {
    clearTimeout(r.limit);
    r.stream?.getTracks().forEach(t => t.stop());
  }

  function cancel() {
    const r = current; current = null;
    if (!r) return;
    if (r.recorder && r.recorder.state !== 'inactive') r.recorder.stop();
    release(r);
  }

  async function stop() {
    const r = current;
    if (!r?.recorder) { cancel(); throw new Error('Der er ingen optagelse.'); }
    current = null;
    const seconds = (Date.now() - r.startedAt) / 1000;
    if (r.recorder.state !== 'inactive') {
      await new Promise(done => { r.recorder.onstop = done; r.recorder.stop(); });
    }
    release(r);
    if (seconds < MIN_SECONDS) throw new Error('Det var for kort. Tryk, tal, og tryk igen, når du er færdig.');
    let pcm;
    try { pcm = await toPcm(new Blob(r.chunks, { type: r.recorder.mimeType || 'audio/webm' })); }
    catch (e) { console.warn('VegaTale:', e); throw new Error('Optagelsen kunne ikke læses. Prøv igen.'); }
    if (loudest(pcm) < SILENCE) throw new Error('Mikrofonen fangede næsten ingen lyd. Tjek, at den er slået til.');
    return { audio: toBase64(toWav(pcm)), seconds };
  }

  async function toPcm(blob) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    let decoded;
    try { decoded = await ctx.decodeAudioData(await blob.arrayBuffer()); } finally { ctx.close(); }
    const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * RATE), RATE);
    const src = off.createBufferSource();
    src.buffer = decoded; src.connect(off.destination); src.start();
    return (await off.startRendering()).getChannelData(0);
  }

  // Lydstyrken i det kraftigste stykke på 50 ms. Et gennemsnit ville straffe pauser.
  function loudest(pcm) {
    const size = RATE / 20;
    let max = 0;
    for (let i = 0; i + size <= pcm.length; i += size) {
      let sum = 0;
      for (let j = i; j < i + size; j++) sum += pcm[j] * pcm[j];
      max = Math.max(max, Math.sqrt(sum / size));
    }
    return max;
  }

  function toWav(pcm) {
    const v = new DataView(new ArrayBuffer(44 + pcm.length * 2));
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) {
      const x = Math.max(-1, Math.min(1, pcm[i]));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return new Uint8Array(v.buffer);
  }
  function toBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  window.VegaTale = { start, stop, cancel };
})();
