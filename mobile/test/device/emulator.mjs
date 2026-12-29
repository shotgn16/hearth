// The real Android app on an emulator, with real models from Hugging Face and a real Hearth (demo data) on the computer
// running the emulator. See .github/workflows/android-emulator.yml.
//
//   adb install app-debug.apk && adb shell am start -n com.shotgn16.hearth/.MainActivity
//   node test/device/emulator.mjs [screenshot-dir]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { execSync, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { _android } = createRequire(import.meta.url)('playwright');
const SERVER = resolve(dirname(fileURLToPath(import.meta.url)), '../../../server');
const SHOTS = process.argv[2]; if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const PORT = 18599, HEARTH = `http://10.0.2.2:${PORT}`; // the emulator's name for this computer
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures += 1; };
const adb = (cmd) => execSync(`adb ${cmd}`, { encoding: 'utf8' });

const env = { ...process.env, DATA_DIR: mkdtempSync(join(tmpdir(), 'hearth-emulator-')), PORT: String(PORT), OLLAMA_URL: 'http://127.0.0.1:9' };
execFileSync(process.execPath, ['scripts/seed-demo.js'], { cwd: SERVER, env });
const server = spawn(process.execPath, ['src/index.js'], { cwd: SERVER, env, stdio: ['ignore', 'inherit', 'inherit'] });
process.on('exit', () => server.kill());
// A stand-in for PocketPal's "Local API server", at the same address on the phone
createServer((req, res) => {
  if (req.url === '/v1/models') return res.end('{"data":[{"id":"borrowed"}]}');
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const w of ['Hello ', 'from ', 'PocketPal']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
  res.end('data: [DONE]\n\n');
}).listen(8080, '127.0.0.1');
adb('reverse tcp:8080 tcp:8080');

process.on('uncaughtException', (e) => { console.log(`Error: ${String(e.message).split('\n').slice(0, 3).join(' ')}`); process.exit(1); });
const [device] = await _android.devices();
device.setDefaultTimeout(120000);
const open = async () => (await device.webView({ pkg: 'com.shotgn16.hearth' }, { timeout: 120000 })).page();
let page = await open();
const shot = async (n) => { if (SHOTS) writeFileSync(`${SHOTS}/${n}.png`, await device.screenshot()); };
const until = async (what, ms = 60000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(500)) { try { if (await what()) return true; } catch { /* the page is changing */ } } return false; };
// (as one piece of source: the app's own pages don't allow code made from text)
const inApp = (src, a) => page.evaluate(`(async (a) => { const m = await import('/local-ai.js'); ${src} })(${JSON.stringify(a ?? null)})`);
const tap = (sel) => page.evaluate((s) => document.querySelector(s).click(), sel); // (Playwright misjudges an emulator web view's visible area)

console.log('Start');
let started = false;
for (let i = 0; i < 6 && !started; i++) { // a new emulator is slow, and may replace the web view's page while it starts
  started = await Promise.race([until(() => page.evaluate(() => !!document.querySelector('#models')), 30000), sleep(40000).then(() => false)]);
  if (!started) {
    console.log('    ✗? not yet:', page.url(), await Promise.race([page.evaluate(() => `${document.readyState} native=${!!window.Capacitor?.isNativePlatform?.()} plugin=${!!window.Capacitor?.Plugins?.LocalAI} | ${document.body?.innerText.slice(0, 150)}`), sleep(5000).then(() => 'no answer')]).catch((e) => e.message));
    page = await Promise.race([open(), sleep(60000).then(() => page)]);
  }
}
ok(started, 'the app starts, and offers AI models before connecting');
await tap('#models');
await until(() => page.evaluate(() => !!document.querySelector('.card.best')));
const info = await inApp('return m.info();');
console.log('   ', JSON.stringify(info));
ok(info.gguf && info.litertlm && info.memory > 3e9 && info.free > 3e9, 'it sees the memory, storage and both engines');
await shot('1-models');

