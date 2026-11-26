// Type-to-Beat service worker: hashed assets are cached forever (content-
// addressed), navigations go network-first with a cache fallback so the game
// still opens offline. API calls are never cached.
const CACHE = 'type-to-beat-v2';

// The first visit loads the page before this worker controls it, so cache the
// app shell (page, script, styles, font, icons) here to open offline right away.
// Songs aren't precached; they're cached as the game fetches them.
async function cacheShell() {
  const cache = await caches.open(CACHE);
  const page = await fetch('/', { cache: 'no-cache' });
  if (!page.ok) return;
  const html = await page.clone().text();
  await cache.put('/', page);
  const files = new Set(['/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png']);
  for (const [path] of html.matchAll(/\/assets\/[^"']+\.(?:js|css)/g)) files.add(path);
  for (const path of [...files].filter((f) => f.endsWith('.css'))) {
    const css = await (await fetch(path)).text();
    for (const [font] of css.matchAll(/\/assets\/[^"')]+\.(?:otf|woff2?)/g)) files.add(font);
  }
  await Promise.all([...files].map((f) => cache.add(f).catch(() => {})));
}

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(cacheShell().catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    e.respondWith(
      caches.open(CACHE).then(async (cache) => {
        // these files are the same for every request; a server's Vary header
        // (e.g. Origin) must not hide the copy cached at install
        const hit = await cache.match(e.request, { ignoreVary: true });
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res.ok) cache.put(e.request, res.clone());
        return res;
      }),
    );
    return;
  }

  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) caches.open(CACHE).then((cache) => cache.put(e.request, res.clone()));
        return res;
      })
      .catch(async () => (await caches.match(e.request, { ignoreVary: true })) ?? (await caches.match('/', { ignoreVary: true })) ?? Response.error()),
  );
});
