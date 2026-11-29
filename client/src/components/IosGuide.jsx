import { useState } from 'react';
import { Export, PlusSquare, Copy, Check, AppleLogo, Compass, X } from '@phosphor-icons/react';

// ---------- iPhone / iPad detection ----------
const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
const devPreview = import.meta.env.DEV && new URLSearchParams(location.search).has('preview-ios');
export const isIOS = devPreview || /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = !devPreview && (navigator.standalone === true || matchMedia('(display-mode: standalone)').matches);
const isIPad = /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// Chrome/Firefox/Edge on iOS and in-app browsers (Instagram, Facebook, Google app...) aren't Safari.
export const isIOSSafari = devPreview || (isIOS && /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|Instagram|FBAN|FBAV|Line\/|Snapchat|DuckDuckGo/.test(ua));
/** True when an iPhone user should first add Klei to the Home Screen. */
export const needsIOSInstall = isIOS && !isStandalone;

function CopyButton({ text, label }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn ghost sm" onClick={async () => {
      try { await navigator.clipboard.writeText(text); } catch { /* older iOS */ const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
      setDone(true); setTimeout(() => setDone(false), 2000);
    }}>{done ? <Check size={15} weight="bold" /> : <Copy size={15} weight="bold" />}{done ? 'Copied' : label}</button>
  );
}

function Step({ n, children }) {
  return (
    <li className="ios-step">
      <span className="ios-n">{n}</span>
      <div className="grow">{children}</div>
    </li>
  );
}

/** Full set-up guide shown on the sign-in screen on iPhone (in Safari, not yet added). */
export default function IosGuide({ invite, inviter, onContinue }) {
  const link = location.href;
  if (!isIOSSafari) {
    return (
      <div className="ios-guide">
        <div className="ios-head"><Compass size={22} weight="bold" /><b>Open Klei in Safari</b></div>
        <p className="muted">On iPhone, Klei installs from Safari. Copy this link, open <b>Safari</b>, paste it in the address bar and follow the steps there.</p>
        <CopyButton text={link} label="Copy link" />
      </div>
    );
  }
  return (
    <div className="ios-guide">
      <div className="ios-head"><AppleLogo size={22} weight="fill" /><b>Set up Klei on your {isIPad ? 'iPad' : 'iPhone'}</b></div>
      <p className="muted" style={{ margin: '0 0 4px' }}>{inviter && <><b style={{ color: 'var(--ink)' }}>{inviter} invited you.</b> </>}Klei works like an app from your Home Screen. That's also where notifications work. It takes 30 seconds.</p>
      <ol className="ios-steps">
        {invite && (
          <Step n={1}>
            Copy your invite code first:
            <div className="row" style={{ marginTop: 8 }}>
              <span className="ios-code mono">{invite}</span>
              <CopyButton text={invite} label="Copy" />
            </div>
          </Step>
        )}
        <Step n={invite ? 2 : 1}>
          Tap the <b>Share</b> button <span className="ios-ico"><Export size={18} weight="bold" /></span> {isIPad ? 'at the top of Safari' : 'at the bottom of Safari'}.
        </Step>
        <Step n={invite ? 3 : 2}>
          Scroll down, tap <b>Add to Home Screen</b> <span className="ios-ico"><PlusSquare size={18} weight="bold" /></span>, then <b>Add</b>.
        </Step>
        <Step n={invite ? 4 : 3}>
          Open <b>Klei</b> from your Home Screen{invite ? <>, tap <b>I have an invite code</b> and paste the code.</> : ' and sign in.'}
        </Step>
      </ol>
      <button type="button" className="ios-skip" onClick={onContinue}>Continue in Safari instead</button>
    </div>
  );
}

/** Small reminder inside the app for iPhone users who signed in from a Safari tab. */
export function IosInstallBanner() {
  const key = 'kin.iosBannerHidden';
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(key) === '1'; } catch { return false; } });
  if (!needsIOSInstall || !isIOSSafari || hidden) return null;
  return (
    <div className="ios-banner">
      <PlusSquare size={20} weight="bold" style={{ flexShrink: 0 }} />
      <div className="grow">
        <b>Add Klei to your Home Screen</b>
        <div>Tap Share <Export size={13} weight="bold" style={{ verticalAlign: -2 }} />, then Add to Home Screen. Open Klei from the icon to get notifications (you'll sign in once more there).</div>
      </div>
      <button className="icon-btn" aria-label="Hide" onClick={() => { setHidden(true); try { localStorage.setItem(key, '1'); } catch { /* private mode */ } }}><X size={16} weight="bold" /></button>
    </div>
  );
}
