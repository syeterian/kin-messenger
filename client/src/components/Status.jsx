import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, TextT, Camera, X, PaperPlaneRight, Eye, Trash, LockKey } from '@phosphor-icons/react';
import { useStore, postStatus, loadStatuses, openDirect, sendText, toast } from '../lib/store.js';
import { api } from '../lib/api.js';
import { uploadEncrypted, prepareImage } from '../lib/media.js';
import { Avatar, listTime, Modal } from './ui.jsx';
import { useMediaUrl } from './Message.jsx';

const BGS = ['#2F3437', '#346538', '#1F6C9F', '#9F2F2D', '#956400', '#6A4C93'];

export default function Status() {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const statuses = useStore((s) => s.statuses);
  const [compose, setCompose] = useState(false);
  const [view, setView] = useState(null);
  const fileIn = useRef();

  const groups = useMemo(() => {
    const by = {};
    for (const s of statuses) (by[s.userId] ||= []).push(s);
    return Object.entries(by).map(([uid, list]) => ({ uid, list, last: list[list.length - 1].createdAt, unseen: list.some((s) => !s.seen) }));
  }, [statuses]);
  const mine = groups.find((g) => g.uid === me.id);
  const others = groups.filter((g) => g.uid !== me.id).sort((a, b) => b.unseen - a.unseen || b.last - a.last);

  async function postPhoto(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const img = await prepareImage(f);
      const up = await uploadEncrypted(img.blob);
      const caption = prompt('Add a caption (optional)') || '';
      await postStatus({ t: 'image', media: { ...up, kind: 'image', mime: img.mime, w: img.w, h: img.h, thumb: img.thumb }, text: caption });
      toast('Status shared');
    } catch (err) { toast(err.message); }
  }

  return (
    <>
      <div className="pane-head">
        <div className="pane-title"><h1>Updates</h1>
          <div className="row" style={{ gap: 2 }}>
            <button className="icon-btn" onClick={() => setCompose(true)} title="Text status" aria-label="New text status"><TextT size={21} weight="bold" /></button>
            <button className="icon-btn" onClick={() => fileIn.current.click()} title="Photo status" aria-label="New photo status"><Camera size={21} weight="bold" /></button>
          </div>
        </div>
      </div>
      <input ref={fileIn} type="file" accept="image/*" hidden onChange={postPhoto} />
      <div className="list scroll">
        <button className="status-row" onClick={() => (mine ? setView({ uid: me.id, i: 0 }) : setCompose(true))}>
          <div style={{ position: 'relative' }}>
            <Avatar id={me.id} name={me.displayName} src={me.avatar} size={50} ring={!!mine} seen />
            {!mine && <span style={{ position: 'absolute', right: -2, bottom: -2, width: 20, height: 20, borderRadius: '50%', background: 'var(--ink)', color: 'var(--canvas)', display: 'grid', placeItems: 'center', border: '2px solid var(--surface)' }}><Plus size={11} weight="bold" /></span>}
          </div>
          <div className="grow"><div style={{ fontWeight: 500, color: 'var(--ink)' }}>My status</div><div className="muted" style={{ fontSize: 13 }}>{mine ? `${mine.list.length} update${mine.list.length > 1 ? 's' : ''} · ${listTime(mine.last)}` : 'Share a moment for 24 hours'}</div></div>
        </button>
        {others.length > 0 && <div className="section-label">Recent updates</div>}
        {others.map((g) => (
          <button key={g.uid} className="status-row" onClick={() => setView({ uid: g.uid, i: Math.max(0, g.list.findIndex((s) => !s.seen)) })}>
            <Avatar id={g.uid} name={users[g.uid]?.displayName} src={users[g.uid]?.avatar} size={50} ring seen={!g.unseen} />
            <div className="grow"><div style={{ fontWeight: 500, color: 'var(--ink)' }}>{users[g.uid]?.displayName}</div><div className="muted" style={{ fontSize: 13 }}>{listTime(g.last)}</div></div>
          </button>
        ))}
        {!others.length && <div className="list-empty">No updates from family yet. Statuses vanish after 24 hours and are end-to-end encrypted.</div>}
        <div className="lockline" style={{ padding: '0 16px 20px' }}><LockKey size={13} weight="bold" /> Status updates are end-to-end encrypted</div>
      </div>
      {compose && <TextComposer onClose={() => setCompose(false)} />}
      {view && <StoryViewer groups={groups} start={view} onClose={() => setView(null)} />}
    </>
  );
}

function TextComposer({ onClose }) {
  const [text, setText] = useState('');
  const [bg, setBg] = useState(0);
  const [busy, setBusy] = useState(false);
  return (
    <div className="status-compose" style={{ background: BGS[bg] }}>
      <div className="bar"><button className="icon-btn" onClick={onClose} aria-label="Close"><X size={22} weight="bold" /></button><span className="grow" />
        <button className="icon-btn" onClick={() => setBg((bg + 1) % BGS.length)} aria-label="Change color" title="Change color"><span style={{ width: 20, height: 20, borderRadius: '50%', border: '2px solid #fff', background: BGS[(bg + 1) % BGS.length] }} /></button>
      </div>
      <textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a status" maxLength={700} />
      <div className="bar" style={{ justifyContent: 'flex-end' }}>
        <button className="send-btn" style={{ background: '#fff', color: '#111' }} disabled={!text.trim() || busy} aria-label="Share status"
          onClick={async () => { setBusy(true); try { await postStatus({ t: 'text', text: text.trim(), bg: BGS[bg] }); onClose(); } catch (e) { toast(e.message); setBusy(false); } }}>
          <PaperPlaneRight size={20} weight="fill" />
        </button>
      </div>
    </div>
  );
}

