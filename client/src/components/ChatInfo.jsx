import { useEffect, useMemo, useRef, useState } from 'react';
import {
  X, Phone, VideoCamera, BellSlash, Timer, ShieldCheck, Prohibit, Trash, Star, UserPlus, SignOut, PencilSimple, Camera, Crown, ChatCircle,
  UserMinus, LockKey, FileText, LinkSimple, Check, Megaphone,
} from '@phosphor-icons/react';
import { useStore, getState, setChatState, blockUser, clearChat, updateChat, openChat, openDirect, toast, previewText } from '../lib/store.js';
import { api } from '../lib/api.js';
import { startCall } from '../lib/calls.js';
import { safetyNumber } from '../lib/crypto.js';
import { uploadPublic, prepareImage } from '../lib/media.js';
import { Avatar, Modal, Toggle, Popover, MenuItem, useChatTitle, listTime, lastSeenText } from './ui.jsx';
import { useMediaUrl } from './Message.jsx';
import { DisappearingModal } from './ChatView.jsx';

function Tile({ m, onOpen }) {
  const { url } = useMediaUrl(m.p.media, m.p.media.kind === 'image');
  return <div className="tile" onClick={() => onOpen(m)} style={{ backgroundImage: `url(${url || m.p.media.thumb})` }} />;
}

