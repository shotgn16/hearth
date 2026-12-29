// Hearth on this phone, with no server. This page unlocks the phone's encrypted vault, starts Hearth inside the app
// (hearth/server.js, a web worker), and then opens Hearth's usual screens, whose requests go to that worker.
const plugins = window.Capacitor?.Plugins || {}, vault = plugins.HearthVault;
const root = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (s, el = root) => el.querySelector(s);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* not kept */ } } };
const leave = () => { location.href = '/index.html?switch=1'; };
const PIECE = 65536, MIN = 10;

// ---------------------------------------------------------------- the worker
const worker = new Worker('/hearth/server.js');
const waiting = new Map(); let nextRequest = 1; const once = {};
const reply = (name) => new Promise((resolve) => { once[name] = resolve; });
const un64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const to64 = async (blob) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1] || ''); r.onerror = () => reject(r.error); r.readAsDataURL(blob); });

worker.onmessage = async ({ data: m }) => {
  if (m.response) waiting.get(m.response.id)?.(m.response);
  if (m.call) {
    const { id, method, params } = m.call;
    try {
      const result = method === 'commit' ? await vault.commit({ size: params.size, pieces: Math.ceil(params.size / PIECE), chunks: params.chunks }) : await vault.http(params);
      worker.postMessage({ reply: { id, result } });
    } catch (e) {
      worker.postMessage({ reply: { id, error: e.message } });
      if (/is locked/.test(e.message)) location.reload();
    }
  }
  for (const k of ['derived', 'started', 'flushed']) if (k in m && once[k]) { once[k](m); delete once[k]; }
};
worker.onerror = (e) => { console.error(e.message); once.started?.({ started: false, error: "Hearth couldn't start on this phone. Its Android System WebView or iOS may need updating." }); };

