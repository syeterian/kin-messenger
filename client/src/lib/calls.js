// One-to-one voice and video calls over WebRTC. The server only relays the
// handshake; audio and video travel peer-to-peer, encrypted with DTLS-SRTP.
import { api } from './api.js';
import { getState, setState, callHandlers, sendSignal, send, toast, beep } from './store.js';
import { randomId } from './crypto.js';
import { isNative } from './native.js';

let pc = null;
let local = null;
let pendingIce = [];
let offer = null;
let ringTimer = null;
let peerDevice = null;
let iceServers = null;

const patch = (p) => setState((s) => ({ call: s.call ? { ...s.call, ...p } : null }));

async function ice() {
  if (!iceServers) iceServers = await api('/turn').catch(() => [{ urls: 'stun:stun.l.google.com:19302' }]);
  return iceServers;
}

// Klei's own ringtone (incoming) and ringback (outgoing): original sounds in /public.
let ringAudio = null;
function ring(incoming) {
  stopRing();
  // In the Android app with Klei in the background, the native call notification rings instead.
  if (incoming && isNative && document.visibilityState === 'hidden') return;
  ringAudio = new Audio(incoming ? '/ring.mp3' : '/ringback.mp3');
  ringAudio.loop = true;
  ringAudio.volume = incoming ? 1 : 0.6;
  ringAudio.play().catch(() => {
    // autoplay blocked (no tap yet): fall back to synth beeps
    const tone = () => (incoming ? (beep(784, 0.2, 0.06), setTimeout(() => beep(1175, 0.25, 0.06), 260)) : beep(440, 0.4, 0.03));
    tone();
    ringTimer = setInterval(tone, incoming ? 2400 : 3000);
  });
  if (incoming && navigator.vibrate) {
    navigator.vibrate([400, 200, 400, 1400]);
    vibrateTimer = setInterval(() => navigator.vibrate([400, 200, 400, 1400]), 2400);
  }
}
let vibrateTimer = null;
function stopRing() {
  clearInterval(ringTimer);
  clearInterval(vibrateTimer);
  navigator.vibrate?.(0);
  if (ringAudio) { ringAudio.pause(); ringAudio.src = ''; ringAudio = null; }
}

async function makePc(peerId, callId) {
  pc = new RTCPeerConnection({ iceServers: await ice() });
  pc.onicecandidate = (e) => e.candidate && sendSignal(peerId, { kind: 'ice', callId, candidate: e.candidate.toJSON() }, peerDevice);
  pc.ontrack = (e) => patch({ remoteStream: e.streams[0] });
  pc.onconnectionstatechange = () => {
    if (pc?.connectionState === 'connected') { stopRing(); patch({ status: 'active', startedAt: getState().call?.startedAt || Date.now() }); }
    if (pc?.connectionState === 'failed') { toast('Call connection failed. A TURN relay may be needed on this network.'); hangup(); }
  };
  for (const t of local.getTracks()) pc.addTrack(t, local);
}

async function getMedia(video) {
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: video ? { facingMode: 'user', width: { ideal: 1280 } } : false });
}

export async function startCall(chatId, peerId, video) {
  if (getState().call) return;
  const callId = randomId();
  try { local = await getMedia(video); } catch { toast('Allow microphone/camera access to call'); return; }
  peerDevice = null;
  setState({ call: { id: callId, chatId, peerId, video, direction: 'out', status: 'ringing', localStream: local, muted: false, cameraOff: !video } });
  await makePc(peerId, callId);
  const o = await pc.createOffer();
  await pc.setLocalDescription(o);
  sendSignal(peerId, { kind: 'offer', callId, sdp: o.sdp, video });
  ring(false);
  setTimeout(() => { const c = getState().call; if (c?.id === callId && c.status === 'ringing') endCall('missed'); }, 45000);
}

export async function acceptCall() {
  const c = getState().call;
  if (!c || c.direction !== 'in') return;
  stopRing();
  try { local = await getMedia(c.video); } catch { toast('Allow microphone/camera access to answer'); return declineCall(); }
  patch({ status: 'connecting', localStream: local });
  try {
    await makePc(c.peerId, c.id);
    await pc.setRemoteDescription({ type: 'offer', sdp: offer });
    for (const cand of pendingIce) await pc.addIceCandidate(cand).catch(() => {});
    pendingIce = [];
    const a = await pc.createAnswer();
    await pc.setLocalDescription(a);
    sendSignal(c.peerId, { kind: 'answer', callId: c.id, sdp: a.sdp }, peerDevice);
    sendSignal(getState().me.id, { kind: 'taken', callId: c.id }); // silence my other devices
  } catch {
    // the call couldn't be set up (expired or broken): never leave the screen stuck on "Connecting..."
    toast('Could not connect this call');
    endCall();
    return;
  }
  // no media flowing after 30 s: give up instead of hanging on "Connecting..."
  setTimeout(() => { const s = getState().call; if (s?.id === c.id && s.status === 'connecting') { toast('Call could not connect'); endCall(); } }, 30000);
}

