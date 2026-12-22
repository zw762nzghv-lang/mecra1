// Küçük DOM yardımcıları. innerHTML hiç kullanılmaz; feed metni her zaman düz metindir.
export const $ = (s) => document.querySelector(s);

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

// İçeriği değiştirirken yatay kaydırmayı ve klavye odağını (data-k) koru.
export function swap(box, kids) {
  const left = box.scrollLeft;
  const k = box.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  box.replaceChildren(...kids.filter(Boolean));
  box.scrollLeft = left;
  if (k) [...box.querySelectorAll('[data-k]')].find((n) => n.dataset.k === k)?.focus({ preventScroll: true });
}

// Alttaki kısa bildirim; istenirse geri alma düğmesiyle.
let timer;
export function toast(text, undo) {
  const el = $('#toast');
  const hide = () => { el.hidden = true; };
  el.replaceChildren(h('span', {}, text), undo ? h('button', { type: 'button', onclick: () => { hide(); undo(); } }, 'Geri al') : '');
  el.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(hide, undo ? 6000 : 3500);
}

const rtf = new Intl.RelativeTimeFormat('tr', { numeric: 'auto', style: 'short' });
export function ago(ms) {
  if (!ms) return '';
  const min = Math.round((ms - Date.now()) / 60000);
  if (min > -1) return 'az önce';
  if (min > -60) return rtf.format(min, 'minute');
  if (min > -1440) return rtf.format(Math.round(min / 60), 'hour');
  if (min > -10080) return rtf.format(Math.round(min / 1440), 'day');
  return new Date(ms).toLocaleDateString('tr', { day: 'numeric', month: 'short', year: ms < Date.now() - 3e10 ? 'numeric' : undefined });
}
