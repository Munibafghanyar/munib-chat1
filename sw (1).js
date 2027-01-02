const CACHE = 'munibchat-v3';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'calls.js', 'fb.js', 'config.js', 'manifest.json', 'icon.png', 'icon-192.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

// Opens from the phone's copy at once, and fetches any newer files for next time.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const library = url.host === 'www.gstatic.com';
  if (e.request.method !== 'GET' || (!library && url.origin !== location.origin)) return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const saved = await cache.match(e.request, { ignoreSearch: e.request.mode === 'navigate' });
    if (saved && library) return saved;
    const fresh = fetch(e.request, library ? {} : { cache: 'no-cache' }).then(res => {
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    });
    if (!saved) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    return saved;
  }));
});

self.addEventListener('push', e => {
  const d = e.data?.json().data || {};
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    if (list.some(c => c.visibilityState === 'visible')) return;   // the open app shows it itself
    const call = d.kind === 'call';
    return self.registration.showNotification(d.title || 'Munib Chat', {
      body: d.body || 'New message', icon: 'icon-192.png', badge: 'icon-192.png', tag: d.chatId, renotify: true,
      vibrate: call ? [500, 250, 500, 250, 500] : [200], requireInteraction: call, data: { chatId: d.chatId }
    });
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const chatId = e.notification.data?.chatId || '';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(self.registration.scope));
    if (open) { open.postMessage({ chatId }); return open.focus(); }
    return self.clients.openWindow('./?chat=' + encodeURIComponent(chatId));
  }));
});
