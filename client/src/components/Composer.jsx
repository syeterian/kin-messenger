import { useEffect, useRef, useState } from 'react';
import {
  Smiley, Paperclip, Microphone, PaperPlaneRight, X, Image as ImageIcon, Camera, FileText, MapPin, AddressBook, ChartBar, Trash, Stop,
  PencilSimple, Plus, LockKey, ListChecks, Clock, Hourglass, Siren,
} from '@phosphor-icons/react';
import { GifPanel, sendPickedGif, sendGifBlob, ListModal, ScheduleModal, LocationModal, CapsuleModal, SosConfirm } from './Extras.jsx';
import { useStore, getState, send, sendText, editMessage, sendTyping, setDraft, toast, previewText } from '../lib/store.js';
import { uploadEncrypted, prepareImage, prepareVideo, VoiceRecorder, waveform, fmtDur, fmtBytes } from '../lib/media.js';
import { Popover, EmojiPanel, Modal, Toggle, Avatar } from './ui.jsx';

export default function Composer({ chat, reply, setReply, editing, setEditing }) {
  const me = useStore((s) => s.me);
  const users = useStore((s) => s.users);
  const draft = useStore((s) => s.drafts[chat.id] || '');
  const enterSends = useStore((s) => s.settings.enterSends);
  const [text, setText] = useState(draft);
  const [emoji, setEmoji] = useState(null);
  const [attach, setAttach] = useState(null);
  const [files, setFiles] = useState(null);
  const [modal, setModal] = useState(null);
  const [rec, setRec] = useState(null);
  const [recTime, setRecTime] = useState(0);
  const [mention, setMention] = useState(null);
  const [mentions, setMentions] = useState([]);
  const ta = useRef();
  const fileIn = useRef();
  const camIn = useRef();
  const docIn = useRef();

  useEffect(() => { if (editing) { setText(editing.edited?.text ?? editing.p.text); ta.current?.focus(); } }, [editing]);
  useEffect(() => { if (reply) ta.current?.focus(); }, [reply]);
  useEffect(() => () => setDraft(chat.id, ta.current?.value || ''), [chat.id]);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);
  useEffect(() => {
    if (!rec) return;
    const t = setInterval(() => setRecTime((Date.now() - rec.started) / 1000), 200);
    return () => clearInterval(t);
  }, [rec]);

  const members = chat.type === 'group' ? chat.members.map((m) => users[m.userId]).filter((u) => u && u.id !== me.id) : [];

  function onChange(e) {
    const v = e.target.value;
    setText(v);
    if (v) sendTyping(chat.id);
    if (chat.type === 'group') {
      const upto = v.slice(0, e.target.selectionStart);
      const m = upto.match(/(^|\s)@([\p{L}\p{N}_.]*)$/u);
      setMention(m ? { q: m[2].toLowerCase(), at: upto.length - m[2].length - 1, i: 0 } : null);
    }
  }
  const mentionHits = mention ? members.filter((u) => u.displayName.toLowerCase().includes(mention.q)).slice(0, 6) : [];
  function pickMention(u) {
    const before = text.slice(0, mention.at);
    const after = text.slice(mention.at + 1 + mention.q.length);
    setText(`${before}@${u.displayName} ${after}`);
    setMentions((m) => [...new Set([...m, u.id])]);
    setMention(null);
    ta.current.focus();
  }

  async function submit() {
    const t = text.trim();
    if (!t) return;
    if (editing) {
      if (t !== (editing.edited?.text ?? editing.p.text)) editMessage(editing, t);
      setEditing(null);
    } else {
      const used = mentions.filter((id) => t.includes(`@${users[id]?.displayName}`));
      sendText(chat.id, t, { ...(reply ? { replyTo: reply.id } : {}), ...(used.length ? { mentions: used } : {}) });
      setReply(null);
    }
    setText('');
    setMentions([]);
    setDraft(chat.id, '');
    sendTyping(chat.id, false);
  }
  function onKey(e) {
    if (mention && mentionHits.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMention({ ...mention, i: (mention.i + 1) % mentionHits.length }); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMention({ ...mention, i: (mention.i - 1 + mentionHits.length) % mentionHits.length }); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickMention(mentionHits[mention.i]); return; }
    }
    if (e.key === 'Escape') { if (editing) { setEditing(null); setText(''); } else setReply(null); }
    if (e.key === 'Enter' && !e.shiftKey && (enterSends || e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
  }
  function onPaste(e) {
    const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (imgs.length) { e.preventDefault(); setFiles(imgs); }
  }

  async function startRec() {
    try {
      const r = new VoiceRecorder();
      await r.start();
      setRec(r);
      setRecTime(0);
      sendTyping(chat.id, true, 'recording');
    } catch { toast('Allow microphone access to record voice messages'); }
  }
  async function stopRec(sendIt) {
    const r = rec;
    setRec(null);
    sendTyping(chat.id, false, 'recording');
    if (!sendIt) { r.cancel(); return; }
    const { blob, duration } = await r.stop();
    if (duration < 0.8) { toast('Hold on a little longer to record'); return; }
    try {
      const [up, wave] = await Promise.all([uploadEncrypted(blob), waveform(blob)]);
      send(chat.id, { t: 'media', media: { ...up, kind: 'voice', mime: blob.type, duration, wave }, ...(reply ? { replyTo: reply.id } : {}) });
      setReply(null);
    } catch (e) { toast(e.message); }
  }

  const [emojiTab, setEmojiTab] = useState('emoji');
  function shareLocation() {
    setAttach(null);
    if (!navigator.geolocation) return toast('Location is not available');
    setModal({ type: 'location', pos: null });
    navigator.geolocation.getCurrentPosition(
      (pos) => setModal((m) => (m?.type === 'location' ? { ...m, pos } : m)),
      () => { setModal(null); toast('Allow location access to share where you are'); },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  if (rec) {
    return (
      <div className="composer">
        <div className="bar">
          <button className="icon-btn" onClick={() => stopRec(false)} aria-label="Cancel recording"><Trash size={20} weight="bold" /></button>
          <div className="recording"><span className="pulse" /><span>{fmtDur(recTime)}</span><span className="muted grow" style={{ fontSize: 13 }}>Recording. Encrypted before sending.</span></div>
          <button className="send-btn" onClick={() => stopRec(true)} aria-label="Send voice message"><PaperPlaneRight size={20} weight="fill" /></button>
        </div>
      </div>
    );
  }

  return (
    <div className="composer">
      {mention && mentionHits.length > 0 && (
        <div className="mention-list">
          {mentionHits.map((u, i) => (
            <button key={u.id} className={i === mention.i ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); pickMention(u); }}>
              <Avatar id={u.id} name={u.displayName} src={u.avatar} size={28} />{u.displayName}
            </button>
          ))}
        </div>
      )}
      {(reply || editing) && (
        <div className="context-strip">
          {editing ? <PencilSimple size={18} weight="bold" /> : null}
          <div className="grow" style={{ minWidth: 0 }}>
            <div>{editing ? 'Edit message' : reply.senderId === me.id ? 'Replying to yourself' : `Replying to ${users[reply.senderId]?.displayName}`}</div>
            <div className="ellipsis muted">{previewText(editing || reply)}</div>
          </div>
          <button className="icon-btn" onClick={() => { setReply(null); if (editing) { setEditing(null); setText(''); } }} aria-label="Cancel"><X size={16} weight="bold" /></button>
        </div>
      )}
      <div className="bar">
        <div className="box">
          <button className="icon-btn" onClick={(e) => setEmoji(e.currentTarget)} aria-label="Emoji"><Smiley size={22} weight="bold" /></button>
          <textarea ref={ta} rows={1} value={text} onChange={onChange} onKeyDown={onKey} onPaste={onPaste} placeholder="Message" aria-label="Message" />
          {!editing && <button className="icon-btn" onClick={(e) => setAttach(e.currentTarget)} aria-label="Attach"><Paperclip size={21} weight="bold" /></button>}
        </div>
        {text.trim() || editing ? (
          <button className="send-btn" onClick={submit} aria-label="Send"><PaperPlaneRight size={20} weight="fill" /></button>
        ) : (
          <button className="send-btn" onClick={startRec} aria-label="Record voice message"><Microphone size={20} weight="fill" /></button>
        )}
      </div>

      <input ref={fileIn} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => { setFiles([...e.target.files]); e.target.value = ''; }} />
      <input ref={camIn} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { setFiles([...e.target.files]); e.target.value = ''; }} />
      <input ref={docIn} type="file" multiple hidden onChange={(e) => { setFiles([...e.target.files].map((f) => Object.assign(f, { asDoc: true }))); e.target.value = ''; }} />

      {emoji && (
        <Popover anchor={emoji} onClose={() => setEmoji(null)}>
          <div className="seg-tabs">
            <button className={emojiTab === 'emoji' ? 'on' : ''} onClick={() => setEmojiTab('emoji')}>Emoji</button>
            <button className={emojiTab === 'gif' ? 'on' : ''} onClick={() => setEmojiTab('gif')}>GIF</button>
          </div>
          {emojiTab === 'emoji'
            ? <EmojiPanel onPick={(e) => { setText((t) => t + e); ta.current?.focus(); }} />
            : <GifPanel onPick={(g) => { setEmoji(null); sendPickedGif(chat.id, g, reply ? { replyTo: reply.id } : {}); setReply(null); }} />}
        </Popover>
      )}
      {attach && (
        <Popover anchor={attach} onClose={() => setAttach(null)} align="end">
          <div className="attach-grid">
            {[
              [ImageIcon, 'Photos & videos', 'blue', () => fileIn.current.click()],
              [Camera, 'Camera', 'red', () => camIn.current.click()],
              [FileText, 'Document', 'yellow', () => docIn.current.click()],
              [MapPin, 'Location', 'green', shareLocation],
              [AddressBook, 'Contact', 'blue', () => setModal({ type: 'contact' })],
              [ChartBar, 'Poll', 'yellow', () => setModal({ type: 'poll' })],
              [ListChecks, 'Shared list', 'green', () => setModal({ type: 'list' })],
              [Clock, 'Send later', 'blue', () => setModal({ type: 'schedule' })],
              [Hourglass, 'Time capsule', 'yellow', () => setModal({ type: 'capsule' })],
              ...(chat.members.length > 1 ? [[Siren, 'SOS', 'red', () => setModal({ type: 'sos' })]] : []),
            ].map(([I, label, c, fn]) => (
              <button key={label} onClick={() => { setAttach(null); fn(); }}>
                <span className="ai" style={{ background: `var(--pale-${c})`, color: `var(--${c})` }}><I size={22} weight="bold" /></span>{label}
              </button>
            ))}
          </div>
        </Popover>
      )}
      {files && <SendMedia files={files} chat={chat} reply={reply} onDone={() => { setFiles(null); setReply(null); }} />}
      {modal?.type === 'poll' && <PollModal onClose={() => setModal(null)} onSend={(p) => { send(chat.id, p); setModal(null); }} />}
      {modal?.type === 'contact' && <ContactModal onClose={() => setModal(null)} onSend={(u) => { send(chat.id, { t: 'contact', userId: u.id, name: u.displayName }); setModal(null); }} />}
      {modal?.type === 'location' && (
        <LocationModal chatId={chat.id} pos={modal.pos} onClose={() => setModal(null)} onSendOnce={(label) => {
          const c = modal.pos.coords;
          send(chat.id, { t: 'location', lat: c.latitude, lng: c.longitude, acc: c.accuracy, label: label || '' });
        }} />
      )}
      {modal?.type === 'list' && <ListModal onClose={() => setModal(null)} onSend={(p) => { send(chat.id, p); setModal(null); }} />}
      {modal?.type === 'schedule' && <ScheduleModal chatId={chat.id} initialText={text} onClose={() => setModal(null)} onScheduled={() => { setText(''); setDraft(chat.id, ''); }} />}
      {modal?.type === 'capsule' && <CapsuleModal chatId={chat.id} onClose={() => setModal(null)} />}
      {modal?.type === 'sos' && <SosConfirm chat={chat} onClose={() => setModal(null)} />}
    </div>
  );
}

