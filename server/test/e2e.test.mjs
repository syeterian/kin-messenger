import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from './client.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kin-test-'));
process.env.KIN_DATA = dir;
process.env.API_PORT = '5399';
const BASE = 'http://localhost:5399';
let srv;

before(async () => {
  srv = await import('../index.js');
  await new Promise((r) => setTimeout(r, 200));
});
after(() => { srv.server.close(); srv.db.close(); setTimeout(() => fs.rmSync(dir, { recursive: true, force: true }), 100); setTimeout(() => process.exit(0), 300); });

const admin = new Client(BASE);
const wife = new Client(BASE);
const stranger = new Client(BASE);
let chatId;

test('first user becomes admin without invite; others need one', async () => {
  await admin.auth('register', { username: 'admin_t', password: 'password-123', displayName: 'Admin' });
  const me = await admin.req('/me');
  assert.equal(me.isAdmin, true);
  await assert.rejects(stranger.auth('register', { username: 'stranger', password: 'password-123', displayName: 'X' }), (e) => e.status === 403);
  await assert.rejects(stranger.auth('register', { username: 'stranger', password: 'password-123', invite: 'AAAAA-BBBBB' }), (e) => e.status === 403);
});

test('invite works once and opens a chat with the inviter', async () => {
  const { code } = await admin.req('/invites', { method: 'POST', body: { note: 'wife' } });
  await wife.auth('register', { username: 'wife_t', password: 'password-123', displayName: 'Wife', invite: code });
  await assert.rejects(stranger.auth('register', { username: 'stranger2', password: 'password-123', invite: code }), (e) => e.status === 403);
  const chats = await wife.req('/chats');
  assert.equal(chats.length, 1);
  assert.equal(chats[0].type, 'direct');
  chatId = chats[0].id;
});

test('messages are end-to-end encrypted and decrypt on the other side', async () => {
  await admin.connect();
  await wife.connect();
  const id = await wife.send(chatId, { t: 'text', text: 'Dinner at 7?' });
  const ev = await admin.waitFor((e) => e.type === 'msg' && e.message.id === id);
  assert.ok(ev.message.ct && !ev.message.ct.includes('Dinner'), 'server relays ciphertext only');
  const p = await admin.open(ev.message);
  assert.equal(p.text, 'Dinner at 7?');
  // stored row on server is ciphertext too
  const row = srv.db.prepare('SELECT ct FROM messages WHERE id = ?').get(id);
  assert.ok(!Buffer.from(row.ct, 'base64').toString('latin1').includes('Dinner'));
});

test('tampering with chat binding breaks decryption', async () => {
  const id = await wife.send(chatId, { t: 'text', text: 'secret' });
  const sync = await admin.req('/sync?since=0');
  const m = sync.messages.find((x) => x.id === id);
  await assert.rejects(admin.open({ ...m, chatId: 'other-chat' }));
});

test('stale device list is rejected so no device is skipped', async () => {
  const id = 'manualid000000000001';
  await assert.rejects(admin.req(`/chats/${chatId}/messages`, { method: 'POST', body: { id, ct: 'AAAA', iv: 'AAAA', envelopes: {} } }), (e) => e.status === 409 && e.body.missing.length >= 2);
});

test('receipts flow back to the sender', async () => {
  const id = await admin.send(chatId, { t: 'text', text: 'Yes!' });
  await wife.req('/receipts', { method: 'POST', body: { ids: [id], type: 'read' } });
  const ev = await admin.waitFor((e) => e.type === 'receipts' && e.receipts.some((r) => r.messageId === id));
  assert.ok(ev.receipts[0].readAt);
});

test('typing indicator reaches the other member', async () => {
  wife.ws.send(JSON.stringify({ type: 'typing', chatId, on: true }));
  await admin.waitFor((e) => e.type === 'typing' && e.chatId === chatId && e.on);
});

test('delete for everyone wipes ciphertext on the server', async () => {
  const id = await wife.send(chatId, { t: 'text', text: 'oops' });
  await assert.rejects(admin.req(`/messages/${id}/revoke`, { method: 'POST' }), (e) => e.status === 404);
  await wife.req(`/messages/${id}/revoke`, { method: 'POST' });
  const row = srv.db.prepare('SELECT ct, deleted FROM messages WHERE id = ?').get(id);
  assert.equal(row.deleted, 1);
  assert.equal(row.ct, null);
});

