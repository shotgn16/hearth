// Drives Hearth inside the iPhone simulator and reports to the computer running it (ios-simulator.sh). It's added to
// the app only for that test, never to a release.
const say = (o) => window.webkit ? realFetch('http://127.0.0.1:18777/', { method: 'POST', mode: 'no-cors', body: JSON.stringify(o) }).catch(() => {}) : null;
const realFetch = window.fetch.bind(window);
const ok = (good, what) => say({ good: !!good, what });
const until = async (what, ms = 90000) => { for (const t = Date.now(); Date.now() - t < ms;) { try { if (await what()) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 200)); } return false; };
const $ = (s) => document.querySelector(s);
addEventListener('error', (e) => say({ note: `script error: ${e.message}` })); addEventListener('unhandledrejection', (e) => say({ note: `unhandled: ${e.reason?.message || e.reason}` }));
const api = async (p, b) => { const r = await fetch(`api${p}`, { method: b ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('hl_token')}` }, body: b ? JSON.stringify(b) : undefined }); return JSON.parse(await r.text()); };
const step = localStorage.getItem('check') || 'start';
(async () => {
  if (!location.pathname.startsWith('/hearth/')) {
    if (!await until(() => $('#phone'))) return ok(false, `the app starts (${document.body.innerText.slice(0, 200)})`);
    if (step === 'start') { ok(true, 'the app starts'); }
    $('#phone').click(); return;
  }
  if (step === 'start') {
    if (!await until(() => $('[data-go2=fresh]'))) return ok(false, `the phone's own Hearth opens (${document.body.innerText.slice(0, 300)})`);
    $('[data-go2=fresh]').click(); $('[name=name]').value = 'Jack'; for (const n of ['p1', 'p2']) $(`[name=${n}]`).value = 'a long password';
    localStorage.setItem('check', 'made'); $('form').requestSubmit();
    if (!await until(() => $('.shell'))) return ok(false, `sets up with no server (${$('#problem')?.textContent || document.body.innerText.slice(0, 300)})`);
    ok(true, 'sets up with no server');
    for (const tab of ['#/money', '#/plan', '#/more', '#/']) { $(`a[href="${tab}"]`).click(); await new Promise((r) => setTimeout(r, 1200)); }
    ok($('.shell') && location.pathname === '/hearth/index.html', `every tab opens when tapped (${location.pathname})`);
    await api('/import/commit', { text: 'Date,Description,Amount\n01/12/2026,ZEBRA STORES,-23.40\n', account_id: (await api('/accounts'))[0].id });
    const web = await window.Capacitor.Plugins.HearthVault.http({ url: 'https://github.com/robots.txt' }).then((r) => r.status, (e) => e.message); ok(web === 200, `reaches the internet for bank sync and Outlook (${web})`);
    say({ next: 'relaunch' });
  } else if (step === 'made') {
    if (!await until(() => $('[name=password]'))) return ok(false, `opens locked (${document.body.innerText.slice(0, 300)})`);
    ok(true, 'after being closed it opens locked');
    $('[name=password]').value = 'not the password'; $('form').requestSubmit(); ok(await until(() => /isn't right/.test($('#problem')?.textContent)), 'a wrong password is refused');
    const t = Date.now(); $('[name=password]').value = 'a long password'; $('form').requestSubmit();
    ok(await until(() => $('.shell')) && (await api('/transactions')).rows.some((x) => /ZEBRA/i.test(x.description)), `the right one opens it, with everything there (${((Date.now() - t) / 1000).toFixed(1)} s)`);
    say({ next: 'done' });
  }
})().catch((e) => ok(false, `stopped: ${e.message}`));
