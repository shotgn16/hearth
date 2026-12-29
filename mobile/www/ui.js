// Small helpers for the app's own screens (connect, AI models, ask).
export const $ = (s, el = document) => el.querySelector(s);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const app = $('#app');
export const BRAND = '<div class="brand"><img src="/icon.svg" alt="" width="44" height="44"><span>Hearth</span></div>';

export function toast(msg, ms = 3500) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.append(t);
  setTimeout(() => t.remove(), ms);
}
/** A panel from the bottom of the screen. Returns { el, close }. */
export function sheet(html, onClose) {
  const s = document.createElement('div'); s.className = 'scrim';
  s.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => { if (!s.isConnected) return; s.remove(); onClose?.(); };
  s.addEventListener('click', (e) => { if (e.target === s || e.target.closest('[data-close]')) close(); });
  document.body.append(s);
  return { el: s.firstElementChild, close };
}
/** Ask before doing something. Resolves true or false. */
export const ask = (question, yes) => new Promise((resolve) => {
  const { el, close } = sheet(`<p>${esc(question)}</p><div class="row"><button class="btn soft" data-close>Cancel</button><button class="btn" data-yes>${esc(yes)}</button></div>`, () => resolve(false));
  el.querySelector('[data-yes]').onclick = () => { resolve(true); close(); };
});
