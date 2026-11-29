// Shows phone notifications. It does not cache anything.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* show the plain one */ }
  e.waitUntil(self.registration.showNotification(m.title || 'NeeDoh Inventory', {
    body: m.body || 'Open the app to see what’s new.',
    icon: '/icon-180.png',
    tag: m.tag || undefined,
    renotify: Boolean(m.tag),
    data: { url: typeof m.url === 'string' && m.url.startsWith('/') && !m.url.startsWith('//') ? m.url : '/', chat: m.chat || '' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const { url = '/', chat = '' } = e.notification.data || {};
  e.waitUntil((async () => {
    const path = new URL(url, self.location.origin).pathname;
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const page = pages.find((p) => new URL(p.url).pathname === path);
    if (page) {
      page.postMessage({ chat });
      return page.focus();
    }
    return self.clients.openWindow(url);
  })());
});
