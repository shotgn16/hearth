// The phone app's screens and Hearth itself, in headless Chromium, with a stand-in for the phone's AI engines
// (mobile/plugins/local-ai) and for Hugging Face. No phone, model or internet needed.
//
//   cd mobile && npm run vendor && npm install --no-save playwright && node test/device/screens.mjs [screenshot-dir]
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = dirname(fileURLToPath(import.meta.url)), WWW = resolve(HERE, '../../www'), SERVER = resolve(HERE, '../../../server');
const SHOTS = process.argv[2]; if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const PORT = 18599, HEARTH = `http://127.0.0.1:${PORT}`;
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures += 1; };

// ---- a real Hearth with demo data
const DATA_DIR = mkdtempSync(join(tmpdir(), 'hearth-screens-'));
const env = { ...process.env, DATA_DIR, PORT: String(PORT), HOST: '127.0.0.1', OLLAMA_URL: 'http://127.0.0.1:9' };
execFileSync(process.execPath, ['scripts/seed-demo.js'], { cwd: SERVER, env });
const server = spawn(process.execPath, ['src/index.js'], { cwd: SERVER, env, stdio: 'ignore' });
process.on('exit', () => server.kill());
for (let i = 0; i < 50; i++) { if (await fetch(`${HEARTH}/api/status`).then((r) => r.ok, () => false)) break; await new Promise((r) => setTimeout(r, 200)); }

// ---- the stand-in phone (its state outlives pages, like the real app's)
const GB = 1024 ** 3;
const T = { models: [], config: {}, summary: null, trusted: [], downloads: [], loads: [], prompts: [], token: false, online: true, hearthUp: true, reply: null };
const QWEN = '{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>\n{% endfor %}<|im_start|>assistant\n';
const about = () => ({ platform: 'android', memory: 8 * GB, gguf: true, litertlm: true, threads: 4 });
const lfs = (path, size) => ({ type: 'file', path, size, lfs: { oid: `live-${path}`, size } });
async function native(method, o, say) {
  switch (method) {
    case 'info': return { ...about(), free: 60e9, token: T.token };
    case 'trust': T.trusted = o.origins; return {};
    case 'getConfig': return T.config;
    case 'setConfig': T.config = o; if (!o.summary) T.summary = null; return {};
    case 'getSummary': return { summary: T.summary };
    case 'clearSummary': T.summary = null; return {};
    case 'setToken': T.token = !!o.token; return {};
    case 'list':
      for (const m of T.models) if (m.state === 'downloading') { m.received = Math.min(m.size, m.received + m.size * 0.4); if (m.received >= m.size) m.state = 'checking'; } else if (m.state === 'checking') m.state = 'ready';
      return { models: T.models, free: 60e9 };
    case 'download': T.downloads.push({ ...o.model, wifiOnly: o.wifiOnly }); T.models = T.models.filter((m) => m.id !== o.model.id); T.models.push({ ...o.model, state: 'downloading', received: 0 }); return {};
    case 'remove': T.models = T.models.filter((m) => m.id !== o.id); return {};
    case 'loadModel': T.loads.push(o); if (o.id !== 'pocketpal' && !T.models.some((m) => m.id === o.id && m.state === 'ready')) throw new Error("This model isn't on this device."); return { backend: 'CPU', contextSize: o.contextSize, template: /gguf$/.test(o.id) ? QWEN : '', bos: '', eos: '' };
    case 'generate': {
      const all = o.prompt || o.messages.map((m) => m.content).join('\n'); T.prompts.push(all);
      const text = T.reply ? T.reply(all, T.prompts.length) : 'Put a little aside on payday.';
      for (const w of text.match(/\S+\s*/g) || []) { await say({ request: o.request, text: w, thinking: '' }); }
      return { text, thinking: '', reason: 'stop', tokens: 40, promptTokens: 10, promptMs: 100, writeMs: 2000 };
    }
    case 'http': {
      if (!T.online) throw new Error('Unable to resolve host');
      const u = new URL(o.url), json = (d) => ({ status: 200, data: JSON.stringify(d) });
      if (u.pathname === '/api/models') return json([{ id: 'unsloth/Qwen3.5-2B-GGUF', downloads: 1577049, pipeline_tag: 'image-text-to-text' }, { id: 'x/bge-reranker-GGUF', downloads: 9 }]);
      if (/Qwen3.5-2B-GGUF\/tree/.test(u.pathname)) return json([lfs('Qwen3.5-2B-Q4_0.gguf', 1214873856), lfs('Qwen3.5-2B-Q4_K_M.gguf', 1280835840), lfs('mmproj-F16.gguf', 668227000)]);
      if (/gemma-4-E2B-it-litert-lm\/tree/.test(u.pathname)) return json([lfs('gemma-4-E2B-it.litertlm', 2588147712)]);
      return json({ gated: false });
    }
    default: return {};
  }
}

