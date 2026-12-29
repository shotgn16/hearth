// The phone's stand-in for server/src/core/database.js: the same SQLite (compiled to WebAssembly), kept in memory while
// Hearth is unlocked. worker.js saves every change through the phone's encrypted vault before answering.
let sqlite3, db, statements = new Map(), saved = null, dirtyMark = '';
const CHUNK = 65536;

/** image: the saved database, or null for a new one */
function start(engine, image) {
  sqlite3 = engine; db = new sqlite3.oo1.DB(':memory:'); saved = image;
  if (image) {
    const p = sqlite3.wasm.allocFromTypedArray(image), { capi } = sqlite3;
    db.checkRc(capi.sqlite3_deserialize(db.pointer, 'main', p, image.length, image.length, capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE));
    if (db.selectValue('PRAGMA quick_check') !== 'ok') throw new Error('The saved data is damaged. Restore your latest backup.');
  }
  db.exec('CREATE TABLE IF NOT EXISTS phone_files (path TEXT PRIMARY KEY, data BLOB)');
}

function statement(sql) {
  let st = statements.get(sql);
  if (st) { statements.delete(sql); } else {
    st = db.prepare(sql);
    if (statements.size > 200) { const [k, old] = statements.entries().next().value; statements.delete(k); old.finalize(); }
  }
  statements.set(sql, st); return st;
}
function each(sql, params, fn) {
  const st = statement(sql);
  try { if (params.length) st.bind(params); while (st.step()) if (fn(st) === false) break; } finally { st.reset(); st.clearBindings(); }
}
const openDatabase = () => ({ encrypted: true, exec(sql) {
    if (/\b(CREATE|ALTER|DROP)\b/i.test(sql)) { for (const st of statements.values()) st.finalize(); statements.clear(); }
    db.exec(sql);
  },
  prepare: (sql) => ({
    all(...p) { const rows = []; each(sql, p, (st) => { rows.push(st.get({})); }); return rows; },
    get(...p) { let r; each(sql, p, (st) => { r = st.get({}); return false; }); return r; },
    run(...p) { const before = db.changes(true); each(sql, p, () => {}); return { changes: db.changes(true) === before ? 0 : db.changes(), lastInsertRowid: Number(sqlite3.capi.sqlite3_last_insert_rowid(db.pointer)) }; },
  }) });

/** The parts that changed since the last save: { size, chunks: [{ i, data }] }, or null. Call kept() once they're stored. */
function changes() {
  const mark = `${db.changes(true)}:${db.selectValue('PRAGMA schema_version')}`;
  if (mark === dirtyMark && saved) return null;
  const now = sqlite3.capi.sqlite3_js_db_export(db.pointer), chunks = [];
  for (let i = 0; i * CHUNK < now.length; i++) {
    const a = now.subarray(i * CHUNK, (i + 1) * CHUNK), b = saved?.subarray(i * CHUNK, (i + 1) * CHUNK);
    if (!b || a.length !== b.length || !same(a, b)) chunks.push({ i, data: a });
  }
  return { size: now.length, chunks, kept: () => { saved = now; dirtyMark = mark; } };
}
function same(a, b) {
  const x = new BigUint64Array(a.buffer, a.byteOffset, a.length >> 3), y = new BigUint64Array(b.buffer, b.byteOffset, b.length >> 3);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true; // (databases are whole pages, so there's never a remainder)
}
module.exports = { start, openDatabase, changes, CHUNK };
