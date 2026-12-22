/* Senkron belgesi: tarayıcıdan bağımsız, saf fonksiyonlar (tests/ altında sınanır).

   Her kaydın kendi zaman damgası vardır ve iki kopya birleşirken yeni olan kazanır.
   Silme de damgalı bir kayıttır; bu yüzden telefonda silinen kaynak, tablette eski
   kopyası dursa bile orada da silinir. Sonradan yeniden eklenirse ekleme kazanır.

   sources  url  -> { url, title, type, site, category, icon, t }
   del      url  -> t
   read     hash -> saniye   (artı: okundu, eksi: okunmadıya çevrildi)
   saved    hash -> { t, item }   (item null: kayıttan çıkarıldı)                  */

const MAX_READ = 5000;
export const MAX_SAVED = 300;
const MAX_ICON = 40 * 1024;

export const KEY_RE = /^[A-Za-z0-9-]{12,}$/;   // Worker'daki kuralın aynısı

export const emptyDoc = () => ({ sources: {}, del: {}, read: {}, saved: {}, allIcon: '' });

// 53 bitlik hash (cyrb53): uzun bağlantılar yerine kısa anahtar saklanır.
export function hash(str) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

export const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);

export function hostname(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return String(url); }
}

export function isYouTube(input) {
  const host = hostname(isHttp(input) ? input : 'https://' + input);
  return /(^|\.)(youtube\.com|youtu\.be)$/i.test(host);
}

export function cleanIcon(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (isHttp(s)) return s;
  return /^data:image\//i.test(s) && s.length <= MAX_ICON ? s : '';
}

const num = (v) => (Number.isFinite(v) ? v : 0);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export function cleanSource(s) {
  if (!isObj(s) || !isHttp(s.url)) return null;
  return {
    url: s.url,
    title: String(s.title || hostname(s.url)),
    type: s.type === 'youtube' || isYouTube(s.url) ? 'youtube' : 'rss',
    site: String(s.site || hostname(s.url)),
    category: s.category ? String(s.category).trim() : '',
    icon: cleanIcon(s.icon),
    t: num(s.t),
  };
}

function cleanSaved(it) {
  if (!isObj(it) || !isHttp(it.link)) return null;
  return {
    title: String(it.title || ''), link: it.link, summary: String(it.summary || ''),
    date: num(it.date), videoId: String(it.videoId || ''),
    thumb: isHttp(it.thumb) ? it.thumb : '',
    kind: ['video', 'short'].includes(it.kind) ? it.kind : 'article',
    sourceTitle: String(it.sourceTitle || ''),
  };
}

/* Buluttaki ya da localStorage'daki ham JSON → belge.
   Eski sürümün (v2) damgasız kayıtları da okunur: kaynak 0, silme 1 sayılır. Böylece
   eski sürümde silinmiş kaynak silinmiş kalır, yeni yapılan her değişiklik ikisini de geçer. */
export function fromWire(raw) {
  const d = emptyDoc();
  if (!isObj(raw)) return d;

  for (const s of Array.isArray(raw.sources) ? raw.sources : []) {
    const c = cleanSource(s);
    if (c) d.sources[c.url] = c;
  }
  if (isObj(raw.del)) {
    for (const [url, t] of Object.entries(raw.del)) d.del[url] = num(t);
  } else {
    for (const url of Array.isArray(raw.deleted) ? raw.deleted : []) d.del[url] = 1;
  }
  if (isObj(raw.r)) {
    for (const [k, t] of Object.entries(raw.r)) if (num(t)) d.read[k] = num(t);
  } else {
    // Eski liste en eskiden yeniye sıralıydı; sırayı küçük damga olarak koru.
    (Array.isArray(raw.read) ? raw.read : []).forEach((id, i) => { d.read[hash(String(id))] = i + 1; });
  }
  if (isObj(raw.saved)) {
    for (const [k, v] of Object.entries(raw.saved)) {
      if (isObj(v)) d.saved[k] = { t: num(v.t), item: cleanSaved(v.item) };
    }
  }
  d.allIcon = cleanIcon(raw.allIcon);
  return tidy(d);
}

// Belge → saklanacak JSON. `id` ve `deleted` eski sürüm açık kalmış cihazlar içindir.
export function toWire(d) {
  const byKey = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  return {
    v: 3,
    sources: Object.values(byKey(d.sources)).map((s) => ({ id: hash(s.url), ...s })),
    del: byKey(d.del),
    deleted: Object.keys(d.del).sort(),
    r: byKey(d.read),
    saved: byKey(d.saved),
    allIcon: d.allIcon,
  };
}

// Eşit damgada `b` (gelen) kazanır; iki taraf da buluta uyduğu için sonuç aynılaşır.
export function merge(a, b) {
  const d = emptyDoc();
  const join = (key, stamp) => {
    d[key] = { ...a[key] };
    for (const [k, v] of Object.entries(b[key])) {
      if (!(k in d[key]) || stamp(v) >= stamp(d[key][k])) d[key][k] = v;
    }
  };
  join('sources', (s) => s.t);
  join('del', (t) => t);
  join('read', Math.abs);
  join('saved', (s) => s.t);
  d.allIcon = b.allIcon || a.allIcon;
  return tidy(d);
}

function tidy(d) {
  for (const [url, t] of Object.entries(d.del)) {
    const s = d.sources[url];
    if (!s) continue;
    if (s.t > t) delete d.del[url]; else delete d.sources[url];
  }
  d.read = newest(d.read, MAX_READ, Math.abs);
  const live = {}, gone = {};
  for (const [k, v] of Object.entries(d.saved)) (v.item ? live : gone)[k] = v;
  d.saved = { ...newest(live, MAX_SAVED, (v) => v.t), ...newest(gone, MAX_SAVED, (v) => v.t) };
  return d;
}

function newest(obj, max, stamp) {
  const list = Object.entries(obj);
  if (list.length <= max) return obj;
  list.sort((x, y) => stamp(y[1]) - stamp(x[1]) || (x[0] < y[0] ? -1 : 1));
  return Object.fromEntries(list.slice(0, max));
}

export const same = (a, b) => JSON.stringify(toWire(a)) === JSON.stringify(toWire(b));

/* --- Yerel değişiklikler. Damga her zaman öncekinden büyüktür; cihaz saati geri
       kalmış olsa bile son yapılan işlem kazanır. --- */
const after = (...prev) => Math.max(Date.now(), ...prev.map((p) => num(p) + 1));

export function putSource(d, source) {
  const s = cleanSource(source);
  if (!s) return null;
  s.t = after(d.sources[s.url]?.t, d.del[s.url]);
  delete d.del[s.url];
  return (d.sources[s.url] = s);
}

export function dropSource(d, url) {
  d.del[url] = after(d.sources[url]?.t, d.del[url]);
  delete d.sources[url];
}

export function setRead(d, id, on) {
  const t = Math.max(Math.floor(Date.now() / 1000), Math.abs(d.read[id] || 0) + 1);
  d.read[id] = on ? t : -t;
}
export const isRead = (d, id) => d.read[id] > 0;

export function setSaved(d, id, item) {
  d.saved[id] = { t: after(d.saved[id]?.t), item: item ? cleanSaved(item) : null };
}
export const isSaved = (d, id) => !!d.saved[id]?.item;
