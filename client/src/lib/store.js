import { useSyncExternalStore } from 'react';
import { api, ApiError, connectSocket } from './api.js';
import { kvGet, kvSet, putMessages, deleteMessages, allMessages, wipe } from './idb.js';
import { generateDeviceKey, encryptPayload, sealForDevices, openPayload, randomId, resetCryptoCache, sealCapsule, openCapsule } from './crypto.js';
import { isNative, requestNativeNotifications, sessionChanged } from './native.js';

// ---------------- tiny store ----------------
const listeners = new Set();
let state = {
  phase: 'loading', // loading | auth | ready
  bootstrap: null,
  me: null,
  deviceId: null,
  users: {},
  chats: {},
  msgs: {}, // chatId -> records sorted
  typing: {},
  statuses: [],
  blocks: [],
  connected: false,
  activeChat: null,
  call: null,
  liveSharing: [], // live-location shares this device started: [{ id, chatId, until }]
  toast: null,
  drafts: {},
  settings: { theme: 'system', enterSends: true, textSize: 'm', lock: null },
};
export const getState = () => state;
export function setState(patch) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  for (const l of listeners) l();
}
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
export const useStore = (sel) => useSyncExternalStore(subscribe, () => sel(state));

let device = null; // { privateKey, publicKey, deviceId, userId }
let socket = null;
const byId = new Map();
const pending = new Map(); // targetId -> events waiting for their target
const keyCache = new Map(); // deviceId -> publicKey
const chatDeviceCache = new Map();
let cursor = { since: 0, rsince: 0 };
let syncing = null;

export function toast(text, ms = 3200) {
  const id = Math.random();
  setState({ toast: { id, text } });
  setTimeout(() => { if (state.toast?.id === id) setState({ toast: null }); }, ms);
}

// ---------------- boot / auth ----------------
export async function boot() {
  const settings = (await kvGet('settings')) || {};
  setState((s) => ({ settings: { ...s.settings, ...settings }, drafts: {} }));
  const bootstrap = await api('/bootstrap').catch(() => ({ needsSetup: false }));
  setState({ bootstrap });
  device = await kvGet('device');
  try {
    const me = await api('/me');
    if (!device || device.deviceId !== me.deviceId) throw new ApiError(401, 'device mismatch');
    await init(me);
  } catch (e) {
    if (e.status === 401) {
      if (device?.deviceId) await api('/auth/logout', { method: 'POST' }).catch(() => {});
      setState({ phase: 'auth' });
    } else {
      setState({ phase: 'auth' });
      toast('Could not reach the server');
    }
  }
}

async function freshDeviceKey() {
  const pend = await kvGet('pendingKey');
  if (pend) return pend;
  const k = await generateDeviceKey();
  await kvSet('pendingKey', k);
  return k;
}
const deviceName = () => {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Linux';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${br} on ${os}`;
};

export async function authenticate(mode, form) {
  const k = await freshDeviceKey();
  const res = await api(`/auth/${mode}`, { method: 'POST', body: { ...form, device: { publicKey: k.publicKey, name: deviceName() } } });
  const prevOwner = await kvGet('owner');
  if (prevOwner && prevOwner !== res.userId) { await wipe(); }
  device = { privateKey: k.privateKey, publicKey: k.publicKey, deviceId: res.deviceId, userId: res.userId };
  await kvSet('device', device);
  await kvSet('owner', res.userId);
  await kvSet('pendingKey', null);
  const me = await api('/me');
  await init(me);
}

export async function logout() {
  await stopAllLiveLocation().catch(() => {});
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  socket?.close();
  sessionChanged(false);
  await wipe();
  location.href = '/';
}

async function init(me) {
  resetCryptoCache();
  setState({ me, deviceId: me.deviceId });
  const [users, chats, blocks] = await Promise.all([api('/users'), api('/chats'), api('/blocks')]);
  setUsers(users);
  setState({ chats: Object.fromEntries(chats.map((c) => [c.id, c])), blocks });
  cursor = (await kvGet('cursor')) || { since: 0, rsince: 0 };
  const local = await allMessages();
  local.sort((a, b) => (a.seq || 1e15) - (b.seq || 1e15) || a.createdAt - b.createdAt);
  for (const m of local) byId.set(m.id, m);
  rebuildAll();
  setState({ phase: 'ready' });
  sessionChanged(true);
  socket = connectSocket({
    onMessage: onSocket,
    onOpen: () => { setState({ connected: true }); sync(); loadStatuses(); retryFailed(); },
    onClose: () => setState({ connected: false }),
  });
  if (isNative) {
    // In the Android app, leave "online" when Klei is in the background (unless on a call).
    let idle;
    document.addEventListener('visibilitychange', () => {
      clearTimeout(idle);
      if (document.visibilityState === 'hidden') idle = setTimeout(() => { if (!state.call) socket?.suspend(); }, 20_000);
      else { socket?.resume(); sync(); }
    });
  }
  purgeExpired();
  setInterval(purgeExpired, 30_000);
  setInterval(pruneTyping, 2_000);
  resumeLiveShares();
  setupPush();
}

