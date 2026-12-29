// Hearth running by itself on the phone, in headless Chromium: the real bundled server and SQLite, with a stand-in for
// the phone's vault (mobile/plugins/vault). Copies from a real Hearth server, then checks both give the same answers.
//
//   cd mobile && npm run vendor && npm install --no-save playwright && node test/device/phone-only.mjs [screenshot-dir]
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = dirname(fileURLToPath(import.meta.url)), WWW = resolve(HERE, '../../www'), SERVER = resolve(HERE, '../../../server');
const SHOTS = process.argv[2]; if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const PORT = 18598, HEARTH = `http://127.0.0.1:${PORT}`;
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures += 1; };
const until = async (what, ms = 20000) => { for (const t = Date.now(); Date.now() - t < ms;) { try { if (await what()) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 100)); } return false; };

// ---- a real Hearth server to copy from, and a pretend bank
const env = { ...process.env, DATA_DIR: mkdtempSync(join(tmpdir(), 'hearth-copy-')), PORT: String(PORT), HOST: '127.0.0.1', TZ: 'Europe/London' };
execFileSync(process.execPath, ['scripts/seed-demo.js'], { cwd: SERVER, env });
const server = spawn(process.execPath, ['src/index.js'], { cwd: SERVER, env, stdio: 'ignore' });
process.on('exit', () => server.kill());
const bank = http.createServer((req, res) => {
  if (req.method === 'POST') return res.end(`http://user:pass@127.0.0.1:${bank.address().port}/simplefin`);
  if (!req.headers.authorization) return res.writeHead(403).end();
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ errors: [], accounts: [{ id: 'A1', name: 'Everyday', currency: 'GBP', balance: '321.09', 'balance-date': 1767000000, org: { name: 'Pretend Bank' }, transactions: [{ id: 'T1', posted: Math.floor(Date.now() / 1000) - 86400, amount: '-12.34', description: 'GREGGS LEEDS' }] }] }));
}).listen(0, '127.0.0.1');
await until(() => fetch(`${HEARTH}/api/status`).then((r) => r.ok));

// ---- the stand-in vault (outlives pages, like the real app)
const V = { keys: null, unlocked: false, pieces: [], size: 0, commits: 0, chunks: 0, online: true, saved: [], full: false, biometrics: true };
async function vault(method, o) {
  const state = () => (V.unlocked ? { unlocked: true, secret: 'ab'.repeat(32), size: V.size, pieces: V.pieces.length } : { unlocked: false });
  const need = () => { if (!V.unlocked) throw new Error('Hearth is locked.'); };
  switch (method) {
    case 'status': return { ...state(), platform: 'android', exists: !!V.keys, canQuick: V.biometrics, quick: !!V.keys?.quick, kdf: V.keys?.kdf };
    case 'create': if (V.keys) throw new Error('Hearth is already set up on this phone.'); Object.assign(V, { keys: { kek: o.kek, kdf: o.kdf }, unlocked: true, pieces: [], size: 0 }); return state();
    case 'unlock': if (o.kek !== V.keys.kek) throw new Error("That password isn't right."); V.unlocked = true; return state();
    case 'unlockQuick': if (!V.keys.quick) throw new Error('cancelled'); V.unlocked = true; return state();
    case 'setQuick': need(); V.keys.quick = o.on; return {};
    case 'changePassword': need(); Object.assign(V.keys, { kek: o.kek, kdf: o.kdf }); return {};
    case 'lock': V.unlocked = false; return {};
    case 'destroy': Object.assign(V, { keys: null, unlocked: false, pieces: [], size: 0 }); return {};
    case 'read': need(); return { data: V.pieces[o.i] };
    case 'commit': need(); if (V.full) throw new Error('No space left'); V.commits++; V.chunks += o.chunks.length; V.pieces.length = o.pieces; for (const c of o.chunks) V.pieces[c.i] = c.data; V.size = o.size; if (V.pieces.includes(undefined)) throw new Error('piece missing'); return {};
    case 'saveFile': V.saved.push(o); return { saved: true };
    case 'openUrl': V.opened = o.url; return {};
    case 'http': {
      if (!V.online) throw new Error("Can't find that site. Is this phone online?");
      const r = await fetch(o.url, { method: o.method, headers: o.headers, body: o.body ? Buffer.from(o.body, 'base64') : undefined, redirect: o.follow ? 'follow' : 'manual' }).catch((e) => { throw new Error(e.cause?.code || e.message); });
      return { status: r.status, headers: Object.fromEntries(r.headers), url: r.url, body: Buffer.from(await r.arrayBuffer()).toString('base64') };
    }
    default: return {};
  }
}
const model = { prompts: 0 };
async function ai(method, o) {
  if (method === 'info') return { platform: 'android', memory: 8 * 1024 ** 3, free: 9e9, gguf: true, litertlm: true, threads: 4 };
  if (method === 'getConfig') return { model: 'm.litertlm', use: 'backup', context: 8192 };
  if (method === 'list') return { models: [{ id: 'm.litertlm', name: 'Gemma 4 E2B', size: 2e9, state: 'ready' }] };
  if (method === 'getSummary') return { summary: null };
  if (method === 'loadModel') return { backend: 'CPU', contextSize: o.contextSize };
  if (method === 'generate') { model.prompts++; model.last = o.messages.map((m) => m.content).join('\n'); return { text: /Result of get_budgets/.test(model.last) ? 'Groceries has money left.' : '{"tool":"get_budgets","arguments":{}}', thinking: '', reason: 'stop', tokens: 5, writeMs: 10 }; }
  return {};
}

