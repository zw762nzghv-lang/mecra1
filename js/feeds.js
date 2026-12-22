// Ağ + ayrıştırma: adres çözme, feed çekme, RSS/Atom okuma, Short tespiti.
import { CONFIG } from './config.js';
import { hash, hostname, isHttp, isYouTube } from './doc.js';

/* ---------- Ağ ---------- */
async function get(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), CONFIG.FETCH_TIMEOUT);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Proxy'leri sırayla dener. `read` yanıtı işler; işleyemezse sonraki proxy'ye geçilir
// (bazı proxy'ler hata sayfasını 200 koduyla döndürüyor).
async function viaProxy(url, read = (t) => t) {
  let last;
  for (const wrap of CONFIG.PROXIES) {
    try {
      const text = await get(wrap(url));
      if (!text.trim()) throw new Error('boş yanıt');
      return read(text);
    } catch (e) { last = e; }
  }
  throw last;
}

export function fetchFeed(url) {
  return viaProxy(url, (text) => {
    const feed = parseFeed(text, url);
    if (!feed) throw new Error('geçerli bir feed değil');
    return feed;
  });
}

/* ---------- Adres → kaynak ---------- */
export async function resolve(input) {
  let url = input.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try { new URL(url); } catch { throw new Error('Adres geçerli görünmüyor.'); }

  if (isYouTube(url)) return resolveYouTube(url);

  let text;
  try { text = await viaProxy(url); } catch { throw new Error('Siteye ulaşılamadı. Adresi kontrol et.'); }
  let feed = parseFeed(text, url);
  if (!feed) {
    const found = discover(text, url);
    if (!found) throw new Error('Bu sitede RSS bulunamadı. Varsa doğrudan RSS adresini yapıştır.');
    url = found;
    try { feed = await fetchFeed(url); } catch { throw new Error('Sitenin RSS adresi bulundu ama okunamadı.'); }
  }
  return { url, type: 'rss', title: feed.title || hostname(url), site: hostname(url), icon: '' };
}

async function resolveYouTube(url) {
  const feedId = url.match(/[?&]channel_id=(UC[\w-]{20,})/)?.[1];
  let id = feedId || url.match(/\/channel\/(UC[\w-]{20,})/)?.[1];
  let icon = '';
  try {
    const html = await viaProxy(id ? 'https://www.youtube.com/channel/' + id : url);
    id ||= (html.match(/"externalId":"(UC[\w-]{20,})"/) || html.match(/"channelId":"(UC[\w-]{20,})"/)
      || html.match(/\/channel\/(UC[\w-]{20,})/))?.[1];
    icon = avatarOf(html);
  } catch { /* avatar isteğe bağlı; kimlik yoksa aşağıda hata verilir */ }
  if (!id) throw new Error('YouTube kanalı bulunamadı. Kanalın sayfa adresini yapıştır.');

  const feedUrl = 'https://www.youtube.com/feeds/videos.xml?channel_id=' + id;
  let feed;
  try { feed = await fetchFeed(feedUrl); } catch { throw new Error('Kanal bulundu ama videoları okunamadı. Biraz sonra yeniden dene.'); }
  return { url: feedUrl, type: 'youtube', title: feed.title || 'YouTube kanalı', site: 'youtube.com', icon };
}