/** Hearth's screens use fetch('api/…'): answer those from the worker. */
const webFetch = window.fetch.bind(window);
window.fetch = async (input, options = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, document.baseURI);
  if (url.origin !== location.origin || !url.pathname.startsWith('/hearth/api/')) return webFetch(input, options);
  const id = nextRequest++, { signal } = options;
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let out;
    const body = new ReadableStream({ start: (c) => { out = c; }, cancel: () => stop() });
    const stop = () => { waiting.delete(id); worker.postMessage({ abort: id }); };
    signal?.addEventListener('abort', () => { stop(); reject(signal.reason); try { out.error(signal.reason); } catch { /* finished */ } });
    waiting.set(id, (r) => {
      if (r.head) resolve(new Response([204, 304].includes(r.head.status) ? null : body, r.head));
      if (r.chunk?.length) out.enqueue(r.chunk);
      if (r.end) { waiting.delete(id); out.close(); }
    });
    worker.postMessage({ request: { id, method: options.method || 'GET', path: url.pathname.slice('/hearth'.length) + url.search, headers: Object.fromEntries(new Headers(options.headers || {})), body: options.body ?? undefined } });
  });
};
async function api(path, body) {
  const r = await fetch(`api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j;
}

// ---------------------------------------------------------------- passwords
const newKdf = () => ({ N: 65536, r: 8, p: 1, maxmem: 0, salt: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))) });
async function keyFrom(password, kdf) { const p = reply('derived'); worker.postMessage({ derive: { password, kdf } }); return (await p).derived; }

// ---------------------------------------------------------------- screens
const screen = (html) => { root.innerHTML = `<div class="auth" style="padding-left:20px;padding-right:20px"><img src="icon.svg" width="56" height="56" alt="">${html}</div>`; };
const problem = (e) => { const box = $('#problem'); if (box) { box.textContent = e.message || String(e); box.hidden = false; } };
const busy = (form, text) => { const b = form.querySelector('button:not([type=button])'), label = b.textContent; b.disabled = true; b.textContent = text; return () => { b.disabled = false; b.textContent = label; }; };
const PROBLEM = '<p id="problem" class="small" role="alert" style="color:#b4432f;font-weight:600" hidden></p>';
const password = (name, label, fresh) => `<label class="f"><span>${label}</span><input type="password" name="${name}" required minlength="${fresh ? MIN : 1}" autocomplete="${fresh ? 'new-password' : 'current-password'}"></label>`;

async function lockScreen(status) {
  screen(`<h1>Hearth is locked</h1>${PROBLEM}
    ${status.quick ? '<button class="btn" id="quick" style="width:100%">Unlock</button><p class="muted small" style="margin:14px 0">or use your password</p>' : ''}
    <form>${password('password', 'Password')}<button class="btn ${status.quick ? 'soft' : ''}" style="width:100%">Unlock with password</button></form>
    <p class="small" style="margin-top:22px"><button class="link btn small ghost" id="leave">Use a Hearth server instead</button><button class="link btn small ghost" id="forgot">Forgotten password?</button></p>`);
  $('#leave').onclick = leave;
  $('#forgot').onclick = forgotten;
  $('form').onsubmit = async (e) => {
    e.preventDefault(); const done = busy(e.target, 'Unlocking…');
    try { openHearth(await vault.unlock({ kek: await keyFrom(e.target.password.value, status.kdf) })); } catch (err) { done(); problem(err); e.target.password.select(); }
  };
  if (!status.quick) { $('[name=password]').focus(); return; }
  const quick = async () => { try { openHearth(await vault.unlockQuick()); } catch (e) { if (e.message !== 'cancelled') { problem(e); if (/has changed/.test(e.message)) $('#quick').remove(); } } };
  $('#quick').onclick = quick; quick();
}

function forgotten() {
  screen(`<h1>Forgotten password</h1><p class="muted">Nobody can open Hearth on this phone without your password${' '}or your phone's unlock, so the password can't be reset.</p>
    <p class="muted">You can delete what's here and start again, from a backup or by copying from your Hearth server.</p>
    <button class="btn" id="back" style="width:100%">Try again</button><p style="margin-top:14px"><button class="btn soft" id="wipe" style="width:100%">Delete everything on this phone</button></p>`);
  $('#back').onclick = () => location.reload();
  $('#wipe').onclick = async () => { if (confirm('Delete all of Hearth\'s data on this phone? This can\'t be undone.')) { await vault.destroy(); store.set('hl_token', null); location.reload(); } };
}

function welcome() {
  screen(`<h1>Hearth on this phone</h1><p class="muted">Everything is stored on this phone and encrypted. It works with no server and no internet.</p>
    <div style="display:grid;gap:10px"><button class="btn" data-go2="fresh">Start fresh</button><button class="btn soft" data-go2="copy">Copy from my Hearth server</button><button class="btn soft" data-go2="restore">Restore a backup</button></div>
    <p class="small" style="margin-top:22px"><button class="link btn small ghost" id="leave">Use a Hearth server instead</button></p>`);
  $('#leave').onclick = leave;
  root.querySelectorAll('[data-go2]').forEach((b) => { b.onclick = () => setup(b.dataset.go2); });
}

const EXTRA = {
  fresh: '<label class="f"><span>Your name</span><input type="text" name="name" required autocomplete="given-name"></label>',
  copy: `<label class="f"><span>Your Hearth's address</span><input type="text" name="url" required inputmode="url" autocapitalize="off" autocorrect="off" placeholder="192.168.1.20:8484"></label>
    <label class="f"><span>Email you sign in with there</span><input type="email" name="email" required autocomplete="email"></label>
    <label class="f"><span>Password there</span><input type="password" name="theirs" required autocomplete="off"></label>
    <p class="small muted">Be on your home Wi-Fi for this. Your server keeps its own data and isn't changed. The two don't stay in step afterwards.</p>`,
  restore: `<label class="f"><span>Backup file (.hearth)</span><input type="file" name="file" required></label>
    <label class="f"><span>Its passphrase</span><input type="password" name="passphrase" required autocomplete="off"></label>`,
};
function setup(kind) {
  const saved = (() => { try { return JSON.parse(store.get('hearth.servers') || '[]')[0]?.url || ''; } catch { return ''; } })();
  screen(`<h1>${{ fresh: 'Start fresh', copy: 'Copy from your server', restore: 'Restore a backup' }[kind]}</h1>${PROBLEM}
    <form>${EXTRA[kind]}<h3 style="margin:18px 0 6px">A password for this phone</h3>
      ${password('p1', `Password (${MIN} characters or more)`, true)}${password('p2', 'The same again', true)}
      <p class="small muted">It locks everything Hearth keeps here. It can't be reset, so keep it somewhere safe, such as a password manager.</p>
      <button class="btn" style="width:100%">Continue</button></form>
    <p style="margin-top:14px"><button class="link btn small ghost" id="back">Back</button></p>`);
  $('#back').onclick = welcome; if (kind === 'copy') $('[name=url]').value = saved;
  $('form').onsubmit = async (e) => {
    e.preventDefault(); const f = e.target, d = Object.fromEntries(new FormData(f));
    if (d.p1 !== d.p2) return problem(new Error("The two passwords aren't the same."));
    const done = busy(f, kind === 'copy' ? 'Copying…' : kind === 'restore' ? 'Restoring…' : 'Setting up…');
    let made = false;
    try {
      const file = kind === 'restore' ? await d.file.text() : null;
      const kdf = newKdf(), opened = await vault.create({ kek: await keyFrom(d.p1, kdf), kdf }); made = true;
      await startWorker(opened);
      if (kind === 'fresh') await api('/setup', { name: d.name, household: '', email: 'me@this.phone', password: d.p1 });
      if (kind === 'copy') {
        const u = new URL(/^https?:\/\//i.test(d.url.trim()) ? d.url.trim() : `http://${d.url.trim()}`);
        const r = await api('/copy-from-server', { url: `${u.origin}${u.pathname.replace(/\/+$/, '')}`, email: d.email, password: d.theirs });
        if (r.missed) alert(`${r.missed} receipt files couldn't be copied. Everything else is here.`);
      }
      if (kind === 'restore') await api('/restore', { file, passphrase: d.passphrase });
      enter(true);
    } catch (err) {
      if (!made) { done(); return problem(err); }
      // Nothing was saved yet: clear the empty vault and start this step again with what was typed
      await vault.destroy().catch(() => {});
      sessionStorage.setItem('hearth.problem', JSON.stringify({ kind, message: err.message, url: d.url, email: d.email, name: d.name })); location.reload();
    }
  };
}