const browser = await chromium.launch(), errors = [], outside = [];
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, timezoneId: 'Europe/London', userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile HearthApp/1.8.0' });
const page = await ctx.newPage();
await page.exposeFunction('__native', async (plugin, method, o) => { try { return { result: await (plugin === 'vault' ? vault : ai)(method, o || {}) }; } catch (e) { return { error: e.message }; } });
await page.addInitScript(() => {
  const make = (plugin, names) => Object.fromEntries(names.map((m) => [m, async (o) => { const r = await window.__native(plugin, m, o); if (r.error) throw new Error(r.error); return r.result; }]));
  window.Capacitor = { isNativePlatform: () => true, Plugins: { HearthVault: make('vault', ['status', 'create', 'unlock', 'unlockQuick', 'setQuick', 'changePassword', 'lock', 'setLockAfter', 'destroy', 'read', 'commit', 'saveFile', 'openUrl', 'http']),
    LocalAI: { ...make('ai', ['info', 'getConfig', 'setConfig', 'list', 'loadModel', 'generate', 'stop', 'unload', 'getSummary', 'trust']), addListener: async () => {} } } };
});
await ctx.route('**/*', (route) => {
  const u = new URL(route.request().url());
  if (u.origin !== 'http://localhost') { outside.push(u.href); return route.abort(); }
  // Like the app's own page server: any address without a file name gets the app's FIRST page, whatever its folder
  const p = join(WWW, /\.\w+$/.test(u.pathname) ? decodeURIComponent(u.pathname) : 'index.html');
  return existsSync(p) ? route.fulfill({ body: readFileSync(p), contentType: { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' }[extname(p)] }) : route.fulfill({ status: 404 });
});
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (process.env.DEBUG) console.log('    ', m.text().slice(0, 400)); if (/Content Security Policy/.test(m.text())) errors.push(m.text().slice(0, 200)); });
page.on('dialog', (d) => d.accept());
const shot = async (n) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${n}.png` }); };
const api = (path, o = {}) => page.evaluate(async ([p, x]) => { const r = await fetch(`api${p}`, { method: x.method || 'GET', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('hl_token')}` }, body: x.body ? JSON.stringify(x.body) : undefined }); return { status: r.status, text: await r.text() }; }, [path, o]);
const get = async (path) => JSON.parse((await api(path)).text);
const shell = () => page.waitForSelector('.shell', { timeout: 30000 });

