// The ebook reading engine: pagination (CSS columns) or scrolling,
// stable text positions (character offsets), highlights and read-aloud blocks.

const BLOCK_SEL = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,dd,dt,figcaption,td,th,div';

export class Reader {
  constructor({ viewport, article, onLocation }) {
    this.vp = viewport;
    this.art = article;
    this.onLocation = onLocation || (() => {});
    this.mode = 'paged';
    this.page = 0;
    this.pages = 1;
    this.offset = 0;
    this.chapter = 0;
    this.urls = new Map();
    this.nodes = [];
    this.vis = [];
    this.notes = [];
    this._range = document.createRange();
    new ResizeObserver(() => this._onResize()).observe(this.vp);
  }

  open(book, content, notes) {
    this.close();
    this.book = book;
    this.content = content;
    this.notes = notes;
    const lens = content.chapters.map((c) => Math.max(1, c.html.replace(/<[^>]+>/g, '').length));
    const total = lens.reduce((a, b) => a + b, 0);
    let acc = 0;
    this.cum = lens.map((l) => { const s = acc / total; acc += l; return [s, l / total]; });
  }

  close() {
    for (const u of this.urls.values()) URL.revokeObjectURL(u);
    this.urls.clear();
    this.art.innerHTML = '';
    this.book = this.content = null;
  }

  get chapters() { return this.content?.chapters || []; }

  // ---------- rendering ----------
  showChapter(i, target = {}) {
    i = Math.max(0, Math.min(this.chapters.length - 1, i));
    this.chapter = i;
    this.art.innerHTML = this.chapters[i].html + '<span class="end-sentinel"></span>';
    this.art.querySelectorAll('[data-res]').forEach((img) => {
      const path = img.dataset.res;
      const blob = this.content.resources?.[path];
      if (!blob) return;
      if (!this.urls.has(path)) this.urls.set(path, URL.createObjectURL(blob));
      if (img.tagName.toLowerCase() === 'image') img.setAttribute('href', this.urls.get(path));
      else img.src = this.urls.get(path);
    });
    // re-layout when images finish loading (they change the page count)
    this.art.querySelectorAll('img').forEach((img) => {
      if (!img.complete) img.addEventListener('load', () => this.layout(), { once: true });
    });
    this._rebuild();
    for (const n of this.notes) if (n.chapter === i && n.end > n.start) this._wrap(n);
    this._rebuild();
    this._layoutBox();
    if (target.page === 'last') this.goToPage(this.pages - 1);
    else if (target.offset != null) this.goToOffset(target.offset);
    else if (target.frag) this.goToFrag(target.frag);
    else this.goToPage(0);
  }

  setMode(mode) {
    this.mode = mode;
    this.vp.classList.toggle('scroll', mode === 'scroll');
    if (this.book) this.layout();
  }

  _layoutBox() {
    const a = this.art.style;
    const VW = this.vp.clientWidth, VH = this.vp.clientHeight;
    this.vp.style.setProperty('--vh', VH + 'px');
    if (this.mode === 'paged') {
      const G = Math.round(Math.max(16, Math.min(140, VW * 0.08 * (this.marginScale || 1))));
      this.G = G;
      a.width = VW + 'px';
      a.height = VH + 'px';
      // two pages side by side on wide landscape screens (e.g. iPad landscape)
      this.spread = VW >= 900 && VW > VH * 1.15;
      a.columnWidth = (this.spread ? (VW - 2 * G) / 2 : VW - G) + 'px';
      a.columnGap = G + 'px';
      a.padding = `0 ${G / 2}px`;
      const s = this.art.querySelector('.end-sentinel');
      const x = s ? s.getBoundingClientRect().left - this.art.getBoundingClientRect().left : 0;
      this.pages = Math.max(1, Math.floor((x - 1) / VW) + 1);
    } else {
      a.width = a.height = a.columnWidth = a.columnGap = a.padding = '';
      this.pages = 1;
    }
  }

  layout() {
    if (!this.book) return;
    const off = this.offset;
    this._layoutBox();
    this.goToOffset(off);
  }

  _onResize() {
    if (!this.book || !this.vp.clientWidth) return;
    cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(() => this.layout());
  }

  // ---------- navigation ----------
  goToPage(p, { silent = false } = {}) {
    this.page = Math.max(0, Math.min(this.pages - 1, p));
    if (this.mode === 'paged') this.vp.scrollLeft = this.page * this.vp.clientWidth;
    else if (p === 0) this.vp.scrollTop = 0;
    else if (p >= this.pages - 1 && p > 0) this.vp.scrollTop = this.vp.scrollHeight;
    this.offset = this.firstVisibleOffset();
    if (!silent) this._emit();
  }

