// AI requests answered by a model on someone's phone (server/src/modules/ai/phone.js).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer } = require('./helpers');

let h, admin;
before(async () => {
  h = await startServer();
  admin = (await h.call('POST', '/api/setup', { household: 'Test', name: 'Alex', email: 'a@x.test', password: 'password1' })).json.token;
  h.setToken(admin);
  await h.call('PUT', '/api/settings', { ollama: { enabled: false } });
  const acc = (await h.call('GET', '/api/accounts')).json[0].id;
  await h.call('POST', '/api/import/commit', { text: 'Date,Description,Amount\n01/12/2026,TESCO STORES 3021,-23.40\n', account_id: acc });
});
after(async () => { await h.stop(); });

// Behaves like the phone app: opens a session and answers jobs with `answer(job)`
async function phone(answer, { mode = 'backup', context = 8192, token = admin } = {}) {
  const ctl = new AbortController(), jobs = [];
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const r = await fetch(`${h.base}/api/ai/phone/session`, { method: 'POST', signal: ctl.signal, headers, body: JSON.stringify({ model: 'Gemma 4 E2B', mode, context }) });
  const reader = r.body.getReader(), dec = new TextDecoder(); let buf = '', ready;
  const id = new Promise((x) => { ready = x; });
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read(); if (done) return;
        buf += dec.decode(value, { stream: true });
        for (let i; (i = buf.indexOf('\n')) >= 0;) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue;
          const e = JSON.parse(line);
          if (e.type === 'session') ready(e.id);
          if (e.type === 'job') { jobs.push(e); const a = await answer(e, jobs.length); if (a) await fetch(`${h.base}/api/ai/phone/result`, { method: 'POST', headers, body: JSON.stringify({ session: e.session, job: e.id, ...a }) }); }
        }
      }
    } catch { /* closed */ }
  })();
  return { id: await id, jobs, close: () => ctl.abort() };
}
const events = (r) => r.text.trim().split('\n').map((l) => JSON.parse(l));

test('Ask Hearth: the phone looks something up, then answers', async () => {
  const p = await phone((job, n) => (n === 1 ? { content: '```json\n{"tool":"merchant_history","arguments":{"merchant":"Tesco"}}\n```' } : { content: 'You spent £23.40 at Tesco.', tokens: 9 }));
  const ev = events(await h.call('POST', '/api/ai/chat', { message: 'How much at Tesco?' }, { 'X-Hearth-Phone': p.id }));
  assert.deepEqual(ev.map((e) => e.type), ['thread', 'tool', 'done']);
  assert.equal(ev.at(-1).content, 'You spent £23.40 at Tesco.');
  assert.match(p.jobs[1].messages.at(-1).content, /Result of merchant_history: .*23\.4/, 'the real figures went back to the model');
  assert.equal(p.jobs[0].show, true);
  const log = (await h.call('GET', '/api/ai/log')).json[0];
  assert.equal(log.model, 'Gemma 4 E2B (phone)');
  const saved = (await h.call('GET', `/api/ai/threads/${ev[0].id}`)).json;
  assert.equal(saved.messages.at(-1).content, 'You spent £23.40 at Tesco.', 'kept in your conversations');
  p.close();
});

