import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, User, LockKey, Bell, ChatCircleText, Devices, UserPlus, Star, ShieldCheck, SignOut, Camera, Copy, Trash, Key, Crown, CaretRight, Check,
  Desktop, DeviceMobile, Prohibit,
} from '@phosphor-icons/react';
import { useStore, setState, getState, saveSettings, blockUser,enableNotifications, logout, toast, starredMessages, previewText, openChat } from '../lib/store.js';
import { api } from '../lib/api.js';
import { hashPin } from '../lib/crypto.js';
import { uploadPublic, prepareImage } from '../lib/media.js';
import { Avatar, Modal, Toggle, listTime, useChatTitle } from './ui.jsx';
import { squareCrop } from './ChatInfo.jsx';
import { BirthdayPicker } from './Extras.jsx';
import { notificationStatus, useBackHandler } from '../lib/native.js';

export default function Settings() {
  const me = useStore((s) => s.me);
  const [page, setPage] = useState(null);
  useBackHandler(!!page, () => setPage(null));
  const pages = { profile: Profile, privacy: Privacy, notifications: Notifications, chats: Chats, devices: DevicesPage, invites: Invites, starred: Starred, admin: Admin, security: Security };
  const Page = page && pages[page];
  if (Page) {
    return (
      <>
        <div className="pane-head"><div className="row"><button className="icon-btn" onClick={() => setPage(null)} aria-label="Back"><ArrowLeft size={20} weight="bold" /></button><h1 style={{ fontSize: 20, margin: 0 }}>{TITLES[page]}</h1></div></div>
        <div className="list scroll" style={{ padding: '0 16px 24px' }}><Page /></div>
      </>
    );
  }
  const items = [
    ['privacy', LockKey, 'Privacy', 'Last seen, read receipts, app lock'],
    ['notifications', Bell, 'Notifications', 'Message and call alerts'],
    ['chats', ChatCircleText, 'Chats', 'Theme, text size, Enter to send'],
    ['devices', Devices, 'Linked devices', 'See and sign out devices'],
    ['invites', UserPlus, 'Invite family & friends', 'Create invite codes'],
    ['starred', Star, 'Starred messages', ''],
    ['security', ShieldCheck, 'How Kin keeps you safe', 'Encryption, data, and limits'],
    ...(me.isAdmin ? [['admin', Crown, 'Admin', 'Members of this Kin space']] : []),
  ];
  return (
    <>
      <div className="pane-head"><div className="pane-title"><h1>Settings</h1></div></div>
      <div className="list scroll">
        <button className="chat-row" onClick={() => setPage('profile')} style={{ padding: '14px 16px' }}>
          <Avatar id={me.id} name={me.displayName} src={me.avatar} size={60} />
          <div className="grow"><div className="name" style={{ fontSize: 17 }}>{me.displayName}</div><div className="preview ellipsis">{me.about}</div></div>
          <CaretRight size={16} color="var(--faint)" />
        </button>
        <div style={{ padding: '0 16px' }}>
          {items.map(([k, I, t, d]) => (
            <button key={k} className="setting" onClick={() => setPage(k)}>
              <span className="si"><I size={18} weight="bold" /></span>
              <span className="grow">{t}{d && <div className="sd">{d}</div>}</span>
              <CaretRight size={16} color="var(--faint)" />
            </button>
          ))}
          <button className="setting danger" onClick={() => confirm('Sign out of this device? Messages stored on this device will be removed from it.') && logout()}>
            <span className="si"><SignOut size={18} weight="bold" /></span><span className="grow">Sign out</span>
          </button>
        </div>
        <div className="lockline" style={{ padding: '8px 16px 24px' }}><LockKey size={13} weight="bold" /> Kin 0.1 · your messages are end-to-end encrypted</div>
      </div>
    </>
  );
}
const TITLES = { profile: 'Profile', privacy: 'Privacy', notifications: 'Notifications', chats: 'Chats', devices: 'Linked devices', invites: 'Invites', starred: 'Starred messages', admin: 'Admin', security: 'Security' };

async function patchMe(body) {
  await api('/me', { method: 'PATCH', body });
  const me = await api('/me');
  setState({ me });
}