function SendMedia({ files, chat, reply, onDone }) {
  const [caption, setCaption] = useState('');
  const [hd, setHd] = useState(false);
  const [viewOnce, setViewOnce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [previews] = useState(() => files.map((f) => (f.type.startsWith('image/') || f.type.startsWith('video/')) && !f.asDoc ? URL.createObjectURL(f) : null));
  useEffect(() => () => previews.forEach((u) => u && URL.revokeObjectURL(u)), [previews]);
  const visual = files.every((f) => !f.asDoc && (f.type.startsWith('image/') || f.type.startsWith('video/')));

  async function go() {
    if (busy) return;
    setBusy(true);
    // Like WhatsApp: close right away and finish preparing/encrypting/uploading in the background.
    onDone();
    toast(files.length > 1 ? `Sending ${files.length} items...` : 'Sending...', 2500);
    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        if (f.size > 100 * 1024 * 1024) { toast(`${f.name} is larger than 100 MB`); continue; }
        if (!f.asDoc && f.type === 'image/gif' && !viewOnce) {
          await sendGifBlob(chat.id, f, { payload: { ...(i === files.length - 1 && caption.trim() ? { text: caption.trim() } : {}), ...(i === 0 && reply ? { replyTo: reply.id } : {}) } });
          continue;
        }
        let media;
        if (!f.asDoc && f.type.startsWith('image/') && f.type !== 'image/gif') {
          const img = await prepareImage(f, hd);
          media = { ...(await uploadEncrypted(img.blob)), kind: 'image', mime: img.mime, w: img.w, h: img.h, thumb: img.thumb };
        } else if (!f.asDoc && f.type.startsWith('video/')) {
          const v = await prepareVideo(f);
          media = { ...(await uploadEncrypted(f)), kind: 'video', mime: v.mime, w: v.w, h: v.h, duration: v.duration, thumb: v.thumb };
        } else {
          media = { ...(await uploadEncrypted(f)), kind: f.type.startsWith('audio/') && !f.asDoc ? 'audio' : 'file', mime: f.type || 'application/octet-stream', name: f.name };
        }
        const p = { t: 'media', media, ...(i === files.length - 1 && caption.trim() ? { text: caption.trim() } : {}), ...(i === 0 && reply ? { replyTo: reply.id } : {}) };
        if (viewOnce && visual) p.viewOnce = true;
        send(chat.id, p);
      }
    } catch (e) { toast(`Couldn't send: ${e.message}`); }
  }

  return (
    <Modal title={`Send ${files.length} ${files.length === 1 ? 'item' : 'items'}`} onClose={onDone} wide foot={<>
      <span className="grow muted" style={{ fontSize: 12.5, display: 'flex', gap: 6, alignItems: 'center' }}><LockKey size={14} weight="bold" /> Encrypted on this device before upload</span>
      <button className="btn" onClick={go} disabled={busy}>{busy ? 'Encrypting...' : 'Send'}</button>
    </>}>
      <div style={{ display: 'grid', gridTemplateColumns: files.length > 1 ? 'repeat(3, 1fr)' : '1fr', gap: 6 }}>
        {files.map((f, i) => previews[i] ? (
          f.type.startsWith('video/') ? <video key={i} src={previews[i]} style={{ width: '100%', borderRadius: 8, maxHeight: 340, background: '#000' }} muted controls={files.length === 1} />
            : <img key={i} src={previews[i]} alt="" style={{ width: '100%', borderRadius: 8, maxHeight: 340, objectFit: files.length > 1 ? 'cover' : 'contain', aspectRatio: files.length > 1 ? '1' : 'auto', background: 'var(--hover)' }} />
        ) : (
          <div key={i} className="doc"><span className="doc-icon">{(f.name.split('.').pop() || '').slice(0, 4).toUpperCase()}</span><span className="grow"><div className="ellipsis">{f.name}</div><div className="muted" style={{ fontSize: 12 }}>{fmtBytes(f.size)}</div></span></div>
        ))}
      </div>
      <input className="input" placeholder="Add a caption" value={caption} onChange={(e) => setCaption(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} autoFocus={!matchMedia('(pointer: coarse)').matches} />
      {visual && (
        <>
          <div className="setting"><div className="grow">HD quality<div className="sd">Larger file, sharper photo</div></div><Toggle on={hd} onChange={setHd} label="HD quality" /></div>
          <div className="setting"><div className="grow">View once<div className="sd">Can be opened only once, then disappears from the chat</div></div><Toggle on={viewOnce} onChange={setViewOnce} label="View once" /></div>
        </>
      )}
    </Modal>
  );
}

