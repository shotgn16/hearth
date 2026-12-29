// All of Hearth, running inside the phone app with no server: the same code as server/src, in a web worker.
//
//   page (mobile/www/phone-hearth.js)  ──  { request }, { abort }, { reply }  ─▶  this worker
//                                      ◀─  { response }, { call }             ──
//
// "call" asks the page to use the phone's vault plugin: saving changed parts of the database (which the phone encrypts),
// and reaching the internet for bank sync, Outlook and price checks (web pages may not contact other sites directly).
import './shims/globals.js';
import initSqlite from '@sqlite.org/sqlite-wasm';
import wasmBinary from '@sqlite.org/sqlite-wasm/sqlite3.wasm';
import database from './database.js';
import hooks from './shims/async-hooks.js';

// ---------- asking the page ----------
let nextCall = 1; const calls = new Map();
const ask = (method, params) => new Promise((resolve, reject) => { const id = nextCall++; calls.set(id, { resolve, reject }); postMessage({ call: { id, method, params } }); });

const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768)); return btoa(s); };
const un64 = (t) => Uint8Array.from(atob(t || ''), (c) => c.charCodeAt(0));

// fetch() for Hearth's own code, through the phone
globalThis.fetch = async (input, { method = 'GET', headers = {}, body, signal, redirect } = {}) => {
  const h = Object.fromEntries(new Headers(headers));
  if (body instanceof URLSearchParams) { h['content-type'] ||= 'application/x-www-form-urlencoded;charset=UTF-8'; body = body.toString(); }
  signal?.throwIfAborted();
  const request = ask('http', { url: String(input), method, headers: h, body: body == null ? null : b64(typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body)), follow: redirect !== 'manual' });
  const r = await (signal ? Promise.race([request, new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason), { once: true }); })]) : request);
  const res = new Response([204, 205, 304].includes(r.status) ? null : un64(r.body), { status: r.status, headers: r.headers });
  Object.defineProperty(res, 'url', { value: r.url || String(input) });
  return res;
};

// ---------- saving ----------
let saving = Promise.resolve();
/** Resolves once every change so far is safely on the phone's storage. */
function save() {
  saving = saving.catch(() => {}).then(async () => {
    const c = database.changes(); if (!c) return;
    await ask('commit', { size: c.size, chunks: c.chunks.map(({ i, data }) => ({ i, data: b64(data) })) });
    c.kept();
  });
  return saving;
}

// ---------- requests ----------
let app, scheduler; const open = new Map(); let aiRequests = 0;
function handle({ id, ...request }) {
  const usesPhone = !!request.headers?.['x-hearth-phone']; if (usesPhone) aiRequests++;
  let queue = Promise.resolve();
  const finish = () => { open.delete(id); if (usesPhone && --aiRequests === 0) hooks.forget(); };
  // Replies wait until what they report is saved, so "Saved" always means saved
  const emit = (part) => {
    queue = queue.then(async () => {
      if (part.end || (part.head && !/ndjson/.test(part.head.headers['content-type'] || ''))) {
        try { await save(); } catch (e) {
          console.error('Saving failed', e);
          if (part.head) { postMessage({ response: { id, head: { status: 507, headers: { 'content-type': 'application/json' } } } }); postMessage({ response: { id, chunk: new TextEncoder().encode(JSON.stringify({ error: `That couldn't be saved on this phone (${e.message}). Check its free storage.` })) } }); postMessage({ response: { id, end: true } }); queue = new Promise(() => {}); finish(); return; }
        }
      }
      postMessage({ response: { id, ...part } });
      if (part.end) finish();
    });
  };
  open.set(id, app.handle(request, emit));
}