function setUsers(list) {
  const users = { ...state.users };
  for (const u of list) {
    users[u.id] = u;
    for (const d of u.devices || []) keyCache.set(d.id, d.publicKey);
  }
  setState({ users });
}

export async function saveSettings(patch) {
  const settings = { ...state.settings, ...patch };
  setState({ settings });
  await kvSet('settings', settings);
}

// ---------------- records ----------------
function rebuildChat(chatId) {
  const list = [];
  for (const m of byId.values()) if (m.chatId === chatId && !m.isEvent && !m.hidden) list.push(m);
  list.sort((a, b) => (a.seq || 1e15) - (b.seq || 1e15) || a.createdAt - b.createdAt);
  setState((s) => ({ msgs: { ...s.msgs, [chatId]: list } }));
}
function rebuildAll() {
  const msgs = {};
  for (const m of byId.values()) {
    if (m.isEvent || m.hidden) continue;
    (msgs[m.chatId] ||= []).push(m);
  }
  for (const k in msgs) msgs[k].sort((a, b) => (a.seq || 1e15) - (b.seq || 1e15) || a.createdAt - b.createdAt);
  setState({ msgs });
}
const touched = new Set();
let flushTimer = null;
function touch(rec) {
  byId.set(rec.id, rec);
  touched.add(rec.id);
  if (!flushTimer) flushTimer = setTimeout(flush, 30);
}
function flush() {
  flushTimer = null;
  const recs = [...touched].map((id) => byId.get(id)).filter(Boolean);
  touched.clear();
  putMessages(recs);
  for (const chatId of new Set(recs.map((r) => r.chatId))) rebuildChat(chatId);
}

const EVENT_TYPES = new Set(['react', 'edit', 'delete', 'vote', 'pin', 'viewed', 'listop', 'liveloc', 'capsulekey']);

function applyEvent(ev) {
  const t = byId.get(ev.p.target);
  if (!t) {
    const list = pending.get(ev.p.target) || [];
    list.push(ev);
    pending.set(ev.p.target, list);
    return;
  }
  if (t.chatId !== ev.chatId) return;
  const r = { ...t };
  switch (ev.p.t) {
    case 'react': {
      const reactions = { ...(r.reactions || {}) };
      if (ev.p.emoji) reactions[ev.senderId] = ev.p.emoji; else delete reactions[ev.senderId];
      r.reactions = reactions;
      break;
    }
    case 'edit':
      if (ev.senderId !== t.senderId) return;
      r.edited = { text: String(ev.p.text || ''), at: ev.createdAt };
      break;
    case 'delete':
      if (ev.senderId !== t.senderId) return;
      r.deleted = true;
      r.p = null;
      break;
    case 'vote':
      r.votes = { ...(r.votes || {}), [ev.senderId]: Array.isArray(ev.p.options) ? ev.p.options.slice(0, 12) : [] };
      break;
    case 'pin':
      r.pinned = ev.p.on ? ev.createdAt : 0;
      break;
    case 'viewed':
      r.viewedBy = { ...(r.viewedBy || {}), [ev.senderId]: ev.createdAt };
      if (ev.senderId === state.me.id) r.viewOnceDone = true;
      break;
    case 'listop': {
      // shared checklist: anyone in the chat can add, tick or remove items
      const items = [...(r.listItems || t.p?.items || [])];
      const done = { ...(r.listDone || {}) };
      const it = ev.p.item || {};
      if (ev.p.op === 'add' && it.id && !items.some((x) => x.id === it.id)) items.push({ id: String(it.id), text: String(it.text || '').slice(0, 200), by: ev.senderId });
      if (ev.p.op === 'toggle' && it.id) { if (ev.p.done) done[it.id] = { by: ev.senderId, at: ev.createdAt }; else delete done[it.id]; }
      if (ev.p.op === 'remove' && it.id) { const i = items.findIndex((x) => x.id === it.id); if (i >= 0) items.splice(i, 1); delete done[it.id]; }
      r.listItems = items;
      r.listDone = done;
      break;
    }
    case 'capsulekey': {
      // the key release arrived on the opening day: unseal the capsule
      if (ev.senderId !== t.senderId || t.p?.t !== 'capsule' || r.capsuleOpened) return;
      r.capsuleKey = ev.p.key;
      openCapsule(t.p.sealed, ev.p.key, `capsule|${t.id}`).then((inner) => {
        const cur = byId.get(t.id);
        if (!cur) return;
        touch({ ...cur, capsuleKey: ev.p.key, capsuleOpened: inner, capsuleOpenedAt: ev.createdAt });
        if (state.activeChat === t.chatId && document.visibilityState === 'visible') celebrate();
      }).catch((e) => console.warn('capsule open failed', e));
      break;
    }
    case 'liveloc':
      if (ev.senderId !== t.senderId) return;
      if (ev.p.stop) r.liveStopped = ev.createdAt;
      else if (Number.isFinite(ev.p.lat) && Number.isFinite(ev.p.lng)) r.liveLast = { lat: ev.p.lat, lng: ev.p.lng, acc: ev.p.acc, at: ev.createdAt };
      break;
  }
  touch(r);
}

