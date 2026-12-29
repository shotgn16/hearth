// Moving a household: a backup restored into an empty Hearth, and the sealed copy a phone asks for.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, freshDataDir } = require('./helpers');

let h, admin;
const TABLES = ['accounts', 'transactions', 'budgets', 'goals', 'goal_contributions', 'transaction_tags', 'connections', 'email_accounts', 'settings', 'events', 'merchant_map'];
// Runs code in another Hearth with its own data folder and key; it prints JSON
const other = (dir, code) => JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' }).split('\n').findLast((l) => l.startsWith('{')));

before(async () => {
  h = await startServer();
  admin = (await h.call('POST', '/api/setup', { household: 'Test', name: 'Alex', email: 'a@x.test', password: 'password1' })).json.token;
  h.setToken(admin);
  const { q } = require('../src/core/db'), secrets = require('../src/core/secrets');
  const acc = (await h.call('GET', '/api/accounts')).json[0].id;
  await h.call('POST', '/api/import/commit', { text: 'Date,Description,Amount\n01/12/2026,TESCO STORES 3021,-23.40\n02/12/2026,NETFLIX.COM,-10.99\n', account_id: acc });
  await h.call('POST', '/api/budgets', { name: 'Food', amount: 300, period: 'monthly' });
  await h.call('PUT', '/api/settings', { ntfy: { url: 'https://n.test', topic: 'x', token: 'ntfy-secret' }, large_tx_threshold: 99 });
  q.run("INSERT INTO connections(household_id,provider,name,config) VALUES(1,'simplefin','Synci',?)", secrets.encrypt('{"access_url":"https://u:bank-secret@x.test"}'));
  const id = Number(q.run("INSERT INTO email_receipts(household_id,message_id,merchant,total,attachments) VALUES(1,'m1','Octopus',55,'[{\"name\":\"bill.pdf\"}]')").lastInsertRowid);
  const dir = path.join(h.dir, 'receipts', String(id)); fs.mkdirSync(dir, { recursive: true });
  secrets.writeFileEncrypted(path.join(dir, 'bill.pdf'), Buffer.from('%PDF-receipt'));
});
after(async () => { await h.stop(); });

const CHECK = `const s=require('./src/core/secrets'),{q}=require('./src/core/db'),fs=require('fs'),path=require('path');
  const conn=q.get('SELECT config FROM connections'), n=JSON.parse(q.get("SELECT value FROM settings WHERE household_id=1 AND key='ntfy'")?.value||'{}');
  const f=path.join(process.env.DATA_DIR,'receipts','1','bill.pdf');
  console.log(JSON.stringify({ locked: s.isEncrypted(conn.config), bank: s.decrypt(conn.config), ntfy: n.token&&s.decrypt(n.token), pdf: fs.existsSync(f)&&s.readFileDecrypted(f).toString(), pdfLocked: !fs.readFileSync(f).includes('%PDF'),
    login: require('./src/core/auth').verifyPassword('password1', q.get('SELECT pass_hash p FROM users').p), counts: ${JSON.stringify(TABLES)}.map((t)=>q.get('SELECT count(*) n FROM '+t).n) }))`;
const counts = () => { const { q } = require('../src/core/db'); return TABLES.map((t) => q.get(`SELECT count(*) n FROM ${t}${t === 'settings' ? ' WHERE household_id=1' : ''}`).n); };

test('a backup restores everything into an empty Hearth, locked with its own key', async () => {
  const file = path.join(freshDataDir(), 'b.hearth'), dir = freshDataDir();
  const r = await h.call('POST', '/api/backup', { passphrase: 'correct horse' });
  assert.ok(!r.text.includes('bank-secret'));
  fs.writeFileSync(file, r.text);
  const out = other(dir, `const c=require('./src/core/copy'),x=require('./src/core/secrets');c.restore(JSON.parse(x.decryptWithPassphrase(require('fs').readFileSync(${JSON.stringify(file)},'utf8'),'correct horse')));${CHECK}`);
  assert.deepEqual({ ...out, counts: 0 }, { locked: true, bank: '{"access_url":"https://u:bank-secret@x.test"}', ntfy: 'ntfy-secret', pdf: '%PDF-receipt', pdfLocked: true, login: true, counts: 0 });
  const mine = counts(); const theirs = out.counts; theirs[8] -= 1; // (its own app-wide settings row)
  assert.deepEqual(theirs, mine);
  assert.equal((await h.call('POST', '/api/restore', { file: r.text, passphrase: 'correct horse' })).status, 409, 'never over existing data');
});

test('the copy for a phone is sealed for that phone', async () => {
  const { Sealed } = require('../src/core/sealed');
  const phone = new Sealed();
  const r = await h.call('POST', '/api/phone-copy', { publicKey: phone.publicKey });
  assert.ok(!r.text.includes('bank-secret') && !r.text.includes('TESCO'));
  const data = JSON.parse(phone.agree(r.json.publicKey).open(r.json.data));
  assert.equal(data.user, 'a@x.test');
  assert.equal(data.tables.transactions.length, 2);
  assert.equal(data.tables.sessions, undefined);
  const f = await h.call('GET', `/api/phone-copy/${r.json.id}/0`);
  assert.deepEqual(JSON.parse(phone.open(f.json.data)), { name: '1/bill.pdf', data: Buffer.from('%PDF-receipt').toString('base64') });
  assert.throws(() => new Sealed().agree(r.json.publicKey).open(r.json.data), 'another device can\'t open it');
  assert.equal((await h.call('POST', '/api/phone-copy', { publicKey: 'nonsense' })).status, 400);
});

test('only an admin can take a full copy', async () => {
  await h.call('POST', '/api/users', { name: 'Sam', email: 's@x.test', password: 'password2' });
  h.setToken((await h.call('POST', '/api/login', { email: 's@x.test', password: 'password2' })).json.token);
  const { Sealed } = require('../src/core/sealed');
  assert.equal((await h.call('POST', '/api/phone-copy', { publicKey: new Sealed().publicKey })).status, 403);
  assert.equal((await h.call('POST', '/api/backup', { passphrase: 'correct horse' })).status, 403);
  h.setToken(admin);
});
