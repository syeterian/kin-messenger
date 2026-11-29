import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import webpush from 'web-push';
import { db, DATA_DIR, BLOB_DIR, get, all, run, tx } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.API_PORT || process.env.KIN_PORT || 5322);
const PROD = process.env.NODE_ENV === 'production';
const COOKIE = 'kin_session';
const MAX_BLOB = 100 * 1024 * 1024;
const EDIT_DAYS_SESSION = 90 * 24 * 3600 * 1000;

// ---------- helpers ----------
const now = () => Date.now();
const newId = (n = 16) => crypto.randomBytes(n).toString('base64url');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const SCRYPT = { N: 16384, r: 8, p: 1 };
function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}
function verifyPw(pw, stored) {
  const [, s, h] = stored.split('$');
  const calc = crypto.scryptSync(pw, Buffer.from(s, 'base64'), 64, SCRYPT);
  const want = Buffer.from(h, 'base64');
  return calc.length === want.length && crypto.timingSafeEqual(calc, want);
}
const inviteCode = () => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += abc[b[i] % abc.length];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
};
const parseCookies = (h = '') =>
  Object.fromEntries(h.split(';').map((p) => p.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const json = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const B64 = /^[A-Za-z0-9+/=_-]+$/;
const isB64 = (s, max = 1e6) => typeof s === 'string' && s.length > 0 && s.length <= max && B64.test(s);

// ---------- web push ----------
const vapidPath = path.join(DATA_DIR, 'vapid.json');
let vapid = json(fs.existsSync(vapidPath) ? fs.readFileSync(vapidPath, 'utf8') : '', null);
if (!vapid) { vapid = webpush.generateVAPIDKeys(); fs.writeFileSync(vapidPath, JSON.stringify(vapid)); }
webpush.setVapidDetails(process.env.KIN_VAPID_SUBJECT || 'mailto:admin@kin.local', vapid.publicKey, vapid.privateKey);

// ---------- serializers ----------
const privacyOf = (u) => ({ lastSeen: 'everyone', online: 'everyone', readReceipts: true, ...json(u.privacy, {}) });
function publicUser(u, viewerId) {
  const p = privacyOf(u);
  const self = u.id === viewerId;
  return {
    id: u.id, username: u.username, displayName: u.display_name, about: u.about, avatar: u.avatar,
    isAdmin: !!u.is_admin, disabled: !!u.disabled, birthday: u.birthday || null,
    lastSeen: self || p.lastSeen === 'everyone' ? u.last_seen : null,
    online: (self || p.online === 'everyone') && online.has(u.id),
    readReceipts: p.readReceipts !== false,
    devices: all('SELECT id, public_key AS publicKey FROM devices WHERE user_id = ? AND revoked = 0', u.id),
  };
}
function chatOut(c, userId) {
  const members = all('SELECT user_id AS userId, role, joined_at AS joinedAt FROM chat_members WHERE chat_id = ?', c.id);
  const me = get('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?', c.id, userId);
  return {
    id: c.id, type: c.type, name: c.name, description: c.description, avatar: c.avatar,
    createdBy: c.created_by, createdAt: c.created_at, disappearing: c.disappearing, onlyAdmins: !!c.only_admins,
    members,
    state: me ? { archived: !!me.archived, pinned: !!me.pinned, mutedUntil: me.muted_until, markedUnread: !!me.marked_unread, role: me.role } : null,
  };
}
const msgOut = (m, env) => ({
  id: m.id, seq: m.seq, chatId: m.chat_id, senderId: m.sender_id, senderDevice: m.sender_device, kind: m.kind,
  ct: m.deleted ? null : m.ct, iv: m.iv, body: m.body ? json(m.body, null) : null, counts: !!m.counts, alert: !!m.alert,
  deleted: !!m.deleted, createdAt: m.created_at, expiresAt: m.expires_at, envelope: env ?? null,
});

// ---------- realtime registry ----------
const sockets = new Map(); // userId -> Set<{ws, deviceId}>
const online = new Set();
function sendTo(userId, payload, filterFn) {
  const set = sockets.get(userId);
  if (!set) return 0;
  let n = 0;
  for (const c of set) {
    const data = typeof payload === 'function' ? payload(c) : payload;
    if (filterFn && !filterFn(c)) continue;
    if (c.ws.readyState === 1) { c.ws.send(JSON.stringify(data)); n++; }
  }
  return n;
}
const memberIds = (chatId) => all('SELECT user_id FROM chat_members WHERE chat_id = ?', chatId).map((r) => r.user_id);
const contactsOf = (userId) =>
  all(`SELECT DISTINCT b.user_id AS id FROM chat_members a JOIN chat_members b ON a.chat_id = b.chat_id WHERE a.user_id = ? AND b.user_id != ?`, userId, userId).map((r) => r.id);
function broadcastChat(chatId, extraUserIds = []) {
  const c = get('SELECT * FROM chats WHERE id = ?', chatId);
  const ids = new Set([...memberIds(chatId), ...extraUserIds]);
  for (const uid of ids) sendTo(uid, { type: 'chat', chat: c ? chatOut(c, uid) : { id: chatId, removed: true } });
}
function broadcastUser(userId) {
  const u = get('SELECT * FROM users WHERE id = ?', userId);
  if (!u) return;
  for (const uid of new Set([userId, ...contactsOf(userId), ...online])) sendTo(uid, { type: 'user', user: publicUser(u, uid) });
}

function deliverMessage(m) {
  const members = memberIds(m.chat_id);
  const envs = Object.fromEntries(all('SELECT device_id, wrapped FROM envelopes WHERE message_id = ?', m.id).map((e) => [e.device_id, e.wrapped]));
  const offline = [];
  for (const uid of members) {
    const n = sendTo(uid, (c) => ({ type: 'msg', message: msgOut(m, envs[c.deviceId]) }));
    if (!n && uid !== m.sender_id && m.counts) offline.push(uid);
  }
  // SOS alerts push to everyone (even if their app looks connected or the chat is muted)
  if (m.alert) pushNotify(m, members.filter((u) => u !== m.sender_id));
  else if (offline.length) pushNotify(m, offline);
}

async function pushNotify(m, userIds) {
  const sender = m.sender_id ? get('SELECT display_name FROM users WHERE id = ?', m.sender_id) : null;
  const chat = get('SELECT * FROM chats WHERE id = ?', m.chat_id);
  for (const uid of userIds) {
    const st = get('SELECT muted_until FROM chat_members WHERE chat_id = ? AND user_id = ?', m.chat_id, uid);
    if (!st || (st.muted_until > now() && !m.alert)) continue;
    const title = m.alert ? `SOS from ${sender?.display_name || 'family'}` : chat.type === 'group' ? chat.name : sender?.display_name || 'Klei';
    const body = m.alert ? 'Emergency alert. Open Klei to see their live location.' : chat.type === 'group' && sender ? `${sender.display_name}: new message` : 'New message';
    for (const s of all('SELECT * FROM push_subs WHERE user_id = ?', uid)) {
      webpush.sendNotification(json(s.sub), JSON.stringify({ title, body, chatId: m.chat_id, tag: m.alert ? `sos-${m.id}` : m.chat_id, sos: !!m.alert }), { TTL: m.alert ? 86400 : 3600, urgency: m.alert ? 'high' : 'normal' })
        .catch((e) => { if (e.statusCode === 404 || e.statusCode === 410) run('DELETE FROM push_subs WHERE endpoint = ?', s.endpoint); });
    }
  }
}

function systemMessage(chatId, actorId, body) {
  const c = get('SELECT disappearing FROM chats WHERE id = ?', chatId);
  const id = newId();
  const t = now();
  run(`INSERT INTO messages (id, chat_id, sender_id, kind, body, counts, created_at, expires_at) VALUES (?, ?, ?, 'system', ?, 0, ?, ?)`,
    id, chatId, actorId, JSON.stringify(body), t, c?.disappearing ? t + c.disappearing * 1000 : null);
  deliverMessage(get('SELECT * FROM messages WHERE id = ?', id));
}

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.KIN_TRUST_PROXY || 'loopback, uniquelocal');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self), display-capture=(self)');
  if (PROD) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' wss: ws:; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  }
  next();
});
app.use('/api', express.json({ limit: '2mb' }));

