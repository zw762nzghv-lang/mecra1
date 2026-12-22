/* Çevrimdışı kabuk. Önce ağ, olmazsa önbellek: yeni sürüm yüklenince hemen görünür,
   sürüm numarası artırmak gerekmez. Feed, görsel ve senkron isteklerine dokunulmaz. */
const CACHE = 'mecra-3';
const SHELL = [
  './', 'css/app.css', 'manifest.webmanifest', 'icons/mecra.svg', 'icons/mecra-192.png',
  'js/app.js', 'js/config.js', 'js/doc.js', 'js/dom.js', 'js/feeds.js', 'js/store.js', 'js/sync.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const old = (await caches.keys()).filter((k) => k.startsWith('mecra-') && k !== CACHE);
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
    // Açık kalmış eski sürüm sayfaları yenile; eski senkron kuralıyla yazmaya devam etmesinler.
    if (old.length) {
      for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url).catch(() => {});
    }
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = () => cache.match(req.mode === 'navigate' ? './' : req, { ignoreSearch: true });
    const net = fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok && !res.redirected) cache.put(req.mode === 'navigate' ? './' : req, res.clone());
      return res;
    });
    net.catch(() => {});
    // Ağ yavaşsa 3 sn sonra önbellekten aç.
    const slow = new Promise((r) => { setTimeout(r, 3000); }).then(async () => (await cached()) || net);
    try { return await Promise.race([net, slow]); }
    catch { return (await cached()) || Response.error(); }
  })());
});