// ---------- only on the phone ----------
const phoneModule = { name: 'phone', title: 'This phone', publicRoutes(api) {
  const { q, getSetting, setSetting } = require('../../server/src/core/db');
  const auth = require('../../server/src/core/auth');
  const { wrap, err } = require('../../server/src/core/http');
  // Unlocking the vault is the sign-in: whoever set this phone up is signed in straight away
  api.post('/phone-login', wrap(async (req, res) => {
    const u = q.get('SELECT id FROM users WHERE email=?', getSetting(0, 'phone_user') || '') || q.get("SELECT id FROM users ORDER BY role='admin' DESC, id LIMIT 1");
    if (!u) return res.json({ needsSetup: true });
    q.run('DELETE FROM sessions');
    res.json({ token: auth.createSession(u.id) });
  }));
  // Bring everything across from a Hearth server. It's sealed for this phone alone (server/src/core/sealed.js).
  api.post('/copy-from-server', wrap(async (req, res) => {
    const { Sealed } = require('../../server/src/core/sealed'), copy = require('../../server/src/core/copy');
    const { url, email, password } = req.body;
    const call = async (path, { token, ...o } = {}) => {
      const r = await fetch(`${url}/api${path}`, { ...o, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(o.body ? { body: JSON.stringify(o.body) } : {}) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 404 && path === '/phone-copy') throw err('That Hearth is too old to copy from. Update it to 1.8 or newer first.');
      if (!r.ok) throw err(j.error || `That Hearth answered with an error (${r.status}).`);
      return j;
    };
    const { token } = await call('/login', { method: 'POST', body: { email, password } });
    try {
      const mine = new Sealed(), r = await call('/phone-copy', { method: 'POST', token, body: { publicKey: mine.publicKey } });
      const data = JSON.parse(mine.agree(r.publicKey).open(r.data));
      // Left behind, so the phone doesn't repeat the server's notifications and sensors
      const done = copy.restore(data, { leaveOut: ['homeassistant', 'ntfy', 'hass_sensors'] });
      setSetting(0, 'phone_user', data.user);
      let missed = 0;
      for (let i = 0; i < r.files; i++) { try { const f = JSON.parse(mine.open((await call(`/phone-copy/${r.id}/${i}`, { token })).data)); copy.writeReceipt(f.name, f.data); } catch { missed++; } }
      res.json({ ...done, receipts: r.files - missed, missed });
    } finally { call('/logout', { method: 'POST', token, body: {} }).catch(() => {}); }
  }));
} };

async function start({ secret, image, timezone, version }) {
  Object.assign(process.env, { HEARTH_SECRET_KEY: secret, HEARTH_MODE: 'phone', HEARTH_VERSION: version, TZ: timezone, DATA_DIR: '/data' });
  globalThis.sqlite3ApiConfig = { disable: { vfs: { kvvfs: true, opfs: true, 'opfs-sahpool': true, 'opfs-wl': true } } }; // (the vault does the storing)
  const sqlite3 = await initSqlite({ instantiateWasm: (imports, ready) => { WebAssembly.instantiate(wasmBinary, imports).then((r) => ready(r.instance)); return {}; }, print: () => {}, printErr: () => {} });
  database.start(sqlite3, image);
  const { createApp } = require('../../server/src/app');
  app = createApp({ modules: [phoneModule, ...require('../../server/src/modules')] });
  require('../../server/src/core/upgrade').runUpgrades();
  scheduler = require('../../server/src/jobs/scheduler');
  await save();
  const tick = () => scheduler.tick().catch(() => {}).finally(() => save().catch(() => {}));
  setTimeout(tick, 8000); setInterval(tick, 15 * 60000);
  setInterval(() => save().catch(() => {}), 5000); // progress made during long requests
}

onmessage = async ({ data: m }) => {
  if (m.derive) {
    const { scryptSync } = require('./shims/crypto.js'), { password, kdf } = m.derive;
    postMessage({ derived: b64(new Uint8Array(scryptSync(password.normalize('NFKC'), Buffer.from(kdf.salt, 'base64'), 32, kdf))) });
  }
  if (m.start) { try { await start(m.start); postMessage({ started: true }); } catch (e) { console.error(e); postMessage({ started: false, error: e.message }); } }
  if (m.request) handle(m.request);
  if (m.abort) open.get(m.abort)?.close();
  if (m.reply) { const c = calls.get(m.reply.id); calls.delete(m.reply.id); if (m.reply.error) c?.reject(new Error(m.reply.error)); else c?.resolve(m.reply.result); }
  if (m.flush) { await save().catch(() => {}); postMessage({ flushed: m.flush }); }
};
