// A complete copy of one household: for backups, for restoring them, and for moving from a server to a phone.
//
// The copy is plain data inside (saved logins are unlocked with this Hearth's key, because the other side has its own),
// so it only ever leaves encrypted: with a passphrase (secrets.js) or sealed for the phone that asked (sealed.js).
// restore() locks the logins again with the new Hearth's key.
const fs = require('fs');
const path = require('path');
const { db, q, DATA_DIR } = require('./db');
const secrets = require('./secrets');
const { SECRET_SETTINGS } = require('./http');

const SKIP = new Set(['sessions', 'ai_log', 'phone_files']);
const RECEIPTS = path.join(DATA_DIR, 'receipts');
const tables = () => q.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((t) => t.name).filter((t) => !SKIP.has(t));
const columns = (t) => q.all(`PRAGMA table_info("${t}")`).map((c) => c.name);

// Tables that belong to a household through another table
const VIA = {
  transaction_tags: 'transaction_id IN (SELECT id FROM transactions WHERE household_id=?)',
  goal_contributions: 'goal_id IN (SELECT id FROM goals WHERE household_id=?)',
  households: 'id=?',
};

function unlockRow(table, row) {
  for (const [k, v] of Object.entries(row)) if (secrets.isEncrypted(v)) row[k] = secrets.decrypt(v);
  if (table === 'settings' && SECRET_SETTINGS.includes(row.key)) {
    try { const v = JSON.parse(row.value); if (v?.token) { v.token = secrets.decrypt(v.token) || ''; row.value = JSON.stringify(v); } } catch { /* not JSON */ }
  }
  return row;
}

/** Receipt files of a household: [{ name: "12/bill.pdf", file }] */
function receiptFiles(hid) {
  const out = [];
  for (const { id } of q.all('SELECT id FROM email_receipts WHERE household_id=?', hid)) {
    const dir = path.join(RECEIPTS, String(id));
    if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) out.push({ name: `${id}/${f}`, file: path.join(dir, f) });
  }
  return out;
}

function dump(hid, { files = true } = {}) {
  const out = { format: 'hearth-copy', version: 1, exported_at: new Date().toISOString(), tables: {} };
  for (const t of tables()) {
    const where = VIA[t] || (columns(t).includes('household_id') ? 'household_id=?' : null);
    if (where) out.tables[t] = q.all(`SELECT * FROM "${t}" WHERE ${where}`, hid).map((r) => unlockRow(t, { ...r }));
  }
  if (files) out.files = receiptFiles(hid).map((f) => ({ name: f.name, data: secrets.readFileDecrypted(f.file).toString('base64') }));
  return out;
}

function writeReceipt(name, data) {
  if (!/^\d+\/[\w.\- ]{1,120}$/.test(name) || name.includes('..')) return;
  const file = path.join(RECEIPTS, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  secrets.writeFileEncrypted(file, Buffer.from(data, 'base64'));
}

/** Fill an empty Hearth from a copy. leaveOut: settings not to bring along. Returns { transactions }. */
function restore(copy, { leaveOut = [] } = {}) {
  if (q.get('SELECT 1 FROM users LIMIT 1')) throw Object.assign(new Error('This Hearth already has data. A copy can only be restored into an empty one.'), { status: 409 });
  if (copy?.format !== 'hearth-copy' || !copy.tables?.users?.length || !copy.tables.households?.length) throw new Error("This backup is from an older Hearth and doesn't hold everything needed to restore it. Download a new one from Hearth 1.8 or later.");
  if (copy.version > 1) throw new Error('This copy was made by a newer Hearth. Update this one first.');
  const here = new Set(tables());
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    q.tx(() => {
      for (const [t, rows] of Object.entries(copy.tables)) {
        if (!here.has(t) || !Array.isArray(rows)) continue;
        const known = new Set(columns(t));
        for (const row of rows) {
          if (t === 'settings' && leaveOut.includes(row.key)) continue;
          const cols = Object.keys(row).filter((c) => known.has(c));
          q.run(`INSERT INTO "${t}"(${cols.map((c) => `"${c}"`).join(',')}) VALUES(${cols.map(() => '?').join(',')})`, ...cols.map((c) => row[c]));
        }
      }
      require('./upgrade').encryptExistingSecrets();
    });
  } finally { db.exec('PRAGMA foreign_keys = ON'); }
  for (const f of copy.files || []) writeReceipt(String(f.name), f.data);
  return { transactions: q.get('SELECT count(*) n FROM transactions').n };
}

module.exports = { dump, restore, receiptFiles, writeReceipt };
