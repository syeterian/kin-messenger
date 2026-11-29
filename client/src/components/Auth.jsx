import { useEffect, useState } from 'react';
import { LockKey, UsersThree, ShieldCheck, EyeSlash, ClipboardText } from '@phosphor-icons/react';
import { authenticate, useStore } from '../lib/store.js';
import { api } from '../lib/api.js';
import IosGuide, { needsIOSInstall, isIOS } from './IosGuide.jsx';

export default function Auth() {
  const boot = useStore((s) => s.bootstrap);
  const params = new URLSearchParams(location.search);
  const [mode, setMode] = useState(boot?.needsSetup ? 'setup' : params.get('invite') ? 'register' : 'login');
  const [form, setForm] = useState({ username: '', password: '', displayName: '', invite: params.get('invite') || '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [inviter, setInviter] = useState('');
  // iPhone in Safari: show "add to Home Screen first" steps instead of the form (setup of the very first admin excepted)
  const [skipIosGuide, setSkipIosGuide] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const canPaste = isIOS && !!navigator.clipboard?.readText;
  async function pasteInvite() {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      const m = t.match(/[A-Z0-9]{5}-[A-Z0-9]{5}/i);
      if (m) setForm((f) => ({ ...f, invite: m[0].toUpperCase() }));
    } catch { /* paste refused */ }
  }

  useEffect(() => {
    if (mode !== 'register' || form.invite.length < 11) return setInviter('');
    api(`/invites/${encodeURIComponent(form.invite.trim())}/check`).then((r) => setInviter(r.from)).catch(() => setInviter(''));
  }, [form.invite, mode]);

  async function submit(e) {
    e.preventDefault();
    setErr('');
    if (!window.isSecureContext) { setErr('Klei needs a secure (https) connection to protect your keys.'); return; }
    setBusy(true);
    try {
      await authenticate(mode === 'login' ? 'login' : 'register', mode === 'login' ? { username: form.username, password: form.password } : form);
      history.replaceState(null, '', '/');
    } catch (e2) { setErr(e2.message); }
    setBusy(false);
  }

  const points = [
    [LockKey, 'pale-blue', 'Encrypted on your device', 'Messages, photos, voice notes and statuses are locked before they leave your phone. The server only stores scrambled data.'],
    [UsersThree, 'pale-green', 'Family and friends only', 'Nobody can join without an invite from someone already here. No phone number needed.'],
    [EyeSlash, 'pale-yellow', 'No ads, no tracking', 'No link previews, no analytics, no contact upload. Photo location data is removed before sending.'],
    [ShieldCheck, 'pale-red', 'Check who you talk to', 'Compare safety numbers with anyone to confirm nobody is listening in between.'],
  ];

  return (
    <div className="auth">
      <div className="auth-side">
        <div className="row"><img src="/icon.svg" alt="" width="34" height="34" style={{ borderRadius: 8 }} /><b style={{ fontSize: 18, color: 'var(--ink)' }}>Klei</b></div>
        <h1 className="fade-in">A private place to talk with the people you love.</h1>
        <div className="points">
          {points.map(([I, bg, t, d], i) => (
            <div className="point fade-in" key={t} style={{ animationDelay: `${i * 80 + 150}ms` }}>
              <div className="pi" style={{ background: `var(--${bg})`, color: `var(--${bg.replace('pale-', '')})` }}><I size={18} weight="bold" /></div>
              <b>{t}</b><p>{d}</p>
            </div>
          ))}
        </div>
      </div>
      <div className="auth-form">
        {needsIOSInstall && !skipIosGuide && mode !== 'setup' ? (
          <div className="auth-card fade-in">
            <IosGuide invite={form.invite.trim().toUpperCase()} inviter={inviter} onContinue={() => setSkipIosGuide(true)} />
          </div>
        ) : (
        <form className="auth-card fade-in" onSubmit={submit}>
          <h2>{mode === 'setup' ? 'Set up your family space' : mode === 'register' ? 'Join with an invite' : 'Welcome back'}</h2>
          <p className="muted" style={{ margin: 0 }}>
            {mode === 'setup' ? 'You are the first person here, so you become the admin. Then invite your family.'
              : mode === 'register' ? (inviter ? `${inviter} invited you.` : 'Paste the invite code someone sent you.')
                : 'Sign in to continue your conversations.'}
          </p>
          {mode === 'register' && (
            <label className="field"><span>Invite code</span>
              <div className="row" style={{ gap: 8 }}>
                <input className="input mono" value={form.invite} onChange={set('invite')} placeholder="ABCDE-FGHJK" autoCapitalize="characters" required />
                {canPaste && <button type="button" className="btn ghost" onClick={pasteInvite} style={{ flexShrink: 0 }}><ClipboardText size={16} weight="bold" /> Paste</button>}
              </div>
            </label>
          )}
          {mode !== 'login' && (
            <label className="field"><span>Your name</span>
              <input className="input" value={form.displayName} onChange={set('displayName')} placeholder="How family will see you" required maxLength={40} />
            </label>
          )}
          <label className="field"><span>Username</span>
            <input className="input" value={form.username} onChange={set('username')} autoComplete="username" autoCapitalize="none" required pattern="[A-Za-z0-9_.]{3,24}" title="3-24 letters, numbers, dots or underscores" />
          </label>
          <label className="field"><span>Password</span>
            <input className="input" type="password" value={form.password} onChange={set('password')} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={8} />
          </label>
          {err && <div className="err" role="alert">{err}</div>}
          <button className="btn block" disabled={busy}>{busy ? 'Please wait' : mode === 'login' ? 'Sign in' : mode === 'setup' ? 'Create admin account' : 'Join'}</button>
          {mode !== 'setup' && (
            <button type="button" className="btn ghost block" onClick={() => { setErr(''); setMode(mode === 'login' ? 'register' : 'login'); }}>
              {mode === 'login' ? 'I have an invite code' : 'I already have an account'}
            </button>
          )}
          <p className="muted" style={{ fontSize: 12.5, margin: '8px 0 0' }}>
            Each device gets its own encryption key. Signing in on a new device starts its history fresh, and older messages stay on the devices that received them.
          </p>
        </form>
        )}
      </div>
    </div>
  );
}
