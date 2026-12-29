// The small part of Express that Hearth's modules use, for running them inside the phone app. Requests don't come
// over a network: worker.js hands them in as { method, path, headers, body } and gets { head, chunk, end } back.
const match = (pattern) => {
  const names = [];
  const re = new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}/?$`);
  return (path) => { const m = re.exec(path); return m && Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1])])); };
};

function Router() {
  const stack = []; // { method, match, prefix, fn }
  const add = (method) => (path, ...fns) => { for (const p of [].concat(path)) for (const fn of fns) stack.push({ method, match: p instanceof RegExp ? (x) => (p.test(x) ? {} : null) : match(p), fn }); return router; };
  function router(req, res, done) {
    let i = 0;
    const next = (error) => {
      const layer = stack[i++];
      if (!layer) return done(error);
      const { method, fn } = layer; const handlesError = fn.length === 4;
      if (!!error !== handlesError) return next(error);
      if (method && method !== req.method) return next(error);
      if (layer.prefix && !(req.path === layer.prefix || req.path.startsWith(`${layer.prefix}/`))) return next(error);
      if (layer.match) { const params = layer.match(req.path); if (!params) return next(error); req.params = params; }
      const full = req.path;
      if (layer.prefix) req.path = full.slice(layer.prefix.length) || '/';
      const go = (e) => { req.path = full; next(e); };
      try { const r = error ? fn(error, req, res, go) : fn(req, res, go); r?.catch?.(go); } catch (e) { go(e); }
    };
    next();
  }
  for (const m of ['get', 'post', 'put', 'patch', 'delete', 'options']) router[m] = add(m.toUpperCase());
  router.use = (a, ...fns) => { const prefix = typeof a === 'string' ? a : null; for (const fn of prefix ? fns : [a, ...fns]) stack.push({ prefix: prefix === '/' ? null : prefix, fn }); return router; };
  return router;
}

class Response {
  constructor(emit) { this.emit = emit; this.statusCode = 200; this.headers = {}; this.sent = false; this.closed = []; }
  status(n) { this.statusCode = n; return this; }
  setHeader(k, v) { this.headers[k.toLowerCase()] = String(v); return this; }
  type(t) { return this.setHeader('Content-Type', { json: 'application/json', html: 'text/html; charset=utf-8', csv: 'text/csv; charset=utf-8', txt: 'text/plain; charset=utf-8' }[t] || t); }
  flushHeaders() { if (!this.sent) { this.sent = true; this.emit({ head: { status: this.statusCode, headers: this.headers } }); } }
  write(x) { this.flushHeaders(); this.emit({ chunk: typeof x === 'string' ? new TextEncoder().encode(x) : new Uint8Array(x) }); }
  end(x) { if (this.done) return; if (x !== undefined) this.write(x); this.flushHeaders(); this.done = true; this.emit({ end: true }); this.close(); }
  send(x) { if (x && typeof x === 'object' && !(x instanceof Uint8Array)) return this.json(x); if (!this.headers['content-type']) this.type(typeof x === 'string' ? 'html' : 'application/octet-stream'); this.end(x ?? ''); return this; }
  json(x) { this.setHeader('Content-Type', 'application/json; charset=utf-8'); this.end(JSON.stringify(x) ?? 'null'); return this; }
  on(event, fn) { if (event === 'close') this.closed.push(fn); return this; }
  close() { for (const fn of this.closed.splice(0)) fn(); } // finished, or the page stopped listening
}

function express() {
  const app = Router();
  app.disable = () => {};
  /** Handle one request; emit() gets { head }, any number of { chunk }, then { end }. Returns the response object. */
  app.handle = ({ method, path, headers = {}, body }, emit) => {
    const url = new URL(path, 'http://localhost'); const res = new Response(emit);
    const type = headers['content-type'] || '';
    let parsed = body;
    if (/json/.test(type)) { try { parsed = body ? JSON.parse(body) : {}; } catch { res.status(400).json({ error: 'That request was not readable' }); return res; } } else if (body === undefined) parsed = {};
    const req = { method, headers, body: parsed, path: url.pathname, originalUrl: path, query: Object.fromEntries(url.searchParams), params: {}, secure: true, socket: { remoteAddress: '127.0.0.1' } };
    app(req, res, (e) => (e ? res.status(e.status || 500).json({ error: e.message }) : res.status(404).json({ error: 'Not found' })));
    return res;
  };
  return app;
}
express.Router = Router; express.json = express.text = () => (req, res, next) => next(); express.static = () => (req, res, next) => next();
module.exports = express;
