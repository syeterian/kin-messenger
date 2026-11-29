import { useEffect, useRef, useState } from 'react';
import { MagnifyingGlass, Plus, Check, X, Cake, Confetti as ConfettiIcon, Clock, Timer, NavigationArrow, Trash, Hourglass, LockKey, Siren, Phone, MapPin, Image as ImageIcon } from '@phosphor-icons/react';
import { useStore, getState, send, sendText, toast, celebrate, startLiveLocation, stopLiveLocation, LIVE_MAX_MIN, sendCapsule, sendSos, ackSos, sosAcked, openDirect, openChat } from '../lib/store.js';
import { startCall } from '../lib/calls.js';
import { api } from '../lib/api.js';
import { uploadEncrypted, prepareImage } from '../lib/media.js';
import { randomId } from '../lib/crypto.js';
import { Modal, Avatar } from './ui.jsx';
import { isIOS } from './IosGuide.jsx';
import { isNative } from '../lib/native.js';

// =====================================================================================
// GIFs: searched through the Klei server (GIPHY never sees who searches), sent encrypted.
// =====================================================================================
export function GifPanel({ onPick }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');
  const timer = useRef();
  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        setErr('');
        setItems(await api(`/gifs?q=${encodeURIComponent(q)}`));
      } catch (e) {
        setItems([]);
        setErr(e.body?.error === 'gif-not-configured'
          ? (getState().me.isAdmin ? 'GIF search is off. Turn it on in Settings > Admin with a free GIPHY key.' : 'GIF search is not set up yet. Ask your Klei admin to turn it on.')
          : e.message);
      }
    }, q ? 350 : 0);
    return () => clearTimeout(timer.current);
  }, [q]);
  return (
    <div className="gif-panel">
      <label className="search" style={{ margin: 6 }}>
        <MagnifyingGlass size={15} weight="bold" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search GIFs" />
      </label>
      {err && <div className="muted" style={{ padding: '8px 12px', fontSize: 13, lineHeight: 1.5 }}>{err}</div>}
      {items === null && <div className="muted" style={{ padding: '8px 12px', fontSize: 13 }}>Loading...</div>}
      {!err && items?.length === 0 && <div className="muted" style={{ padding: '8px 12px', fontSize: 13 }}>No GIFs found</div>}
      <div className="gif-grid scroll">
        {items?.map((g) => (
          <button key={g.id} className="gif-tile" onClick={() => onPick(g)} title={g.title} style={{ aspectRatio: `${g.w}/${g.h}` }}>
            <img src={g.preview} alt={g.title || 'GIF'} loading="lazy" />
          </button>
        ))}
      </div>
      <div className="gif-credit">Powered by GIPHY · searched privately through Klei</div>
    </div>
  );
}

async function firstFrameThumb(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, 24 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * s));
    c.height = Math.max(1, Math.round(bmp.height * s));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return { thumb: c.toDataURL('image/jpeg', 0.5), w: bmp.width, h: bmp.height };
  } catch { return { thumb: null, w: 0, h: 0 }; }
}

/** Send an animated GIF (from the picker or the gallery) as an encrypted image. */
export async function sendGifBlob(chatId, blob, extra = {}) {
  const { thumb, w, h } = await firstFrameThumb(blob);
  const up = await uploadEncrypted(blob);
  return send(chatId, { t: 'media', media: { ...up, kind: 'image', gif: true, mime: 'image/gif', w: w || extra.w, h: h || extra.h, thumb }, ...extra.payload });
}
export async function sendPickedGif(chatId, g, payload = {}) {
  toast('Sending GIF...', 2000);
  try {
    const blob = await fetch(g.send, { credentials: 'same-origin' }).then((r) => { if (!r.ok) throw new Error('GIF unavailable'); return r.blob(); });
    await sendGifBlob(chatId, blob, { w: g.sendW, h: g.sendH, payload });
  } catch (e) { toast(`Couldn't send GIF: ${e.message}`); }
}