// What Hearth's own page may do: the same list as `remote` in the plugin
async function remote(method, o, say) {
  if (!T.trusted.includes(HEARTH)) return new Promise(() => {}); // never answers a page it doesn't know
  if (method === 'info') return { ...about(), config: T.config, models: T.models.filter((m) => m.state === 'ready').map(({ id, name, size }) => ({ id, name, size })) };
  if (method === 'saveSummary') { if (!T.config.summary) throw new Error('off'); T.summary = { origin: HEARTH, at: Date.now(), ...o }; return {}; }
  if (['loadModel', 'generate', 'stop', 'unload', 'clearSummary'].includes(method)) return native(method, o, say);
  throw new Error("This version of the Hearth app can't do that.");
}

const browser = await chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks'] }); // (phones' web views don't have this check)
const errors = [];
async function phonePage(options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile HearthApp/1.7.0', serviceWorkers: 'block', ...options });
  const page = await ctx.newPage();
  await page.exposeFunction('__native', async (id, method, o) => {
    try { return { result: await (method.startsWith('page:') ? remote(method.slice(5), o || {}, (e) => page.evaluate(([i, x]) => window.__say(i, x), [id, e])) : native(method, o || {}, (e) => page.evaluate(([i, x]) => window.__say(i, x), [id, e]))) }; } catch (e) { return { error: e.message }; }
  });
  await page.addInitScript((hearth) => {
    if (window.top !== window) return;
    const listeners = [];
    if (location.origin === 'http://localhost') {
      window.__say = (id, e) => listeners.forEach((l) => l(e));
      const go = (m) => async (o = {}) => { const r = await window.__native(0, m, o); if (r.error) throw new Error(r.error); return r.result; };
      const LocalAI = Object.fromEntries(['info', 'trust', 'getConfig', 'setConfig', 'getSummary', 'clearSummary', 'setToken', 'list', 'download', 'remove', 'importModel', 'loadModel', 'generate', 'stop', 'unload'].map((m) => [m, go(m)]));
      LocalAI.addListener = async (n, fn) => { listeners.push(fn); };
      window.Capacitor = { isNativePlatform: () => true, Plugins: { LocalAI, CapacitorHttp: { request: go('http') } } };
    } else if (location.origin === hearth) {
      const port = { onmessage: null, postMessage: async (s) => {
        const { id, method, params } = JSON.parse(s);
        const r = await window.__native(id, `page:${method}`, params);
        port.onmessage?.({ data: JSON.stringify(r.error ? { id, error: r.error } : { id, result: r.result }) });
      } };
      window.__say = (id, e) => port.onmessage?.({ data: JSON.stringify({ text: e }) });
      window.hearthPhone = port;
    }
  }, HEARTH);
  await ctx.route('http://localhost/**', (route) => {
    const p = join(WWW, decodeURIComponent(new URL(route.request().url()).pathname.replace(/\/$/, '/index.html')));
    if (!existsSync(p)) return route.fulfill({ status: 404 });
    return route.fulfill({ body: readFileSync(p), contentType: { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[extname(p)] });
  });
  await ctx.route(`${HEARTH}/**`, (route) => (T.hearthUp ? route.continue() : route.abort()));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (process.env.DEBUG) console.log('    ', m.text()); if (/Content Security Policy/.test(m.text())) errors.push(m.text()); });
  return page;
}
const shot = async (page, n) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${n}.png` }); };
const until = async (what, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms;) { if (await what()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };

console.log('AI models, before connecting to a Hearth');
let page = await phonePage();
await page.goto('http://localhost/');
await page.click('#models');
await page.waitForSelector('.card.best');
ok(/Gemma 4 E2B/.test(await page.textContent('.card.best')), 'one model is marked best for this phone');
await shot(page, 'models-start');
await page.click('.card.best [data-get]');
ok(await until(() => T.downloads.length), 'a suggested model downloads');
ok(T.downloads[0].sha256 === 'live-gemma-4-E2B-it.litertlm' && T.downloads[0].wifiOnly === true && T.downloads[0].url.startsWith('https://huggingface.co/litert-community/'), 'with its current checksum, on Wi-Fi only');
await page.waitForSelector('.model .bar2');
await shot(page, 'models-downloading');
await page.waitForSelector('.model .chip.ok', { timeout: 15000 });
ok(T.config.model === 'gemma-4-E2B-it.litertlm', 'the first model is put to use by itself');
await page.click('[data-do=try]');
await page.waitForSelector('#try >> text=tokens a second');
ok(/payday/.test(await page.textContent('#try')), 'Try it shows an answer and the speed');
await page.click('.sheet [data-close]');
await page.click('[data-skind=gguf]'); await page.fill('#search input', 'qwen'); await page.click('#search button');
await page.click('#found [data-choose]'); await page.waitForSelector('.file');
ok((await page.$$('.file')).length === 2 && /Q4_0.*Best choice/s.test(await page.textContent('.file')), 'search lists the files that run here, with the best marked');
await page.click('.file [data-file]');
await page.waitForSelector('[data-model="Qwen3.5-2B-Q4_0.gguf"] [data-do=use]', { timeout: 15000 });
ok(T.config.model === 'gemma-4-E2B-it.litertlm', "a second model doesn't take over by itself");
await page.locator('.card', { hasText: 'Gemma 3n E2B' }).locator('button').click();
await page.waitForSelector('.sheet >> text=accept the licence'); ok(true, 'models that need an account explain how');
await page.click('.sheet [data-close]');
await page.click('#pocketpal');
ok(await until(() => T.config.model === 'pocketpal'), "PocketPal's model can be borrowed");
await page.click('[data-model="gemma-4-E2B-it.litertlm"] [data-do=use]');
await page.check('[data-opt=summary]');
ok(await until(() => T.config.summary === true && T.config.model === 'gemma-4-E2B-it.litertlm'), 'choices are kept');

console.log('Inside Hearth');
await page.click('#back');
await page.fill('#addr', `127.0.0.1:${PORT}`); await page.click('#manual button');
await page.waitForURL(`${HEARTH}/**`);
ok(T.trusted.includes(HEARTH), 'the Hearth you connect to may use the model');
await page.fill('input[type=email]', 'alex@demo.local'); await page.fill('input[type=password]', 'demo1234'); await page.click('form button.btn');
await page.waitForSelector('.shell');
await page.reload(); await page.waitForSelector('.shell');
ok(await until(() => /free until payday/.test(T.summary?.text || '')), 'the summary is saved on the phone');
await page.goto(`${HEARTH}/#/settings/ai`);
await page.waitForSelector('text=this phone answers instead', { timeout: 15000 });
ok(/Gemma 4 E2B/.test(await page.textContent('#view')), 'Local AI settings show the phone\'s model, and that Ollama is out of reach');
await shot(page, 'hearth-settings');
T.prompts.length = 0;
T.reply = (all, n) => (n === 1 ? '{"tool":"get_budgets","arguments":{}}' : 'You have **£145 left** for groceries this month.');
await page.goto(`${HEARTH}/#/ask/new`);
await page.fill('.composer input', 'How is the grocery budget?'); await page.click('.composer button');
await page.waitForSelector('.msg.assistant:not(.pending) >> text=£145 left');
ok(T.prompts.length === 2 && /Result of get_budgets: .*Groceries/.test(T.prompts[1]), 'Ask Hearth looks up real figures and the phone writes the answer');
ok(!/"tool"/.test(await page.textContent('.msg.assistant')) && (await page.$$('.trace span')).length === 1, 'the lookup shows as a tick, not as code');
await shot(page, 'hearth-ask');
T.reply = () => 'Here you go: {"q":"tesco"}';
const found = await page.evaluate(async () => (await import(`${document.baseURI}js/core.js`)).api('/ai/search', { method: 'POST', body: { q: 'tesco shops' } }));
ok(found.q === 'tesco', 'other AI features use the phone too');
await page.evaluate(() => { location.hash = '#/settings/ai'; }); await page.click('[data-models-screen]');
await page.waitForURL('http://localhost/**'); await page.waitForSelector('.model');
ok(/Hearth/.test(await page.textContent('#back')), 'AI models opens from Hearth, with a way back');

console.log('Away from home, no internet');
T.hearthUp = false; T.online = false;
await page.goto('http://localhost/');
await page.waitForSelector('#offline:not([hidden])', { timeout: 15000 });
ok(/Couldn't reach|No answer/.test(await page.textContent('.note.bad')), 'when Hearth is out of reach, the app offers to ask offline');
await shot(page, 'offline-connect');
T.prompts.length = 0; T.reply = () => 'You have £2,966 free until payday on 25 January.';
await page.click('#offline'); await page.fill('.composer input', 'How much can I spend?'); await page.click('.composer button');
await page.waitForSelector('.msg >> text=£2,966');
ok(/free until payday/.test(T.prompts[0]) && /How much can I spend/.test(T.prompts[0]), 'the answer uses the summary, on the phone alone');
await shot(page, 'offline-ask');
T.hearthUp = true; T.online = true;
await page.goto(`${HEARTH}/`); await page.waitForSelector('.shell');
await page.evaluate(async () => (await import(`${document.baseURI}js/core.js`)).setToken(null));
ok(await until(() => T.summary === null), 'signing out deletes the summary');

console.log('Everywhere else');
const other = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, serviceWorkers: 'block' })).newPage();
other.on('pageerror', (e) => errors.push(e.message));
await other.goto(HEARTH); await other.fill('input[type=email]', 'alex@demo.local'); await other.fill('input[type=password]', 'demo1234'); await other.click('form button.btn');
await other.waitForSelector('.shell'); await other.goto(`${HEARTH}/#/settings/ai`);
await other.waitForSelector('text=On your phone'); ok(true, 'in a browser, Hearth works as before and says where to find phone models');
for (const [width, height, colorScheme] of [[320, 568, 'light'], [412, 915, 'dark'], [820, 1180, 'light']]) {
  const p = await phonePage({ viewport: { width, height }, colorScheme });
  T.models.push({ id: 'long.gguf', name: 'A model with quite a long name (Q4_K_M)', size: 2e9, state: 'error', error: 'The file was damaged on the way. Please download it again.', url: 'https://huggingface.co/a/b/resolve/main/long.gguf' });
  await p.goto('http://localhost/index.html?models=1'); await p.waitForSelector('.card.best');
  const over = await p.evaluate(() => [...document.querySelectorAll('main *')].filter((x) => x.getBoundingClientRect().right > innerWidth + 1).slice(0, 4).map((x) => x.className || x.tagName));
  ok(!over.length, `fits ${width}px${over.length ? `: ${over.join(', ')}` : ''}`);
  await shot(p, `fit-${width}`); T.models = T.models.filter((m) => m.id !== 'long.gguf'); await p.context().close();
}
ok(!errors.length, `no script errors${errors.length ? `: ${errors.slice(0, 4).join(' | ')}` : ''}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll screen checks passed');
process.exit(failures ? 1 : 0);
