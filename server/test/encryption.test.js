// The whole database is encrypted, old databases are upgraded, and a lost key never costs data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const { freshDataDir } = require('./helpers');

const run = (dir, code) => execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const ADD = "const {q}=require('./src/core/db');q.run(\"INSERT INTO households(name) VALUES('Zebra-Marker')\");";
const COUNT = "const {q,db}=require('./src/core/db');console.log('N='+q.get('SELECT count(*) n FROM households').n+' enc='+db.encrypted)";

test('nothing readable is in the files, even straight after writing', () => {
  const dir = freshDataDir(); run(dir, ADD);
  for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('hearth.db'))) assert.ok(!fs.readFileSync(path.join(dir, f)).includes('Zebra-Marker'), f);
  assert.notEqual(fs.readFileSync(path.join(dir, 'hearth.db')).subarray(0, 15).toString(), 'SQLite format 3');
  assert.match(run(dir, COUNT), /N=1 enc=true/);
});

test('a database from an older version is encrypted on first start, with nothing lost', () => {
  const dir = freshDataDir();
  const old = new DatabaseSync(path.join(dir, 'hearth.db')); // as 1.7 left it: not encrypted, with recent changes still in the -wal file
  old.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE households (id INTEGER PRIMARY KEY, name TEXT NOT NULL, currency TEXT DEFAULT 'GBP', created_at TEXT DEFAULT CURRENT_TIMESTAMP)");
  for (let i = 0; i < 500; i++) old.prepare('INSERT INTO households(name) VALUES(?)').run(`Zebra-Marker ${i}`);
  const copy = freshDataDir(); // copied while open, as after a crash
  for (const f of ['hearth.db', 'hearth.db-wal']) fs.copyFileSync(path.join(dir, f), path.join(copy, f));
  old.close();
  assert.match(run(copy, COUNT), /N=500 enc=true/);
  assert.match(run(copy, COUNT), /N=500 enc=true/, 'and opens again');
  for (const f of fs.readdirSync(copy)) assert.ok(!fs.readFileSync(path.join(copy, f)).includes('Zebra-Marker'), `${f} has nothing readable`);
});

test('without its key the database is refused, never replaced', () => {
  const dir = freshDataDir(); run(dir, ADD);
  const key = fs.readFileSync(path.join(dir, 'hearth.key')), before = fs.statSync(path.join(dir, 'hearth.db')).size;
  fs.rmSync(path.join(dir, 'hearth.key'));
  assert.throws(() => run(dir, COUNT), /hearth\.key is missing/);
  assert.ok(!fs.existsSync(path.join(dir, 'hearth.key')), 'no new key is made');
  fs.writeFileSync(path.join(dir, 'hearth.key'), Buffer.alloc(32, 7).toString('base64'));
  assert.throws(() => run(dir, COUNT), /can't be opened with this hearth\.key/);
  assert.equal(fs.statSync(path.join(dir, 'hearth.db')).size, before);
  fs.writeFileSync(path.join(dir, 'hearth.key'), key);
  assert.match(run(dir, COUNT), /N=1/, 'putting the key back is all it takes');
});