// ---------- celebrations (birthday wishes etc.) ----------
export function celebrate() { window.dispatchEvent(new CustomEvent('kin:confetti')); }
export const isCelebration = (p) => p?.effect === 'confetti' || (p?.t === 'text' && /\b(happy birthday|joyeux anniversaire|feliz cumplea|shnorhavor|congrat)/i.test(p.text || ''));

async function senderKey(deviceId) {
  if (keyCache.has(deviceId)) return keyCache.get(deviceId);
  const d = await api(`/keys/${deviceId}`);
  keyCache.set(deviceId, d.publicKey);
  return d.publicKey;
}

async function ingest(m, { live = false } = {}) {
  const existing = byId.get(m.id);
  if (existing && existing.seq && !m.deleted) {
    if (existing.status === 'sending') touch({ ...existing, seq: m.seq, status: 'sent' });
    return;
  }
  let rec = {
    id: m.id, chatId: m.chatId, seq: m.seq, senderId: m.senderId, senderDevice: m.senderDevice, createdAt: m.createdAt,
    expiresAt: m.expiresAt, kind: m.kind, counts: m.counts, body: m.body, status: 'sent', sendAt: undefined, alert: m.alert || undefined,
    seen: m.senderId === state.me.id || !m.counts,
  };
  if (existing) rec = { ...existing, ...rec, seen: existing.seen };
  if (m.kind === 'e2e') {
    if (m.deleted && !existing) { rec.deleted = true; }
    else if (!m.deleted) {
      if (!m.envelope) rec.err = 'nokey';
      else {
        try {
          const pub = await senderKey(m.senderDevice);
          rec.p = await openPayload({ ct: m.ct, iv: m.iv, envelope: m.envelope, aad: `${m.chatId}|${m.id}`, salt: m.id }, device.privateKey, pub);
          delete rec.err;
        } catch (e) {
          console.warn('decrypt failed', m.id, e);
          rec.err = 'decrypt';
        }
      }
    }
  }
  if (rec.p && EVENT_TYPES.has(rec.p.t)) {
    rec.isEvent = true;
    touch(rec);
    applyEvent(rec);
  } else {
    touch(rec);
    const waiting = pending.get(rec.id);
    if (waiting) { pending.delete(rec.id); waiting.forEach(applyEvent); }
  }
  if (live && !rec.isEvent && rec.counts && rec.senderId !== state.me.id) notifyIncoming(rec);
  if (live && !rec.isEvent && rec.senderId !== state.me.id && state.activeChat === rec.chatId && isCelebration(rec.p) && document.visibilityState === 'visible') celebrate();
  // a message from someone ends their "typing..." right away
  if (live && rec.senderId && state.typing[rec.chatId]?.[rec.senderId]) {
    const typing = { ...state.typing, [rec.chatId]: { ...state.typing[rec.chatId] } };
    delete typing[rec.chatId][rec.senderId];
    setState({ typing });
  }
  return rec;
}