// =====================================================================================
// Shared lists: a checklist everyone in the chat can tick, add to and edit (encrypted).
// =====================================================================================
export function ListModal({ onClose, onSend }) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const items = text.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 60);
  return (
    <Modal title="New shared list" onClose={onClose} foot={<>
      <button className="btn ghost" onClick={onClose}>Cancel</button>
      <button className="btn" disabled={!title.trim()} onClick={() => onSend({ t: 'list', title: title.trim().slice(0, 80), items: items.map((t) => ({ id: randomId().slice(0, 10), text: t.slice(0, 200) })) })}>Send list</button>
    </>}>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>Everyone in this chat can tick items off and add new ones. Great for groceries, trips and chores.</p>
      <label className="field"><span>Title</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Groceries for Sunday" maxLength={80} /></label>
      <label className="field"><span>Items (one per line, optional)</span>
        <textarea className="input" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Milk\nBread\nLavash\nPomegranates'} />
      </label>
    </Modal>
  );
}

export function ListCard({ m }) {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const [adding, setAdding] = useState('');
  const items = m.listItems || m.p.items || [];
  const done = m.listDone || {};
  const count = items.filter((i) => done[i.id]).length;
  const op = (p) => send(m.chatId, { t: 'listop', target: m.id, ...p });
  const add = () => {
    const t = adding.trim();
    if (!t) return;
    op({ op: 'add', item: { id: randomId().slice(0, 10), text: t.slice(0, 200) } });
    setAdding('');
  };
  return (
    <div className="list-card" onClick={(e) => e.stopPropagation()}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h4>{m.p.title}</h4>
        <span className="list-count">{count}/{items.length}</span>
      </div>
      <div className="list-bar"><span style={{ width: `${items.length ? (count / items.length) * 100 : 0}%` }} /></div>
      {items.map((it) => {
        const d = done[it.id];
        return (
          <div key={it.id} className={`list-item${d ? ' done' : ''}`}>
            <button className={`check${d ? ' on' : ''}`} onClick={() => op({ op: 'toggle', item: { id: it.id }, done: !d })} aria-label={d ? 'Mark not done' : 'Mark done'}>
              {d && <Check size={12} weight="bold" />}
            </button>
            <span className="grow">{it.text}{d && <small> · {d.by === me.id ? 'you' : users[d.by]?.displayName?.split(' ')[0]}</small>}</span>
            <button className="list-x" onClick={() => op({ op: 'remove', item: { id: it.id } })} aria-label="Remove item"><X size={12} weight="bold" /></button>
          </div>
        );
      })}
      <div className="list-add">
        <Plus size={14} weight="bold" />
        <input value={adding} onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} placeholder="Add item" maxLength={200} />
        {adding && <button className="btn sm" onClick={add}>Add</button>}
      </div>
    </div>
  );
}

// =====================================================================================
// Send later
// =====================================================================================
const at = (h, m = 0, dayOffset = 0) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d; };
export function ScheduleModal({ chatId, initialText, onClose, onScheduled }) {
  const [text, setText] = useState(initialText || '');
  const [when, setWhen] = useState(null);
  const [custom, setCustom] = useState('');
  const now = new Date();
  const presets = [
    ['In 1 hour', new Date(Date.now() + 3600e3)],
    ['Tonight 8:00 PM', at(20) > now ? at(20) : null],
    ['Tomorrow 9:00 AM', at(9, 0, 1)],
    ['At midnight', at(0, 0, 1)],
  ].filter(([, d]) => d);
  const target = custom ? new Date(custom) : when;
  const ok = text.trim() && target && target.getTime() > Date.now() + 30000;
  return (
    <Modal title="Send later" onClose={onClose} foot={<>
      <button className="btn ghost" onClick={onClose}>Cancel</button>
      <button className="btn" disabled={!ok} onClick={async () => {
        await send(chatId, { t: 'text', text: text.trim() }, { sendAt: target.getTime() });
        toast(`Scheduled for ${target.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`);
        onScheduled?.();
        onClose();
      }}><Clock size={15} weight="bold" /> Schedule</button>
    </>}>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>Write it now, Klei delivers it later, even if your phone is off. Perfect for birthday wishes at midnight.</p>
      <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Message" autoFocus={!matchMedia('(pointer: coarse)').matches} />
      <div className="filters" style={{ flexWrap: 'wrap' }}>
        {presets.map(([l, d]) => (
          <button key={l} className={`chip${!custom && when?.getTime() === d.getTime() ? ' on' : ''}`} onClick={() => { setCustom(''); setWhen(d); }}>{l}</button>
        ))}
      </div>
      <label className="field"><span>Or pick a date and time</span>
        <input className="input" type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} min={new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)} />
      </label>
    </Modal>
  );
}

