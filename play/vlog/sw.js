const CACHE_NAME = 'haru-vlog-v25';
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
  './lib/qrcode-generator.js',
  './lib/jsQR.js',
  './supabase-config.js',
  './share.js',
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

// 폰 알림을 누르면 앱을 열고 카메라로 바로 간다
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || './index.html?go=camera', self.location.href).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('navigate' in c && 'focus' in c) {
          return c.navigate(target).then((w) => (w || c).focus()).catch(() => c.focus());
        }
      }
      return self.clients.openWindow(target);
    })
  );
});
