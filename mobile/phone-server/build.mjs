// Bundles the Hearth server for the phone app: www/hearth/server.js (run by worker.js), plus Hearth's own screens from
// server/web with a stricter page around them. Run by "npm run vendor".
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), MOBILE = path.join(HERE, '..'), SERVER = path.join(MOBILE, '..', 'server');
const OUT = path.join(MOBILE, 'www', 'hearth'), shim = (n) => path.join(HERE, 'shims', `${n}.js`), pkg = (p) => path.join(MOBILE, 'node_modules', p);
const NODE = { express: shim('express'), crypto: shim('crypto'), fs: shim('fs'), async_hooks: shim('async-hooks'),
  ...Object.fromEntries(['imapflow', 'httpntlm', 'qrcode', 'os', 'net', 'tls', 'dns', 'http', 'https', 'child_process', 'zlib'].map((m) => [m, shim('unavailable')])),
  path: pkg('path-browserify'), stream: pkg('stream-browserify'), events: pkg('events/'), util: pkg('util/'), string_decoder: pkg('string_decoder/'), buffer: pkg('buffer/'), punycode: pkg('punycode/punycode.js') };
// Files of the server that work differently on a phone
const REPLACED = { [path.join(SERVER, 'src/core/database.js')]: path.join(HERE, 'database.js'), [path.join(SERVER, 'src/core/web.js')]: shim('unavailable'), [path.join(SERVER, 'src/cli/network.js')]: shim('unavailable') };

const result = await build({
  entryPoints: [path.join(HERE, 'worker.js')], outfile: path.join(OUT, 'server.js'), bundle: true, format: 'iife', platform: 'browser', target: ['chrome108', 'safari16.4'], minify: true, legalComments: 'none',
  loader: { '.wasm': 'binary' }, inject: [shim('globals')], define: { 'import.meta.url': '"http://localhost/hearth/server.js"', __dirname: '"/app/src/core"', __filename: '"/app/src/core/x.js"' }, nodePaths: [path.join(MOBILE, 'node_modules')], metafile: true, logLevel: 'warning',
  plugins: [{ name: 'phone', setup(b) {
    b.onResolve({ filter: /^(node:)?[a-z_]+(\/promises)?$/ }, (a) => { const m = NODE[a.path.replace(/^node:/, '').replace(/\/promises$/, '')]; if (!m) return; return a.path.endsWith('/') ? undefined : b.resolve(m, { resolveDir: MOBILE, kind: 'require-call' }).then((r) => (r.errors.length ? r : { path: r.path })); });
    b.onResolve({ filter: /^\./ }, (a) => { const p = path.resolve(a.resolveDir, a.path); const r = REPLACED[p] || REPLACED[`${p}.js`]; return r && { path: r }; });
  } }],
});
const size = fs.statSync(path.join(OUT, 'server.js')).size;
if (process.argv.includes('--why')) console.log(Object.entries(Object.values(result.metafile.outputs)[0].inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput).slice(0, 25).map(([k, v]) => `${v.bytesInOutput} ${k}`).join('\n'));

// Hearth's own screens, exactly as the server has them
for (const f of fs.readdirSync(path.join(SERVER, 'web'))) if (!['index.html', 'sw.js', 'manifest.webmanifest'].includes(f)) fs.cpSync(path.join(SERVER, 'web', f), path.join(OUT, f), { recursive: true });
const html = fs.readFileSync(path.join(SERVER, 'web', 'index.html'), 'utf8')
  // The base names this very page, so links like "#/money" stay on it. ("/hearth/" would open the app's first page instead.)
  .replace('<base href="/">', `<base href="/hearth/index.html">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob:; object-src 'none'; frame-src blob:; base-uri 'self'; form-action 'self'">`)
  .replace(/\s*<link rel="manifest"[^>]*>/, '').replace('<script type="module" src="js/app.js">', '<script type="module" src="../phone-hearth.js">');
if (!html.includes('phone-hearth.js') || !html.includes('<base href="/hearth/index.html">')) throw new Error('server/web/index.html has changed shape: update phone-server/build.mjs');
fs.writeFileSync(path.join(OUT, 'index.html'), html);
console.log(`• www/hearth ready (server.js ${(size / 1048576).toFixed(1)} MB)`);