function Profile() {
  const me = useStore((s) => s.me);
  const [name, setName] = useState(me.displayName);
  const [about, setAbout] = useState(me.about);
  const [pw, setPw] = useState(null);
  const inp = useRef();
  async function photo(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { const img = await prepareImage(f); await patchMe({ avatar: await uploadPublic(await squareCrop(img.blob)) }); toast('Photo updated'); } catch (err) { toast(err.message); }
  }
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="profile-top" style={{ paddingTop: 8 }}>
        <div style={{ position: 'relative' }}>
          <Avatar id={me.id} name={me.displayName} src={me.avatar} size={120} />
          <button className="icon-btn" style={{ position: 'absolute', right: 0, bottom: 0, background: 'var(--ink)', color: 'var(--canvas)', borderRadius: '50%' }} onClick={() => inp.current.click()} aria-label="Change photo"><Camera size={18} weight="bold" /></button>
          <input ref={inp} type="file" accept="image/*" hidden onChange={photo} />
        </div>
        {me.avatar && <button className="btn ghost sm" onClick={() => patchMe({ avatar: null })}>Remove photo</button>}
      </div>
      <label className="field"><span>Name</span><input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== me.displayName && patchMe({ displayName: name })} /></label>
      <label className="field"><span>About</span><input className="input" value={about} maxLength={140} onChange={(e) => setAbout(e.target.value)} onBlur={() => about !== me.about && patchMe({ about })} /></label>
      <div className="field"><span>Birthday (only month and day, so family gets a reminder)</span><BirthdayPicker value={me.birthday || ''} onChange={(v) => patchMe({ birthday: v })} /></div>
      <label className="field"><span>Username</span><input className="input mono" value={`@${me.username}`} disabled /></label>
      <button className="btn ghost" onClick={() => setPw({ current: '', next: '' })}><Key size={16} weight="bold" /> Change password</button>
      {pw && (
        <Modal title="Change password" onClose={() => setPw(null)} foot={<button className="btn" onClick={async () => {
          try { await api('/me/password', { method: 'POST', body: pw }); toast('Password changed. Other devices were signed out.'); setPw(null); } catch (e) { toast(e.message); }
        }}>Save</button>}>
          <label className="field"><span>Current password</span><input className="input" type="password" autoComplete="current-password" onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
          <label className="field"><span>New password</span><input className="input" type="password" autoComplete="new-password" minLength={8} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></label>
        </Modal>
      )}
    </div>
  );
}

function Privacy() {
  const me = useStore((s) => s.me);
  const lock = useStore((s) => s.settings.lock);
  const blocks = useStore((s) => s.blocks);
  const users = useStore((s) => s.users);
  const [pinModal, setPinModal] = useState(false);
  const p = me.privacy || {};
  const set = (k, v) => patchMe({ privacy: { ...p, [k]: v } });
  return (
    <div>
      <div className="setting"><span className="grow">Last seen<div className="sd">If off, you can't see other people's last seen either</div></span><Toggle on={p.lastSeen !== 'nobody'} onChange={(v) => set('lastSeen', v ? 'everyone' : 'nobody')} label="Last seen" /></div>
      <div className="setting"><span className="grow">Show when I'm online</span><Toggle on={p.online !== 'nobody'} onChange={(v) => set('online', v ? 'everyone' : 'nobody')} label="Online" /></div>
      <div className="setting"><span className="grow">Read receipts<div className="sd">If off, you won't send or see blue ticks</div></span><Toggle on={p.readReceipts !== false} onChange={(v) => set('readReceipts', v)} label="Read receipts" /></div>
      <div className="setting"><span className="grow">App lock<div className="sd">{lock ? `PIN required after ${lock.after >= 60 ? `${lock.after / 60} min` : 'leaving the app'}` : 'Ask for a PIN when Kin opens'}</div></span>
        <Toggle on={!!lock} onChange={(v) => (v ? setPinModal(true) : saveSettings({ lock: null }))} label="App lock" />
      </div>
      <div className="block-sec" style={{ padding: '16px 0 0' }}>
        <h4>Blocked contacts</h4>
        {blocks.length ? blocks.map((id) => (
          <div key={id} className="row" style={{ padding: '6px 0' }}><Avatar id={id} name={users[id]?.displayName} size={32} /><span className="grow">{users[id]?.displayName}</span>
            <button className="btn ghost sm" onClick={() => blockUser(id, false)}>Unblock</button></div>
        )) : <div className="muted">Nobody blocked</div>}
      </div>
      {pinModal && <PinModal onClose={() => setPinModal(false)} />}
    </div>
  );
}

