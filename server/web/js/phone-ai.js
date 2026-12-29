// AI models on this phone, used by Hearth. Only inside the Hearth phone app.
//
// Hearth's server still does the thinking about WHAT to ask (it has your data); when the phone's model should answer,
// the server sends the request here, the phone runs it, and the answer goes back. So Ask Hearth, reviews, budget
// suggestions and the rest work the same with either AI, and nothing goes to anyone else.
//
// Which model to use is chosen on the app's own "AI models" screen (mobile/www/models.js).
import { state, api, token } from './core.js';
import { createRunner, contextSize, DEFAULTS, POCKETPAL } from './phone-engine.js';

export const inApp = /HearthApp/.test(navigator.userAgent);
export const appOrigin = /iPhone|iPad|Macintosh/.test(navigator.userAgent) ? 'capacitor://localhost' : 'http://localhost';
export const openModels = () => { location.href = `${appOrigin}/index.html?models=1`; };

// ---------- talking to the app: Android gives us window.hearthPhone, iPhones a message handler ----------
const port = window.hearthPhone || window.webkit?.messageHandlers?.hearthPhone;
const waiting = new Map();
const listeners = new Set();
let nextId = 1;
function receive(data) {
  let m; try { m = JSON.parse(data); } catch { return; }
  if (m.text) { listeners.forEach((l) => l(m.text)); return; }
  const w = waiting.get(m.id); if (!w) return;
  waiting.delete(m.id); clearTimeout(w.timer);
  if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result || {});
}
if (window.hearthPhone) window.hearthPhone.onmessage = (e) => receive(e.data);
window.__hearthPhone = receive;

function call(method, params = {}, timeoutMs = 15 * 60000) {
  if (!port) return Promise.reject(new Error('This needs the Hearth phone app.'));
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject, timer: setTimeout(() => { waiting.delete(id); reject(new Error('The phone took too long to answer.')); }, timeoutMs) });
    port.postMessage(JSON.stringify({ id, method, params }));
  });
}
const runner = createRunner({
  loadModel: (o) => call('loadModel', o), generate: (o) => call('generate', o), stop: () => call('stop'), unload: () => call('unload'),
  onText: async (fn) => { listeners.add(fn); },
});

// ---------- what this phone has ----------
export const phone = { info: null, config: { ...DEFAULTS } };
export const modelName = () => (phone.config.model === POCKETPAL ? 'PocketPal' : phone.info?.models?.find((m) => m.id === phone.config.model)?.name || '');
/** Is there a model here that Hearth may use? */
export const active = () => !!modelName() && phone.config.use !== 'off';

export async function initPhone() {
  if (!port) return;
  // A page that isn't allowed to use the phone's AI (or an app too old for it) never gets an answer
  try { phone.info = await call('info', {}, 4000); phone.config = { ...DEFAULTS, ...(phone.info.config || {}) }; } catch { phone.info = null; }
}
/** With a model on the phone, AI features are there even if the household has no Ollama. */
export function withPhone(me) { if (me?.ai && active()) me.ai.enabled = true; return me; }

// ---------- running requests for the server ----------
let relay = null; // { id, close }
let opening = null, idle = null, jobs = 0;
export const progress = { onText: null }; // Ask Hearth shows the answer while it's being written

async function open() {
  const ctl = new AbortController();
  const r = await fetch('api/ai/phone/session', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}` },
    body: JSON.stringify({ model: modelName(), mode: phone.config.use, context: contextSize(phone.info, phone.config) }) });
  if (!r.ok || !r.body) throw new Error("This Hearth can't use the phone's AI yet. Please update Hearth.");
  const reader = r.body.getReader(), dec = new TextDecoder(); let buf = '';
  const ready = Promise.withResolvers ? Promise.withResolvers() : (() => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; })();
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        for (let i; (i = buf.indexOf('\n')) >= 0;) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.type === 'session') { relay = { id: ev.id, close: () => ctl.abort() }; ready.resolve(relay); }
          if (ev.type === 'job') work(ev);
          if (ev.type === 'cancel') runner.stop().catch(() => {});
        }
      }
    } catch { /* closed */ }
    relay = null; ready.reject(new Error('Lost the connection to Hearth.'));
  })();
  return ready.promise;
}

async function work(job) {
  jobs += 1; clearTimeout(idle);
  let answer;
  try {
    const r = await runner.generate(phone.info, phone.config, job.messages, { maxTokens: job.max_tokens, temperature: job.temperature, onText: (t) => { if (job.show) progress.onText?.(t); } });
    answer = { content: r.text, tokens: r.tokens };
    if (r.reason === 'cancelled') answer = { error: 'The phone stopped before finishing. Keep Hearth open while it writes.' };
  } catch (e) { answer = { error: e.message }; }
  await api('/ai/phone/result', { method: 'POST', body: { session: job.session, job: job.id, ...answer } }).catch(() => {});
  jobs -= 1; rest();
}
function rest() { clearTimeout(idle); idle = setTimeout(() => { if (!jobs) relay?.close(); }, 60000); }

/** Headers for an AI request that this phone may be asked to answer. */
export async function phoneHeaders() {
  if (!active()) return {};
  try {
    if (!relay) { opening ||= open().finally(() => { opening = null; }); await opening; }
    clearTimeout(idle); // stays open during the request; work() and done() start the countdown again
    return { 'X-Hearth-Phone': relay.id };
  } catch (e) { if (phone.config.use === 'always') throw e; return {}; }
}
export const phoneDone = rest;

// ---------- a summary to take with you ----------
let summaryAt = 0;
export async function refreshSummary() {
  if (!phone.info || !phone.config.summary || Date.now() - summaryAt < 30 * 60000) return;
  summaryAt = Date.now();
  try { const s = await api('/ai/phone/summary'); await call('saveSummary', { name: state.me.user.name, text: s.text }, 10000); } catch { summaryAt = 0; }
}
export const forgetSummary = () => (phone.info ? call('clearSummary', {}, 3000).catch(() => {}) : Promise.resolve());
