// Tek yerden değişen ayarlar.
const WORKER = 'https://mecra-proxy.mecra-talha.workers.dev';

export const CONFIG = {
  SYNC: WORKER + '/kv',
  YTKIND: WORKER + '/ytkind',

  // Sırayla denenir; biri olmazsa sonraki. Sonuncusu doğrudan bağlantıdır.
  PROXIES: [
    (url) => WORKER + '/?url=' + encodeURIComponent(url),
    (url) => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url),
    (url) => 'https://api.codetabs.com/v1/proxy/?quest=' + encodeURIComponent(url),
    (url) => url,
  ],
  FETCH_TIMEOUT: 12000,
  PARALLEL: 8,

  PER_SOURCE: 60,
  TOTAL_ITEMS: 400,

  // Kaynak/kayıt değişikliği hızlı, okundu işareti toplu yazılır
  // (Cloudflare KV ücretsiz planda günde 1000 yazma hakkı var).
  PUSH_FAST: 800,
  PUSH_SLOW: 8000,
  PULL_EVERY: 45000,
};
