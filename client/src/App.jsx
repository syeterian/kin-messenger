import { useEffect, useState } from 'react';
import { ChatsCircle, CircleDashed, Phone, GearSix, LockKey } from '@phosphor-icons/react';
import { useStore, openChat } from './lib/store.js';
import Auth from './components/Auth.jsx';
import ChatList from './components/ChatList.jsx';
import ChatView from './components/ChatView.jsx';
import Status from './components/Status.jsx';
import Calls from './components/Calls.jsx';
import Settings from './components/Settings.jsx';
import CallScreen from './components/CallScreen.jsx';
import Lock, { useAppLock } from './components/Lock.jsx';
import { Toast } from './components/ui.jsx';
import { Confetti, SosOverlay } from './components/Extras.jsx';
import { setNativeTheme, runBack, useBackHandler } from './lib/native.js';
import { getState } from './lib/store.js';

// Hooks the Android app calls: back button and "open this chat" from a notification.
window.kinOpenChat = (id) => { if (getState().phase === 'ready') openChat(id); else history.replaceState(null, '', `/?chat=${encodeURIComponent(id)}`); };
window.kinBack = () => {
  // 1) menus, dialogs, viewers and side panels close first
  if (document.querySelector('.popover, .scrim')) { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return true; }
  const overlay = document.querySelector('.viewer, .story, .status-compose, .side');
  if (overlay) { overlay.querySelector('[aria-label="Close"]')?.click(); return true; }
  // 2) then whatever screen registered last (search, sub-pages, the open chat, other tabs)
  if (runBack()) return true;
  if (getState().activeChat) { openChat(null); return true; }
  return false;
};

function useTheme() {
  const settings = useStore((s) => s.settings);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = settings.theme === 'dark' || (settings.theme === 'system' && mq.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      setNativeTheme(dark);
      document.documentElement.dataset.size = settings.textSize || 'm';
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme, settings.textSize]);
}

const TABS = [
  ['chats', 'Chats', ChatsCircle],
  ['status', 'Updates', CircleDashed],
  ['calls', 'Calls', Phone],
  ['settings', 'Settings', GearSix],
];

export default function App() {
  useTheme();
  const phase = useStore((s) => s.phase);
  const active = useStore((s) => s.activeChat);
  const statuses = useStore((s) => s.statuses);
  const me = useStore((s) => s.me);
  const msgs = useStore((s) => s.msgs);
  const chats = useStore((s) => s.chats);
  const [tab, setTab] = useState('chats');
  const locked = useAppLock();
  // Back from Updates/Calls/Settings returns to Chats before leaving the app
  useBackHandler(tab !== 'chats', () => setTab('chats'));

  useEffect(() => {
    if (phase !== 'ready') return;
    const c = new URLSearchParams(location.search).get('chat');
    if (c) { openChat(c); history.replaceState(null, '', '/'); }
  }, [phase]);

  useEffect(() => {
    if (phase !== 'ready') return;
    let unread = 0;
    for (const id in msgs) {
      if (chats[id]?.state?.mutedUntil > Date.now()) continue;
      unread += msgs[id].filter((m) => !m.seen).length;
    }
    document.title = unread ? `(${unread}) Klei` : 'Klei';
    navigator.setAppBadge?.(unread || undefined).catch?.(() => {});
  }, [msgs, chats, phase]);

  if (phase === 'loading') {
    return <div style={{ height: '100dvh', display: 'grid', placeItems: 'center' }}><img src="/icon.svg" alt="Klei" width="56" height="56" style={{ borderRadius: 14, opacity: 0.9 }} /></div>;
  }
  if (phase === 'auth') return <><Auth /><Toast /></>;
  if (locked) return <Lock />;

  const unseenStatus = statuses.some((s) => !s.seen && s.userId !== me.id);
  const anyUnread = Object.values(msgs).some((l) => l.some((m) => !m.seen));

  return (
    <div className={`app${active ? ' chat-open' : ''}`}>
      <nav className="rail" aria-label="Sections">
        <img className="logo" src="/icon.svg" alt="Klei" />
        {TABS.map(([k, label, I]) => (
          <button key={k} className={`icon-btn${tab === k ? ' on' : ''}`} onClick={() => setTab(k)} title={label} aria-label={label}>
            <I size={22} weight={tab === k ? 'fill' : 'bold'} />
            {k === 'status' && unseenStatus && <span className="dot-badge" />}
            {k === 'chats' && anyUnread && tab !== 'chats' && <span className="dot-badge" />}
          </button>
        ))}
        <div className="spacer" />
        <span title="End-to-end encrypted" style={{ color: 'var(--faint)', padding: 8 }}><LockKey size={18} weight="bold" /></span>
      </nav>

      <section className="pane">
        {tab === 'chats' && <ChatList />}
        {tab === 'status' && <Status />}
        {tab === 'calls' && <Calls onOpenChat={() => setTab('chats')} />}
        {tab === 'settings' && <Settings />}
      </section>

      <main className="main">
        {active ? <ChatView key={active} chatId={active} /> : (
          <div className="empty-main">
            <div>
              <img src="/icon.svg" alt="" width="64" height="64" style={{ borderRadius: 16 }} />
              <h2>Klei for your family</h2>
              <p>Pick a conversation, or start one with the pencil button. Everything you send is encrypted on this device first.</p>
              <div className="lockline"><LockKey size={14} weight="bold" /> End-to-end encrypted</div>
            </div>
          </div>
        )}
      </main>

      <nav className="tabbar" aria-label="Sections">
        {TABS.map(([k, label, I]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            <I size={24} weight={tab === k ? 'fill' : 'regular'} />{label}
            {k === 'status' && unseenStatus && <span className="dot-badge" />}
          </button>
        ))}
      </nav>
      <CallScreen />
      <SosOverlay />
      <Confetti />
      <Toast />
    </div>
  );
}
