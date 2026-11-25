import { useEffect, useRef, useState } from 'react';
import {
  Check, Checks, Clock, WarningCircle, ArrowBendUpLeft, CaretDown, Smiley, ShareFat, Copy, Star, PushPin, PencilSimple, Info, Trash,
  CheckSquare, Play, Pause, FileText, DownloadSimple, MapPin, Phone, VideoCamera, PhoneX, Prohibit, ArrowsClockwise, User, Timer, Lock,
} from '@phosphor-icons/react';
import { useStore, getState, react, toggleStar, pinMessage, deleteForMe, deleteForEveryone, vote, markViewed, resend, openDirect, openChat, previewText, cancelScheduled, stopLiveLocation } from '../lib/store.js';
import { ListCard, CapsuleCard, LiveLocationCard } from './Extras.jsx';
import { mediaUrl, fmtBytes, fmtDur } from '../lib/media.js';
import { saveUrl } from '../lib/native.js';
import { toast } from '../lib/store.js';
import { Popover, MenuItem, QUICK, EmojiPanel, RichText, timeOf, isOnlyEmoji, Avatar } from './ui.jsx';

const NAME_TONES = ['#9F2F2D', '#1F6C9F', '#346538', '#956400', '#6A4C93', '#8A5A2B', '#2F6F6A'];
const nameTone = (id = '') => NAME_TONES[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % NAME_TONES.length];

export function Ticks({ m }) {
  if (m.status === 'sending' || m.status === 'scheduled') return <Clock size={13} weight="bold" />;
  if (m.status === 'failed') return <WarningCircle size={14} weight="bold" color="var(--red)" />;
  const rs = Object.values(m.receipts || {});
  const meReads = getState().me.readReceipts !== false;
  if (rs.length && rs.every((r) => r.r) && meReads) return <Checks size={15} weight="bold" className="read" />;
  if (rs.length && rs.every((r) => r.d)) return <Checks size={15} weight="bold" />;
  return <Check size={14} weight="bold" />;
}

export function useMediaUrl(media, enabled = true) {
  const [url, setUrl] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    if (!media || !enabled) return;
    let live = true;
    mediaUrl(media).then((u) => live && setUrl(u)).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [media?.blob, enabled]);
  return { url, err };
}

export function MediaImage({ media, onOpen, style }) {
  const { url } = useMediaUrl(media);
  const ratio = media.w && media.h ? media.h / media.w : 0.75;
  return (
    <img className={`media-img${url ? '' : ' loading'}`} src={url || media.thumb} alt={media.name || 'Photo'} onClick={onOpen}
      style={{ aspectRatio: `${1 / Math.min(Math.max(ratio, 0.5), 1.6)}`, ...style }} />
  );
}

function VoicePlayer({ media, out }) {
  const { url } = useMediaUrl(media);
  const audio = useRef();
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [rate, setRate] = useState(1);
  const bars = media.wave || Array.from({ length: 40 }, () => 30);
  const toggle = async () => {
    const a = audio.current;
    if (!a) return;
    if (!a.paused) { a.pause(); return; }
    // iPhone: play voice notes as "playback" audio (heard even with the silent switch on).
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older iOS */ }
    // iPhone plays silently if play() starts before the decrypted clip is fully loaded:
    // load it completely first (only the very first time), then play.
    if (a.readyState < 4) {
      a.load();
      await new Promise((res) => {
        const done = () => { a.removeEventListener('canplaythrough', done); res(); };
        a.addEventListener('canplaythrough', done);
        setTimeout(done, 2500);
      });
    }
    a.playbackRate = rate;
    a.play().catch(() => {});
  };
  const seek = (e) => { const a = audio.current; if (!a?.duration) return; const r = e.currentTarget.getBoundingClientRect(); a.currentTime = ((e.clientX - r.left) / r.width) * a.duration; };
  const cycle = () => { const n = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1; setRate(n); if (audio.current) audio.current.playbackRate = n; };
  return (
    <div className="voice">
      <button className="play-btn" onClick={toggle} disabled={!url} aria-label={playing ? 'Pause' : 'Play'} style={{ color: out ? 'var(--out-text)' : 'var(--ink)' }}>
        {playing ? <Pause size={16} weight="fill" /> : <Play size={16} weight="fill" />}
      </button>
      <div className="grow">
        <div className="wave" onClick={seek}>{bars.map((b, i) => <i key={i} className={i / bars.length < pos ? 'done' : ''} style={{ height: `${Math.max(12, b)}%` }} />)}</div>
        <div className="dur">{fmtDur(playing || pos ? (audio.current?.currentTime || 0) : media.duration)}</div>
      </div>
      <button className="chip" style={{ height: 24, padding: '0 8px', fontSize: 11, borderColor: 'currentColor', color: 'inherit', opacity: 0.7 }} onClick={cycle}>{rate}x</button>
      {url && <audio ref={audio} src={url} preload="auto" playsInline onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); setPos(0); }} onTimeUpdate={(e) => setPos(e.target.currentTime / (e.target.duration || media.duration || 1))} />}
    </div>
  );
}

