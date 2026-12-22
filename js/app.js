// Uygulama: durum, eylemler ve çizim.
import { CONFIG } from './config.js';
import { hash, cleanIcon, isHttp, hostname, putSource, dropSource, setRead, isRead, setSaved, isSaved, MAX_SAVED } from './doc.js';
import { store } from './store.js';
import { createSync } from './sync.js';
import { fetchFeed, resolve, probeShort, pool } from './feeds.js';
import { $, h, icon, swap, toast, ago } from './dom.js';

const LOOSE = 'Kategorisiz';
const NEW_CAT = '\u0000yeni';
const INK = '#14171f';

// Kategori renkleri: [zemin, üstündeki yazı]. Sarı "Hepsi"ye ayrılmıştır.
const PALETTE = [
  ['#ff5f42', INK], ['#2456f5', '#fff'], ['#1fbf75', INK], ['#ff8dbd', INK],
  ['#7a3ee6', '#fff'], ['#ff9f2e', INK], ['#4cc6f4', INK], ['#b9de35', INK],
];
const YELLOW = ['#ffcf24', INK];
const PINK = ['#ff8dbd', INK];
const GREY = ['#b4bdcc', INK];

const VIEWS = {
  akis: { title: 'Hepsi', color: YELLOW },
  kayitli: { title: 'Kaydedilenler', color: PINK },
  kaynaklar: { title: 'Kaynaklar', color: ['#4cc6f4', INK] },
  esitleme: { title: 'Eşitleme', color: ['#1fbf75', INK] },
};


const ui = { view: 'akis', cat: null, src: null, short: false, query: '', showRead: false, loading: false, done: 0, total: 0, failed: new Set(), sync: 'off', synced: 0 };

/* ------------------------------ Seçiciler ------------------------------ */
const sources = () => Object.values(store.doc.sources).sort((a, b) => a.title.localeCompare(b.title, 'tr'));
const catOf = (s) => s.category || LOOSE;
const low = (s) => s.toLocaleLowerCase('tr');

let cats = [];              // [{ name, color, sources }]
let counts = new Map();     // kaynak url → okunmamış sayısı

function derive() {
  const map = new Map();
  for (const s of sources()) {
    const k = low(catOf(s));
    if (!map.has(k)) map.set(k, { name: catOf(s), sources: [] });
    map.get(k).sources.push(s);
  }
  const loose = low(LOOSE);
  cats = [...map.values()].sort((a, b) => (low(a.name) === loose) - (low(b.name) === loose) || a.name.localeCompare(b.name, 'tr'));

  // Renk addan gelir: her cihazda aynıdır. Çakışırsa boştaki sonraki renk.
  const used = new Set();
  for (const c of cats) {
    if (low(c.name) === loose) { c.color = GREY; continue; }
    let i = parseInt(hash(low(c.name)).slice(-4), 36) % PALETTE.length;
    for (let n = 0; used.has(i) && n < PALETTE.length; n++) i = (i + 1) % PALETTE.length;
    used.add(i);
    c.color = PALETTE[i];
  }

  counts = new Map();
  for (const it of store.items) {
    if (kindOf(it) !== 'short' && !isRead(store.doc, it.id)) counts.set(it.src, (counts.get(it.src) || 0) + 1);
  }
  if (ui.src && !store.doc.sources[ui.src]) ui.src = null;
  if (ui.cat && !findCat(ui.cat)) { ui.cat = null; ui.src = null; }
}
const findCat = (name) => cats.find((c) => low(c.name) === low(name));
const colorOf = (s) => (s && findCat(catOf(s))?.color) || GREY;
const unread = (list) => list.reduce((n, s) => n + (counts.get(s.url) || 0), 0);
const tint = ([c, on]) => ({ '--c': c, '--on': on });
const short99 = (n) => (n > 99 ? '99+' : String(n));

function kindOf(it) {
  if (!it.videoId) return 'article';
  return it.link.includes('/shorts/') || store.ytKind[it.videoId] === 'short' ? 'short' : 'video';
}

// Kategori, kaynak ve arama süzgeci.
function scoped() {
  let list = store.items;
  if (ui.src) list = list.filter((it) => it.src === ui.src);
  else if (ui.cat) {
    const urls = new Set(findCat(ui.cat).sources.map((s) => s.url));
    list = list.filter((it) => urls.has(it.src));
  }
  const q = low(ui.query.trim());
  if (q) list = list.filter((it) => low(it.title + ' ' + it.summary + ' ' + (store.doc.sources[it.src]?.title || '')).includes(q));
  return list;
}

