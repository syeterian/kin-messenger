import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from '@phosphor-icons/react';
import { useStore } from '../lib/store.js';

const TONES = [
  ['#FDEBEC', '#9F2F2D'], ['#E1F3FE', '#1F6C9F'], ['#EDF3EC', '#346538'], ['#FBF3DB', '#956400'],
  ['#F1ECF7', '#6A4C93'], ['#EFEDE8', '#5E5B54'],
];
const tone = (id = '') => TONES[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % TONES.length];
export const initials = (name = '?') => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

export function Avatar({ id, name, src, size = 44, online, ring, seen, group }) {
  const [bg, fg] = tone(id || name);
  return (
    <div className={`avatar${ring ? ' ring' : ''}${seen ? ' seen' : ''}`} style={{ width: size, height: size, fontSize: size * 0.36 }}>
      <div className="face" style={{ background: bg, color: fg }}>
        {src ? <img src={`/api/blobs/${src}`} alt="" loading="lazy" /> : group && !name ? '#' : initials(name)}
      </div>
      {online && <span className="on-dot" />}
    </div>
  );
}

export function Modal({ title, onClose, children, foot, wide }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  // rendered at the top of the page so nothing in the chat (like the scroll-down button) can sit above it
  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} weight="bold" /></button>
        </div>
        <div className="modal-body">{children}</div>
        {foot && <div className="modal-foot">{foot}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Positioned popover anchored to a point/rect; closes on outside click or Escape. */
export function Popover({ anchor, onClose, children, align = 'start' }) {
  const ref = useRef();
  const [pos, setPos] = useState({ left: -9999, top: -9999 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    const r = el.getBoundingClientRect();
    const a = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
    let left = align === 'end' ? a.right - r.width : a.left;
    let top = a.bottom + 6;
    if (top + r.height > innerHeight - 8) top = Math.max(8, a.top - r.height - 6);
    left = Math.min(Math.max(8, left), innerWidth - r.width - 8);
    setPos({ left, top });
  }, [anchor, align]);
  useEffect(() => {
    const down = (e) => { if (!ref.current?.contains(e.target)) onClose(); };
    const key = (e) => e.key === 'Escape' && onClose();
    setTimeout(() => { document.addEventListener('mousedown', down); document.addEventListener('touchstart', down); }, 0);
    window.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('touchstart', down); window.removeEventListener('keydown', key); };
  }, [onClose]);
  return createPortal(<div ref={ref} className="popover" style={pos} role="menu">{children}</div>, document.body);
}

export function MenuItem({ icon: I, children, onClick, danger }) {
  return (
    <button className={`menu-item${danger ? ' danger' : ''}`} onClick={onClick} role="menuitem">
      {I && <I size={18} weight="bold" />}<span className="grow">{children}</span>
    </button>
  );
}

export function Toggle({ on, onChange, label }) {
  return <button className={`toggle${on ? ' on' : ''}`} role="switch" aria-checked={!!on} aria-label={label} onClick={() => onChange(!on)} />;
}

export function Toast() {
  const t = useStore((s) => s.toast);
  return t ? <div className="toast" role="status">{t.text}</div> : null;
}

