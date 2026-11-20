import { useEffect, useRef, useState } from 'react';
import { Phone, PhoneDisconnect, Microphone, MicrophoneSlash, VideoCamera, VideoCameraSlash, Monitor, LockKey, CornersIn } from '@phosphor-icons/react';
import { useStore } from '../lib/store.js';
import { acceptCall, declineCall, hangup, toggleMute, toggleCamera, shareScreen } from '../lib/calls.js';
import { fmtDur } from '../lib/media.js';
import { Avatar } from './ui.jsx';

function Video({ stream, className, muted }) {
  const ref = useRef();
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream || null; }, [stream]);
  return <video ref={ref} className={className} autoPlay playsInline muted={muted} />;
}

export default function CallScreen() {
  const call = useStore((s) => s.call);
  const users = useStore((s) => s.users);
  const [, tick] = useState(0);
  const [mini, setMini] = useState(false);
  useEffect(() => {
    if (call?.status !== 'active') return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [call?.status]);
  useEffect(() => { if (!call) setMini(false); }, [call]);
  // When the buttons change (e.g. after tapping Answer), ignore taps briefly so the same
  // tap can't also hit the button that appears in its place (Minimize).
  const phase = call ? `${call.direction}-${call.status === 'ringing' ? 'ring' : 'live'}` : '';
  const [guard, setGuard] = useState(false);
  useEffect(() => {
    setGuard(true);
    const t = setTimeout(() => setGuard(false), 700);
    return () => clearTimeout(t);
  }, [phase]);
  if (!call) return null;
  const peer = users[call.peerId];
  const remoteVideo = call.remoteStream?.getVideoTracks().some((t) => t.enabled && t.readyState === 'live');
  const statusText = call.status === 'ringing' ? (call.direction === 'in' ? `Incoming ${call.video ? 'video' : 'voice'} call` : 'Ringing...')
    : call.status === 'connecting' ? 'Connecting...' : fmtDur((Date.now() - call.startedAt) / 1000);

  if (mini) {
    return (
      <button className="call-mini" onClick={() => setMini(false)}>
        <Phone size={14} weight="fill" /> {peer?.displayName} · {statusText}
        <Video stream={call.remoteStream} className="sr" />
      </button>
    );
  }

  return (
    <div className={`call${call.video && remoteVideo ? ' has-video' : ''}`} role="dialog" aria-label="Call">
      {call.remoteStream && <Video stream={call.remoteStream} className="remote" />}
      {call.video && call.localStream && !call.cameraOff && <Video stream={call.localStream} className="local" muted />}
      <div className="info">
        <Avatar id={call.peerId} name={peer?.displayName} src={peer?.avatar} size={120} />
        <h2>{peer?.displayName}</h2>
        <p>{statusText}</p>
        <p style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12 }}><LockKey size={12} weight="bold" /> End-to-end encrypted</p>
      </div>
      <div className="controls" style={guard && phase.endsWith('live') ? { pointerEvents: 'none' } : undefined}>
        {call.direction === 'in' && call.status === 'ringing' ? (
          <>
            <button className="end" onClick={declineCall} aria-label="Decline"><PhoneDisconnect size={26} weight="fill" /></button>
            <button className="accept" onClick={acceptCall} aria-label="Accept">{call.video ? <VideoCamera size={26} weight="fill" /> : <Phone size={26} weight="fill" />}</button>
          </>
        ) : (
          <>
            <button className={call.muted ? 'on' : ''} onClick={toggleMute} aria-label={call.muted ? 'Unmute' : 'Mute'}>{call.muted ? <MicrophoneSlash size={24} weight="fill" /> : <Microphone size={24} weight="fill" />}</button>
            <button className={call.cameraOff ? '' : 'on'} onClick={toggleCamera} aria-label="Camera">{call.cameraOff ? <VideoCameraSlash size={24} weight="fill" /> : <VideoCamera size={24} weight="fill" />}</button>
            {call.video && navigator.mediaDevices?.getDisplayMedia && <button className={call.sharing ? 'on' : ''} onClick={shareScreen} aria-label="Share screen"><Monitor size={24} weight="fill" /></button>}
            <button onClick={() => setMini(true)} aria-label="Minimize call"><CornersIn size={24} weight="bold" /></button>
            <button className="end" onClick={hangup} aria-label="End call"><PhoneDisconnect size={26} weight="fill" /></button>
          </>
        )}
      </div>
    </div>
  );
}
