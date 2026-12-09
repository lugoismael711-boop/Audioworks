// Audiobook player: multiple tracks, speed, skip, sleep timer, lock-screen controls.

export class Player extends EventTarget {
  constructor(audio) {
    super();
    this.a = audio;
    this.book = null;
    this.tracks = [];
    this.urls = [];
    this.index = 0;
    this.rate = Number(localStorage.getItem('rw.rate')) || 1;
    this.sleepAt = 0;          // timestamp, or 0
    this.sleepEndOfTrack = false;
    this._lastSave = 0;

    const fire = (t) => this.dispatchEvent(new Event(t));
    audio.addEventListener('timeupdate', () => {
      fire('time');
      if (this.sleepAt && Date.now() >= this.sleepAt) { this.pause(); this.setSleep(0); fire('sleep'); }
      if (Date.now() - this._lastSave > 5000) { this._lastSave = Date.now(); fire('save'); }
    });
    audio.addEventListener('play', () => fire('state'));
    audio.addEventListener('pause', () => { fire('state'); fire('save'); });
    audio.addEventListener('loadedmetadata', () => {
      if (this.book) {
        this.book.durations = this.book.durations || [];
        this.book.durations[this.index] = audio.duration;
      }
      audio.playbackRate = this.rate;
      fire('meta');
    });
    audio.addEventListener('ended', () => {
      if (this.sleepEndOfTrack) { this.setSleep(0); fire('sleep'); fire('state'); return; }
      if (this.index < this.tracks.length - 1) this.loadTrack(this.index + 1, 0, true);
      else fire('state');
    });

    this.claimMediaSession();
    audio.addEventListener('play', () => { this.claimMediaSession(); this._meta(); });
  }

  // Lock-screen / headphone controls (shared with the AI narrator; whoever plays owns them)
  claimMediaSession() {
    if ('mediaSession' in navigator) {
      const ms = navigator.mediaSession;
      const h = (k, f) => { try { ms.setActionHandler(k, f); } catch {} };
      h('play', () => this.play());
      h('pause', () => this.pause());
      h('seekbackward', () => this.skip(-15));
      h('seekforward', () => this.skip(30));
      h('previoustrack', () => this.prevTrack());
      h('nexttrack', () => this.nextTrack());
      h('seekto', (d) => this.seek(d.seekTime));
    }
  }

  get playing() { return !this.a.paused; }
  get time() { return this.pending ? this.pending.time : (this.a.currentTime || 0); }
  get duration() { return this.a.duration || this.book?.durations?.[this.index] || 0; }

  load(book, tracks, coverUrl) {
    this.unload();
    this.book = book;
    this.tracks = tracks;
    this.urls = tracks.map((t) => (t.blob ? URL.createObjectURL(t.blob) : null));
    this.pending = null;
    this.coverUrl = coverUrl;
    const pos = book.audioPos || { track: 0, time: 0 };
    this.loadTrack(Math.min(pos.track, tracks.length - 1), pos.time, false);
  }

  unload() {
    this.a.pause();
    this.a.removeAttribute('src');
    this.a.load();
    this.urls.forEach((u) => u && URL.revokeObjectURL(u));
    this.pending = null;
    this.urls = [];
    this.tracks = [];
    this.book = null;
    this.dispatchEvent(new Event('state'));
  }

  loadTrack(i, time = 0, autoplay = false) {
    this.index = i;
    if (!this.urls[i]) {
      // not on this device yet (synced from another device): ask the app to download it
      this.pending = { i, time, autoplay };
      this.a.pause();
      this.a.removeAttribute('src');
      this.dispatchEvent(new CustomEvent('missing', { detail: i }));
      this.dispatchEvent(new Event('track'));
      return;
    }
    this.pending = null;
    this.a.src = this.urls[i];
    this.a.playbackRate = this.rate;
    const seekOnce = () => { if (time) this.a.currentTime = time; if (autoplay) this.play(); };
    this.a.addEventListener('loadedmetadata', seekOnce, { once: true });
    this.a.load();
    this._meta();
    this.dispatchEvent(new Event('track'));
  }

  _meta() {
    if (!('mediaSession' in navigator) || !this.book) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: this.tracks[this.index]?.name || this.book.title,
        artist: this.book.author || '',
        album: this.book.title,
        artwork: this.coverUrl ? [{ src: this.coverUrl, sizes: '512x512' }] : [],
      });
    } catch {}
  }

  // a downloaded track arrives
  provide(i, blob) {
    if (!this.tracks[i]) return;
    this.tracks[i].blob = blob;
    if (!this.urls[i]) this.urls[i] = URL.createObjectURL(blob);
    if (this.pending?.i === i) { const p = this.pending; this.pending = null; this.loadTrack(p.i, p.time, p.autoplay); }
  }

  has(i) { return !!this.urls[i]; }

  play() {
    if (this.pending) { this.pending.autoplay = true; return Promise.resolve(); }
    return this.a.play().catch(() => {});
  }
  pause() { this.a.pause(); }
  toggle() {
    if (this.pending) { this.pending.autoplay = !this.pending.autoplay; return; }
    this.playing ? this.pause() : this.play();
  }

  skip(sec) {
    const t = this.a.currentTime + sec;
    if (t < 0 && this.index > 0) {
      const prevDur = this.book?.durations?.[this.index - 1];
      this.loadTrack(this.index - 1, prevDur ? Math.max(0, prevDur + t) : 0, this.playing);
    } else if (this.duration && t > this.duration && this.index < this.tracks.length - 1) {
      this.loadTrack(this.index + 1, t - this.duration, this.playing);
    } else this.a.currentTime = Math.max(0, Math.min(this.duration || t, t));
  }

  seek(t) { this.a.currentTime = Math.max(0, t); }

  goTo(track, time) {
    if (track === this.index) { this.seek(time); this.play(); }
    else this.loadTrack(track, time, true);
  }

  prevTrack() {
    if (this.a.currentTime > 4 || this.index === 0) this.seek(0);
    else this.loadTrack(this.index - 1, 0, this.playing);
  }

  nextTrack() { if (this.index < this.tracks.length - 1) this.loadTrack(this.index + 1, 0, this.playing); }

  setRate(r) {
    this.rate = r;
    this.a.playbackRate = r;
    localStorage.setItem('rw.rate', r);
    this.dispatchEvent(new Event('rate'));
  }

  // minutes > 0, 0 = off, -1 = end of current track
  setSleep(min) {
    this.sleepEndOfTrack = min === -1;
    this.sleepAt = min > 0 ? Date.now() + min * 60000 : 0;
    this.dispatchEvent(new Event('sleepchange'));
  }

  // total listening progress across tracks (needs known durations)
  progress() {
    const d = this.book?.durations || [];
    const known = this.tracks.map((_, i) => d[i] || 0);
    const total = known.reduce((a, b) => a + b, 0);
    if (!total) return 0;
    const before = known.slice(0, this.index).reduce((a, b) => a + b, 0);
    return Math.min(1, (before + this.time) / total);
  }
}
