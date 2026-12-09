import { db, uid, persist } from './db.js';
import * as imp from './importers.js';
import { Reader } from './reader.js';
import { Player } from './player.js';
import { $, $$, esc, fmtTime, fmtDate, toast, download, fallbackCover, ask, confirmBox, icon, hydrateIcons } from './ui.js';
import { SAMPLE_BOOK } from './sample.js';
import { Sync } from './sync.js';
import { AI_VOICES, AI_STYLES, aiKey, setAiKey, aiUsage, narration, sample as aiSample, splitForAi, cacheInfo, clearCache } from './narrator.js';

// ---------------------------------------------------------------- state
const S = {
  books: [],
  current: null,      // book being read / listened to
  content: null,
  notes: [],          // notes of current book
  view: 'library',
  prevView: 'library',
  filter: 'all',
  pendingSel: null,
  popNote: null,
  pdfUrl: null,
  drawer: null,
  noteFilter: 'all',
};

const DEFAULTS = { theme: 'light', font: 'serif', size: 19, line: 1.6, margin: 'normal', mode: 'paged', align: 'left', voice: '', ttsRate: 1, engine: 'device', aiVoice: 'marin', aiStyle: 'warm' };
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('rw.settings') || '{}') };
const saveSettings = () => localStorage.setItem('rw.settings', JSON.stringify(settings));

const FONTS = {
  serif: `'Iowan Old Style', 'Palatino Linotype', Palatino, Georgia, 'Times New Roman', serif`,
  sans: `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`,
  book: `'Charter', 'Bitstream Charter', 'Sitka Text', Cambria, Georgia, serif`,
  mono: `ui-monospace, 'SF Mono', Menlo, Consolas, monospace`,
  readable: `Verdana, 'Atkinson Hyperlegible', Tahoma, sans-serif`,
};
const THEME_COLOR = { light: '#f7f3ea', paper: '#ffffff', sepia: '#f1e4c8', dark: '#1d1f24', black: '#000000' };
const COLORS = ['yellow', 'green', 'blue', 'pink'];

const reader = new Reader({ viewport: $('#viewport'), article: $('#chapter'), onLocation });
const player = new Player($('#audio'));
const coverUrls = new Map();

// ---------------------------------------------------------------- sync plumbing
// The in-memory copy of a book the app is using right now (reader or player), if any.
function live(id) {
  if (S.current?.id === id) return S.current;
  if (player.book?.id === id) return player.book;
  return null;
}
// Record that a book changed on this device so the next sync uploads it.
async function markChanged(id, mutate) {
  const b = live(id) || await db.get('books', id);
  if (!b) return null;
  mutate?.(b);
  b.dirtyAt = Date.now();
  await db.put('books', b);
  sync.schedule();
  return b;
}
const sync = new Sync({
  live,
  busy: () => player.playing || (typeof tts !== 'undefined' && tts.on),
  parse: (file) => imp.importTextFile(file),
  removeLocal: (id) => deleteBookLocal(id),
  changed: (c) => onSynced(c),
});

// ---------------------------------------------------------------- views
function show(view) {
  if (view !== S.view) S.prevView = S.view;
  S.view = view;
  for (const v of ['library', 'reader', 'player', 'notebook']) $('#' + v).hidden = v !== view;
  document.body.dataset.view = view;
  if (view !== 'reader') hideSelPop();
  closeDrawer();
  updateMini();
}

function coverUrl(book) {
  if (!book?.cover) return null;
  if (!coverUrls.has(book.id)) coverUrls.set(book.id, URL.createObjectURL(book.cover));
  return coverUrls.get(book.id);
}
function dropCover(id) { const u = coverUrls.get(id); if (u) URL.revokeObjectURL(u); coverUrls.delete(id); }

function coverHTML(book) {
  const u = coverUrl(book);
  return u ? `<img src="${u}" alt="">` : fallbackCover(book.title, book.author);
}

// ---------------------------------------------------------------- library
async function loadLibrary() {
  S.books = await db.all('books');
  renderLibrary();
}

function bookProgress(b) {
  if (b.format && b.format !== 'pdf') return b.progress || 0;
  return b.audioProgress || 0;
}

function renderLibrary() {
  const q = $('#lib-search').value.trim().toLowerCase();
  let list = S.books.filter((b) =>
    (S.filter === 'all' || (S.filter === 'text' ? !!b.format : b.hasAudio)) &&
    (!q || (b.title + ' ' + (b.author || '')).toLowerCase().includes(q)));
  list.sort((a, b) => (b.openedAt || b.addedAt) - (a.openedAt || a.addedAt));
  $('#empty').hidden = S.books.length > 0;
  $('.lib-tools').hidden = S.books.length === 0;
  $('#book-grid').innerHTML = list.map((b) => {
    const pct = Math.round(bookProgress(b) * 100);
    return `<div class="card" data-id="${b.id}">
      <button class="cover" data-open="${b.id}" title="Open ${esc(b.title)}">${coverHTML(b)}
        <span class="badges">${b.format ? `<span title="Ebook">${icon('book')}</span>` : ''}${b.hasAudio ? `<span title="Audiobook">${icon('headphones')}</span>` : ''}${b.needsContent ? `<span title="Downloading from Google Drive">${icon('cloud')}</span>` : ''}</span>
      </button>
      <div class="card-meta">
        <div class="card-text"><div class="t">${esc(b.title)}</div><div class="a">${esc(b.author || '')}</div></div>
        <button class="icon-btn sm" data-menu="${b.id}" title="Options">${icon('more')}</button>
      </div>
      <div class="bar" title="${pct}%"><i style="width:${pct}%"></i></div>
      <div class="pct">${pct ? pct + '%' : 'New'}</div>
    </div>`;
  }).join('') || (S.books.length ? '<p class="muted pad">No books match.</p>' : '');
}

$('#book-grid').addEventListener('click', (e) => {
  const o = e.target.closest('[data-open]');
  if (o) return openBook(o.dataset.open);
  const m = e.target.closest('[data-menu]');
  if (m) bookMenu(m.dataset.menu);
});
$('#lib-search').addEventListener('input', renderLibrary);
$('#lib-filter').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  S.filter = b.dataset.f;
  $$('#lib-filter button').forEach((x) => x.classList.toggle('on', x === b));
  renderLibrary();
});

// ---------------------------------------------------------------- import
$('#file-input').addEventListener('change', async (e) => {
  await handleFiles([...e.target.files]);
  e.target.value = '';
});

let dragDepth = 0;
document.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) { if (S.view !== 'library') show('library'); handleFiles(files); }
});

function probeDuration(blob) {
  return new Promise((resolve) => {
    const a = new Audio();
    const url = URL.createObjectURL(blob);
    const done = (d) => { URL.revokeObjectURL(url); resolve(isFinite(d) ? d : 0); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(a.duration);
    a.onerror = () => done(0);
    setTimeout(() => done(0), 8000);
    a.src = url;
  });
}

async function createTextBook(file) {
  const parsed = await imp.importTextFile(file);
  const id = uid();
  const book = {
    id, title: parsed.title, author: parsed.author, cover: parsed.cover, format: parsed.format,
    addedAt: Date.now(), hasAudio: false, trackNames: [], durations: [], progress: 0,
    chapterTitles: parsed.chapters.map((c) => c.title),
    sourceName: file.name, sourceType: file.type, sourceAt: Date.now(), contentAt: Date.now(),
    metaAt: Date.now(), dirtyAt: Date.now(),
  };
  await db.put('content', { id, chapters: parsed.chapters, resources: parsed.resources, pdf: parsed.pdf || null, source: parsed.format === 'pdf' ? null : file });
  await db.put('books', book);
  return book;
}

async function attachAudio(book, files) {
  files = imp.sortTracks(files);
  const rec = (await db.get('tracks', book.id)) || { id: book.id, files: [] };
  toast(`Reading ${files.length} audio file${files.length > 1 ? 's' : ''}…`, 0);
  for (const f of files) {
    rec.files.push({ name: imp.baseName(f.name), blob: f });
    book.durations = book.durations || [];
    book.durations[rec.files.length - 1] = await probeDuration(f);
  }
  book.trackNames = rec.files.map((t) => t.name);
  book.hasAudio = true;
  book.metaAt = book.dirtyAt = Date.now();
  await db.put('tracks', rec);
  await db.put('books', book);
  sync.schedule(1500);
  if (player.book?.id === book.id) player.load(book, rec.files, coverUrl(book));
}

async function handleFiles(files) {
  const audio = files.filter(imp.isAudio);
  const texts = files.filter((f) => !imp.isAudio(f) && imp.isText(f));
  const skipped = files.length - audio.length - texts.length;
  if (!audio.length && !texts.length) return toast('Those files aren’t supported. Try EPUB, TXT, PDF or MP3/M4B.');
  persist();
  const created = [];
  for (const f of texts) {
    toast(`Importing “${f.name}”…`, 0);
    try { created.push(await createTextBook(f)); }
    catch (err) { console.error(err); toast(`Couldn’t open ${f.name}: ${err.message}`, 5000); await new Promise((r) => setTimeout(r, 1200)); }
  }
  if (audio.length) {
    let target = created.length === 1 ? created[0] : null;
    if (!target) {
      target = { id: uid(), title: imp.audioTitle(audio), author: '', cover: null, format: null, addedAt: Date.now(), hasAudio: true, trackNames: [], durations: [] };
      created.push(target);
    }
    try { await attachAudio(target, audio); } catch (err) { console.error(err); toast('Couldn’t store audio: ' + err.message, 5000); }
  }
  await loadLibrary();
  sync.schedule(1500);
  const combined = created.length === 1 && created[0].format && created[0].hasAudio;
  toast(`Added ${created.length} book${created.length === 1 ? '' : 's'}${combined ? ' (read + listen)' : ''}${skipped ? ` · skipped ${skipped} unsupported file(s)` : ''}`);
}

$('#load-sample').addEventListener('click', async () => {
  const f = new File([SAMPLE_BOOK], 'Welcome to Readwell.md', { type: 'text/markdown' });
  await handleFiles([f]);
});

// ---------------------------------------------------------------- book menu
async function bookMenu(id) {
  const book = live(id) || S.books.find((b) => b.id === id);
  if (!book) return;
  const dlg = $('#book-dialog');
  $('#bd-title').textContent = book.title;
  $('#bd-text-lbl').textContent = book.format ? 'Replace ebook…' : 'Attach ebook…';
  const close = () => dlg.close();
  $('#bd-close').onclick = close;
  dlg.querySelector('[data-act="edit"]').onclick = async () => {
    close();
    const t = await ask({ title: 'Title', value: book.title, multiline: false });
    if (t == null) return;
    const a = await ask({ title: 'Author', value: book.author || '', multiline: false });
    book.title = t.trim() || book.title;
    if (a != null) book.author = a.trim();
    book.metaAt = book.dirtyAt = Date.now();
    await db.put('books', book);
    sync.schedule();
    renderLibrary();
  };
  dlg.querySelector('[data-act="export"]').onclick = async () => { close(); exportBook(book); };
  dlg.querySelector('[data-act="delete"]').onclick = async () => {
    close();
    if (!(await confirmBox(`Delete “${book.title}” and all its notes? This can’t be undone.`))) return;
    await deleteBookLocal(id);
    sync.bookDeleted(id);
    toast('Book deleted');
  };
  $('#bd-audio').onchange = async (e) => {
    const files = [...e.target.files]; e.target.value = ''; close();
    if (!files.length) return;
    await attachAudio(book, files);
    await loadLibrary();
    toast(`Added ${files.length} audio file(s) to “${book.title}”`);
  };
  $('#bd-text').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; close();
    if (!f) return;
    try {
      toast('Importing…', 0);
      const parsed = await imp.importTextFile(f);
      await db.put('content', { id, chapters: parsed.chapters, resources: parsed.resources, pdf: parsed.pdf || null, source: parsed.format === 'pdf' ? null : f });
      book.format = parsed.format;
      book.sourceName = f.name; book.sourceType = f.type;
      book.sourceAt = book.contentAt = book.metaAt = book.dirtyAt = Date.now();
      book.needsContent = false;
      if (S.current?.id === id) S.content = null;
      book.chapterTitles = parsed.chapters.map((c) => c.title);
      book.pos = null; book.progress = 0;
      if (!book.author && parsed.author) book.author = parsed.author;
      if (!book.cover && parsed.cover) { book.cover = parsed.cover; dropCover(id); }
      await db.put('books', book);
      sync.schedule();
      if (reader.book?.id === id) reader.close();
      await loadLibrary();
      toast('Ebook attached — you can now read and listen');
    } catch (err) { toast('Couldn’t open that file: ' + err.message, 5000); }
  };
  $('#bd-cover').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; close();
    if (!f) return;
    book.cover = f; dropCover(id);
    book.coverAt = book.metaAt = book.dirtyAt = Date.now();
    await db.put('books', book);
    sync.schedule();
    renderLibrary();
  };
  dlg.showModal();
}

