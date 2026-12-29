// Opens hearth.db. The whole file is encrypted (ChaCha20-Poly1305 with a 256-bit key made from hearth.key), so a copy
// of it can't be read without the key. A database saved by an older version is encrypted once, on the first start.
//
// The phone app replaces this file with mobile/phone-server/database.js. Both give db.js the same small interface:
//   exec(sql) · prepare(sql) → { all(...p), get(...p), run(...p) } · encrypted
const fs = require('fs');
const { log } = require('./config');
const { databaseKey } = require('./secrets');

const PLAIN = Buffer.from('SQLite format 3\0');
const isPlain = (file) => {
  const b = Buffer.alloc(16); let fd;
  try { fd = fs.openSync(file, 'r'); fs.readSync(fd, b, 0, 16, 0); return b.equals(PLAIN); } catch { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
};
const hasData = (file) => { try { return fs.statSync(file).size > 0; } catch { return false; } };

function unlock(raw, key) {
  raw.pragma("cipher='chacha20'"); raw.pragma(`key='raw:${key}'`);
  raw.prepare('SELECT count(*) FROM sqlite_master').get(); // fails here if the key is wrong
  return raw;
}
const counts = (raw) => raw.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
  .map(({ name }) => `${name}:${raw.prepare(`SELECT count(*) n FROM "${name}"`).get().n}`).join();

// Works on a copy and only swaps it in once every row has been checked, so stopping half-way loses nothing
function encryptExisting(Database, file, key) {
  const tmp = `${file}.encrypting`;
  for (const s of ['', '-wal', '-shm', '-journal']) fs.rmSync(tmp + s, { force: true });
  let raw = new Database(file);
  let before;
  try { raw.pragma('wal_checkpoint(TRUNCATE)'); raw.pragma('journal_mode=DELETE'); before = counts(raw); } finally { raw.close(); }
  fs.copyFileSync(file, tmp);
  try {
    raw = new Database(tmp);
    try { raw.pragma("cipher='chacha20'"); raw.pragma(`rekey='raw:${key}'`); } finally { raw.close(); }
    raw = unlock(new Database(tmp), key);
    try {
      if (raw.pragma('integrity_check', { simple: true }) !== 'ok' || counts(raw) !== before) throw new Error('the encrypted copy did not match');
    } finally { raw.close(); }
    if (isPlain(tmp)) throw new Error('the copy was not encrypted');
    fs.renameSync(tmp, file);
    for (const s of ['-wal', '-shm']) fs.rmSync(file + s, { force: true });
    log.info('Your database is now encrypted');
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

// Whole numbers are stored as whole numbers (this library would otherwise store 1 as 1.0)
const bind = (p) => p.map((v) => (typeof v === 'number' && Number.isSafeInteger(v) ? BigInt(v) : v));
function wrap(raw) {
  return { encrypted: true, exec: (sql) => { raw.exec(sql); },
    prepare(sql) {
      const st = raw.prepare(sql);
      return { all: (...p) => (st.reader ? st.all(...bind(p)) : (st.run(...bind(p)), [])),
        get: (...p) => (st.reader ? st.get(...bind(p)) : (st.run(...bind(p)), undefined)),
        run: (...p) => { if (st.reader) { st.all(...bind(p)); return { changes: 0, lastInsertRowid: 0 }; } return st.run(...bind(p)); } };
    } };
}

function openDatabase(file) {
  let Database;
  try { Database = require('better-sqlite3-multiple-ciphers'); new Database(':memory:').close(); } catch (e) {
    if (hasData(file) && !isPlain(file)) throw new Error(`The database is encrypted, and this computer can't open it: ${e.message}`);
    log.warning(`The database can't be encrypted on this computer (${e.message.split('\n')[0]}). Saved logins and receipts still are.`);
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(file); db.encrypted = false; return db;
  }
  const key = databaseKey();
  if (isPlain(file)) {
    try { encryptExisting(Database, file, key); } catch (e) {
      log.error(`The database couldn't be encrypted this time, so it was left as it was (${e.message}). Hearth will try again next start.`);
      const db = wrap(new Database(file)); db.encrypted = false; return db;
    }
  }
  try { return wrap(unlock(new Database(file), key)); } catch (e) {
    throw new Error(`hearth.db can't be opened with this hearth.key. Put back the hearth.key that was saved with it, for example from the same backup (${e.message}).`);
  }
}

module.exports = { openDatabase, isPlain, hasData };