// ---------------- sync ----------------
export function sync() {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      let more = true;
      while (more) {
        const res = await api(`/sync?since=${cursor.since}&rsince=${cursor.rsince}`);
        for (const m of res.messages) { await ingest(m); cursor.since = Math.max(cursor.since, m.seq); }
        applyReceipts(res.receipts);
        for (const r of res.receipts) cursor.rsince = Math.max(cursor.rsince, r.updatedAt);
        for (const id of res.deleted) { const r = byId.get(id); if (r && !r.deleted && r.kind === 'e2e') touch({ ...r, deleted: true, p: null }); }
        more = res.more;
      }
      await kvSet('cursor', cursor);
      ackDelivered();
      if (state.activeChat) markRead(state.activeChat);
    } catch (e) {
      console.warn('sync failed', e);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

function applyReceipts(list) {
  for (const r of list) {
    const m = byId.get(r.messageId);
    if (!m) continue;
    touch({ ...m, receipts: { ...(m.receipts || {}), [r.userId]: { d: r.deliveredAt, r: r.readAt } } });
  }
}

function ackDelivered() {
  const ids = [];
  for (const m of byId.values()) if (m.counts && m.senderId !== state.me.id && !m.ackd && m.kind === 'e2e') { ids.push(m.id); touch({ ...m, ackd: true }); }
  if (ids.length) api('/receipts', { method: 'POST', body: { ids, type: 'delivered' } }).catch(() => {});
}

export function markRead(chatId) {
  const list = state.msgs[chatId] || [];
  const ids = [];
  for (const m of list) {
    if (!m.seen) { touch({ ...m, seen: true, ackd: true }); if (m.kind === 'e2e') ids.push(m.id); }
  }
  const c = state.chats[chatId];
  if (c?.state?.markedUnread) setChatState(chatId, { markedUnread: false });
  if (!ids.length) return;
  const type = state.me.privacy?.readReceipts === false ? 'delivered' : 'read';
  api('/receipts', { method: 'POST', body: { ids, type } }).catch(() => {});
}

// ---------------- socket ----------------
function onSocket(e) {
  switch (e.type) {
    case 'msg':
      ingest(e.message, { live: true }).then((rec) => {
        if (!rec) return;
        cursor.since = Math.max(cursor.since, e.message.seq);
        kvSet('cursor', cursor);
        if (rec.counts && rec.senderId !== state.me.id && !rec.isEvent) {
          if (state.activeChat === rec.chatId && document.visibilityState === 'visible') markRead(rec.chatId);
          else { touch({ ...byId.get(rec.id), ackd: true }); api('/receipts', { method: 'POST', body: { ids: [rec.id], type: 'delivered' } }).catch(() => {}); }
        }
        if (rec.kind === 'system') { chatDeviceCache.delete(rec.chatId); }
      });
      break;
    case 'receipts':
      applyReceipts(e.receipts);
      for (const r of e.receipts) cursor.rsince = Math.max(cursor.rsince, r.updatedAt);
      kvSet('cursor', cursor);
      break;
    case 'chat': {
      chatDeviceCache.delete(e.chat.id);
      const chats = { ...state.chats };
      if (e.chat.removed || !e.chat.state) {
        if (chats[e.chat.id]) chats[e.chat.id] = { ...chats[e.chat.id], left: true, state: chats[e.chat.id].state };
      } else chats[e.chat.id] = e.chat;
      setState({ chats });
      break;
    }
    case 'user':
      setUsers([e.user]);
      if (e.user.id === state.me.id) setState({ me: { ...state.me, ...e.user, privacy: state.me.privacy } });
      chatDeviceCache.clear();
      break;
    case 'devices':
      chatDeviceCache.clear();
      api('/users').then(setUsers);
      break;
    case 'typing': {
      const typing = { ...state.typing, [e.chatId]: { ...(state.typing[e.chatId] || {}) } };
      if (e.on) typing[e.chatId][e.userId] = { kind: e.kind, until: Date.now() + 6000 };
      else delete typing[e.chatId][e.userId];
      setState({ typing });
      break;
    }
    case 'status':
      loadStatuses();
      break;
    case 'scheduled': {
      const m = byId.get(e.id);
      if (!m) break;
      if (e.cancelled) touch({ ...m, hidden: true });
      else if (e.sent) touch({ ...m, status: 'sent', seq: e.seq, createdAt: e.createdAt, sendAt: undefined });
      break;
    }
    case 'call':
      callHandlers.forEach((h) => h(e));
      break;
    case 'revoked':
      logout();
      break;
  }
}
export const callHandlers = new Set();
export const sendSignal = (to, data, toDevice) => socket?.send({ type: 'call', to, toDevice, data });

let lastTyping = 0;
export function sendTyping(chatId, on = true, kind = 'typing') {
  if (on && Date.now() - lastTyping < 2500) return;
  lastTyping = on ? Date.now() : 0;
  socket?.send({ type: 'typing', chatId, on, kind });
}

// ---------------- sending ----------------
async function chatDevices(chatId, force) {
  if (!force && chatDeviceCache.has(chatId)) return chatDeviceCache.get(chatId);
  const list = await api(`/chats/${chatId}/devices`);
  chatDeviceCache.set(chatId, list);
  for (const d of list) keyCache.set(d.id, d.publicKey);
  return list;
}

export async function send(chatId, payload, { counts = true, sendAt = 0, id = randomId(), alert = false } = {}) {
  const isEvent = EVENT_TYPES.has(payload.t);
  const chat = state.chats[chatId];
  const rec = {
    id, chatId, senderId: state.me.id, senderDevice: device.deviceId, createdAt: sendAt || Date.now(), kind: 'e2e', counts: counts && !isEvent,
    p: payload, status: 'sending', seen: true, ackd: true, isEvent, sendAt: sendAt || undefined, alert: alert || undefined,
    expiresAt: chat?.disappearing ? Date.now() + chat.disappearing * 1000 : null,
  };
  touch(rec);
  // a scheduled event (like a time-capsule key) only takes effect when the server delivers it
  if (isEvent && !sendAt) applyEvent(rec);
  if (payload.effect === 'confetti' && !sendAt) celebrate();
  await deliver(rec);
  return rec;
}
export async function cancelScheduled(m) {
  await api(`/scheduled/${m.id}`, { method: 'DELETE' }).catch(() => {});
  touch({ ...m, hidden: true });
}

async function deliver(rec) {
  try {
    const { ct, iv, rawKey } = await encryptPayload(rec.p, `${rec.chatId}|${rec.id}`);
    let force = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const devices = await chatDevices(rec.chatId, force);
      const envelopes = await sealForDevices(devices, rawKey, device.privateKey, rec.id);
      try {
        const res = await api(`/chats/${rec.chatId}/messages`, { method: 'POST', body: { id: rec.id, ct, iv, envelopes, counts: rec.counts, sendAt: rec.sendAt, alert: rec.alert } });
        const cur = byId.get(rec.id) || rec;
        if (res.scheduled) { touch({ ...cur, status: 'scheduled' }); return; }
        if (cur.status === 'sent' && cur.seq) return; // already delivered via the live connection
        touch({ ...cur, status: 'sent', seq: res.seq || cur.seq, createdAt: res.createdAt || cur.createdAt, expiresAt: res.expiresAt ?? cur.expiresAt });
        return;
      } catch (e) {
        if (e.status === 409) { force = true; continue; }
        throw e;
      }
    }
    throw new Error('Could not reach all devices');
  } catch (e) {
    const cur = byId.get(rec.id) || rec;
    touch({ ...cur, status: 'failed', failReason: e.message });
    if (e.status === 403) toast(e.message);
  }
}
async function retryFailed() {
  for (const m of byId.values()) if (m.status === 'failed' || (m.status === 'sending' && Date.now() - m.createdAt > 15000)) await deliver(m);
}
export const resend = (m) => { touch({ ...m, status: 'sending' }); return deliver(m); };

