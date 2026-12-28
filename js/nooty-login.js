// Login til Nooty (index.html, wall.html og cover.html).
//
// Siderne kalder Supabase med brugerens login i stedet for kun den offentlige nøgle.
// Login gemmes i browseren og fornyes af sig selv, så man normalt kun logger ind én gang
// pr. enhed. Adgangskoden gemmes ikke.
//
// Brug:
//   await NootyLogin.require();        // viser login-boksen, hvis man ikke er logget ind
//   NootyLogin.fetch(url, opts);       // som fetch, men med brugerens login i Authorization
//   NootyLogin.token();                // den aktuelle adgangsnøgle eller null
//   NootyLogin.onToken(token => ...);  // kaldes, hver gang nøglen fornyes
//
// Uden login afviser NootyLogin.fetch kaldet. Det er med vilje: når tabellerne er lukkede,
// svarer Supabase med en TOM liste i stedet for en fejl, og så ville skærmen se tom ud.
// Et element med attributten data-nooty-login viser, hvem der er logget ind, og "Log ud".
(function () {
  const KEY = 'nooty_login';
  const MARGIN_MS = 60 * 1000; // forny, når der er under et minut tilbage
  const listeners = [];
  let waiting = [];            // venter på login
  let refreshing = null;
  let box = null;

  const config = () => ({
    url: (localStorage.getItem('fb_sb_url') || '').replace(/\/$/, ''),
    key: localStorage.getItem('fb_sb_key') || '',
  });

  function read() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      return s && s.access && s.refresh && s.url === config().url ? s : null;
    } catch (e) { return null; }
  }
  const isFresh = s => !!s && Date.now() < s.expires - MARGIN_MS;

  function store(data) {
    const s = {
      url: config().url,
      access: data.access_token,
      refresh: data.refresh_token,
      expires: Date.now() + (data.expires_in || 3600) * 1000,
      email: data.user?.email || read()?.email || '',
    };
    localStorage.setItem(KEY, JSON.stringify(s));
    announce(s);
    return s;
  }

  function announce(s) {
    hideBox();
    renderStatus();
    listeners.forEach(cb => { try { cb(s.access); } catch (e) { console.warn('NootyLogin:', e); } });
    const list = waiting; waiting = [];
    list.forEach(resolve => resolve());
  }

  async function authCall(path, body, bearer) {
    const { url, key } = config();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      return await fetch(`${url}/auth/v1/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: key, ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
        body: JSON.stringify(body || {}),
        signal: controller.signal,
      });
    } finally { clearTimeout(timer); }
  }

  // Kun én fane ad gangen må forny, ellers kan fanerne gøre hinandens fornyelse ugyldig.
  async function withLock(fn) {
    let started = false;
    try {
      return await navigator.locks.request('nooty-login', () => { started = true; return fn(); });
    } catch (e) {
      if (started) throw e;
      return fn(); // låse findes ikke her, fx ved en lokal fil
    }
  }

  // usedToken: den nøgle, der lige er blevet afvist. Udeladt = forny kun, hvis den er udløbet.
  function refresh(usedToken) {
    if (!refreshing) {
      refreshing = withLock(async () => {
        const s = read();
        if (!s) throw new Error('Ikke logget ind');
        if (usedToken ? s.access !== usedToken : isFresh(s)) return s; // en anden fane har fornyet
        const r = await authCall('token?grant_type=refresh_token', { refresh_token: s.refresh });
        if (r.ok) return store(await r.json());
        if ([400, 401, 403].includes(r.status)) {
          const now = read();
          if (now && now.refresh !== s.refresh) return now;
          signedOut();
          throw new Error('Login er udløbet');
        }
        throw new Error('Login kunne ikke fornyes lige nu (' + r.status + ')');
      }).finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function loginFetch(url, opts = {}) {
    let s = read();
    if (!s) { showBox(); throw new Error('Ikke logget ind'); }
    if (!isFresh(s)) s = await refresh();
    const send = token => fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + token } });
    const r = await send(s.access);
    if (r.status !== 401) return r;
    const renewed = await refresh(s.access);
    return send(renewed.access);
  }

  function requireLogin() {
    if (read()) { renderStatus(); return Promise.resolve(); }
    showBox();
    return new Promise(resolve => waiting.push(resolve));
  }

  function signedOut() {
    localStorage.removeItem(KEY);
    renderStatus();
    showBox();
  }

  async function logout() {
    const s = read();
    signedOut();
    if (s) await authCall('logout?scope=local', {}, s.access).catch(() => {});
  }

  // ── Login-boks ──
  const FIELD = 'width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #c0b6a5;border-radius:8px;background:#fff;color:#201e1d;font:400 16px Figtree,system-ui,sans-serif;';
  const LABEL = 'display:block;margin:12px 0 4px;font-size:13px;font-weight:600;';
  const BUTTON = 'width:100%;margin-top:16px;padding:12px;border:0;border-radius:8px;background:#8c491a;color:#fff;font:600 16px Figtree,system-ui,sans-serif;cursor:pointer;';

  function showBox() {
    if (box || !config().url || !config().key) return;
    box = document.createElement('div');
    box.id = 'nooty-login';
    box.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto;background:#f5ead8;color:#201e1d;font-family:Figtree,system-ui,sans-serif;';
    box.innerHTML = `
      <div role="dialog" aria-modal="true" aria-labelledby="nl-title" style="width:100%;max-width:360px;margin:auto;background:#f9f4ed;border-radius:14px;padding:24px;box-shadow:0 12px 32px rgba(46,43,37,.22);">
        <form id="nl-form">
          <div id="nl-title" style="font:400 26px Caprasimo,Figtree,sans-serif;">Log ind i Nooty</div>
          <label for="nl-email" style="${LABEL}">Mail</label>
          <input id="nl-email" type="email" autocomplete="username" required style="${FIELD}">
          <label for="nl-pass" style="${LABEL}">Adgangskode</label>
          <input id="nl-pass" type="password" autocomplete="current-password" required style="${FIELD}">
          <div id="nl-msg" role="alert" style="min-height:18px;margin-top:10px;font-size:14px;color:#a83a2c;"></div>
          <button id="nl-btn" type="submit" style="${BUTTON}margin-top:6px;">Log ind</button>
        </form>
        <details style="margin-top:16px;font-size:13px;">
          <summary style="cursor:pointer;">Skift Supabase-forbindelse</summary>
          <form id="nl-conn">
            <label for="nl-url" style="${LABEL}">Supabase URL</label>
            <input id="nl-url" type="url" required style="${FIELD}">
            <label for="nl-key" style="${LABEL}">Offentlig nøgle</label>
            <input id="nl-key" type="text" autocomplete="off" required style="${FIELD}">
            <button type="submit" style="${BUTTON}">Gem og genindlæs</button>
          </form>
        </details>
      </div>`;
    document.body.appendChild(box);
    const $ = id => box.querySelector('#' + id);
    $('nl-url').value = config().url;
    $('nl-key').value = config().key;
    // Siderne lytter selv på taster (fx pile og mellemrum), så hold tasterne inde i boksen
    box.addEventListener('keydown', e => e.stopPropagation());

    $('nl-form').addEventListener('submit', async e => {
      e.preventDefault();
      const btn = $('nl-btn'), msg = $('nl-msg');
      btn.disabled = true; btn.textContent = 'Logger ind…'; msg.textContent = '';
      let error = '';
      try {
        const r = await authCall('token?grant_type=password', { email: $('nl-email').value.trim(), password: $('nl-pass').value });
        if (r.ok) { store(await r.json()); return; }
        const d = await r.json().catch(() => ({}));
        const code = d.error_code || d.error || '';
        if (code === 'invalid_credentials' || code === 'invalid_grant') error = 'Forkert mail eller adgangskode.';
        else if (code === 'email_not_confirmed') error = 'Brugeren er ikke bekræftet i Supabase endnu.';
        else if (r.status === 429) error = 'For mange forsøg. Vent lidt, og prøv igen.';
        else if (r.status === 401 || r.status === 403) error = 'Supabase afviste nøglen. Tjek forbindelsen herunder.';
        else error = `Login virker ikke lige nu (${r.status}). Prøv igen.`;
      } catch (err) { error = 'Ingen forbindelse. Prøv igen.'; }
      msg.textContent = error;
      btn.disabled = false; btn.textContent = 'Log ind';
    });

    $('nl-conn').addEventListener('submit', e => {
      e.preventDefault();
      localStorage.setItem('fb_sb_url', $('nl-url').value.trim().replace(/\/$/, ''));
      localStorage.setItem('fb_sb_key', $('nl-key').value.trim());
      location.reload();
    });
    $('nl-email').focus();
  }
  function hideBox() { if (box) { box.remove(); box = null; } }

  function renderStatus() {
    const s = read();
    document.querySelectorAll('[data-nooty-login]').forEach(el => {
      el.textContent = '';
      if (!s) return;
      el.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin:8px 0;font-size:12px;';
      const who = document.createElement('span');
      who.textContent = 'Logget ind' + (s.email ? ' som ' + s.email : '');
      const out = document.createElement('button');
      out.type = 'button'; out.className = 'btn btn-secondary secondary'; out.textContent = 'Log ud';
      out.addEventListener('click', logout);
      el.append(who, out);
    });
  }

  // Login, log ud og fornyelse i en anden fane slår også igennem her
  window.addEventListener('storage', e => {
    if (e.key !== KEY) return;
    const s = read();
    if (s) announce(s); else { renderStatus(); showBox(); }
  });

  // Realtime bruger nøglen løbende, så forny den i god tid på sider, der altid står tændt
  setInterval(() => {
    const s = read();
    if (s && Date.now() > s.expires - 5 * MARGIN_MS) refresh(s.access).catch(e => console.warn('NootyLogin:', e.message));
  }, 60 * 1000);

  window.NootyLogin = {
    require: requireLogin,
    fetch: loginFetch,
    token: () => read()?.access || null,
    onToken: cb => { listeners.push(cb); },
    logout,
  };
})();
