/* Bulut senkronu: her turda önce oku, birleştir, yalnız fark varsa yaz.
   Okumadan yazılmadığı için bir cihaz diğerinin değişikliğini bilmeden ezmez;
   aynı anda yazılırsa kaybeden taraf bir sonraki turda farkı görüp yeniden yazar. */
import { fromWire, toWire, merge, same, KEY_RE } from './doc.js';

export function createSync({ endpoint, getDoc, setDoc, onStatus = () => {}, fetch = (...a) => globalThis.fetch(...a) }) {
  let key = '';
  let running = null;
  let again = false;
  let timer = null;
  let due = 0;

  const url = () => endpoint + '?key=' + encodeURIComponent(key);

  async function round() {
    const k = key;
    const res = await fetch(url(), { cache: 'no-store' });
    if (!res.ok) throw new Error('okuma ' + res.status);
    const raw = await res.json();
    if (k !== key) return null;          // bu sırada anahtar değişti

    const cloud = fromWire(raw);
    const before = getDoc();
    const merged = merge(before, cloud);
    if (!same(before, merged)) setDoc(merged);

    const empty = !Object.keys(merged.sources).length && !Object.keys(merged.del).length
      && !Object.keys(merged.read).length && !Object.keys(merged.saved).length;
    const stale = raw ? raw.v !== 3 || !same(merged, cloud) : !empty;
    if (stale) {
      const body = JSON.stringify({ ...toWire(merged), updatedAt: Date.now() });
      const put = await fetch(url(), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
        // Uygulama kapatılırken de tamamlansın (tarayıcı sınırı 64 KB).
        keepalive: body.length < 60000,
      });
      if (!put.ok) throw new Error('yazma ' + put.status);
    }
    return { found: !!raw, count: Object.keys(cloud.sources).length };
  }

  // Aynı anda tek tur; tur sürerken gelen istek bir tur daha demektir.
  function run() {
    clearTimeout(timer);
    timer = null;
    if (!key) return Promise.resolve(null);
    if (running) { again = true; return running; }
    onStatus('busy');
    running = (async () => {
      let result;
      do { again = false; result = await round(); } while (again && key);
      return result;
    })().then(
      (r) => { running = null; onStatus(key ? 'ok' : 'off'); return r; },
      (e) => { running = null; again = false; onStatus('error', e); return null; },
    );
    return running;
  }

  return {
    run,
    schedule(ms) {
      if (!key) return;
      const at = Date.now() + ms;
      if (timer && due <= at) return;    // daha erken bir tur zaten planlı
      clearTimeout(timer);
      due = at;
      timer = setTimeout(run, ms);
    },
    get pending() { return !!timer; },
    get key() { return key; },
    // Dönüş: false = geçersiz anahtar
    setKey(k) {
      k = (k || '').trim();
      if (k && !KEY_RE.test(k)) return false;
      key = k;
      clearTimeout(timer);
      timer = null;
      if (!k) onStatus('off');
      return true;
    },
  };
}
