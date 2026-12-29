// Asking questions when Hearth can't be reached, or with no signal at all: the phone's own model, and the summary
// Hearth left on this phone if you switched that on. Nothing said here is saved.
import { $, esc, app } from './ui.js';
import * as ai from './local-ai.js';

/** Can this phone answer by itself? */
export async function canAsk() {
  if (!ai.available()) return false;
  const c = await ai.getConfig().catch(() => null);
  if (!c?.model) return false;
  return c.model === ai.POCKETPAL || (await ai.installed()).some((m) => m.id === c.model && m.state === 'ready');
}

export function systemPrompt(summary) {
  const rules = `You are Hearth, a calm, practical money assistant for a busy UK household. Be brief, specific and kind.
- Lead with the answer in one or two sentences, then at most 3 short bullet points.
- Write money as £1,234. You are not a regulated financial adviser; for investments, pensions or debt decisions suggest one (MoneyHelper is free).`;
  return summary ? `${rules}
- Only use the figures below. If something isn't there, say you don't have it. They are from ${new Date(summary.at).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}. Today is ${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.

${summary.text}` : `${rules}
- You can't see this household's figures right now, so never state any as if you could. Give general help.`;
}

export async function offlineScreen({ back, models }) {
  const [phone, config, summary, mine] = await Promise.all([ai.info(), ai.getConfig(), ai.summary().catch(() => null), ai.installed()]);
  const name = config.model === ai.POCKETPAL ? 'PocketPal' : mine.find((m) => m.id === config.model)?.name || '';
  const history = [];
  let busy = false;
  app.innerHTML = `<div class="top"><button class="btn soft slim" id="back">‹ Back</button><button class="btn soft slim" id="models">AI models</button></div>
    <h1>Ask, offline</h1>
    <p class="small muted">${esc(name)} answers on this phone. ${summary ? `It can see your figures from <b>${esc(new Date(summary.at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</b>.`
    : "It can't see your figures. To change that, switch on <b>Keep a summary on this phone</b> in AI models, then open Hearth once at home."} This chat isn't saved.</p>
    <div class="chat" id="chat" aria-live="polite">${summary ? `<div class="chips">${['How are we doing this month?', 'What bills are coming up?', 'Can we afford £200 this week?'].map((q) => `<button class="chip tap">${q}</button>`).join('')}</div>` : ''}</div>
    <form class="composer" id="ask"><input name="q" placeholder="Ask about money…" autocomplete="off" required><button class="btn slim">Ask</button></form>`;
  $('#back').onclick = () => { if (busy) ai.stop().catch(() => {}); back(); };
  $('#models').onclick = () => { if (busy) ai.stop().catch(() => {}); models(); };
  const chat = $('#chat');
  async function send(text) {
    if (busy) return; busy = true;
    chat.querySelector('.chips')?.remove();
    chat.insertAdjacentHTML('beforeend', `<div class="msg user">${esc(text)}</div><div class="msg"><span class="spin"></span></div>`);
    const box = chat.lastElementChild, button = $('#ask button'); button.disabled = true; box.scrollIntoView({ block: 'end' });
    try {
      const r = await ai.generate(phone, config, [{ role: 'system', content: systemPrompt(summary) }, ...history.slice(-6), { role: 'user', content: text }],
        { maxTokens: 700, temperature: 0.3, onText: (t) => { if (t) { box.textContent = t.replace(/\*\*/g, ''); box.scrollIntoView({ block: 'end' }); } } });
      const answer = r.text || "I couldn't put an answer together. Try asking in a simpler way.";
      box.textContent = answer.replace(/\*\*/g, '');
      history.push({ role: 'user', content: text }, { role: 'assistant', content: answer });
    } catch (e) { box.innerHTML = `<span class="bad">${esc(e.message)}</span>`; }
    busy = false; button.disabled = false;
  }
  $('#ask').onsubmit = (e) => { e.preventDefault(); const q = e.target.q.value.trim(); if (!q || busy) return; e.target.q.value = ''; send(q); };
  chat.onclick = (e) => { const c = e.target.closest('.chip.tap'); if (c) send(c.textContent); };
}