test('groups: only members read, only admins manage', async () => {
  const g = await admin.req('/chats/group', { method: 'POST', body: { name: 'Family', members: [wife.userId] } });
  await assert.rejects(wife.req(`/chats/${g.id}/members`, { method: 'POST', body: { userIds: [] } }), (e) => e.status === 403);
  const id = await admin.send(g.id, { t: 'text', text: 'hi family' });
  const ev = await wife.waitFor((e) => e.type === 'msg' && e.message.id === id);
  assert.equal((await wife.open(ev.message)).text, 'hi family');
  await admin.req(`/chats/${g.id}`, { method: 'PATCH', body: { onlyAdmins: true } });
  await assert.rejects(wife.send(g.id, { t: 'text', text: 'blocked' }), (e) => e.status === 403);
});

test('disappearing messages get an expiry', async () => {
  await admin.req(`/chats/${chatId}`, { method: 'PATCH', body: { disappearing: 86400 } });
  const id = await wife.send(chatId, { t: 'text', text: 'poof' });
  const row = srv.db.prepare('SELECT expires_at, created_at FROM messages WHERE id = ?').get(id);
  assert.equal(row.expires_at - row.created_at, 86400 * 1000);
});

test('blocking stops messages', async () => {
  await admin.req(`/blocks/${wife.userId}`, { method: 'POST' });
  await assert.rejects(wife.send(chatId, { t: 'text', text: 'hello?' }), (e) => e.status === 403);
  await admin.req(`/blocks/${wife.userId}`, { method: 'DELETE' });
});

test('revoked device is signed out', async () => {
  const second = new Client(BASE);
  await second.auth('login', { username: 'wife_t', password: 'password-123' });
  await wife.req(`/devices/${second.deviceId}`, { method: 'DELETE' });
  await assert.rejects(second.req('/me'), (e) => e.status === 401);
});

test('send later: held by the server, then delivered and decryptable', async () => {
  wife.events.length = 0;
  const id = await admin.send(chatId, { t: 'text', text: 'from the past' }, true, { sendAt: Date.now() + 3600_000 });
  assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM messages WHERE id = ?').get(id).n, 0);
  assert.equal((await admin.req('/scheduled')).length, 1);
  srv.db.prepare('UPDATE scheduled SET send_at = ? WHERE id = ?').run(Date.now() - 1, id);
  srv.deliverScheduled();
  const ev = await wife.waitFor((e) => e.type === 'msg' && e.message.id === id);
  assert.equal((await wife.open(ev.message)).text, 'from the past');
  assert.equal((await admin.req('/scheduled')).length, 0);
});

test('scheduled message can be cancelled', async () => {
  const id = await admin.send(chatId, { t: 'text', text: 'never' }, true, { sendAt: Date.now() + 3600_000 });
  await admin.req(`/scheduled/${id}`, { method: 'DELETE' });
  srv.db.prepare('UPDATE scheduled SET send_at = 0').run();
  srv.deliverScheduled();
  assert.equal(srv.db.prepare('SELECT COUNT(*) n FROM messages WHERE id = ?').get(id).n, 0);
});

test('SOS alert is flagged and reaches muted members', async () => {
  await wife.req(`/chats/${chatId}/state`, { method: 'POST', body: { mutedUntil: Date.now() + 3600_000 } }).catch(() => {});
  wife.events.length = 0;
  const id = await admin.send(chatId, { t: 'location', sos: true, live: true, lat: 1, lng: 2, until: Date.now() + 3600_000 }, true, { alert: true });
  const ev = await wife.waitFor((e) => e.type === 'msg' && e.message.id === id);
  assert.equal(ev.message.alert, true);
  assert.equal((await wife.open(ev.message)).sos, true);
});

test('birthday is month-day only and validated', async () => {
  await wife.req('/me', { method: 'PATCH', body: { birthday: '03-14' } });
  assert.equal((await admin.req('/users')).find((u) => u.id === wife.userId).birthday, '03-14');
  await assert.rejects(wife.req('/me', { method: 'PATCH', body: { birthday: '1990-03-14' } }), (e) => e.status === 400);
});

test('GIF search reports when it is not configured', async () => {
  await assert.rejects(wife.req('/gifs?q=cat'), (e) => e.status === 503 && e.body.error === 'gif-not-configured');
  await assert.rejects(wife.req('/admin/gif-key'), (e) => e.status === 403);
});

test('login rejects wrong password', async () => {
  await assert.rejects(new Client(BASE).auth('login', { username: 'wife_t', password: 'nope-nope' }), (e) => e.status === 401);
  admin.close();
  wife.close();
});