  next() {
    if (this.mode === 'scroll') {
      const vp = this.vp;
      if (vp.scrollTop + vp.clientHeight < vp.scrollHeight - 4) { vp.scrollBy({ top: vp.clientHeight * 0.9, behavior: 'smooth' }); return true; }
    } else if (this.page < this.pages - 1) { this.goToPage(this.page + 1); return true; }
    if (this.chapter < this.chapters.length - 1) { this.showChapter(this.chapter + 1); return true; }
    return false;
  }

  prev() {
    if (this.mode === 'scroll') {
      const vp = this.vp;
      if (vp.scrollTop > 4) { vp.scrollBy({ top: -vp.clientHeight * 0.9, behavior: 'smooth' }); return true; }
    } else if (this.page > 0) { this.goToPage(this.page - 1); return true; }
    if (this.chapter > 0) { this.showChapter(this.chapter - 1, { page: 'last' }); return true; }
    return false;
  }

  onScroll() {
    if (this.mode !== 'scroll' || !this.book) return;
    this.offset = this.firstVisibleOffset();
    this._emit();
  }

  goToOffset(off) {
    const r = this._rectAtOffset(off);
    if (!r) return this.goToPage(0);
    if (this.mode === 'paged') this.goToPage(this.pageOfRect(r));
    else {
      this.vp.scrollTop += r.top - this.vp.getBoundingClientRect().top - 12;
      this.offset = this.firstVisibleOffset();
      this._emit();
    }
  }

  goToFrag(frag) {
    const el = this.art.querySelector('#' + CSS.escape(frag)) || this.art.querySelector(`[name="${CSS.escape(frag)}"]`);
    if (!el) return this.goToPage(0);
    this.goToOffset(this.offsetOf(el, 0));
  }

  pageOfRect(r) {
    const x = r.left - this.art.getBoundingClientRect().left;
    return Math.max(0, Math.min(this.pages - 1, Math.floor(x / this.vp.clientWidth)));
  }

  location() {
    const [s, w] = this.cum?.[this.chapter] || [0, 1];
    let within;
    if (this.mode === 'paged') within = this.pages > 1 ? this.page / (this.pages - 1) : 1;
    else {
      const vp = this.vp, max = vp.scrollHeight - vp.clientHeight;
      within = max > 0 ? vp.scrollTop / max : 1;
    }
    return {
      chapter: this.chapter, offset: this.offset, page: this.page, pages: this.pages,
      bookFrac: Math.min(1, s + w * within),
    };
  }

  // jump to a fraction (0..1) of the whole book
  goToBookFrac(f) {
    let ci = this.cum.findIndex(([s, w]) => f < s + w);
    if (ci < 0) ci = this.cum.length - 1;
    const [s, w] = this.cum[ci];
    const within = Math.max(0, Math.min(1, (f - s) / w));
    if (ci !== this.chapter) this.showChapter(ci);
    if (this.mode === 'paged') this.goToPage(Math.round(within * (this.pages - 1)));
    else { const vp = this.vp; vp.scrollTop = within * (vp.scrollHeight - vp.clientHeight); this.onScroll(); }
  }

  _emit() { this.onLocation(this.location()); }

  // ---------- text positions ----------
  _rebuild() {
    this.nodes = [];
    this.vis = [];
    const w = document.createTreeWalker(this.art, NodeFilter.SHOW_TEXT);
    let pos = 0, n;
    while ((n = w.nextNode())) {
      const e = { node: n, start: pos, len: n.data.length };
      this.nodes.push(e);
      const f = n.data.search(/\S/);
      if (f >= 0) {
        e.first = f;
        e.last = n.data.length - 1 - n.data.split('').reverse().join('').search(/\S/);
        this.vis.push(e);
      }
      pos += n.data.length;
    }
    this.textLength = pos;
  }

  offsetOf(container, off) {
    const r = document.createRange();
    r.setStart(this.art, 0);
    try { r.setEnd(container, off); } catch { return 0; }
    return r.toString().length;
  }

