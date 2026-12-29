// Lets a model on someone's phone answer instead of Ollama.
//
// The Hearth phone app opens a session (a streamed response that stays open) and adds its id to AI requests in the
// X-Hearth-Phone header. While such a request is being handled, ai.js can send the model's part of the work down the
// session as a "job"; the phone runs it and posts the answer back. Only the person who opened a session can use it.
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { err } = require('../../core/http');

const store = new AsyncLocalStorage();
const sessions = new Map();
const JOB_MS = 10 * 60000;

/** Express handler: opens a session and keeps the response open for jobs. */
function open(req, res) {
  const s = { id: crypto.randomBytes(16).toString('hex'), userId: req.user.id, hid: req.hid, jobs: new Map(), nextJob: 1,
    model: String(req.body.model || 'model').slice(0, 80), mode: req.body.mode === 'always' ? 'always' : 'backup',
    context: Math.max(1024, Math.min(32768, Number(req.body.context) || 4096)) };
  res.setHeader('Content-Type', 'application/x-ndjson'); res.setHeader('Cache-Control', 'no-cache'); res.setHeader('X-Accel-Buffering', 'no');
  s.send = (e) => { try { res.write(`${JSON.stringify(e)}\n`); } catch { /* closed */ } };
  sessions.set(s.id, s);
  s.send({ type: 'session', id: s.id });
  const beat = setInterval(() => res.write('\n'), 20000);
  res.on('close', () => {
    clearInterval(beat); sessions.delete(s.id);
    for (const j of s.jobs.values()) j.reject(new Error('The phone disconnected before it finished. Keep Hearth open while it writes.'));
    s.jobs.clear();
  });
}

function result(req, res) {
  const s = sessions.get(String(req.body.session)), j = s?.userId === req.user.id && s.jobs.get(Number(req.body.job));
  if (!j) throw err('That request is no longer waiting', 404);
  s.jobs.delete(Number(req.body.job));
  if (req.body.error) j.reject(new Error(String(req.body.error).slice(0, 400)));
  else j.resolve({ content: String(req.body.content || ''), tokens: Number(req.body.tokens) || 0 });
  res.json({ ok: true });
}

/** Middleware: remembers which phone (if any) an API request came from while it's being handled. */
function middleware(req, res, next) {
  const s = sessions.get(String(req.headers['x-hearth-phone'] || ''));
  if (!s || s.userId !== req.user.id) return next();
  return store.run({ session: s }, next);
}

const installed = (names, model) => names.some((n) => n === model || n === `${model}:latest`);
/**
 * The phone that should answer this request, or null for Ollama. In "backup" mode that's only when Ollama is off,
 * can't be reached, or doesn't have the model. Decided once per request.
 */
async function forRequest(cfg) {
  const r = store.getStore(); if (!r) return null;
  if (r.session.mode === 'always' || !cfg.enabled) return r.session;
  r.ollama ??= fetch(`${cfg.url}/api/tags`, { signal: AbortSignal.timeout(2500) }).then((x) => (x.ok ? x.json() : null)).then((x) => !!x && installed((x.models || []).map((m) => m.name), cfg.model)).catch(() => false);
  return (await r.ollama) ? null : r.session;
}

/** Ask the phone. show: let the person watch the answer being written. */
function ask(s, messages, { temperature = 0.3, maxTokens = 900, show = false } = {}) {
  return new Promise((resolve, reject) => {
    if (!sessions.has(s.id)) return reject(new Error('The phone is no longer connected.'));
    const id = s.nextJob++;
    const timer = setTimeout(() => { s.jobs.delete(id); s.send({ type: 'cancel' }); reject(new Error('The phone took too long. A smaller model may suit it better.')); }, JOB_MS);
    const end = (fn) => (v) => { clearTimeout(timer); fn(v); };
    s.jobs.set(id, { resolve: end(resolve), reject: end(reject) });
    s.send({ type: 'job', session: s.id, id, messages, temperature, max_tokens: maxTokens, show });
  });
}

// ---------- looking things up ----------
// Models on phones have no built-in tool calling here, so they're told how to ask in plain JSON.
const oneLine = (d) => {
  const p = d.function.parameters || {}, req = p.required || [];
  const args = Object.entries(p.properties || {}).map(([k, v]) => `${k}${req.includes(k) ? '' : '?'}${v.enum ? `: ${v.enum.join('|')}` : v.type === 'number' ? ': number' : ''}`);
  return `- ${d.function.name}(${args.join(', ')}): ${d.function.description.split('. ')[0]}`;
};
const toolGuide = (defs) => `You can look things up. To do that, reply with ONLY one line of JSON and nothing else:
{"tool": "name", "arguments": {"key": "value"}}
You'll be given the result. Then either look up one more thing or write the answer in normal words. Arguments marked ? are optional; dates are YYYY-MM-DD.
${defs.map(oneLine).join('\n')}`;

/** The first complete JSON object in some text, or null */
function firstJSON(text) {
  for (let a = text.indexOf('{'); a >= 0; a = text.indexOf('{', a + 1)) {
    let depth = 0, str = false;
    for (let i = a; i < text.length; i++) {
      const c = text[i];
      if (str) { if (c === '\\') i++; else if (c === '"') str = false; continue; }
      if (c === '"') str = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) { try { return JSON.parse(text.slice(a, i + 1)); } catch { break; } }
    }
  }
  return null;
}
// Small models are careless with dates, and a lookup with a bad one finds nothing, which reads as "you spent nothing".
// "2026-12" becomes the first or last day of that month; anything else that isn't a date is sent back to the model.
const DATE_ARGS = /^(from|to|date|target_date|[ab]_(from|to))$/;
function fixDates(args) {
  const out = { ...args };
  for (const [k, v] of Object.entries(out)) {
    if (!DATE_ARGS.test(k)) continue;
    if (v == null || v === '') { delete out[k]; continue; }
    let d = String(v).trim().slice(0, 10);
    if (/^\d{4}-\d{2}$/.test(d)) d = /(^|_)from$/.test(k) ? `${d}-01` : `${d}-${String(new Date(Date.UTC(+d.slice(0, 4), +d.slice(5), 0)).getUTCDate()).padStart(2, '0')}`;
    const t = new Date(`${d}T12:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(t) || t.toISOString().slice(0, 10) !== d) throw new Error(`"${v}" isn't a date. Write ${k} as YYYY-MM-DD.`);
    out[k] = d;
  }
  return out;
}

/** The lookup a model asked for: { name, args }, or null if it wrote an answer */
function toolCall(text, defs) {
  const j = firstJSON(text); if (!j) return null;
  const name = j.tool || j.name || j.function, args = j.arguments || j.parameters || j.args || {};
  return defs.some((d) => d.function.name === name) ? { name, args: typeof args === 'object' ? args : {} } : null;
}

module.exports = { open, result, middleware, forRequest, ask, toolGuide, toolCall, fixDates, firstJSON };
