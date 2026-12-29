// "AI models": choose, download, import, try and remove the models that run on this phone.
import { $, esc, app, BRAND, toast, sheet, ask } from './ui.js';
import { CATALOGUE } from './models-catalogue.js';
import * as ai from './local-ai.js';

const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
const count = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const KIND = { litertlm: 'Google AI Edge', gguf: 'GGUF' };
const kindOf = (id) => (/\.gguf$/i.test(id) ? 'gguf' : 'litertlm');
const FIT = { tight: 'Heavy for this phone. It may be slow, or close other apps.', big: "Too big for this phone. It probably won't start." };
const MOVING = ['downloading', 'waiting', 'importing', 'checking'];
const select = (key, list, value) => `<select data-opt="${key}">${list.map(([v, l]) => `<option value="${v}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
const toggle = (key, on, text) => `<label class="check"><input type="checkbox" data-opt="${key}" ${on ? 'checked' : ''}><span>${text}</span></label>`;

export async function modelsScreen({ back, backLabel = 'Back', offline, onPhone }) {
  if (!ai.available()) {
    app.innerHTML = `${BRAND}<h1>AI models</h1><p class="muted">Models run in the Hearth app on a phone or tablet.</p><button class="btn soft wide" id="back">${esc(backLabel)}</button>`;
    $('#back').onclick = back; return;
  }
  let phone = await ai.info(), config = await ai.getConfig(), mine = [], kind = 'all', searchKind = phone.litertlm ? 'litertlm' : 'gguf';
  const android = phone.platform === 'android';
  const fileOf = (m) => ai.fileFor(m, phone.platform);
  const best = CATALOGUE.filter((m) => phone[m.kind] && !m.account && ai.fit(fileOf(m).size, phone) === 'good').sort((a, b) => b.rank - a.rank)[0];

  app.innerHTML = `<div class="top"><button class="btn soft slim" id="back">‹ ${esc(backLabel)}</button></div>
    <h1>AI models</h1>
    <p class="muted">These run on this phone. Once downloaded they work with no internet, and your figures aren't sent to an AI company.</p>
    <p class="small muted" id="about"></p>
    <h2>On this phone</h2><div id="mine"></div>
    <div class="row wrap gap"><button class="btn soft slim" id="import">Import a file</button><button class="btn soft slim" id="offline" hidden>Ask a question here</button></div>
    ${toggle('wifiOnly', config.wifiOnly, 'Download on Wi-Fi only')}
    <h2>When Hearth uses it</h2>
    <div class="note">${select('use', [['backup', "When Ollama isn't available"], ['always', 'Always, on this phone'], ['off', 'Never']], config.use)}
      <p class="small muted gap last">Ollama on a computer can usually run a larger model, which gives better answers.</p></div>
    ${onPhone ? '' : `<h2>Away from home</h2>
    <div class="note">${toggle('summary', config.summary, "<b>Keep a summary on this phone</b><br><span class=\"small muted\">So you can ask about your money when Hearth can't be reached: balances, this month's spending, budgets, goals and bills. It's encrypted, refreshed when you open Hearth, and deleted when you sign out or switch this off.</span>")}</div>`}
    <h2>Suggested models</h2><div class="seg" id="kinds">${[['all', 'All'], ['litertlm', 'Google AI Edge'], ['gguf', 'GGUF']].map(([k, l]) => `<button data-kind="${k}">${l}</button>`).join('')}</div>
    <div id="suggested" class="stack gap"></div>
    <h2>Find more models</h2>
    <p class="small muted">Search Hugging Face, where PocketPal and Google AI Edge Gallery get their models. Anyone can publish there, so prefer names you recognise.</p>
    <div class="seg" id="skinds">${[['litertlm', 'Google AI Edge'], ['gguf', 'GGUF (PocketPal)']].filter(([k]) => phone[k]).map(([k, l]) => `<button data-skind="${k}">${l}</button>`).join('')}</div>
    <form id="search" class="row gap"><input type="search" name="q" placeholder="e.g. qwen, gemma, phi" autocapitalize="off" autocorrect="off" aria-label="Search models"><button class="btn slim fixed">Search</button></form>
    <div id="found" class="stack gap"></div>
    ${android ? `<h2>PocketPal</h2><div class="note"><p>Already have a model in PocketPal? Hearth can borrow it, so you don't download it twice.</p>
      <ol class="steps small muted"><li>In PocketPal, load a model. In its settings turn on <b>Local API server</b> and turn off <b>Auto Offload/Load</b>. (In the store version this is part of PocketPal Plus; the version on its GitHub page includes it.)</li><li>Come back here and tap the button.</li></ol>
      <button class="btn soft slim gap" id="pocketpal"></button></div>` : ''}
    <details><summary>How models run</summary>
      <label><span>Conversation memory</span>${select('context', [[0, 'Automatic for this phone'], [2048, 'Very short (2,048 tokens)'], [4096, 'Short (4,096)'], [8192, 'Medium (8,192)'], [16384, 'Long (16,384)']], config.context)}</label>
      <p class="small muted">From Medium up, Ask Hearth can look things up in your data. Below that it answers from a summary.</p>
      <label><span>Run on</span>${select('accelerator', [['auto', 'Automatic (graphics chip, then processor)'], ['gpu', 'Graphics chip only'], ['cpu', 'Processor only']], config.accelerator)}</label>
      <p class="small muted">If a model closes Hearth or writes nonsense, choose Processor only.${android ? ' GGUF models always use the processor on Android.' : ''}</p>
      <label><span>Processor cores</span>${select('threads', [[0, `Automatic (${phone.threads})`], ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, n])], config.threads)}</label>
      <button class="btn soft slim gap" id="token">Hugging Face token</button></details>
    <p class="small muted gap-lg">Apps can't see each other's files, so models inside PocketPal or AI Edge Gallery have to be downloaded here too, or brought in with <b>Import a file</b>.</p>`;

  let open = true;
  $('#back').onclick = () => { open = false; clearInterval(timer); back(); };
  $('#offline').onclick = () => { open = false; clearInterval(timer); offline(); };
  const report = (e) => toast(e.message || String(e), 6000);
  const save = async (values) => { config = await ai.setConfig(values); };

  // ---- on this phone
  function drawMine() {
    $('#about').textContent = `This phone has ${Math.round(phone.memory / 1024 ** 3)} GB of memory and ${size(phone.free)} of free storage.`;
    $('#offline').hidden = !config.model;
    if (android) $('#pocketpal').textContent = config.model === ai.POCKETPAL ? 'Using PocketPal (tap to stop)' : "Use PocketPal's model";
    $('#mine').innerHTML = mine.length ? `<ul class="list">${mine.map((m) => {
      const ready = m.state === 'ready', moving = MOVING.includes(m.state), pct = m.size ? Math.min(100, Math.floor(((m.received || 0) / m.size) * 100)) : 0;
      const status = ready ? size(m.size) : m.state === 'checking' ? 'Checking the file…' : m.state === 'error' ? `<span class="bad">${esc(m.error)}</span>`
        : `${m.state === 'waiting' ? esc(m.detail || 'Waiting') : m.state === 'importing' ? 'Copying' : 'Downloading'}: ${size(m.received || 0)}${m.size ? ` of ${size(m.size)} (${pct}%)` : ''}`;
      return `<li class="model" data-model="${esc(m.id)}"><div class="main"><div class="title">${esc(m.name)} ${config.model === m.id ? '<span class="chip ok">In use</span>' : ''}</div><div class="meta">${KIND[kindOf(m.id)]} · ${status}</div>
        ${moving && m.state !== 'checking' ? `<div class="bar2" role="progressbar" aria-valuenow="${pct}" aria-label="${esc(m.name)}"><i data-pct="${pct}"></i></div>` : ''}
        <div class="row wrap gap">${ready && config.model !== m.id ? '<button class="btn slim" data-do="use">Use</button>' : ''}${ready ? '<button class="btn soft slim" data-do="try">Try it</button>' : ''}${m.state === 'error' && m.url ? '<button class="btn soft slim" data-do="again">Try again</button>' : ''}<button class="btn soft slim" data-do="remove">${moving ? 'Cancel' : 'Remove'}</button></div></div></li>`;
    }).join('')}</ul>` : '<div class="note muted">No models yet. Pick one below to get started.</div>';
    app.querySelectorAll('[data-pct]').forEach((b) => { b.style.width = `${b.dataset.pct}%`; }); // (inline styles in the HTML are blocked)
  }
  async function refresh() {
    const before = mine;
    try { mine = await ai.installed(); } catch (e) { return report(e); }
    if (!open) return;
    for (const m of mine.filter((x) => x.state === 'ready' && before.some((b) => b.id === x.id && b.state !== 'ready'))) {
      if (!config.model) { await save({ model: m.id }); toast(`${m.name} is ready, and Hearth will use it`); } else toast(`${m.name} is ready`);
    }
    drawMine();
    if (JSON.stringify(before.map((m) => [m.id, m.state])) !== JSON.stringify(mine.map((m) => [m.id, m.state]))) drawSuggested();
  }
  $('#mine').onclick = async (e) => {
    const what = e.target.closest('[data-do]')?.dataset.do; if (!what) return;
    const m = mine.find((x) => x.id === e.target.closest('[data-model]').dataset.model);
    try {
      if (what === 'use') { await save({ model: m.id }); toast(`Hearth will use ${m.name}`); drawMine(); }
      if (what === 'try') tryIt(phone, config, m);
      if (what === 'again') await start(() => ai.download({ repo: m.repo, file: decodeURIComponent(new URL(m.url).pathname.split('/resolve/main/')[1]), size: m.size, sha256: m.sha256, name: m.name }));
      if (what === 'remove') {
        if (m.state === 'ready' && !await ask(`Remove ${m.name} and free ${size(m.size)}? You can download it again later.`, 'Remove')) return;
        await ai.remove(m.id);
        if (config.model === m.id) await save({ model: '' });
        phone = await ai.info(); refresh();
      }
    } catch (err) { report(err); }
  };

  // ---- downloading
  async function start(go, bytes = 0, name = '') {
    if (ai.fit(bytes, phone) === 'big' && !await ask(`${name} is ${size(bytes)}. This phone has ${Math.round(phone.memory / 1024 ** 3)} GB of memory, so it probably won't start. Download it anyway?`, 'Download')) return;
    try { await go(); toast(android ? 'Download started. You can leave this screen or close Hearth.' : "Download started. You can use other apps, but don't swipe Hearth away until it finishes."); } catch (e) { report(e); }
    refresh();
  }
  const have = (path) => mine.find((m) => m.id === ai.fileId(path));
  const state = (path) => { const m = have(path); return !m || m.state === 'error' ? '' : m.state === 'ready' ? 'On this phone' : 'On its way'; };

  function drawSuggested() {
    app.querySelectorAll('[data-kind]').forEach((b) => b.classList.toggle('on', b.dataset.kind === kind));
    const order = { good: 0, tight: 1, big: 2 }, rate = (m) => order[ai.fit(fileOf(m).size, phone)];
    const list = CATALOGUE.map((m, i) => ({ m, i })).filter(({ m }) => phone[m.kind] && (kind === 'all' || m.kind === kind))
      .sort((a, b) => (b.m === best) - (a.m === best) || rate(a.m) - rate(b.m) || b.m.rank - a.m.rank);
    $('#suggested').innerHTML = list.map(({ m, i }) => {
      const f = fileOf(m), got = state(f.file), fit = FIT[ai.fit(f.size, phone)];
      return `<div class="card ${m === best ? 'best' : ''}"><div class="title">${esc(m.name)} <span class="chip">${KIND[m.kind]}</span>${m === best ? ' <span class="chip ok">Best for this phone</span>' : ''}</div>
        <p>${esc(m.note)}</p><p class="small muted">${size(f.size)} · ${esc(m.licence)} licence${m.account ? ' · needs a free Hugging Face account' : ''}</p>
        ${m.rank <= 1 ? '<p class="small warn">Very small models often get sums and facts wrong. Check what it tells you.</p>' : ''}${fit ? `<p class="small warn">${fit}</p>` : ''}
        ${got ? `<span class="chip">${got}</span>` : `<button class="btn ${m === best ? '' : 'soft'} slim" data-get="${i}">Download</button>`}</div>`;
    }).join('');
  }
  $('#suggested').onclick = (e) => {
    const b = e.target.closest('[data-get]'); if (!b) return; const m = CATALOGUE[b.dataset.get];
    if (m.account && !phone.token) return tokenHelp(fileOf(m).repo);
    b.disabled = true; start(() => ai.downloadSuggested(m, phone.platform), fileOf(m).size, m.name).finally(() => { b.disabled = false; });
  };
  $('#kinds').onclick = (e) => { const b = e.target.closest('[data-kind]'); if (b) { kind = b.dataset.kind; drawSuggested(); } };

  // ---- search
  const markSearch = () => app.querySelectorAll('[data-skind]').forEach((b) => b.classList.toggle('on', b.dataset.skind === searchKind));
  $('#skinds').onclick = (e) => { const b = e.target.closest('[data-skind]'); if (b) { searchKind = b.dataset.skind; $('#found').innerHTML = ''; markSearch(); } };
  $('#search').onsubmit = async (e) => {
    e.preventDefault(); $('#search input').blur(); $('#found').innerHTML = '<p class="muted"><span class="spin"></span>Searching…</p>';
    try {
      const list = await ai.search(searchKind, e.target.q.value.trim());
      $('#found').innerHTML = list.map((m) => `<div class="card"><div class="title">${esc(m.name)}</div><p class="small muted">by ${esc(m.by)} · ${count(m.downloads)} downloads</p><div data-files><button class="btn soft slim" data-choose="${esc(m.repo)}">Choose file</button></div></div>`).join('') || '<p class="muted">Nothing found. Try a shorter word.</p>';
    } catch (err) { $('#found').innerHTML = `<p class="bad">${esc(err.message)}</p>`; }
  };
  $('#found').onclick = async (e) => {
    const b = e.target.closest('[data-choose]');
    if (b) {
      const slot = b.closest('[data-files]'), repo = b.dataset.choose; b.disabled = true;
      try {
        const { files, gated } = await ai.files(repo, searchKind, phone.platform);
        slot.innerHTML = files.map((f) => `<div class="file"><div><b>${esc(f.quant || ai.label(f.file.split('/').pop()))}</b>${f.best ? ' <span class="chip ok">Best choice</span>' : ''}<div class="small muted">${size(f.size)}${FIT[ai.fit(f.size, phone)] ? ` · ${FIT[ai.fit(f.size, phone)]}` : ''}</div></div>
          ${state(f.file) ? `<span class="chip">${state(f.file)}</span>` : '<button class="btn soft slim" data-file>Download</button>'}</div>`).join('') || '<p class="small muted">This one has no file that runs on phones.</p>';
        slot.querySelectorAll('.file').forEach((row, i) => row.querySelector('[data-file]')?.addEventListener('click', () => {
          const f = files[i], name = repo.split('/').pop().replace(/-GGUF$/i, '');
          if (gated && !phone.token) return tokenHelp(repo);
          start(() => ai.download({ ...f, name: `${name}${f.quant ? ` (${f.quant})` : ''}` }), f.size, name);
        }));
      } catch (err) { b.disabled = false; report(err); }
    }
  };

  // ---- everything else
  app.onchange = async (e) => {
    const k = e.target.dataset?.opt; if (!k) return;
    try { await save({ [k]: e.target.type === 'checkbox' ? e.target.checked : ['context', 'threads'].includes(k) ? Number(e.target.value) : e.target.value }); toast(k === 'summary' && config.summary ? 'On. The summary is saved the next time you open Hearth.' : 'Saved'); } catch (err) { report(err); }
  };
  $('#import').onclick = async () => { try { const r = await ai.importFile(); if (r.id) refresh(); } catch (e) { report(e); } };
  if (android) $('#pocketpal').onclick = async () => {
    try {
      if (config.model === ai.POCKETPAL) await save({ model: '' });
      else {
        toast('Asking PocketPal…');
        const r = await ai.generate(phone, { ...config, model: ai.POCKETPAL }, [{ role: 'user', content: 'Reply with the word: ready' }], { maxTokens: 200 });
        if (!r) return;
        await save({ model: ai.POCKETPAL }); toast("Hearth will use PocketPal's model");
      }
      drawMine();
    } catch (e) { report(e); }
  };
  function tokenHelp(repo) {
    const { el, close } = sheet(`<h1>Hugging Face token</h1>${repo ? '<p>This model needs a free Hugging Face account.</p>' : ''}
      <ol class="steps small"><li>Sign in at <b>huggingface.co</b> in your browser.</li><li>${repo ? `Open <b>huggingface.co/${esc(repo)}</b> and accept the licence.` : "Open the model's page and accept its licence."}</li><li>Go to <b>Settings → Access Tokens</b>, make a <b>Read</b> token and paste it here.</li></ol>
      <form class="stack"><input name="t" type="password" autocomplete="off" placeholder="hf_…" aria-label="Access token"><div class="row"><button type="button" class="btn soft" data-close>Cancel</button><button class="btn">Save</button></div></form>
      <p class="small muted gap">It's kept on this phone and only ever sent to huggingface.co. Save it empty to remove it.</p>`);
    el.querySelector('form').onsubmit = async (e) => { e.preventDefault(); await ai.setToken(e.target.t.value.trim()).catch(report); phone = await ai.info(); close(); toast('Saved'); };
  }
  $('#token').onclick = () => tokenHelp('');

  markSearch(); drawSuggested(); await refresh();
  const timer = setInterval(() => { if (document.visibilityState === 'visible' && mine.some((m) => MOVING.includes(m.state))) refresh(); }, 1500);
}