export const sendText = (chatId, text, extra = {}) => send(chatId, { t: 'text', text, ...extra });
export const react = (m, emoji) => send(m.chatId, { t: 'react', target: m.id, emoji: m.reactions?.[state.me.id] === emoji ? '' : emoji });
export const editMessage = (m, text) => send(m.chatId, { t: 'edit', target: m.id, text });
export async function deleteForEveryone(m) {
  await send(m.chatId, { t: 'delete', target: m.id });
  api(`/messages/${m.id}/revoke`, { method: 'POST' }).catch(() => {});
}
export function deleteForMe(ids) {
  for (const id of ids) { const m = byId.get(id); if (m) touch({ ...m, hidden: true }); }
}
export const vote = (m, options) => send(m.chatId, { t: 'vote', target: m.id, options });
export const pinMessage = (m, on) => send(m.chatId, { t: 'pin', target: m.id, on });
export const markViewed = (m) => send(m.chatId, { t: 'viewed', target: m.id });
export function toggleStar(m) { touch({ ...m, starred: m.starred ? 0 : Date.now() }); }
export function forward(m, chatIds) {
  const p = { ...(m.edited ? { ...m.p, text: m.edited.text } : m.p), forwarded: true };
  delete p.replyTo;
  delete p.viewOnce;
  return Promise.all(chatIds.map((c) => send(c, p)));
}
export function clearChat(chatId) {
  for (const m of byId.values()) if (m.chatId === chatId) touch({ ...m, hidden: true });
}