function FileCard({ media }) {
  const [busy, setBusy] = useState(false);
  const ext = (media.name?.split('.').pop() || 'file').slice(0, 4).toUpperCase();
  async function download() {
    setBusy(true);
    try {
      if (await saveUrl(await mediaUrl(media), media.name || 'file')) toast(`Saved ${media.name || 'file'} to Downloads`);
    } catch (e) { alert(e.message); }
    setBusy(false);
  }
  return (
    <button className="doc" onClick={download}>
      <span className="doc-icon">{ext.length <= 4 ? ext : <FileText size={20} />}</span>
      <span className="grow" style={{ minWidth: 0 }}><div className="ellipsis" style={{ fontWeight: 500 }}>{media.name}</div><div style={{ fontSize: 12, opacity: 0.65 }}>{fmtBytes(media.size)} · {ext}</div></span>
      {busy ? <ArrowsClockwise size={18} /> : <DownloadSimple size={18} weight="bold" />}
    </button>
  );
}

function LocationCard({ p }) {
  const href = `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lng}#map=16/${p.lat}/${p.lng}`;
  return (
    <a className="loc-card" href={href} target="_blank" rel="noopener noreferrer">
      <div className="loc-map">
        <svg className="map-bg" viewBox="0 0 260 120" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 80 Q70 50 130 70 T260 40" stroke="var(--surface)" strokeWidth="10" fill="none" opacity=".8" />
          <path d="M40 0 L90 120 M170 0 L150 120 M0 30 L260 95" stroke="var(--surface)" strokeWidth="5" opacity=".6" />
          <circle cx="130" cy="58" r="16" fill="var(--green)" opacity=".18" />
        </svg>
        <MapPin size={30} weight="fill" color="var(--green)" style={{ position: 'absolute', left: 'calc(50% - 15px)', top: 30 }} />
      </div>
      <div className="loc-body"><b>{p.label || 'Shared location'}</b><div style={{ opacity: 0.7, fontSize: 12 }}>{p.lat.toFixed(5)}, {p.lng.toFixed(5)} · ±{Math.round(p.acc || 0)} m</div></div>
    </a>
  );
}

function Poll({ m }) {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const votes = m.votes || {};
  const mine = votes[me.id] || [];
  const counts = m.p.options.map((_, i) => Object.values(votes).filter((v) => v.includes(i)).length);
  const voters = Object.values(votes).filter((v) => v.length).length;
  const max = Math.max(1, ...counts);
  const pick = (i) => {
    const next = m.p.multi ? (mine.includes(i) ? mine.filter((x) => x !== i) : [...mine, i]) : (mine.includes(i) ? [] : [i]);
    vote(m, next);
  };
  return (
    <div className="poll">
      <h4>{m.p.question}</h4>
      <div className="hint">{m.p.multi ? 'Select one or more' : 'Select one'}</div>
      {m.p.options.map((o, i) => (
        <button key={i} className="poll-opt" onClick={() => pick(i)} title={Object.entries(votes).filter(([, v]) => v.includes(i)).map(([u]) => users[u]?.displayName).join(', ')}>
          <div className="top"><span className={`check${m.p.multi ? ' sq' : ''}`}>{mine.includes(i) && <Check size={11} weight="bold" />}</span><span className="grow">{o}</span><span style={{ fontSize: 12, opacity: 0.7 }}>{counts[i]}</span></div>
          <div className="bar"><span style={{ width: `${(counts[i] / max) * 100}%` }} /></div>
        </button>
      ))}
      <div className="hint" style={{ marginTop: 6, marginBottom: 0 }}>{voters} vote{voters === 1 ? '' : 's'}</div>
    </div>
  );
}

