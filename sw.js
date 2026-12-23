// 오프라인에서도 열리게 앱 파일을 기기에 저장해요.
// 앱 파일을 고치면 아래 SHELL 버전 숫자를 올려 주세요. (사전은 따로 저장돼서 다시 받지 않아요)
const SHELL = 'uta-shell-v2';
const DICT = 'uta-dict-v1';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'vendor/kuromoji/kuromoji.js', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL && k !== DICT).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const big = u.pathname.includes('/vendor/kuromoji/dict/') || u.pathname.endsWith('/data/dict.json');
  e.respondWith(caches.open(big ? DICT : SHELL).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(e.request);
      if (res.ok) c.put(e.request, res.clone());
      return res;
    } catch (err) {
      if (e.request.mode === 'navigate') return (await c.match('index.html')) || Response.error();
      throw err;
    }
  }));
});