async function fetchModel(name, kind, repo, match) {
  console.log(name);
  const id = await inApp(`await m.setConfig({ wifiOnly: false }); const { files } = await m.files(a.repo, a.kind, 'android');
    const f = files.find((x) => new RegExp(a.match).test(x.file)); return m.download({ ...f, name: a.name });`, { repo, kind, match, name });
  for (const start = Date.now(); ; await sleep(2000)) {
    const x = (await inApp('return (await m.installed()).find((i) => i.id === a);', id)) || {};
    if (x.state === 'ready') { ok(x.size > 1e8, `downloaded and checked (${Math.round(x.size / 1e6)} MB)`); return id; }
    if (x.state === 'error' || Date.now() - start > 15 * 60000) { ok(false, `${id}: ${x.state} ${x.error || ''}`); return null; }
  }
}
const ask = (model) => inApp(`try { const c = await m.getConfig(); let pieces = 0; const r = await m.generate(await m.info(), { ...c, model: a }, [{ role: 'user', content: 'What is the capital of France?' }], { maxTokens: 200, temperature: 0.2, onText: () => { pieces += 1; } }); return { ...r, pieces }; } catch (e) { return { error: e.message, text: '' }; }`, model);
const says = (r) => (r.error ? `ERROR ${r.error}` : `“${r.text.replace(/\s+/g, ' ').slice(0, 120)}” [${r.tokens} tokens, ${(r.tokens / (r.writeMs / 1000)).toFixed(1)}/s, ${r.backend}]`);
const models = [];
for (const m of [['Google AI Edge with LiteRT-LM', 'litertlm', 'litert-community/Qwen3-0.6B', '^Qwen3-0.6B.litertlm$'], ['GGUF with llama.cpp', 'gguf', 'unsloth/Qwen3.5-0.8B-GGUF', 'Q4_K_M']]) {
  const id = await fetchModel(...m); if (!id) continue; models.push(id);
  const r = await ask(id); ok(/paris/i.test(r.text) && r.pieces >= 2, `answers as it writes: ${says(r)}`);
}
console.log('PocketPal');
const p = await ask('pocketpal'); ok(p.text === 'Hello from PocketPal', `borrows its model: ${says(p)}`);