function PinModal({ onClose }) {
  const [pin, setPin] = useState('');
  const [after, setAfter] = useState(60);
  return (
    <Modal title="Set app lock PIN" onClose={onClose} foot={<button className="btn" disabled={!/^\d{4,6}$/.test(pin)} onClick={async () => {
      const h = await hashPin(pin);
      await saveSettings({ lock: { ...h, length: pin.length, after } });
      setState({ locked: false });
      toast('App lock on');
      onClose();
    }}>Turn on</button>}>
      <label className="field"><span>PIN (4 to 6 digits)</span><input className="input mono" inputMode="numeric" autoFocus maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} /></label>
      <label className="field"><span>Lock after</span>
        <select className="input" value={after} onChange={(e) => setAfter(Number(e.target.value))}>
          <option value={0}>Immediately</option><option value={60}>1 minute</option><option value={300}>5 minutes</option><option value={1800}>30 minutes</option>
        </select>
      </label>
      <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>The PIN is stored only on this device. If you forget it, sign out and sign back in.</p>
    </Modal>
  );
}

function Notifications() {
  const [perm, setPerm] = useState(notificationStatus);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // re-check when coming back from Android settings
    const vis = () => document.visibilityState === 'visible' && setPerm(notificationStatus());
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, []);
  return (
    <div>
      <div className="setting"><span className="grow">Notifications on this device<div className="sd">{perm === 'granted' ? 'On' : perm === 'denied' ? 'Blocked' : perm === 'unsupported' ? 'Not supported here. On iPhone, add Kin to the Home Screen first.' : 'Off'}</div></span>
        {perm !== 'granted' && perm !== 'unsupported' && <button className="btn sm" disabled={busy} onClick={async () => { setBusy(true); await enableNotifications(); setPerm(notificationStatus()); setBusy(false); }}>Turn on</button>}
      </div>
      {perm === 'denied' && (
        <p className="err" style={{ fontSize: 13 }}>
          Notifications were blocked. In the Kin app: open your phone's Settings, then Apps, Kin, Notifications, and turn them on.
          In a browser: tap the icon left of the address, then Permissions, Notifications, Allow.
        </p>
      )}
      <p className="muted" style={{ fontSize: 13 }}>Notifications say who wrote, never what they wrote. The server cannot read your messages, so it can't put them in a notification. Mute single chats from their info page.</p>
    </div>
  );
}

