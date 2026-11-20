import { useMemo } from 'react';
import { Phone, VideoCamera, ArrowUpRight, ArrowDownLeft, LockKey } from '@phosphor-icons/react';
import { useStore, openChat } from '../lib/store.js';
import { startCall } from '../lib/calls.js';
import { Avatar, listTime, timeOf } from './ui.jsx';
import { fmtDur } from '../lib/media.js';

export default function Calls({ onOpenChat }) {
  const msgs = useStore((s) => s.msgs);
  const chats = useStore((s) => s.chats);
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const log = useMemo(() => Object.values(msgs).flat().filter((m) => m.p?.t === 'call').sort((a, b) => b.createdAt - a.createdAt).slice(0, 200), [msgs]);
  const favourites = useMemo(() => Object.values(chats).filter((c) => c.type === 'direct' && c.state).map((c) => c.members.find((m) => m.userId !== me.id)?.userId).filter(Boolean).slice(0, 8), [chats, me.id]);

  return (
    <>
      <div className="pane-head"><div className="pane-title"><h1>Calls</h1></div></div>
      <div className="list scroll">
        {favourites.length > 0 && <div className="section-label">Start a call</div>}
        {favourites.map((uid) => {
          const u = users[uid];
          const chat = Object.values(chats).find((c) => c.type === 'direct' && c.members.some((m) => m.userId === uid));
          return (
            <div key={uid} className="chat-row" style={{ cursor: 'default' }}>
              <Avatar id={uid} name={u?.displayName} src={u?.avatar} size={44} online={u?.online} />
              <span className="grow name ellipsis">{u?.displayName}</span>
              <button className="icon-btn" onClick={() => startCall(chat.id, uid, false)} aria-label={`Voice call ${u?.displayName}`}><Phone size={20} weight="bold" /></button>
              <button className="icon-btn" onClick={() => startCall(chat.id, uid, true)} aria-label={`Video call ${u?.displayName}`}><VideoCamera size={20} weight="bold" /></button>
            </div>
          );
        })}
        <div className="section-label">Recent</div>
        {log.map((m) => {
          const chat = chats[m.chatId];
          const out = m.senderId === me.id;
          const peer = out ? chat?.members.find((x) => x.userId !== me.id)?.userId : m.senderId;
          const missed = m.p.status !== 'completed';
          const u = users[peer];
          return (
            <button key={m.id} className="chat-row" onClick={() => { openChat(m.chatId); onOpenChat(); }}>
              <Avatar id={peer} name={u?.displayName} src={u?.avatar} size={44} />
              <div className="grow">
                <div className="name" style={{ color: missed && !out ? 'var(--red)' : undefined }}>{u?.displayName}</div>
                <div className="preview">{out ? <ArrowUpRight size={14} weight="bold" /> : <ArrowDownLeft size={14} weight="bold" color={missed ? 'var(--red)' : undefined} />}
                  {listTime(m.createdAt)}, {timeOf(m.createdAt)}{m.p.status === 'completed' ? ` · ${fmtDur(m.p.duration)}` : ''}</div>
              </div>
              {m.p.video ? <VideoCamera size={20} color="var(--muted)" /> : <Phone size={20} color="var(--muted)" />}
            </button>
          );
        })}
        {!log.length && <div className="list-empty">No calls yet. Voice and video calls go straight between devices and are encrypted.</div>}
        <div className="lockline" style={{ padding: '0 16px 20px' }}><LockKey size={13} weight="bold" /> Calls are end-to-end encrypted</div>
      </div>
    </>
  );
}
