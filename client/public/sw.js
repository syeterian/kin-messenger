// Klei service worker: push notifications only. No message content is ever in a push;
// the server can't read messages, so it only says who wrote.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { title: 'Klei', body: 'New message' }; }
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!d.sos && wins.some((w) => w.visibilityState === 'visible')) return;
    await self.registration.showNotification(d.title || 'Klei', {
      body: d.body || 'New message', tag: d.tag, icon: '/apple-touch-icon.png', badge: '/icon-192.png', data: { chatId: d.chatId },
      ...(d.sos ? { requireInteraction: true, renotify: true, vibrate: [600, 200, 600, 200, 600, 200, 600] } : {}),
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const chatId = e.notification.data?.chatId;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins[0]) { await wins[0].focus(); if (chatId) wins[0].postMessage({ chatId }); return; }
    await self.clients.openWindow(chatId ? `/?chat=${encodeURIComponent(chatId)}` : '/');
  })());
});