function Chats() {
  const settings = useStore((s) => s.settings);
  return (
    <div>
      <div className="block-sec" style={{ padding: '6px 0 12px', borderTop: 0 }}><h4>Theme</h4>
        <div className="filters">{[['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([k, l]) => <button key={k} className={`chip${settings.theme === k ? ' on' : ''}`} onClick={() => saveSettings({ theme: k })}>{l}</button>)}</div>
      </div>
      <div className="block-sec" style={{ padding: '12px 0' }}><h4>Text size</h4>
        <div className="filters">{[['s', 'Small'], ['m', 'Medium'], ['l', 'Large']].map(([k, l]) => <button key={k} className={`chip${settings.textSize === k ? ' on' : ''}`} onClick={() => saveSettings({ textSize: k })}>{l}</button>)}</div>
      </div>
      <div className="setting"><span className="grow">Enter is send<div className="sd">Shift + Enter adds a new line</div></span><Toggle on={settings.enterSends} onChange={(v) => saveSettings({ enterSends: v })} label="Enter is send" /></div>
    </div>
  );
}

function DevicesPage() {
  const [list, setList] = useState(null);
  const load = () => api('/devices').then(setList);
  useEffect(() => { load(); }, []);
  if (!list) return <div className="muted">Loading...</div>;
  return (
    <div>
      <p className="muted" style={{ fontSize: 13 }}>Each device has its own encryption key. Signing out a device you don't recognise cuts it off right away.</p>
      {list.map((d) => (
        <div key={d.id} className="setting">
          <span className="si">{/Android|iPhone/.test(d.name) ? <DeviceMobile size={18} weight="bold" /> : <Desktop size={18} weight="bold" />}</span>
          <span className="grow">{d.name}{d.current && <span className="tag" style={{ marginLeft: 8 }}>This device</span>}<div className="sd">Last active {listTime(d.lastUsed)}</div></span>
          {!d.current && <button className="btn ghost sm" onClick={async () => { if (confirm(`Sign out ${d.name}?`)) { await api(`/devices/${d.id}`, { method: 'DELETE' }); load(); } }}>Sign out</button>}
        </div>
      ))}
    </div>
  );
}

export function InviteModal({ onClose }) {
  const [note, setNote] = useState('');
  const [code, setCode] = useState(null);
  const link = code && `${location.origin}/?invite=${code}`;
  return (
    <Modal title="Invite someone" onClose={onClose} foot={code ? <button className="btn" onClick={onClose}>Done</button> : <button className="btn" onClick={async () => { try { setCode((await api('/invites', { method: 'POST', body: { note } })).code); } catch (e) { toast(e.message); } }}>Create invite</button>}>
      {!code ? (
        <>
          <p style={{ margin: 0 }}>Kin is for family and friends only. Each invite works once and expires after 7 days.</p>
          <label className="field"><span>Who is it for? (only you see this)</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Aunt Lena" maxLength={60} /></label>
        </>
      ) : (
        <>
          <div className="safety" style={{ gridTemplateColumns: '1fr', textAlign: 'center', fontSize: 22 }}>{code}</div>
          <div className="row">
            <button className="btn ghost grow" onClick={() => { navigator.clipboard.writeText(link); toast('Invite link copied'); }}><Copy size={16} weight="bold" /> Copy link</button>
            {navigator.share && <button className="btn ghost grow" onClick={() => navigator.share({ title: 'Join me on Kin', text: 'Join our private family chat on Kin', url: link }).catch(() => {})}>Share</button>}
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>Send this privately. Anyone with the link can create one account.</p>
        </>
      )}
    </Modal>
  );
}

function Invites() {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const [list, setList] = useState([]);
  const [modal, setModal] = useState(false);
  const load = () => api('/invites').then(setList);
  useEffect(() => { load(); }, [modal]);
  return (
    <div>
      <button className="btn block" onClick={() => setModal(true)}><UserPlus size={16} weight="bold" /> New invite</button>
      <div className="block-sec" style={{ padding: '16px 0 0', marginTop: 16 }}><h4>Your invites</h4>
        {list.map((i) => (
          <div key={i.code} className="setting">
            <span className="grow"><span className="mono">{i.code}</span>{i.note && <span className="muted"> · {i.note}</span>}
              <div className="sd">{i.usedAt ? `Used by ${i.usedByName}` : i.expiresAt < Date.now() ? 'Expired' : `Expires ${new Date(i.expiresAt).toLocaleDateString()}`}{me.isAdmin && i.createdBy !== me.id ? ` · by ${users[i.createdBy]?.displayName}` : ''}</div>
            </span>
            {i.usedAt ? <span className="tag">Joined</span> : (
              <>
                <button className="icon-btn" onClick={() => { navigator.clipboard.writeText(`${location.origin}/?invite=${i.code}`); toast('Link copied'); }} aria-label="Copy link"><Copy size={16} weight="bold" /></button>
                <button className="icon-btn" onClick={async () => { await api(`/invites/${i.code}`, { method: 'DELETE' }); load(); }} aria-label="Revoke"><Trash size={16} weight="bold" /></button>
              </>
            )}
          </div>
        ))}
        {!list.length && <div className="muted">No invites yet.</div>}
      </div>
      {modal && <InviteModal onClose={() => setModal(false)} />}
    </div>
  );
}

function StarRow({ m }) {
  const chat = useStore((s) => s.chats[m.chatId]);
  const users = useStore((s) => s.users);
  const { title } = useChatTitle(chat);
  return (
    <button className="setting" onClick={() => { openChat(m.chatId); setTimeout(() => window.dispatchEvent(new CustomEvent('kin:jump', { detail: m.id })), 150); }}>
      <Avatar id={m.senderId} name={users[m.senderId]?.displayName} src={users[m.senderId]?.avatar} size={34} />
      <span className="grow" style={{ minWidth: 0 }}><div className="sd">{users[m.senderId]?.displayName} in {title} · {listTime(m.createdAt)}</div><div className="ellipsis">{previewText(m)}</div></span>
    </button>
  );
}
function Starred() {
  useStore((s) => s.msgs);
  const list = starredMessages();
  return list.length ? <div>{list.map((m) => <StarRow key={m.id} m={m} />)}</div> : <div className="list-empty">Tap and hold any message, then Star it to keep it here.</div>;
}

function Admin() {
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const [all, setAll] = useState(Object.values(users));
  useEffect(() => setAll(Object.values(users)), [users]);
  async function act(u, body) {
    try { await api(`/admin/users/${u.id}`, { method: 'POST', body }); toast('Updated'); } catch (e) { toast(e.message); }
  }
  return (
    <div>
      <p className="muted" style={{ fontSize: 13 }}>Everyone who joined this Kin space. Admins can see all invites. Removing someone signs them out everywhere and stops new messages reaching them.</p>
      {all.map((u) => (
        <div key={u.id} className="setting">
          <Avatar id={u.id} name={u.displayName} src={u.avatar} size={36} />
          <span className="grow">{u.displayName} <span className="muted">@{u.username}</span>{u.isAdmin && <span className="tag" style={{ marginLeft: 6 }}>Admin</span>}</span>
          {u.id !== me.id && (
            <>
              <button className="icon-btn" title={u.isAdmin ? 'Remove admin' : 'Make admin'} onClick={() => act(u, { isAdmin: !u.isAdmin })}>{u.isAdmin ? <Check size={16} weight="bold" /> : <Crown size={16} weight="bold" />}</button>
              <button className="icon-btn" title="Remove from Kin" onClick={() => confirm(`Remove ${u.displayName} from Kin?`) && act(u, { disabled: true })}><Prohibit size={16} weight="bold" /></button>
            </>
          )}
        </div>
      ))}
      <GifKey />
    </div>
  );
}

function GifKey() {
  const [cfg, setCfg] = useState(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('/admin/gif-key').then(setCfg).catch(() => setCfg({ configured: false })); }, []);
  async function save() {
    setBusy(true);
    try { setCfg(await api('/admin/gif-key', { method: 'PUT', body: { key: key.trim() } })); setKey(''); toast(key.trim() ? 'GIFs turned on' : 'GIF key removed'); } catch (e) { toast(e.message); }
    setBusy(false);
  }
  return (
    <div style={{ marginTop: 24 }}>
      <h3 style={{ fontSize: 15, margin: '0 0 6px' }}>GIF search</h3>
      <p className="muted" style={{ fontSize: 13, margin: '0 0 10px' }}>
        {cfg?.configured ? 'GIFs are on for everyone. ' : 'Paste a free GIPHY API key to turn on GIF search for everyone. '}
        Searches go through your Kin server, so GIPHY never sees who is searching.
      </p>
      <div className="row" style={{ gap: 8 }}>
        <input className="input mono grow" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={cfg?.configured ? 'Replace key' : 'GIPHY API key'} aria-label="GIPHY API key" />
        <button className="btn" disabled={busy || (!key.trim() && !cfg?.configured)} onClick={save}>{key.trim() || !cfg?.configured ? 'Save' : 'Remove'}</button>
      </div>
    </div>
  );
}

function Security() {
  const rows = [
    ['End-to-end encryption', 'Messages, photos, videos, voice notes, files, polls, reactions and statuses are encrypted on your device with AES-256-GCM. Keys are exchanged per device with ECDH P-256. The server stores only ciphertext.'],
    ['Calls', 'Voice and video go directly between devices over WebRTC with DTLS-SRTP encryption. The server only passes the connection handshake along.'],
    ['Invite-only', 'Nobody can sign up without a one-time invite from an existing member. Admins can remove anyone.'],
    ['No phone number, no contact upload', 'You join with a username. Kin never reads your address book.'],
    ['No link previews, no trackers', 'Links aren\'t fetched in the background, so nobody learns what you shared. No analytics or ads.'],
    ['Photo privacy', 'Photos are re-encoded before sending, which strips hidden location (GPS) data.'],
    ['Disappearing and view-once', 'Set chats to delete after 24 hours, 7 days or 90 days. Send photos that can be opened once.'],
    ['Safety numbers', 'Verify a contact\'s safety number to confirm nobody swapped their keys.'],
    ['What the server can see', 'Who is in which chat, when messages are sent, and profile names and photos. It cannot see message content.'],
    ['Limits to know', 'History lives on your devices. A newly signed-in device starts fresh and can\'t read older messages. Signing out deletes messages from that device.'],
  ];
  return <div>{rows.map(([t, d]) => <div key={t} className="setting" style={{ alignItems: 'flex-start' }}><span className="si"><ShieldCheck size={18} weight="bold" /></span><span className="grow">{t}<div className="sd" style={{ lineHeight: 1.5 }}>{d}</div></span></div>)}</div>;
}
void getState; void User;
