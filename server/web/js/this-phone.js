// Settings → This phone: only when Hearth runs on the phone by itself. The locking is done by the phone app
// (window.hearthLocal, from mobile/www/phone-hearth.js).
import { state, api, toast, fail, sheet } from './core.js';

export async function renderThisPhone(el) {
  const phone = window.hearthLocal, s = await phone.status();
  const way = s.platform === 'ios' ? 'Face ID, Touch ID or passcode' : 'fingerprint, face or screen lock';
  el.innerHTML = `<div class="settings-group surface pad"><h3>Unlocking</h3>
      <label class="row"><label class="switch"><input type="checkbox" id="quick" ${s.quick ? 'checked' : ''} ${s.canQuick || s.quick ? '' : 'disabled'}><i></i></label> Unlock with ${way}</label>
      ${s.canQuick || s.quick ? '' : `<p class="small muted">Set up a ${way} in the phone's own settings first.</p>`}
      <label class="f" style="margin-top:12px"><span>Lock Hearth after leaving it for</span><select id="after">${[[0, 'Straight away'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [60, '1 hour']].map(([v, l]) => `<option value="${v}" ${v === phone.lockAfter() ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="row" style="margin-top:14px"><button class="btn soft" data-do="password">Change password</button><button class="btn soft" data-do="lock">Lock now</button></div></div>
    <div class="settings-group surface pad"><h3>What's stored here</h3>
      <ul class="small" style="margin:0;padding-left:18px;line-height:1.6"><li>All of Hearth's data is on this phone, encrypted with a 256-bit key (AES-GCM). It's left out of the phone's own backups.</li>
      <li>The key is locked with your password${s.quick ? ` and with your ${way}` : ''}. There's no other way in, so keep the password somewhere safe.</li>
      <li>Bank sync, Outlook, calendars and price checks run while Hearth is open, and need the internet. Everything else works without it.</li></ul>
      <p style="margin-bottom:0"><a href="#/settings/data">Make a backup</a></p></div>
    <div class="settings-group surface pad"><h3>Delete from this phone</h3><p class="small muted">Removes all of Hearth's data here. Make a backup first if you might want it again.</p><button class="btn ghost" data-do="destroy">Delete everything on this phone</button></div>`;
  el.querySelector('#quick').onchange = async (e) => {
    try { await phone.setQuick(e.target.checked); toast(e.target.checked ? 'On' : 'Off'); } catch (err) { if (err.message !== 'cancelled') fail(err); }
    renderThisPhone(el);
  };
  el.querySelector('#after').onchange = async (e) => { await phone.setLockAfter(Number(e.target.value)).catch(fail); toast('Saved'); };
  el.querySelector('[data-do=lock]').onclick = () => phone.lock();
  el.querySelector('[data-do=destroy]').onclick = () => { if (confirm("Delete all of Hearth's data on this phone? This can't be undone.")) phone.destroy(); };
  el.querySelector('[data-do=password]').onclick = () => {
    const { el: s2, close } = sheet(`<h2>Change password</h2><form><label class="f"><span>Current password</span><input type="password" name="old" required autocomplete="current-password"></label>
      <label class="f"><span>New password (10 characters or more)</span><input type="password" name="p1" required minlength="10" autocomplete="new-password"></label>
      <label class="f"><span>The same again</span><input type="password" name="p2" required minlength="10" autocomplete="new-password"></label><div class="row end"><button class="btn">Change</button></div></form>`);
    s2.querySelector('form').onsubmit = async (e) => {
      e.preventDefault(); const d = Object.fromEntries(new FormData(e.target)), b = e.target.querySelector('button');
      if (d.p1 !== d.p2) return fail(new Error("The two new passwords aren't the same."));
      b.disabled = true;
      try { await phone.changePassword(d.old, d.p1); await api(`/users/${state.me.user.id}`, { method: 'PATCH', body: { password: d.p1 } }); close(); toast('Password changed'); } catch (err) { fail(err); b.disabled = false; }
    };
  };
}
