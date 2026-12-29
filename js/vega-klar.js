// Beder Vega gøre nye opgaver klar (Edge Function vega-prepare). Kræver js/nooty-login.js.
// Siden venter ikke på svaret og viser ingen fejl. Virker Vega ikke, mærkes det ikke i Nooty.
(function () {
  const EVERY_MS = 10 * 60 * 1000;
  const KEY = 'vega_klar_sidst'; // deles af alle faner på enheden

  async function ask() {
    const url = (localStorage.getItem('fb_sb_url') || '').replace(/\/$/, ''), key = localStorage.getItem('fb_sb_key') || '';
    if (!url || !key || !window.NootyLogin?.token() || !navigator.onLine) return 0;
    localStorage.setItem(KEY, Date.now());
    try {
      const r = await NootyLogin.fetch(url + '/functions/v1/vega-prepare', {
        method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: '{}',
      });
      return r.ok ? (await r.json()).started : 0;
    } catch (e) { return 0; }
  }
  const due = () => Date.now() - (+localStorage.getItem(KEY) || 0) >= EVERY_MS;
  if (!document.currentScript.hasAttribute('data-kun-kald')) {
    setTimeout(() => { if (due()) ask(); }, 15000); // lad siden hente sit eget først
    setInterval(() => { if (due()) ask(); }, 60 * 1000);
  }
  window.VegaKlar = { ask };
})();