function avatarOf(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const og = doc.querySelector('meta[property="og:image"]')?.content;
  if (isHttp(og)) return og;
  const m = html.match(/"avatar":\{"thumbnails":\[\{"url":"([^"]+)"/)?.[1]?.replace(/\\\//g, '/');
  return isHttp(m) ? m : '';
}

function discover(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const link = doc.querySelector('link[rel~="alternate"][type="application/rss+xml"], link[rel~="alternate"][type="application/atom+xml"]');
  return absolute(link?.getAttribute('href'), base);
}

function absolute(href, base) {
  if (!href) return '';
  try { const u = new URL(href.trim(), base).href; return isHttp(u) ? u : ''; } catch { return ''; }
}

/* ---------- Ayrıştırma ---------- */
function plain(html) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style').forEach((n) => n.remove());
  return doc.body.textContent.replace(/\s+/g, ' ').trim();
}

// Feed değilse null.
export function parseFeed(text, feedUrl) {
  const xml = new DOMParser().parseFromString(text.trim(), 'text/xml');
  if (xml.querySelector('parsererror')) return null;
  const root = xml.documentElement.localName.toLowerCase();
  if (!['rss', 'feed', 'rdf'].includes(root)) return null;

  const atom = root === 'feed';
  const head = atom ? xml.documentElement : xml.querySelector('channel');
  const nodes = [...xml.getElementsByTagName('*')].filter((n) => n.localName === (atom ? 'entry' : 'item'));
  return {
    title: plain(child(head, 'title')),
    items: nodes.map((n) => toItem(n, feedUrl)).filter((it) => it.link),
  };
}

// Doğrudan çocuklarda ada göre ara; ön ekli (media:title) eşi yerine ön eksizi tercih et.
function child(el, ...names) {
  for (const name of names) {
    const hits = [...(el?.children || [])].filter((n) => n.localName === name);
    const hit = hits.find((n) => !n.prefix) || hits[0];
    if (hit?.textContent.trim()) return hit.textContent.trim();
  }
  return '';
}

function toItem(el, feedUrl) {
  const kids = [...el.children];
  const links = kids.filter((n) => n.localName === 'link');
  const alt = links.find((l) => l.getAttribute('href') && (l.getAttribute('rel') || 'alternate') === 'alternate');
  const guid = child(el, 'guid');
  const rawLink = links.find((l) => l.textContent.trim())?.textContent.trim()
    || alt?.getAttribute('href') || (isHttp(guid) ? guid : '');

  const rawTitle = child(el, 'title');
  const when = child(el, 'published', 'pubDate', 'updated', 'date');
  const html = child(el, 'description', 'summary', 'encoded', 'content');
  const link = absolute(rawLink, feedUrl);
  const videoId = child(el, 'videoId') || videoIdOf(link);
  const summary = plain(html);

  return {
    // Eski sürümle aynı kimlik kaynağı: okundu işaretleri korunur.
    id: hash((rawLink || rawTitle + when).trim()),
    title: plain(rawTitle) || 'Başlıksız',
    link,
    summary: summary.length > 260 ? summary.slice(0, 260).trimEnd() + '…' : summary,
    date: Date.parse(when) || 0,
    videoId,
    thumb: videoId ? '' : imageOf(el, html, feedUrl),
  };
}

function videoIdOf(link) {
  return isYouTube(link) ? link.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})/)?.[1] || '' : '';
}

function imageOf(el, html, base) {
  const all = [...el.getElementsByTagName('*')];
  const isImg = (n) => n.getAttribute('medium') === 'image' || /^image\//.test(n.getAttribute('type') || '');
  const hit = all.find((n) => n.localName === 'thumbnail' && n.getAttribute('url'))
    || all.find((n) => ['content', 'enclosure'].includes(n.localName) && n.getAttribute('url') && isImg(n));
  if (hit) return absolute(hit.getAttribute('url'), base);
  const full = html + child(el, 'encoded', 'content');
  const img = new DOMParser().parseFromString(full, 'text/html').querySelector('img[src]');
  return absolute(img?.getAttribute('src'), base);
}

/* ---------- Toplu yenileme ---------- */
export async function pool(list, size, work) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => {
    while (i < list.length) await work(list[i++]);
  }));
}

/* ---------- Short tespiti ----------
   YouTube feed'i çoğu Short'u /shorts/ bağlantısıyla verir; kalanı Worker'a sorulur.
   Bilinemezse null döner ve sonraki yenilemede yeniden denenir. */
export async function probeShort(videoId) {
  try {
    const { kind } = JSON.parse(await get(CONFIG.YTKIND + '?id=' + encodeURIComponent(videoId)));
    return kind === 'short' || kind === 'long' ? kind : null;
  } catch { return null; }
}