// =====================================================================================
// Location: send once, or share live for a while
// =====================================================================================
const fmtDur = (min) => { const h = Math.floor(min / 60); const m = min % 60; return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ') || '0 min'; };
const endsAt = (min) => new Date(Date.now() + min * 60000).toLocaleTimeString([], { weekday: min > 12 * 60 ? 'short' : undefined, hour: 'numeric', minute: '2-digit' });

/** Pick how long to share for: quick choices or any custom length up to 24 hours. */
export function DurationPicker({ value, onChange }) {
  const presets = [[15, '15 min'], [60, '1 hour'], [180, '3 hours'], [480, '8 hours']];
  const [custom, setCustom] = useState(!presets.some(([m]) => m === value));
  const h = Math.floor(value / 60);
  const m = value % 60;
  const set = (hh, mm) => onChange(Math.max(5, Math.min(LIVE_MAX_MIN, hh * 60 + mm)));
  return (
    <div className="field">
      <span>Share for</span>
      <div className="filters" style={{ flexWrap: 'wrap' }}>
        {presets.map(([mins, l]) => <button key={mins} type="button" className={`chip${!custom && value === mins ? ' on' : ''}`} onClick={() => { setCustom(false); onChange(mins); }}>{l}</button>)}
        <button type="button" className={`chip${custom ? ' on' : ''}`} onClick={() => setCustom(true)}>Custom</button>
      </div>
      {custom && (
        <div className="row" style={{ gap: 8 }}>
          <select className="input" value={h} onChange={(e) => set(Number(e.target.value), Number(e.target.value) === 24 ? 0 : m)} aria-label="Hours">
            {Array.from({ length: 25 }, (_, i) => <option key={i} value={i}>{i} {i === 1 ? 'hour' : 'hours'}</option>)}
          </select>
          <select className="input" value={m} disabled={h === 24} onChange={(e) => set(h, Number(e.target.value))} aria-label="Minutes">
            {Array.from({ length: 12 }, (_, i) => i * 5).map((x) => <option key={x} value={x}>{x} min</option>)}
          </select>
        </div>
      )}
      <div className="muted" style={{ fontSize: 12.5 }}>Stops automatically at {endsAt(value)} ({fmtDur(value)}). You can stop sooner any time.</div>
    </div>
  );
}

export function LocationModal({ chatId, onClose, onSendOnce }) {
  const [mode, setMode] = useState('once');
  const [label, setLabel] = useState('');
  const [mins, setMins] = useState(60);
  const [busy, setBusy] = useState(false);
  const sharing = useStore((s) => s.liveSharing).find((x) => x.chatId === chatId);
  const startLive = async () => {
    setBusy(true);
    const rec = await startLiveLocation(chatId, mins);
    if (rec) toast(`Sharing live location for ${fmtDur(mins)}`);
    onClose();
  };
  const sendOnce = () => {
    if (!navigator.geolocation) return toast('Location is not available');
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => { onSendOnce(pos, label); onClose(); },
      () => { setBusy(false); toast('Allow location access to share where you are'); },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };
  return (
    <Modal title="Share location" onClose={onClose} foot={<>
      <button className="btn ghost" onClick={onClose}>Cancel</button>
      {mode === 'once'
        ? <button className="btn" disabled={busy} onClick={sendOnce}><MapPin size={15} weight="bold" /> {busy ? 'Locating...' : 'Send current location'}</button>
        : <button className="btn" disabled={busy || !!sharing} onClick={startLive}><NavigationArrow size={15} weight="fill" /> {busy ? 'Starting...' : `Share for ${fmtDur(mins)}`}</button>}
    </>}>
      <div className="seg-tabs" style={{ margin: 0 }}>
        <button className={mode === 'once' ? 'on' : ''} onClick={() => setMode('once')}>Current location</button>
        <button className={mode === 'live' ? 'on' : ''} onClick={() => setMode('live')}>Live location</button>
      </div>
      {mode === 'once' ? (
        <>
          <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>Sends where you are right now, one time. Klei doesn't follow you after that.</p>
          <label className="field"><span>Label (optional)</span><input className="input" placeholder="e.g. Parking spot" value={label} onChange={(e) => setLabel(e.target.value)} /></label>
        </>
      ) : sharing ? (
        <p style={{ margin: 0, lineHeight: 1.5 }}>You're already sharing live location here until {new Date(sharing.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Stop it from the bar at the top of the chat.</p>
      ) : (
        <>
          <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
            Live location is off until you start it. Only people in this chat see it, end-to-end encrypted, and it stops at the time you choose.
          </p>
          <DurationPicker value={mins} onChange={setMins} />
          {(isIOS || isNative) && <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>Updates send while Klei is open. If you switch apps they pause, and pick up again when you come back.</p>}
        </>
      )}
    </Modal>
  );
}

/** Shown in a chat while this device is sharing live location there. */
export function LiveShareBar({ chatId }) {
  const share = useStore((s) => s.liveSharing).find((x) => x.chatId === chatId);
  const [, tick] = useState(0);
  useEffect(() => { if (!share) return undefined; const t = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(t); }, [share]);
  if (!share) return null;
  const left = Math.max(1, Math.round((share.until - Date.now()) / 60000));
  return (
    <div className="live-bar">
      <span className="live-dot on" />
      <span className="grow">Sharing your live location · {fmtDur(left)} left</span>
      <button className="btn sm danger" onClick={() => stopLiveLocation(share.id, chatId)}>Stop</button>
    </div>
  );
}

// =====================================================================================
// Birthdays
// =====================================================================================
export const todayMD = () => { const d = new Date(); return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const isBirthday = (u) => !!u?.birthday && u.birthday === todayMD();

export function BirthdayBanner({ chat }) {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const [sent, setSent] = useState(false);
  const people = chat.members.map((m) => users[m.userId]).filter((u) => u && u.id !== me.id && isBirthday(u));
  if (!people.length) return null;
  const names = people.map((u) => u.displayName.split(' ')[0]);
  const label = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return (
    <div className="bday-banner">
      <Cake size={22} weight="fill" />
      <div className="grow"><b>Today is {label}'s birthday</b><div>Send some love</div></div>
      {!sent && (
        <button className="btn sm" onClick={() => { send(chat.id, { t: 'text', text: `Happy birthday, ${label}!`, effect: 'confetti' }); setSent(true); }}>
          <ConfettiIcon size={15} weight="fill" /> Send wishes
        </button>
      )}
    </div>
  );
}

export function BirthdayPicker({ value, onChange }) {
  const [m, d] = (value || '-').split('-');
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const set = (mm, dd) => onChange(mm && dd ? `${mm}-${dd}` : '');
  return (
    <div className="row" style={{ gap: 8 }}>
      <select className="input" value={m || ''} onChange={(e) => set(e.target.value, d || '01')} aria-label="Birthday month">
        <option value="">Month</option>
        {months.map((n, i) => <option key={n} value={String(i + 1).padStart(2, '0')}>{n}</option>)}
      </select>
      <select className="input" value={d || ''} onChange={(e) => set(m || '01', e.target.value)} aria-label="Birthday day" style={{ maxWidth: 110 }}>
        <option value="">Day</option>
        {Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, '0')).map((x) => <option key={x} value={x}>{Number(x)}</option>)}
      </select>
      {value && <button className="icon-btn" onClick={() => onChange('')} aria-label="Remove birthday"><Trash size={16} weight="bold" /></button>}
    </div>
  );
}

