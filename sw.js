// Helm shell v47. Cache name is derived from SW_VERSION so a new worker
// version is a new cache; activate deletes every older cache. The
// client (index.html) reloads an already-open page ONCE, guarded by a
// sessionStorage flag, when a new worker takes control (controllerchange).
// An old shell therefore survives only as an already-open page, never as
// a silent fresh load.
// Page loads go to the network first, so the first frame is always the
// deployed shell. Cache-first painted the previous release (its colours
// included) until the new worker reloaded the page. Offline, on a server
// error, or after NAV_WAIT_MS without an answer, the cached shell opens.
const SW_VERSION = 'v47';
const CACHE = 'helm-shell-' + SW_VERSION;
const ASSETS = ['./', './index.html', './manifest.webmanifest', './icons/icon-192.png?v=20270102', './icons/icon-512.png?v=20270102', './icons/icon-180.png?v=20270102', './icons/icon-padded.svg?v=20270102', './icons/favicon-32.png?v=20270102'];
const NAV_WAIT_MS = 3000;
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // Never touch cross-origin requests or anything carrying credentials: the realtime stream and the token exchange
  // go to the projection outlet with an Authorization header and must not pass through or into the cache (ADR-0002 §4.1).
  if (new URL(e.request.url).origin !== self.location.origin) return;
  if (e.request.headers.has('Authorization')) return;
  // Live data is answered by the service or not at all: a cached count would look current.
  if (/^\/(?:api\/|health$)/.test(new URL(e.request.url).pathname)) return;
  // Snapshot JSON is never cached by the service worker: the app fetches it
  // with cache:'no-store' and keeps its own last-good copy in localStorage.
  if (e.request.url.endsWith('.json')) return;
  if (e.request.mode === 'navigate') {
    const shell = () => caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || caches.match('./index.html'));
    const net = fetch(e.request, { cache: 'no-cache' });
    const late = new Promise((r) => setTimeout(r, NAV_WAIT_MS)).then(shell);
    e.respondWith(Promise.race([net.then((res) => (res.status >= 500 ? shell().then((hit) => hit || res) : res)), late.then((hit) => hit || net)]).catch(shell));
    return;
  }
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
    return res;
  }).catch(() => caches.match('./index.html'))));
});
