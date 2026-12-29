// Runs a model that is on this phone: writes the prompt in the model's own chat format, keeps requests within what the
// model can hold, and separates its reasoning from its answer. The models themselves are run by the Hearth phone app
// (mobile/plugins/local-ai).
//
// Shared: Hearth's web app uses it through phone-ai.js, and mobile/scripts/vendor.mjs copies it into the phone app
// for the app's own screens (AI models, and asking away from home).

const GB = 1024 ** 3;
export const POCKETPAL = 'pocketpal'; // stands for "whatever model is loaded in PocketPal" (Android)
export const DEFAULTS = { model: '', use: 'backup', context: 0, accelerator: 'auto', threads: 0, wifiOnly: true, summary: false };

/** Tokens the model can hold at once: the setting, or a size that suits this phone. */
export function contextSize(info, config = {}) {
  return parseInt(config.context, 10) || (info?.memory > 6.6 * GB ? 8192 : 4096);
}

/** The conversation in the model's own chat format (the template inside a GGUF file). */
export async function renderPrompt(model, messages, thinking = false) {
  const { Template } = await import('../vendor/jinja/jinja.js');
  const template = model.template
    || "{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>\n{% endfor %}<|im_start|>assistant\n";
  const render = (msgs) => new Template(template).render({ messages: msgs, add_generation_prompt: true, enable_thinking: !!thinking, bos_token: model.bos || '', eos_token: model.eos || '' });
  try { return render(messages); } catch (first) {
    // Some models (Gemma 2, for example) have no separate instructions: put them in the first message.
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const rest = messages.filter((m) => m.role !== 'system').map((m) => ({ ...m }));
    if (system && rest.length) {
      rest[0].content = `${system}\n\n${rest[0].content}`;
      try { return render(rest); } catch { /* report the first problem */ }
    }
    console.error(first);
    throw new Error("Hearth can't read this model's chat format. Please choose another model.");
  }
}

const THINK = [['<think>', '</think>'], ['<|channel>thought', '<channel|>'], ['[THINK]', '[/THINK]'], ['<|channel|>analysis<|message|>', '<|end|>']];
/** Splits what a model wrote into its reasoning and its answer. `prompt` may already have opened the reasoning. */
export function splitThinking(raw, prompt = '') {
  let text = raw; const thoughts = [];
  for (const [open, close] of THINK) {
    if (prompt.trimEnd().endsWith(open)) text = open + text;
    for (;;) {
      const a = text.indexOf(open); if (a < 0) break;
      const b = text.indexOf(close, a + open.length);
      thoughts.push(text.slice(a + open.length, b < 0 ? undefined : b).trim());
      text = text.slice(0, a) + (b < 0 ? '' : text.slice(b + close.length));
    }
  }
  text = text.replace(/<\|start\|>assistant|<\|channel\|>(final|commentary)|<\|message\|>/g, '')
    .replace(/<\|(im_end|end|eot_id|end_of_text|endoftext|return|user|assistant)\|>|<turn\|>|<end_of_turn>/g, '').trim();
  return { text, thinking: thoughts.filter(Boolean).join('\n') };
}

/** Make a request fit in `room` characters by shortening its longest part, keeping the start and (most of) the end. */
export function fitMessages(messages, room) {
  const out = messages.map((m) => ({ ...m }));
  const total = () => out.reduce((n, m) => n + m.content.length, 0);
  while (total() > room) {
    const longest = out.reduce((a, b) => (b.content.length > a.content.length ? b : a));
    const c = longest.content;
    if (c.length < 400) break;
    const keep = Math.max(300, c.length - (total() - room + 30));
    longest.content = `${c.slice(0, Math.floor(keep * 0.6))}\n[…shortened]\n${c.slice(-Math.floor(keep * 0.4))}`;
    if (longest.content.length >= c.length) break;
  }
  return out;
}

/**
 * Runs requests one at a time. `phone` is how to reach the app: { loadModel, generate, stop, unload } (each returns a
 * promise) and onText(fn), which calls fn({ request, text, thinking }) while a model writes.
 */
export function createRunner(phone) {
  const watchers = new Map();
  let next = 1, last = Promise.resolve(), idle = null, listening = false;

  async function run(info, config, messages, { thinking = false, maxTokens = 1024, temperature = 0.4, onText = () => {} }) {
    if (!listening) { await phone.onText((e) => watchers.get(e.request)?.(e)); listening = true; }
    clearTimeout(idle);
    const model = await phone.loadModel({ id: config.model, contextSize: contextSize(info, config), accelerator: config.accelerator || 'auto', threads: parseInt(config.threads, 10) || 0 });
    const max = Math.min(maxTokens, Math.floor(model.contextSize / 2));
    let room = (model.contextSize - max - 64) * 3; // about 3 characters to a token: names and numbers use more tokens than plain words
    for (let attempt = 1; ; attempt += 1) {
      const msgs = fitMessages(messages, room);
      const prompt = /\.gguf$/i.test(config.model) ? await renderPrompt(model, msgs, thinking) : '';
      const request = next++;
      let raw = '';
      watchers.set(request, (e) => { raw += e.text || ''; if (raw) onText(splitThinking(raw, prompt).text); });
      try {
        const r = await phone.generate({ request, prompt, messages: prompt ? [] : msgs, thinking, maxTokens: max, temperature, repeatPenalty: 1.1, topK: 40, topP: 0.95 });
        const split = splitThinking(r.text, prompt);
        return { ...r, text: split.text, thinking: [r.thinking, split.thinking].filter(Boolean).join('\n').trim(), backend: model.backend };
      } catch (e) {
        if (!/prompt_too_long/.test(e.message)) throw e;
        if (attempt > 3) throw new Error('That is too much for this model to hold at once. Choose a larger conversation memory in AI models → How models run.');
        room = Math.floor(room * 0.6);
      } finally {
        watchers.delete(request);
        clearTimeout(idle);
        idle = setTimeout(() => { if (!watchers.size) phone.unload().catch(() => {}); }, 5 * 60 * 1000); // give the memory back
        idle.unref?.(); // (only in tests)
      }
    }
  }
  /** -> { text, thinking, reason: stop | length | cancelled, tokens, promptTokens, promptMs, writeMs, backend } */
  function generate(info, config, messages, options = {}) {
    const p = last.then(() => run(info, config, messages, options));
    last = p.catch(() => {});
    return p;
  }
  return { generate, stop: () => phone.stop() };
}