// ---------------- chats ----------------
export async function openDirect(userId) {
  const chat = await api('/chats/direct', { method: 'POST', body: { userId } });
  setState((s) => ({ chats: { ...s.chats, [chat.id]: chat } }));
  return chat.id;
}
export async function createGroup(body) {
  const chat = await api('/chats/group', { method: 'POST', body });
  setState((s) => ({ chats: { ...s.chats, [chat.id]: chat } }));
  return chat.id;
}
export async function updateChat(chatId, body) {
  const chat = await api(`/chats/${chatId}`, { method: 'PATCH', body });
  setState((s) => ({ chats: { ...s.chats, [chat.id]: chat } }));
}
export async function setChatState(chatId, patch) {
  const c = state.chats[chatId];
  if (c) setState((s) => ({ chats: { ...s.chats, [chatId]: { ...c, state: { ...c.state, ...patch } } } }));
  await api(`/chats/${chatId}/state`, { method: 'PATCH', body: patch }).catch((e) => toast(e.message));
}
export function setDraft(chatId, text) { setState((s) => ({ drafts: { ...s.drafts, [chatId]: text } })); }
export function openChat(chatId) {
  // opening a chat with unread birthday wishes / congratulations plays the confetti
  const party = chatId && (state.msgs[chatId] || []).some((m) => !m.seen && isCelebration(m.p));
  setState({ activeChat: chatId });
  if (chatId) markRead(chatId);
  if (party) setTimeout(celebrate, 350);
}

// ---------------- live location ----------------
// Shares your position into a chat for a set time; updates are end-to-end encrypted events.
const liveWatches = new Map(); // messageId -> { watchId, timer }
// Never runs on its own: only after the person picks "share live location" and a duration.
export const LIVE_MAX_MIN = 24 * 60;
async function publishLive() {
  const list = ((await kvGet('liveShares')) || []).filter((s) => s.until > Date.now() && liveWatches.has(s.id));
  setState({ liveSharing: list });
}
export async function startLiveLocation(chatId, minutes, { sos = false } = {}) {
  minutes = Math.max(1, Math.min(LIVE_MAX_MIN, Math.round(minutes)));
  if (!navigator.geolocation) { toast('Location is not available'); return; }
  const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: sos ? 8000 : 15000, maximumAge: sos ? 60000 : 0 }))
    .catch(() => null);
  if (!pos && !sos) { toast('Allow location access to share where you are'); return; }
  const until = Date.now() + minutes * 60000;
  const c = pos?.coords || {};
  // SOS still goes out without a location fix; the alert matters more than the map
  const rec = await send(chatId, { t: 'location', live: true, until, lat: c.latitude ?? null, lng: c.longitude ?? null, acc: c.accuracy ?? null, ...(sos ? { sos: true } : {}) }, { alert: sos });
  if (!pos) return rec;
  const list = ((await kvGet('liveShares')) || []).filter((s) => s.until > Date.now());
  list.push({ id: rec.id, chatId, until });
  await kvSet('liveShares', list);
  watchLive(rec.id, chatId, until);
  publishLive();
  return rec;
}
function watchLive(id, chatId, until) {
  if (liveWatches.has(id) || until <= Date.now()) return;
  let last = 0;
  const watchId = navigator.geolocation.watchPosition((p) => {
    if (Date.now() - last < 20000) return; // at most every 20 s
    last = Date.now();
    send(chatId, { t: 'liveloc', target: id, lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy });
  }, () => {}, { enableHighAccuracy: true, maximumAge: 15000 });
  const timer = setTimeout(() => stopLiveLocation(id, chatId), until - Date.now());
  liveWatches.set(id, { watchId, timer });
}
export async function stopLiveLocation(id, chatId) {
  const w = liveWatches.get(id);
  if (w) { navigator.geolocation.clearWatch(w.watchId); clearTimeout(w.timer); liveWatches.delete(id); }
  await kvSet('liveShares', ((await kvGet('liveShares')) || []).filter((s) => s.id !== id));
  publishLive();
  await send(chatId, { t: 'liveloc', target: id, stop: true });
}
export async function stopAllLiveLocation() {
  for (const s of (await kvGet('liveShares')) || []) await stopLiveLocation(s.id, s.chatId);
}
export const isSharingLive = (id) => liveWatches.has(id);

// ---------------- time capsules ----------------
/** Seal content until `openAt`. The unlock key is a separate message the server only delivers then. */
export async function sendCapsule(chatId, inner, openAt, note = '') {
  const id = randomId();
  const { sealed, key } = await sealCapsule(inner, `capsule|${id}`);
  await send(chatId, { t: 'capsule', openAt, note: note.slice(0, 120), kind: inner.t === 'media' ? inner.media.kind : 'text', sealed }, { id });
  await send(chatId, { t: 'capsulekey', target: id, key }, { sendAt: openAt, counts: false });
}