async function deleteBookLocal(id) {
  if (player.book?.id === id) player.unload();
  if (S.current?.id === id) {
    S.current = null; S.content = null; S.notes = [];
    reader.close();
    if (S.view === 'reader' || S.view === 'player') show('library');
  }
  await db.del('books', id); await db.del('content', id); await db.del('tracks', id);
  for (const n of await db.byIndex('notes', 'bookId', id)) await db.del('notes', n.id);
  await clearCache(id).catch(() => {});
  dropCover(id);
  await loadLibrary();
  updateMini();
}

// ---------------------------------------------------------------- open a book
async function openBook(id, prefer) {
  let book = player.book?.id === id ? player.book : await db.get('books', id);
  if (!book) return;
  stopTTS();
  book.openedAt = Date.now();
  db.put('books', book);
  const idx = S.books.findIndex((b) => b.id === id);
  if (idx >= 0) S.books[idx] = book;

  if (S.current?.id !== id) {
    S.current = book;
    S.notes = await db.byIndex('notes', 'bookId', id);
    S.content = book.format ? await db.get('content', id) : null;
  }
  if (book.format && !S.content) S.content = await db.get('content', id);
  if (book.hasAudio && player.book?.id !== id) {
    const rec = await db.get('tracks', id);
    if (rec?.files?.length) player.load(book, rec.files, coverUrl(book));
  }
  const listen = prefer === 'listen' || !book.format || (prefer == null && book.lastView === 'listen' && book.hasAudio);
  if (listen && book.hasAudio) openPlayerView();
  else openReaderView();
}

function openReaderView() {
  const book = S.current;
  if (!book?.format) return;
  if (!S.content) {
    if (book.needsContent) { toast('Downloading this book from Google Drive… it will open shortly.'); sync.run(); }
    else toast(book.contentError ? 'Couldn’t open this book’s file: ' + book.contentError : 'This ebook’s file isn’t on this device. Use ⋯ → Attach ebook in the library.', 5000);
    if (S.view !== 'library') { show('library'); loadLibrary(); }
    return;
  }
  if (book.lastView !== 'read') { book.lastView = 'read'; db.put('books', book); }
  show('reader');
  $('#r-book-title').textContent = book.title;
  $('#btn-listen').hidden = !book.hasAudio;
  const isPdf = book.format === 'pdf';
  document.body.classList.toggle('pdf', isPdf);
  $('#viewport').hidden = isPdf;
  $('#pdf-frame').hidden = !isPdf;
  $('#btn-tts').hidden = $('#btn-search').hidden = $('#btn-toc').hidden = isPdf;
  if (isPdf) {
    if (S.pdfUrl) URL.revokeObjectURL(S.pdfUrl);
    S.pdfUrl = URL.createObjectURL(new Blob([S.content.pdf], { type: 'application/pdf' }));
    $('#pdf-frame').src = S.pdfUrl;
    $('#r-chapter-title').textContent = 'PDF';
    $('#foot-left').textContent = isIOS ? 'Tip: “Open full screen” to scroll every page.' : 'Notes for PDFs are saved per book.';
    $('#foot-right').innerHTML = `<a href="${S.pdfUrl}" target="_blank" rel="noopener">Open full screen</a>`;
    return;
  }
  if (reader.book?.id !== book.id) reader.open(book, S.content, S.notes);
  const pos = book.pos || { chapter: 0, offset: 0 };
  requestAnimationFrame(() => reader.showChapter(pos.chapter, { offset: pos.offset }));
}

let saveTimer;
function onLocation(loc) {
  const book = S.current;
  if (!book) return;
  const ch = reader.chapters[loc.chapter];
  $('#r-chapter-title').textContent = ch?.title || '';
  $('#foot-left').textContent = settings.mode === 'paged' ? `Page ${loc.page + 1} of ${loc.pages}` : ch?.title || '';
  $('#foot-right').textContent = Math.round(loc.bookFrac * 100) + '%';
  if (!sliderDragging) $('#book-slider').value = Math.round(loc.bookFrac * 1000);
  if (S.mute) return;
  if (book.pos?.chapter !== loc.chapter || book.pos?.offset !== loc.offset) {
    book.posAt = book.dirtyAt = Date.now();
    sync.schedule(8000);
  }
  book.pos = { chapter: loc.chapter, offset: loc.offset };
  book.progress = loc.bookFrac;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => db.put('books', book), 600);
  hideSelPop();
}

let sliderDragging = false;
$('#book-slider').addEventListener('input', () => { sliderDragging = true; $('#foot-right').textContent = Math.round($('#book-slider').value / 10) + '%'; });
$('#book-slider').addEventListener('change', () => { sliderDragging = false; stopTTS(); reader.goToBookFrac($('#book-slider').value / 1000); });

$('#reader-back').onclick = () => { stopTTS(); show('library'); loadLibrary(); };
$('#btn-listen').onclick = () => { stopTTS(); openPlayerView(); };

// ---------------------------------------------------------------- reader input
const pageArea = $('#page-area');
pageArea.addEventListener('click', (e) => {
  if (S.view !== 'reader' || S.current?.format === 'pdf') return;
  if (!getSelection().isCollapsed) return;
  const mark = e.target.closest('mark.hl');
  if (mark) { const n = S.notes.find((x) => x.id === mark.dataset.id); if (n) return showNotePop(n, mark); }
  const link = e.target.closest('[data-link]');
  if (link) {
    const [ci, frag] = link.dataset.link.split('#');
    stopTTS();
    reader.showChapter(Number(ci), frag ? { frag } : {});
    return;
  }
  if (e.target.closest('a[href]')) return;
  if (!$('#sel-pop').hidden) return hideSelPop();
  const r = pageArea.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  if (x < 0.28) reader.prev();
  else if (x > 0.72) reader.next();
  else document.body.classList.toggle('immersive');
});

let touch = null;
pageArea.addEventListener('touchstart', (e) => {
  if (e.touches.length === 1) touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
}, { passive: true });
pageArea.addEventListener('touchend', (e) => {
  if (!touch || settings.mode !== 'paged') return;
  const t = e.changedTouches[0];
  const dx = t.clientX - touch.x, dy = t.clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 50 && Math.abs(dy) < 70 && getSelection().isCollapsed) {
    e.preventDefault();
    dx < 0 ? reader.next() : reader.prev();
  }
});

let wheelLock = 0;
pageArea.addEventListener('wheel', (e) => {
  if (settings.mode !== 'paged' || S.view !== 'reader') return;
  e.preventDefault();
  if (Date.now() < wheelLock || Math.abs(e.deltaY) + Math.abs(e.deltaX) < 8) return;
  wheelLock = Date.now() + 450;
  (e.deltaY || e.deltaX) > 0 ? reader.next() : reader.prev();
}, { passive: false });

