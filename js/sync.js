// Google Drive sync. Everything Audioworks syncs lives in a "Audioworks" folder in the
// user's own Drive (drive.file scope: the app can only see files it created).
//
// Per book, the folder holds:
//   "<title> - Audioworks data.json"  metadata, reading + listening position, notes  (rwKind=data)
//   "<title>.<ext>"                 the original ebook file                       (rwKind=source)
//   "<title> - cover.<ext>"         cover image                                   (rwKind=cover)
//   "<title> - 01 <track>.<ext>"    audiobook tracks                              (rwKind=track, rwIndex)
// Each piece of data carries a timestamp; the newest wins, notes merge one by one.
import { db } from './db.js';
import { GOOGLE_CLIENT_ID } from './config.js';

const API = 'https://www.googleapis.com/drive/v3';
const UP = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SMALL = 5 * 1024 * 1024;
const CHUNK = 8 * 1024 * 1024;
const META_KEYS = ['title', 'author', 'format', 'hasAudio', 'trackNames', 'chapterTitles', 'sourceName', 'sourceType', 'sourceAt', 'coverAt', 'addedAt'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const noteTime = (n) => n.updatedAt || n.createdAt || 0;
const safe = (s) => String(s || 'Untitled').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80);
const ext = (name, fallback) => (name && /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]) || fallback;
const jsonBlob = (o) => new Blob([JSON.stringify(o)], { type: 'application/json' });

export function isDirty(b) { return (b.dirtyAt || 0) > (b.syncedAt || 0); }