test('careless dates are repaired, or sent back to the model', async () => {
  const asks = ['{"tool":"spending_by_category","arguments":{"from":"2026-12","to":"2026-12"}}', '{"tool":"spending_by_category","arguments":{"from":"last month","to":"2026-02-31"}}'];
  const p = await phone((job, n) => ({ content: asks[n - 1] || 'You spent £23.40.' }));
  await h.call('POST', '/api/ai/chat', { message: 'Groceries in December?' }, { 'X-Hearth-Phone': p.id });
  assert.match(p.jobs[1].messages.at(-1).content, /23\.4/, '"2026-12" covers the whole month');
  assert.match(p.jobs[2].messages.at(-1).content, /isn't a date/);
  p.close();
});

test('suggestions still wait for a tap', async () => {
  const p = await phone((job, n) => (n === 1 ? { content: '{"tool":"propose_budget","arguments":{"name":"Food","amount":300,"period":"monthly","categories":["Supermarkets"]}}' } : { content: 'I have prepared a budget.' }));
  const ev = events(await h.call('POST', '/api/ai/chat', { message: 'Set a food budget' }, { 'X-Hearth-Phone': p.id }));
  assert.equal(ev.find((e) => e.type === 'action').action.status, 'pending');
  assert.equal((await h.call('GET', '/api/budgets')).json.length, 0);
  p.close();
});

test('a phone with little memory gets the figures, not the lookups', async () => {
  const p = await phone(() => ({ content: 'All fine.' }), { context: 4096 });
  await h.call('POST', '/api/ai/chat', { message: 'How are we doing?' }, { 'X-Hearth-Phone': p.id });
  assert.match(p.jobs[0].messages[0].content, /This month by category/);
  assert.doesNotMatch(p.jobs[0].messages[0].content, /"tool"/);
  p.close();
});

test('other AI features use it too, even with chatty JSON', async () => {
  const p = await phone(() => ({ content: 'Sure! Here it is: {"q":"coffee","min":5} Hope that helps.' }));
  const r = await h.call('POST', '/api/ai/search', { q: 'coffee over £5' }, { 'X-Hearth-Phone': p.id });
  assert.deepEqual(r.json, { q: 'coffee', min: '5' });
  p.close();
});

test('problems on the phone are explained', async () => {
  let p = await phone(() => ({ error: 'The model stopped unexpectedly.' }));
  let ev = events(await h.call('POST', '/api/ai/chat', { message: 'Hi' }, { 'X-Hearth-Phone': p.id }));
  assert.deepEqual([ev.at(-1).type, ev.at(-1).message], ['error', 'The model stopped unexpectedly.']);
  p.close();
  p = await phone(() => { p.close(); return null; });
  ev = events(await h.call('POST', '/api/ai/chat', { message: 'Hi' }, { 'X-Hearth-Phone': p.id }));
  assert.match(ev.at(-1).message, /phone disconnected/);
});

test('without the phone, Ollama is still needed', async () => {
  const r = await h.call('POST', '/api/ai/search', { q: 'coffee' });
  assert.match(r.json.error, /switched off/);
});

test('backup mode prefers Ollama while it answers; always mode uses the phone', async () => {
  let up = true;
  const ollama = http.createServer((req, res) => {
    if (!up) return req.socket.destroy();
    res.end(JSON.stringify(req.url === '/api/tags' ? { models: [{ name: 'qwen:7b' }] } : { message: { content: '{"q":"from ollama"}' } }));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => ollama.on('listening', r));
  const set = (model) => h.call('PUT', '/api/settings', { ollama: { enabled: true, url: `http://127.0.0.1:${ollama.address().port}`, model } });
  const search = async (p) => (await h.call('POST', '/api/ai/search', { q: 'x' }, { 'X-Hearth-Phone': p.id })).json.q;
  await set('qwen:7b');
  const backup = await phone(() => ({ content: '{"q":"from phone"}' })), always = await phone(() => ({ content: '{"q":"from phone"}' }), { mode: 'always' });
  assert.equal(await search(backup), 'from ollama');
  assert.equal(await search(always), 'from phone');
  await set('not-installed');
  assert.equal(await search(backup), 'from phone', 'the model Hearth is set to use is missing');
  await set('qwen:7b'); up = false;
  assert.equal(await search(backup), 'from phone', "Ollama can't be reached");
  backup.close(); always.close(); ollama.close();
  await h.call('PUT', '/api/settings', { ollama: { enabled: false } });
});

test("nobody else can use or answer for someone's phone", async () => {
  const p = await phone(() => ({ content: '{"q":"mine"}' }));
  await h.call('POST', '/api/users', { name: 'Sam', email: 's@x.test', password: 'password2' });
  const sam = (await h.call('POST', '/api/login', { email: 's@x.test', password: 'password2' })).json.token;
  h.setToken(sam);
  assert.match((await h.call('POST', '/api/ai/search', { q: 'x' }, { 'X-Hearth-Phone': p.id })).json.error, /switched off/);
  assert.equal(p.jobs.length, 0);
  assert.equal((await h.call('POST', '/api/ai/phone/result', { session: p.id, job: 1, content: 'x' })).status, 404);
  h.setToken(admin);
  p.close();
});

test('the summary for away from home has the figures', async () => {
  const r = await h.call('GET', '/api/ai/phone/summary');
  assert.match(r.json.text, /free until/);
  assert.match(r.json.text, /Budgets \[name, spent, limit/);
  assert.equal((await fetch(`${h.base}/api/ai/phone/summary`)).status, 401);
});