let scrollRaf;
$('#viewport').addEventListener('scroll', () => {
  if (settings.mode !== 'scroll') return;
  cancelAnimationFrame(scrollRaf);
  scrollRaf = requestAnimationFrame(() => reader.onScroll());
});

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input,textarea,select,[contenteditable]') || document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') { if (S.drawer) return closeDrawer(); hideSelPop(); return; }
  if (S.view === 'reader' && S.current?.format !== 'pdf') {
    if (['ArrowRight', 'PageDown'].includes(e.key) || (e.key === ' ' && !e.shiftKey)) { e.preventDefault(); reader.next(); }
    else if (['ArrowLeft', 'PageUp'].includes(e.key) || (e.key === ' ' && e.shiftKey)) { e.preventDefault(); reader.prev(); }
  }
  if (S.view === 'player' || (e.key === 'k' && player.book)) {
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); player.toggle(); }
    else if (S.view === 'player' && e.key === 'ArrowLeft') player.skip(-15);
    else if (S.view === 'player' && e.key === 'ArrowRight') player.skip(30);
  }
});

// ---------------------------------------------------------------- selection & highlights
let selTimer;
function checkSelection() {
  clearTimeout(selTimer);
  selTimer = setTimeout(() => {
    if (S.view !== 'reader') return;
    const sel = reader.selection();
    if (sel) { S.pendingSel = sel; S.popNote = null; positionPop(sel.rect, sel.lastRect, false); }
    else if (!S.popNote) hideSelPop();
  }, 220);
}
document.addEventListener('selectionchange', checkSelection);

function positionPop(rect, lastRect, editing) {
  const pop = $('#sel-pop');
  pop.hidden = false;
  pop.querySelector('[data-act="delete"]').hidden = !editing;
  pop.querySelector('[data-act="note"] span').textContent = editing && S.popNote?.note ? 'Edit note' : 'Note';
  $$('.sw', pop).forEach((b) => b.classList.toggle('on', editing && S.popNote?.color === b.dataset.color));
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  const touchDevice = matchMedia('(pointer: coarse)').matches;
  let top = rect.top - ph - 10;
  // on touch screens the OS menu sits above the selection: go below instead
  if (touchDevice || top < 60) top = (lastRect || rect).bottom + 12;
  if (top + ph > innerHeight - 10) top = Math.max(10, rect.top - ph - 10);
  let left = rect.left + rect.width / 2 - pw / 2;
  left = Math.max(8, Math.min(innerWidth - pw - 8, left));
  pop.style.top = top + 'px';
  pop.style.left = left + 'px';
}

function hideSelPop() { $('#sel-pop').hidden = true; S.popNote = null; }

function showNotePop(note, mark) {
  S.popNote = note;
  S.pendingSel = null;
  const marks = $$(`mark.hl[data-id="${CSS.escape(note.id)}"]`);
  const first = marks[0].getBoundingClientRect(), last = marks[marks.length - 1].getBoundingClientRect();
  positionPop(first, last, true);
}

$('#sel-pop').addEventListener('pointerdown', (e) => e.preventDefault());
$('#sel-pop').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const note = S.popNote, sel = S.pendingSel;
  const color = b.dataset.color, act = b.dataset.act;
  if (color) {
    if (note) { note.color = color; await saveNote(note); reader.refreshHighlight(note); hideSelPop(); }
    else if (sel) { await createHighlight(sel, color, ''); }
    return;
  }
  if (act === 'copy') {
    const text = note ? note.text : sel?.text;
    try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy not allowed here'); }
    hideSelPop();
  } else if (act === 'note') {
    hideSelPop();
    if (note) {
      const v = await ask({ title: note.note ? 'Edit note' : 'Add note', quote: note.text, value: note.note || '', placeholder: 'Your thoughts…' });
      if (v == null) return;
      note.note = v.trim(); note.updatedAt = Date.now();
      await saveNote(note); reader.refreshHighlight(note);
    } else if (sel) {
      const v = await ask({ title: 'Add note', quote: sel.text, placeholder: 'Your thoughts…' });
      if (v == null) return;
      await createHighlight(sel, 'yellow', v.trim());
    }
  } else if (act === 'speak') {
    const from = note ? note.start : sel?.start;
    hideSelPop(); getSelection().removeAllRanges();
    startTTS(from);
  } else if (act === 'delete' && note) {
    hideSelPop();
    await deleteNote(note);
  }
});

async function createHighlight(sel, color, text) {
  const n = {
    id: uid(), bookId: S.current.id, type: text ? 'note' : 'highlight', chapter: reader.chapter,
    start: sel.start, end: sel.end, text: sel.text, note: text, color, createdAt: Date.now(),
  };
  S.notes.push(n);
  await db.put('notes', n);
  markChanged(n.bookId);
  getSelection().removeAllRanges();
  hideSelPop();
  reader.addHighlight(n);
  toast(text ? 'Note saved' : 'Highlighted');
  if (S.drawer === 'notes') renderDrawer();
}

async function saveNote(n) {
  if (n.type !== 'audio' && n.type !== 'page') n.type = n.note ? 'note' : 'highlight';
  n.updatedAt = Date.now();
  await db.put('notes', n);
  markChanged(n.bookId);
  if (S.drawer === 'notes') renderDrawer();
}

async function forgetNote(n) {
  await db.del('notes', n.id);
  await markChanged(n.bookId, (b) => { (b.deletedNotes = b.deletedNotes || []).push({ id: n.id, at: Date.now() }); });
}

async function deleteNote(n) {
  await forgetNote(n);
  S.notes = S.notes.filter((x) => x.id !== n.id);
  reader.removeHighlight(n.id);
  toast('Removed');
  if (S.drawer === 'notes') renderDrawer();
  if (S.view === 'notebook') renderNotebook();
}

// ---------------------------------------------------------------- read aloud (text-to-speech)
const tts = { on: false, blocks: [], i: 0, token: 0 };

