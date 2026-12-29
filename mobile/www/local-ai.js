// The models on this phone: finding them on Hugging Face, downloading, and running them. The phone's side is
// mobile/plugins/local-ai; prompts and running are shared with Hearth's web app (shared/js/phone-engine.js).
import { createRunner, DEFAULTS, POCKETPAL } from './shared/js/phone-engine.js';

export { DEFAULTS, POCKETPAL };
const plugin = () => window.Capacitor?.Plugins?.LocalAI;
export const available = () => !!window.Capacitor?.isNativePlatform?.() && !!plugin();
export const info = () => plugin().info();
export const trust = (origins) => (available() ? plugin().trust({ origins }).catch(() => {}) : Promise.resolve());
export const getConfig = async () => ({ ...DEFAULTS, ...(await plugin().getConfig()) });
export async function setConfig(values) { const c = { ...(await getConfig()), ...values }; await plugin().setConfig(c); return c; }
export const summary = async () => (await plugin().getSummary()).summary || null;
export const clearSummary = () => plugin().clearSummary();
export const installed = async () => (await plugin().list()).models.sort((a, b) => a.name.localeCompare(b.name));
export const remove = (id) => plugin().remove({ id });
export const importFile = () => plugin().importModel();
export const setToken = (token) => plugin().setToken({ token });

const runner = createRunner({
  loadModel: (o) => plugin().loadModel(o), generate: (o) => plugin().generate(o), stop: () => plugin().stop(), unload: () => plugin().unload(),
  onText: async (fn) => { await plugin().addListener('text', fn); },
});
export const { generate, stop } = runner;

/** Will it run here? good | tight | big. Android and iOS both need to keep some memory for themselves. */
export function fit(size, phone) {
  if (!phone?.memory || !size) return 'good';
  const share = size / phone.memory;
  return share <= 0.41 ? 'good' : share <= 0.6 ? 'tight' : 'big';
}

// ---------------------------------------------------------------- Hugging Face
const HF = 'https://huggingface.co';
const NOT_CHAT = /embed|rerank|whisper|parakeet|kokoro|tts|asr|phonon|speech|functiongemma|diffusion|ocr|reward|guard/i;
// Builds of a .litertlm file that only work on one brand of chip, or only in a web browser.
const ONE_CHIP = /web|npu|uncompiled|qualcomm|qcs|sm\d{4}|mediatek|mt\d{4}|tensor|intel|exynos|aot/i;

async function hf(path, params = {}) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)).toString();
  let r;
  try {
    r = await window.Capacitor.Plugins.CapacitorHttp.request({ url: `${HF}/api/${path}${qs ? `?${qs}` : ''}`, method: 'GET', responseType: 'text', connectTimeout: 15000, readTimeout: 25000 });
  } catch { throw new Error("Couldn't reach Hugging Face. Finding and downloading models needs the internet; using them doesn't."); }
  if (r.status === 404) throw new Error('This model is no longer on Hugging Face.');
  if (r.status !== 200) throw new Error(r.status === 429 ? 'Hugging Face is busy. Wait a minute and try again.' : `Hugging Face answered with an error (${r.status}).`);
  return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
}

/** Search Hugging Face for models of one kind (gguf | litertlm). */
export async function search(kind, text) {
  const found = await hf('models', { filter: kind === 'gguf' ? 'gguf' : 'litert-lm', search: text || null, sort: 'downloads', direction: -1, limit: 40 });
  const tasks = ['text-generation', 'image-text-to-text', 'any-to-any', undefined, null, ''];
  return found.filter((m) => !NOT_CHAT.test(m.id) && tasks.includes(m.pipeline_tag) && (kind === 'gguf' || !/gguf|coreai|mlx/i.test(m.id)))
    .map((m) => ({ repo: m.id, name: m.id.split('/').pop(), by: m.id.split('/')[0], downloads: m.downloads || 0 }));
}

export const quant = (file) => (file.match(/(?:^|[-_.])((?:UD-)?(?:I?Q\d+(?:_[A-Z0-9]+)*|BF16|F16|F32|TQ\d_\d))\.gguf$/i) || [])[1]?.toUpperCase() || '';

/** The files of a model that this app can run, smallest first, with the best choice marked. */
export async function files(repo, kind, platform) {
  const [tree, about] = await Promise.all([hf(`models/${repo}/tree/main`, { recursive: 'true' }), hf(`models/${repo}`).catch(() => ({}))]);
  const usable = tree.filter((f) => f.type !== 'directory' && f.path.toLowerCase().endsWith(kind === 'gguf' ? '.gguf' : '.litertlm'))
    .filter((f) => (kind === 'gguf' ? !/mmproj|imatrix|-of-\d{5}|(^|[/_-])(mtp|draft|dflash|eagle)[-_.]/i.test(f.path) : !ONE_CHIP.test(f.path.split('/').pop())))
    .map((f) => ({ repo, file: f.path, size: f.lfs?.size || f.size, sha256: f.lfs?.oid || '', quant: quant(f.path) }))
    .sort((a, b) => a.size - b.size);
  const order = kind === 'gguf' ? (platform === 'ios' ? ['Q4_K_M', 'Q4_0', 'Q4_K_S'] : ['Q4_0', 'Q4_K_M', 'Q4_K_S']) : [];
  const best = order.map((q) => usable.find((f) => f.quant === q)).find(Boolean)
    || usable.find((f) => kind !== 'gguf' && !/-gpu|-vl/i.test(f.file)) || usable.find((f) => /Q4/.test(f.quant)) || usable[0];
  if (best) best.best = true;
  return { files: usable, gated: !!about.gated };
}

export const label = (id) => (id || '').replace(/\.(gguf|litertlm)$/i, '');
export const fileId = (path) => path.split('/').pop().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').replace(/\.(gguf|litertlm)$/i, (x) => x.toLowerCase());

/** Start a download. The phone carries on with it in the background and checks the file at the end. */
export async function download({ repo, file, size, sha256, name }) {
  const model = { id: fileId(file), name: name || label(fileId(file)), repo, size: size || 0, sha256: sha256 || '',
    url: `${HF}/${repo}/resolve/main/${file.split('/').map(encodeURIComponent).join('/')}?download=true` };
  await plugin().download({ model, wifiOnly: (await getConfig()).wifiOnly });
  return model.id;
}
/** A suggested model: use the file's current size and checksum, or the known ones if Hugging Face can't say. */
export async function downloadSuggested(m, platform) {
  const f = fileFor(m, platform);
  let now = null;
  try { now = (await hf(`models/${f.repo}/tree/main`)).find((x) => x.path === f.file); } catch { /* use what we know */ }
  return download({ ...f, name: m.name, ...(now ? { size: now.lfs?.size || now.size, sha256: now.lfs?.oid || '' } : {}) });
}
export const fileFor = (m, platform) => m.file || m[platform] || m.android;
