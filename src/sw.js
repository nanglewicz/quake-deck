// Quake Deck's offline helper. The build fills in BUILD and FILES.
const BUILD = '__BUILD__';
const FILES = __FILES__;
const SITE = `quake-deck-site-${BUILD}`;
const API = 'quake-deck-data';
const API_HOSTS = ['earthquake.usgs.gov', 'www.seismicportal.eu'];
const API_KEEP = 24;

self.addEventListener('install', (event) => {
  // One missing file must not stop the install, so each is added on its own.
  event.waitUntil(caches.open(SITE).then((cache) => Promise.all(FILES.map((f) => cache.add(f).catch(() => {})))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('quake-deck-site-') && n !== SITE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

/** Newest answer from the network, and the saved one only when the network fails. */
async function networkFirst(request, cacheName, { stamp = false } = {}) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) {
      await cache.put(request, response.clone());
      if (stamp) await trim(cache);
    }
    return response;
  } catch (err) {
    const saved = await cache.match(request, { ignoreSearch: !stamp });
    if (!saved) throw err;
    if (!stamp) return saved;
    // The page can tell that this is not fresh.
    const headers = new Headers(saved.headers);
    headers.set('x-quake-offline', '1');
    return new Response(saved.body, { status: saved.status, headers });
  }
}

async function trim(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - API_KEEP)).map((k) => cache.delete(k)));
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    // A link with filters in it is still the same page.
    event.respondWith(networkFirst(request, SITE).catch(() => caches.match(request.mode === 'navigate' ? 'index.html' : request, { ignoreSearch: true })));
  } else if (API_HOSTS.includes(url.hostname)) {
    event.respondWith(networkFirst(request, API, { stamp: true }));
  }
});