function ViewOnce({ m, onOpen, mine }) {
  const opened = mine ? Object.keys(m.viewedBy || {}).length > 0 : m.viewOnceDone;
  return (
    <button className="view-once" disabled={mine || opened} onClick={onOpen} style={{ color: 'inherit', opacity: opened ? 0.6 : 1 }}>
      <span className="ring-icon">1</span>
      {opened ? 'Opened' : mine ? (m.p.media.kind === 'video' ? 'Video' : 'Photo') : `View ${m.p.media.kind === 'video' ? 'video' : 'photo'}`}
    </button>
  );
}

function Quote({ id, onJump }) {
  const users = useStore((s) => s.users);
  const me = useStore((s) => s.me);
  const msgs = useStore((s) => s.msgs);
  let q = null;
  for (const k in msgs) { q = msgs[k].find((x) => x.id === id); if (q) break; }
  if (!q) return <div className="quote"><span className="q-text">Original message not available</span></div>;
  return (
    <button className="quote" onClick={(e) => { e.stopPropagation(); onJump(id); }} style={{ borderLeftColor: nameTone(q.senderId) }}>
      <span className="grow" style={{ minWidth: 0 }}>
        <b style={{ color: nameTone(q.senderId) }}>{q.senderId === me.id ? 'You' : users[q.senderId]?.displayName}</b>
        <span className="q-text">{previewText(q)}</span>
      </span>
      {q.p?.t === 'media' && q.p.media.thumb && !q.p.viewOnce && <img src={q.p.media.thumb} alt="" />}
    </button>
  );
}