// Shorts yalnız kendi sekmesinde durur; sadece Shorts yayınlayan kaynakta ise doğrudan gösterilir.
function inView() {
  const list = scoped();
  const shorts = list.filter((it) => kindOf(it) === 'short');
  if (ui.short) return shorts;
  return shorts.length === list.length && (ui.cat || ui.src) ? shorts : list.filter((it) => kindOf(it) !== 'short');
}

/* ------------------------------ Senkron ------------------------------ */
const sync = createSync({
  endpoint: CONFIG.SYNC,
  getDoc: () => store.doc,
  setDoc: applyDoc,
  onStatus(s) {
    ui.sync = s;
    if (s === 'ok') ui.synced = Date.now();
    drawSync();
  },
});

// Dışarıdan (bulut / başka sekme) gelen belge.
function applyDoc(doc) {
  const had = store.doc.sources;
  store.doc = doc;
  store.saveDoc();
  store.items = store.items.filter((it) => doc.sources[it.src]);
  draw();
  const added = Object.keys(doc.sources).filter((url) => !had[url]);
  if (added.length) refresh(added);
}

// Bu cihazda yapılan değişiklik.
function changed(delay = CONFIG.PUSH_FAST) {
  store.saveDoc();
  sync.schedule(delay);
}

/* ------------------------------ Yenileme ------------------------------ */
const queue = new Set();
let refreshing = null;

function refresh(urls) {
  for (const u of Array.isArray(urls) ? urls : Object.keys(store.doc.sources)) queue.add(u);
  refreshing ||= work().finally(() => { refreshing = null; });
  return refreshing;
}

async function work() {
  ui.loading = true;
  ui.done = 0;
  while (queue.size) {
    const batch = [...queue];
    queue.clear();
    ui.total = batch.length;
    ui.done = 0;
    drawStatus();
    const fresh = new Map();
    await pool(batch, CONFIG.PARALLEL, async (url) => {
      try {
        const { items } = await fetchFeed(url);
        fresh.set(url, items.slice(0, CONFIG.PER_SOURCE).map((it) => ({ ...it, src: url })));
        ui.failed.delete(url);
      } catch { ui.failed.add(url); }     // ulaşılamayan kaynağın eski öğeleri kalır
      ui.done++;
      drawStatus();
    });
    const seen = new Set();
    store.items = [...[...fresh.values()].flat(), ...store.items.filter((it) => !fresh.has(it.src))]
      .filter((it) => store.doc.sources[it.src] && !seen.has(it.id) && seen.add(it.id))
      .sort((a, b) => b.date - a.date)
      .slice(0, CONFIG.TOTAL_ITEMS);
    if (fresh.size) { store.refreshed = Date.now(); store.saveRefreshed(); }
    store.saveItems();
  }
  ui.loading = false;
  draw();
  learnShorts();
}

async function learnShorts() {
  const ids = [...new Set(store.items.filter((it) => it.videoId && !store.ytKind[it.videoId] && !it.link.includes('/shorts/')).map((it) => it.videoId))];
  if (!ids.length) return;
  let found = false;
  await pool(ids, 4, async (id) => {
    const kind = await probeShort(id);
    if (kind) store.ytKind[id] = kind;
    if (kind === 'short') found = true;
  });
  store.saveItems();
  if (found) draw();
}

/* ------------------------------ Eylemler ------------------------------ */
function markRead(ids, on = true) {
  for (const id of ids) setRead(store.doc, id, on);
  changed(CONFIG.PUSH_SLOW);
}

function readOne(it, card) {
  if (isRead(store.doc, it.id)) return;
  markRead([it.id]);
  derive();
  drawNav();
  drawFeedHead();
  toast('Okundu', () => { markRead([it.id], false); draw(); });
  if (ui.showRead) { card.classList.add('read'); card.querySelector('.act-read')?.remove(); return; }

  const next = card.nextElementSibling?.querySelector('.act-read');
  if (card.contains(document.activeElement)) next?.focus({ preventScroll: true });
  card.style.height = card.offsetHeight + 'px';
  void card.offsetHeight;
  card.classList.add('leaving');
  setTimeout(() => {
    const day = card.closest('.day');
    card.remove();
    if (day && !day.querySelector('.item')) day.remove();
    if (!$('#feed .item')) drawFeed();
  }, 260);
}

