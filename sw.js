// Cache de l'app per poder-la obrir sense connexió. Primer xarxa, si falla, cache.
const CACHE = 'gossip-2.10.0';
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com$/;
const FIREBASE_SDK = /^https:\/\/www\.gstatic\.com\/firebasejs\//;
const ASSETS = ['./', 'index.html', 'app.js', 'api.js', 'style.css', 'firebase-config.js', 'sync.js', 'icon.svg', 'manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const origin = new URL(req.url).origin;
  // Tipografies: primer cache (no canvien), així també es veuen sense connexió
  // Tipografies i el codi de Firebase (versió fixa, no canvia): cache primer
  if (FONTS.test(origin) || FIREBASE_SDK.test(req.url)) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res;
    })));
    return;
  }
  if (origin !== location.origin) return;
  if (new URL(req.url).pathname.endsWith('/version.json')) return; // sempre directe a la xarxa
  // no-cache: sempre pregunta al servidor si el fitxer ha canviat (així les versions noves arriben de seguida)
  e.respondWith(fetch(req, { cache: 'no-cache' }).then(res => {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(req, copy));
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./'))));
});
