// Çalıştır: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../js/doc.js';
import { createSync } from '../js/sync.js';

const A = 'https://a.com/rss', B = 'https://b.com/rss', C = 'https://c.com/rss';
const KEY = 'eskiSifrem12345';

function cloud(initial = null) {
  const c = { text: initial ? JSON.stringify(initial) : 'null', puts: 0, down: false };
  c.fetch = async (_url, o = {}) => {
    if (c.down) throw new TypeError('ağ yok');
    await null;
    if (o.method === 'PUT') { c.text = o.body; c.puts++; return Response.json({ ok: true }); }
    return new Response(c.text);
  };
  return c;
}
function device(c, legacy) {
  const d = { doc: D.fromWire(legacy) };
  d.sync = createSync({ endpoint: 'https://kv/kv', getDoc: () => d.doc, setDoc: (x) => { d.doc = x; }, fetch: c.fetch });
  assert.ok(d.sync.setKey(KEY));
  d.run = () => d.sync.run();
  d.urls = () => Object.keys(d.doc.sources).sort();
  return d;
}
const v2 = (urls, extra = {}) => ({ v: 2, updatedAt: 1, sources: urls.map((url, i) => ({ id: 'x' + i, url, title: url, type: 'rss', category: 'Haber' })), read: [], deleted: [], allIcon: '', ...extra });

test('eski anahtardaki v2 kaydı açılır ve v3e yükseltilir', async () => {
  const c = cloud(v2([A, B], { read: ['https://a.com/1'] }));
  const d = device(c);
  const r = await d.run();
  assert.deepEqual(r, { found: true, count: 2 });
  assert.deepEqual(d.urls(), [A, B]);
  assert.equal(d.doc.sources[A].category, 'Haber');
  assert.ok(D.isRead(d.doc, D.hash('https://a.com/1')));
  assert.equal(JSON.parse(c.text).v, 3);
});

test('telefonda silinen tablette de silinir ve geri gelmez', async () => {
  const c = cloud(v2([A, B]));
  const tel = device(c, v2([A, B])), tab = device(c, v2([A, B]));
  await tel.run(); await tab.run();
  D.dropSource(tel.doc, A);
  await tel.run(); await tab.run();
  assert.deepEqual(tab.urls(), [B]);
  await tel.run(); await tab.run();
  assert.deepEqual(tel.urls(), [B]);
});

test('eski sürümde silinmiş kaynak, tabletin eski kopyasından dirilmez', async () => {
  const c = cloud(v2([B], { deleted: [A] }));
  const tab = device(c, v2([A, B]));
  await tab.run();
  assert.deepEqual(tab.urls(), [B]);
});

test('silinip yeniden eklenen kaynak her iki cihazda kalır', async () => {
  const c = cloud(v2([A], { deleted: [] }));
  const tel = device(c), tab = device(c);
  await tel.run(); await tab.run();
  D.dropSource(tel.doc, A); await tel.run(); await tab.run();
  D.putSource(tel.doc, { url: A, title: 'yeni' }); await tel.run(); await tab.run();
  await tel.run();
  assert.deepEqual(tel.urls(), [A]); assert.deepEqual(tab.urls(), [A]);
});

test('ad ve kategori değişikliği diğer cihaza geçer', async () => {
  const c = cloud(v2([A]));
  const tel = device(c, v2([A])), tab = device(c, v2([A]));
  await tel.run(); await tab.run();
  D.putSource(tel.doc, { ...tel.doc.sources[A], title: 'Yeni ad', category: 'Spor' });
  await tel.run(); await tab.run(); await tel.run();
  for (const d of [tel, tab]) { assert.equal(d.doc.sources[A].title, 'Yeni ad'); assert.equal(d.doc.sources[A].category, 'Spor'); }
});

test('okundu ve geri alma eşitlenir', async () => {
  const c = cloud(); const tel = device(c), tab = device(c); const id = D.hash('x');
  D.setRead(tel.doc, id, true); await tel.run(); await tab.run();
  assert.ok(D.isRead(tab.doc, id));
  D.setRead(tab.doc, id, false); await tab.run(); await tel.run();
  assert.ok(!D.isRead(tel.doc, id));
});

test('kaydedilenler eşitlenir ve çıkarılınca her yerden gider', async () => {
  const c = cloud(); const tel = device(c), tab = device(c); const id = D.hash('x');
  D.setSaved(tel.doc, id, { title: 'T', link: 'https://x.com', kind: 'video' }); await tel.run(); await tab.run();
  assert.equal(tab.doc.saved[id].item.title, 'T');
  D.setSaved(tab.doc, id, null); await tab.run(); await tel.run();
  assert.ok(!D.isSaved(tel.doc, id));
});

test('çevrimdışı silme bağlantı gelince uygulanır', async () => {
  const c = cloud(v2([A, B])); const tel = device(c), tab = device(c);
  await tel.run(); await tab.run();
  c.down = true; D.dropSource(tel.doc, A); await tel.run();
  c.down = false; D.putSource(tab.doc, { url: C }); await tab.run();
  await tel.run(); await tab.run();
  assert.deepEqual(tel.urls(), [B, C]); assert.deepEqual(tab.urls(), [B, C]);
});

test('eşzamanlı yazmada kaybolan değişiklik sonraki turda geri yazılır', async () => {
  const c = cloud(v2([A, B, C])); const tel = device(c), tab = device(c);
  await tel.run(); await tab.run();
  D.dropSource(tel.doc, A); D.dropSource(tab.doc, B);
  await Promise.all([tel.run(), tab.run()]);
  await tel.run(); await tab.run(); await tel.run();
  assert.deepEqual(tel.urls(), [C]); assert.deepEqual(tab.urls(), [C]);
});

test('henüz güncellenmemiş eski cihazın yazması silmeyi geri almaz', async () => {
  const c = cloud(v2([A, B])); const tel = device(c);
  await tel.run(); D.dropSource(tel.doc, A); await tel.run();
  c.text = JSON.stringify(v2([A, B]));
  await tel.run();
  assert.deepEqual(tel.urls(), [B]);
  assert.deepEqual(JSON.parse(c.text).sources.map((s) => s.url), [B]);
});

test('değişiklik yoksa yazılmaz', async () => {
  const c = cloud(v2([A], { read: Array.from({ length: 4000 }, (_, i) => 'https://a.com/' + i) }));
  const tel = device(c), tab = device(c);
  await tel.run(); await tab.run();
  const n = c.puts; await tel.run(); await tab.run(); await tel.run();
  assert.equal(c.puts, n);
});

test('bozuk ya da hatalı yanıtta yerel veri korunur ve buluta yazılmaz', async () => {
  const c = cloud(); c.text = '<html>hata'; const d = device(c, v2([A]));
  await d.run();
  assert.deepEqual(d.urls(), [A]); assert.equal(c.puts, 0);
});

test('tur sürerken yapılan değişiklik kaybolmaz', async () => {
  const c = cloud(v2([A, B])); const d = device(c);
  await d.run();
  const p = d.run(); D.dropSource(d.doc, A); d.run(); await p;
  assert.deepEqual(d.urls(), [B]);
  assert.deepEqual(JSON.parse(c.text).sources.map((s) => s.url), [B]);
});

test('geçersiz anahtar reddedilir, zararlı adresler ayıklanır', () => {
  const s = createSync({ endpoint: '', getDoc() {}, setDoc() {} });
  assert.equal(s.setKey('kısa'), false);
  assert.equal(D.cleanSource({ url: 'javascript:alert(1)' }), null);
  assert.equal(D.cleanIcon('javascript:alert(1)'), '');
});