// ---------------------------------------------------------------- starting
async function startWorker(opened) {
  let image = null;
  if (opened.size) {
    image = new Uint8Array(opened.size);
    for (let i = 0; i < opened.pieces; i++) image.set(un64((await vault.read({ i })).data), i * PIECE);
  }
  const p = reply('started');
  worker.postMessage({ start: { secret: opened.secret, image, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, version: window.HEARTH_VERSION || (/HearthApp\/([\d.]+)/.exec(navigator.userAgent) || [])[1] || '' } });
  const r = await p; if (!r.started) throw new Error(r.error);
}
async function openHearth(opened) {
  screen('<p class="muted">Opening Hearth…</p>');
  try { await startWorker(opened); enter(); } catch (e) { screen(`<h1>Hearth couldn't open</h1><p>${esc(e.message)}</p><button class="btn" id="again">Try again</button>`); $('#again').onclick = () => location.reload(); }
}

let entered = false;
async function enter(isNew) {
  const r = await api('/phone-login');
  if (r.needsSetup) { await vault.destroy(); return location.reload(); } // set-up was interrupted before anything was saved
  store.set('hl_token', r.token); store.set('hearth.last', 'phone');
  await vault.setLockAfter({ minutes: Number(store.get('hearth.lockAfter') || 5) });
  if (isNew) location.hash = '#/';
  entered = true;
  window.hearthPhone = modelPort();
  await import('/hearth/js/app.js');
}

