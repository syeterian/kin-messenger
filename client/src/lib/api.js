export class ApiError extends Error {
  constructor(status, message, body) { super(message); this.status = status; this.body = body; }
}

export async function api(path, { method = 'GET', body, raw, headers } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: raw ? headers : body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || `Request failed (${res.status})`, data);
  return data;
}

/** Self-healing websocket with exponential backoff. */
export function connectSocket({ onMessage, onOpen, onClose }) {
  let ws;
  let tries = 0;
  let closed = false;
  let suspended = false;
  let timer;
  const open = () => {
    if (closed || suspended) return;
    // never run two connections at once (resume + visibility change can both ask to reconnect)
    if (ws && ws.readyState <= 1) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => { tries = 0; onOpen?.(); };
    ws.onmessage = (e) => { try { onMessage(JSON.parse(e.data)); } catch (err) { console.error(err); } };
    ws.onclose = () => {
      onClose?.();
      if (closed || suspended) return;
      const delay = Math.min(30000, 500 * 2 ** tries++) + Math.random() * 300;
      timer = setTimeout(open, delay);
    };
  };
  open();
  const ping = setInterval(() => ws?.readyState === 1 && ws.send('{"type":"ping"}'), 25000);
  const onVisible = () => { if (document.visibilityState === 'visible' && !suspended && ws?.readyState > 1) { clearTimeout(timer); open(); } };
  document.addEventListener('visibilitychange', onVisible);
  return {
    send: (obj) => ws?.readyState === 1 && ws.send(JSON.stringify(obj)),
    // go offline while the app is in the background (the Android notification service takes over)
    suspend: () => { suspended = true; clearTimeout(timer); ws?.close(); },
    resume: () => { if (!suspended) return; suspended = false; tries = 0; if (!ws || ws.readyState > 1) open(); },
    close: () => { closed = true; clearInterval(ping); clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); ws?.close(); },
  };
}
