import { useState } from 'react';
import { ArrowLeft, UsersThree, UserPlus, MagnifyingGlass, Check, ArrowRight } from '@phosphor-icons/react';
import { useStore, openChat, openDirect, createGroup, toast } from '../lib/store.js';
import { Avatar } from './ui.jsx';
import { InviteModal } from './Settings.jsx';
import { useBackHandler } from '../lib/native.js';

export default function NewChat({ onClose }) {
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const [mode, setMode] = useState('pick'); // pick | group | name
  const [q, setQ] = useState('');
  const [sel, setSel] = useState([]);
  const [name, setName] = useState('');
  const [invite, setInvite] = useState(false);
  useBackHandler(true, () => (mode === 'name' ? setMode('group') : mode === 'group' ? (setMode('pick'), setSel([])) : onClose()));
  const people = Object.values(users).filter((u) => !u.disabled && u.displayName.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (a.id === me.id) - (b.id === me.id) || a.displayName.localeCompare(b.displayName));

  async function start(u) { openChat(await openDirect(u.id)); onClose(); }
  async function makeGroup() {
    try { openChat(await createGroup({ name: name.trim(), members: sel })); onClose(); } catch (e) { toast(e.message); }
  }

  if (mode === 'name') {
    return (
      <>
        <div className="pane-head"><div className="row"><button className="icon-btn" onClick={() => setMode('group')} aria-label="Back"><ArrowLeft size={20} weight="bold" /></button><h1 style={{ fontSize: 20, margin: 0 }}>New group</h1></div></div>
        <div className="col" style={{ padding: 16 }}>
          <label className="field"><span>Group name</span><input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="The Family" /></label>
          <div className="muted" style={{ fontSize: 13 }}>{sel.length} member{sel.length === 1 ? '' : 's'}: {sel.map((id) => users[id]?.displayName).join(', ')}</div>
          <button className="btn" disabled={!name.trim()} onClick={makeGroup}>Create group</button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="pane-head">
        <div className="row">
          <button className="icon-btn" onClick={mode === 'group' ? () => { setMode('pick'); setSel([]); } : onClose} aria-label="Back"><ArrowLeft size={20} weight="bold" /></button>
          <h1 style={{ fontSize: 20, margin: 0 }} className="grow">{mode === 'group' ? 'Add members' : 'New chat'}</h1>
          {mode === 'group' && <button className="btn sm" disabled={!sel.length} onClick={() => setMode('name')}>Next <ArrowRight size={14} weight="bold" /></button>}
        </div>
        <label className="search"><MagnifyingGlass size={16} weight="bold" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search family and friends" autoFocus /></label>
      </div>
      <div className="list scroll">
        {mode === 'pick' && (
          <>
            <button className="chat-row" onClick={() => setMode('group')}>
              <span className="avatar" style={{ width: 48, height: 48 }}><span className="face" style={{ background: 'var(--ink)', color: 'var(--canvas)' }}><UsersThree size={22} weight="bold" /></span></span>
              <span className="name">New group</span>
            </button>
            <button className="chat-row" onClick={() => setInvite(true)}>
              <span className="avatar" style={{ width: 48, height: 48 }}><span className="face" style={{ background: 'var(--pale-green)', color: 'var(--green)' }}><UserPlus size={22} weight="bold" /></span></span>
              <div className="grow"><div className="name">Invite someone</div><div className="preview">Klei is invite-only</div></div>
            </button>
            <div className="section-label">On Klei</div>
          </>
        )}
        {people.filter((u) => mode === 'pick' || u.id !== me.id).map((u, i) => (
          <button key={u.id} className="chat-row" style={{ '--i': i }} onClick={() => (mode === 'pick' ? start(u) : setSel((s) => (s.includes(u.id) ? s.filter((x) => x !== u.id) : [...s, u.id])))}>
            <Avatar id={u.id} name={u.displayName} src={u.avatar} size={48} online={u.online} />
            <div className="grow"><div className="name ellipsis">{u.displayName}{u.id === me.id && ' (You)'}</div><div className="preview ellipsis">{u.id === me.id ? 'Message yourself' : u.about}</div></div>
            {mode === 'group' && <span className={`check-circle${sel.includes(u.id) ? ' on' : ''}`}>{sel.includes(u.id) && <Check size={13} weight="bold" />}</span>}
          </button>
        ))}
        {people.length <= 1 && mode === 'pick' && <div className="list-empty">It is just you so far. Invite your family to get started.</div>}
      </div>
      {invite && <InviteModal onClose={() => setInvite(false)} />}
    </>
  );
}