// AI models on this phone: the same requests a Hearth server's page makes (server/web/js/phone-ai.js)
function modelPort() {
  const ai = plugins.LocalAI; if (!ai) return undefined;
  const port = { onmessage: null }, send = (o) => port.onmessage?.({ data: JSON.stringify(o) });
  ai.addListener('text', (text) => send({ text }));
  port.postMessage = async (s) => {
    const { id, method, params } = JSON.parse(s);
    try {
      let result = {};
      if (method === 'info') { const [info, config, list] = await Promise.all([ai.info(), ai.getConfig(), ai.list()]); result = { ...info, config: { ...config, summary: false }, models: list.models.filter((m) => m.state === 'ready') }; } // (no summary: all the data is here)
      else if (['loadModel', 'generate', 'stop', 'unload', 'clearSummary'].includes(method)) result = await ai[method](params) || {};
      send({ id, result });
    } catch (e) { send({ id, error: e.message }); }
  };
  return port;
}

// ---------------------------------------------------------------- what Hearth's screens can ask of the phone
window.hearthLocal = {
  status: () => vault.status(),
  setQuick: (on) => vault.setQuick({ on }),
  lockAfter: () => Number(store.get('hearth.lockAfter') || 5),
  setLockAfter: async (minutes) => { store.set('hearth.lockAfter', String(minutes)); await vault.setLockAfter({ minutes }); },
  lock: async () => { await flush(); await vault.lock(); location.reload(); },
  async changePassword(old, fresh) {
    const { kdf } = await vault.status();
    await vault.unlock({ kek: await keyFrom(old, kdf) }); // checks the old one
    const next = newKdf(); await vault.changePassword({ kek: await keyFrom(fresh, next), kdf: next });
  },
  destroy: async () => { await vault.destroy(); store.set('hl_token', null); store.set('hearth.last', null); leave(); },
  save: async (blob, name) => (await vault.saveFile({ name, type: blob.type || 'application/octet-stream', data: await to64(blob) })).saved,
};
const flush = () => { const p = reply('flushed'); worker.postMessage({ flush: 1 }); return p; };

// Downloads go to the phone's own "save" screen, and links to other sites open in its browser
const click = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function save() {
  if (!this.download || !this.href.startsWith('blob:')) return click.call(this);
  const { href, download } = this;
  return void webFetch(href).then((r) => r.blob()).then((b) => window.hearthLocal.save(b, download)).catch((e) => alert(e.message));
};
document.addEventListener('click', (e) => { const a = e.target.closest?.('a[href]'); if (a && /^https?:/.test(a.href) && new URL(a.href).origin !== location.origin) { e.preventDefault(); vault.openUrl({ url: a.href }).catch((err) => alert(err.message)); } }, true);
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden') return void worker.postMessage({ flush: 1 });
  const s = await vault.status().catch(() => null); // the phone locks Hearth after a while away
  if (s && !s.unlocked && entered) location.reload();
});

// ---------------------------------------------------------------- go
if (!vault) screen('<h1>Not available here</h1><p class="muted">Hearth runs by itself only in the Hearth app on a phone or tablet.</p>');
else {
  const status = await vault.status();
  if (status.unlocked) openHearth(status);
  else if (status.exists) lockScreen(status);
  else {
    const again = JSON.parse(sessionStorage.getItem('hearth.problem') || 'null'); sessionStorage.removeItem('hearth.problem');
    if (!again) welcome(); else { setup(again.kind); for (const k of ['url', 'email', 'name']) if (again[k] && $(`[name=${k}]`)) $(`[name=${k}]`).value = again[k]; problem(new Error(again.message)); }
  }
}
