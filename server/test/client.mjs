// Headless Kin client used by tests: speaks the real API with the real client crypto.
import WebSocket from 'ws';
import { generateDeviceKey, encryptPayload, sealForDevices, openPayload, randomId } from '../../client/src/lib/crypto.js';

export class Client {
  constructor(base) { this.base = base; this.cookie = ''; this.events = []; }
  async req(path, { method = 'GET', body } = {}) {
    const res = await fetch(`${this.base}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', Cookie: this.cookie }, body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || res.status); e.status = res.status; e.body = data; throw e; }
    return data;
  }
  async auth(mode, form) {
    this.key = await generateDeviceKey();
    const r = await this.req(`/auth/${mode}`, { method: 'POST', body: { ...form, device: { publicKey: this.key.publicKey, name: 'Test' } } });
    this.userId = r.userId; this.deviceId = r.deviceId;
    return r;
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`${this.base.replace('http', 'ws')}/ws`, { headers: { Cookie: this.cookie } });
      this.ws.on('message', (d) => this.events.push(JSON.parse(String(d))));
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
  }
  async send(chatId, payload, counts = true, { id = randomId(), sendAt, alert } = {}) {
    const devices = await this.req(`/chats/${chatId}/devices`);
    const { ct, iv, rawKey } = await encryptPayload(payload, `${chatId}|${id}`);
    const envelopes = await sealForDevices(devices, rawKey, this.key.privateKey, id);
    await this.req(`/chats/${chatId}/messages`, { method: 'POST', body: { id, ct, iv, envelopes, counts, sendAt, alert } });
    return id;
  }
  async open(m) {
    const k = await this.req(`/keys/${m.senderDevice}`);
    return openPayload({ ct: m.ct, iv: m.iv, envelope: m.envelope, aad: `${m.chatId}|${m.id}`, salt: m.id }, this.key.privateKey, k.publicKey);
  }
  waitFor(pred, ms = 3000) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const hit = this.events.find(pred);
        if (hit) { clearInterval(iv); resolve(hit); } else if (Date.now() - t0 > ms) { clearInterval(iv); reject(new Error('timeout waiting for event')); }
      }, 20);
    });
  }
  close() { this.ws?.close(); }
}