function readAll() {
  const ids = inView().filter((it) => !isRead(store.doc, it.id)).map((it) => it.id);
  if (!ids.length) return;
  markRead(ids);
  draw();
  toast(`${ids.length} içerik okundu`, () => { markRead(ids, false); draw(); });
}

function toggleSave(id, item) {
  const old = store.doc.saved[id]?.item;
  if (!old && Object.values(store.doc.saved).filter((s) => s.item).length >= MAX_SAVED) {
    toast(`En çok ${MAX_SAVED} içerik kaydedilebilir. Önce birkaçını çıkar.`);
    return;
  }
  setSaved(store.doc, id, old ? null : item);
  changed();
  draw();
  toast(old ? 'Kayıttan çıkarıldı' : 'Kaydedildi', () => { setSaved(store.doc, id, old || null); changed(); draw(); });
}

function removeSource(url) {
  const old = store.doc.sources[url];
  if (!old) return;
  const items = store.items.filter((it) => it.src === url);
  dropSource(store.doc, url);
  store.items = store.items.filter((it) => it.src !== url);
  changed();
  store.saveItems();
  draw();
  toast(`${old.title} silindi`, () => {
    putSource(store.doc, old);
    store.items = [...store.items, ...items].sort((a, b) => b.date - a.date);
    changed();
    store.saveItems();
    draw();
  });
}

/* ------------------------------ Çizim ------------------------------ */
function draw() {
  derive();
  drawNav();
  drawFeed();
  drawSaved();
  drawSources();
  drawSync();
}

