import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, Phone, VideoCamera, MagnifyingGlass, DotsThreeVertical, CaretDown, LockKey, X, PushPin, Trash, ShareFat, Star, Info,
  BellSlash, Timer, DownloadSimple, CheckSquare, CaretUp, Prohibit, Check,
} from '@phosphor-icons/react';
import { useStore, getState, openChat, markRead, setChatState, deleteForMe, toggleStar, forward, searchMessages, clearChat, previewText, getMessage, updateChat } from '../lib/store.js';
import { startCall } from '../lib/calls.js';
import { Avatar, Popover, MenuItem, Modal, dayLabel, lastSeenText, useChatTitle, timeOf } from './ui.jsx';
import Message, { useMediaUrl } from './Message.jsx';
import Composer from './Composer.jsx';
import { saveBlob, saveUrl, useBackHandler } from '../lib/native.js';
import { toast } from '../lib/store.js';
import ChatInfo from './ChatInfo.jsx';
import { BirthdayBanner, LiveShareBar } from './Extras.jsx';

export default function ChatView({ chatId }) {
  const chat = useStore((s) => s.chats[chatId]);
  const list = useStore((s) => s.msgs[chatId]) || EMPTY;
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const typing = useStore((s) => s.typing[chatId]);
  const blocks = useStore((s) => s.blocks);
  const { title, other } = useChatTitle(chat);
  const [reply, setReply] = useState(null);
  const [editing, setEditing] = useState(null);
  const [info, setInfo] = useState(false);
  const [menu, setMenu] = useState(null);
  const [search, setSearch] = useState(null);
  const [selected, setSelected] = useState(null);
  const [fwd, setFwd] = useState(null);
  const [msgInfo, setMsgInfo] = useState(null);
  const [viewer, setViewer] = useState(null);
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);
  const [disMenu, setDisMenu] = useState(null);
  const scroller = useRef();
  const lastLen = useRef(list.length);
  const firstUnread = useRef(list.find((m) => !m.seen)?.id);

  useEffect(() => {
    const vis = () => document.visibilityState === 'visible' && markRead(chatId);
    document.addEventListener('visibilitychange', vis);
    return () => document.removeEventListener('visibilitychange', vis);
  }, [chatId]);
  useEffect(() => { if (document.visibilityState === 'visible') markRead(chatId); }, [list.length, chatId]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const target = firstUnread.current && document.getElementById(`m-${firstUnread.current}`);
    if (target) target.scrollIntoView({ block: 'center' });
    else el.scrollTop = el.scrollHeight;
  }, []);
  useLayoutEffect(() => {
    const el = scroller.current;
    const grew = list.length > lastLen.current;
    const lastMine = list[list.length - 1]?.senderId === me.id;
    if (grew && (atBottom || lastMine)) { el.scrollTop = el.scrollHeight; requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; }); }
    else if (grew) setNewCount((n) => n + list.length - lastLen.current);
    lastLen.current = list.length;
  }, [list.length]);

  useEffect(() => {
    const jump = (e) => jumpTo(e.detail);
    window.addEventListener('kin:jump', jump);
    return () => window.removeEventListener('kin:jump', jump);
  }, []);

  function jumpTo(id) {
    const el = document.getElementById(`m-${id}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }
  const onScroll = (e) => {
    const el = e.currentTarget;
    const b = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setAtBottom(b);
    if (b) setNewCount(0);
  };
  const toBottom = () => { scroller.current.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' }); setNewCount(0); };

  useBackHandler(true, () => {
    if (selected) setSelected(null);
    else if (search) setSearch(null);
    else if (editing || reply) { setEditing(null); setReply(null); }
    else openChat(null);
  });

  const pinned = useMemo(() => list.filter((m) => m.pinned && !m.deleted).sort((a, b) => b.pinned - a.pinned)[0], [list]);

  if (!chat) return null;
  const isGroup = chat.type === 'group';
  const left = !chat.state || chat.left;
  const blocked = other && blocks.includes(other.id);
  const myRole = chat.members.find((m) => m.userId === me.id)?.role;
  const readOnly = isGroup && chat.onlyAdmins && myRole !== 'admin';
  const typers = Object.entries(typing || {}).filter(([, v]) => v.until > Date.now());
  const muted = chat.state?.mutedUntil > Date.now();
  const self = other?.id === me.id;

  let sub = '';
  let live = false;
  if (typers.length) {
    live = true;
    const [uid, v] = typers[0];
    sub = `${isGroup ? `${users[uid]?.displayName?.split(' ')[0]} is ` : ''}${v.kind === 'recording' ? 'recording audio...' : 'typing...'}`;
  } else if (isGroup) sub = chat.members.map((m) => (m.userId === me.id ? 'You' : users[m.userId]?.displayName?.split(' ')[0])).filter(Boolean).join(', ');
  else if (self) sub = 'Message yourself';
  else { sub = lastSeenText(other); live = other?.online; }

  const toggleSel = (m) => setSelected((s) => {
    const n = new Set(s || []);
    if (n.has(m.id)) n.delete(m.id); else n.add(m.id);
    return n.size ? n : null;
  });

  function exportChat() {
    const lines = list.map((m) => `[${new Date(m.createdAt).toLocaleString()}] ${m.kind === 'system' ? '' : `${m.senderId === me.id ? me.displayName : users[m.senderId]?.displayName}: `}${previewText(m)}`);
    const blob = new Blob([`Klei chat with ${title}\nExported ${new Date().toLocaleString()}\n\n${lines.join('\n')}`], { type: 'text/plain' });
    saveBlob(blob, `Klei - ${title}.txt`).then((ok) => ok && toast('Chat exported to Downloads'));
    setMenu(null);
  }

  const items = [];
  let prev = null;
  let lastDay = '';
  for (const m of list) {
    if (search?.q && !search.hits.some((h) => h.id === m.id) && search.only) continue;
    const day = new Date(m.createdAt).toDateString();
    if (day !== lastDay) { items.push(<div key={`d-${day}`} className="day-chip"><span>{dayLabel(m.createdAt)}</span></div>); lastDay = day; prev = null; }
    if (m.id === firstUnread.current && m.senderId !== me.id) items.push(<div key="unread" className="sys"><span style={{ background: 'var(--pale-blue)', color: 'var(--blue)', borderColor: 'transparent' }}>Unread messages</span></div>);
    items.push(
      <Message key={m.id} m={m} prev={prev} chat={chat} selecting={!!selected} selected={selected?.has(m.id)} onSelect={toggleSel}
        onReply={setReply} onEdit={(x) => { setReply(null); setEditing(x); }} onForward={setFwd} onInfo={setMsgInfo}
        onOpenMedia={(x, once) => setViewer({ m: x, once })} onJump={jumpTo} />,
    );
    prev = m;
  }

  return (
    <>
      {selected ? (
        <div className="chat-head">
          <button className="icon-btn" onClick={() => setSelected(null)} aria-label="Cancel selection"><X size={20} weight="bold" /></button>
          <span className="grow title">{selected.size} selected</span>
          <button className="icon-btn" title="Star" onClick={() => { [...selected].forEach((id) => toggleStar(getMessage(id))); setSelected(null); }}><Star size={20} weight="bold" /></button>
          <button className="icon-btn" title="Forward" onClick={() => { setFwd([...selected].map(getMessage).filter((m) => m && m.p && !m.deleted && !m.p.viewOnce)); setSelected(null); }}><ShareFat size={20} weight="bold" /></button>
          <button className="icon-btn" title="Delete for me" onClick={() => { if (confirm(`Delete ${selected.size} message(s) for you?`)) { deleteForMe([...selected]); setSelected(null); } }}><Trash size={20} weight="bold" /></button>
        </div>
      ) : (
        <div className="chat-head">
          <button className="icon-btn back-btn" onClick={() => openChat(null)} aria-label="Back"><ArrowLeft size={20} weight="bold" /></button>
          <button className="who" onClick={() => setInfo(true)}>
            <Avatar id={isGroup ? chat.id : other?.id} name={title} src={isGroup ? chat.avatar : other?.avatar} size={40} group={isGroup} />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="title ellipsis">{title}</div>
              <div className={`sub ellipsis${live ? ' live' : ''}`}>{sub || (isGroup ? 'Tap for group info' : 'Tap for contact info')}</div>
            </div>
          </button>
          {!isGroup && !self && !blocked && (
            <>
              <button className="icon-btn" onClick={() => startCall(chat.id, other.id, true)} title="Video call" aria-label="Video call"><VideoCamera size={21} weight="bold" /></button>
              <button className="icon-btn" onClick={() => startCall(chat.id, other.id, false)} title="Voice call" aria-label="Voice call"><Phone size={20} weight="bold" /></button>
            </>
          )}
          <button className="icon-btn hide-narrow" onClick={() => setSearch(search ? null : { q: '', hits: [], i: 0 })} title="Search" aria-label="Search in chat"><MagnifyingGlass size={20} weight="bold" /></button>
          <button className="icon-btn" onClick={(e) => setMenu(e.currentTarget)} aria-label="Chat menu"><DotsThreeVertical size={22} weight="bold" /></button>
        </div>
      )}

      {search && <ChatSearch chatId={chatId} search={search} setSearch={setSearch} jumpTo={jumpTo} />}

      {pinned && (
        <button className="pinned-bar" onClick={() => jumpTo(pinned.id)}>
          <PushPin size={16} weight="fill" color="var(--muted)" />
          <span className="grow ellipsis">{previewText(pinned)}</span>
        </button>
      )}

      <LiveShareBar chatId={chat.id} />
      <BirthdayBanner chat={chat} />

      <div className="messages scroll" ref={scroller} onScroll={onScroll}>
        <div className="notice"><LockKey size={14} weight="bold" style={{ flexShrink: 0, marginTop: 2 }} />
          <span>Messages and calls are end-to-end encrypted. Only people in this chat can read, listen to, or share them.{chat.disappearing ? ' Disappearing messages are on.' : ''}</span>
        </div>
        {items}
        <div style={{ height: 4 }} />
      </div>
      {!atBottom && (
        <button className="to-bottom" onClick={toBottom} aria-label="Scroll to latest"><CaretDown size={18} weight="bold" />{newCount > 0 && <span className="badge">{newCount}</span>}</button>
      )}

      {left ? <div className="blocked-bar">You are no longer a member of this group.</div>
        : blocked ? <div className="blocked-bar">You blocked this contact. Unblock in contact info to send messages.</div>
          : readOnly ? <div className="blocked-bar">Only admins can send messages.</div>
            : <Composer key={chatId} chat={chat} reply={reply} setReply={setReply} editing={editing} setEditing={setEditing} />}

      {info && <ChatInfo chat={chat} onClose={() => setInfo(false)} onOpenMedia={(m) => setViewer({ m })} onJump={(id) => { setInfo(false); setTimeout(() => jumpTo(id), 50); }} />}
      {menu && (
        <Popover anchor={menu} onClose={() => setMenu(null)} align="end">
          <MenuItem icon={Info} onClick={() => { setInfo(true); setMenu(null); }}>{isGroup ? 'Group info' : 'Contact info'}</MenuItem>
          <MenuItem icon={MagnifyingGlass} onClick={() => { setSearch({ q: '', hits: [], i: 0 }); setMenu(null); }}>Search</MenuItem>
          <MenuItem icon={CheckSquare} onClick={() => { setSelected(new Set()); setMenu(null); }}>Select messages</MenuItem>
          <MenuItem icon={BellSlash} onClick={() => { setChatState(chatId, { mutedUntil: muted ? 0 : Date.now() + 8 * 3600e3 }); setMenu(null); }}>{muted ? 'Unmute notifications' : 'Mute for 8 hours'}</MenuItem>
          <MenuItem icon={Timer} onClick={(e) => { setDisMenu(menu); setMenu(null); void e; }}>Disappearing messages</MenuItem>
          <MenuItem icon={DownloadSimple} onClick={exportChat}>Export chat</MenuItem>
          <div className="menu-sep" />
          <MenuItem icon={Prohibit} danger onClick={() => { if (confirm('Clear all messages in this chat on this device?')) clearChat(chatId); setMenu(null); }}>Clear chat</MenuItem>
        </Popover>
      )}
      {disMenu && <DisappearingModal chat={chat} onClose={() => setDisMenu(null)} />}
      {fwd && <ForwardModal msgs={fwd} onClose={() => setFwd(null)} />}
      {msgInfo && <MessageInfo m={msgInfo} chat={chat} onClose={() => setMsgInfo(null)} />}
      {viewer && <MediaViewer m={viewer.m} once={viewer.once} onClose={() => setViewer(null)} onForward={() => { setFwd([viewer.m]); setViewer(null); }} />}
    </>
  );
}
const EMPTY = [];

function ChatSearch({ chatId, search, setSearch, jumpTo }) {
  const run = (q) => {
    const hits = searchMessages(q, chatId);
    setSearch({ q, hits, i: 0 });
    if (hits[0]) jumpTo(hits[0].id);
  };
  const go = (d) => {
    if (!search.hits.length) return;
    const i = (search.i + d + search.hits.length) % search.hits.length;
    setSearch({ ...search, i });
    jumpTo(search.hits[i].id);
  };
  return (
    <div className="row" style={{ padding: '8px 12px', borderBottom: '1px solid var(--line)', background: 'var(--surface)' }}>
      <label className="search grow"><MagnifyingGlass size={16} weight="bold" />
        <input autoFocus value={search.q} onChange={(e) => run(e.target.value)} placeholder="Search this chat" onKeyDown={(e) => e.key === 'Enter' && go(e.shiftKey ? -1 : 1)} />
      </label>
      <span className="muted" style={{ fontSize: 12, minWidth: 44, textAlign: 'center' }}>{search.q ? `${search.hits.length ? search.i + 1 : 0}/${search.hits.length}` : ''}</span>
      <button className="icon-btn" onClick={() => go(1)} aria-label="Older"><CaretUp size={16} weight="bold" /></button>
      <button className="icon-btn" onClick={() => go(-1)} aria-label="Newer"><CaretDown size={16} weight="bold" /></button>
      <button className="icon-btn" onClick={() => setSearch(null)} aria-label="Close search"><X size={16} weight="bold" /></button>
    </div>
  );
}

export function DisappearingModal({ chat, onClose }) {
  const [v, setV] = useState(chat.disappearing);
  const opts = [[86400, '24 hours'], [604800, '7 days'], [7776000, '90 days'], [0, 'Off']];
  return (
    <Modal title="Disappearing messages" onClose={onClose} foot={<button className="btn" onClick={async () => {
      try { await updateChat(chat.id, { disappearing: v }); onClose(); } catch (e) { alert(e.message); }
    }}>Save</button>}>
      <p className="muted" style={{ margin: 0 }}>New messages in this chat will be deleted from every device and from the server after the selected time. Anyone can still screenshot or forward before then.</p>
      {opts.map(([s, l]) => (
        <button key={s} className="pick-row" onClick={() => setV(s)}><span className={`check-circle${v === s ? ' on' : ''}`}>{v === s && <Check size={13} weight="bold" />}</span>{l}</button>
      ))}
    </Modal>
  );
}

function ForwardModal({ msgs, onClose }) {
  const chats = useStore((s) => s.chats);
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const [sel, setSel] = useState([]);
  const rows = Object.values(chats).filter((c) => c.state && !c.left).map((c) => {
    const oid = c.type === 'direct' ? c.members.find((m) => m.userId !== me.id)?.userId || me.id : null;
    return { c, title: c.type === 'group' ? c.name : users[oid]?.displayName, oid };
  });
  return (
    <Modal title="Forward to" onClose={onClose} foot={<button className="btn" disabled={!sel.length} onClick={async () => { for (const m of msgs) await forward(m, sel); onClose(); }}>Forward {sel.length ? `(${sel.length})` : ''}</button>}>
      {rows.map(({ c, title, oid }) => (
        <button key={c.id} className="pick-row" onClick={() => setSel((s) => (s.includes(c.id) ? s.filter((x) => x !== c.id) : [...s, c.id]))}>
          <Avatar id={c.type === 'group' ? c.id : oid} name={title} src={c.type === 'group' ? c.avatar : users[oid]?.avatar} size={38} />
          <span className="grow">{title}</span>
          <span className={`check-circle${sel.includes(c.id) ? ' on' : ''}`}>{sel.includes(c.id) && <Check size={13} weight="bold" />}</span>
        </button>
      ))}
    </Modal>
  );
}

function MessageInfo({ m, chat, onClose }) {
  const users = useStore((s) => s.users);
  const live = useStore((s) => s.msgs[chat.id]?.find((x) => x.id === m.id)) || m;
  const rs = Object.entries(live.receipts || {});
  const read = rs.filter(([, r]) => r.r);
  const delivered = rs.filter(([, r]) => r.d && !r.r);
  const pendingList = chat.members.filter((x) => x.userId !== getState().me.id && !live.receipts?.[x.userId]?.d);
  const row = ([uid, r], key) => (
    <div key={uid} className="row" style={{ padding: '6px 0' }}>
      <Avatar id={uid} name={users[uid]?.displayName} src={users[uid]?.avatar} size={34} />
      <span className="grow">{users[uid]?.displayName}</span>
      <span className="muted" style={{ fontSize: 12 }}>{r?.[key] ? `${dayLabel(r[key])}, ${timeOf(r[key])}` : ''}</span>
    </div>
  );
  return (
    <Modal title="Message info" onClose={onClose}>
      <div className="bubble" style={{ alignSelf: 'flex-end', background: 'var(--out)', color: 'var(--out-text)', maxWidth: '100%' }}>{previewText(live)}</div>
      <div className="block-sec" style={{ padding: '10px 0 0' }}><h4>Read by</h4>{read.length ? read.map((x) => row(x, 'r')) : <span className="muted">Nobody yet</span>}</div>
      <div className="block-sec" style={{ padding: '10px 0 0' }}><h4>Delivered to</h4>{delivered.length ? delivered.map((x) => row(x, 'd')) : <span className="muted">-</span>}</div>
      {pendingList.length > 0 && <div className="block-sec" style={{ padding: '10px 0 0' }}><h4>Not delivered yet</h4>{pendingList.map((x) => row([x.userId, null]))}</div>}
      <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>People who turned off read receipts appear under "Delivered".</p>
    </Modal>
  );
}

export function MediaViewer({ m, once, onClose, onForward }) {
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const media = m.p.media;
  const { url, err } = useMediaUrl(media);
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const save = () => saveUrl(url, media.name || `kin-${m.id}.${media.kind === 'video' ? 'mp4' : 'jpg'}`).then((ok) => ok && toast('Saved to Downloads'));
  return (
    <div className="viewer" onContextMenu={once ? (e) => e.preventDefault() : undefined}>
      <div className="vh">
        <Avatar id={m.senderId} name={users[m.senderId]?.displayName} src={users[m.senderId]?.avatar} size={36} />
        <div className="grow"><div>{m.senderId === me.id ? 'You' : users[m.senderId]?.displayName}</div><div style={{ fontSize: 12, opacity: 0.6 }}>{dayLabel(m.createdAt)}, {timeOf(m.createdAt)}</div></div>
        {!once && url && <button className="icon-btn" onClick={save} title="Save" aria-label="Save"><DownloadSimple size={20} weight="bold" /></button>}
        {!once && onForward && <button className="icon-btn" onClick={onForward} title="Forward" aria-label="Forward"><ShareFat size={20} weight="bold" /></button>}
        <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={22} weight="bold" /></button>
      </div>
      <div className="vb" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {err ? <p>{err}</p> : !url ? <img src={media.thumb} alt="" style={{ filter: 'blur(12px)', width: 320 }} />
          : media.kind === 'video' ? <video src={url} controls autoPlay playsInline controlsList={once ? 'nodownload' : undefined} />
            : <img src={url} alt="" draggable={!once} />}
      </div>
      {m.p.text && <div className="caption">{m.edited?.text ?? m.p.text}</div>}
      {once && <div className="caption" style={{ opacity: 0.6, fontSize: 13 }}>View once: this closes for good when you leave.</div>}
    </div>
  );
}
