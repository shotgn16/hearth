// Opens the Android app again and again, the ways people do, and checks every screen really loads (styling and code).
//   node test/device/starts.mjs [screenshot-dir]
import { createRequire } from 'node:module';
import { execSync, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { _android } = createRequire(import.meta.url)('playwright');
const SERVER = resolve(dirname(fileURLToPath(import.meta.url)), '../../../server');
const SHOTS = process.argv[2] || '/tmp/shots'; mkdirSync(SHOTS, { recursive: true });
const PKG = 'com.shotgn16.hearth', PORT = 18599, HEARTH = `http://10.0.2.2:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (cmd) => { try { return execSync(`adb ${cmd}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return `${e.stdout || ''}${e.stderr || ''}`; } };
process.on('uncaughtException', (e) => { console.log(`Error: ${String(e.message).split('\n').slice(0, 3).join(' ')}`); process.exit(1); });
process.on('unhandledRejection', (e) => { console.log(`Error: ${String(e?.message).split('\n').slice(0, 3).join(' ')}`); });

const env = { ...process.env, DATA_DIR: mkdtempSync(join(tmpdir(), 'hearth-starts-')), PORT: String(PORT) };
execFileSync(process.execPath, ['scripts/seed-demo.js'], { cwd: SERVER, env });
const server = spawn(process.execPath, ['src/index.js'], { cwd: SERVER, env, stdio: 'ignore' }); process.on('exit', () => server.kill());

console.log('  ✓ WebView', (adb('shell dumpsys webviewupdate').match(/Current WebView package.*\n/) || [''])[0].trim(), 'Android', adb('shell getprop ro.build.version.release').trim());
const start = () => adb(`shell am start -W -n ${PKG}/.MainActivity`);
const LOOK = `(() => ({ url: location.href, ready: document.readyState, sheets: [...document.styleSheets].length, stuck: !!document.querySelector('#starting'), text: (document.body?.innerText || '').replace(/\\s+/g, ' ').slice(0, 60),
  files: performance.getEntriesByType('resource').map((e) => e.name.split('/').pop() + ':' + e.responseStatus + ':' + Math.round(e.duration)).slice(0, 12).join(' ') }))()`;
// (a new connection each time: the old one can't see that Android has rebuilt the screen)
let device;
const page = async () => { await device?.close().catch(() => {}); [device] = await _android.devices(); device.setDefaultTimeout(30000); for (let i = 0; i < 3; i++) { const w = await device.webView({ pkg: PKG }, { timeout: 20000 }).catch(() => null); const p = w && await Promise.race([w.page(), sleep(15000).then(() => null)]).catch(() => null); if (p) return p; } return null; };
let failures = 0, n = 0;
async function check(what, seconds = 25) {
  let last = 'no page to look at';
  for (const t = Date.now(); Date.now() - t < seconds * 1000; await sleep(700)) {
    const p = await page(); if (!p) continue;
    const s = await Promise.race([p.evaluate(LOOK), sleep(5000).then(() => null)]).catch((e) => ({ error: e.message.slice(0, 100) }));
    if (s) last = JSON.stringify(s);
    if (s && !s.error && !s.stuck && s.sheets > 0 && s.text) return true;
  }
  failures += 1; console.log(`  ✗ ${what}: ${last}`);
  adb(`exec-out screencap -p > ${SHOTS}/fail-${++n}.png`);
  console.log(adb('logcat -d -v brief').split('\n').filter((l) => /apacitor|chromium|cr_|Console|AndroidRuntime|WebView|hearth/i.test(l) && !/ClearcutLogger|Finsky/.test(l)).slice(-25).map((l) => `    > ${l.slice(0, 230)}`).join('\n'));
  return false;
}
async function many(what, times, go) { let good = 0; for (let i = 0; i < times; i++) { adb('logcat -c'); await go(i); if (await check(`${what} (${i + 1})`)) good += 1; if (failures > 5) break; } console.log(`  ${good === times ? '✓' : '✗'} ${what}: ${good} of ${times}`); }
const goto = async (url) => { const p = await page(); await Promise.race([p?.evaluate((u) => { location.href = u; }, url), sleep(4000)]).catch(() => {}); await sleep(1500); };

await many('closed and opened', 8, async () => { adb(`shell am force-stop ${PKG}`); start(); });
await many('left and came back', 5, async () => { adb('shell input keyevent HOME'); await sleep(1500); start(); });
await many('back button, then opened', 5, async () => { adb('shell input keyevent BACK'); await sleep(1500); start(); });
await many('AI models from the first screen', 4, () => goto('http://localhost/index.html?models=1'));
await many('Hearth on this phone', 4, async (i) => { await goto(i % 2 ? 'http://localhost/index.html?switch=1' : 'http://localhost/hearth/index.html'); });
await goto('http://localhost/hearth/'); await check('an unknown address');
await many('a server, then back to the app', 6, async (i) => { await goto(i % 2 ? 'http://localhost/index.html?models=1' : `http://localhost/index.html?connect=${encodeURIComponent(HEARTH)}`); });
adb('shell settings put global always_finish_activities 1');
await many('Android closed the screen but kept the app', 6, async () => { adb('shell input keyevent HOME'); await sleep(2000); start(); });
adb('shell settings put global always_finish_activities 0');
await many('Android took its memory back', 4, async () => { adb('shell input keyevent HOME'); await sleep(1500); adb(`shell am kill ${PKG}`); await sleep(1000); start(); });
await many('closed and opened offline', 5, async (i) => { if (!i) adb('shell cmd connectivity airplane-mode enable'); adb(`shell am force-stop ${PKG}`); start(); });
console.log(failures ? `${failures} check(s) failed` : 'All starts passed');
process.exit(failures ? 1 : 0);