// rate limiting (in-memory, per IP + route bucket)
const buckets = new Map();
const limit = (name, max, windowMs) => (req, res, next) => {
  const key = `${name}:${req.ip}`;
  const b = buckets.get(key) || { n: 0, reset: now() + windowMs };
  if (now() > b.reset) { b.n = 0; b.reset = now() + windowMs; }
  b.n++;
  buckets.set(key, b);
  if (b.n > max) return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
  next();
};

function sessionFrom(cookieHeader) {
  const token = parseCookies(cookieHeader)[COOKIE];
  if (!token) return null;
  const s = get(`SELECT s.*, u.disabled, d.revoked FROM sessions s JOIN users u ON u.id = s.user_id JOIN devices d ON d.id = s.device_id WHERE s.token_hash = ?`, sha(token));
  if (!s || s.disabled || s.revoked || now() - s.last_used > EDIT_DAYS_SESSION) return null;
  if (now() - s.last_used > 60_000) run('UPDATE sessions SET last_used = ? WHERE token_hash = ?', now(), s.token_hash);
  return s;
}
const auth = (req, res, next) => {
  const s = sessionFrom(req.headers.cookie);
  if (!s) return res.status(401).json({ error: 'Not signed in' });
  req.userId = s.user_id;
  req.deviceId = s.device_id;
  req.tokenHash = s.token_hash;
  next();
};
const adminOnly = (req, res, next) => {
  if (!get('SELECT is_admin FROM users WHERE id = ?', req.userId)?.is_admin) return res.status(403).json({ error: 'Admins only' });
  next();
};
const wrap = (fn) => (req, res, next) => {
  try {
    const r = fn(req, res);
    if (r && typeof r.then === 'function') r.catch(next);
  } catch (e) { next(e); }
};

function startSession(res, req, userId, device) {
  if (!device || !isB64(device.publicKey, 400)) fail(400, 'Missing device key');
  let deviceId = device.id;
  const existing = deviceId && get('SELECT * FROM devices WHERE id = ?', deviceId);
  if (existing && existing.user_id === userId && !existing.revoked && existing.public_key === device.publicKey) {
    // same browser, same key: reuse
  } else {
    deviceId = newId(12);
    run('INSERT INTO devices (id, user_id, public_key, name, created_at) VALUES (?, ?, ?, ?, ?)',
      deviceId, userId, device.publicKey, String(device.name || 'Browser').slice(0, 60), now());
  }
  const token = newId(32);
  run('INSERT INTO sessions (token_hash, user_id, device_id, created_at, last_used, agent) VALUES (?, ?, ?, ?, ?, ?)',
    sha(token), userId, deviceId, now(), now(), String(req.headers['user-agent'] || '').slice(0, 200));
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: PROD, maxAge: EDIT_DAYS_SESSION, path: '/' });
  return deviceId;
}

function getOrCreateDirect(a, b) {
  const key = [a, b].sort().join(':');
  let c = get('SELECT * FROM chats WHERE direct_key = ?', key);
  if (c) return { chat: c, created: false };
  const id = newId();
  const t = now();
  tx(() => {
    run(`INSERT INTO chats (id, type, created_by, created_at, direct_key) VALUES (?, 'direct', ?, ?, ?)`, id, a, t, key);
    run('INSERT INTO chat_members (chat_id, user_id, joined_at) VALUES (?, ?, ?)', id, a, t);
    if (a !== b) run('INSERT INTO chat_members (chat_id, user_id, joined_at) VALUES (?, ?, ?)', id, b, t);
  });
  return { chat: get('SELECT * FROM chats WHERE id = ?', id), created: true };
}

const USERNAME = /^[a-z0-9_.]{3,24}$/i;

// --- public ---
app.get('/api/bootstrap', (req, res) => {
  res.json({ needsSetup: get('SELECT COUNT(*) AS n FROM users').n === 0, vapidKey: vapid.publicKey });
});
app.get('/api/invites/:code/check', limit('invite', 30, 15 * 60_000), (req, res) => {
  const i = get('SELECT i.*, u.display_name FROM invites i JOIN users u ON u.id = i.created_by WHERE code = ?', String(req.params.code).toUpperCase());
  if (!i || i.used_by || i.expires_at < now()) return res.status(404).json({ error: 'This invite is invalid or has expired.' });
  res.json({ from: i.display_name });
});

