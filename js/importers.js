// Turn user files (EPUB, TXT, Markdown, HTML, PDF, audio) into books.
import { readZip } from './zip.js';

export const AUDIO_EXT = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac|webm)$/i;
export const TEXT_EXT = /\.(epub|txt|md|markdown|html?|xhtml|pdf)$/i;

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  svg: 'image/svg+xml', webp: 'image/webp',
};

export function isAudio(f) { return AUDIO_EXT.test(f.name) || f.type.startsWith('audio/'); }
export function isText(f) { return TEXT_EXT.test(f.name); }

export function baseName(name) {
  return name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
}

function resolvePath(base, rel) {
  try {
    const u = new URL(rel, 'http://x/' + base);
    return decodeURIComponent(u.pathname.slice(1));
  } catch { return rel; }
}

function esc(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Remove anything active or that would fight our own styling.
const DROP = 'script,style,link,meta,iframe,object,embed,form,input,button,textarea,select,noscript,base';
export function sanitize(root) {
  root.querySelectorAll(DROP).forEach((n) => n.remove());
  root.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      // keep ids (in-book links target them); drop handlers, inline styles and classes
      if (n.startsWith('on') || n === 'style' || n === 'class') el.removeAttribute(a.name);
      if ((n === 'href' || n === 'src' || n === 'xlink:href') && /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    }
  });
  return root;
}

function parseXml(text, type = 'application/xhtml+xml') {
  let doc = new DOMParser().parseFromString(text, type);
  if (doc.querySelector('parsererror')) doc = new DOMParser().parseFromString(text, 'text/html');
  return doc;
}

// ---------- EPUB ----------
export async function importEpub(file) {
  const zip = await readZip(file);
  const container = parseXml(await zip.text('META-INF/container.xml'), 'application/xml');
  const opfPath = container.querySelector('rootfile')?.getAttribute('full-path');
  if (!opfPath) throw new Error('EPUB is missing its package file');
  const opf = parseXml(await zip.text(opfPath), 'application/xml');

  const meta = (tag) => opf.getElementsByTagNameNS('*', tag)[0]?.textContent?.trim() || '';
  const title = meta('title') || baseName(file.name);
  const author = meta('creator');

  const manifest = new Map();
  for (const it of opf.getElementsByTagNameNS('*', 'item')) {
    manifest.set(it.getAttribute('id'), {
      href: resolvePath(opfPath, it.getAttribute('href')),
      type: it.getAttribute('media-type') || '',
      props: it.getAttribute('properties') || '',
    });
  }

  // Table of contents labels: href -> label
  const labels = new Map();
  const navItem = [...manifest.values()].find((m) => m.props.split(' ').includes('nav'));
  const spineEl = opf.getElementsByTagNameNS('*', 'spine')[0];
  if (navItem && zip.has(navItem.href)) {
    const nav = parseXml(await zip.text(navItem.href));
    const tocNav = [...nav.getElementsByTagName('nav')].find((n) =>
      (n.getAttribute('epub:type') || n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || '').includes('toc')) || nav.getElementsByTagName('nav')[0];
    tocNav?.querySelectorAll('a[href]').forEach((a) => {
      const href = resolvePath(navItem.href, a.getAttribute('href')).split('#')[0];
      if (!labels.has(href)) labels.set(href, a.textContent.trim().replace(/\s+/g, ' '));
    });
  } else {
    const ncxItem = manifest.get(spineEl?.getAttribute('toc')) || [...manifest.values()].find((m) => m.type.includes('ncx'));
    if (ncxItem && zip.has(ncxItem.href)) {
      const ncx = parseXml(await zip.text(ncxItem.href), 'application/xml');
      for (const np of ncx.getElementsByTagNameNS('*', 'navPoint')) {
        const src = np.getElementsByTagNameNS('*', 'content')[0]?.getAttribute('src');
        const label = np.getElementsByTagNameNS('*', 'text')[0]?.textContent?.trim();
        if (src && label) {
          const href = resolvePath(ncxItem.href, src).split('#')[0];
          if (!labels.has(href)) labels.set(href, label);
        }
      }
    }
  }

  // Cover image
  let coverItem = [...manifest.values()].find((m) => m.props.split(' ').includes('cover-image'));
  if (!coverItem) {
    const coverMeta = [...opf.getElementsByTagNameNS('*', 'meta')].find((m) => m.getAttribute('name') === 'cover');
    coverItem = coverMeta && manifest.get(coverMeta.getAttribute('content'));
  }
  const cover = coverItem && zip.has(coverItem.href) ? await zip.blob(coverItem.href, coverItem.type) : null;

  const spine = [...(spineEl?.getElementsByTagNameNS('*', 'itemref') || [])]
    .map((r) => manifest.get(r.getAttribute('idref')))
    .filter((m) => m && /html|xml/.test(m.type) && zip.has(m.href));
  const indexOfHref = new Map(spine.map((m, i) => [m.href, i]));

  const resources = {};
  const chapters = [];
  for (let i = 0; i < spine.length; i++) {
    const item = spine[i];
    const doc = parseXml(await zip.text(item.href));
    const body = doc.body || doc.getElementsByTagName('body')[0] || doc.documentElement;
    sanitize(body);

    for (const img of body.querySelectorAll('img, image')) {
      const attr = img.hasAttribute('src') ? 'src' : (img.getAttribute('href') ? 'href' : 'xlink:href');
      const val = img.getAttribute(attr) || img.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (!val || /^(data|https?):/.test(val)) continue;
      const path = resolvePath(item.href, val);
      if (!resources[path] && zip.has(path)) {
        const ext = path.split('.').pop().toLowerCase();
        resources[path] = await zip.blob(path, MIME[ext] || '');
      }
      img.removeAttribute(attr);
      img.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
      img.setAttribute('data-res', path);
    }
    for (const a of body.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (/^(https?|mailto):/i.test(href)) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); continue; }
      const [file, frag] = resolvePath(item.href, href).split('#');
      const ci = file ? indexOfHref.get(file) : i;
      a.removeAttribute('href');
      if (ci !== undefined) a.setAttribute('data-link', ci + (frag ? '#' + frag : ''));
    }

    const html = new XMLSerializer().serializeToString(body)
      .replace(/^<body[^>]*>/i, '').replace(/<\/body>$/i, '');
    const text = body.textContent.trim();
    if (!text && !body.querySelector('img,image,svg')) continue; // skip empty pages
    const heading = body.querySelector('h1,h2,h3')?.textContent.trim().replace(/\s+/g, ' ');
    chapters.push({ title: labels.get(item.href) || heading || `Section ${chapters.length + 1}`, html });
  }
  if (!chapters.length) throw new Error('No readable chapters found in this EPUB');
  return { title, author, cover, format: 'epub', chapters, resources };
}