export default function ChatInfo({ chat, onClose, onOpenMedia, onJump }) {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const list = useStore((s) => s.msgs[chat.id]) || [];
  const blocks = useStore((s) => s.blocks);
  const { title, other } = useChatTitle(chat);
  const [tab, setTab] = useState('media');
  const [modal, setModal] = useState(null);
  const [memberMenu, setMemberMenu] = useState(null);
  const [editName, setEditName] = useState(null);
  const avatarIn = useRef();
  const isGroup = chat.type === 'group';
  const myRole = chat.members.find((m) => m.userId === me.id)?.role;
  const isAdmin = myRole === 'admin';
  const canEditGroup = isGroup && (isAdmin || !chat.onlyAdmins);
  const muted = chat.state?.mutedUntil > Date.now();
  const blocked = other && blocks.includes(other.id);
  const self = other?.id === me.id;

  const media = useMemo(() => list.filter((m) => m.p?.t === 'media' && ['image', 'video'].includes(m.p.media.kind) && !m.p.viewOnce && !m.deleted).reverse(), [list]);
  const docs = useMemo(() => list.filter((m) => m.p?.t === 'media' && m.p.media.kind === 'file' && !m.deleted).reverse(), [list]);
  const links = useMemo(() => list.filter((m) => !m.deleted && /https?:\/\//.test(m.edited?.text ?? m.p?.text ?? '')).reverse(), [list]);
  const starred = list.filter((m) => m.starred);

  async function setAvatar(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const img = await prepareImage(f);
      const small = await squareCrop(img.blob);
      await updateChat(chat.id, { avatar: await uploadPublic(small) });
    } catch (err) { toast(err.message); }
  }

  return (
    <aside className="side" aria-label={isGroup ? 'Group info' : 'Contact info'}>
      <div className="side-head">
        <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={20} weight="bold" /></button>
        <h3>{isGroup ? 'Group info' : 'Contact info'}</h3>
      </div>
      <div className="side-body">
        <div className="profile-top">
          <div style={{ position: 'relative' }}>
            <Avatar id={isGroup ? chat.id : other?.id} name={title} src={isGroup ? chat.avatar : other?.avatar} size={112} group={isGroup} />
            {canEditGroup && (
              <button className="icon-btn" style={{ position: 'absolute', right: -4, bottom: -4, background: 'var(--ink)', color: 'var(--canvas)', borderRadius: '50%' }} onClick={() => avatarIn.current.click()} aria-label="Change group photo">
                <Camera size={18} weight="bold" />
              </button>
            )}
            <input ref={avatarIn} type="file" accept="image/*" hidden onChange={setAvatar} />
          </div>
          {editName !== null ? (
            <div className="row" style={{ marginTop: 10, width: '100%' }}>
              <input className="input" value={editName} autoFocus maxLength={60} onChange={(e) => setEditName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.nextSibling.click()} />
              <button className="icon-btn" onClick={async () => { if (editName.trim()) await updateChat(chat.id, { name: editName.trim() }).catch((e) => toast(e.message)); setEditName(null); }} aria-label="Save name"><Check size={18} weight="bold" /></button>
            </div>
          ) : (
            <h2>{title}{canEditGroup && <button className="icon-btn" style={{ width: 28, height: 28, marginLeft: 4, verticalAlign: 'middle' }} onClick={() => setEditName(chat.name)} aria-label="Rename group"><PencilSimple size={15} weight="bold" /></button>}</h2>
          )}
          <div className="muted">{isGroup ? `Group · ${chat.members.length} members` : `@${other?.username}`}</div>
          {!isGroup && !self && <div className="muted" style={{ fontSize: 13 }}>{lastSeenText(other)}</div>}
        </div>
        {!isGroup && !self && !blocked && (
          <div className="quick-actions">
            <button onClick={() => startCall(chat.id, other.id, false)}><Phone size={20} weight="bold" />Voice</button>
            <button onClick={() => startCall(chat.id, other.id, true)}><VideoCamera size={20} weight="bold" />Video</button>
          </div>
        )}

        {(isGroup ? chat.description || canEditGroup : other?.about) && (
          <div className="block-sec">
            <h4>{isGroup ? 'Description' : 'About'}</h4>
            {isGroup && canEditGroup ? (
              <textarea className="input" rows={2} defaultValue={chat.description || ''} placeholder="Add a group description" maxLength={500}
                onBlur={(e) => e.target.value !== (chat.description || '') && updateChat(chat.id, { description: e.target.value }).catch((er) => toast(er.message))} />
            ) : <div style={{ whiteSpace: 'pre-wrap' }}>{isGroup ? chat.description : other.about}</div>}
          </div>
        )}

        <div className="block-sec">
          <div className="filters" style={{ marginBottom: 12 }}>
            {[['media', `Media ${media.length}`], ['docs', `Docs ${docs.length}`], ['links', `Links ${links.length}`], ['starred', `Starred ${starred.length}`]].map(([k, l]) => (
              <button key={k} className={`chip${tab === k ? ' on' : ''}`} onClick={() => setTab(k)}>{l}</button>
            ))}
          </div>
          {tab === 'media' && (media.length ? <div className="media-grid">{media.slice(0, 60).map((m) => <Tile key={m.id} m={m} onOpen={onOpenMedia} />)}</div> : <div className="muted">No photos or videos yet.</div>)}
          {tab === 'docs' && (docs.length ? docs.map((m) => (
            <button key={m.id} className="setting" onClick={() => onJump(m.id)}><span className="si"><FileText size={18} /></span><span className="grow ellipsis">{m.p.media.name}</span><span className="muted" style={{ fontSize: 12 }}>{listTime(m.createdAt)}</span></button>
          )) : <div className="muted">No documents yet.</div>)}
          {tab === 'links' && (links.length ? links.map((m) => (
            <button key={m.id} className="setting" onClick={() => onJump(m.id)}><span className="si"><LinkSimple size={18} /></span><span className="grow ellipsis">{(m.edited?.text ?? m.p.text).match(/https?:\/\/\S+/)[0]}</span></button>
          )) : <div className="muted">No links yet.</div>)}
          {tab === 'starred' && (starred.length ? starred.map((m) => (
            <button key={m.id} className="setting" onClick={() => onJump(m.id)}><span className="si"><Star size={18} weight="fill" /></span><span className="grow ellipsis">{previewText(m)}</span></button>
          )) : <div className="muted">Star messages to find them here.</div>)}
        </div>

        <div className="block-sec">
          <div className="setting"><span className="si"><BellSlash size={18} weight="bold" /></span><span className="grow">Mute notifications<div className="sd">{muted ? `Until ${new Date(chat.state.mutedUntil).toLocaleString()}` : 'Off'}</div></span>
            <Toggle on={muted} onChange={(on) => setModal(on ? 'mute' : setChatState(chat.id, { mutedUntil: 0 }) && null)} label="Mute" />
          </div>
          <button className="setting" onClick={() => setModal('disappearing')}><span className="si"><Timer size={18} weight="bold" /></span><span className="grow">Disappearing messages<div className="sd">{({ 0: 'Off', 86400: '24 hours', 604800: '7 days', 7776000: '90 days' })[chat.disappearing]}</div></span></button>
          {!isGroup && !self && <button className="setting" onClick={() => setModal('safety')}><span className="si"><ShieldCheck size={18} weight="bold" /></span><span className="grow">Encryption<div className="sd">Messages are end-to-end encrypted. Tap to verify the safety number.</div></span></button>}
          {isGroup && <div className="setting"><span className="si"><LockKey size={18} weight="bold" /></span><span className="grow">Encryption<div className="sd">Every message is encrypted separately for each member's devices.</div></span></div>}
          {isGroup && isAdmin && (
            <div className="setting"><span className="si"><Megaphone size={18} weight="bold" /></span><span className="grow">Only admins can send<div className="sd">Also limits who can edit group info</div></span>
              <Toggle on={chat.onlyAdmins} onChange={(v) => updateChat(chat.id, { onlyAdmins: v }).catch((e) => toast(e.message))} label="Only admins can send" />
            </div>
          )}
        </div>

        {isGroup && (
          <div className="block-sec">
            <h4>{chat.members.length} members</h4>
            {isAdmin && !chat.left && (
              <button className="setting" onClick={() => setModal('add')}><span className="si" style={{ background: 'var(--ink)', color: 'var(--canvas)' }}><UserPlus size={18} weight="bold" /></span><span className="grow">Add members</span></button>
            )}
            {[...chat.members].sort((a, b) => (b.userId === me.id) - (a.userId === me.id) || (b.role === 'admin') - (a.role === 'admin')).map((m) => {
              const u = users[m.userId];
              return (
                <button key={m.userId} className="setting" onClick={(e) => m.userId !== me.id && setMemberMenu({ el: e.currentTarget, m })}>
                  <Avatar id={m.userId} name={u?.displayName} src={u?.avatar} size={38} online={u?.online} />
                  <span className="grow">{m.userId === me.id ? 'You' : u?.displayName}<div className="sd ellipsis">{u?.about}</div></span>
                  {m.role === 'admin' && <span className="tag">Admin</span>}
                </button>
              );
            })}
          </div>
        )}

        <div className="block-sec">
          {!isGroup && !self && (
            <button className="setting danger" onClick={() => { if (blocked || confirm(`Block ${other.displayName}? They will not be able to message or call you.`)) blockUser(other.id, !blocked); }}>
              <span className="si"><Prohibit size={18} weight="bold" /></span><span className="grow">{blocked ? 'Unblock' : 'Block'} {other.displayName}</span>
            </button>
          )}
          <button className="setting danger" onClick={() => { if (confirm('Clear all messages in this chat on this device?')) clearChat(chat.id); }}>
            <span className="si"><Trash size={18} weight="bold" /></span><span className="grow">Clear chat</span>
          </button>
          {isGroup && !chat.left && (
            <button className="setting danger" onClick={async () => {
              if (!confirm('Leave this group?')) return;
              await api(`/chats/${chat.id}/members/${me.id}`, { method: 'DELETE' }).catch((e) => toast(e.message));
              onClose();
            }}><span className="si"><SignOut size={18} weight="bold" /></span><span className="grow">Exit group</span></button>
          )}
        </div>
      </div>

      {memberMenu && (
        <Popover anchor={memberMenu.el} onClose={() => setMemberMenu(null)}>
          <MenuItem icon={ChatCircle} onClick={async () => { setMemberMenu(null); openChat(await openDirect(memberMenu.m.userId)); }}>Message {users[memberMenu.m.userId]?.displayName}</MenuItem>
          {isAdmin && (
            <>
              <MenuItem icon={Crown} onClick={async () => { setMemberMenu(null); await api(`/chats/${chat.id}/admins/${memberMenu.m.userId}`, { method: 'POST', body: { admin: memberMenu.m.role !== 'admin' } }).catch((e) => toast(e.message)); }}>
                {memberMenu.m.role === 'admin' ? 'Dismiss as admin' : 'Make group admin'}
              </MenuItem>
              <MenuItem icon={UserMinus} danger onClick={async () => { setMemberMenu(null); if (confirm('Remove from group?')) await api(`/chats/${chat.id}/members/${memberMenu.m.userId}`, { method: 'DELETE' }).catch((e) => toast(e.message)); }}>Remove</MenuItem>
            </>
          )}
        </Popover>
      )}
      {modal === 'mute' && <MuteModal chat={chat} onClose={() => setModal(null)} />}
      {modal === 'disappearing' && <DisappearingModal chat={chat} onClose={() => setModal(null)} />}
      {modal === 'safety' && <SafetyModal other={other} onClose={() => setModal(null)} />}
      {modal === 'add' && <AddMembers chat={chat} onClose={() => setModal(null)} />}
    </aside>
  );
}

function MuteModal({ chat, onClose }) {
  const opts = [[8 * 3600e3, '8 hours'], [7 * 86400e3, '1 week'], [1e13, 'Always']];
  return (
    <Modal title="Mute notifications" onClose={onClose}>
      <p className="muted" style={{ margin: 0 }}>You will still get messages, but no sound or notification.</p>
      {opts.map(([ms, l]) => <button key={l} className="pick-row" onClick={() => { setChatState(chat.id, { mutedUntil: ms > 1e12 ? ms : Date.now() + ms }); onClose(); }}>{l}</button>)}
    </Modal>
  );
}

function SafetyModal({ other, onClose }) {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const [num, setNum] = useState(null);
  const verifiedKey = `verified:${other.id}`;
  const [verified, setVerified] = useState(() => localStorage.getItem(verifiedKey));
  const fp = (u) => ({ id: u.id, pubs: (u.devices || []).map((d) => d.publicKey) });
  useEffect(() => { safetyNumber(fp(users[me.id]), fp(other)).then(setNum); }, [users, other.id]);
  const joined = num?.join('');
  const isVerified = verified && verified === joined;
  return (
    <Modal title="Verify safety number" onClose={onClose} foot={<>
      {isVerified ? <span className="tag" style={{ marginRight: 'auto' }}>Verified</span> : null}
      <button className="btn" onClick={() => {
        if (isVerified) { localStorage.removeItem(verifiedKey); setVerified(null); } else { try { localStorage.setItem(verifiedKey, joined); } catch { /* */ } setVerified(joined); }
      }}>{isVerified ? 'Clear verification' : 'Mark as verified'}</button>
    </>}>
      <p style={{ margin: 0 }}>Compare these numbers with {other.displayName}, in person or on a call. If they match on both phones, nobody is in the middle of your conversation.</p>
      <div className="safety">{num ? num.map((g, i) => <span key={i}>{g}</span>) : 'Computing...'}</div>
      {verified && !isVerified && <div className="err">The safety number changed since you verified it. {other.displayName} may have signed in on a new device. Verify again.</div>}
      <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>The number covers every device you and {other.displayName} are signed in on, so it changes when either of you adds or removes a device.</p>
    </Modal>
  );
}

function AddMembers({ chat, onClose }) {
  const users = useStore((s) => s.users);
  const [sel, setSel] = useState([]);
  const candidates = Object.values(users).filter((u) => !u.disabled && !chat.members.some((m) => m.userId === u.id));
  return (
    <Modal title="Add members" onClose={onClose} foot={<button className="btn" disabled={!sel.length} onClick={async () => { await api(`/chats/${chat.id}/members`, { method: 'POST', body: { userIds: sel } }).catch((e) => toast(e.message)); onClose(); }}>Add {sel.length || ''}</button>}>
      {candidates.length ? candidates.map((u) => (
        <button key={u.id} className="pick-row" onClick={() => setSel((s) => (s.includes(u.id) ? s.filter((x) => x !== u.id) : [...s, u.id]))}>
          <Avatar id={u.id} name={u.displayName} src={u.avatar} size={38} /><span className="grow">{u.displayName}</span>
          <span className={`check-circle${sel.includes(u.id) ? ' on' : ''}`}>{sel.includes(u.id) && <Check size={13} weight="bold" />}</span>
        </button>
      )) : <div className="muted">Everyone on Klei is already in this group. Invite more people from Settings.</div>}
    </Modal>
  );
}

export async function squareCrop(blob, size = 512) {
  const url = URL.createObjectURL(blob);
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const s = Math.min(img.naturalWidth, img.naturalHeight);
  const c = document.createElement('canvas');
  c.width = c.height = Math.min(size, s);
  c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
}
void getState;