app.post('/api/auth/register', limit('register', 10, 15 * 60_000), wrap((req, res) => {
  const { username, password, displayName, invite, device } = req.body || {};
  if (!USERNAME.test(username || '')) fail(400, 'Username: 3-24 letters, numbers, dots or underscores.');
  if (typeof password !== 'string' || password.length < 8) fail(400, 'Password must be at least 8 characters.');
  const name = String(displayName || username).trim().slice(0, 40);
  const first = get('SELECT COUNT(*) AS n FROM users').n === 0;
  let inv = null;
  if (!first) {
    inv = get('SELECT * FROM invites WHERE code = ?', String(invite || '').toUpperCase().trim());
    if (!inv || inv.used_by || inv.expires_at < now()) fail(403, 'Klei is invite-only. Ask a family member for an invite code.');
  }
  if (get('SELECT id FROM users WHERE username = ?', username)) fail(409, 'That username is taken.');
  const id = newId();
  let deviceId;
  tx(() => {
    run('INSERT INTO users (id, username, display_name, pass_hash, is_admin, invited_by, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, username, name, hashPw(password), first ? 1 : 0, inv?.created_by, now(), now());
    if (inv) run('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?', id, now(), inv.code);
    deviceId = startSession(res, req, id, device);
  });
  if (inv) {
    const { chat } = getOrCreateDirect(inv.created_by, id);
    systemMessage(chat.id, id, { t: 'joined', by: inv.created_by });
    broadcastChat(chat.id);
    broadcastUser(id);
  }
  res.json({ userId: id, deviceId });
}));

app.post('/api/auth/login', limit('login', 10, 15 * 60_000), wrap((req, res) => {
  const { username, password, device } = req.body || {};
  const u = get('SELECT * FROM users WHERE username = ?', String(username || ''));
  // constant-ish time: always run scrypt
  const ok = u ? verifyPw(String(password || ''), u.pass_hash) : (hashPw('x'), false);
  if (!ok || u.disabled) fail(401, 'Wrong username or password.');
  const deviceId = startSession(res, req, u.id, device);
  for (const cid of contactsOf(u.id).concat(u.id)) sendTo(cid, { type: 'devices', userId: u.id });
  res.json({ userId: u.id, deviceId });
}));

app.post('/api/auth/logout', auth, (req, res) => {
  run('UPDATE devices SET revoked = 1 WHERE id = ?', req.deviceId);
  run('DELETE FROM sessions WHERE device_id = ?', req.deviceId);
  run('DELETE FROM push_subs WHERE device_id = ?', req.deviceId);
  res.clearCookie(COOKIE, { path: '/' });
  broadcastUser(req.userId);
  res.json({ ok: true });
});

// --- me ---
app.get('/api/me', auth, (req, res) => {
  const u = get('SELECT * FROM users WHERE id = ?', req.userId);
  res.json({ ...publicUser(u, u.id), privacy: privacyOf(u), deviceId: req.deviceId });
});
app.patch('/api/me', auth, wrap((req, res) => {
  const { displayName, about, avatar, privacy, birthday } = req.body || {};
  const u = get('SELECT * FROM users WHERE id = ?', req.userId);
  const p = privacy ? { ...privacyOf(u), ...privacy } : privacyOf(u);
  if (avatar && !get('SELECT id FROM blobs WHERE id = ? AND public = 1', avatar)) fail(400, 'Bad avatar');
  // birthday is month-day only ("MM-DD"); no year is stored
  if (birthday !== undefined) {
    if (birthday && !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(birthday)) fail(400, 'Birthday must be MM-DD');
    run('UPDATE users SET birthday = ? WHERE id = ?', birthday || null, req.userId);
  }
  run('UPDATE users SET display_name = ?, about = ?, avatar = ?, privacy = ? WHERE id = ?',
    displayName != null ? String(displayName).trim().slice(0, 40) || u.display_name : u.display_name,
    about != null ? String(about).slice(0, 140) : u.about,
    avatar !== undefined ? avatar : u.avatar,
    JSON.stringify({ lastSeen: p.lastSeen === 'nobody' ? 'nobody' : 'everyone', online: p.online === 'nobody' ? 'nobody' : 'everyone', readReceipts: p.readReceipts !== false }),
    req.userId);
  broadcastUser(req.userId);
  res.json({ ok: true });
}));
app.post('/api/me/password', auth, limit('pw', 10, 15 * 60_000), wrap((req, res) => {
  const { current, next } = req.body || {};
  const u = get('SELECT * FROM users WHERE id = ?', req.userId);
  if (!verifyPw(String(current || ''), u.pass_hash)) fail(403, 'Current password is wrong.');
  if (typeof next !== 'string' || next.length < 8) fail(400, 'New password must be at least 8 characters.');
  run('UPDATE users SET pass_hash = ? WHERE id = ?', hashPw(next), req.userId);
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', req.userId, req.tokenHash);
  res.json({ ok: true });
}));
app.get('/api/devices', auth, (req, res) => {
  res.json(all(`SELECT d.id, d.name, d.created_at AS createdAt, MAX(s.last_used) AS lastUsed, MAX(s.agent) AS agent
    FROM devices d LEFT JOIN sessions s ON s.device_id = d.id WHERE d.user_id = ? AND d.revoked = 0 GROUP BY d.id ORDER BY lastUsed DESC`, req.userId)
    .map((d) => ({ ...d, current: d.id === req.deviceId })));
});
app.delete('/api/devices/:id', auth, (req, res) => {
  run('UPDATE devices SET revoked = 1 WHERE id = ? AND user_id = ?', req.params.id, req.userId);
  run('DELETE FROM sessions WHERE device_id = ? AND user_id = ?', req.params.id, req.userId);
  sendTo(req.userId, { type: 'revoked' }, (c) => c.deviceId === req.params.id);
  broadcastUser(req.userId);
  res.json({ ok: true });
});

// public key of any device (including revoked ones, so old messages still decrypt)
app.get('/api/keys/:deviceId', auth, (req, res) => {
  const d = get('SELECT id, user_id AS userId, public_key AS publicKey, revoked FROM devices WHERE id = ?', req.params.deviceId);
  if (!d) return res.status(404).json({ error: 'Unknown device' });
  res.json(d);
});

// --- people ---
app.get('/api/users', auth, (req, res) => {
  res.json(all('SELECT * FROM users WHERE disabled = 0 ORDER BY display_name').map((u) => publicUser(u, req.userId)));
});
app.get('/api/blocks', auth, (req, res) => res.json(all('SELECT blocked_id FROM blocks WHERE user_id = ?', req.userId).map((r) => r.blocked_id)));
app.post('/api/blocks/:uid', auth, (req, res) => { run('INSERT OR IGNORE INTO blocks VALUES (?, ?)', req.userId, req.params.uid); res.json({ ok: true }); });
app.delete('/api/blocks/:uid', auth, (req, res) => { run('DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?', req.userId, req.params.uid); res.json({ ok: true }); });

// --- invites ---
app.post('/api/invites', auth, limit('mkinvite', 30, 60 * 60_000), (req, res) => {
  const code = inviteCode();
  const days = Math.min(Math.max(Number(req.body?.days) || 7, 1), 30);
  run('INSERT INTO invites (code, created_by, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    code, req.userId, String(req.body?.note || '').slice(0, 60), now(), now() + days * 86400_000);
  res.json({ code });
});
app.get('/api/invites', auth, (req, res) => {
  const isAdmin = get('SELECT is_admin FROM users WHERE id = ?', req.userId).is_admin;
  res.json(all(`SELECT i.code, i.note, i.created_at AS createdAt, i.expires_at AS expiresAt, i.used_at AS usedAt, i.created_by AS createdBy, u.display_name AS usedByName
    FROM invites i LEFT JOIN users u ON u.id = i.used_by WHERE ? OR i.created_by = ? ORDER BY i.created_at DESC LIMIT 100`, isAdmin, req.userId));
});
app.delete('/api/invites/:code', auth, (req, res) => {
  run('DELETE FROM invites WHERE code = ? AND used_by IS NULL AND (created_by = ? OR ?)', req.params.code, req.userId,
    get('SELECT is_admin FROM users WHERE id = ?', req.userId).is_admin);
  res.json({ ok: true });
});

// --- admin ---
app.post('/api/admin/users/:id', auth, adminOnly, (req, res) => {
  const { disabled, isAdmin } = req.body || {};
  if (req.params.id === req.userId) return res.status(400).json({ error: 'You cannot change your own admin status.' });
  if (disabled !== undefined) {
    run('UPDATE users SET disabled = ? WHERE id = ?', !!disabled, req.params.id);
    if (disabled) {
      run('DELETE FROM sessions WHERE user_id = ?', req.params.id);
      sendTo(req.params.id, { type: 'revoked' });
    }
  }
  if (isAdmin !== undefined) run('UPDATE users SET is_admin = ? WHERE id = ?', !!isAdmin, req.params.id);
  broadcastUser(req.params.id);
  res.json({ ok: true });
});

// --- chats ---
function requireMember(chatId, userId) {
  const m = get('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?', chatId, userId);
  if (!m) fail(404, 'Chat not found');
  return m;
}
app.get('/api/chats', auth, (req, res) => {
  res.json(all('SELECT c.* FROM chats c JOIN chat_members m ON m.chat_id = c.id WHERE m.user_id = ?', req.userId).map((c) => chatOut(c, req.userId)));
});
app.post('/api/chats/direct', auth, wrap((req, res) => {
  const other = get('SELECT id FROM users WHERE id = ? AND disabled = 0', req.body?.userId);
  if (!other) fail(404, 'User not found');
  const { chat, created } = getOrCreateDirect(req.userId, other.id);
  if (created) broadcastChat(chat.id);
  res.json(chatOut(chat, req.userId));
}));
app.post('/api/chats/group', auth, wrap((req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) fail(400, 'Group needs a name');
  const ids = [...new Set((req.body?.members || []).filter((x) => typeof x === 'string'))].filter((x) => x !== req.userId);
  if (ids.length > 256) fail(400, 'Too many members');
  const id = newId();
  const t = now();
  tx(() => {
    run(`INSERT INTO chats (id, type, name, description, avatar, created_by, created_at) VALUES (?, 'group', ?, ?, ?, ?, ?)`,
      id, name, String(req.body?.description || '').slice(0, 500), req.body?.avatar || null, req.userId, t);
    run(`INSERT INTO chat_members (chat_id, user_id, role, joined_at) VALUES (?, ?, 'admin', ?)`, id, req.userId, t);
    for (const uid of ids) if (get('SELECT id FROM users WHERE id = ? AND disabled = 0', uid)) run('INSERT INTO chat_members (chat_id, user_id, joined_at) VALUES (?, ?, ?)', id, uid, t);
  });
  systemMessage(id, req.userId, { t: 'created', name });
  broadcastChat(id);
  res.json(chatOut(get('SELECT * FROM chats WHERE id = ?', id), req.userId));
}));
app.patch('/api/chats/:id', auth, wrap((req, res) => {
  const me = requireMember(req.params.id, req.userId);
  const c = get('SELECT * FROM chats WHERE id = ?', req.params.id);
  const b = req.body || {};
  const isAdmin = me.role === 'admin';
  if (c.type === 'group' && !isAdmin && (b.onlyAdmins !== undefined || (c.only_admins && (b.name || b.description !== undefined || b.avatar !== undefined))))
    fail(403, 'Only group admins can change this.');
  const changes = [];
  if (c.type === 'group' && b.name && b.name !== c.name) { run('UPDATE chats SET name = ? WHERE id = ?', String(b.name).slice(0, 60), c.id); changes.push({ t: 'renamed', name: String(b.name).slice(0, 60) }); }
  if (c.type === 'group' && b.description !== undefined) { run('UPDATE chats SET description = ? WHERE id = ?', String(b.description).slice(0, 500), c.id); changes.push({ t: 'description' }); }
  if (c.type === 'group' && b.avatar !== undefined) { run('UPDATE chats SET avatar = ? WHERE id = ?', b.avatar, c.id); changes.push({ t: 'avatar' }); }
  if (b.disappearing !== undefined) {
    const v = [0, 86400, 604800, 7776000].includes(Number(b.disappearing)) ? Number(b.disappearing) : 0;
    if (c.type === 'group' && !isAdmin && c.only_admins) fail(403, 'Only group admins can change this.');
    run('UPDATE chats SET disappearing = ? WHERE id = ?', v, c.id);
    changes.push({ t: 'disappearing', seconds: v });
  }
  if (c.type === 'group' && b.onlyAdmins !== undefined) { run('UPDATE chats SET only_admins = ? WHERE id = ?', !!b.onlyAdmins, c.id); changes.push({ t: 'onlyAdmins', on: !!b.onlyAdmins }); }
  for (const ch of changes) systemMessage(c.id, req.userId, ch);
  broadcastChat(c.id);
  res.json(chatOut(get('SELECT * FROM chats WHERE id = ?', c.id), req.userId));
}));
app.patch('/api/chats/:id/state', auth, wrap((req, res) => {
  requireMember(req.params.id, req.userId);
  const b = req.body || {};
  const cur = get('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?', req.params.id, req.userId);
  run('UPDATE chat_members SET archived = ?, pinned = ?, muted_until = ?, marked_unread = ? WHERE chat_id = ? AND user_id = ?',
    b.archived ?? !!cur.archived, b.pinned ?? !!cur.pinned, Number(b.mutedUntil ?? cur.muted_until) || 0, b.markedUnread ?? !!cur.marked_unread,
    req.params.id, req.userId);
  sendTo(req.userId, { type: 'chat', chat: chatOut(get('SELECT * FROM chats WHERE id = ?', req.params.id), req.userId) });
  res.json({ ok: true });
}));
app.post('/api/chats/:id/members', auth, wrap((req, res) => {
  const me = requireMember(req.params.id, req.userId);
  const c = get('SELECT * FROM chats WHERE id = ?', req.params.id);
  if (c.type !== 'group' || me.role !== 'admin') fail(403, 'Only group admins can add people.');
  const added = [];
  for (const uid of req.body?.userIds || []) {
    if (!get('SELECT id FROM users WHERE id = ? AND disabled = 0', uid)) continue;
    const r = run('INSERT OR IGNORE INTO chat_members (chat_id, user_id, joined_at) VALUES (?, ?, ?)', c.id, uid, now());
    if (r.changes) added.push(uid);
  }
  if (added.length) systemMessage(c.id, req.userId, { t: 'added', users: added });
  broadcastChat(c.id);
  res.json({ ok: true });
}));
app.delete('/api/chats/:id/members/:uid', auth, wrap((req, res) => {
  const me = requireMember(req.params.id, req.userId);
  const c = get('SELECT * FROM chats WHERE id = ?', req.params.id);
  if (c.type !== 'group') fail(400, 'Not a group');
  const self = req.params.uid === req.userId;
  if (!self && me.role !== 'admin') fail(403, 'Only group admins can remove people.');
  systemMessage(c.id, req.userId, self ? { t: 'left' } : { t: 'removed', users: [req.params.uid] });
  run('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?', c.id, req.params.uid);
  // keep the group alive: promote someone if no admins remain
  if (!get(`SELECT 1 FROM chat_members WHERE chat_id = ? AND role = 'admin'`, c.id)) {
    const next = get('SELECT user_id FROM chat_members WHERE chat_id = ? ORDER BY joined_at LIMIT 1', c.id);
    if (next) run(`UPDATE chat_members SET role = 'admin' WHERE chat_id = ? AND user_id = ?`, c.id, next.user_id);
  }
  broadcastChat(c.id, [req.params.uid]);
  res.json({ ok: true });
}));
app.post('/api/chats/:id/admins/:uid', auth, wrap((req, res) => {
  const me = requireMember(req.params.id, req.userId);
  if (me.role !== 'admin') fail(403, 'Only group admins can do this.');
  requireMember(req.params.id, req.params.uid);
  run('UPDATE chat_members SET role = ? WHERE chat_id = ? AND user_id = ?', req.body?.admin ? 'admin' : 'member', req.params.id, req.params.uid);
  systemMessage(req.params.id, req.userId, { t: req.body?.admin ? 'promoted' : 'demoted', users: [req.params.uid] });
  broadcastChat(req.params.id);
  res.json({ ok: true });
}));
app.get('/api/chats/:id/devices', auth, wrap((req, res) => {
  requireMember(req.params.id, req.userId);
  res.json(all(`SELECT d.id, d.user_id AS userId, d.public_key AS publicKey FROM devices d JOIN chat_members m ON m.user_id = d.user_id
    JOIN users u ON u.id = d.user_id WHERE m.chat_id = ? AND d.revoked = 0 AND u.disabled = 0`, req.params.id));
}));

// --- messages ---
app.post('/api/chats/:id/messages', auth, limit('send', 600, 60_000), wrap((req, res) => {
  const me = requireMember(req.params.id, req.userId);
  const c = get('SELECT * FROM chats WHERE id = ?', req.params.id);
  const { id, ct, iv, envelopes, counts = true, expiresIn } = req.body || {};
  if (!isB64(id, 40) || !isB64(ct, 1.5e6) || !isB64(iv, 40) || typeof envelopes !== 'object') fail(400, 'Malformed message');
  if (c.type === 'group' && c.only_admins && counts && me.role !== 'admin') fail(403, 'Only admins can send messages to this group.');
  if (c.type === 'direct') {
    const other = memberIds(c.id).find((u) => u !== req.userId);
    if (other && get('SELECT 1 FROM blocks WHERE user_id = ? AND blocked_id = ?', other, req.userId)) fail(403, 'Message not delivered.');
    if (other && get('SELECT 1 FROM blocks WHERE user_id = ? AND blocked_id = ?', req.userId, other)) fail(403, 'Unblock this contact to send a message.');
  }
  // every active device in the chat must get a key, otherwise the client's device list is stale
  const devices = all(`SELECT d.id FROM devices d JOIN chat_members m ON m.user_id = d.user_id JOIN users u ON u.id = d.user_id
    WHERE m.chat_id = ? AND d.revoked = 0 AND u.disabled = 0`, c.id).map((d) => d.id);
  const missing = devices.filter((d) => !isB64(envelopes[d], 400));
  if (missing.length) return res.status(409).json({ error: 'stale-devices', missing });
  if (get('SELECT 1 FROM messages WHERE id = ?', id) || get('SELECT 1 FROM scheduled WHERE id = ?', id)) return res.json({ ok: true, duplicate: true });
  // "Send later": keep the (already encrypted) message until its time
  const sendAt = Number(req.body.sendAt) || 0;
  if (sendAt > now() + 20_000) {
    if (sendAt > now() + 25 * 366 * 86400_000) fail(400, 'Pick a time within 25 years.');
    run('INSERT INTO scheduled (id, chat_id, sender_id, sender_device, body, send_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, c.id, req.userId, req.deviceId, JSON.stringify({ ct, iv, envelopes, counts: !!counts, expiresIn }), sendAt, now());
    return res.json({ ok: true, scheduled: true, sendAt });
  }
  const m = insertMessage(c, req.userId, req.deviceId, { id, ct, iv, envelopes, counts, expiresIn, alert: !!req.body.alert });
  res.json({ ok: true, seq: m.seq, createdAt: m.created_at, expiresAt: m.expires_at });
}));

function insertMessage(c, senderId, senderDevice, { id, ct, iv, envelopes, counts, expiresIn, alert = false }) {
  const devices = all(`SELECT d.id FROM devices d JOIN chat_members m ON m.user_id = d.user_id JOIN users u ON u.id = d.user_id
    WHERE m.chat_id = ? AND d.revoked = 0 AND u.disabled = 0`, c.id).map((d) => d.id);
  const t = now();
  const ttl = c.disappearing || (Number(expiresIn) > 0 ? Math.min(Number(expiresIn), 7776000) : 0);
  tx(() => {
    run(`INSERT INTO messages (id, chat_id, sender_id, sender_device, ct, iv, counts, created_at, expires_at, alert) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, c.id, senderId, senderDevice, ct, iv, !!counts, t, ttl ? t + ttl * 1000 : null, !!alert);
    for (const d of devices) if (isB64(envelopes[d], 400)) run('INSERT INTO envelopes (message_id, device_id, wrapped) VALUES (?, ?, ?)', id, d, envelopes[d]);
    if (counts) {
      for (const uid of memberIds(c.id)) if (uid !== senderId) run('INSERT INTO receipts (message_id, user_id, updated_at) VALUES (?, ?, ?)', id, uid, t);
      run('UPDATE chat_members SET archived = CASE WHEN muted_until > ? THEN archived ELSE 0 END WHERE chat_id = ? AND user_id != ?', t, c.id, senderId);
    }
  });
  const m = get('SELECT * FROM messages WHERE id = ?', id);
  deliverMessage(m);
  return m;
}

// Send-later queue: list and cancel your own scheduled messages; deliver when due.
app.get('/api/scheduled', auth, (req, res) => {
  res.json(all('SELECT id, chat_id AS chatId, send_at AS sendAt, created_at AS createdAt FROM scheduled WHERE sender_id = ? ORDER BY send_at', req.userId));
});
app.delete('/api/scheduled/:id', auth, (req, res) => {
  const r = run('DELETE FROM scheduled WHERE id = ? AND sender_id = ?', req.params.id, req.userId);
  if (r.changes) sendTo(req.userId, { type: 'scheduled', id: req.params.id, cancelled: true });
  res.json({ ok: true });
});
function deliverScheduled() {
  for (const s of all('SELECT * FROM scheduled WHERE send_at <= ? ORDER BY send_at LIMIT 50', now())) {
    run('DELETE FROM scheduled WHERE id = ?', s.id);
    const c = get('SELECT * FROM chats WHERE id = ?', s.chat_id);
    if (!c || !get('SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?', c.id, s.sender_id)) continue;
    try {
      const m = insertMessage(c, s.sender_id, s.sender_device, { id: s.id, ...json(s.body, {}) });
      sendTo(s.sender_id, { type: 'scheduled', id: s.id, sent: true, seq: m.seq, createdAt: m.created_at });
    } catch (e) { console.error('scheduled send failed', e); }
  }
}
setInterval(deliverScheduled, 10_000).unref();
app.post('/api/messages/:id/revoke', auth, wrap((req, res) => {
  const m = get('SELECT * FROM messages WHERE id = ?', req.params.id);
  if (!m || m.sender_id !== req.userId) fail(404, 'Message not found');
  run('UPDATE messages SET deleted = 1, ct = NULL WHERE id = ?', m.id);
  run('DELETE FROM envelopes WHERE message_id = ?', m.id);
  res.json({ ok: true });
}));
app.get('/api/sync', auth, (req, res) => {
  const since = Number(req.query.since) || 0;
  const rsince = Number(req.query.rsince) || 0;
  const rows = all(`SELECT m.*, e.wrapped FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
    LEFT JOIN envelopes e ON e.message_id = m.id AND e.device_id = ?
    WHERE m.seq > ? AND m.created_at >= cm.joined_at - 1000 ORDER BY m.seq LIMIT 2000`, req.userId, req.deviceId, since);
  const receipts = all(`SELECT r.message_id AS messageId, r.user_id AS userId, r.delivered_at AS deliveredAt, r.read_at AS readAt, r.updated_at AS updatedAt
    FROM receipts r JOIN messages m ON m.id = r.message_id WHERE m.sender_id = ? AND r.updated_at > ? ORDER BY r.updated_at LIMIT 5000`, req.userId, rsince);
  const deleted = since ? all(`SELECT m.id FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ? WHERE m.deleted = 1 AND m.seq <= ?`, req.userId, since).map((r) => r.id) : [];
  res.json({ messages: rows.map((m) => msgOut(m, m.wrapped)), receipts, deleted, more: rows.length === 2000, now: now() });
});
app.post('/api/receipts', auth, wrap((req, res) => {
  const { ids, type } = req.body || {};
  if (!Array.isArray(ids) || !['delivered', 'read'].includes(type)) fail(400, 'Bad receipt');
  const t = now();
  const bySender = new Map();
  for (const id of ids.slice(0, 1000)) {
    const r = get('SELECT r.*, m.sender_id, m.chat_id FROM receipts r JOIN messages m ON m.id = r.message_id WHERE r.message_id = ? AND r.user_id = ?', id, req.userId);
    if (!r) continue;
    if (type === 'read' && r.read_at) continue;
    if (type === 'delivered' && r.delivered_at) continue;
    if (type === 'read') run('UPDATE receipts SET read_at = ?, delivered_at = COALESCE(delivered_at, ?), updated_at = ? WHERE message_id = ? AND user_id = ?', t, t, t, id, req.userId);
    else run('UPDATE receipts SET delivered_at = ?, updated_at = ? WHERE message_id = ? AND user_id = ?', t, t, id, req.userId);
    const list = bySender.get(r.sender_id) || [];
    list.push({ messageId: id, userId: req.userId, deliveredAt: r.delivered_at || t, readAt: type === 'read' ? t : r.read_at, updatedAt: t });
    bySender.set(r.sender_id, list);
  }
  for (const [sid, list] of bySender) sendTo(sid, { type: 'receipts', receipts: list });
  res.json({ ok: true });
}));

// --- blobs (ciphertext for media; plain for public avatars) ---
app.post('/api/blobs', auth, limit('blob', 300, 60 * 60_000), express.raw({ type: '*/*', limit: MAX_BLOB }), wrap((req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) fail(400, 'Empty upload');
  const pub = req.query.public === '1';
  const mime = pub ? String(req.headers['content-type'] || '') : 'application/octet-stream';
  if (pub && !/^image\/(png|jpeg|webp)$/.test(mime)) fail(400, 'Avatars must be PNG, JPEG or WebP');
  if (pub && req.body.length > 2 * 1024 * 1024) fail(400, 'Avatar too large');
  const id = newId(18);
  fs.writeFileSync(path.join(BLOB_DIR, id), req.body);
  run('INSERT INTO blobs (id, owner, size, mime, public, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, req.userId, req.body.length, mime, pub, now());
  res.json({ id });
}));
app.get('/api/blobs/:id', auth, (req, res) => {
  const b = get('SELECT * FROM blobs WHERE id = ?', req.params.id);
  if (!b) return res.status(404).end();
  res.setHeader('Content-Type', b.mime || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.sendFile(path.join(BLOB_DIR, b.id));
});

// --- status (stories) ---
app.post('/api/statuses', auth, wrap((req, res) => {
  const { id, ct, iv, envelopes } = req.body || {};
  if (!isB64(id, 40) || !isB64(ct, 1.5e6) || !isB64(iv, 40) || typeof envelopes !== 'object') fail(400, 'Malformed status');
  const t = now();
  tx(() => {
    run('INSERT INTO statuses (id, user_id, sender_device, ct, iv, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, req.userId, req.deviceId, ct, iv, t, t + 86400_000);
    for (const [d, w] of Object.entries(envelopes)) if (isB64(w, 400)) run('INSERT INTO status_envelopes VALUES (?, ?, ?)', id, d, w);
  });
  for (const uid of [req.userId, ...contactsOf(req.userId)]) sendTo(uid, { type: 'status' });
  res.json({ ok: true });
}));
app.get('/api/statuses', auth, (req, res) => {
  const rows = all(`SELECT s.*, e.wrapped, (SELECT 1 FROM status_views v WHERE v.status_id = s.id AND v.user_id = ?) AS seen,
    (SELECT COUNT(*) FROM status_views v WHERE v.status_id = s.id) AS views
    FROM statuses s JOIN status_envelopes e ON e.status_id = s.id AND e.device_id = ? WHERE s.expires_at > ? ORDER BY s.created_at`, req.userId, req.deviceId, now());
  res.json(rows.map((s) => ({ id: s.id, userId: s.user_id, senderDevice: s.sender_device, ct: s.ct, iv: s.iv, envelope: s.wrapped,
    createdAt: s.created_at, expiresAt: s.expires_at, seen: !!s.seen, views: s.user_id === req.userId ? s.views : undefined })));
});
app.post('/api/statuses/:id/view', auth, (req, res) => {
  const s = get('SELECT user_id FROM statuses WHERE id = ?', req.params.id);
  if (s && s.user_id !== req.userId) {
    run('INSERT OR IGNORE INTO status_views VALUES (?, ?, ?)', req.params.id, req.userId, now());
    sendTo(s.user_id, { type: 'status' });
  }
  res.json({ ok: true });
});
app.get('/api/statuses/:id/views', auth, (req, res) => {
  const s = get('SELECT user_id FROM statuses WHERE id = ?', req.params.id);
  if (!s || s.user_id !== req.userId) return res.status(404).json({ error: 'Not found' });
  res.json(all('SELECT user_id AS userId, viewed_at AS viewedAt FROM status_views WHERE status_id = ? ORDER BY viewed_at DESC', req.params.id));
});
app.delete('/api/statuses/:id', auth, (req, res) => {
  run('DELETE FROM statuses WHERE id = ? AND user_id = ?', req.params.id, req.userId);
  for (const uid of [req.userId, ...contactsOf(req.userId)]) sendTo(uid, { type: 'status' });
  res.json({ ok: true });
});
app.get('/api/status-audience', auth, (req, res) => {
  const ids = [req.userId, ...contactsOf(req.userId)];
  res.json(all(`SELECT id, user_id AS userId, public_key AS publicKey FROM devices WHERE revoked = 0 AND user_id IN (${ids.map(() => '?').join(',')})`, ...ids));
});

// --- push ---
app.post('/api/push/subscribe', auth, (req, res) => {
  const sub = req.body;
  if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint)) return res.status(400).json({ error: 'Bad subscription' });
  run('INSERT OR REPLACE INTO push_subs VALUES (?, ?, ?, ?)', sub.endpoint, req.userId, req.deviceId, JSON.stringify(sub));
  res.json({ ok: true });
});

// --- GIFs: searched through this server so GIPHY never sees who is searching (or their IP) ---
const setting = (k) => get('SELECT value FROM settings WHERE key = ?', k)?.value || null;
const giphyKey = () => process.env.KIN_GIPHY_KEY || setting('giphyKey');
app.get('/api/admin/gif-key', auth, adminOnly, (req, res) => res.json({ configured: !!giphyKey() }));
app.put('/api/admin/gif-key', auth, adminOnly, wrap(async (req, res) => {
  const key = String(req.body?.key || '').trim();
  if (key && !/^[A-Za-z0-9]{16,64}$/.test(key)) fail(400, 'That does not look like a GIPHY API key.');
  if (key) {
    const r = await fetch(`https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(key)}&limit=1`);
    if (!r.ok) fail(400, 'GIPHY did not accept that key.');
  }
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', 'giphyKey', key || null);
  res.json({ ok: true, configured: !!key });
}));
const gifCache = new Map();
app.get('/api/gifs', auth, limit('gifs', 120, 60_000), wrap(async (req, res) => {
  const key = giphyKey();
  if (!key) return res.status(503).json({ error: 'gif-not-configured' });
  const q = String(req.query.q || '').trim().slice(0, 50);
  const offset = Math.min(Number(req.query.offset) || 0, 400);
  const ck = `${q}|${offset}`;
  const hit = gifCache.get(ck);
  if (hit && now() - hit.at < 10 * 60_000) return res.json(hit.data);
  const url = q
    ? `https://api.giphy.com/v1/gifs/search?api_key=${key}&q=${encodeURIComponent(q)}&limit=24&offset=${offset}&rating=pg-13&bundle=messaging_non_clips`
    : `https://api.giphy.com/v1/gifs/trending?api_key=${key}&limit=24&offset=${offset}&rating=pg-13&bundle=messaging_non_clips`;
  const r = await fetch(url);
  if (!r.ok) fail(502, 'GIF search is unavailable right now.');
  const j = await r.json();
  const prox = (u) => (u ? `/api/gifs/media?u=${encodeURIComponent(u)}` : null);
  const data = (j.data || []).map((g) => {
    const small = g.images?.fixed_width || g.images?.fixed_width_downsampled;
    const send = g.images?.downsized_medium || g.images?.downsized || g.images?.original;
    return { id: g.id, title: g.title || '', w: Number(small?.width) || 200, h: Number(small?.height) || 150, preview: prox(small?.url), send: prox(send?.url), sendW: Number(send?.width) || 0, sendH: Number(send?.height) || 0 };
  }).filter((g) => g.preview && g.send);
  gifCache.set(ck, { at: now(), data });
  if (gifCache.size > 300) gifCache.delete(gifCache.keys().next().value);
  res.json(data);
}));
app.get('/api/gifs/media', auth, limit('gifmedia', 600, 60_000), wrap(async (req, res) => {
  let u;
  try { u = new URL(String(req.query.u || '')); } catch { fail(400, 'Bad GIF'); }
  if (u.protocol !== 'https:' || !/(^|\.)giphy\.com$/.test(u.hostname)) fail(400, 'Bad GIF');
  const r = await fetch(u, { headers: { Accept: 'image/gif,image/webp,*/*' } });
  if (!r.ok) fail(502, 'GIF unavailable');
  const len = Number(r.headers.get('content-length') || 0);
  if (len > 8 * 1024 * 1024) fail(413, 'GIF too large');
  res.setHeader('Content-Type', r.headers.get('content-type') || 'image/gif');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(Buffer.from(await r.arrayBuffer()));
}));

app.get('/api/turn', auth, (req, res) => {
  // Optional TURN relay for calls behind strict NATs: set KIN_TURN_URL, KIN_TURN_USER, KIN_TURN_PASS
  const ice = [{ urls: 'stun:stun.l.google.com:19302' }];
  if (process.env.KIN_TURN_URL) ice.push({ urls: process.env.KIN_TURN_URL, username: process.env.KIN_TURN_USER, credential: process.env.KIN_TURN_PASS });
  res.json(ice);
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'File is too large (100 MB max).' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

// Android app link: proves the Kin APK belongs to this site so it opens full-screen
// (Trusted Web Activity). Set KIN_ANDROID_SHA256 to the APK signing certificate fingerprint.
app.get('/.well-known/assetlinks.json', (req, res) => {
  const fps = String(process.env.KIN_ANDROID_SHA256 || '').split(',').map((s) => s.trim()).filter(Boolean);
  res.json(fps.length ? [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: process.env.KIN_ANDROID_PACKAGE || 'family.kin.messenger', sha256_cert_fingerprints: fps },
  }] : []);
});

// production: serve built client
const dist = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist, { index: false, maxAge: '1h' }));
  app.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