export default function Message({ m, prev, chat, selecting, selected, onSelect, onReply, onEdit, onForward, onInfo, onOpenMedia, onJump }) {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const [menu, setMenu] = useState(null);
  const [emojiMore, setEmojiMore] = useState(null);
  const press = useRef();

  if (m.kind === 'system') return <div className="sys"><span>{previewText(m)}</span></div>;

  const mine = m.senderId === me.id;
  const first = !prev || prev.senderId !== m.senderId || prev.kind === 'system' || m.createdAt - prev.createdAt > 5 * 60e3;
  const p = m.p || {};
  const text = m.edited?.text ?? p.text;
  const reactions = Object.entries(m.reactions || {});
  const isMedia = p.t === 'media' && !p.viewOnce;
  const mediaOnly = isMedia && ['image', 'video'].includes(p.media.kind) && !text;
  const bigEmoji = p.t === 'text' && isOnlyEmoji(text) && !p.replyTo;
  const canEdit = mine && p.t === 'text' && !m.deleted && Date.now() - m.createdAt < 15 * 60e3 && m.status === 'sent';
  const canRevoke = mine && !m.deleted && Date.now() - m.createdAt < 48 * 3600e3 && m.status === 'sent';

  const openMenu = (e) => { e.preventDefault(); e.stopPropagation(); if (selecting) return onSelect(m); setMenu(e.currentTarget.getBoundingClientRect ? e.currentTarget : { x: e.clientX, y: e.clientY }); };
  const ctx = (e) => { e.preventDefault(); if (selecting) return; setMenu({ x: e.clientX, y: e.clientY }); };
  const touchStart = (e) => { const t = e.touches[0]; press.current = setTimeout(() => { navigator.vibrate?.(10); setMenu({ x: t.clientX, y: t.clientY }); }, 450); };
  const touchEnd = () => clearTimeout(press.current);
  const close = () => setMenu(null);
  const copy = () => { navigator.clipboard.writeText(text || ''); close(); };

  let body;
  if (m.deleted) body = <div className="text"><Prohibit size={14} style={{ verticalAlign: -2, marginRight: 4 }} />{mine ? 'You deleted this message' : 'This message was deleted'}</div>;
  else if (m.err) body = <div className="text muted" style={{ fontSize: 13 }} title="For your privacy, each phone can only open messages sent after it signed in."><Lock size={13} style={{ verticalAlign: -2, marginRight: 4 }} />Sent before you signed in on this phone</div>;
  else if (p.t === 'media' && p.viewOnce) body = <ViewOnce m={m} mine={mine} onOpen={() => { onOpenMedia(m, true); markViewed(m); }} />;
  else if (p.t === 'media') {
    const k = p.media.kind;
    body = (
      <>
        {k === 'image' && <div style={{ position: 'relative' }}><MediaImage media={p.media} onOpen={() => onOpenMedia(m)} />{p.media.gif && <span className="gif-badge">GIF</span>}</div>}
        {k === 'video' && (
          <div className="media-video" onClick={() => onOpenMedia(m)} style={{ cursor: 'pointer' }}>
            <img className="media-img" src={p.media.thumb} alt="Video" style={{ aspectRatio: p.media.w && p.media.h ? `${p.media.w}/${p.media.h}` : '4/3' }} />
            <div className="play"><span><Play size={22} weight="fill" /></span></div>
            <span style={{ position: 'absolute', left: 8, bottom: 8, fontSize: 11, color: '#fff', background: 'rgba(0,0,0,.45)', borderRadius: 9999, padding: '1px 6px' }}>{fmtDur(p.media.duration)}</span>
          </div>
        )}
        {(k === 'voice' || k === 'audio') && <VoicePlayer media={p.media} out={mine} />}
        {k === 'file' && <FileCard media={p.media} />}
        {text && <div className="text" style={{ padding: mediaOnly ? 0 : '4px 2px 0' }}><RichText text={text} mentions={p.mentions} /></div>}
      </>
    );
  } else if (p.t === 'location' && (p.live || p.sos)) body = <LiveLocationCard m={m} mine={mine} onStop={() => stopLiveLocation(m.id, m.chatId)} />;
  else if (p.t === 'location') body = <LocationCard p={p} />;
  else if (p.t === 'list') body = <ListCard m={m} />;
  else if (p.t === 'capsule') body = <CapsuleCard m={m} renderInner={(q) => (
    <>
      {q.t === 'media' && q.media?.kind === 'image' && <MediaImage media={q.media} onOpen={() => onOpenMedia({ ...m, p: q })} />}
      {q.text && <div className="text" style={{ padding: '4px 2px 0' }}><RichText text={q.text} /></div>}
    </>
  )} />;
  else if (p.t === 'poll') body = <Poll m={m} />;
  else if (p.t === 'contact') {
    const u = users[p.userId];
    body = (
      <>
        <div className="contact-card"><Avatar id={p.userId} name={p.name} src={u?.avatar} size={40} /><b>{p.name}</b></div>
        {p.userId !== me.id && <button className="btn-link" onClick={async () => openChat(await openDirect(p.userId))}>Message</button>}
      </>
    );
  } else if (p.t === 'call') {
    const missed = p.status !== 'completed';
    const I = p.video ? VideoCamera : missed ? PhoneX : Phone;
    body = (
      <div className="call-bubble">
        <span className={`ci${missed && !mine ? ' missed' : ''}`}><I size={18} weight="bold" /></span>
        <div><b style={{ fontWeight: 500 }}>{p.video ? 'Video' : 'Voice'} call</b><div style={{ fontSize: 12, opacity: 0.7 }}>{p.status === 'completed' ? fmtDur(p.duration) : p.status === 'declined' ? 'Declined' : mine ? 'No answer' : 'Missed'}</div></div>
      </div>
    );
  } else body = <div className="text"><RichText text={text} mentions={p.mentions} /></div>;

  const showName = chat.type === 'group' && !mine && first;
  const sender = users[m.senderId];

  return (
    <div id={`m-${m.id}`} className={`msg ${mine ? 'out' : 'in'}${first ? ' first' : ''}${reactions.length ? ' has-react' : ''}${selected ? ' selected' : ''}`}
      onClick={selecting ? () => onSelect(m) : undefined} onContextMenu={ctx} onTouchStart={touchStart} onTouchEnd={touchEnd} onTouchMove={touchEnd}>
      <div className="msg-wrap">
        <div className={`bubble${mediaOnly ? ' media-only' : ''}${m.deleted ? ' deleted' : ''}${bigEmoji ? ' big-emoji' : ''}`}>
          {showName && <div className="sender" style={{ color: nameTone(m.senderId) }}>{sender?.displayName || 'Former member'}</div>}
          {p.forwarded && <div className="fwd"><ShareFat size={12} weight="fill" /> Forwarded</div>}
          {p.replyTo && !m.deleted && <Quote id={p.replyTo} onJump={onJump} />}
          {p.statusReply && !m.deleted && <div className="quote" style={{ cursor: 'default' }}><span className="grow"><b>Status</b><span className="q-text">{p.statusReply}</span></span></div>}
          {body}
          <span className="foot">
            {m.starred ? <Star size={11} weight="fill" className="star-mark" /> : null}
            {m.pinned ? <PushPin size={11} weight="fill" /> : null}
            {m.expiresAt ? <Timer size={11} weight="bold" /> : null}
            {m.edited && !m.deleted && <span>Edited</span>}
            {m.status === 'scheduled' && <span>Scheduled ·</span>}
            <span>{m.status === 'scheduled' && new Date(m.createdAt).toDateString() !== new Date().toDateString() ? new Date(m.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' : ''}{timeOf(m.createdAt)}</span>
            {mine && !m.deleted && <Ticks m={m} />}
          </span>
          {reactions.length > 0 && (
            <button className="reactions" onClick={(e) => { e.stopPropagation(); setMenu(e.currentTarget); }} title={reactions.map(([u, e]) => `${users[u]?.displayName || ''} ${e}`).join('\n')}>
              {[...new Set(reactions.map(([, e]) => e))].slice(0, 3).join('')}
              {reactions.length > 1 && <small>{reactions.length}</small>}
            </button>
          )}
        </div>
        {!selecting && !m.deleted && (
          <div className="hover-actions">
            {m.status === 'failed' ? <button className="icon-btn" onClick={() => resend(m)} title="Retry"><ArrowsClockwise size={14} weight="bold" /></button> : (
              <>
                <button className="icon-btn" onClick={(e) => setEmojiMore(e.currentTarget)} title="React" aria-label="React"><Smiley size={16} weight="bold" /></button>
                <button className="icon-btn" onClick={openMenu} title="More" aria-label="Message actions"><CaretDown size={14} weight="bold" /></button>
              </>
            )}
          </div>
        )}
      </div>

      {emojiMore && (
        <Popover anchor={emojiMore} onClose={() => setEmojiMore(null)} align={mine ? 'end' : 'start'}>
          <div className="emoji-row">{QUICK.map((e) => <button key={e} className={m.reactions?.[me.id] === e ? 'on' : ''} onClick={() => { react(m, e); setEmojiMore(null); }}>{e}</button>)}</div>
          <div className="menu-sep" />
          <EmojiPanel onPick={(e) => { react(m, e); setEmojiMore(null); }} />
        </Popover>
      )}
      {menu && (
        <Popover anchor={menu} onClose={close} align={mine ? 'end' : 'start'}>
          {!m.deleted && !m.err && (
            <>
              <div className="emoji-row">{QUICK.map((e) => <button key={e} className={m.reactions?.[me.id] === e ? 'on' : ''} onClick={() => { react(m, e); close(); }}>{e}</button>)}</div>
              <div className="menu-sep" />
              <MenuItem icon={ArrowBendUpLeft} onClick={() => { onReply(m); close(); }}>Reply</MenuItem>
              {text && <MenuItem icon={Copy} onClick={copy}>Copy</MenuItem>}
              {!p.viewOnce && p.t !== 'call' && <MenuItem icon={ShareFat} onClick={() => { onForward([m]); close(); }}>Forward</MenuItem>}
              <MenuItem icon={Star} onClick={() => { toggleStar(m); close(); }}>{m.starred ? 'Unstar' : 'Star'}</MenuItem>
              <MenuItem icon={PushPin} onClick={() => { pinMessage(m, !m.pinned); close(); }}>{m.pinned ? 'Unpin' : 'Pin'}</MenuItem>
              {canEdit && <MenuItem icon={PencilSimple} onClick={() => { onEdit(m); close(); }}>Edit</MenuItem>}
              {chat.type === 'group' && !mine && <MenuItem icon={User} onClick={async () => { close(); openChat(await openDirect(m.senderId)); }}>Message {sender?.displayName?.split(' ')[0]}</MenuItem>}
              {mine && <MenuItem icon={Info} onClick={() => { onInfo(m); close(); }}>Info</MenuItem>}
            </>
          )}
          {m.status === 'scheduled' && <MenuItem icon={Clock} danger onClick={() => { cancelScheduled(m); close(); }}>Cancel scheduled</MenuItem>}
          <MenuItem icon={CheckSquare} onClick={() => { onSelect(m); close(); }}>Select</MenuItem>
          <div className="menu-sep" />
          <MenuItem icon={Trash} danger onClick={() => { deleteForMe([m.id]); close(); }}>Delete for me</MenuItem>
          {canRevoke && <MenuItem icon={Trash} danger onClick={() => { if (confirm('Delete this message for everyone?')) deleteForEveryone(m); close(); }}>Delete for everyone</MenuItem>}
        </Popover>
      )}
    </div>
  );
}