function PollModal({ onClose, onSend }) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const clean = opts.map((o) => o.trim()).filter(Boolean);
  return (
    <Modal title="Create poll" onClose={onClose} foot={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={!q.trim() || clean.length < 2} onClick={() => onSend({ t: 'poll', question: q.trim(), options: clean, multi })}>Send poll</button></>}>
      <label className="field"><span>Question</span><input className="input" value={q} onChange={(e) => setQ(e.target.value)} autoFocus maxLength={200} placeholder="Where should we eat on Sunday?" /></label>
      <div className="field"><span>Options</span>
        {opts.map((o, i) => (
          <div className="row" key={i}>
            <input className="input" value={o} maxLength={100} placeholder={`Option ${i + 1}`} onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} />
            {opts.length > 2 && <button className="icon-btn" onClick={() => setOpts(opts.filter((_, j) => j !== i))} aria-label="Remove option"><X size={16} weight="bold" /></button>}
          </div>
        ))}
        {opts.length < 12 && <button className="btn ghost sm" onClick={() => setOpts([...opts, ''])}><Plus size={14} weight="bold" /> Add option</button>}
      </div>
      <div className="setting"><span className="grow">Allow multiple answers</span><Toggle on={multi} onChange={setMulti} label="Allow multiple answers" /></div>
    </Modal>
  );
}

function ContactModal({ onClose, onSend }) {
  const users = useStore((s) => s.users);
  return (
    <Modal title="Share contact" onClose={onClose}>
      {Object.values(users).filter((u) => !u.disabled).map((u) => (
        <button key={u.id} className="pick-row" onClick={() => onSend(u)}>
          <Avatar id={u.id} name={u.displayName} src={u.avatar} size={38} />
          <span className="grow">{u.displayName}{u.id === getState().me.id && ' (You)'}<div className="muted" style={{ fontSize: 12.5 }}>@{u.username}</div></span>
        </button>
      ))}
    </Modal>
  );
}
