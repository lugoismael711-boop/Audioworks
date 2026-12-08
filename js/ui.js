// Small DOM helpers, icons and formatting.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : m;
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

export function fmtDate(ts) {
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

let toastTimer;
export function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

export function download(name, text, type = 'text/markdown') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// A pleasant generated cover when a book has none.
export function hue(str) {
  let h = 0;
  for (const c of str) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

export function fallbackCover(title, author) {
  const h = hue(title || '?');
  return `<div class="gen-cover" style="--h:${h}"><span class="gc-title">${esc(title)}</span>${author ? `<span class="gc-author">${esc(author)}</span>` : ''}</div>`;
}

// Prompt dialog that returns a promise (text or null).
export function ask({ title, value = '', placeholder = '', multiline = true, okText = 'Save', quote = '' }) {
  return new Promise((resolve) => {
    const dlg = $('#ask-dialog');
    $('#ask-title').textContent = title;
    const q = $('#ask-quote');
    q.textContent = quote;
    q.hidden = !quote;
    const ta = $('#ask-text'), inp = $('#ask-input');
    ta.hidden = !multiline; inp.hidden = multiline;
    const field = multiline ? ta : inp;
    field.value = value;
    field.placeholder = placeholder;
    $('#ask-ok').textContent = okText;
    const done = (v) => { dlg.close(); resolve(v); };
    $('#ask-ok').onclick = () => done(field.value);
    $('#ask-cancel').onclick = () => done(null);
    dlg.oncancel = (e) => { e.preventDefault(); done(null); };
    field.onkeydown = (e) => {
      if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); done(field.value); }
    };
    dlg.showModal();
    setTimeout(() => field.focus(), 30);
  });
}

export function confirmBox(message, okText = 'Delete') {
  return new Promise((resolve) => {
    const dlg = $('#confirm-dialog');
    $('#confirm-msg').textContent = message;
    $('#confirm-ok').textContent = okText;
    $('#confirm-ok').onclick = () => { dlg.close(); resolve(true); };
    $('#confirm-cancel').onclick = () => { dlg.close(); resolve(false); };
    dlg.oncancel = () => resolve(false);
    dlg.showModal();
  });
}

// ---------- Icons (inline SVG, stroke style) ----------
const P = {
  back: '<path d="M15 18l-6-6 6-6"/>',
  toc: '<path d="M9 6h12M9 12h12M9 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01" stroke-width="3"/>',
  note: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4z"/>',
  aa: '<path d="M3 19l5.5-14L14 19M5.2 14h6.6M15 19l3-7.5 3 7.5M16 16.5h4"/>',
  play: '<path d="M7 4.5v15l12.5-7.5z" fill="currentColor" stroke-linejoin="round"/>',
  pause: '<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor"/>',
  rew: '<path d="M3.5 12a8.5 8.5 0 108.5-8.5 8.6 8.6 0 00-6.1 2.6L3.5 8.5"/><path d="M3.5 3.5v5h5"/><text x="12.3" y="15.6" font-size="7.5" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">15</text>',
  fwd: '<path d="M20.5 12A8.5 8.5 0 1112 3.5a8.6 8.6 0 016.1 2.6l2.4 2.4"/><path d="M20.5 3.5v5h-5"/><text x="11.7" y="15.6" font-size="7.5" font-weight="700" text-anchor="middle" fill="currentColor" stroke="none">30</text>',
  headphones: '<path d="M3 18v-6a9 9 0 0118 0v6"/><path d="M21 19a2 2 0 01-2 2h-1v-6h3zM3 19a2 2 0 002 2h1v-6H3z"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 016.5 17H20V3H6.5A2.5 2.5 0 004 5.5z"/><path d="M4 19.5A2.5 2.5 0 006.5 22H20v-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  speak: '<path d="M11 5L6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 010 7M19 5a10 10 0 010 14"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
  bookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
  edit: '<path d="M11 4H4v16h16v-7"/><path d="M18.5 2.5a2.12 2.12 0 013 3L12 15l-4 1 1-4z"/>',
  more: '<circle cx="12" cy="5" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="19" r="1.3" fill="currentColor"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  prev: '<path d="M18 19.5L8 12l10-7.5zM5 5v14"/>',
  next: '<path d="M6 4.5L16 12 6 19.5zM19 5v14"/>',
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 10v3.5l2.2 2.2M9.5 2.5h5"/>',
  notebook: '<path d="M5 3h12a2 2 0 012 2v16H7a2 2 0 01-2-2z"/><path d="M5 17a2 2 0 012-2h12M9 7h6M9 11h4"/>',
  up: '<path d="M18 15l-6-6-6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="M21 15l-5-5L5 21"/>',
  cloud: '<path d="M17.5 19H7a5 5 0 01-.9-9.92A6.5 6.5 0 0118.6 10 4.5 4.5 0 0117.5 19z"/>',
  external: '<path d="M14 3h7v7M10 14L21 3M19 14v6a1 1 0 01-1 1H4a1 1 0 01-1-1V6a1 1 0 011-1h6"/>',
};

export function icon(name, cls = '') {
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;
}

export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((n) => {
    n.insertAdjacentHTML('afterbegin', icon(n.dataset.icon));
    n.removeAttribute('data-icon');
  });
}