function StoryImage({ media }) {
  const { url } = useMediaUrl(media);
  return <img src={url || media.thumb} alt="" style={url ? undefined : { filter: 'blur(12px)', width: '80%' }} />;
}

function StoryViewer({ groups, start, onClose }) {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const [gi, setGi] = useState(() => groups.findIndex((g) => g.uid === start.uid));
  const [i, setI] = useState(start.i);
  const [t, setT] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reply, setReply] = useState('');
  const [views, setViews] = useState(null);
  const g = groups[gi];
  const s = g?.list[i];
  const DUR = 6000;

  useEffect(() => {
    if (!s) return;
    if (s.userId !== me.id && !s.seen) api(`/statuses/${s.id}/view`, { method: 'POST' }).catch(() => {});
    setT(0);
  }, [s?.id]);
  useEffect(() => {
    if (!s || paused) return;
    const started = Date.now() - t * DUR;
    const iv = setInterval(() => {
      const p = (Date.now() - started) / DUR;
      if (p >= 1) { clearInterval(iv); next(); } else setT(p);
    }, 50);
    return () => clearInterval(iv);
  }, [s?.id, paused]);
  useEffect(() => () => loadStatuses(), []);

  function next() {
    if (i < g.list.length - 1) setI(i + 1);
    else if (gi < groups.length - 1) { setGi(gi + 1); setI(0); }
    else onClose();
  }
  function prev() {
    if (i > 0) setI(i - 1);
    else if (gi > 0) { setGi(gi - 1); setI(groups[gi - 1].list.length - 1); }
  }
  if (!s) return null;
  const u = users[s.userId];

  return (
    <div className="story">
      <div className="story-inner">
        <div className="story-bars">{g.list.map((x, k) => <i key={x.id}><span style={{ width: `${k < i ? 100 : k === i ? t * 100 : 0}%` }} /></i>)}</div>
        <div className="story-head">
          <Avatar id={s.userId} name={u?.displayName} src={u?.avatar} size={36} />
          <div className="grow"><div>{s.userId === me.id ? 'My status' : u?.displayName}</div><div style={{ fontSize: 12, opacity: 0.6 }}>{listTime(s.createdAt)}</div></div>
          {s.userId === me.id && <button className="icon-btn" style={{ color: '#fff' }} onClick={async () => { await api(`/statuses/${s.id}`, { method: 'DELETE' }); onClose(); }} aria-label="Delete status"><Trash size={20} /></button>}
          <button className="icon-btn" style={{ color: '#fff' }} onClick={onClose} aria-label="Close"><X size={22} weight="bold" /></button>
        </div>
        <div className="story-body" onPointerDown={() => setPaused(true)} onPointerUp={() => setPaused(false)}>
          <button className="story-tap" style={{ left: 0 }} onClick={prev} aria-label="Previous" />
          <button className="story-tap" style={{ right: 0 }} onClick={next} aria-label="Next" />
          {s.p.t === 'text' ? <div className="story-text" style={{ background: s.p.bg }}>{s.p.text}</div> : <StoryImage media={s.p.media} />}
        </div>
        {s.p.t === 'image' && s.p.text && <div className="story-caption">{s.p.text}</div>}
        {s.userId === me.id ? (
          <div className="story-foot" style={{ justifyContent: 'center' }}>
            <button className="btn ghost sm" style={{ color: '#fff', borderColor: 'rgba(255,255,255,.3)' }} onClick={async () => { setPaused(true); setViews(await api(`/statuses/${s.id}/views`)); }}>
              <Eye size={16} weight="bold" /> {s.views ?? 0} views
            </button>
          </div>
        ) : (
          <form className="story-foot" onSubmit={async (e) => {
            e.preventDefault();
            if (!reply.trim()) return;
            const chatId = await openDirect(s.userId);
            await sendText(chatId, `${reply.trim()}`, { statusReply: s.p.t === 'text' ? s.p.text.slice(0, 80) : 'Photo' });
            setReply('');
            toast('Reply sent');
          }}>
            <input value={reply} onChange={(e) => setReply(e.target.value)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)} placeholder="Reply privately" />
          </form>
        )}
      </div>
      {views && (
        <Modal title="Viewed by" onClose={() => { setViews(null); setPaused(false); }}>
          {views.length ? views.map((v) => (
            <div key={v.userId} className="row"><Avatar id={v.userId} name={users[v.userId]?.displayName} src={users[v.userId]?.avatar} size={34} /><span className="grow">{users[v.userId]?.displayName}</span><span className="muted" style={{ fontSize: 12 }}>{listTime(v.viewedAt)}</span></div>
          )) : <div className="muted">No views yet</div>}
        </Modal>
      )}
    </div>
  );
}