/** Ask a model one question, to see that it works and how fast it is here. */
async function tryIt(phone, config, m) {
  let open = true;
  const { el } = sheet(`<h1>${esc(m.name)}</h1><div class="answer" id="try"><p class="muted"><span class="spin"></span>Starting… The first time can take a minute.</p></div><button class="btn soft wide gap" data-close>Close</button>`, () => { open = false; ai.stop().catch(() => {}); });
  const out = el.querySelector('#try');
  try {
    const r = await ai.generate(phone, { ...config, model: m.id }, [{ role: 'user', content: 'In two sentences, what is a good first step for saving money each month?' }], { maxTokens: 300, onText: (t) => { if (open) out.textContent = t || 'Thinking…'; } });
    if (!open) return;
    const speed = r.writeMs > 0 ? r.tokens / (r.writeMs / 1000) : 0;
    out.innerHTML = `<p>${esc(r.text || 'The model started, but gave an empty answer.')}</p><p class="small muted">${speed ? `${speed.toFixed(1)} tokens a second ` : ''}on the ${r.backend === 'GPU' ? 'graphics chip' : 'processor'}. ${speed >= 10 ? "That's comfortable for Hearth." : speed >= 4 ? 'Fine for questions; longer reviews will take a few minutes.' : "That's slow: a smaller model will feel better."}</p>`;
  } catch (e) { if (open) out.innerHTML = `<p class="bad">${esc(e.message)}</p>`; }
}