console.log('Inside Hearth');
await inApp("await m.setConfig({ model: a, use: 'always', summary: true });", models.at(-1));
await page.evaluate((h) => { location.href = `/index.html?connect=${encodeURIComponent(h)}`; }, HEARTH);
ok(await until(() => page.url().startsWith(HEARTH) && page.evaluate(() => !!document.querySelector('input[type=password]'))), 'connects to Hearth');
ok(await page.evaluate(() => !window.Capacitor?.Plugins?.LocalAI && typeof window.androidBridge === 'undefined'), "Hearth's page can't reach the app's own controls");
await page.evaluate(() => { document.querySelector('input[type=email]').value = 'alex@demo.local'; document.querySelector('input[type=password]').value = 'demo1234'; document.querySelector('form').requestSubmit(); });
await until(() => page.evaluate(() => !!document.querySelector('.shell')));
await page.evaluate(() => location.reload()).catch(() => {});
await until(() => page.evaluate(() => !!document.querySelector('.shell')));
const seen = await page.evaluate(async () => { const m = await import(`${document.baseURI}js/phone-ai.js`); return { name: m.modelName(), active: m.active() }; });
ok(seen.active, `Hearth sees the model on the phone (${seen.name})`);
await page.evaluate(() => { location.hash = '#/ask/new'; });
await until(() => page.evaluate(() => !!document.querySelector('.composer input')));
await page.evaluate(() => { document.querySelector('.composer input').value = 'How much have we spent on groceries this month?'; document.querySelector('.composer').requestSubmit(); });
await until(() => page.evaluate(() => !!document.querySelector('.msg.assistant:not(.pending)')), 9 * 60000);
const answer = await page.evaluate(() => document.querySelector('.msg.assistant')?.innerText || '');
ok(answer.length > 10 && !/Couldn't get an answer/.test(answer), `Ask Hearth is answered by the phone: ${answer.replace(/\s+/g, ' ').slice(0, 220)}`);
await shot('2-ask-hearth');

console.log('Airplane mode');
adb('shell cmd connectivity airplane-mode enable'); await sleep(4000);
await page.evaluate(() => { location.href = 'http://localhost/index.html'; }).catch(() => {});
ok(await until(() => page.evaluate(() => document.querySelector('#offline')?.hidden === false && !!document.querySelector('.note.bad'))), 'Hearth is out of reach, so the app offers to ask offline');
for (const id of models) { const r = await ask(id); ok(/paris/i.test(r.text), `${id}: ${says(r)}`); }
const s = await inApp('return m.summary();');
ok(/free until payday/.test(s?.text || '') && s.origin === HEARTH, 'the encrypted summary can be read by the app');
await tap('#offline');
await until(() => page.evaluate(() => !!document.querySelector('.composer input')));
await page.evaluate(() => { document.querySelector('.composer input').value = 'What is our total balance?'; document.querySelector('.composer').requestSubmit(); });
await until(() => page.evaluate(() => { const m = document.querySelectorAll('.msg'); return m.length === 2 && !document.querySelector('#ask button').disabled; }), 6 * 60000);
const off = await page.evaluate(() => [...document.querySelectorAll('.msg')].at(-1).innerText);
ok(/13,?\d{3}/.test(off), `it knows the balance offline: ${off.replace(/\s+/g, ' ').slice(0, 200)}`);
await shot('3-offline');

console.log('By itself: no server, no internet');
await page.evaluate(() => { location.href = 'http://localhost/index.html?switch=1'; }).catch(() => {});
await until(() => page.evaluate(() => !!document.querySelector('#phone')));
await tap('#phone');
await until(() => page.evaluate(() => !!document.querySelector('[data-go2=fresh]')));
await tap('[data-go2=fresh]');
await page.evaluate(() => { document.querySelector('[name=name]').value = 'Jack'; for (const n of ['p1', 'p2']) document.querySelector(`[name=${n}]`).value = 'a long password'; document.querySelector('form').requestSubmit(); });
ok(await until(() => page.evaluate(() => !!document.querySelector('.shell')), 120000), `sets up in airplane mode ${await page.evaluate(() => document.querySelector('#problem')?.textContent || '')}`);
const api = (p, body) => page.evaluate(async ([path, b]) => { const r = await fetch(`api${path}`, { method: b ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('hl_token')}` }, body: b ? JSON.stringify(b) : undefined }); return JSON.parse(await r.text()); }, [p, body]);
const acc = (await api('/accounts'))[0].id;
await api('/import/commit', { text: 'Date,Description,Amount\n01/12/2026,ZEBRA STORES,-23.40\n02/12/2026,NETFLIX.COM,-10.99\n', account_id: acc });
for (const tab of ['#/money', '#/plan', '#/more', '#/']) { await tap(`a[href="${tab}"]`).catch(() => {}); await sleep(1500); if (!await page.evaluate(() => !!document.querySelector('.shell')).catch(() => false)) { ok(false, `the ${tab} tab opens when tapped`); break; } if (tab === '#/') ok(true, 'every tab opens when tapped'); }
await shot('4-by-itself');
adb('shell am force-stop com.shotgn16.hearth'); // as when the phone kills it: nothing may be lost
adb('shell locksettings set-pin 1234'); // so there's a screen lock to unlock with
adb('shell am start -n com.shotgn16.hearth/.MainActivity');
const reopen = async () => { for (let i = 0; i < 6; i++) { page = await Promise.race([open(), sleep(60000).then(() => page)]); if (await Promise.race([until(() => page.evaluate(() => { if (document.querySelector('[name=password]')) return true; document.querySelector('#phone')?.click(); return false; }), 25000), sleep(30000).then(() => false)])) return true; } return false; };
ok(await reopen(), 'after being closed it opens locked');
const files = adb('exec-out run-as com.shotgn16.hearth sh -c "ls no_backup/hearth no_backup/hearth/data; cat no_backup/hearth/keys no_backup/hearth/data/*"');
ok(/m\d/.test(files) && !/ZEBRA|SQLite format/.test(files), 'nothing in its files can be read');
const unlock = async (pw) => { await page.evaluate((x) => { document.querySelector('[name=password]').value = x; document.querySelector('form').requestSubmit(); }, pw); };
await unlock('not the password');
ok(await until(() => page.evaluate(() => /isn't right/.test(document.querySelector('#problem')?.textContent)), 90000), 'a wrong password is refused');
let t = Date.now(); await unlock('a long password');
ok(await until(() => page.evaluate(() => !!document.querySelector('.shell')), 90000) && (await api('/transactions')).rows.some((x) => /ZEBRA/i.test(x.description)), `the right one opens it, with everything there (${((Date.now() - t) / 1000).toFixed(1)} s)`);
const pin = async () => { await sleep(6000); await shot('5-pin'); adb('shell input text 1234'); adb('shell input keyevent 66'); await sleep(3000); };
const on = page.evaluate(() => window.hearthLocal.setQuick(true).then(() => 'on', (e) => e.message)); await pin();
const quick = await Promise.race([on, sleep(30000).then(() => 'no answer')]);
ok(quick === 'on', `unlocking with the phone's own lock can be switched on (${quick})`);
if (quick === 'on') {
  await page.evaluate(() => { window.hearthLocal.lock(); }).catch(() => {}); await pin();
  ok(await until(() => page.evaluate(() => !!document.querySelector('.shell') && window.hearthLocal.status().then((x) => x.unlocked)), 60000), 'and it opens Hearth');
}
adb('shell locksettings clear --old 1234');
adb('shell cmd connectivity airplane-mode disable'); await sleep(8000);
const web = await page.evaluate(() => window.Capacitor.Plugins.HearthVault.http({ url: 'https://huggingface.co/api/models?limit=1' }).then((r) => r.status, (e) => e.message));
ok(web === 200, `reaches the internet for bank sync and Outlook when there is some (${web})`);
await page.evaluate(() => { location.href = 'http://localhost/index.html?models=1'; }).catch(() => {});
await until(() => page.evaluate(() => !!document.querySelector('[data-model]')));

console.log('Removing');
ok((await inApp('for (const id of a) await m.remove(id); return (await m.installed()).length;', models)) === 0, 'models are removed');
console.log(failures ? `\n${failures} check(s) failed` : '\nAll emulator checks passed');
process.exit(failures ? 1 : 0);