export function declineCall() {
  const c = getState().call;
  if (!c) return;
  sendSignal(c.peerId, { kind: 'decline', callId: c.id }, peerDevice);
  sendSignal(getState().me.id, { kind: 'taken', callId: c.id });
  cleanup();
}

export function hangup() { endCall(); }

function endCall(reason) {
  const c = getState().call;
  if (!c) return;
  sendSignal(c.peerId, { kind: 'end', callId: c.id }, peerDevice);
  logCall(c, reason);
  cleanup();
}

function logCall(c, reason) {
  if (c.direction !== 'out' || !c.chatId) return; // the caller writes the call into the chat history
  const duration = c.status === 'active' && c.startedAt ? Math.round((Date.now() - c.startedAt) / 1000) : 0;
  send(c.chatId, { t: 'call', video: c.video, duration, status: reason || (duration ? 'completed' : 'missed') });
}

function cleanup() {
  stopRing();
  pc?.close();
  pc = null;
  local?.getTracks().forEach((t) => t.stop());
  local = null;
  pendingIce = [];
  offer = null;
  peerDevice = null;
  setState({ call: null });
}

export function toggleMute() {
  const c = getState().call;
  local?.getAudioTracks().forEach((t) => { t.enabled = c.muted; });
  patch({ muted: !c.muted });
}
export async function toggleCamera() {
  const c = getState().call;
  const vt = local?.getVideoTracks()[0];
  if (vt) { vt.enabled = c.cameraOff; patch({ cameraOff: !c.cameraOff }); return; }
  try {
    const cam = await navigator.mediaDevices.getUserMedia({ video: true });
    const track = cam.getVideoTracks()[0];
    local.addTrack(track);
    pc.addTrack(track, local);
    const o = await pc.createOffer();
    await pc.setLocalDescription(o);
    sendSignal(c.peerId, { kind: 'reoffer', callId: c.id, sdp: o.sdp }, peerDevice);
    patch({ cameraOff: false, video: true, localStream: local });
  } catch { toast('Camera unavailable'); }
}
export async function shareScreen() {
  const c = getState().call;
  const sender = pc?.getSenders().find((s) => s.track?.kind === 'video');
  if (!sender) { toast('Turn on video first to share your screen'); return; }
  try {
    const scr = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const track = scr.getVideoTracks()[0];
    const camTrack = sender.track;
    await sender.replaceTrack(track);
    patch({ sharing: true });
    track.onended = async () => { await sender.replaceTrack(camTrack).catch(() => {}); patch({ sharing: false }); };
  } catch { /* cancelled */ }
  void c;
}

callHandlers.add(async (e) => {
  const d = e.data || {};
  const c = getState().call;
  if (d.kind === 'offer') {
    if (c) { sendSignal(e.from, { kind: 'busy', callId: d.callId }, e.fromDevice); return; }
    if (getState().blocks.includes(e.from)) return;
    offer = d.sdp;
    peerDevice = e.fromDevice;
    const chat = Object.values(getState().chats).find((x) => x.type === 'direct' && x.members.some((m) => m.userId === e.from));
    setState({ call: { id: d.callId, chatId: chat?.id, peerId: e.from, video: !!d.video, direction: 'in', status: 'ringing', muted: false, cameraOff: !d.video } });
    ring(true);
    if (document.visibilityState !== 'visible' && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const name = getState().users[e.from]?.displayName || 'Someone';
      navigator.serviceWorker?.ready.then((r) => r.showNotification(`Incoming ${d.video ? 'video' : 'voice'} call`, { body: name, tag: 'call', requireInteraction: true }));
    }
    return;
  }
  if (!c || d.callId !== c.id) return;
  switch (d.kind) {
    case 'answer':
      peerDevice = e.fromDevice;
      stopRing();
      patch({ status: 'connecting' });
      await pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
      for (const cand of pendingIce) await pc.addIceCandidate(cand).catch(() => {});
      pendingIce = [];
      break;
    case 'reoffer':
      await pc.setRemoteDescription({ type: 'offer', sdp: d.sdp });
      { const a = await pc.createAnswer(); await pc.setLocalDescription(a); sendSignal(c.peerId, { kind: 'reanswer', callId: c.id, sdp: a.sdp }, peerDevice); }
      patch({ video: true });
      break;
    case 'reanswer':
      await pc.setRemoteDescription({ type: 'answer', sdp: d.sdp });
      break;
    case 'ice':
      if (pc?.remoteDescription) await pc.addIceCandidate(d.candidate).catch(() => {});
      else pendingIce.push(d.candidate);
      break;
    case 'decline':
      toast('Call declined');
      logCall(c, 'declined');
      cleanup();
      break;
    case 'busy':
      toast('They are on another call');
      logCall(c, 'missed');
      cleanup();
      break;
    case 'end':
      logCall(c);
      cleanup();
      break;
    case 'taken':
      if (c.direction === 'in' && c.status === 'ringing') cleanup();
      break;
  }
});
