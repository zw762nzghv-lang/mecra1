# mecra

Siteleri ve YouTube kanallarını tek akışta toplayan kişisel okuyucu. Derleme adımı yok; klasör olduğu gibi yayınlanır.

- `index.html`, `css/`, `js/`, `icons/`, `sw.js`, `manifest.webmanifest`: site
- `worker/`: Cloudflare Worker (feed proxy'si, Short tespiti, senkron deposu)
- `tests/`: senkron testleri, `npm test`

Yerelde: `python -m http.server 4173`

## Senkron
`js/doc.js` her kaydı kendi zaman damgasıyla tutar; birleşirken yeni olan kazanır, silme de damgalı bir kayıttır.
`js/sync.js` her turda önce okur, birleştirir, yalnız fark varsa yazar. Eski sürümün (v2) kayıtları okunup v3'e yükseltilir.
