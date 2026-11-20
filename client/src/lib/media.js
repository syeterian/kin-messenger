import { api } from './api.js';
import { encryptBytes, decryptBytes } from './crypto.js';

export async function uploadEncrypted(blob) {
  const { data, key, iv } = await encryptBytes(await blob.arrayBuffer());
  const { id } = await api('/blobs', { method: 'POST', raw: data, headers: { 'Content-Type': 'application/octet-stream' } });
  return { blob: id, key, iv, size: blob.size };
}
export async function uploadPublic(blob) {
  const { id } = await api('/blobs?public=1', { method: 'POST', raw: blob, headers: { 'Content-Type': blob.type } });
  return id;
}

const urlCache = new Map();
export function mediaUrl(media) {
  if (!media?.blob) return Promise.reject(new Error('no media'));
  let p = urlCache.get(media.blob);
  if (!p) {
    p = (async () => {
      const res = await fetch(`/api/blobs/${media.blob}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('Media no longer available');
      const plain = await decryptBytes(await res.arrayBuffer(), media.key, media.iv);
      return URL.createObjectURL(new Blob([plain], { type: media.mime || 'application/octet-stream' }));
    })();
    p.catch(() => urlCache.delete(media.blob));
    urlCache.set(media.blob, p);
  }
  return p;
}

const loadImage = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });

function drawScaled(img, w, h, max) {
  const s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * s);
  c.height = Math.round(h * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}
const toBlob = (c, type = 'image/jpeg', q = 0.85) => new Promise((r) => c.toBlob(r, type, q));

/** Resize (unless HD), strip metadata such as GPS by re-encoding, build a tiny blurred thumb. */
export async function prepareImage(file, hd = false) {
  // Fast path: decode off the main thread (big phone photos took ~10 s the old way in the Android app).
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const main = drawScaled(bmp, bmp.width, bmp.height, hd ? 4096 : 1600);
      const thumb = drawScaled(main, main.width, main.height, 24).toDataURL('image/jpeg', 0.5);
      bmp.close?.();
      const blob = await toBlob(main, 'image/jpeg', hd ? 0.92 : 0.82);
      return { blob, w: main.width, h: main.height, thumb, mime: 'image/jpeg' };
    } catch { /* fall back below */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const main = drawScaled(img, w, h, hd ? 4096 : 1600);
    const blob = await toBlob(main, 'image/jpeg', hd ? 0.92 : 0.82);
    const thumb = drawScaled(img, w, h, 24).toDataURL('image/jpeg', 0.5);
    return { blob, w: main.width, h: main.height, thumb, mime: 'image/jpeg' };
  } finally { URL.revokeObjectURL(url); }
}

export async function prepareVideo(file) {
  const url = URL.createObjectURL(file);
  try {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'metadata';
    v.src = url;
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; setTimeout(res, 4000); });
    let thumb = null;
    try { v.currentTime = Math.min(0.5, v.duration / 2 || 0); await new Promise((r) => { v.onseeked = r; setTimeout(r, 1500); }); thumb = drawScaled(v, v.videoWidth, v.videoHeight, 320).toDataURL('image/jpeg', 0.6); } catch { /* ignore */ }
    return { blob: file, w: v.videoWidth, h: v.videoHeight, duration: v.duration || 0, thumb, mime: file.type || 'video/mp4' };
  } finally { URL.revokeObjectURL(url); }
}

export async function waveform(blob, bars = 40) {
  try {
    const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 44100, 44100);
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const data = buf.getChannelData(0);
    const step = Math.floor(data.length / bars);
    const out = [];
    for (let i = 0; i < bars; i++) {
      let sum = 0;
      for (let j = 0; j < step; j++) sum += Math.abs(data[i * step + j] || 0);
      out.push(sum / step);
    }
    const max = Math.max(...out, 0.0001);
    return out.map((v) => Math.round((v / max) * 100));
  } catch { return Array.from({ length: bars }, () => 30); }
}

export class VoiceRecorder {
  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
    this.rec = new MediaRecorder(this.stream, type ? { mimeType: type } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.started = Date.now();
    this.rec.start(250);
  }
  stop() {
    return new Promise((res) => {
      this.rec.onstop = () => {
        this.stream.getTracks().forEach((t) => t.stop());
        res({ blob: new Blob(this.chunks, { type: this.rec.mimeType || 'audio/webm' }), duration: (Date.now() - this.started) / 1000 });
      };
      this.rec.stop();
    });
  }
  cancel() { try { this.rec.onstop = null; this.rec.stop(); } catch { /* */ } this.stream?.getTracks().forEach((t) => t.stop()); }
}

export const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
export const fmtDur = (s) => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