// =====================================================================================
// Confetti: a short burst over the whole app (birthday wishes, "congrats")
// =====================================================================================
export function Confetti() {
  const ref = useRef();
  useEffect(() => {
    let raf = 0;
    const burst = () => {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const c = ref.current;
      if (!c) return;
      const dpr = Math.min(2, devicePixelRatio || 1);
      c.width = innerWidth * dpr;
      c.height = innerHeight * dpr;
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      const colors = ['#F2C14E', '#E07A8B', '#7FB7E3', '#8CC084', '#B59BD9', '#F7F6F3'];
      const parts = Array.from({ length: 160 }, () => ({
        x: innerWidth / 2 + (Math.random() - 0.5) * 120, y: innerHeight * 0.65,
        vx: (Math.random() - 0.5) * 14, vy: -(Math.random() * 15 + 9),
        w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
        c: colors[(Math.random() * colors.length) | 0],
      }));
      const start = performance.now();
      cancelAnimationFrame(raf);
      const frame = (t) => {
        const el = t - start;
        g.clearRect(0, 0, innerWidth, innerHeight);
        for (const p of parts) {
          p.vy += 0.38; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
          g.save(); g.translate(p.x, p.y); g.rotate(p.r);
          g.globalAlpha = Math.max(0, 1 - el / 2800);
          g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r)));
          g.restore();
        }
        if (el < 2800) raf = requestAnimationFrame(frame); else g.clearRect(0, 0, innerWidth, innerHeight);
      };
      raf = requestAnimationFrame(frame);
      navigator.vibrate?.([30, 40, 30]);
    };
    window.addEventListener('kin:confetti', burst);
    return () => { window.removeEventListener('kin:confetti', burst); cancelAnimationFrame(raf); };
  }, []);
  return <canvas ref={ref} className="confetti" aria-hidden="true" />;
}
// =====================================================================================
// Time capsules
// =====================================================================================
const fmtDate = (t) => new Date(t).toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' });
function untilText(t) {
  const ms = t - Date.now();
  if (ms <= 0) return 'any moment now';
  const d = Math.floor(ms / 86400000);
  if (d >= 730) return `in ${Math.floor(d / 365)} years`;
  if (d >= 60) return `in ${Math.floor(d / 30)} months`;
  if (d >= 1) return `in ${d} day${d === 1 ? '' : 's'}`;
  const h = Math.floor(ms / 3600000);
  return h >= 1 ? `in ${h} hour${h === 1 ? '' : 's'}` : `in ${Math.max(1, Math.floor(ms / 60000))} min`;
}

