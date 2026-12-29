// The computer's side of ios-check.js: starts the app, prints what it reports, and restarts it when asked.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const { PHONE, APP_ID, SHOTS } = process.env; mkdirSync(SHOTS, { recursive: true });
const sim = (...a) => { try { return execFileSync('xcrun', ['simctl', ...a], { encoding: 'utf8' }); } catch (e) { return String(e.message); } };
let failed = 0, shots = 0;
const end = (text, code) => { sim('io', PHONE, 'screenshot', `${SHOTS}/ios-end.png`); console.log(text); process.exit(code); };
http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => {
    res.end(); const m = JSON.parse(body);
    if (m.what) { console.log(`  ${m.good ? '✓' : '✗'} ${m.what}`); if (!m.good) { failed++; end('stopped', 1); } }
    if (m.note) console.log(`    ${m.note}`);
    if (m.next) sim('io', PHONE, 'screenshot', `${SHOTS}/ios-${++shots}.png`);
    if (m.next === 'relaunch') { sim('terminate', PHONE, APP_ID); sim('launch', PHONE, APP_ID); }
    if (m.next === 'done') end(failed ? 'failed' : 'All iPhone checks passed', failed ? 1 : 0);
  });
}).listen(18777, '127.0.0.1', () => console.log('Launch:', sim('launch', PHONE, APP_ID).trim()));
setTimeout(() => end('  ✗ the app never finished', 1), 8 * 60000);