console.log('Starting fresh');
await page.goto('http://localhost/');
await page.click('#phone');
await page.waitForSelector('[data-go2=fresh]'); await shot('phone-1-welcome');
await page.click('[data-go2=fresh]');
await page.fill('[name=name]', 'Jack'); await page.fill('[name=p1]', 'a long password'); await page.fill('[name=p2]', 'a different one'); await page.click('form button.btn');
ok(/aren't the same/.test(await page.textContent('#problem')), 'the password has to be typed the same twice');
await page.fill('[name=p2]', 'a long password'); await shot('phone-2-password'); await page.click('form button.btn');
await shell(); ok(true, 'Hearth opens, with no server');
ok(/only copy/.test(await page.textContent('#view')) || (await until(async () => /Welcome, Jack/.test(await page.textContent('#view')))), 'signed in as you');
const acc = (await get('/accounts'))[0].id;
const imported = await api('/import/commit', { method: 'POST', body: { text: 'Date,Description,Amount\n01/12/2026,TESCO STORES 3021,-23.40\n02/12/2026,NETFLIX.COM,-10.99\n', account_id: acc } });
ok(/"added":2/.test(imported.text), 'statements import');
const before = V.chunks; await api('/notes/quick', { method: 'POST', body: { text: 'lunch £8.50' } }); await api('/notes', { method: 'POST', body: { text: 'lunch £8.50' } });
ok(V.chunks > before && V.chunks - before < V.pieces.length + 3, `only what changed is saved (${V.chunks - before} pieces)`);
ok(!Buffer.concat(V.pieces.map((p) => Buffer.from(p, 'base64'))).subarray(0, 4).equals(Buffer.alloc(4)), 'the vault holds the database');
V.full = true; const failed = await api('/tags', { method: 'POST', body: { name: 'x', color: '#fff' } }); V.full = false;
ok(failed.status === 507 && /couldn't be saved/.test(failed.text), "a full phone says so instead of pretending it's saved");

console.log('Locking');
await page.goto('http://localhost/'); // the app was closed and opened again: straight to the lock
await page.waitForURL('**/hearth/index.html*').catch(() => {});
V.unlocked = false; await page.reload(); await page.waitForSelector('[name=password]'); await shot('phone-3-locked');
await page.fill('[name=password]', 'wrong password'); await page.click('form button.btn');
ok(await until(async () => /isn't right/.test(await page.textContent('#problem'))), 'a wrong password is refused');
await page.fill('[name=password]', 'a long password'); await page.click('form button.btn'); await shell();
ok((await get('/transactions')).totals.n >= 2, 'everything is still there after unlocking');
await page.evaluate(() => { location.hash = '#/settings/devices'; }); await page.waitForSelector('#quick', { state: 'attached' }); await shot('phone-4-settings');
await page.click('label.switch:has(#quick)'); await until(() => V.keys.quick);
await page.click('[data-do=password]'); await page.fill('[name=old]', 'a long password'); await page.fill('[name=p1]', 'another long one'); await page.fill('[name=p2]', 'another long one'); await page.click('.sheet button.btn');
ok(await until(() => page.evaluate(() => !document.querySelector('.sheet'))), 'the password can be changed');
await Promise.all([page.waitForNavigation(), page.click('[data-do=lock]')]); await shell();
ok(V.unlocked, 'locks, and opens again with a fingerprint');

console.log('Tapping through it');
const lost = [];
for (const tab of await page.$$eval('.tabbar a, nav a', (l) => [...new Set(l.filter((a) => a.offsetParent).map((a) => a.getAttribute('href')))])) {
  await page.click(`a[href="${tab}"]:visible`); await page.waitForTimeout(600);
  if (!await page.$('.shell') || !page.url().endsWith(tab) || await page.evaluate(() => innerWidth) > 390) { lost.push(tab); await page.goto('http://localhost/hearth/index.html'); await shell(); }
}
await page.goto('http://localhost/hearth/'); ok(await until(async () => /hearth\/index\.html/.test(page.url()) || !!await page.$('#phone')), 'an unknown address restarts the app instead of leaving a dead screen');
await page.goto('http://localhost/hearth/index.html'); if (!V.unlocked) await page.waitForSelector('[name=password]'); await shell();
ok(!lost.length, `every tab opens when tapped${lost.length ? `; these don't: ${lost.join(' ')}` : ''}`);
const more = async () => { await page.click('a[href="#/more"]:visible'); await page.waitForSelector('#view [data-go="#/settings"]'); };
await more(); const links = await page.$$eval('#view [data-go]', (l) => l.map((x) => x.dataset.go)); let bad = 0; const wide = [];
for (const l of links) { await page.click(`#view [data-go="${l}"]`); await page.waitForTimeout(400); if (!await page.$('.shell') || !page.url().endsWith(l)) bad++; const w = await page.evaluate(() => innerWidth); if (w > 390) wide.push(`${l} ${w}`); await more(); }
ok(!wide.length, `every one fits the width of a phone ${wide.join(', ')}`);
ok(links.length > 3 && !bad, `so does everything under More (${links.length} links${bad ? `, ${bad} lost` : ''})`);

console.log('Without internet, and with it');
V.online = false;
ok((await api('/dashboard')).status === 200 && (await api('/insights')).status === 200, 'works with no internet');
const claim = Buffer.from(`http://127.0.0.1:${bank.address().port}/claim`).toString('base64');
V.online = true;
const linked = await api('/connections', { method: 'POST', body: { provider: 'simplefin', name: 'Synci', token: claim, setup_token: claim, credential: claim } });
const sync = await api('/sync-all', { method: 'POST' });
ok(linked?.status === 200 && (await get('/accounts')).some((a) => a.balance === 321.09), `bank sync works from the phone (${linked?.text.slice(0, 120)} / ${sync.status})`);
await page.evaluate(() => { location.hash = '#/ask/new'; }); await page.reload(); await shell(); await page.waitForSelector('.composer input');
await page.fill('.composer input', 'How is the grocery budget?'); await page.click('.composer button');
await page.waitForSelector('.msg.assistant:not(.pending)', { timeout: 20000 });
ok(/Groceries has money left/.test(await page.textContent('.msg.assistant')) && /Result of get_budgets/.test(model.last), 'Ask Hearth uses the model on the phone, with no Ollama');
await page.evaluate(() => { location.hash = '#/settings/data'; }); await page.waitForSelector('#bk');
await page.fill('[name=passphrase]', 'correct horse'); await page.click('#bk button');
ok(await until(() => V.saved.length), 'a backup goes to the phone’s save screen');
const backup = Buffer.from(V.saved[0]?.data || '', 'base64').toString();
ok(/\.hearth$/.test(V.saved[0]?.name) && /aes-256-gcm/.test(backup) && !/TESCO/.test(backup), 'and it is encrypted');

console.log('Copying from a Hearth server');
const wipe = async () => { await page.goto('http://localhost/index.html?switch=1'); Object.assign(V, { keys: null, unlocked: false, pieces: [], size: 0 }); await page.goto('http://localhost/hearth/index.html'); };
await wipe(); await page.click('[data-go2=copy]');
const fill = async (pw) => { await page.fill('[name=url]', `127.0.0.1:${PORT}`); await page.fill('[name=email]', 'alex@demo.local'); await page.fill('[name=theirs]', pw); await page.fill('[name=p1]', 'a long password'); await page.fill('[name=p2]', 'a long password'); await page.click('form button.btn'); };
await fill('wrong'); ok(await until(async () => /Email or password is wrong/.test(await page.textContent('#problem'))) && !V.keys, 'a wrong server password is explained, and nothing is left behind');
await shot('phone-5-copy'); await fill('demo1234'); await shell();
await until(async () => /free until|only copy/.test(await page.textContent('#view'))); await shot('phone-6-home');
const token = (await (await fetch(`${HEARTH}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"alex@demo.local","password":"demo1234"}' })).json()).token;
await fetch(`${HEARTH}/api/sync-all`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }); await api('/sync-all', { method: 'POST' }); // (the same background jobs on both)
const same = [], different = [];
for (const p of ['/transactions?limit=200', '/accounts', '/budgets', '/goals', '/categories', '/tags', '/people', '/users', '/rules', '/events', '/subscriptions', '/insights', '/dashboard', '/inbox', '/tracker/month', '/tracker/history', '/planner', '/yearly', '/forecast', '/budgets/status', '/goals/status', '/watches', '/notes', '/ai/phone/summary']) {
  const theirs = await fetch(`${HEARTH}/api${p}`, { headers: { Authorization: `Bearer ${token}` } }).then(async (r) => ({ status: r.status, text: await r.text() })), mine = await api(p);
  (theirs.text === mine.text && theirs.status === mine.status ? same : different).push(p);
  if (process.env.DEBUG && theirs.text !== mine.text) { let i = 0; while (theirs.text[i] === mine.text[i]) i++; console.log(p, '\n   server', theirs.text.slice(i - 40, i + 100), '\n   phone ', mine.text.slice(i - 40, i + 100)); }
}
ok(!different.length, `the phone gives exactly the server's answers (${same.length} compared${different.length ? `; different: ${different.join(', ')}` : ''})`);
for (const h of ['money', 'plan', 'insights', 'more', 'calendar', 'subscriptions', 'expenses', 'receipts', 'watch', 'notes', 'inbox', 'settings/people', 'settings/banks', 'settings/import', 'settings/workflows', 'settings/email', 'settings/calendars', 'settings/ai', 'settings/integrations', 'settings/app']) { await page.evaluate((x) => { location.hash = `#/${x}`; }, h); await page.waitForTimeout(250); }
ok(!errors.length, `every screen opens without errors${errors.length ? `: ${[...new Set(errors)].slice(0, 4).join(' | ')}` : ''}`);

console.log('Restoring a backup');
await wipe(); await page.click('[data-go2=restore]');
await page.setInputFiles('[name=file]', { name: 'b.hearth', mimeType: 'application/json', buffer: Buffer.from(backup) });
await page.fill('[name=passphrase]', 'correct horse'); await page.fill('[name=p1]', 'a long password'); await page.fill('[name=p2]', 'a long password'); await page.click('form button.btn');
await shell(); ok((await get('/transactions')).rows.some((t) => /TESCO/i.test(t.description)), 'everything comes back from a backup');
ok(!outside.length, `the app's pages contact nobody${outside.length ? `: ${outside.slice(0, 3).join(', ')}` : ''}`);
await browser.close(); bank.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll phone-only checks passed');
process.exit(failures ? 1 : 0);