export function CapsuleModal({ chatId, onClose }) {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState(null);
  const [when, setWhen] = useState(null);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const fileIn = useRef();
  const plus = (days) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(9, 0, 0, 0); return d; };
  const presets = [['1 week', plus(7)], ['1 month', plus(30)], ['1 year', plus(365)], ['5 years', plus(365 * 5)]];
  const target = date ? new Date(`${date}T09:00`) : when;
  const ok = (text.trim() || photo) && target && target.getTime() > Date.now() + 60000;
  async function seal() {
    setBusy(true);
    try {
      let inner;
      if (photo) {
        const img = await prepareImage(photo);
        const up = await uploadEncrypted(img.blob);
        inner = { t: 'media', media: { ...up, kind: 'image', mime: img.mime, w: img.w, h: img.h, thumb: img.thumb }, ...(text.trim() ? { text: text.trim() } : {}) };
      } else inner = { t: 'text', text: text.trim() };
      await sendCapsule(chatId, inner, target.getTime(), note.trim());
      toast(`Sealed until ${fmtDate(target)}`);
      onClose();
    } catch (e) { toast(e.message); setBusy(false); }
  }
  return (
    <Modal title="Time capsule" onClose={onClose} foot={<>
      <button className="btn ghost" onClick={onClose}>Cancel</button>
      <button className="btn" disabled={!ok || busy} onClick={seal}><LockKey size={15} weight="bold" /> {busy ? 'Sealing...' : 'Seal capsule'}</button>
    </>}>
      <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>
        Write something for the future. It's locked with a key that only gets released on the opening day, so nobody can open it early, not even the Klei server.
      </p>
      <label className="field"><span>Shown on the sealed capsule</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="For your 18th birthday, love Dad" /></label>
      <label className="field"><span>Your message</span><textarea className="input" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a letter to the future..." /></label>
      <div className="row">
        <button className="btn ghost sm" onClick={() => fileIn.current.click()}><ImageIcon size={15} weight="bold" /> {photo ? 'Change photo' : 'Add a photo'}</button>
        {photo && <span className="muted ellipsis" style={{ fontSize: 13 }}>{photo.name}</span>}
        <input ref={fileIn} type="file" accept="image/*" hidden onChange={(e) => { setPhoto(e.target.files[0] || null); e.target.value = ''; }} />
      </div>
      <div className="field"><span>Opens</span>
        <div className="filters" style={{ flexWrap: 'wrap' }}>
          {presets.map(([l, d]) => <button key={l} className={`chip${!date && when?.toDateString() === d.toDateString() ? ' on' : ''}`} onClick={() => { setDate(''); setWhen(d); }}>{l}</button>)}
        </div>
        <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} min={new Date(Date.now() + 86400000).toISOString().slice(0, 10)} aria-label="Opening date" />
      </div>
      {target && <div className="capsule-when"><Hourglass size={16} weight="fill" /> Opens {fmtDate(target)} at 9:00 AM ({untilText(target.getTime())})</div>}
    </Modal>
  );
}