// ---------- websocket ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
server.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/ws')) return socket.destroy();
  const s = sessionFrom(req.headers.cookie);
  if (!s) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
  const bg = /[?&]bg=1\b/.test(req.url);
  wss.handleUpgrade(req, socket, head, (ws) => onConnect(ws, s, bg));
});

// A user is "online" only while a foreground app/browser is connected. The Android app's
// notification service keeps a background socket (bg) that must not count as online.
const isForeground = (userId) => [...(sockets.get(userId) || [])].some((c) => !c.bg);
// Ringing calls, so a phone that opens the app (e.g. from the call notification) still gets the offer.
const pendingCalls = new Map(); // calleeUserId -> { out, at }

function onConnect(ws, s, bg = false) {
  const userId = s.user_id;
  const entry = { ws, deviceId: s.device_id, bg };
  if (!sockets.has(userId)) sockets.set(userId, new Set());
  sockets.get(userId).add(entry);
  if (!bg) {
    const wasOnline = online.has(userId);
    online.add(userId);
    run('UPDATE users SET last_seen = ? WHERE id = ?', now(), userId);
    if (!wasOnline) broadcastUser(userId);
    const pc = pendingCalls.get(userId);
    if (pc && now() - pc.at < 45_000) setTimeout(() => ws.readyState === 1 && ws.send(JSON.stringify(pc.out)), 1500);
  }
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    const m = json(String(raw), null);
    if (!m || typeof m !== 'object') return;
    if (m.type === 'typing' && typeof m.chatId === 'string') {
      if (!get('SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?', m.chatId, userId)) return;
      for (const uid of memberIds(m.chatId)) if (uid !== userId) sendTo(uid, { type: 'typing', chatId: m.chatId, userId, kind: m.kind === 'recording' ? 'recording' : 'typing', on: !!m.on });
    } else if (m.type === 'call' && typeof m.to === 'string') {
      // WebRTC signaling relay. Media itself is DTLS-SRTP encrypted peer-to-peer.
      if (get('SELECT 1 FROM blocks WHERE user_id = ? AND blocked_id = ?', m.to, userId)) return;
      if (!contactsOf(userId).includes(m.to) && m.to !== userId) return;
      const out = { type: 'call', from: userId, fromDevice: s.device_id, data: m.data };
      const kind = m.data?.kind;
      if (kind === 'offer') pendingCalls.set(m.to, { out, at: now() });
      if (['end', 'decline', 'busy', 'answer'].includes(kind)) { pendingCalls.delete(m.to); pendingCalls.delete(userId); }
      if (m.toDevice) sendTo(m.to, out, (c) => c.deviceId === m.toDevice);
      else sendTo(m.to, out, (c) => c !== entry);
    } else if (m.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong' }));
    }
  });
  ws.on('close', () => {
    const set = sockets.get(userId);
    set?.delete(entry);
    if (!set?.size) sockets.delete(userId);
    if (!bg && !isForeground(userId) && online.has(userId)) {
      online.delete(userId);
      run('UPDATE users SET last_seen = ? WHERE id = ?', now(), userId);
      broadcastUser(userId);
    }
  });
}
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000).unref();

// ---------- housekeeping: disappearing messages, expired statuses ----------
function sweep() {
  const t = now();
  const gone = all('SELECT id, chat_id FROM messages WHERE expires_at IS NOT NULL AND expires_at < ?', t);
  if (gone.length) run('DELETE FROM messages WHERE expires_at IS NOT NULL AND expires_at < ?', t);
  run('DELETE FROM statuses WHERE expires_at < ?', t);
  run('DELETE FROM invites WHERE used_by IS NULL AND expires_at < ?', t - 30 * 86400_000);
  run('DELETE FROM sessions WHERE last_used < ?', t - EDIT_DAYS_SESSION);
}
sweep();
setInterval(sweep, 60_000).unref();

server.listen(PORT, process.env.KIN_HOST || undefined, () => console.log(`Kin API on http://localhost:${PORT}  (data: ${DATA_DIR})`));
export { app, server, db, deliverScheduled };
