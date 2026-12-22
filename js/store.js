// Yerel depo: senkron belgesi + cihaza özel tercihler + son akış (çevrimdışı açılış için).
import { fromWire, toWire, merge, same, KEY_RE } from './doc.js';

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* gizli mod ya da dolu depo */ }
}

const DOC = 'mecra.v3';

// İlk açılışta eski sürümün kayıtlarını devral. Eski anahtarlar silinmez.
function load() {
  const own = read(DOC, null);
  if (own) return fromWire(own);
  return fromWire({
    v: 2,
    sources: read('mecra.sources', []),
    read: read('mecra.read', []),
    deleted: read('mecra.deleted', []),
    allIcon: read('mecra.allIcon', ''),
  });
}

export const store = {
  doc: load(),
  key: String(read('mecra.cloudKey', '') || ''),
  items: read('mecra.items', []),
  ytKind: read('mecra.kinds', {}),
  refreshed: read('mecra.lastRefreshed', 0),
  type: read('mecra.type', 'mix'),

  saveDoc() { write(DOC, toWire(this.doc)); },
  saveKey(k) { this.key = k; write('mecra.cloudKey', k); },
  saveItems() {
    write('mecra.items', this.items);
    const live = new Set(this.items.map((it) => it.videoId));
    this.ytKind = Object.fromEntries(Object.entries(this.ytKind).filter(([id]) => live.has(id)));
    write('mecra.kinds', this.ytKind);
  },
  saveRefreshed() { write('mecra.lastRefreshed', this.refreshed); },
  saveType() { write('mecra.type', this.type); },

  // Başka sekmede yapılan değişikliği al.
  onOtherTab(cb) {
    addEventListener('storage', (e) => {
      if (e.key !== DOC || !e.newValue) return;
      const next = merge(this.doc, fromWire(JSON.parse(e.newValue)));
      if (!same(next, this.doc)) cb(next);
    });
  },
};
if (store.key && !KEY_RE.test(store.key)) store.key = '';