export function CapsuleCard({ m, renderInner }) {
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 60000); return () => clearInterval(t); }, []);
  const p = m.p;
  const from = m.senderId === me.id ? 'You' : users[m.senderId]?.displayName?.split(' ')[0] || 'Someone';
  if (m.capsuleOpened) {
    return (
      <div className="capsule open">
        <div className="capsule-head"><Hourglass size={16} weight="fill" /><span>Time capsule from {from} · sealed {fmtDate(m.createdAt)}</span></div>
        {p.note && <div className="capsule-note">{p.note}</div>}
        <div className="capsule-inner">{renderInner(m.capsuleOpened)}</div>
      </div>
    );
  }
  return (
    <div className="capsule sealed">
      <div className="capsule-seal"><LockKey size={26} weight="fill" /></div>
      <b>Time capsule</b>
      {p.note && <div className="capsule-note">{p.note}</div>}
      <div className="capsule-count">Opens {fmtDate(p.openAt)}</div>
      <div className="muted" style={{ fontSize: 12.5 }}>{untilText(p.openAt)} · sealed by {from}</div>
    </div>
  );
}

// =====================================================================================
// Live location card + SOS
// =====================================================================================
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
export function LiveLocationCard({ m, onStop, mine }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 15000); return () => clearInterval(t); }, []);
  const last = m.liveLast || (Number.isFinite(m.p.lat) ? { lat: m.p.lat, lng: m.p.lng, acc: m.p.acc, at: m.createdAt } : null);
  const active = m.p.live !== false && !m.liveStopped && m.p.until > Date.now();
  const href = last ? `https://www.openstreetmap.org/?mlat=${last.lat}&mlon=${last.lng}#map=17/${last.lat}/${last.lng}` : null;
  return (
    <div className={`live-card${m.p.sos ? ' sos' : ''}`}>
      <div className="live-head">
        {m.p.sos ? <Siren size={18} weight="fill" /> : <span className={`live-dot${active ? ' on' : ''}`} />}
        <b>{m.p.sos ? 'SOS emergency alert' : 'Live location'}</b>
      </div>
      <div style={{ fontSize: 13, opacity: 0.85 }}>
        {m.p.live === false ? 'Location not shared'
          : <>{active ? `Sharing until ${new Date(m.p.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Sharing ended'}{last ? ` · updated ${ago(last.at)}` : ' · location unavailable'}</>}
      </div>
      {last && <div className="mono" style={{ fontSize: 12, opacity: 0.7 }}>{last.lat.toFixed(5)}, {last.lng.toFixed(5)} · ±{Math.round(last.acc || 0)} m</div>}
      <div className="row" style={{ gap: 6, marginTop: 4 }}>
        {href && <a className="btn sm ghost" href={href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}><MapPin size={14} weight="bold" /> Open map</a>}
        {mine && active && <button className="btn sm danger" onClick={(e) => { e.stopPropagation(); onStop(); }}>Stop sharing</button>}
      </div>
    </div>
  );
}

export function SosConfirm({ chat, onClose }) {
  const [busy, setBusy] = useState(false);
  const [share, setShare] = useState(true);
  const [mins, setMins] = useState(60);
  const n = chat.members.length - 1;
  const go = async () => {
    setBusy(true);
    await sendSos(chat.id, share ? mins : 0);
    toast(share ? `SOS sent. Sharing your live location for ${fmtDur(mins)}.` : 'SOS sent.');
    onClose();
  };
  return (
    <Modal title="Send SOS alert" onClose={onClose} foot={<>
      <button className="btn ghost" onClick={onClose}>Cancel</button>
      <button className="btn sos-btn" disabled={busy} onClick={go}><Siren size={16} weight="fill" /> {busy ? 'Sending...' : 'Send SOS'}</button>
    </>}>
      <div className="sos-hero"><Siren size={34} weight="fill" /></div>
      <p style={{ margin: 0, lineHeight: 1.5 }}>
        This alerts <b>{n === 1 ? 'the other person' : `all ${n} people`}</b> in this chat with an alarm that rings even if they muted Klei. Use it when you need help.
      </p>
      <label className="pick-row" style={{ cursor: 'pointer' }}>
        <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} style={{ width: 18, height: 18, accentColor: 'var(--ink)', flexShrink: 0 }} />
        <span className="grow"><b>Also share my live location</b><div className="muted" style={{ fontSize: 12.5 }}>So they can find you. Optional, and you can stop it any time.</div></span>
      </label>
      {share && <DurationPicker value={mins} onChange={setMins} />}
    </Modal>
  );
}

// Loud two-tone alarm for incoming SOS (stops when acknowledged)
function useSiren(on) {
  useEffect(() => {
    if (!on) return undefined;
    let ctx;
    let timer;
    try {
      ctx = new AudioContext();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      g.gain.value = 0.08;
      o.connect(g).connect(ctx.destination);
      o.start();
      let hi = false;
      timer = setInterval(() => { hi = !hi; o.frequency.setTargetAtTime(hi ? 960 : 640, ctx.currentTime, 0.02); }, 450);
      // iPhone keeps audio suspended until the first touch: start the siren on it
      if (ctx.state !== 'running') {
        const unlock = () => { ctx.resume(); window.removeEventListener('pointerdown', unlock, true); };
        window.addEventListener('pointerdown', unlock, true);
      }
    } catch { /* no audio */ }
    navigator.vibrate?.([700, 300, 700, 300, 700, 300, 700]);
    const vib = setInterval(() => navigator.vibrate?.([700, 300, 700, 300]), 2000);
    return () => { clearInterval(timer); clearInterval(vib); navigator.vibrate?.(0); ctx?.close(); };
  }, [on]);
}

/** Full-screen alarm when someone in your family sends an SOS. */
export function SosOverlay() {
  const msgs = useStore((s) => s.msgs);
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const [acked, setAcked] = useState(null);
  useEffect(() => { sosAcked().then(setAcked); }, []);
  const live = acked ? Object.values(msgs).flat().filter((m) => m.p?.t === 'location' && m.p.sos && m.senderId !== me.id
    && !m.liveStopped && m.p.until > Date.now() && !acked.includes(m.id)) : [];
  const active = live.sort((x, y) => y.createdAt - x.createdAt)[0];
  useSiren(!!active);
  if (!active) return null;
  const who = users[active.senderId]?.displayName || 'Someone';
  const last = active.liveLast || (Number.isFinite(active.p.lat) ? { lat: active.p.lat, lng: active.p.lng, at: active.createdAt } : null);
  // one tap silences every open alert from this person
  const ack = async () => { const ids = live.filter((m) => m.senderId === active.senderId).map((m) => m.id); for (const id of ids) await ackSos(id); setAcked([...acked, ...ids]); };
  return (
    <div className="sos-overlay" role="alertdialog" aria-label={`SOS from ${who}`}>
      <div className="sos-pulse"><Siren size={44} weight="fill" /></div>
      <h1>SOS from {who}</h1>
      <p>{active.p.live === false ? 'Call them to find out where they are' : last ? `Live location shared · updated ${ago(last.at)}` : 'Their location is not available yet'}</p>
      <div className="sos-actions">
        <button className="btn" onClick={async () => { await ack(); const id = await openDirect(active.senderId); startCall(id, active.senderId, false); }}><Phone size={18} weight="fill" /> Call {who.split(' ')[0]}</button>
        {last && <a className="btn ghost" href={`https://www.openstreetmap.org/?mlat=${last.lat}&mlon=${last.lng}#map=17/${last.lat}/${last.lng}`} target="_blank" rel="noopener noreferrer"><MapPin size={18} weight="bold" /> Open map</a>}
        <button className="btn ghost" onClick={async () => { await ack(); sendText(active.chatId, "I'm on my way"); openChat(active.chatId); }}>I'm on my way</button>
        <button className="sos-dismiss" onClick={ack}>Dismiss alarm</button>
      </div>
    </div>
  );
}
void Avatar; void Timer; void celebrate;
