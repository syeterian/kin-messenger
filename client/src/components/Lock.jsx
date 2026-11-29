import { useEffect, useState } from 'react';
import { LockKey, Backspace } from '@phosphor-icons/react';
import { useStore, setState, getState, logout } from '../lib/store.js';
import { hashPin } from '../lib/crypto.js';

let hiddenAt = 0;
let armed = false;

/** App lock: asks for a PIN at start and after the app has been in the background. */
export function useAppLock() {
  const lock = useStore((s) => s.settings.lock);
  const locked = useStore((s) => s.locked);
  useEffect(() => {
    if (!lock) return;
    if (!armed) { armed = true; setState({ locked: true }); }
    const vis = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > (lock.after ?? 60) * 1000) setState({ locked: true });
    };
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, [lock]);
  return !!lock && locked;
}

export default function Lock() {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [fails, setFails] = useState(0);

  async function check(p) {
    const lock = getState().settings.lock;
    const { hash } = await hashPin(p, lock.salt);
    if (hash === lock.hash) setState({ locked: false });
    else {
      setFails((f) => f + 1);
      setErr('Wrong PIN');
      setPin('');
    }
  }
  const press = (d) => {
    if (pin.length >= 6) return;
    const next = pin + d;
    setErr('');
    setPin(next);
    if (next.length === getState().settings.lock.length) check(next);
  };
  useEffect(() => {
    const k = (e) => { if (/^\d$/.test(e.key)) press(e.key); if (e.key === 'Backspace') setPin((p) => p.slice(0, -1)); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  const len = getState().settings.lock?.length || 4;

  return (
    <div className="lock">
      <div className="card">
        <LockKey size={30} weight="bold" color="var(--ink)" />
        <h2 style={{ margin: 0, fontWeight: 600, color: 'var(--ink)' }}>Klei is locked</h2>
        <div className="pin-dots">{Array.from({ length: len }, (_, i) => <i key={i} className={i < pin.length ? 'on' : ''} />)}</div>
        <div style={{ minHeight: 20, color: 'var(--red)', fontSize: 13 }}>{err}</div>
        <div className="keypad">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => <button key={n} onClick={() => press(String(n))}>{n}</button>)}
          <span />
          <button onClick={() => press('0')}>0</button>
          <button onClick={() => setPin((p) => p.slice(0, -1))} aria-label="Delete" style={{ border: 0, background: 'none' }}><Backspace size={22} /></button>
        </div>
        {fails >= 3 && <button className="btn ghost sm" onClick={logout}>Forgot PIN? Sign out of this device</button>}
      </div>
    </div>
  );
}