  _entryAt(off) {
    const v = this.vis;
    if (!v.length) return null;
    let lo = 0, hi = v.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (v[mid].start <= off) lo = mid; else hi = mid - 1;
    }
    let e = v[lo];
    if (off >= e.start + e.len && lo + 1 < v.length) e = v[lo + 1];
    return e;
  }

  _charRect(node, i) {
    const r = this._range;
    r.setStart(node, i);
    r.setEnd(node, Math.min(node.data.length, i + 1));
    const rs = r.getClientRects();
    return rs.length ? rs[rs.length - 1] : null;
  }

  _rectAtOffset(off) {
    const e = this._entryAt(off);
    if (!e) return null;
    let i = Math.max(e.first, Math.min(e.last, off - e.start));
    while (i <= e.last && /\s/.test(e.node.data[i])) i++;
    return this._charRect(e.node, Math.min(i, e.last));
  }

  // First character offset at or after the start of what's on screen.
  firstVisibleOffset() {
    const v = this.vis;
    if (!v.length) return 0;
    let pred;
    if (this.mode === 'paged') pred = (r) => this.pageOfRect(r) >= this.page;
    else { const top = this.vp.getBoundingClientRect().top; pred = (r) => r.bottom > top + 2; }
    const ok = (e, i) => { const r = this._charRect(e.node, i); return r && pred(r); };

    let lo = 0, hi = v.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (ok(v[m], v[m].first)) hi = m; else lo = m + 1; }
    if (lo > 0 && ok(v[lo - 1], v[lo - 1].last)) {
      const e = v[lo - 1];
      let a = e.first, b = e.last;
      while (a < b) { const m = (a + b) >> 1; if (ok(e, m)) b = m; else a = m + 1; }
      return e.start + a;
    }
    return lo < v.length ? v[lo].start + v[lo].first : this.textLength;
  }

  rangeFor(start, end) {
    const r = document.createRange();
    const set = (off, fn) => {
      for (const e of this.nodes) {
        if (off <= e.start + e.len) { r[fn](e.node, Math.max(0, off - e.start)); return true; }
      }
      return false;
    };
    if (!set(start, 'setStart')) return null;
    set(Math.max(start, end), 'setEnd');
    return r;
  }

  // Current user selection inside the chapter, as offsets.
  selection() {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!this.art.contains(range.commonAncestorContainer)) return null;
    let start = this.offsetOf(range.startContainer, range.startOffset);
    let end = this.offsetOf(range.endContainer, range.endOffset);
    const raw = range.toString();
    const lead = raw.length - raw.trimStart().length;
    const trail = raw.length - raw.trimEnd().length;
    start += lead; end -= trail;
    const text = raw.trim();
    if (!text || end <= start) return null;
    const rects = range.getClientRects();
    return { start, end, text, rect: rects[0] || range.getBoundingClientRect(), lastRect: rects[rects.length - 1] };
  }

  // ---------- highlights ----------
  _wrap(note) {
    const segs = [];
    for (const e of this.nodes) {
      const a = Math.max(note.start, e.start), b = Math.min(note.end, e.start + e.len);
      if (b > a) segs.push({ node: e.node, s: a - e.start, t: b - e.start });
    }
    for (const { node, s, t } of segs) {
      if (!node.data.slice(s, t).trim()) continue;
      if (/^(table|tbody|thead|tr|ul|ol|dl)$/i.test(node.parentNode?.nodeName)) continue;
      let n = node;
      if (t < n.data.length) n.splitText(t);
      if (s > 0) n = n.splitText(s);
      const m = document.createElement('mark');
      m.className = 'hl c-' + (note.color || 'yellow') + (note.note ? ' has-note' : '');
      m.dataset.id = note.id;
      n.parentNode.insertBefore(m, n);
      m.appendChild(n);
    }
  }

  addHighlight(note) {
    if (!this.notes.includes(note)) this.notes.push(note);
    if (note.chapter !== this.chapter) return;
    this._wrap(note);
    this._rebuild();
  }

  removeHighlight(id) {
    this.notes = this.notes.filter((n) => n.id !== id);
    const marks = this.art.querySelectorAll(`mark.hl[data-id="${CSS.escape(id)}"]`);
    marks.forEach((m) => m.replaceWith(...m.childNodes));
    if (marks.length) { this.art.normalize(); this._rebuild(); }
  }

  refreshHighlight(note) {
    this.art.querySelectorAll(`mark.hl[data-id="${CSS.escape(note.id)}"]`).forEach((m) => {
      m.className = 'hl c-' + (note.color || 'yellow') + (note.note ? ' has-note' : '');
    });
  }

  flash(start, end) {
    const r = this.rangeFor(start, end);
    if (!r) return;
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    setTimeout(() => { if (sel.rangeCount && sel.getRangeAt(0).toString() === r.toString()) sel.removeAllRanges(); }, 1400);
  }

  // ---------- read-aloud ----------
  blocks() {
    const out = [];
    for (const el of this.art.querySelectorAll(BLOCK_SEL)) {
      if (el.querySelector(BLOCK_SEL)) continue;
      const text = el.textContent.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const start = this.offsetOf(el, 0);
      out.push({ el, text, start, end: start + el.textContent.length });
    }
    if (!out.length && this.art.textContent.trim()) {
      out.push({ el: this.art, text: this.art.textContent.replace(/\s+/g, ' ').trim(), start: 0, end: this.textLength });
    }
    return out;
  }

  ensureVisible(el) {
    const r = el.getBoundingClientRect();
    if (this.mode === 'paged') {
      const p = this.pageOfRect(r);
      if (p !== this.page) this.goToPage(p);
    } else {
      const vr = this.vp.getBoundingClientRect();
      if (r.top < vr.top || r.bottom > vr.bottom) this.vp.scrollBy({ top: r.top - vr.top - 40, behavior: 'smooth' });
    }
  }

  // plain text of any chapter (same offsets as when rendered)
  chapterText(i) {
    const t = document.createElement('template');
    t.innerHTML = this.chapters[i].html;
    return t.content.textContent;
  }
}