// ---------- Plain text / Markdown ----------
const HEADING_RE = /^(#{1,3}\s+.+|(chapter|part|book|prologue|epilogue|introduction|preface)\b.{0,60})$/i;

function inlineMd(s) {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<em>$2</em>')
    .replace(/(^|\W)_(?!\s)(.+?)_(?=\W|$)/g, '$1<em>$2</em>');
}

export function textToChapters(raw, isMd) {
  const paras = raw.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chapters = [];
  let cur = null;
  const push = (title) => { cur = { title, parts: [] }; chapters.push(cur); };
  for (const p of paras) {
    const oneLine = !p.includes('\n');
    if (oneLine && HEADING_RE.test(p)) {
      const t = p.replace(/^#+\s*/, '');
      push(t);
      cur.parts.push(`<h2>${esc(t)}</h2>`);
      continue;
    }
    if (!cur) push('Beginning');
    const body = isMd ? inlineMd(p).replace(/\n/g, ' ') : esc(p).replace(/\n/g, '<br>');
    cur.parts.push(`<p>${body}</p>`);
  }
  // No headings found? split long texts into readable parts.
  let out = chapters;
  if (chapters.length === 1 && chapters[0].parts.length > 60) {
    out = [];
    const parts = chapters[0].parts;
    for (let i = 0; i < parts.length; i += 50) out.push({ title: `Part ${out.length + 1}`, parts: parts.slice(i, i + 50) });
  }
  return out.map((c) => ({ title: c.title, html: c.parts.join('\n') }));
}

export async function importText(file) {
  const raw = await file.text();
  const isMd = /\.(md|markdown)$/i.test(file.name);
  const chapters = textToChapters(raw, isMd);
  if (!chapters.length) throw new Error('This file is empty');
  return { title: baseName(file.name), author: '', cover: null, format: 'text', chapters, resources: {} };
}

export async function importHtml(file) {
  const doc = new DOMParser().parseFromString(await file.text(), 'text/html');
  sanitize(doc.body);
  doc.body.querySelectorAll('img').forEach((img) => { if (!/^(data|https?):/.test(img.getAttribute('src') || '')) img.remove(); });
  const title = doc.title || baseName(file.name);
  return { title, author: '', cover: null, format: 'html', chapters: [{ title, html: doc.body.innerHTML }], resources: {} };
}

export async function importPdf(file) {
  return { title: baseName(file.name), author: '', cover: null, format: 'pdf', pdf: file, chapters: [], resources: {} };
}

export async function importTextFile(file) {
  const n = file.name.toLowerCase();
  if (n.endsWith('.epub')) return importEpub(file);
  if (n.endsWith('.pdf')) return importPdf(file);
  if (/\.(html?|xhtml)$/.test(n)) return importHtml(file);
  return importText(file);
}

// ---------- Audio ----------
export function sortTracks(files) {
  return [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}

export function audioTitle(files) {
  if (files.length === 1) return baseName(files[0].name);
  // Longest common prefix of names, cleaned up.
  const names = files.map((f) => baseName(f.name));
  let pre = names[0];
  for (const n of names) while (!n.startsWith(pre)) pre = pre.slice(0, -1);
  pre = pre.replace(/[\s\-–—_.,(]*(part|chapter|track|disc|cd|ch)?\s*\d*$/i, '').trim();
  return pre.length > 2 ? pre : names[0];
}