// ---------------- SOS ----------------
/** SOS always alerts; location is only shared if the person chose a duration (minutes > 0). */
export async function sendSos(chatId, minutes = 0) {
  if (minutes > 0) return startLiveLocation(chatId, minutes, { sos: true });
  return send(chatId, { t: 'location', sos: true, live: false, until: Date.now() + 3600e3, lat: null, lng: null, acc: null }, { alert: true });
}
export async function ackSos(id) {
  const list = (await kvGet('sosAck')) || [];
  if (!list.includes(id)) await kvSet('sosAck', [...list.slice(-50), id]);
}
export const sosAcked = async () => (await kvGet('sosAck')) || [];
async function resumeLiveShares() {
  // only shares the person started themselves, and only until the end time they picked
  const list = ((await kvGet('liveShares')) || []).filter((s) => s.until > Date.now());
  await kvSet('liveShares', list);
  for (const s of list) watchLive(s.id, s.chatId, s.until);
  publishLive();
}

export async function blockUser(userId, on) {
  await api(`/blocks/${userId}`, { method: on ? 'POST' : 'DELETE' });
  setState({ blocks: on ? [...state.blocks, userId] : state.blocks.filter((b) => b !== userId) });
}

// ---------------- status / stories ----------------
export async function loadStatuses() {
  try {
    const list = await api('/statuses');
    const out = [];
    for (const s of list) {
      try {
        const pub = await senderKey(s.senderDevice);
        const p = await openPayload({ ct: s.ct, iv: s.iv, envelope: s.envelope, aad: `status|${s.id}`, salt: s.id }, device.privateKey, pub);
        out.push({ ...s, p });
      } catch { /* skip undecryptable */ }
    }
    setState({ statuses: out });
  } catch { /* offline */ }
}
export async function postStatus(payload) {
  const id = randomId();
  const { ct, iv, rawKey } = await encryptPayload(payload, `status|${id}`);
  const devices = await api('/status-audience');
  const envelopes = await sealForDevices(devices, rawKey, device.privateKey, id);
  await api('/statuses', { method: 'POST', body: { id, ct, iv, envelopes } });
  await loadStatuses();
}

// "typing..." expires if the other side goes quiet without sending "stopped"
function pruneTyping() {
  const t = Date.now();
  let changed = false;
  const typing = {};
  for (const [chatId, users] of Object.entries(state.typing)) {
    const keep = Object.fromEntries(Object.entries(users).filter(([, v]) => v.until > t));
    if (Object.keys(keep).length !== Object.keys(users).length) changed = true;
    typing[chatId] = keep;
  }
  if (changed) setState({ typing });
}

// ---------------- expiry ----------------
function purgeExpired() {
  const t = Date.now();
  const gone = [];
  for (const m of byId.values()) if (m.expiresAt && m.expiresAt < t) gone.push(m);
  if (!gone.length) return;
  for (const m of gone) byId.delete(m.id);
  deleteMessages(gone.map((m) => m.id));
  for (const c of new Set(gone.map((m) => m.chatId))) rebuildChat(c);
}

