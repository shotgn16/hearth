// Backups — Encrypted backups, restoring them into a new Hearth, and copying this household to a phone.
// Each module adds its API routes here; see docs/customising.md.
const { q, setSetting } = require('../../core/db');
const crypto = require('crypto');
const secrets = require('../../core/secrets');
const copy = require('../../core/copy');
const { Sealed } = require('../../core/sealed');
const A = require('../insights/analytics');
const { wrap, err } = require('../../core/http');

// Everything except saved logins, for the unencrypted export
const readable = (hid) => {
  const tables = ['accounts', 'categories', 'transactions', 'tags', 'transaction_tags', 'people', 'rules', 'budgets', 'goals', 'events', 'notes', 'subscriptions', 'subscription_payments', 'email_receipts', 'watches', 'plan_cells', 'saved_views'];
  const out = { exported_at: new Date().toISOString() };
  for (const t of tables) out[t] = t === 'transaction_tags' ? q.all('SELECT tt.* FROM transaction_tags tt JOIN transactions t ON t.id=tt.transaction_id WHERE t.household_id=?', hid) : q.all(`SELECT * FROM ${t} WHERE household_id=?`, hid);
  return out;
};

const transfers = new Map(); // copies on their way to a phone: id → { hid, userId, sealed, files }

// Routes that work before signing in
function publicRoutes(api) {
  // Start a new Hearth from a backup file (only while it's empty)
  api.post('/restore', wrap(async (req, res) => {
    if (q.get('SELECT 1 FROM users LIMIT 1')) throw err('This Hearth already has data. A backup can only be restored into an empty one.', 409);
    res.json(copy.restore(JSON.parse(secrets.decryptWithPassphrase(req.body.file, String(req.body.passphrase || '')))));
  }));
}

// Routes for signed-in users
function routes(api) {
  // Backups are protected with a passphrase you choose (AES-256-GCM, key stretched with scrypt). They hold everything,
  // including saved logins and receipt files, so they can be restored.
  api.post('/backup', wrap(async (req, res) => {
    const pass = String(req.body.passphrase || '');
    const day = A.iso(new Date());
    if (!pass) { if (!req.body.unencrypted) throw err('Choose a passphrase to protect the backup'); res.setHeader('Content-Disposition', `attachment; filename="hearth-backup-${day}.json"`); return res.json(readable(req.hid)); }
    if (pass.length < 8) throw err('Use a passphrase of at least 8 characters');
    if (req.user.role !== 'admin') throw err('Only an admin can download a full backup, because it holds the household\'s saved logins', 403);
    setSetting(req.hid, 'last_backup', day);
    res.setHeader('Content-Disposition', `attachment; filename="hearth-backup-${day}.hearth"`);
    res.type('application/json').send(secrets.encryptWithPassphrase(JSON.stringify(copy.dump(req.hid)), pass));
  }));
  // Open an encrypted backup (to check it, or read it back out)
  api.post('/backup/decrypt', wrap(async (req, res) => {
    const { file, passphrase } = req.body;
    res.type('application/json').send(secrets.decryptWithPassphrase(file, String(passphrase || '')));
  }));

  // Copy to a phone: the phone sends a one-time public key, and everything it gets back is sealed for it alone
  api.post('/phone-copy', wrap(async (req, res) => {
    if (req.user.role !== 'admin') throw err('Only an admin can copy the household to a phone, because the copy holds its saved logins', 403);
    let sealed; try { sealed = new Sealed().agree(req.body.publicKey); } catch { throw err('That request was incomplete. Update the phone app and try again.'); }
    const files = copy.receiptFiles(req.hid), id = crypto.randomBytes(16).toString('hex');
    transfers.set(id, { hid: req.hid, userId: req.user.id, sealed, files, at: Date.now() });
    for (const [k, t] of transfers) if (Date.now() - t.at > 30 * 60000) transfers.delete(k);
    res.json({ id, publicKey: sealed.publicKey, files: files.length, data: sealed.seal(JSON.stringify({ ...copy.dump(req.hid, { files: false }), user: req.user.email })) });
  }));
  api.get('/phone-copy/:id/:n', wrap(async (req, res) => {
    const t = transfers.get(req.params.id), f = t?.userId === req.user.id && t.files[Number(req.params.n)];
    if (!f) throw err('That copy is no longer available. Start again.', 404);
    res.json({ data: t.sealed.seal(JSON.stringify({ name: f.name, data: secrets.readFileDecrypted(f.file).toString('base64') })) });
  }));
}

module.exports = { name: 'backup', title: 'Backups', publicRoutes, routes };
