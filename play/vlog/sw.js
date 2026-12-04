const CACHE_NAME = 'haru-vlog-v18';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './icons.js',
  './bgm-list.js',
  './db.js',
  './vlog-engine.js',
  './media-fix.js',
  './lib/mediabunny.min.js',
  './app.js',
  './manifest.json',
  './fonts/Pretendard-Light.woff2',
  './fonts/Pretendard-Medium.woff2',
  './fonts/Pretendard-SemiBold.woff2',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // 배경음악은 한 번 들은 곡을 폰에 저장해 두고 인터넷 없이도 쓴다
  if (url.pathname.includes('/bgm/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(event.request).then(
          (cached) =>
            cached ||
            fetch(event.request).then((res) => {
              if (res.ok) cache.put(event.request, res.clone());
              return res;
            })
        )
      )
    );
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
