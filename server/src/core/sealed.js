// Sends something that only one particular receiver can open, even over an ordinary home-network connection: the two
// sides agree a one-time key (ECDH on P-256, then HKDF) and use it with AES-256-GCM. Used for copying to a phone.
const crypto = require('crypto');

class Sealed {
  constructor() { this.ecdh = crypto.createECDH('prime256v1'); this.publicKey = this.ecdh.generateKeys().toString('base64'); }
  agree(otherPublicKey) {
    const shared = this.ecdh.computeSecret(Buffer.from(String(otherPublicKey), 'base64'));
    this.key = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.alloc(0), Buffer.from('hearth:copy:v1'), 32));
    return this;
  }
  seal(text) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(Buffer.from(text, 'utf8')), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }
  open(sealed) {
    const b = Buffer.from(sealed, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
}
module.exports = { Sealed };