export const QUICK = ['❤️', '👍', '😂', '😮', '😢', '🙏'];
export const EMOJI = {
  Smileys: '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 🙃 😉 😌 😍 🥰 😘 😗 😙 😚 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😔 😪 😴 😷 🤒 🤕 🤢 🤧 🥵 🥶 😵 🤯 🤠 🥳 😎 🤓 😕 😟 🙁 😮 😲 😳 🥺 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈',
  People: '👋 🤚 ✋ 🖖 👌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 👍 👎 ✊ 👊 👏 🙌 👐 🤲 🤝 🙏 💪 🧠 👀 👶 👧 🧒 👦 👩 🧑 👨 👵 👴 👪 💑 💏 💃 🕺 🧑‍🍳 🧑‍🎓 🧑‍💻',
  Hearts: '❤️ 🧡 💛 💚 💙 💜 🤎 🖤 🤍 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 ✨ ⭐ 🌟 💫 🔥 💯 ✅ ❌ ❓ ❗',
  Nature: '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦆 🦉 🐝 🦋 🐢 🐟 🐬 🌵 🌲 🌳 🌴 🌱 🌿 🍀 🍁 🌹 🌷 🌻 🌼 🌸 🌞 🌝 🌙 ⭐ ☁️ ⛅ 🌧️ ❄️ 🌈 🌊',
  Food: '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🍆 🥦 🌽 🥕 🥐 🍞 🧀 🥚 🍳 🥞 🍔 🍟 🍕 🌮 🥙 🍝 🍜 🍣 🍰 🎂 🍫 🍪 🍩 ☕ 🍵 🍷 🍺 🥂',
  Things: '⚽ 🏀 🏈 ⚾ 🎾 🎲 🎮 🎵 🎶 🎤 🎧 🎬 📷 📱 💻 ⌚ 💡 📚 ✏️ 📌 📎 ✂️ 🔒 🔑 🎁 🎈 🎉 🎊 🚗 ✈️ 🚀 🏠 🏖️ ⏰ 📅 💰 💍 👑',
};

export function EmojiPanel({ onPick }) {
  const [tab, setTab] = useState('Smileys');
  return (
    <div className="emoji-panel">
      <div className="emoji-grid">
        {EMOJI[tab].split(' ').map((e, i) => <button key={i} onClick={() => onPick(e)} aria-label={`Insert ${e}`}>{e}</button>)}
      </div>
      <div className="emoji-tabs">
        {Object.keys(EMOJI).map((k) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{k}</button>)}
      </div>
    </div>
  );
}

// ---------- time formatting ----------
const sameDay = (a, b) => a.toDateString() === b.toDateString();
export function timeOf(ts) { return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
export function listTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  if (sameDay(d, now)) return timeOf(ts);
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return 'Yesterday';
  if (now - d < 6 * 86400000) return d.toLocaleDateString([], { weekday: 'long' });
  return d.toLocaleDateString();
}
export function dayLabel(ts) {
  const d = new Date(ts);
  const now = new Date();
  if (sameDay(d, now)) return 'Today';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
export function lastSeenText(u) {
  if (!u) return '';
  if (u.online) return 'online';
  if (!u.lastSeen) return '';
  const d = new Date(u.lastSeen);
  const now = new Date();
  if (sameDay(d, now)) return `last seen today at ${timeOf(u.lastSeen)}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return `last seen yesterday at ${timeOf(u.lastSeen)}`;
  return `last seen ${d.toLocaleDateString()}`;
}

export function useChatTitle(chat) {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  if (!chat) return { title: '', other: null };
  if (chat.type === 'group') return { title: chat.name, other: null };
  const otherId = chat.members.find((m) => m.userId !== me.id)?.userId || me.id;
  const other = users[otherId];
  return { title: otherId === me.id ? `${other?.displayName || 'You'} (You)` : other?.displayName || 'Unknown', other };
}

/** Linkify plain text + highlight @mentions. Never fetches previews (no link leaks). */
export function RichText({ text, mentions }) {
  const users = useStore((s) => s.users);
  if (!text) return null;
  const parts = [];
  const re = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])|(@[\p{L}\p{N}_.]+(?: [\p{L}\p{N}_.]+)?)/gu;
  let last = 0;
  let m;
  const names = (mentions || []).map((id) => users[id]?.displayName).filter(Boolean);
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[1]) parts.push(<a key={m.index} href={m[1]} target="_blank" rel="noopener noreferrer">{m[1]}</a>);
    else {
      const hit = names.find((n) => m[2].slice(1).startsWith(n));
      if (hit) {
        parts.push(<span key={m.index} className="mention">@{hit}</span>);
        re.lastIndex = m.index + hit.length + 1;
      } else parts.push(m[2]);
    }
    last = re.lastIndex;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

export const isOnlyEmoji = (t) => !!t && t.length <= 12 && /^(\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u.test(t) && !/^[\d#*\s]+$/.test(t);
