// Copies the few files the phone app's pages need into www/ (run automatically by "npm run sync"):
//   www/vendor/jsQR.js   reads QR codes from the camera, on the phone (Apache-2.0 licence)
//   www/icon.svg         the Hearth icon, from the server's web app
//   www/shared/          running AI models (js/phone-engine.js) and its chat-format reader (vendor/jinja), also from there
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const vendor = path.join(MOBILE, 'www', 'vendor');
fs.mkdirSync(vendor, { recursive: true });
const jsqrDir = path.dirname(require.resolve('jsqr/package.json'));
fs.copyFileSync(path.join(jsqrDir, 'dist', 'jsQR.js'), path.join(vendor, 'jsQR.js'));
fs.copyFileSync(path.join(jsqrDir, 'LICENSE'), path.join(vendor, 'jsQR-LICENSE.txt'));
fs.copyFileSync(path.join(MOBILE, '..', 'server', 'web', 'icon.svg'), path.join(MOBILE, 'www', 'icon.svg'));
const shared = path.join(MOBILE, 'www', 'shared');
fs.rmSync(shared, { recursive: true, force: true });
fs.cpSync(path.join(MOBILE, '..', 'server', 'web', 'vendor', 'jinja'), path.join(shared, 'vendor', 'jinja'), { recursive: true });
fs.mkdirSync(path.join(shared, 'js'), { recursive: true });
fs.copyFileSync(path.join(MOBILE, '..', 'server', 'web', 'js', 'phone-engine.js'), path.join(shared, 'js', 'phone-engine.js'));
console.log('• www/vendor/jsQR.js, www/icon.svg and www/shared ready');
