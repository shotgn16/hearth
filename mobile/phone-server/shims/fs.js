// Files, for the phone app: receipts live in a table of the encrypted database, so there's nothing else on the phone to protect.
const table = () => { const { q } = require('../../../server/src/core/db'); return q; };
const clean = (p) => String(p).replace(/\/+$/, '');
const missing = (p) => Object.assign(new Error(`No such file: ${p}`), { code: 'ENOENT' });
const under = (p) => table().all('SELECT path FROM phone_files WHERE substr(path,1,?)=?', clean(p).length + 1, `${clean(p)}/`).map((r) => r.path);
const row = (p) => table().get('SELECT data FROM phone_files WHERE path=?', clean(p));

const fs = {
  mkdirSync() {}, chmodSync() {}, accessSync() {},
  existsSync: (p) => !!row(p) || under(p).length > 0,
  readdirSync: (p) => [...new Set(under(p).map((x) => x.slice(clean(p).length + 1).split('/')[0]))],
  statSync: (p) => { const r = row(p); if (!r && !under(p).length) throw missing(p); return { isDirectory: () => !r, size: r ? r.data.length : 0 }; },
  readFileSync(p, enc) {
    if (/options\.json$|hearth\.(db|key)$|index\.html$/.test(p)) throw missing(p);
    const r = row(p); if (!r) throw missing(p);
    const b = Buffer.from(r.data); return enc ? b.toString(typeof enc === 'string' ? enc : enc.encoding || 'utf8') : b;
  },
  writeFileSync: (p, data) => { table().run('INSERT INTO phone_files(path,data) VALUES(?,?) ON CONFLICT(path) DO UPDATE SET data=excluded.data', clean(p), new Uint8Array(Buffer.from(data))); },
  rmSync: (p) => { table().run('DELETE FROM phone_files WHERE path=?', clean(p)); for (const x of under(p)) table().run('DELETE FROM phone_files WHERE path=?', x); },
  unlinkSync: (p) => fs.rmSync(p),
  promises: { readFile: async (...a) => fs.readFileSync(...a) },
  constants: {},
};
module.exports = fs;
