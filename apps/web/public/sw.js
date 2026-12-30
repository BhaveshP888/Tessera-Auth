/* Tessera PWA service worker: offline app shell + static asset + public image caching. */
const CACHE_NAME = 'tessera-shell-v2';
const MEDIA_CACHE_NAME = 'tessera-media-v1';
const MAX_MEDIA_CACHE_ENTRIES = 100;
const MAX_MEDIA_CACHE_ENTRY_BYTES = 512 * 1024;
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon.png',
  '/icon-192.png',
  '/icon-512.png',
];

function isPrivateOrLocalHostname(hostname) {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

async function trimMediaCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_MEDIA_CACHE_ENTRIES) return;
    const toDelete = keys.length - MAX_MEDIA_CACHE_ENTRIES;
    for (let i = 0; i < toDelete; i += 1) {
      await cache.delete(keys[i]);
    }
  } catch {
    // Ignore cache eviction errors.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  const keep = new Set([CACHE_NAME, MEDIA_CACHE_NAME]);
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => !keep.has(key)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Cross-origin public image caching (favicons & OG preview images) with stale-while-revalidate.
  if (url.origin !== self.location.origin) {
    if (
      request.destination !== 'image' ||
      url.protocol !== 'https:' ||
      isPrivateOrLocalHostname(url.hostname)
    ) {
      return;
    }

    event.respondWith(
      caches.open(MEDIA_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then(async (response) => {
            // Only cache CORS-readable OK image responses; skip oversized entries when
            // Content-Length is reported (opaque responses consume ~7 MB padded quota in Chromium).
            if (response && response.ok && response.type !== 'opaque') {
              const contentType = (response.headers.get('content-type') || '').toLowerCase();
              const rawLength = response.headers.get('content-length');
              const byteLength = rawLength ? Number.parseInt(rawLength, 10) : NaN;
              const isImage = contentType.startsWith('image/');
              const isWithinCap = !Number.isFinite(byteLength) || byteLength <= MAX_MEDIA_CACHE_ENTRY_BYTES;
              if (isImage && isWithinCap) {
                await cache.put(request, response.clone());
                void trimMediaCache(cache);
              }
            }
            return response;
          })
          .catch(() => cached || Response.error());

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        return networkPromise;
      }),
    );
    return;
  }

  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js' || url.pathname.startsWith('/s/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          const contentType = response?.headers?.get('content-type') || '';
          if (response && response.ok && !response.redirected && contentType.includes('text/html')) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
            return response;
          }
          // SPA fallback routes (e.g. /share-target) on hosts without rewrites.
          const cachedIndex = await caches.match('/index.html');
          return cachedIndex || response;
        })
        .catch(async () => {
          const cached =
            (await caches.match('/index.html')) ||
            (await caches.match('/')) ||
            (await caches.match(request));
          return cached || new Response('Offline', { status: 503, statusText: 'Offline' });
        }),
    );
    return;
  }

  const isStaticAsset =
    url.pathname.startsWith('/assets/') ||
    /\.(?:js|css|png|svg|ico|woff2?|webmanifest)$/.test(url.pathname);
  if (!isStaticAsset) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        const cachedType = (cached.headers.get('content-type') || '').toLowerCase();
        if (!cachedType.includes('text/html')) {
          return cached;
        }
        // Evict poisoned SPA-fallback HTML cached under a static asset URL.
        void caches.open(CACHE_NAME).then((cache) => cache.delete(request));
      }
      return fetch(request)
        .then((response) => {
          const contentType = (response?.headers?.get('content-type') || '').toLowerCase();
          if (response && response.ok && !contentType.includes('text/html')) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            return response;
          }
          // SPA fallback returned index.html for a deleted hashed chunk — do not cache it.
          if (contentType.includes('text/html')) {
            return Response.error();
          }
          return response;
        })
        .catch(() => Response.error());
    }),
  );
});
