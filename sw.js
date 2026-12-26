const C = 'sach-5', F = ['./', 'style.css', 'app.js', 'grade.js', 'chess.js', 'pieces.js', 'openings.json', 'stockfish-19-lite-single.js', 'stockfish-19-lite-single.wasm', 'manifest.json', 'pesiak-180.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(F)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(clients.claim()));
// Network first, so updates arrive; the cache serves when offline
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || e.request.url.endsWith('?check') || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request.url, {cache: 'no-cache'}).then(r => { if (r.ok) { const k = r.clone(); e.waitUntil(caches.open(C).then(c => c.put(e.request, k))) } return r }).catch(() => caches.match(e.request)));
});
