// Builds the Hearth web server: security headers, the API (from the feature modules) and the web app.
const express = require('express');
const { db, q } = require('./core/db');
const auth = require('./core/auth');
const { securityHeaders } = require('./core/security');
const { mountWeb } = require('./core/web');

function createApp({ modules = require('./modules') } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  // A backup holds every receipt, so it can be large. Only an empty Hearth accepts one.
  const big = express.json({ limit: '1gb' });
  app.use('/api/restore', (req, res, next) => (q.get('SELECT 1 FROM users LIMIT 1') ? next() : big(req, res, next)));
  app.use(express.json({ limit: '60mb' }));
  app.use(express.text({ limit: '60mb', type: ['text/*', 'application/x-ofx'] }));

  // ---- each module's own tables (CREATE TABLE IF NOT EXISTS …), created once at start-up ----
  for (const m of modules) if (m.schema) db.exec(m.schema);

  // ---- API: public routes first, then sign-in, then everything else ----
  const api = express.Router();
  for (const m of modules) if (m.publicRoutes) m.publicRoutes(api);
  api.use(auth.authMiddleware);
  for (const m of modules) if (m.routes) m.routes(api);
  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: `No such endpoint: ${req.method} ${req.originalUrl}` }));
  app.use('/api', (e, req, res, next) => { console.error(e); res.status(e.status || 500).json({ error: e.message }); });

  // Before a Home Assistant backup: fold the write-ahead log into the main database file (localhost only)
  app.get('/internal/checkpoint', (req, res) => {
    const ip = String(req.socket.remoteAddress || '').replace('::ffff:', '');
    if (!['127.0.0.1', '::1'].includes(ip)) return res.status(403).end();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); res.send('ok');
  });

  // ---- the web app ----
  mountWeb(app);
  return app;
}

module.exports = { createApp };