// stable representation, used to tell whether two copies differ
function canon(d) {
  if (!d) return '';
  const notes = [...(d.notes || [])].map((n) => {
    const { bookId, ...rest } = n;
    return Object.fromEntries(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
  }).sort((a, b) => a.id.localeCompare(b.id));
  const dn = [...(d.deletedNotes || [])].sort((a, b) => a.id.localeCompare(b.id));
  const meta = Object.fromEntries(META_KEYS.map((k) => [k, d[k] ?? null]));
  return JSON.stringify([meta, d.metaAt || 0, d.pos || null, d.audioPos || null, d.progress || 0, d.audioProgress || 0, notes, dn]);
}

export class Sync extends EventTarget {
  // hooks: live(id) -> in-memory book or null; parse(file) -> parsed book;
  //        removeLocal(id); changed({ids, notes:Set, positions:[...]})
  constructor(hooks) {
    super();
    this.h = hooks;
    this.status = 'unknown';
    this.message = '';
    this.email = '';
    this.lastSync = Number(localStorage.getItem('rw.lastSync')) || 0;
    this.index = null;
    this.timer = null;
  }

  get wanted() { return localStorage.getItem('rw.sync') === '1'; }

  _set(status, message = '') {
    this.status = status;
    this.message = message;
    this.dispatchEvent(new Event('status'));
  }

  progress(text) { this.message = text; this.dispatchEvent(new Event('status')); }

  // ---------- auth (browser-only Google sign-in, no server needed) ----------
  // Uses Google's OAuth "token" redirect flow, which works on a static site such as
  // GitHub Pages. Access tokens last about an hour; after that the app quietly asks
  // Google for a new one (a quick redirect at launch) or shows "Reconnect".
  get redirectUri() { return location.origin + location.pathname.replace(/index\.html$/, ''); }

  _saved() { try { return JSON.parse(localStorage.getItem('rw.gtoken') || 'null'); } catch { return null; } }

  async init() {
    if (!GOOGLE_CLIENT_ID) { this._set('unavailable'); return; }
    this._takeRedirect();
    const t = this._saved();
    this.email = localStorage.getItem('rw.gemail') || '';
    if (t?.token && t.exp > Date.now()) { this.token = t.token; this.exp = t.exp; }
    if (!this.wanted) { this._set('signedout'); return; }
    if (!this.token) {
      // signed in before, token expired: renew silently once in a while
      const last = Number(localStorage.getItem('rw.silentAt')) || 0;
      if (Date.now() - last > 10 * 60_000 && !this.h.busy?.()) { localStorage.setItem('rw.silentAt', Date.now()); return this.signIn(true); }
      this._set('expired');
    } else {
      this._set('ready');
      if (!this.email) this._loadEmail();
    }
    this.schedule(300);
    setInterval(() => this.schedule(0), 90_000);
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (!this.token || Date.now() > this.exp) {
        if (Date.now() - hiddenAt > 30 * 60_000 && !this.h.busy?.()) return this.signIn(true);
        this._set('expired');
        return;
      }
      this.schedule(0);
    });
    addEventListener('online', () => this.schedule(0));
  }

  // The page we come back to after Google: #access_token=…&expires_in=…&state=…
  _takeRedirect() {
    if (!location.hash.includes('state=')) return;
    const p = new URLSearchParams(location.hash.slice(1));
    const expected = localStorage.getItem('rw.gstate');
    if (!p.get('state') || p.get('state') !== expected) return;
    localStorage.removeItem('rw.gstate');
    history.replaceState(null, '', location.pathname + location.search);
    if (p.get('access_token')) {
      this.token = p.get('access_token');
      this.exp = Date.now() + Math.max(60, Number(p.get('expires_in') || 3600) - 120) * 1000;
      localStorage.setItem('rw.gtoken', JSON.stringify({ token: this.token, exp: this.exp }));
      if (!this.wanted) this.justSignedIn = true;
      localStorage.setItem('rw.sync', '1');
      this._loadEmail();
    } else if (p.get('error')) {
      this.authError = p.get('error');
      if (['interaction_required', 'login_required', 'consent_required'].includes(this.authError)) this.needsInteractive = true;
    }
  }

  async _loadEmail() {
    try {
      const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + this.token } });
      const j = await r.json();
      if (j.email) { this.email = j.email; localStorage.setItem('rw.gemail', j.email); this.dispatchEvent(new Event('status')); }
    } catch {}
  }

  async _auth() {
    if (this.token && Date.now() < this.exp) return this.token;
    this.token = null;
    throw Object.assign(new Error('Google sign-in expired'), { expired: true });
  }

  // silent = try without showing Google's screen (works while you're signed in to Google)
  signIn(silent = false) {
    if (!GOOGLE_CLIENT_ID) return;
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem('rw.gstate', state);
    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: this.redirectUri,
      response_type: 'token',
      scope: 'openid email https://www.googleapis.com/auth/drive.file',
      include_granted_scopes: 'true',
      state,
    });
    if (this.email) params.set('login_hint', this.email);
    if (silent && this.email && !this.needsInteractive) params.set('prompt', 'none');
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + params;
  }

  async signOut() {
    if (this.token) await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(this.token), { method: 'POST' }).catch(() => {});
    for (const k of ['rw.sync', 'rw.gtoken', 'rw.gemail', 'rw.silentAt']) localStorage.removeItem(k);
    this.token = null;
    this.email = '';
    this.folderId = null;
    this.index = null;
    this._set('signedout');
  }

  // ---------- Drive REST ----------
  async api(url, opts = {}, tries = 0) {
    const token = await this._auth();
    let r;
    try { r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + token } }); }
    catch (e) { if (tries < 2) { await sleep(1500 * (tries + 1)); return this.api(url, opts, tries + 1); } throw e; }
    if (r.status === 401) { this.token = null; localStorage.removeItem('rw.gtoken'); throw Object.assign(new Error('Google sign-in expired'), { expired: true }); }
    if ((r.status === 429 || r.status >= 500 || r.status === 403) && tries < 3) {
      const body = r.status === 403 ? await r.clone().text() : '';
      if (r.status !== 403 || /rate|quota|limit/i.test(body)) { await sleep(1000 * 2 ** tries); return this.api(url, opts, tries + 1); }
    }
    if (!r.ok && r.status !== 308) throw new Error(`Google Drive error ${r.status}: ${(await r.text()).slice(0, 160)}`);
    return r;
  }

  async folder() {
    if (this.folderId) return this.folderId;
    const q = `mimeType='${FOLDER_MIME}' and trashed=false and appProperties has { key='rwRoot' and value='1' }`;
    const found = await (await this.api(`${API}/files?` + new URLSearchParams({ q, fields: 'files(id)', spaces: 'drive' }))).json();
    if (found.files?.[0]) this.folderId = found.files[0].id;
    else {
      const made = await (await this.api(`${API}/files?fields=id`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Audioworks', mimeType: FOLDER_MIME, appProperties: { rwRoot: '1' } }),
      })).json();
      this.folderId = made.id;
    }
    return this.folderId;
  }

  async list() {
    const folder = await this.folder();
    const files = [];
    let pageToken;
    do {
      const p = new URLSearchParams({
        q: `'${folder}' in parents and trashed=false`,
        fields: 'nextPageToken,files(id,name,size,mimeType,modifiedTime,appProperties)', pageSize: '1000',
      });
      if (pageToken) p.set('pageToken', pageToken);
      const j = await (await this.api(`${API}/files?${p}`)).json();
      files.push(...(j.files || []));
      pageToken = j.nextPageToken;
    } while (pageToken);
    const books = new Map();
    for (const f of files) {
      const a = f.appProperties || {};
      if (!a.rwBook) continue;
      const e = books.get(a.rwBook) || { tracks: [] };
      books.set(a.rwBook, e);
      if (a.rwKind === 'track') e.tracks[Number(a.rwIndex)] = f;
      else e[a.rwKind] = f;
    }
    this.index = books;
    return books;
  }

  async upload({ blob, name, mime, props, fileId }, onProgress) {
    mime = mime || blob.type || 'application/octet-stream';
    const meta = fileId ? (props ? { appProperties: props } : {}) : { name, mimeType: mime, parents: [await this.folder()], appProperties: props };
    const path = `${UP}/files${fileId ? '/' + fileId : ''}`;
    const method = fileId ? 'PATCH' : 'POST';
    if (blob.size <= SMALL) {
      const b = 'rw' + Math.random().toString(36).slice(2);
      const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${mime}\r\n\r\n`, blob, `\r\n--${b}--`]);
      const r = await this.api(`${path}?uploadType=multipart&fields=id,modifiedTime,size`, { method, headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body });
      onProgress?.(1);
      return r.json();
    }
    const init = await this.api(`${path}?uploadType=resumable&fields=id,modifiedTime,size`, {
      method,
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(blob.size) },
      body: JSON.stringify(meta),
    });
    const loc = init.headers.get('Location');
    if (!loc) throw new Error('Google Drive didn’t return an upload address');
    for (let s = 0; s < blob.size; s += CHUNK) {
      const e = Math.min(blob.size, s + CHUNK);
      let r;
      for (let attempt = 0; ; attempt++) {
        try {
          r = await fetch(loc, { method: 'PUT', headers: { 'Content-Range': `bytes ${s}-${e - 1}/${blob.size}` }, body: blob.slice(s, e) });
          if (r.ok || r.status === 308) break;
          if (r.status < 500) throw Object.assign(new Error('Upload rejected: ' + r.status), { fatal: true });
        } catch (err) {
          if (err.fatal || attempt >= 4) throw err;
        }
        await sleep(2000 * (attempt + 1));
      }
      onProgress?.(e / blob.size);
      if (r.ok) return r.json();
    }
    throw new Error('Upload did not complete');
  }

  async download(file, onProgress) {
    const size = Number(file.size) || 0;
    const url = `${API}/files/${file.id}?alt=media`;
    if (!size || size <= CHUNK) {
      const b = await (await this.api(url)).blob();
      onProgress?.(1);
      return file.mimeType ? new Blob([b], { type: file.mimeType }) : b;
    }
    const parts = [];
    for (let s = 0; s < size; s += CHUNK) {
      const e = Math.min(size, s + CHUNK) - 1;
      const r = await this.api(url, { headers: { Range: `bytes=${s}-${e}` } });
      parts.push(await r.blob());
      onProgress?.((e + 1) / size);
    }
    return new Blob(parts, { type: file.mimeType || '' });
  }

  async trash(id) {
    await this.api(`${API}/files/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }).catch(() => {});
  }

  // ---------- scheduling ----------
  schedule(ms = 6000) {
    if (!this.wanted || !this.token) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(), ms);
  }

  bookDeleted(id) {
    const q = JSON.parse(localStorage.getItem('rw.deletedBooks') || '[]');
    q.push({ id, at: Date.now() });
    localStorage.setItem('rw.deletedBooks', JSON.stringify(q));
    this.schedule(1500);
  }

  // ---------- the sync pass ----------
  async run() {
    if (!this.wanted) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    this._set('syncing', 'Syncing…');
    const changed = { ids: new Set(), notes: new Set(), positions: [] };
    try {
      const remote = await this.list();
      await this._pushDeletions(remote);
      await this._pull(remote, changed);
      await this._push(remote, changed);
      await this._pullContent(remote, changed);
      this.lastSync = Date.now();
      localStorage.setItem('rw.lastSync', this.lastSync);
      this._set('ready');
    } catch (err) {
      console.error('sync', err);
      if (err.expired) this._set('expired');
      else this._set(navigator.onLine === false ? 'offline' : 'error', err.message || 'Sync failed');
    } finally {
      this.running = false;
      if (changed.ids.size || changed.notes.size || changed.positions.length) this.h.changed(changed);
      if (this.again) { this.again = false; this.schedule(1000); }
    }
  }

  async _book(id) { return this.h.live(id) || await db.get('books', id); }

  async _pushDeletions(remote) {
    const q = JSON.parse(localStorage.getItem('rw.deletedBooks') || '[]');
    for (const d of q) {
      const e = remote.get(d.id);
      if (e) {
        const tomb = jsonBlob({ v: 1, id: d.id, deleted: true, deletedAt: d.at });
        if (e.data) await this.upload({ blob: tomb, fileId: e.data.id });
        else await this.upload({ blob: tomb, name: 'deleted book - Audioworks data.json', mime: 'application/json', props: { rwBook: d.id, rwKind: 'data' } });
        for (const f of [e.source, e.cover, ...e.tracks]) if (f) await this.trash(f.id);
        remote.delete(d.id);
      }
      const left = JSON.parse(localStorage.getItem('rw.deletedBooks') || '[]').filter((x) => x.id !== d.id);
      localStorage.setItem('rw.deletedBooks', JSON.stringify(left));
    }
  }

  async buildData(book) {
    const notes = (await db.byIndex('notes', 'bookId', book.id)).map(({ bookId, ...n }) => n);
    const d = { v: 1, id: book.id };
    for (const k of META_KEYS) d[k] = book[k] ?? null;
    d.metaAt = book.metaAt || book.addedAt || 0;
    d.durations = book.durations || [];
    d.pos = book.pos ? { chapter: book.pos.chapter, offset: book.pos.offset, at: book.posAt || 0 } : null;
    d.progress = book.progress || 0;
    d.audioPos = book.audioPos ? { track: book.audioPos.track, time: book.audioPos.time, at: book.audioPosAt || 0 } : null;
    d.audioProgress = book.audioProgress || 0;
    d.lastView = book.lastView || null;
    d.notes = notes;
    d.deletedNotes = book.deletedNotes || [];
    return d;
  }

  async _pull(remote, changed) {
    for (const [id, e] of remote) {
      if (!e.data) continue;
      let book = await this._book(id);
      if (book && book.remote?.dataModified === e.data.modifiedTime) continue; // nothing new there
      const r = await (await this.api(`${API}/files/${e.data.id}?alt=media`)).json();
      if (r.deleted) {
        if (book && (book.dirtyAt || 0) <= r.deletedAt) { await this.h.removeLocal(id); changed.ids.add(id); }
        continue;
      }
      if (!book) {
        book = { id, cover: null, remote: {}, dirtyAt: 0 };
        for (const k of META_KEYS) book[k] = r[k] ?? null;
        book.trackNames = book.trackNames || [];
        book.durations = r.durations || [];
        book.metaAt = r.metaAt || 0;
        book.needsContent = !!(book.format && e.source);
        book.contentAt = 0;
      }
      this._merge(book, r, changed);
      await this._mergeNotes(book, r, changed);
      await this._ensureTrackSlots(book);
      book.remote = { ...(book.remote || {}), dataId: e.data.id, dataModified: e.data.modifiedTime };
      if (canon(await this.buildData(book)) !== canon(r)) book.dirtyAt = Math.max(book.dirtyAt || 0, Date.now());
      else book.syncedAt = Math.max(book.syncedAt || 0, book.dirtyAt || 0);
      await db.put('books', book);
      changed.ids.add(id);
    }
  }

  _merge(book, r, changed) {
    if ((r.metaAt || 0) > (book.metaAt || 0)) {
      for (const k of META_KEYS) if (k in r) book[k] = r[k];
      book.metaAt = r.metaAt;
      if ((r.sourceAt || 0) > (book.contentAt || 0) && book.format) book.needsContent = true;
      if ((r.coverAt || 0) > (book.coverPulledAt || 0)) book.needsCover = true;
    }
    (r.durations || []).forEach((d, i) => { if (d && !(book.durations || [])[i]) (book.durations = book.durations || [])[i] = d; });
    if (r.pos && (r.pos.at || 0) > (book.posAt || 0)) {
      const had = !!book.pos;
      book.pos = { chapter: r.pos.chapter, offset: r.pos.offset };
      book.posAt = r.pos.at;
      book.progress = r.progress;
      if (had) changed.positions.push({ id: book.id, kind: 'read' });
    }
    if (r.audioPos && (r.audioPos.at || 0) > (book.audioPosAt || 0)) {
      const had = !!book.audioPos;
      book.audioPos = { track: r.audioPos.track, time: r.audioPos.time };
      book.audioPosAt = r.audioPos.at;
      book.audioProgress = r.audioProgress;
      if (had) changed.positions.push({ id: book.id, kind: 'listen' });
    }
  }

  async _mergeNotes(book, r, changed) {
    const tomb = new Map();
    for (const t of [...(book.deletedNotes || []), ...(r.deletedNotes || [])]) tomb.set(t.id, Math.max(tomb.get(t.id) || 0, t.at));
    book.deletedNotes = [...tomb].map(([id, at]) => ({ id, at }));
    const local = new Map((await db.byIndex('notes', 'bookId', book.id)).map((n) => [n.id, n]));
    for (const rn of r.notes || []) {
      if ((tomb.get(rn.id) || 0) >= noteTime(rn)) continue;
      const ln = local.get(rn.id);
      if (!ln || noteTime(rn) > noteTime(ln)) {
        await db.put('notes', { ...rn, bookId: book.id });
        changed.notes.add(book.id);
      }
    }
    for (const ln of local.values()) {
      if ((tomb.get(ln.id) || 0) >= noteTime(ln)) { await db.del('notes', ln.id); changed.notes.add(book.id); }
    }
  }

  async _ensureTrackSlots(book) {
    const n = book.trackNames?.length || 0;
    if (!n) return;
    const rec = (await db.get('tracks', book.id)) || { id: book.id, files: [] };
    if (rec.files.length >= n) return;
    for (let i = rec.files.length; i < n; i++) rec.files.push({ name: book.trackNames[i], blob: null });
    await db.put('tracks', rec);
  }

  async _push(remote, changed) {
    const books = await db.all('books');
    for (const stored of books) {
      const book = this.h.live(stored.id) || stored;
      const e = remote.get(book.id) || { tracks: [] };
      const title = safe(book.title);
      let touched = false;

      // original ebook file
      if (book.format && !book.needsContent) {
        const stale = e.source && (book.sourceAt || 0) > Number(e.source.appProperties?.rwAt || 0);
        if (!e.source || stale) {
          const content = await db.get('content', book.id);
          const src = content?.source || content?.pdf;
          if (src) {
            this.progress(`Uploading “${book.title}”…`);
            const props = { rwBook: book.id, rwKind: 'source', rwAt: String(book.sourceAt || 0) };
            e.source = await this.upload({ blob: src, name: `${title}.${ext(book.sourceName, book.format === 'pdf' ? 'pdf' : 'epub')}`, mime: src.type, props, fileId: stale ? e.source.id : undefined });
            touched = true;
          }
        }
      }
      // cover
      if (book.cover && !book.needsCover) {
        const stale = e.cover && (book.coverAt || 0) > Number(e.cover.appProperties?.rwAt || 0);
        if (!e.cover || stale) {
          const props = { rwBook: book.id, rwKind: 'cover', rwAt: String(book.coverAt || 0) };
          e.cover = await this.upload({ blob: book.cover, name: `${title} - cover.${(book.cover.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace('svg+xml', 'svg')}`, mime: book.cover.type, props, fileId: stale ? e.cover.id : undefined });
        }
      }
      // audio tracks
      if (book.hasAudio) {
        const rec = await db.get('tracks', book.id);
        const files = rec?.files || [];
        for (let i = 0; i < files.length; i++) {
          if (!files[i].blob || e.tracks[i]) continue;
          const label = `Uploading audio for “${book.title}”` + (files.length > 1 ? ` · ${i + 1} of ${files.length}` : '');
          const blob = files[i].blob;
          e.tracks[i] = await this.upload({
            blob, name: `${title} - ${String(i + 1).padStart(2, '0')} ${safe(files[i].name)}.${ext(blob.name, (blob.type.split('/')[1] || 'mp3').replace('mpeg', 'mp3'))}`,
            mime: blob.type || 'audio/mpeg', props: { rwBook: book.id, rwKind: 'track', rwIndex: String(i) },
          }, (p) => this.progress(`${label} · ${Math.round(p * 100)}%`));
        }
      }
      remote.set(book.id, e);

      // data file (positions, notes, metadata)
      if (isDirty(book) || !e.data || touched) {
        const startedAt = Date.now();
        const data = await this.buildData(book);
        const res = await this.upload({
          blob: jsonBlob(data), name: `${title} - Audioworks data.json`, mime: 'application/json',
          props: { rwBook: book.id, rwKind: 'data' }, fileId: e.data?.id,
        });
        e.data = { id: res.id, modifiedTime: res.modifiedTime };
        book.remote = { ...(book.remote || {}), dataId: res.id, dataModified: res.modifiedTime };
        book.syncedAt = startedAt;
        if ((book.dirtyAt || 0) > startedAt) book.syncedAt = startedAt; // changed meanwhile: stays dirty
        await db.put('books', book);
      }
    }
  }

  async _pullContent(remote, changed) {
    const books = await db.all('books');
    for (const stored of books) {
      const book = this.h.live(stored.id) || stored;
      const e = remote.get(book.id);
      if (!e) continue;
      if (book.needsContent && e.source) {
        this.progress(`Downloading “${book.title}”…`);
        const blob = await this.download(e.source, (p) => this.progress(`Downloading “${book.title}” · ${Math.round(p * 100)}%`));
        const file = new File([blob], book.sourceName || e.source.name, { type: blob.type });
        try {
          const parsed = await this.h.parse(file);
          await db.put('content', { id: book.id, chapters: parsed.chapters, resources: parsed.resources, pdf: parsed.pdf || null, source: file });
          if (!book.cover && parsed.cover) book.cover = parsed.cover;
          book.chapterTitles = parsed.chapters.map((c) => c.title);
          book.needsContent = false;
          book.contentAt = book.sourceAt || Date.now();
        } catch (err) { console.error('import from Drive failed', err); book.needsContent = false; book.contentError = err.message; }
        await db.put('books', book);
        changed.ids.add(book.id);
      }
      if ((book.needsCover || !book.cover) && e.cover) {
        book.cover = await this.download(e.cover);
        book.needsCover = false;
        book.coverPulledAt = Number(e.cover.appProperties?.rwAt || 0) || Date.now();
        await db.put('books', book);
        changed.ids.add(book.id);
      }
    }
  }

  // Download one audiobook track on demand (when the player needs it).
  async fetchTrack(bookId, i, onProgress) {
    let e = this.index?.get(bookId);
    if (!e?.tracks?.[i]) e = (await this.list()).get(bookId);
    const f = e?.tracks?.[i];
    if (!f) throw new Error('This track hasn’t finished uploading from your other device yet');
    const blob = await this.download(f, onProgress);
    const rec = (await db.get('tracks', bookId)) || { id: bookId, files: [] };
    while (rec.files.length <= i) rec.files.push({ name: `Track ${rec.files.length + 1}`, blob: null });
    rec.files[i].blob = blob;
    await db.put('tracks', rec);
    return blob;
  }
}