// ---------------- notifications ----------------
let audioCtx;
export function beep(freq = 880, dur = 0.08, vol = 0.04) {
  try {
    audioCtx ||= new AudioContext();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = freq;
    g.gain.value = vol;
    o.connect(g).connect(audioCtx.destination);
    o.start();
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
    o.stop(audioCtx.currentTime + dur + 0.02);
  } catch { /* no audio */ }
}
function notifyIncoming(rec) {
  const chat = state.chats[rec.chatId];
  if (!chat || chat.state?.mutedUntil > Date.now()) return;
  const visible = document.visibilityState === 'visible';
  if (visible && state.activeChat === rec.chatId) return;
  if (visible) { beep(740, 0.07); beep(988, 0.09); return; }
  // in the Android app the background service shows the notification
  if (isNative || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const sender = state.users[rec.senderId]?.displayName || 'Someone';
  const title = chat.type === 'group' ? chat.name : sender;
  const body = (chat.type === 'group' ? `${sender}: ` : '') + previewText(rec);
  navigator.serviceWorker?.ready.then((reg) => reg.showNotification(title, { body, tag: rec.chatId, data: { chatId: rec.chatId }, icon: '/icon.svg' }));
}

export function previewText(m) {
  if (!m) return '';
  if (m.deleted) return 'This message was deleted';
  if (m.kind === 'system') return systemText(m);
  if (m.err) return 'Sent before you signed in on this phone';
  const p = m.p || {};
  const text = m.edited?.text ?? p.text;
  switch (p.t) {
    case 'text': return text;
    case 'media': {
      if (p.viewOnce) return p.media.kind === 'video' ? 'View-once video' : 'View-once photo';
      const label = { image: 'Photo', video: 'Video', voice: 'Voice message', audio: 'Audio', file: p.media.name || 'Document', sticker: 'Sticker' }[p.media.kind] || 'Attachment';
      return text ? `${label} · ${text}` : label;
    }
    case 'location': return p.sos ? 'SOS emergency alert' : p.live ? 'Live location' : 'Location';
    case 'contact': return `Contact: ${p.name}`;
    case 'poll': return `Poll: ${p.question}`;
    case 'list': return `List: ${p.title}`;
    case 'capsule': return m.capsuleOpened ? `Time capsule opened` : `Time capsule · opens ${new Date(p.openAt).toLocaleDateString()}`;
    case 'call': return `${p.video ? 'Video' : 'Voice'} call${p.status === 'missed' ? ' · missed' : p.status === 'declined' ? ' · declined' : ''}`;
    case 'event': return `Event: ${p.title}`;
    default: return 'Message';
  }
}
const nameOf = (id) => (id === state.me?.id ? 'You' : state.users[id]?.displayName || 'Someone');
const DIS = { 0: 'off', 86400: '24 hours', 604800: '7 days', 7776000: '90 days' };
export function systemText(m) {
  const b = m.body || {};
  const who = nameOf(m.senderId);
  const list = (ids) => (ids || []).map(nameOf).join(', ');
  switch (b.t) {
    case 'created': return `${who} created the group "${b.name}"`;
    case 'joined': return `${who} joined Klei with ${b.by === state.me?.id ? 'your' : `${nameOf(b.by)}'s`} invite`;
    case 'added': return `${who} added ${list(b.users)}`;
    case 'removed': return `${who} removed ${list(b.users)}`;
    case 'left': return `${who} left`;
    case 'renamed': return `${who} renamed the group to "${b.name}"`;
    case 'description': return `${who} changed the group description`;
    case 'avatar': return `${who} changed the group photo`;
    case 'promoted': return `${who} made ${list(b.users)} an admin`;
    case 'demoted': return `${who} removed ${list(b.users)} as admin`;
    case 'onlyAdmins': return b.on ? `${who} changed this group so only admins can send messages` : `${who} changed this group so all members can send messages`;
    case 'disappearing': return b.seconds ? `${who} turned on disappearing messages (${DIS[b.seconds]})` : `${who} turned off disappearing messages`;
    default: return '';
  }
}

// ---------------- search ----------------
export function searchMessages(q, chatId) {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const out = [];
  for (const m of byId.values()) {
    if (m.isEvent || m.hidden || m.deleted || !m.p) continue;
    if (chatId && m.chatId !== chatId) continue;
    const text = (m.edited?.text ?? m.p.text ?? m.p.question ?? m.p.title ?? m.p.media?.name ?? '').toLowerCase();
    if (text.includes(needle)) out.push(m);
  }
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, 200);
}
export const starredMessages = () => [...byId.values()].filter((m) => m.starred && !m.hidden).sort((a, b) => b.starred - a.starred);
export const getMessage = (id) => byId.get(id);

// ---------------- push ----------------
async function setupPush() {
  // The Android app shows notifications natively; web push is only for browsers.
  if (isNative || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.chatId) openChat(e.data.chatId); });
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') await subscribePush(reg);
  } catch (e) { console.warn('sw', e); }
}
export async function enableNotifications() {
  if (isNative) {
    const st = await requestNativeNotifications();
    if (st !== 'granted') { toast('Notifications are off. Turn them on in Android Settings > Apps > Klei.'); return false; }
    toast('Notifications on');
    return true;
  }
  if (typeof Notification === 'undefined') { toast('This browser does not support notifications'); return false; }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('Notifications are blocked in this browser'); return false; }
  const reg = await navigator.serviceWorker.ready;
  await subscribePush(reg);
  toast('Notifications on');
  return true;
}
async function subscribePush(reg) {
  if (!reg.pushManager || !state.bootstrap?.vapidKey) return;
  const key = state.bootstrap.vapidKey;
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((key.length + 3) % 4)), (c) => c.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw }));
  await api('/push/subscribe', { method: 'POST', body: sub.toJSON() });
}
