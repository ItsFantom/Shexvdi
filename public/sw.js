// Shexvdi service worker: makes the site installable and opens fast.
// Pages and code are network-first (so updates show up right away); the cache is only a fallback.
const CACHE = 'shexvdi-v1';
const SHELL = ['/', '/style.css', '/app.js', '/sounds.js', '/favicon.svg', '/icons/icon-192.png', '/flags/ge.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // Never intercept live traffic or the large model files.
  if (url.pathname.startsWith('/socket.io') || url.pathname.startsWith('/api/') ||
      url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/models/')) return;

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (SHELL.includes(url.pathname) || url.pathname.startsWith('/flags/'))) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(async () => (await caches.match(req)) || (req.mode === 'navigate' ? caches.match('/') : undefined))
  );
});
