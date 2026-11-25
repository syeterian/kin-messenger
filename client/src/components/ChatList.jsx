import { useMemo, useRef, useState } from 'react';
import { NotePencil, MagnifyingGlass, Archive, PushPin, BellSlash, Checks, Check, X, Microphone, Camera, Timer, ArrowLeft, DotsThreeVertical, EnvelopeSimple, Trash } from '@phosphor-icons/react';
import { useStore, openChat, openDirect, setChatState, previewText, searchMessages, clearChat } from '../lib/store.js';
import { Avatar, Popover, MenuItem, listTime, useChatTitle } from './ui.jsx';
import NewChat from './NewChat.jsx';
import { useBackHandler } from '../lib/native.js';
import { IosInstallBanner } from './IosGuide.jsx';
import { isBirthday } from './Extras.jsx';
import { Cake, NavigationArrow } from '@phosphor-icons/react';

const FILTERS = [['all', 'All'], ['unread', 'Unread'], ['groups', 'Groups'], ['pinned', 'Pinned']];

export default function ChatList() {
  const chats = useStore((s) => s.chats);
  const msgs = useStore((s) => s.msgs);
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const [showArchived, setShowArchived] = useState(false);
  const [newChat, setNewChat] = useState(false);
  useBackHandler(showArchived || !!q, () => (q ? setQ('') : setShowArchived(false)));

  const rows = useMemo(() => {
    return Object.values(chats).filter((c) => c.state).map((c) => {
      const list = msgs[c.id] || [];
      const last = list[list.length - 1];
      const unread = list.filter((m) => !m.seen).length;
      const otherId = c.type === 'direct' ? c.members.find((m) => m.userId !== me.id)?.userId || me.id : null;
      const title = c.type === 'group' ? c.name : users[otherId]?.displayName || 'Unknown';
      return { c, last, unread, title, otherId, sortAt: last?.createdAt || c.createdAt };
    }).sort((a, b) => (b.c.state.pinned - a.c.state.pinned) || b.sortAt - a.sortAt);
  }, [chats, msgs, users, me.id]);

  const needle = q.trim().toLowerCase();
  const archivedCount = rows.filter((r) => r.c.state.archived).length;
  const visible = rows.filter((r) => {
    if (needle) return r.title.toLowerCase().includes(needle);
    if (showArchived) return r.c.state.archived;
    if (r.c.state.archived) return false;
    if (filter === 'unread') return r.unread || r.c.state.markedUnread;
    if (filter === 'groups') return r.c.type === 'group';
    if (filter === 'pinned') return r.c.state.pinned;
    return true;
  });
  const hits = useMemo(() => (needle.length >= 2 ? searchMessages(needle) : []), [needle, msgs]);
  const people = needle ? Object.values(users).filter((u) => u.id !== me.id && u.displayName.toLowerCase().includes(needle) && !rows.some((r) => r.otherId === u.id)) : [];

  if (newChat) return <NewChat onClose={() => setNewChat(false)} />;

  return (
    <>
      <div className="pane-head">
        <div className="pane-title">
          {showArchived ? (
            <div className="row"><button className="icon-btn" onClick={() => setShowArchived(false)} aria-label="Back"><ArrowLeft size={20} weight="bold" /></button><h1>Archived</h1></div>
          ) : <h1>Chats</h1>}
          <button className="icon-btn" onClick={() => setNewChat(true)} title="New chat" aria-label="New chat"><NotePencil size={22} weight="bold" /></button>
        </div>
        <IosInstallBanner />
        <label className="search">
          <MagnifyingGlass size={16} weight="bold" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats and messages" aria-label="Search" />
          {q && <button onClick={() => setQ('')} aria-label="Clear search"><X size={14} weight="bold" /></button>}
        </label>
        {!needle && !showArchived && (
          <div className="filters">
            {FILTERS.map(([k, l]) => <button key={k} className={`chip${filter === k ? ' on' : ''}`} onClick={() => setFilter(k)}>{l}</button>)}
          </div>
        )}
      </div>
      <div className="list scroll">
        {!needle && !showArchived && archivedCount > 0 && (
          <button className="archived-row" onClick={() => setShowArchived(true)}>
            <span style={{ width: 48, display: 'grid', placeItems: 'center', color: 'var(--muted)' }}><Archive size={20} weight="bold" /></span>
            <span className="grow">Archived</span><span className="muted" style={{ fontSize: 13 }}>{archivedCount}</span>
          </button>
        )}
        {visible.map((r, i) => <ChatRow key={r.c.id} row={r} i={i} />)}
        {needle && people.length > 0 && <div className="section-label">People</div>}
        {people.map((u) => <PersonRow key={u.id} u={u} />)}
        {hits.length > 0 && <div className="section-label">Messages</div>}
        {hits.map((m) => <HitRow key={m.id} m={m} q={needle} />)}
        {!visible.length && !hits.length && !people.length && (
          <div className="list-empty">
            <EmptyArt />
            {needle ? 'Nothing found.' : showArchived ? 'No archived chats.' : filter !== 'all' ? 'No chats here.' : (
              <>No conversations yet.<br /><button className="btn sm" style={{ marginTop: 14 }} onClick={() => setNewChat(true)}>Start a chat</button></>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function PersonRow({ u }) {
  return (
    <button className="chat-row" onClick={async () => openChat(await openDirect(u.id))}>
      <Avatar id={u.id} name={u.displayName} src={u.avatar} size={48} online={u.online} />
      <div className="grow"><div className="name ellipsis">{u.displayName}</div><div className="preview ellipsis">{u.about}</div></div>
    </button>
  );
}

function HitRow({ m, q }) {
  const chat = useStore((s) => s.chats[m.chatId]);
  const users = useStore((s) => s.users);
  const { title } = useChatTitle(chat);
  const text = m.edited?.text ?? m.p.text ?? m.p.question ?? m.p.media?.name ?? '';
  const i = text.toLowerCase().indexOf(q);
  const snippet = i > 30 ? `...${text.slice(i - 20)}` : text;
  return (
    <button className="chat-row" onClick={() => { openChat(m.chatId); setTimeout(() => window.dispatchEvent(new CustomEvent('kin:jump', { detail: m.id })), 120); }}>
      <div className="grow">
        <div className="row" style={{ justifyContent: 'space-between' }}><span className="name ellipsis">{title}</span><span className="time">{listTime(m.createdAt)}</span></div>
        <div className="preview ellipsis">{chat?.type === 'group' && `${users[m.senderId]?.displayName || ''}: `}{snippet}</div>
      </div>
    </button>
  );
}

function ChatRow({ row, i }) {
  const { c, last, unread, title, otherId } = row;
  const active = useStore((s) => s.activeChat === c.id);
  const typing = useStore((s) => s.typing[c.id]);
  const sharingLive = useStore((s) => s.liveSharing.some((x) => x.chatId === c.id));
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const [menu, setMenu] = useState(null);
  const press = useRef();
  const other = otherId ? users[otherId] : null;
  const muted = c.state.mutedUntil > Date.now();
  const typers = Object.entries(typing || {}).filter(([, v]) => v.until > Date.now());

  let preview = last ? previewText(last) : c.type === 'group' ? 'Group created' : 'Say hello';
  if (last && c.type === 'group' && last.kind === 'e2e' && !last.deleted) preview = `${last.senderId === me.id ? 'You' : users[last.senderId]?.displayName?.split(' ')[0] || ''}: ${preview}`;
  const mine = last && last.senderId === me.id && last.kind === 'e2e' && !last.deleted;
  const rs = last?.receipts ? Object.values(last.receipts) : [];
  const allRead = mine && rs.length && rs.every((r) => r.r);
  const allDel = mine && rs.length && rs.every((r) => r.d);
  const kindIcon = last?.p?.t === 'media' ? (last.p.media.kind === 'voice' ? Microphone : Camera) : null;

  const onContext = (e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); };
  const touchStart = (e) => { const t = e.touches[0]; press.current = setTimeout(() => setMenu({ x: t.clientX, y: t.clientY }), 500); };
  const touchEnd = () => clearTimeout(press.current);

  return (
    <>
      <button className={`chat-row${active ? ' active' : ''}`} style={{ '--i': Math.min(i, 12) }} onClick={() => openChat(c.id)}
        onContextMenu={onContext} onTouchStart={touchStart} onTouchEnd={touchEnd} onTouchMove={touchEnd}>
        <Avatar id={c.type === 'group' ? c.id : otherId} name={title} src={c.type === 'group' ? c.avatar : other?.avatar} size={48} online={other?.online && otherId !== me.id} group={c.type === 'group'} />
        <div className="grow">
          <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
            <span className="name ellipsis">{title}{other && otherId !== me.id && isBirthday(other) && <Cake size={15} weight="fill" className="bday-cake" aria-label="Birthday today" />}{sharingLive && <NavigationArrow size={14} weight="fill" className="chat-live" aria-label="You're sharing live location here" />}</span>
            <span className={`time${unread && !muted ? ' unread' : ''}`}>{listTime(last?.createdAt || c.createdAt)}</span>
          </div>
          <div className="row" style={{ gap: 6, marginTop: 2 }}>
            {typers.length ? (
              <span className="preview typing grow ellipsis">{c.type === 'group' ? `${users[typers[0][0]]?.displayName?.split(' ')[0]} is ` : ''}{typers[0][1].kind === 'recording' ? 'recording audio...' : 'typing...'}</span>
            ) : (
              <span className="preview grow ellipsis">
                {mine && (allRead ? <Checks size={16} weight="bold" color="var(--read)" /> : allDel ? <Checks size={16} weight="bold" /> : <Check size={15} weight="bold" />)}
                {c.disappearing > 0 && !last && <Timer size={14} weight="bold" />}
                {kindIcon && (() => { const K = kindIcon; return <K size={14} weight="bold" />; })()}
                <span className="ellipsis">{preview}</span>
              </span>
            )}
            <span className="icons">
              {muted && <BellSlash size={15} weight="bold" />}
              {c.state.pinned && <PushPin size={15} weight="fill" />}
              {(unread > 0 || c.state.markedUnread) && <span className={`badge${muted ? ' muted-badge' : ''}`}>{unread || ''}</span>}
            </span>
          </div>
        </div>
      </button>
      {menu && (
        <Popover anchor={menu} onClose={() => setMenu(null)}>
          <MenuItem icon={Archive} onClick={() => { setChatState(c.id, { archived: !c.state.archived }); setMenu(null); }}>{c.state.archived ? 'Unarchive' : 'Archive'}</MenuItem>
          <MenuItem icon={PushPin} onClick={() => { setChatState(c.id, { pinned: !c.state.pinned }); setMenu(null); }}>{c.state.pinned ? 'Unpin' : 'Pin to top'}</MenuItem>
          <MenuItem icon={BellSlash} onClick={() => { setChatState(c.id, { mutedUntil: muted ? 0 : Date.now() + 8 * 3600e3 }); setMenu(null); }}>{muted ? 'Unmute' : 'Mute for 8 hours'}</MenuItem>
          <MenuItem icon={EnvelopeSimple} onClick={() => { setChatState(c.id, { markedUnread: !c.state.markedUnread }); setMenu(null); }}>{c.state.markedUnread ? 'Mark as read' : 'Mark as unread'}</MenuItem>
          <div className="menu-sep" />
          <MenuItem icon={Trash} danger onClick={() => { if (confirm('Clear all messages in this chat on this device?')) clearChat(c.id); setMenu(null); }}>Clear chat</MenuItem>
        </Popover>
      )}
    </>
  );
}
void DotsThreeVertical;

export function EmptyArt() {
  return (
    <svg className="art" viewBox="0 0 120 80" fill="none" aria-hidden="true">
      <circle cx="84" cy="30" r="18" fill="var(--pale-green)" />
      <path d="M18 22c0-6 5-10 11-10h34c6 0 11 4 11 10v18c0 6-5 10-11 10H40l-12 10 2-10h-1c-6 0-11-4-11-10z" stroke="var(--ink)" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M50 40c0-5 4-8 9-8h30c5 0 9 3 9 8v14c0 5-4 8-9 8h-2l1 8-10-8H59c-5 0-9-3-9-8z" stroke="var(--ink)" strokeWidth="1.6" strokeLinejoin="round" fill="var(--surface)" />
      <path d="M30 30h26M30 37h16M62 46h24M62 52h14" stroke="var(--muted)" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
