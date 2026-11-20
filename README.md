# Kin

A private, end-to-end encrypted messenger for family and friends. It has the everyday features of WhatsApp, runs on a server you control, and is invite-only.

## Run it locally

```
npm install
npm run dev        # web on http://localhost:5321, API on 5322
npm test           # 13 end-to-end protocol tests
```

The first account you create becomes the **admin**. Everyone after that needs an invite code (Settings > Invite family & friends).

## Put it online for your family

Phones need **HTTPS**: browsers only allow encryption keys, camera and microphone on secure sites. The simplest way is a small VPS (about $5/month) with a domain name:

1. Point a domain such as `chat.yourfamily.com` at the server.
2. Edit `deploy/Caddyfile` and replace `chat.example.com` with your domain.
3. `docker compose -f deploy/docker-compose.yml up -d --build`

Caddy gets the HTTPS certificate automatically. On each phone, open the site and use **Add to Home Screen** so Kin runs like an app and can show notifications. On iPhone, notifications only work after adding Kin to the Home Screen (iOS 16.4+).

Optional environment variables:

| Variable | Purpose |
| --- | --- |
| `KIN_DATA` | Data folder (database, encrypted media, push keys). Back it up. |
| `KIN_PORT` / `API_PORT` | Server port (default 5322) |
| `KIN_TURN_URL`, `KIN_TURN_USER`, `KIN_TURN_PASS` | TURN relay for calls on strict mobile networks |
| `KIN_VAPID_SUBJECT` | `mailto:` contact for web push |

## Features

**Chats:** one-to-one chats, groups (admins, only-admins-can-send, add/remove, descriptions, photos), message yourself, typing and recording indicators, online and last seen, sent/delivered/read ticks, per-message info (read by / delivered to), replies, reactions, edit (15 min), delete for me / for everyone, forward, star, pin, select multiple, @mentions, search across all chats or inside one, archive, pin chats, mute, mark unread, chat filters, drafts, export chat, clear chat.

**Media:** photos (standard or HD), videos, documents up to 100 MB, voice messages with waveform and 1x/1.5x/2x playback, view-once photos and videos, location, contact cards, polls (single or multiple answers), emoji picker, paste images.

**Updates:** 24-hour text or photo statuses, view counts and viewer list, private replies.

**Calls:** one-to-one voice and video, mute, camera toggle, screen share, minimize, call history.

**Privacy and safety:** end-to-end encryption for everything, invite-only sign-up, safety-number verification, block, disappearing messages (24 h / 7 d / 90 d), app lock PIN, hide last seen / online / read receipts, linked-devices list with remote sign-out, admin panel. No link previews, no analytics, no phone number, no contact upload, and photo GPS data is stripped.

## How the encryption works

- Every browser or phone creates its own ECDH P-256 key pair. The private key cannot be exported and never leaves the device.
- Each message is encrypted with a fresh AES-256-GCM key. The chat ID and message ID are bound in as additional data, so the server can't move a message to another chat.
- That message key is wrapped separately for every device in the chat, using ECDH followed by HKDF-SHA256.
- Media is encrypted on the device with its own key before upload. That key travels inside the encrypted message.
- Calls are peer-to-peer WebRTC with DTLS-SRTP. The server only relays the handshake.
- The server can see who talks to whom and when, plus profile names and photos. It cannot see message content.

**Known limits.** A device signed in later can't read history from before it joined, and signing out wipes that device's messages. There's no forward secrecy ratchet like Signal's: if someone stole a device's key, they could read that device's past messages. Group calls aren't built yet.

## Layout

```
server/index.js      Express API + WebSocket relay
server/db.js         SQLite schema (node:sqlite)
server/test/         End-to-end protocol tests with a headless client
client/src/lib/      crypto, store (sync, sending, events), media, calls
client/src/components/  UI
```
