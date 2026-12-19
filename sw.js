/* ====================================================
   SERVICE WORKER — Robust Offline Support
   ====================================================
   Strategy:
   - On install: pre-cache all app shell files (HTML/CSS/JS/images/audio).
   - On first online run: cache ALL fetched resources including:
     * Google Fonts CSS (from fonts.googleapis.com)
     * Google Fonts WOFF2 files (from fonts.gstatic.com)
   - On subsequent runs (online or offline): serve from cache first.
   - Use both standard responses AND opaque (no-cors) ones to ensure
     cross-origin font files cache even when CORS is unfriendly.
   ==================================================== */

const CACHE_NAME = 'card-game-v8';

// Pre-cached app assets (relative paths only — same origin)
const APP_ASSETS = [
  './',
  './index.html',
  './style.css',
  './game.js',
  './hand-control.js',
  './settings.js',
  './images/001.jpeg',
  './images/card_2.jpeg',
  './images/card_3.jpeg',
  './images/card_4.jpeg',
  './images/card_5.jpeg',
  './images/card_6.jpeg',
  './images/card_7.jpeg',
  './images/card_8.jpeg',
  './images/card_9.jpeg',
  './images/card_10.jpeg',
  './images/card_J.jpeg',
  './images/card_Q.jpeg',
  './images/card_K.jpeg',
  './images/card_A.jpeg',
  './audio/voice_2.wav',
  './audio/voice_3.wav',
  './audio/voice_4.wav',
  './audio/voice_5.wav',
  './audio/voice_6.wav',
  './audio/voice_7.wav',
  './audio/voice_8.wav',
  './audio/voice_9.wav',
  './audio/voice_10.wav',
  './audio/voice_J.wav',
  './audio/voice_Q.wav',
  './audio/voice_K.wav',
  './audio/voice_A.wav'
];

// Cross-origin assets we want to cache when first encountered
const EXTERNAL_PREFIXES = [
  'https://fonts.googleapis.com/',
  'https://fonts.gstatic.com/'
];

// Hand-control libraries (MediaPipe). These are loaded with CORS (ES module / wasm /
// model), so they must NOT be turned into opaque no-cors requests.
const LIB_PREFIXES = [
  'https://cdn.jsdelivr.net/npm/@mediapipe/',
  'https://storage.googleapis.com/mediapipe-models/'
];
function isLibCacheable(url) {
  return LIB_PREFIXES.some((p) => url.startsWith(p));
}

function isExternalCacheable(url) {
  return EXTERNAL_PREFIXES.some((p) => url.startsWith(p));
}

// ---------- INSTALL ----------
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      // Cache each app asset individually so one missing file doesn't break install
      await Promise.all(
        APP_ASSETS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch((err) => {
            console.warn('SW install: skipped', url, err && err.message);
          })
        )
      );
    })
  );
  self.skipWaiting();
});

// ---------- ACTIVATE ----------
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) return caches.delete(key);
        })
      )
    )
  );
  self.clients.claim();
});

// ---------- FETCH ----------
// Same-origin files (html/css/js/images/audio): NETWORK-FIRST. When online the
// browser revalidates with the server (cache: 'no-cache'), so replacing an image
// or voice file in the repo shows up on the next load; the fresh copy is stored
// in the cache. When offline, the cached copy is used.
// Fonts / libraries (cross-origin): cache-first.

// Build a 206 answer from a cached full file (Safari asks audio for byte ranges)
async function rangeFromCache(req, cached) {
  const range = req.headers.get('range');
  if (!range || !cached || cached.status !== 200) return cached;
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  if (!m) return cached;
  const buf = await cached.arrayBuffer();
  const start = m[1] ? parseInt(m[1], 10) : 0;
  const end = m[2] ? Math.min(parseInt(m[2], 10), buf.byteLength - 1) : buf.byteLength - 1;
  return new Response(buf.slice(start, end + 1), {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': cached.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${buf.byteLength}`,
      'Content-Length': String(end - start + 1)
    }
  });
}

function offlineFallback(req) {
  if (req.destination === 'document' || req.mode === 'navigate') return caches.match('./index.html');
  if (req.destination === 'image') {
    return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
      { headers: { 'Content-Type': 'image/svg+xml' } });
  }
  return new Response('', { status: 504, statusText: 'Offline' });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = req.url;

  // ----- same-origin: network-first -----
  if (url.startsWith(self.location.origin)) {
    event.respondWith((async () => {
      try {
        const res = await fetch(new Request(req, { cache: 'no-cache' }));
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(url, clone)).catch(() => {});
        }
        return res;
      } catch (err) {
        const cached = await caches.match(url, { ignoreSearch: true }) || await caches.match(req);
        if (cached) return rangeFromCache(req, cached);
        return offlineFallback(req);
      }
    })());
    return;
  }

  // ----- cross-origin (fonts, MediaPipe): cache-first -----
  const isFontReq = isExternalCacheable(url);
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      const fetchReq = isFontReq
        ? new Request(url, { mode: 'no-cors', credentials: 'omit' })
        : req;
      return fetch(fetchReq)
        .then((response) => {
          if (response && (response.status === 200 || response.type === 'opaque')) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone).catch(() => {}));
          }
          return response;
        })
        .catch(() => offlineFallback(req));
    })
  );
});

// ---------- MESSAGE (manual cache-warming hook) ----------
// Page can post {type: 'WARM_CACHE', urls: [...]} to force-cache extras
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'WARM_CACHE' && Array.isArray(data.urls)) {
    event.waitUntil(
      caches.open(CACHE_NAME).then((cache) =>
        Promise.all(
          data.urls.map((url) =>
            cache.add(url).catch(() => { /* ignore individual failures */ })
          )
        )
      )
    );
  }
});
