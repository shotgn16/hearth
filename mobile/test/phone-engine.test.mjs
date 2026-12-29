// Running a model on the phone: prompts in each model's format, keeping within its memory, and separating reasoning.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunner, renderPrompt, splitThinking, fitMessages, contextSize } from '../../server/web/js/phone-engine.js';

const QWEN = "{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>\n{% endfor %}<|im_start|>assistant\n{% if enable_thinking %}<think>\n{% else %}<think>\n\n</think>\n\n{% endif %}";
const NO_SYSTEM = "{% if messages[0]['role'] == 'system' %}{{ raise_exception('System role not supported') }}{% endif %}{% for m in messages %}<start_of_turn>{{ m.role }}\n{{ m.content }}<end_of_turn>\n{% endfor %}<start_of_turn>model\n";

function fakePhone({ tooLong = 0, answer = 'Fine.' } = {}) {
  const seen = { loads: [], requests: [] }; let say;
  return { seen,
    loadModel: async (o) => { seen.loads.push(o); return { backend: 'CPU', contextSize: o.contextSize, template: QWEN, bos: '', eos: '' }; },
    generate: async (o) => { seen.requests.push(o); if (tooLong-- > 0) throw new Error('prompt_too_long'); say({ request: o.request, text: answer }); return { text: answer, thinking: '', reason: 'stop', tokens: 3 }; },
    stop: async () => {}, unload: async () => {}, onText: async (fn) => { say = fn; } };
}

test('prompts use the model\'s own chat format', async () => {
  const p = await renderPrompt({ template: QWEN }, [{ role: 'system', content: 'Be kind.' }, { role: 'user', content: 'Hi' }]);
  assert.equal(p, '<|im_start|>system\nBe kind.<|im_end|>\n<|im_start|>user\nHi<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n');
  const g = await renderPrompt({ template: NO_SYSTEM }, [{ role: 'system', content: 'Be kind.' }, { role: 'user', content: 'Hi' }]);
  assert.match(g, /<start_of_turn>user\nBe kind\.\n\nHi/, 'instructions move into the first message when a model has none');
});

test('reasoning is kept apart from the answer', () => {
  assert.deepEqual(splitThinking('<think>hmm</think>£40.<|im_end|>'), { text: '£40.', thinking: 'hmm' });
  assert.deepEqual(splitThinking('hmm</think>£40.', '…<think>'), { text: '£40.', thinking: 'hmm' });
});

test('long requests are shortened, keeping the question', async () => {
  const out = fitMessages([{ role: 'system', content: 'x'.repeat(9000) }, { role: 'user', content: 'Can we afford it?' }], 3000);
  assert.ok(out[0].content.length < 3000 && /shortened/.test(out[0].content));
  assert.equal(out[1].content, 'Can we afford it?');
  const phone = fakePhone({ tooLong: 2 });
  const r = await createRunner(phone).generate({ memory: 4e9 }, { model: 'a.gguf' }, [{ role: 'system', content: 'word '.repeat(4000) }, { role: 'user', content: 'Q?' }]);
  assert.equal(r.text, 'Fine.');
  const sizes = phone.seen.requests.map((x) => x.prompt.length);
  assert.ok(sizes[0] > sizes[1] && sizes[1] > sizes[2], 'tries again with less');
});

test('Google AI Edge and PocketPal models get messages, GGUF models a finished prompt', async () => {
  const phone = fakePhone(), run = createRunner(phone), msgs = [{ role: 'user', content: 'Hi' }];
  await run.generate({}, { model: 'a.gguf' }, msgs); await run.generate({}, { model: 'b.litertlm' }, msgs); await run.generate({}, { model: 'pocketpal' }, msgs);
  assert.deepEqual(phone.seen.requests.map((r) => [!!r.prompt, r.messages.length]), [[true, 0], [false, 1], [false, 1]]);
});

test('memory for a conversation suits the phone, unless set', () => {
  assert.equal(contextSize({ memory: 4e9 }), 4096);
  assert.equal(contextSize({ memory: 8 * 1024 ** 3 }), 8192);
  assert.equal(contextSize({ memory: 4e9 }, { context: 16384 }), 16384);
});