function pick(cat, src = null, short = false) {
  ui.short = short;
  ui.cat = cat;
  ui.src = src;
  if (ui.view !== 'akis') location.hash = 'akis';
  drawNav();
  drawFeed();
  scrollTo(0, 0);
  $('#tabs .on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function avatar(s) {
  const letter = () => h('span', { class: 'ava', style: tint(colorOf(s)), 'aria-hidden': 'true' }, (s?.title || '?').trim()[0].toLocaleUpperCase('tr'));
  if (!s?.icon) return letter();
  const img = h('img', { class: 'ava', src: s.icon, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(letter()), { once: true });
  return img;
}

function drawNav() {
  const all = unread(sources());
  const cat = ui.cat && findCat(ui.cat);
  const feed = ui.view === 'akis';
  const color = feed ? (cat ? cat.color : ui.short ? PINK : YELLOW) : VIEWS[ui.view].color;
  const title = feed ? (ui.src ? store.doc.sources[ui.src].title : cat ? cat.name : ui.short ? 'Shorts' : 'Hepsi') : VIEWS[ui.view].title;

  for (const [k, v] of Object.entries(tint(color))) document.body.style.setProperty(k, v);
  $('meta[name=theme-color]').content = color[0];
  $('#title').textContent = title;
  document.title = all ? `(${short99(all)}) mecra` : 'mecra';
  document.body.dataset.view = ui.view;
  for (const v of Object.keys(VIEWS)) $('#v-' + v).hidden = v !== ui.view;
  document.querySelectorAll('[data-go]').forEach((a) => {
    if (a.dataset.go === ui.view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });

  const shorts = store.items.filter((it) => kindOf(it) === 'short');
  const newShorts = shorts.filter((it) => !isRead(store.doc, it.id)).length;
  if (ui.short && !shorts.length) ui.short = false;
  const home = !cat && !ui.short;

  const chip = (name, on, go) => h('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(on), 'data-k': 'c' + name, onclick: go }, name);
  $('#tabs').hidden = !feed || !cats.length;
  swap($('#tabs'), [chip('Hepsi', home, () => pick(null)),
    shorts.length ? chip('Shorts', ui.short, () => pick(null, null, true)) : null,
    ...cats.map((c) => chip(c.name, c === cat, () => pick(c.name)))]);

  // Geniş ekran kenar listesi
  const line = (cls, k, on, c, label, n, go, lead) => h('button', { type: 'button', class: cls + (on ? ' on' : ''), style: tint(c), 'data-k': k, onclick: go },
    lead || h('span', { class: 'swatch' }), h('span', { class: 'name' }, label), n ? h('b', {}, short99(n)) : null);
  swap($('#side'), [
    line('side-cat', 'hepsi', feed && home, YELLOW, 'Hepsi', all, () => pick(null)),
    shorts.length ? line('side-cat', 'shorts', feed && ui.short, PINK, 'Shorts', newShorts, () => pick(null, null, true)) : null,
    ...cats.flatMap((c) => [
      line('side-cat', 'c' + c.name, feed && c === cat && !ui.src, c.color, c.name, unread(c.sources), () => pick(c.name)),
      ...(feed && c === cat ? c.sources.map((s) => line('side-src', s.url, ui.src === s.url, c.color, s.title, counts.get(s.url), () => pick(c.name, s.url), avatar(s))) : []),
    ]),
  ]);
}

function drawFeedHead() {
  const n = inView().filter((it) => !isRead(store.doc, it.id)).length;
  $('#feedhead').hidden = !sources().length;
  $('#left').textContent = n ? `${n} okunmamış` : 'Hepsi okundu';
  $('#readall').hidden = !n;
  $('#showread').setAttribute('aria-pressed', String(ui.showRead));
  drawStatus();
}

function statusText() {
  if (ui.loading) return `Yenileniyor ${ui.done}/${ui.total}`;
  const bad = ui.failed.size;
  return (store.refreshed ? `${ago(store.refreshed)} yenilendi` : '') + (bad ? `, ${bad} kaynağa ulaşılamadı` : '');
}
function drawStatus() {
  $('#status').textContent = statusText();
  $('#refresh').classList.toggle('spin', ui.loading);
  document.body.classList.toggle('loading', ui.loading);
}

function dayName(ms) {
  if (!ms) return 'Tarihsiz';
  const start = new Date().setHours(0, 0, 0, 0);
  if (ms >= start) return 'Bugün';
  if (ms >= start - 864e5) return 'Dün';
  if (ms >= start - 6 * 864e5) return new Date(ms).toLocaleDateString('tr', { weekday: 'long' });
  return new Date(ms).toLocaleDateString('tr', { month: 'long', year: 'numeric' });
}

function drawFeed() {
  drawFeedHead();
  const all = inView();
  const list = all.filter((it) => ui.showRead || !isRead(store.doc, it.id));
  const box = $('#feed');
  const kinds = new Set(all.map(kindOf));
  box.className = 'feed ' + (kinds.size === 1 && !kinds.has('article') ? [...kinds][0] : 'mix');

  if (!list.length) { box.replaceChildren(emptyFeed()); return; }

  const days = [];
  for (const it of list) {
    const name = dayName(it.date);
    if (days.at(-1)?.name !== name) days.push({ name, items: [] });
    days.at(-1).items.push(it);
  }
  box.replaceChildren(...days.map((d) => h('section', { class: 'day' }, h('h2', {}, d.name), h('div', { class: 'items' }, d.items.map((it) => feedCard(it))))));
}

function emptyFeed() {
  const msg = (title, text, ...kids) => h('div', { class: 'empty' }, h('h2', {}, title), h('p', {}, text), ...kids);
  if (!sources().length) {
    return msg('Takip ettiğin yerleri buraya topla', 'Bir site, blog ya da YouTube kanalı ekle. Başka cihazda kullandığın bir eşitleme anahtarın varsa onu gir, listen gelsin.',
      h('div', { class: 'row' }, h('a', { class: 'btn', href: '#kaynaklar' }, 'Kaynak ekle'), h('a', { class: 'btn quiet', href: '#esitleme' }, 'Anahtarımı gir')));
  }
  if (ui.loading && !store.items.length) {
    return h('div', { class: 'items', 'aria-label': 'Yükleniyor' }, Array.from({ length: 5 }, () => h('div', { class: 'bone' }, h('i'), h('i'), h('i'))));
  }
  if (ui.query.trim()) return msg('Eşleşen içerik yok', `“${ui.query.trim()}” için bir şey bulunamadı.`);
  if (!store.items.length && ui.failed.size) return msg('Kaynaklara ulaşılamadı', 'Bağlantını kontrol edip yeniden dene.', h('button', { type: 'button', class: 'btn', onclick: () => refresh() }, 'Yeniden dene'));
  if (!scoped().length) return msg('Burada içerik yok', 'Bu kaynaklar yeni bir şey yayınladığında burada görünecek.');
  return msg('Hepsini okudun', 'Yeni bir şey yayınlandığında burada görünecek.');
}

function feedCard(it) {
  const s = store.doc.sources[it.src];
  const kind = kindOf(it);
  const el = card({ ...it, kind, sourceTitle: s.title }, s);
  if (isRead(store.doc, it.id)) el.classList.add('read');
  else {
    const mark = () => readOne(it, el);
    const a = el.querySelector('a');
    a.addEventListener('click', mark);
    a.addEventListener('auxclick', (e) => { if (e.button === 1) mark(); });
    el.querySelector('.acts').append(h('button', { type: 'button', class: 'act act-read', 'aria-label': 'Okundu yap', title: 'Okundu yap', onclick: mark }, icon('check')));
    swipe(el, mark);
  }
  return el;
}

// Dokunmatikte sola kaydırınca okundu.
function swipe(el, done) {
  let x0 = null, y0 = 0, dx = 0, side = false;
  el.addEventListener('touchstart', (e) => {
    x0 = e.touches.length === 1 ? e.touches[0].clientX : null;
    y0 = e.touches[0].clientY;
    dx = 0;
    side = false;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (x0 == null) return;
    dx = e.touches[0].clientX - x0;
    const dy = Math.abs(e.touches[0].clientY - y0);
    if (!side && dy > 10 && dy > Math.abs(dx)) { x0 = null; return; }    // dikey kaydırma
    side ||= dx < -14;
    if (side) el.style.transform = `translateX(${Math.min(0, dx)}px)`;
  }, { passive: true });
  const end = (ok) => () => {
    const go = ok && side && dx < -90;
    x0 = null;
    side = false;
    if (go) { done(); if (ui.showRead) el.style.transform = ''; } else el.style.transform = '';
  };
  el.addEventListener('touchend', end(true));
  el.addEventListener('touchcancel', end(false));
}

// Alttan açılan işlem listesi: [[etiket, işlem], ...]
function openMenu(title, items) {
  $('#m-title').textContent = title;
  $('#m-list').replaceChildren(...items.filter(Boolean).map(([label, run]) => h('button', { type: 'button', onclick: () => { $('#menu').close(); run(); } }, label)));
  $('#menu').showModal();
}

function feedMenu() {
  const n = inView().filter((it) => !isRead(store.doc, it.id)).length;
  openMenu([n ? `${n} okunmamış` : 'Hepsi okundu', statusText()].filter(Boolean).join(', '), [
    n && ['Tümünü okundu yap', readAll],
    [ui.showRead ? 'Okunanları gizle' : 'Okunanları göster', () => { ui.showRead = !ui.showRead; drawFeed(); }],
    ['Yenile', () => { refresh(); sync.run(); }],
  ]);
}

function cardMenu(it, s, el) {
  const read = el.querySelector('.act-read');
  openMenu(it.title, [
    read && ['Okundu yap', () => read.click()],
    [isSaved(store.doc, it.id) ? 'Kayıttan çıkar' : 'Sonraya kaydet', () => toggleSave(it.id, it)],
    s && ui.src !== s.url && ['Yalnız bu kaynağı göster', () => pick(catOf(s), s.url)],
    s && ['Kaynağı düzenle', () => editSource(s.url)],
  ]);
}

// Akış ve kaydedilenlerin ortak kartı.
function card(it, s) {
  const saved = isSaved(store.doc, it.id);
  const el = h('article', { class: 'item ' + it.kind, style: tint(colorOf(s)) },
    h('a', { href: it.link, target: '_blank', rel: 'noopener noreferrer' },
      picture(it),
      h('div', { class: 'text' }, h('h3', {}, it.title), it.kind === 'article' && it.summary ? h('p', {}, it.summary) : null)),
    h('footer', {},
      avatar(s || { title: it.sourceTitle }),
      h('span', { class: 'from' }, it.sourceTitle),
      h('time', {}, ago(it.date)),
      h('span', { class: 'acts' },
        h('button', { type: 'button', class: 'act act-save', 'aria-pressed': String(saved), 'aria-label': 'Kaydet', title: saved ? 'Kayıttan çıkar' : 'Kaydet', onclick: () => toggleSave(it.id, it) }, icon('save')),
        h('button', { type: 'button', class: 'act act-more', 'aria-label': 'Seçenekler', onclick: () => cardMenu(it, s, el) }, icon('more')))));
  return el;
}

function picture(it) {
  const yt = 'https://i.ytimg.com/vi/' + it.videoId + '/';
  const urls = it.kind === 'short' ? [yt + 'oardefault.jpg', yt + 'hqdefault.jpg']
    : it.videoId ? [yt + 'maxresdefault.jpg', yt + 'hqdefault.jpg'] : it.thumb ? [it.thumb] : [];
  if (!urls.length) return null;
  const img = h('img', { alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
  const box = h('div', { class: 'pic' }, img, it.videoId ? h('span', { class: 'play' }, icon('play')) : null);
  let i = 0;
  const next = () => { if (++i < urls.length) img.src = urls[i]; else if (!it.videoId) box.remove(); };
  img.addEventListener('error', next);
  // YouTube, olmayan boyut için 120 piksellik gri bir resim döndürür. RSS'te 1 piksellik izleyiciler.
  img.addEventListener('load', () => { if (img.naturalWidth <= (it.videoId ? 120 : 8)) next(); });
  img.src = urls[0];
  return box;
}

function drawSaved() {
  const list = Object.entries(store.doc.saved).filter(([, v]) => v.item).sort((a, b) => b[1].t - a[1].t);
  const byTitle = new Map(sources().map((s) => [s.title, s]));
  $('#savedlist').replaceChildren(...(list.length
    ? [h('div', { class: 'items' }, list.map(([id, v]) => card({ ...v.item, id }, byTitle.get(v.item.sourceTitle))))]
    : [h('div', { class: 'empty' }, h('h2', {}, 'Sonraya bir şey ayırmadın'), h('p', {}, 'Akıştaki yer imi düğmesine bas; içerik burada ve eşitlenen cihazlarında dursun.'))]));
}

function drawSources() {
  swap($('#srclist'), cats.map((c) => h('section', { class: 'group', style: tint(c.color) },
    h('h2', {}, h('span', {}, c.name), h('b', {}, String(c.sources.length)),
      c.color !== GREY && h('button', { type: 'button', class: 'link', onclick: () => editCat(c) }, 'Yeniden adlandır')),
    c.sources.map((s) => h('button', { type: 'button', class: 'src', 'data-k': s.url, onclick: () => editSource(s.url) },
      avatar(s), h('span', { class: 'name' }, s.title, h('small', { class: ui.failed.has(s.url) ? 'bad' : '' }, ui.failed.has(s.url) ? 'Son yenilemede ulaşılamadı' : s.site)), icon('edit'))))));
  fillCats($('#addcat'), $('#addcat').value || (ui.cat && ui.cat !== LOOSE ? ui.cat : ''));
}

function drawSync() {
  const on = !!sync.key;
  const n = sources().length;
  const text = {
    off: 'Eşitleme kapalı. Liste yalnız bu cihazda duruyor.',
    busy: 'Eşitleniyor…',
    ok: `Eşitlendi, ${ago(ui.synced)}. ${n} kaynak bulutta.`,
    error: navigator.onLine ? 'Buluta ulaşılamadı. Değişiklikler bu cihazda duruyor, kendiliğinden yeniden denenecek.' : 'İnternet yok. Değişiklikler bağlantı gelince gönderilecek.',
  }[ui.sync];
  $('#syncstate').textContent = text;
  $('#syncstate').dataset.s = ui.sync;
  document.querySelectorAll('[data-go=esitleme]').forEach((a) => a.classList.toggle('warn', ui.sync === 'error'));
  $('#syncrow').textContent = { off: 'Kapalı', busy: 'Eşitleniyor', ok: 'Açık', error: 'Ulaşılamadı' }[ui.sync];
  $('#syncon').hidden = !on;
  $('#keymake').hidden = on;
}

/* ------------------------------ Pencereler ------------------------------ */
function fillCats(sel, value) {
  const names = cats.map((c) => c.name).filter((n) => low(n) !== low(LOOSE));
  if (value && value !== NEW_CAT && !names.some((n) => low(n) === low(value))) value = '';
  sel.replaceChildren(h('option', { value: '' }, LOOSE), ...names.map((n) => h('option', { value: n }, n)), h('option', { value: NEW_CAT }, 'Yeni kategori…'));
  sel.value = value === NEW_CAT ? NEW_CAT : names.find((n) => low(n) === low(value || '')) || '';
  sel.dispatchEvent(new Event('change'));
}
function wireCats(sel, input) {
  sel.addEventListener('change', () => { input.hidden = sel.value !== NEW_CAT; });
}
function readCat(sel, input) {
  const v = sel.value === NEW_CAT ? input.value.trim() : sel.value;
  // Aynı kategori farklı harf büyüklüğüyle yazıldıysa var olanı kullan.
  return !v || low(v) === low(LOOSE) ? '' : findCat(v)?.name || v;
}

let editing = null;   // { url, icon }
function editSource(url) {
  const s = store.doc.sources[url];
  if (!s) return;
  editing = { url, icon: s.icon };
  $('#e-name').value = s.title;
  $('#e-url').textContent = s.url;
  $('#e-newcat').value = '';
  $('#e-iconurl').value = isHttp(s.icon) ? s.icon : '';
  $('#e-err').textContent = '';
  fillCats($('#e-cat'), s.category);
  previewIcon();
  $('#edit').showModal();
}
function previewIcon() {
  $('#e-ava').replaceChildren(avatar({ ...store.doc.sources[editing.url], icon: editing.icon }));
  $('#e-noicon').hidden = !editing.icon;
}

let renaming = null;
function editCat(c) {
  renaming = c.name;
  $('#c-name').value = c.name;
  $('#catedit').showModal();
}

// Görseli 96×96 kareye kırp; senkron belgesini şişirmesin.
async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const N = 96;
  const cv = h('canvas', { width: N, height: N });
  const k = Math.max(N / bmp.width, N / bmp.height);
  const g = cv.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, N, N);
  g.drawImage(bmp, (N - bmp.width * k) / 2, (N - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
  return cv.toDataURL('image/jpeg', 0.85);
}

function newKey() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint32Array(20)), (n) => abc[n % abc.length]).join('');
}

async function useKey(k) {
  const msg = $('#keymsg');
  if (!sync.setKey(k)) {
    msg.textContent = 'Anahtar en az 12 karakter olmalı; yalnız İngilizce harf, rakam ve tire içerebilir.';
    return;
  }
  store.saveKey(sync.key);
  $('#key').value = sync.key;
  drawSync();
  if (!sync.key) { msg.textContent = ''; return; }
  msg.textContent = 'Buluta bakılıyor…';
  const r = await sync.run();
  msg.textContent = !r ? '' : r.found ? `Bu anahtarın kaydı bulundu: ${r.count} kaynak.`
    : 'Bu anahtarda kayıt yoktu. Eski listeni bekliyorsan anahtarı kontrol et; yeniyse bu cihazdaki liste artık onun altında.';
}

/* ------------------------------ Başlangıç ------------------------------ */
function route() {
  const v = location.hash.slice(1);
  ui.view = VIEWS[v] ? v : 'akis';
  drawNav();
  scrollTo(0, 0);
}

function bind() {
  addEventListener('hashchange', route);
  $('#refresh').addEventListener('click', () => { refresh(); sync.run(); });
  $('#more').addEventListener('click', feedMenu);
  $('#readall').addEventListener('click', readAll);
  $('#showread').addEventListener('click', () => { ui.showRead = !ui.showRead; drawFeed(); });

  // Arama
  const search = $('#search');
  const openSearch = (on) => {
    document.body.classList.toggle('searching', on);
    $('#searchbtn').setAttribute('aria-expanded', String(on));
    if (on) { if (ui.view !== 'akis') location.hash = 'akis'; search.focus(); }
    else if (ui.query) { search.value = ui.query = ''; drawFeed(); }
  };
  $('#searchbtn').addEventListener('click', () => openSearch(!document.body.classList.contains('searching')));
  search.addEventListener('input', () => {
    ui.query = search.value;
    if (ui.view !== 'akis') location.hash = 'akis';
    drawFeed();
  });
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape') openSearch(false); });

  // Kaynak ekle
  wireCats($('#addcat'), $('#addnew'));
  $('#add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#addurl'), msg = $('#addmsg'), btn = $('#add [type=submit]');
    if (!input.value.trim()) { input.focus(); return; }
    btn.disabled = true;
    msg.className = 'msg';
    msg.textContent = 'Aranıyor…';
    try {
      const found = await resolve(input.value);
      const old = store.doc.sources[found.url];
      if (old) throw new Error(`${old.title} zaten ekli.`);
      const s = putSource(store.doc, { ...found, category: readCat($('#addcat'), $('#addnew')) });
      changed();
      input.value = $('#addnew').value = '';
      msg.textContent = `${s.title} eklendi.`;
      derive();
      fillCats($('#addcat'), s.category);
      draw();
      refresh([s.url]);
    } catch (err) {
      msg.className = 'msg bad';
      msg.textContent = err.message;
    } finally { btn.disabled = false; }
  });

  // Kaynağı düzenle
  wireCats($('#e-cat'), $('#e-newcat'));
  $('#e-iconurl').addEventListener('change', () => {
    const v = $('#e-iconurl').value.trim();
    if (v && !cleanIcon(v)) { $('#e-err').textContent = 'Simge adresi http ya da https ile başlamalı.'; return; }
    $('#e-err').textContent = '';
    editing.icon = v;
    previewIcon();
  });
  $('#e-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try { editing.icon = await shrink(file); $('#e-iconurl').value = ''; $('#e-err').textContent = ''; previewIcon(); }
    catch { $('#e-err').textContent = 'Bu görsel açılamadı. Başka bir dosya dene.'; }
  });
  $('#e-noicon').addEventListener('click', () => { editing.icon = ''; $('#e-iconurl').value = ''; previewIcon(); });
  $('#e-delete').addEventListener('click', () => { $('#edit').close(); removeSource(editing.url); });
  $('#edit form').addEventListener('submit', () => {
    const s = store.doc.sources[editing.url];
    if (!s) return;                       // pencere açıkken başka cihazda silinmiş
    putSource(store.doc, { ...s, title: $('#e-name').value.trim() || s.title, category: readCat($('#e-cat'), $('#e-newcat')), icon: editing.icon });
    changed();
    draw();
  });

  // Kategoriyi yeniden adlandır
  $('#catedit form').addEventListener('submit', () => {
    const name = $('#c-name').value.trim();
    const c = findCat(renaming);
    if (!name || !c) return;
    for (const s of c.sources) putSource(store.doc, { ...s, category: low(name) === low(LOOSE) ? '' : name });
    if (ui.cat && low(ui.cat) === low(renaming)) ui.cat = name;
    changed();
    draw();
  });

  document.querySelectorAll('dialog').forEach((d) => {
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
    d.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => d.close()));
  });

  // Eşitleme
  $('#key').value = store.key;
  $('#keyform').addEventListener('submit', (e) => { e.preventDefault(); useKey($('#key').value); });
  $('#keyshow').addEventListener('click', () => {
    const show = $('#key').type === 'password';
    $('#key').type = show ? 'text' : 'password';
    $('#keyshow').textContent = show ? 'Gizle' : 'Göster';
  });
  $('#keymake').addEventListener('click', () => {
    $('#key').type = 'text';
    $('#keyshow').textContent = 'Gizle';
    useKey(newKey());
  });
  $('#syncnow').addEventListener('click', () => sync.run());
  $('#syncoff').addEventListener('click', () => {
    const k = sync.key;
    useKey('');
    toast('Bu cihazda eşitleme kapandı', () => useKey(k));
  });

  // Uygulama öne gelince al, arkaya giderken bekleyeni gönder.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (sync.pending) sync.run(); return; }
    sync.run();
    if (Date.now() - store.refreshed > 15 * 60000) refresh(); else drawStatus();
  });
  addEventListener('online', () => sync.run());
  setInterval(() => { if (!document.hidden) { sync.run(); if (!ui.loading) drawStatus(); } }, CONFIG.PULL_EVERY);
  store.onOtherTab(applyDoc);

  pullToRefresh();
}

// Sayfa başındayken aşağı çekince yenile (ana ekrana eklenmiş uygulamada tarayıcınınki yok).
function pullToRefresh() {
  let y0 = null, dy = 0;
  const ptr = $('#ptr');
  addEventListener('touchstart', (e) => {
    y0 = scrollY <= 0 && e.touches.length === 1 && !ui.loading && !document.querySelector('dialog[open]') ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  addEventListener('touchmove', (e) => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    const p = Math.max(0, Math.min(1, (dy - 20) / 90));
    ptr.style.opacity = p;
    ptr.style.transform = `translate(-50%, ${p * 64}px) rotate(${p * 270}deg)`;
  }, { passive: true });
  const end = (go) => () => {
    if (y0 == null) return;
    y0 = null;
    ptr.style.opacity = 0;
    ptr.style.transform = '';
    if (go && dy > 110) { refresh(); sync.run(); }
  };
  addEventListener('touchend', end(true));
  addEventListener('touchcancel', end(false));
}

store.items = store.items.filter((it) => store.doc.sources[it.src]);
store.saveDoc();
bind();
draw();
route();
if (store.key) { sync.setKey(store.key); sync.run(); }
if (sources().length) refresh();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