function chunk(text) {
  const parts = text.match(/[^.!?…]+[.!?…]+["'”’)\]]*\s*|[^.!?…]+$/g) || [text];
  const out = [];
  let cur = '';
  for (const p of parts) {
    if ((cur + p).length > 220 && cur) { out.push(cur); cur = ''; }
    if (p.length > 260) {
      for (const w of p.split(/(?<=,|;|:)\s+/)) { if ((cur + w).length > 220 && cur) { out.push(cur); cur = ''; } cur += w + ' '; }
    } else cur += p;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

// Pick the most natural-sounding voice available. Premium/Enhanced (iPhone, iPad, Mac),
// "Natural"/"Neural" (Edge, Windows) and Google (Chrome) voices sound far more human
// than the compact defaults. Novelty voices are never chosen.
const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|kathy|grandma|grandpa|rocko|shelley|eddy|flo|reed|sandy)\b/i;
function voiceTier(v) {
  if (/premium/i.test(v.name)) return 3;
  if (/enhanced|natural|neural|online/i.test(v.name)) return 2;
  if (/google/i.test(v.name)) return 1.5;
  return NOVELTY.test(v.name) ? -5 : 0;
}
function voiceLabel(v) {
  const t = voiceTier(v);
  return t >= 3 ? ' · most natural' : t >= 2 ? ' · natural' : '';
}
function rankedVoices() {
  const want = (document.documentElement.lang || navigator.language || 'en').slice(0, 2).toLowerCase();
  const pref = (navigator.language || 'en-US').toLowerCase();
  return speechSynthesis.getVoices()
    .map((v) => {
      const lang = v.lang.toLowerCase().replace('_', '-');
      let score = voiceTier(v) * 10;
      if (lang.startsWith(want)) score += 100;
      if (lang === pref) score += 5;
      if (v.default) score += 1;
      return { v, score };
    })
    .sort((a, b) => b.score - a.score || a.v.name.localeCompare(b.v.name))
    .map((x) => x.v);
}
function voice() {
  const all = speechSynthesis.getVoices();
  return all.find((v) => v.voiceURI === settings.voice) || rankedVoices()[0] || null;
}

// Pauses between blocks, in milliseconds, so it breathes like a person reading.
function pauseAfter(el) {
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) return 750;
  if (tag === 'LI' || tag === 'DT' || tag === 'TD' || tag === 'TH') return 250;
  return 420;
}

// Light clean-up so the voice doesn't read symbols literally or stumble.
function speakable(text) {
  return text
    .replace(/\[\d+\]|\*/g, '')                     // footnote markers, asterisks
    .replace(/[—–]/g, ', ')                           // dashes become a short pause
    .replace(/\s*[•·]\s*/g, ', ')
    .replace(/\.{3}|…/g, '… ')
    .replace(/\s+/g, ' ')
    .trim();
}

function startTTS(fromOffset) {
  if (settings.engine === 'ai') {
    if (!aiKey()) { toast('Add your OpenAI API key to use the AI narrator.', 4000); openDrawer('settings'); return; }
    return startAI(fromOffset);
  }
  if (!('speechSynthesis' in window)) return toast('Read-aloud isn’t supported in this browser');
  if (player.playing) player.pause();
  stopTTS();
  tts.on = true;
  tts.blocks = reader.blocks();
  const from = fromOffset ?? reader.offset;
  tts.i = Math.max(0, tts.blocks.findIndex((b) => b.end > from));
  updateTTSButton();
  speakBlock(tts.token);
}

function speakBlock(token) {
  if (token !== tts.token || !tts.on) return;
  $$('.speaking').forEach((n) => n.classList.remove('speaking'));
  if (tts.i >= tts.blocks.length) {
    if (reader.chapter < reader.chapters.length - 1) {
      reader.showChapter(reader.chapter + 1);
      tts.blocks = reader.blocks(); tts.i = 0;
      return speakBlock(token);
    }
    return stopTTS();
  }
  const b = tts.blocks[tts.i];
  b.el.classList.add('speaking');
  reader.ensureVisible(b.el);
  const chunks = chunk(speakable(b.text));
  let k = 0;
  const v = voice();
  const sayNext = () => {
    if (token !== tts.token) return;
    if (k >= chunks.length) {
      tts.i++;
      const gap = pauseAfter(b.el) / Math.max(0.6, settings.ttsRate);
      return setTimeout(() => speakBlock(token), gap);
    }
    const u = new SpeechSynthesisUtterance(chunks[k++]);
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = settings.ttsRate * (/premium|enhanced/i.test(v?.name || '') ? 1 : 0.96);
    u.pitch = 1;
    u.onend = sayNext;
    u.onerror = (ev) => { if (ev.error !== 'interrupted' && ev.error !== 'canceled') sayNext(); };
    speechSynthesis.speak(u);
  };
  sayNext();
}

function stopTTS() {
  tts.token++;
  if (tts.ai) {
    tts.abort?.abort();
    narr.pause();
    narr.removeAttribute('src');
    tts.ai = false; tts.paused = false; tts.loading = false;
  } else if (tts.on && 'speechSynthesis' in window) speechSynthesis.cancel();
  tts.on = false;
  $$('.speaking').forEach((n) => n.classList.remove('speaking'));
  updateTTSButton();
}

function updateTTSButton() {
  const b = $('#btn-tts');
  if (tts.ai) {
    b.innerHTML = tts.loading ? `<span class="spin">${icon('speak')}</span>` : icon(tts.paused ? 'play' : 'pause');
    b.title = tts.paused ? 'Resume AI narrator' : 'Pause AI narrator';
  } else {
    b.innerHTML = icon(tts.on ? 'stop' : 'speak');
    b.title = tts.on ? 'Stop reading aloud' : 'Read aloud';
  }
  b.classList.toggle('active', tts.on);
}
$('#btn-tts').onclick = () => {
  if (tts.ai) return tts.paused ? resumeAI() : pauseAI();
  tts.on ? stopTTS() : startTTS();
};

// ---------------------------------------------------------------- AI narrator playback
// Plays human-sounding narration paragraph by paragraph through a real <audio> element,
// so it keeps going with the screen locked and shows lock-screen controls.
const narr = $('#narrator-audio');

// iPhone/iPad only allow audio that starts from a tap. Playing a moment of silence
// inside the tap "unlocks" the element for the paragraphs that follow.
let silentUrl;
function unlockNarrator() {
  if (!silentUrl) {
    const n = 800, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, n * 2, true);
    silentUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }
  narr.src = silentUrl;
  narr.play().catch(() => {});
}

function buildSegs(blocks) {
  const segs = [];
  blocks.forEach((b, bi) => { for (const text of splitForAi(speakable(b.text))) if (text) segs.push({ bi, text }); });
  return segs;
}

function loadChapterSegs(from) {
  tts.blocks = reader.blocks();
  tts.segs = buildSegs(tts.blocks);
  const bi = Math.max(0, tts.blocks.findIndex((b) => b.end > from));
  tts.k = Math.max(0, tts.segs.findIndex((s) => s.bi >= bi));
  tts.jobs = new Map();
}

function aiRequest(text) {
  return narration({ bookId: S.current.id, text, voice: settings.aiVoice, style: settings.aiStyle, signal: tts.abort.signal });
}

function segAudio(k) {
  if (!tts.jobs.has(k)) {
    const p = aiRequest(tts.segs[k].text);
    p.catch(() => {});
    tts.jobs.set(k, p);
  }
  return tts.jobs.get(k);
}

// Near the end of a chapter, prepare the next chapter's opening so there's no gap.
function prefetchNextChapter() {
  const c = reader.chapter + 1;
  if (c >= reader.chapters.length || tts.nextFetched === c) return;
  tts.nextFetched = c;
  const t = document.createElement('template');
  t.innerHTML = reader.chapters[c].html;
  const SEL = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,dd,dt,figcaption,td,th,div';
  const first = [...t.content.querySelectorAll(SEL)].find((el) => !el.querySelector(SEL) && el.textContent.trim());
  const text = first && splitForAi(speakable(first.textContent.replace(/\s+/g, ' ').trim()))[0];
  if (text) aiRequest(text).catch(() => {});
}

function startAI(fromOffset) {
  unlockNarrator();
  if (player.playing) player.pause();
  stopTTS();
  unlockNarrator();
  tts.on = true; tts.ai = true; tts.paused = false; tts.nextFetched = -1;
  tts.abort = new AbortController();
  loadChapterSegs(fromOffset ?? reader.offset);
  updateTTSButton();
  playSeg(tts.token);
}

async function playSeg(token) {
  if (token !== tts.token || !tts.ai) return;
  if (tts.k >= tts.segs.length) {
    if (reader.chapter < reader.chapters.length - 1) {
      reader.showChapter(reader.chapter + 1);
      loadChapterSegs(0);
      return playSeg(token);
    }
    toast('The end — that’s the whole book.');
    return stopTTS();
  }
  const seg = tts.segs[tts.k];
  const b = tts.blocks[seg.bi];
  $$('.speaking').forEach((n) => n.classList.remove('speaking'));
  b.el.classList.add('speaking');
  if (!document.hidden) reader.ensureVisible(b.el);
  const slow = setTimeout(() => { if (token === tts.token) { tts.loading = true; updateTTSButton(); } }, 350);
  let blob;
  try {
    blob = await segAudio(tts.k);
  } catch (e) {
    clearTimeout(slow);
    if (token !== tts.token || e.name === 'AbortError') return;
    stopTTS();
    toast(e.message, 7000);
    if (['auth', 'voice', 'nokey'].includes(e.kind)) openDrawer('settings');
    return;
  }
  clearTimeout(slow);
  if (token !== tts.token) return;
  tts.loading = false;
  for (let j = tts.k + 1; j < Math.min(tts.segs.length, tts.k + 4); j++) segAudio(j);
  if (tts.k >= tts.segs.length - 3) prefetchNextChapter();
  if (narr._url) URL.revokeObjectURL(narr._url);
  narr._url = URL.createObjectURL(blob);
  tts.switching = true;
  narr.src = narr._url;
  setTimeout(() => { tts.switching = false; }, 0);
  narr.playbackRate = settings.ttsRate;
  narr.preservesPitch = true;
  if (tts.paused) { updateTTSButton(); return; }
  try { await narr.play(); }
  catch { tts.paused = true; toast('Tap ▶ at the top to start the narrator'); }
  updateTTSButton();
}

function pauseAI() { tts.paused = true; narr.pause(); updateTTSButton(); }
function resumeAI() {
  if (!tts.ai) return;
  tts.paused = false;
  if (narr.src && narr.src !== silentUrl && narr.readyState > 0 && !narr.ended) narr.play().catch(() => {});
  else playSeg(tts.token);
  updateTTSButton();
}
function skipAI(d) {
  if (!tts.ai) return;
  const curBi = tts.segs[tts.k]?.bi ?? 0;
  const target = Math.max(0, Math.min(tts.blocks.length - 1, curBi + d));
  tts.k = Math.max(0, tts.segs.findIndex((s) => s.bi >= target));
  tts.paused = false;
  playSeg(tts.token);
}

narr.addEventListener('ended', () => {
  if (!tts.ai || narr.src === silentUrl) return;
  tts.k++;
  playSeg(tts.token);
});
narr.addEventListener('pause', () => { if (tts.ai && !tts.switching && !narr.ended && narr.src !== silentUrl && !tts.paused) { tts.paused = true; updateTTSButton(); } });
narr.addEventListener('play', () => {
  if (!tts.ai || narr.src === silentUrl) return;
  if (tts.paused) { tts.paused = false; updateTTSButton(); }
  if (!('mediaSession' in navigator)) return;
  const ms = navigator.mediaSession;
  const h = (k, f) => { try { ms.setActionHandler(k, f); } catch {} };
  h('play', resumeAI);
  h('pause', pauseAI);
  h('nexttrack', () => skipAI(1));
  h('previoustrack', () => skipAI(-1));
  h('seekforward', () => { narr.currentTime = Math.min(narr.duration || 0, narr.currentTime + 15); });
  h('seekbackward', () => { narr.currentTime = Math.max(0, narr.currentTime - 15); });
  h('seekto', null);
  try {
    const u = coverUrl(S.current);
    ms.metadata = new MediaMetadata({
      title: reader.chapters[reader.chapter]?.title || S.current?.title || 'Readwell',
      artist: 'AI narrator',
      album: S.current?.title || '',
      artwork: u ? [{ src: u, sizes: '512x512' }] : [],
    });
  } catch {}
});

// ---------------------------------------------------------------- player view
function openPlayerView() {
  const book = player.book;
  if (!book) return;
  if (book.lastView !== 'listen') { book.lastView = 'listen'; db.put('books', book); }
  show('player');
  $('#p-cover').innerHTML = coverHTML(book);
  $('#p-title').textContent = book.title;
  $('#p-author').textContent = book.author || '';
  $('#btn-read').hidden = !book.format;
  $('#p-rate').value = String(player.rate);
  $('#p-sleep').value = player.sleepEndOfTrack ? '-1' : (player.sleepAt ? $('#p-sleep').value : '0');
  renderTracks();
  updatePlayerUI();
}

function renderTracks() {
  const b = player.book;
  if (!b) return;
  $('#p-tracks').innerHTML = player.tracks.map((t, i) => `
    <li class="${i === player.index ? 'on' : ''}" data-track="${i}">
      <span class="tn">${i + 1}</span><span class="tt">${esc(t.name)}</span>
      <span class="td muted">${player.has(i) ? '' : `<span title="On Google Drive, downloads when needed">${icon('cloud')}</span> `}${b.durations?.[i] ? fmtTime(b.durations[i]) : ''}</span>
    </li>`).join('');
  $('#p-track').textContent = player.tracks.length > 1
    ? `Track ${player.index + 1} of ${player.tracks.length} · ${player.tracks[player.index]?.name || ''}`
    : player.tracks[0]?.name || '';
}

let seeking = false;
function updatePlayerUI() {
  const d = player.duration, t = player.time;
  if (!seeking) $('#p-seek').value = d ? Math.round((t / d) * 1000) : 0;
  $('#p-cur').textContent = fmtTime(seeking && d ? ($('#p-seek').value / 1000) * d : t);
  $('#p-left').textContent = '-' + fmtTime(Math.max(0, d - t));
  const p = player.progress();
  $('#p-overall-bar').style.width = (p * 100).toFixed(1) + '%';
  const durs = player.book?.durations || [];
  const total = durs.reduce((a, b) => a + (b || 0), 0);
  $('#p-overall-txt').textContent = total ? `${Math.round(p * 100)}% · ${fmtTime(total * (1 - p) / player.rate)} left at ${player.rate}×` : '';
  $('#mini-bar').style.width = (p * 100).toFixed(1) + '%';
  if (player.pending) {
    const msg = `Downloading track ${player.index + 1} from Google Drive · ${Math.round(dl.progress * 100)}%`;
    $('#p-track').textContent = msg;
    $('#mini-sub').textContent = msg;
    return;
  }
  $('#mini-sub').textContent = `${player.tracks[player.index]?.name || ''} · ${fmtTime(t)}`;
}

function updatePlayIcons() {
  if (player.pending) {
    const ic = `<span class="spin">${icon('cloud')}</span>`;
    $('#p-play').innerHTML = ic; $('#mini-play').innerHTML = ic;
    return;
  }
  const ic = icon(player.playing ? 'pause' : 'play');
  $('#p-play').innerHTML = ic;
  $('#mini-play').innerHTML = ic;
}

function updateMini() {
  const showMini = !!player.book && S.view !== 'player';
  $('#mini').hidden = !showMini;
  document.body.classList.toggle('has-mini', showMini);
  if (showMini) {
    $('#mini-title').textContent = player.book.title;
    $('#mini-cover').innerHTML = coverHTML(player.book);
    updatePlayerUI();
  }
  updatePlayIcons();
}

player.addEventListener('time', updatePlayerUI);
player.addEventListener('state', () => { updatePlayIcons(); if (player.playing) stopTTS(); updateMini(); });
player.addEventListener('track', () => { renderTracks(); updatePlayerUI(); updatePlayIcons(); if (!player.pending) prefetchTracks(); });

// Tracks that came from another device are downloaded from Drive when needed,
// and the next two are fetched ahead so playback doesn't stop between tracks.
const dl = { progress: 0, jobs: new Map() };
function ensureTrack(i) {
  const book = player.book;
  if (!book) return null;
  const key = book.id + ':' + i;
  if (dl.jobs.has(key)) return dl.jobs.get(key);
  if (!sync.wanted || !['ready', 'syncing'].includes(sync.status)) {
    if (player.pending?.i === i) toast('This track is on your other device. Sign in to Google Drive sync (library → Sync) to download it.', 5000);
    return null;
  }
  const job = sync.fetchTrack(book.id, i, (f) => {
    if (player.book?.id === book.id && player.pending?.i === i) { dl.progress = f; updatePlayerUI(); }
  }).then((blob) => {
    if (player.book?.id === book.id) { player.provide(i, blob); renderTracks(); updatePlayIcons(); }
    dl.progress = 0;
  }).catch((e) => { if (player.pending?.i === i) toast(e.message, 5000); })
    .finally(() => { dl.jobs.delete(key); prefetchTracks(); });
  dl.jobs.set(key, job);
  return job;
}
function prefetchTracks() {
  if (!player.book || dl.jobs.size) return;
  for (let j = player.index; j < Math.min(player.tracks.length, player.index + 3); j++) {
    if (!player.has(j)) { ensureTrack(j); return; }
  }
}
player.addEventListener('missing', (e) => { dl.progress = 0; ensureTrack(e.detail); });
player.addEventListener('meta', () => { renderTracks(); updatePlayerUI(); });
player.addEventListener('save', () => {
  const b = player.book;
  if (!b) return;
  if (player.pending) return;
  const moved = !b.audioPos || b.audioPos.track !== player.index || Math.abs(b.audioPos.time - player.time) > 2;
  b.audioPos = { track: player.index, time: player.time };
  b.audioProgress = player.progress();
  if (moved) { b.audioPosAt = b.dirtyAt = Date.now(); sync.schedule(8000); }
  db.put('books', b);
});
player.addEventListener('sleep', () => { $('#p-sleep').value = '0'; toast('Sleep timer: paused playback'); });

$('#p-play').onclick = () => player.toggle();
$('#mini-play').onclick = () => player.toggle();
$('#p-rew').onclick = $('#mini-rew').onclick = () => player.skip(-15);
$('#p-fwd').onclick = $('#mini-fwd').onclick = () => player.skip(30);
$('#p-prev').onclick = () => player.prevTrack();
$('#p-next').onclick = () => player.nextTrack();
$('#p-rate').onchange = (e) => { player.setRate(Number(e.target.value)); updatePlayerUI(); };
$('#p-sleep').onchange = (e) => {
  const v = Number(e.target.value);
  player.setSleep(v);
  toast(v === 0 ? 'Sleep timer off' : v === -1 ? 'Will pause at the end of this track' : `Will pause in ${v} minutes`);
};
$('#p-seek').addEventListener('input', () => { seeking = true; updatePlayerUI(); });
$('#p-seek').addEventListener('change', () => { seeking = false; player.seek(($('#p-seek').value / 1000) * player.duration); });
$('#p-tracks').addEventListener('click', (e) => {
  const li = e.target.closest('[data-track]');
  if (li) player.goTo(Number(li.dataset.track), 0);
});
$('#mini-open').onclick = () => {
  if (S.current?.id === player.book?.id) openPlayerView();
  else openBook(player.book.id, 'listen');
};
$('#player-back').onclick = () => {
  if (S.prevView === 'reader' && S.current?.format) openReaderView();
  else { show('library'); loadLibrary(); }
};
$('#btn-read').onclick = () => openReaderView();
$('#p-bookmark').onclick = () => addAudioNote();
$('#btn-pnotes').onclick = () => openDrawer('notes');

async function addAudioNote() {
  if (!player.book) return;
  const track = player.index, time = player.time;
  const v = await ask({ title: `Bookmark at ${fmtTime(time)}`, placeholder: 'Add a note (optional)…', okText: 'Save bookmark' });
  if (v == null) return;
  const n = { id: uid(), bookId: player.book.id, type: 'audio', track, time, note: v.trim(), text: '', color: 'blue', createdAt: Date.now() };
  await db.put('notes', n);
  markChanged(n.bookId);
  if (S.current?.id === n.bookId) S.notes.push(n);
  toast('Bookmark saved');
  if (S.drawer === 'notes') renderDrawer();
}

// ---------------------------------------------------------------- drawer (contents / search / notes / settings)
function openDrawer(kind) {
  S.drawer = kind;
  hideSelPop();
  renderDrawer();
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  $('#scrim').hidden = false;
  if (kind === 'search') setTimeout(() => $('#search-q')?.focus(), 200);
}
function closeDrawer() {
  if (!S.drawer) return;
  S.drawer = null;
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#scrim').hidden = true;
}
$('#drawer-close').onclick = closeDrawer;
$('#scrim').onclick = closeDrawer;
$('#btn-toc').onclick = () => openDrawer('toc');
$('#btn-search').onclick = () => openDrawer('search');
$('#btn-notes').onclick = () => openDrawer('notes');
$('#btn-settings').onclick = () => openDrawer('settings');

function renderDrawer() {
  const body = $('#drawer-body');
  const k = S.drawer;
  if (k === 'toc') {
    $('#drawer-title').textContent = 'Contents';
    body.innerHTML = `<ol class="toc">${reader.chapters.map((c, i) =>
      `<li><button data-ch="${i}" class="${i === reader.chapter ? 'on' : ''}">${esc(c.title)}</button></li>`).join('')}</ol>`;
    body.onclick = (e) => {
      const b = e.target.closest('[data-ch]');
      if (!b) return;
      stopTTS(); closeDrawer(); reader.showChapter(Number(b.dataset.ch));
    };
    body.querySelector('.on')?.scrollIntoView({ block: 'center' });
  } else if (k === 'search') {
    $('#drawer-title').textContent = 'Search';
    body.innerHTML = `<div class="search-box big"><span>${icon('search')}</span><input id="search-q" type="search" placeholder="Find in this book" enterkeyhint="search"></div><div id="search-res" class="search-res"></div>`;
    const q = $('#search-q');
    q.value = S.lastSearch || '';
    let t;
    q.oninput = () => { clearTimeout(t); t = setTimeout(() => runSearch(q.value), 250); };
    if (q.value) runSearch(q.value);
    body.onclick = (e) => {
      const r = e.target.closest('[data-hit]');
      if (!r) return;
      const [ci, s, en] = r.dataset.hit.split(':').map(Number);
      stopTTS(); closeDrawer();
      reader.showChapter(ci, { offset: s });
      setTimeout(() => reader.flash(s, en), 50);
    };
  } else if (k === 'notes') {
    renderNotesPanel(body);
  } else if (k === 'settings') {
    $('#drawer-title').textContent = 'Display';
    renderSettings(body);
  }
}

function runSearch(q) {
  S.lastSearch = q;
  const res = $('#search-res');
  q = q.trim();
  if (q.length < 2) { res.innerHTML = ''; return; }
  const needle = q.toLowerCase();
  const hits = [];
  for (let i = 0; i < reader.chapters.length && hits.length < 300; i++) {
    const text = reader.chapterText(i);
    const low = text.toLowerCase();
    let p = low.indexOf(needle);
    while (p >= 0 && hits.length < 300) {
      const a = Math.max(0, p - 50), b = Math.min(text.length, p + needle.length + 70);
      hits.push(`<button class="hit" data-hit="${i}:${p}:${p + needle.length}"><small>${esc(reader.chapters[i].title)}</small>
        <span>${a > 0 ? '…' : ''}${esc(text.slice(a, p))}<mark>${esc(text.slice(p, p + needle.length))}</mark>${esc(text.slice(p + needle.length, b))}…</span></button>`);
      p = low.indexOf(needle, p + needle.length);
    }
  }
  res.innerHTML = hits.length
    ? `<p class="muted">${hits.length >= 300 ? '300+' : hits.length} result${hits.length === 1 ? '' : 's'}</p>` + hits.join('')
    : '<p class="muted">No matches.</p>';
}

// ---------------------------------------------------------------- notes panel
function noteLocation(n, book) {
  if (n.type === 'audio') {
    const tn = book?.trackNames?.[n.track];
    return `${icon('headphones')} ${book?.trackNames?.length > 1 ? esc(tn || 'Track ' + (n.track + 1)) + ' · ' : ''}${fmtTime(n.time)}`;
  }
  if (n.type === 'page') return `${icon('book')} ${esc(n.chapterTitle || 'Page note')}`;
  return `${icon('book')} ${esc(n.chapterTitle || book?.chapterTitles?.[n.chapter] || reader.chapters[n.chapter]?.title || 'Chapter ' + (n.chapter + 1))}`;
}

function noteHTML(n, book, withBook = false) {
  return `<div class="note-item c-${n.color || 'yellow'}" data-note="${n.id}">
    ${withBook ? `<div class="ni-book">${esc(book?.title || '')}</div>` : ''}
    ${n.text ? `<blockquote>${esc(n.text)}</blockquote>` : ''}
    ${n.note ? `<p class="ni-note">${esc(n.note).replace(/\n/g, '<br>')}</p>` : ''}
    <div class="ni-meta"><button class="ni-loc" data-go="${n.id}">${noteLocation(n, book)}</button>
      <span class="muted">${fmtDate(n.createdAt)}</span>
      <span class="spacer"></span>
      <button class="icon-btn sm" data-edit="${n.id}" title="Edit note">${icon('edit')}</button>
      <button class="icon-btn sm" data-del="${n.id}" title="Delete">${icon('trash')}</button>
    </div>
  </div>`;
}

function sortNotes(list) {
  return [...list].sort((a, b) => {
    const at = a.type === 'audio', bt = b.type === 'audio';
    if (at !== bt) return at ? 1 : -1;
    if (at) return a.track - b.track || a.time - b.time;
    return (a.chapter - b.chapter) || (a.start - b.start) || (a.createdAt - b.createdAt);
  });
}

function renderNotesPanel(body) {
  const book = S.current;
  $('#drawer-title').textContent = 'Notes';
  const all = S.notes;
  const f = S.noteFilter;
  const list = sortNotes(all.filter((n) => f === 'all' || (f === 'hl' ? n.type === 'highlight' : f === 'notes' ? !!n.note : n.type === 'audio')));
  const count = (fn) => all.filter(fn).length;
  body.innerHTML = `
    <div class="notes-actions">
      <button class="btn primary sm" id="add-here">${icon('plus')}<span>${S.view === 'player' ? 'Bookmark here' : 'Note on this page'}</span></button>
      <button class="btn ghost sm" id="export-notes">${icon('download')}<span>Export</span></button>
    </div>
    <div class="seg small" id="note-filter">
      <button data-nf="all" class="${f === 'all' ? 'on' : ''}">All ${all.length}</button>
      <button data-nf="hl" class="${f === 'hl' ? 'on' : ''}">Highlights ${count((n) => n.type === 'highlight')}</button>
      <button data-nf="notes" class="${f === 'notes' ? 'on' : ''}">Notes ${count((n) => !!n.note)}</button>
      ${book?.hasAudio ? `<button data-nf="audio" class="${f === 'audio' ? 'on' : ''}">Audio ${count((n) => n.type === 'audio')}</button>` : ''}
    </div>
    <div class="note-list">${list.map((n) => noteHTML(n, book)).join('') ||
      `<p class="muted pad">Nothing here yet. ${S.view === 'player' ? 'Tap “Bookmark here” to save the current moment.' : 'Select any text to highlight it or add a note.'}</p>`}</div>`;
  body.onclick = async (e) => {
    const t = e.target;
    const nf = t.closest('[data-nf]');
    if (nf) { S.noteFilter = nf.dataset.nf; return renderDrawer(); }
    if (t.closest('#add-here')) return S.view === 'player' ? addAudioNote() : addPageNote();
    if (t.closest('#export-notes')) return exportBook(book);
    const id = (t.closest('[data-go]') || t.closest('[data-edit]') || t.closest('[data-del]') || t.closest('[data-note]'))?.dataset;
    if (!id) return;
    const n = all.find((x) => x.id === (id.go || id.edit || id.del || id.note));
    if (!n) return;
    if (id.del) { if (await confirmBox('Delete this note?')) deleteNote(n); return; }
    if (id.edit) return editNote(n);
    closeDrawer();
    goToNote(n);
  };
}

async function editNote(n) {
  const v = await ask({ title: 'Edit note', quote: n.text, value: n.note || '' });
  if (v == null) return;
  n.note = v.trim(); n.updatedAt = Date.now();
  await saveNote(n);
  reader.refreshHighlight(n);
  if (S.view === 'notebook') renderNotebook();
}

async function addPageNote() {
  if (!S.current) return;
  const isPdf = S.current.format === 'pdf';
  const chTitle = isPdf ? 'PDF note' : reader.chapters[reader.chapter]?.title;
  const v = await ask({ title: isPdf ? 'Note' : `Note · ${chTitle}`, placeholder: 'Write anything…' });
  if (!v?.trim()) return;
  const n = {
    id: uid(), bookId: S.current.id, type: 'page', chapter: isPdf ? 0 : reader.chapter,
    start: isPdf ? 0 : reader.offset, end: isPdf ? 0 : reader.offset, chapterTitle: chTitle,
    text: '', note: v.trim(), color: 'green', createdAt: Date.now(),
  };
  S.notes.push(n);
  await db.put('notes', n);
  markChanged(n.bookId);
  toast('Note saved');
  if (S.drawer === 'notes') renderDrawer();
}

async function goToNote(n) {
  if (S.current?.id !== n.bookId) await openBook(n.bookId, n.type === 'audio' ? 'listen' : 'read');
  if (n.type === 'audio') {
    if (player.book?.id !== n.bookId) return;
    if (S.view !== 'player' && S.view !== 'reader') openPlayerView();
    player.goTo(n.track, n.time);
    return;
  }
  if (S.current.format === 'pdf') { if (S.view !== 'reader') openReaderView(); return; }
  if (S.view !== 'reader') openReaderView();
  requestAnimationFrame(() => {
    stopTTS();
    reader.showChapter(n.chapter, { offset: n.start });
    if (n.end > n.start) {
      const m = $(`mark.hl[data-id="${CSS.escape(n.id)}"]`);
      m?.classList.add('pulse');
      setTimeout(() => m?.classList.remove('pulse'), 1600);
    }
  });
}

// ---------------------------------------------------------------- export
function notesMarkdown(book, notes) {
  const lines = [`# ${book.title}`];
  if (book.author) lines.push(`*${book.author}*`);
  lines.push('');
  let lastCh = null;
  const text = sortNotes(notes.filter((n) => n.type !== 'audio'));
  for (const n of text) {
    const ch = n.chapterTitle || book.chapterTitles?.[n.chapter] || `Chapter ${n.chapter + 1}`;
    if (book.format !== 'pdf' && ch !== lastCh) { lines.push(`## ${ch}`, ''); lastCh = ch; }
    if (n.text) lines.push(...n.text.split('\n').map((l) => '> ' + l));
    if (n.note) lines.push((n.text ? '\n' : '') + n.note);
    lines.push(`<sub>${fmtDate(n.createdAt)}${n.color ? ' · ' + n.color : ''}</sub>`, '');
  }
  const audio = sortNotes(notes.filter((n) => n.type === 'audio'));
  if (audio.length) {
    lines.push('## Audio bookmarks', '');
    for (const n of audio) {
      const tn = book.trackNames?.length > 1 ? (book.trackNames[n.track] || `Track ${n.track + 1}`) + ' · ' : '';
      lines.push(`- **${tn}${fmtTime(n.time)}**${n.note ? ' — ' + n.note.replace(/\n/g, ' ') : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function exportBook(book) {
  if (!book) return;
  const notes = S.current?.id === book.id ? S.notes : await db.byIndex('notes', 'bookId', book.id);
  if (!notes.length) return toast('No notes to export yet');
  await ensureChapterTitles(book);
  download(`${book.title.replace(/[\\/:*?"<>|]+/g, '')} - notes.md`, notesMarkdown(book, notes));
}

async function ensureChapterTitles(book) {
  if (book.chapterTitles || !book.format || book.format === 'pdf') return;
  const c = S.current?.id === book.id && S.content ? S.content : await db.get('content', book.id);
  book.chapterTitles = c?.chapters?.map((x) => x.title) || [];
}

// ---------------------------------------------------------------- notebook (all books)
$('#open-notebook').onclick = async () => { show('notebook'); await renderNotebook(); };
$('#notebook-back').onclick = () => { show('library'); loadLibrary(); };
$('#nb-search').addEventListener('input', () => renderNotebook());
$('#notebook-export').onclick = async () => {
  const notes = await db.all('notes');
  if (!notes.length) return toast('No notes yet');
  const books = await db.all('books');
  const parts = [];
  for (const b of books) {
    const ns = notes.filter((n) => n.bookId === b.id);
    if (!ns.length) continue;
    await ensureChapterTitles(b);
    parts.push(notesMarkdown(b, ns));
  }
  download('Readwell notebook.md', parts.join('\n---\n\n'));
};

async function renderNotebook() {
  const [notes, books] = await Promise.all([db.all('notes'), db.all('books')]);
  const q = $('#nb-search').value.trim().toLowerCase();
  const byId = new Map(books.map((b) => [b.id, b]));
  for (const b of books) await ensureChapterTitles(b);
  const groups = new Map();
  for (const n of notes) {
    if (q && !((n.text || '') + ' ' + (n.note || '')).toLowerCase().includes(q)) continue;
    if (!byId.has(n.bookId)) continue;
    if (!groups.has(n.bookId)) groups.set(n.bookId, []);
    groups.get(n.bookId).push(n);
  }
  const order = [...groups.keys()].sort((a, b) => (byId.get(b).openedAt || 0) - (byId.get(a).openedAt || 0));
  $('#nb-list').innerHTML = order.map((id) => {
    const b = byId.get(id);
    return `<section class="nb-group"><header><span class="nb-cover">${coverHTML(b)}</span>
      <div><h3>${esc(b.title)}</h3><span class="muted">${groups.get(id).length} item${groups.get(id).length === 1 ? '' : 's'}</span></div></header>
      ${sortNotes(groups.get(id)).map((n) => noteHTML(n, b)).join('')}</section>`;
  }).join('') || `<div class="empty"><div class="empty-art">${icon('notebook')}</div><h2>${q ? 'No matches' : 'No notes yet'}</h2>
    <p>${q ? 'Try a different search.' : 'Highlights, notes and audio bookmarks from all your books will collect here.'}</p></div>`;
  $('#nb-list').onclick = async (e) => {
    const t = e.target;
    const d = (t.closest('[data-go]') || t.closest('[data-edit]') || t.closest('[data-del]') || t.closest('[data-note]'))?.dataset;
    if (!d) return;
    const n = notes.find((x) => x.id === (d.go || d.edit || d.del || d.note));
    if (!n) return;
    if (d.del) { if (await confirmBox('Delete this note?')) { await forgetNote(n); if (S.current?.id === n.bookId) { S.notes = S.notes.filter((x) => x.id !== n.id); reader.removeHighlight(n.id); } renderNotebook(); } return; }
    if (d.edit) {
      const v = await ask({ title: 'Edit note', quote: n.text, value: n.note || '' });
      if (v == null) return;
      n.note = v.trim();
      await saveNote(n);
      if (S.current?.id === n.bookId) { const live = S.notes.find((x) => x.id === n.id); if (live) { live.note = n.note; live.type = n.type; reader.refreshHighlight(live); } }
      return renderNotebook();
    }
    if (S.current?.id === n.bookId) return goToNote(S.notes.find((x) => x.id === n.id) || n);
    goToNote(n);
  };
}

// ---------------------------------------------------------------- settings
function applySettings() {
  const r = document.documentElement;
  r.dataset.theme = settings.theme;
  r.style.setProperty('--fs', settings.size + 'px');
  r.style.setProperty('--lh', settings.line);
  r.style.setProperty('--reading-font', FONTS[settings.font] || FONTS.serif);
  r.style.setProperty('--align', settings.align);
  r.style.setProperty('--measure', { narrow: '46rem', normal: '40rem', wide: '33rem' }[settings.margin]);
  document.querySelector('meta[name="theme-color"]').content = THEME_COLOR[settings.theme] || '#f7f3ea';
  reader.marginScale = { narrow: 0.45, normal: 1, wide: 1.7 }[settings.margin];
  if (reader.mode !== settings.mode) reader.setMode(settings.mode);
  else reader.layout();
}

function aiSettingsHTML() {
  const key = aiKey();
  const used = aiUsage();
  if (!key) return `
    <div class="ai-box">
      <p><b>Human-sounding narration</b> by OpenAI. It reads like an audiobook narrator, with natural pacing and emotion, and keeps playing when your screen is locked.</p>
      <ol>
        <li>Sign in at <a href="https://platform.openai.com/api-keys" target="_blank" rel="noopener">platform.openai.com/api-keys</a> and tap <b>Create new secret key</b>.</li>
        <li>Add a little credit under <b>Billing</b> ($5 is plenty to start). Tip: set a monthly limit there too.</li>
        <li>Paste the key here.</li>
      </ol>
      <div class="key-row"><input type="password" id="ai-key" placeholder="sk-…" autocomplete="off" autocapitalize="off" spellcheck="false">
        <button class="btn primary sm" data-ai="save">Save</button></div>
      <p class="hint">Costs about <b>$1 per hour</b> of listening (a typical novel is $5–15), paid to OpenAI from your account. The key is stored only on this device, sent only to OpenAI, and never synced or uploaded anywhere else. Paragraphs you've heard are saved on the device, so listening again is free.</p>
    </div>`;
  return `
    <div class="set-group"><label>Narrator</label>
      <div class="voice-row"><select data-select="aiVoice">${AI_VOICES.map(([v, label]) =>
        `<option value="${v}" ${v === settings.aiVoice ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>
        <button class="btn sm" data-ai="try">${icon('play')}<span>Try</span></button></div></div>
    <div class="set-group"><label>Style</label>
      <div class="seg wrap">${Object.entries(AI_STYLES).map(([k, [label]]) =>
        `<button data-set="aiStyle" data-v="${k}" class="${settings.aiStyle === k ? 'on' : ''}">${label}</button>`).join('')}</div></div>
    <div class="ai-meta">
      <span>Estimated spent on this device: <b>$${used.dollars.toFixed(2)}</b></span>
      <span id="ai-cache" class="muted"></span>
      <span class="ai-actions"><button class="link-btn" data-ai="clear">Clear saved narration</button> · <button class="link-btn" data-ai="remove">Remove API key</button></span>
    </div>`;
}

let aiSampleAudio;
async function handleAiAction(act, body) {
  if (act === 'save') {
    const v = $('#ai-key').value.trim();
    if (!/^sk-[\w-]{20,}$/.test(v)) return toast('That doesn’t look like an OpenAI key. It should start with “sk-”.', 5000);
    setAiKey(v);
    toast('Key saved on this device. Tap “Try” to hear a narrator.');
    return renderSettings(body);
  }
  if (act === 'remove') {
    if (!(await confirmBox('Remove your OpenAI key from this device?', 'Remove'))) return;
    setAiKey('');
    stopTTS();
    return renderSettings(body);
  }
  if (act === 'clear') {
    await clearCache();
    toast('Saved narration cleared');
    return renderSettings(body);
  }
  if (act === 'try') {
    const btn = body.querySelector('[data-ai="try"]');
    stopTTS();
    if (player.playing) player.pause();
    aiSampleAudio = aiSampleAudio || new Audio();
    aiSampleAudio.pause();
    btn.disabled = true;
    btn.innerHTML = `<span class="spin">${icon('speak')}</span><span>…</span>`;
    try {
      const blob = await aiSample(settings.aiVoice, settings.aiStyle);
      aiSampleAudio.src = URL.createObjectURL(blob);
      aiSampleAudio.playbackRate = settings.ttsRate;
      await aiSampleAudio.play().catch(() => toast('Tap Try again to play the sample'));
    } catch (e) { toast(e.message, 6000); }
    btn.disabled = false;
    btn.innerHTML = `${icon('play')}<span>Try</span>`;
  }
}

function renderSettings(body) {
  const voices = 'speechSynthesis' in window ? speechSynthesis.getVoices() : [];
  const opt = (name, v, label) => `<button data-set="${name}" data-v="${v}" class="${String(settings[name]) === String(v) ? 'on' : ''}">${label}</button>`;
  body.innerHTML = `
    <div class="set-group"><label>Theme</label>
      <div class="themes">${['light', 'paper', 'sepia', 'dark', 'black'].map((t) =>
        `<button data-set="theme" data-v="${t}" class="theme-sw t-${t} ${settings.theme === t ? 'on' : ''}" title="${t}">Aa</button>`).join('')}</div></div>
    <div class="set-group"><label>Text size <span class="muted" id="size-val">${settings.size}px</span></label>
      <div class="stepper"><button data-step="size" data-d="-1">A−</button>
        <input type="range" min="13" max="34" value="${settings.size}" data-range="size">
        <button data-step="size" data-d="1">A+</button></div></div>
    <div class="set-group"><label>Font</label>
      <div class="seg wrap">${opt('font', 'serif', '<span style="font-family:' + FONTS.serif.replace(/"/g, '') + '">Serif</span>')}${opt('font', 'book', '<span style="font-family:' + FONTS.book.replace(/"/g, '') + '">Charter</span>')}${opt('font', 'sans', '<span style="font-family:' + FONTS.sans.replace(/"/g, '') + '">Sans</span>')}${opt('font', 'readable', '<span style="font-family:' + FONTS.readable.replace(/"/g, '') + '">Readable</span>')}</div></div>
    <div class="set-group"><label>Line spacing</label>
      <div class="seg">${opt('line', 1.35, 'Tight')}${opt('line', 1.6, 'Normal')}${opt('line', 1.9, 'Loose')}</div></div>
    <div class="set-group"><label>Margins</label>
      <div class="seg">${opt('margin', 'narrow', 'Narrow')}${opt('margin', 'normal', 'Normal')}${opt('margin', 'wide', 'Wide')}</div></div>
    <div class="set-group"><label>Alignment</label>
      <div class="seg">${opt('align', 'left', 'Left')}${opt('align', 'justify', 'Justified')}</div></div>
    <div class="set-group"><label>Layout</label>
      <div class="seg">${opt('mode', 'paged', 'Pages')}${opt('mode', 'scroll', 'Scroll')}</div></div>
    <h4 class="set-h">Read aloud</h4>
    <div class="set-group"><label>Voice</label>
      <div class="seg">${opt('engine', 'device', 'Device voice')}${opt('engine', 'ai', 'AI narrator')}</div></div>
    ${settings.engine === 'ai' ? aiSettingsHTML() : `    <div class="set-group"><label>Device voice</label>
      <div class="voice-row"><select data-select="voice"><option value="">Best available${rankedVoices()[0] ? ' (' + esc(rankedVoices()[0].name) + ')' : ''}</option>${rankedVoices().filter((v) => voiceTier(v) > -5).map((v) =>
        `<option value="${esc(v.voiceURI)}" ${v.voiceURI === settings.voice ? 'selected' : ''}>${esc(v.name)} (${esc(v.lang)})${voiceLabel(v)}</option>`).join('')}</select>
        <button class="btn sm" data-preview="1">${icon('play')}<span>Try</span></button></div>
      ${rankedVoices().some((v) => voiceTier(v) >= 2) ? '' : `<p class="hint">${/iPad|iPhone|Macintosh/.test(navigator.userAgent)
        ? 'For a much more human voice: open the <b>Settings</b> app → <b>Accessibility</b> → <b>Spoken Content</b> → <b>Voices</b> → <b>English</b>, and download a voice marked <b>Premium</b> or <b>Enhanced</b> (for example Ava, Zoe or Evan). Then come back and pick it here.'
        : 'For a much more human voice, install a “Natural” or “Enhanced” voice in your system’s speech settings, or use Microsoft Edge, which includes natural voices.'}</p>`}</div>
`}
    <div class="set-group"><label>Reading speed <span class="muted" id="tts-val">${settings.ttsRate}×</span></label>
      <input type="range" min="0.5" max="2.5" step="0.1" value="${settings.ttsRate}" data-range="ttsRate"></div>`;
  if (settings.engine === 'ai' && aiKey()) cacheInfo().then(({ count, bytes }) => {
    const el = $('#ai-cache');
    if (el && count) el.textContent = `Saved narration: ${count} paragraphs, ${(bytes / 1048576).toFixed(1)} MB`;
  }).catch(() => {});
  body.onclick = (e) => {
    const ai = e.target.closest('[data-ai]');
    if (ai) return handleAiAction(ai.dataset.ai, body);
    const b = e.target.closest('[data-set]');
    if (b) {
      const k = b.dataset.set;
      if ((k === 'engine' || k === 'aiStyle') && tts.on) stopTTS();
      settings[k] = typeof DEFAULTS[k] === 'number' ? Number(b.dataset.v) : b.dataset.v;
      saveSettings(); applySettings(); renderSettings(body);
      return;
    }
    if (e.target.closest('[data-preview]')) {
      stopTTS();
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance('The lighthouse keeper had not seen a ship in eleven days. Each evening she climbed the hundred and four steps, and wound the clockwork.');
      const v = voice();
      if (v) { u.voice = v; u.lang = v.lang; }
      u.rate = settings.ttsRate;
      speechSynthesis.speak(u);
      return;
    }
    const s = e.target.closest('[data-step]');
    if (s) { settings.size = Math.max(13, Math.min(34, settings.size + Number(s.dataset.d))); saveSettings(); applySettings(); renderSettings(body); }
  };
  body.oninput = (e) => {
    const r = e.target.closest('[data-range]');
    if (r) {
      const k = r.dataset.range;
      settings[k] = Number(r.value);
      if (k === 'size') $('#size-val').textContent = settings.size + 'px';
      if (k === 'ttsRate') { $('#tts-val').textContent = settings.ttsRate + '×'; narr.playbackRate = settings.ttsRate; }
      saveSettings();
      if (k === 'size') { clearTimeout(body._t); body._t = setTimeout(applySettings, 120); }
    }
  };
  body.onchange = (e) => {
    const s = e.target.closest('[data-select]');
    if (s) { settings[s.dataset.select] = s.value; saveSettings(); if (s.dataset.select === 'aiVoice' && tts.ai) stopTTS(); }
  };
  body.onkeydown = (e) => { if (e.key === 'Enter' && e.target.id === 'ai-key') handleAiAction('save', body); };
}
if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', () => { if (S.drawer === 'settings') renderDrawer(); });

// ---------------------------------------------------------------- sync UI
let actionTimer;
function actionToast(msg, label, fn) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span> <button class="toast-btn">${esc(label)}</button>`;
  t.classList.add('show', 'actionable');
  t.querySelector('button').onclick = () => { t.classList.remove('show', 'actionable'); fn(); };
  clearTimeout(actionTimer);
  actionTimer = setTimeout(() => t.classList.remove('show', 'actionable'), 9000);
}

function ago(ts) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return fmtDate(ts);
}

const SYNC_LABEL = {
  ready: 'Synced', syncing: 'Syncing…', error: 'Sync issue', offline: 'Offline', expired: 'Reconnect',
  signedout: 'Sync', notconfigured: 'Sync',
};
function renderSync() {
  const st = sync.status;
  const btn = $('#sync-btn');
  btn.hidden = st === 'unknown' || st === 'unavailable';
  btn.dataset.state = st === 'signedout' && sync.wanted ? 'error' : st;
  $('#sync-lbl').textContent = st === 'signedout' && sync.wanted ? 'Sign in again' : (SYNC_LABEL[st] || 'Sync');
  btn.title = sync.message || $('#sync-lbl').textContent;
  if (!$('#sync-dialog').open) return;
  const signedIn = ['ready', 'syncing', 'error', 'offline'].includes(st) && !!sync.token;
  if (st === 'expired') btn.dataset.state = 'error';
  let status;
  if (st === 'notconfigured') status = 'Google sign-in isn’t set up on this website yet. The site owner needs to add the Google keys (see the README).';
  else if (st === 'signedout') status = sync.wanted ? 'This device was signed out of Google. Sign in again to keep syncing.' : 'Sign in with Google to keep the same library on your iPhone, iPad and computer.';
  else if (st === 'expired') status = 'Google needs you to reconnect (sign-ins last about an hour in the browser). Your changes are saved and will sync after you reconnect.';
  else if (st === 'syncing') status = sync.message || 'Syncing…';
  else if (st === 'error') status = 'Last sync didn’t finish: ' + (sync.message || 'unknown problem') + '. It will retry automatically.';
  else if (st === 'offline') status = 'You’re offline. Changes are saved on this device and will sync when you’re back online.';
  else status = 'Everything is up to date.';
  $('#sync-status').textContent = status;
  $('#sync-who').textContent = signedIn ? `${sync.email ? 'Signed in as ' + sync.email + ' · ' : ''}Last synced ${ago(sync.lastSync)}` : '';
  $('#sync-in').hidden = signedIn || st === 'notconfigured';
  $('#sync-in').textContent = st === 'expired' ? 'Reconnect' : 'Sign in with Google';
  $('#sync-out').hidden = !(signedIn || st === 'expired');
  $('#sync-now').hidden = !signedIn;
  $('#sync-now').disabled = st === 'syncing';
}
sync.addEventListener('status', renderSync);
$('#sync-btn').onclick = () => { $('#sync-dialog').showModal(); renderSync(); };
$('#sync-close').onclick = () => $('#sync-dialog').close();
$('#sync-in').onclick = () => sync.signIn(sync.status === 'expired');
$('#sync-now').onclick = () => sync.run();
$('#sync-out').onclick = async () => {
  if (!(await confirmBox('Sign this device out of Google Drive sync? Your books stay on this device and in your Drive.', 'Sign out'))) return;
  await sync.signOut();
  renderSync();
};
setInterval(() => { if ($('#sync-dialog').open) renderSync(); }, 15000);

// Apply what a sync brought in from other devices.
async function onSynced({ ids, notes, positions }) {
  const cur = S.current;
  S.books = await db.all('books');
  if (S.view === 'library') renderLibrary();
  if (S.view === 'notebook') renderNotebook();
  if (cur && ids.has(cur.id) && cur.format && !S.content) {
    S.content = await db.get('content', cur.id);
    if (S.content && S.view === 'library') toast(`“${cur.title}” is ready to read`);
  }
  if (cur && notes.has(cur.id)) {
    S.notes = await db.byIndex('notes', 'bookId', cur.id);
    if (reader.book?.id === cur.id) {
      reader.notes = S.notes;
      if (S.view === 'reader' && cur.format !== 'pdf') {
        S.mute = true;
        try { reader.showChapter(reader.chapter, { offset: reader.offset }); } finally { S.mute = false; }
      }
    }
    if (S.drawer === 'notes') renderDrawer();
  }
  for (const p of positions) {
    const b = live(p.id);
    if (!b) continue;
    if (p.kind === 'read' && S.view === 'reader' && cur?.id === p.id && reader.book && b.pos) {
      const target = { ...b.pos };
      if (target.chapter === reader.chapter && Math.abs(target.offset - reader.offset) < 400) continue;
      actionToast(`You read to ${Math.round((b.progress || 0) * 100)}% on another device`, 'Go there', () => reader.showChapter(target.chapter, { offset: target.offset }));
    }
    if (p.kind === 'listen' && player.book?.id === p.id && !player.playing && b.audioPos) {
      player.loadTrack(Math.min(b.audioPos.track, player.tracks.length - 1), b.audioPos.time, false);
      updatePlayerUI();
      toast(`Picked up at ${fmtTime(b.audioPos.time)} from your other device`);
    }
  }
  updateMini();
}

// ---------------------------------------------------------------- iPhone / iPad install tip
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
if (isIOS && !standalone && !localStorage.getItem('rw.tipDismissed')) $('#install-tip').hidden = false;
$('#install-tip-close').onclick = () => { $('#install-tip').hidden = true; localStorage.setItem('rw.tipDismissed', '1'); };

// ---------------------------------------------------------------- boot
hydrateIcons();
applySettings();
updatePlayIcons();
updateTTSButton();
loadLibrary();
sync.init().then(() => {
  if (sync.justSignedIn) toast('Signed in with Google. Syncing your library…', 4000);
  else if (sync.authError && sync.authError !== 'access_denied' && !sync.needsInteractive) toast('Google sign-in didn’t finish (' + sync.authError + ').', 6000);
  else if (sync.needsInteractive) renderSync();
});
window.addEventListener('pagehide', () => { if (player.book) player.dispatchEvent(new Event('save')); });
document.addEventListener('visibilitychange', () => { if (document.hidden && player.book) player.dispatchEvent(new Event('save')); });

if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !location.hostname.match(/^(localhost|127\.)/)) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// handy for debugging from the console
window.readwell = { S, reader, player, db, sync };
