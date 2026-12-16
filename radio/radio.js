/* ============================================================
   DSDA Radio — cross-game radio network
   ------------------------------------------------------------
   A shared radio player + UI that any ds-da game can drop in.
   It loads stations.json (the manifest), streams tracks from
   their source URLs, and shows a now-playing widget.

   Drop into a game:
     <script src="../../radio/radio.js"></script>
     ...
     DSDARadio.init({ mount: 'radioBox', manifest: '../../radio/stations.json' });

   Design — TWO playback paths, picked per station:

   A) SEAMLESS (Web Audio).  One-track loop stations (the games'
      own originals).  The file is fetched and decoded ONCE into an
      AudioBuffer, then played by an AudioBufferSourceNode with
      loop = true.  The loop happens inside the audio graph:
      sample-accurate, no media-element seek, no re-buffer, no
      decoder reset — therefore no gap.
      NOTE: <audio>.loop is NOT gapless.  Looping a media element
      is a seek back to 0, and the element re-establishes its byte
      range + flushes the decode pipeline to do it.  Over the
      network that is the 1-2s "skip" we had.  Do not use it for
      music that has to loop in time.

   B) STREAM (<audio>).  Playlist / cross-origin stations
      (Polkahole).  A gap between two different songs is
      inaudible, and Web Audio would need CORS headers from the
      remote host anyway.

   Which path a station takes:  "loop": true/false in stations.json
   forces it; with no flag, a one-track SAME-ORIGIN station is
   treated as a seamless loop and anything else streams.

   - If the game exposes window.__dsdaAudioBus (an AudioNode), the
     seamless path routes through it, so ducking under voice/SFX
     works for those stations.
   - New stations/tracks = edit stations.json only. Games never change.
   ============================================================ */
// Tuning-knob model: within LOCK_TOL MHz of a station you're "locked" (clear);
// over FADE_RANGE MHz the static ramps quiet→full (the scan fuzz between stations).
const LOCK_TOL = 0.6;
const FADE_RANGE = 3.0;
const STATIC_LEVEL = 0.5;   // max static gain, relative to master volume
// GA4 analytics (no-op if gtag isn't loaded — games/hub load it; standalone use doesn't).
// Fires radio engagement events so ds-da.ca can track which stations folks tune to.
function trackRadio(event, params) {
  try { if (typeof gtag === 'function') gtag('event', event, Object.assign({ surface: 'dsda_radio' }, params || {})); } catch (e) {}
}
const DSDARadio = {
  manifest: null,
  station: 0,
  track: 0,
  playing: false,
  volume: 0.35,   // dropped from 0.5 — the streams are loud; 0.35 is the comfortable default
  audio: null,
  foldTimer: null, // auto-refold timer (6s after opening)
  el: null,
  els: {},
  _src: null,   // last requested source (for change detection)
  // --- seamless (Web Audio) path state ---
  ctx: null,       // AudioContext (the game's own, if it exposes a bus)
  gain: null,      // volume node for the seamless path
  node: null,      // live AudioBufferSourceNode
  _buffers: {},    // url -> decoded AudioBuffer (decode once, retune instantly)
  _resume: null,   // {url, at} so pause/unpause doesn't restart the loop
  _startAt: null,  // seconds to start the next <audio> track at (page-to-page carry-over)
  _nodeStartedAt: 0,
  _nodeOffset: 0,
  // --- broadcast (live clock) path state ---
  _bcast: null,        // { manifest, itemIdx } for the tuned-in broadcast station
  _bcastCache: {},     // manifestUrl -> parsed manifest (so re-tuning is instant)
  // --- tuning knob + static (scan) state ---
  _scale: null,        // { min, max } frequency range of the dial
  _labelPct: {},       // station index -> nudged label position (knob parks here)
  _scaleEl: null,      // the .radio-scale element
  _knobEl: null,       // the .radio-knob element
  _knobPct: 50,        // knob position (0-100)
  _knobDragging: false,
  _mixStation: 1,      // station audio level (1 = clear, 0 = muted)
  _mixStatic: 0,       // static level (0 = none, 1 = full fuzz)
  _staticSrc: null,    // Web Audio white-noise buffer source
  _staticGain: null,   // Web Audio gain node for the static

  get cur() {
    const st = this.manifest && this.manifest.stations[this.station];
    if (!st) return null;
    if (this._isBroadcast(st)) {
      const item = this._bcast && this._bcastProg(this._bcast.manifest)[this._bcast.itemIdx];
      return { station: st, track: item || null };
    }
    return { station: st, track: st.tracks[this.track] };
  },

  async init(opts = {}) {
    const mountId = opts.mount || 'radioBox';
    this.el = document.getElementById(mountId);
    if (!this.el) { console.warn('[DSDARadio] mount #' + mountId + ' not found'); return; }
    this.manifestUrl = opts.manifest || '../../radio/stations.json';
    // destinations (hub page): the dial shows travel-destination bubbles
    // instead of frequency numbers — same knob/scan engine underneath.
    // MUST be set before buildUI() -> _buildScale() reads it.
    this.destMode = !!opts.destinations;
    // restore the player's saved volume (persists across games + sessions)
    try {
      const sv = parseFloat(localStorage.getItem('dsda_radio_volume'));
      if (!isNaN(sv)) this.volume = Math.max(0, Math.min(1, sv));
    } catch (e) {}
    // persistent (hub page): start open + never auto-fold — the dial is the hero.
    // Everywhere else the mount is a compact 📻 button and the dial lives in a
    // station box that opens over the page (see _buildCompact).
    this.persistent = !!opts.persistent;
    this.compact = !this.persistent;
    // defaultStation: station id (e.g. 'artificial-black') to tune to when
    // there is no restorable saved state (embed pages). Unknown id -> the
    // current default behaviour. No effect for pages that don't pass it.
    this.defaultStation = opts.defaultStation || null;
    // station: explicit station id (e.g. from ?station= on the embed).
    // Beats restorable saved state — the popout passes the station the
    // shopper was on. No effect for pages that don't pass it.
    this.stationOpt = opts.station || null;
    // inline: render the compact station box straight into the mount
    // (always open, no fab, no overlay positioning, no auto-refold).
    // Embed pages only — pages that don't pass it are untouched.
    this.inline = !!opts.inline;
    // navTrigger: the page's header "📻" (a.nav-radio) opens the station box and
    // the corner button hides — one radio button per page (hub + leaderboards).
    this._navSel = opts.navTrigger ? (typeof opts.navTrigger === 'string' ? opts.navTrigger : '.nav a.nav-radio') : null;
    await this.loadManifest();
    this.buildUI();
    this.render();
    trackRadio('radio_init', { persistent: !!opts.persistent });
    if (!this.persistent) this.el.classList.add('folded');
    if (this.compact) this._hookNav();
    const head = this.el.querySelector('.radio-head');
    if (head) head.setAttribute('aria-expanded', String(!this.persistent));
    // carry-over: every arcade section is its own page, and the browser stops audio on every
    // page change. Save where we are on the way out, pick it back up on the way in.
    const save = () => this._saveState();
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });
    setInterval(() => { if (this.playing) save(); }, 5000);
    if (opts.resume !== false) this._restoreState();
  },

  _saveState() {
    try {
      const st = this.manifest && this.manifest.stations[this.station];
      if (!st) return;
      const c = this.cur;
      let at = null;
      if (this.node) at = this._seamlessPos();
      else if (this.audio && this.audio.src && !this.audio.paused) at = this.audio.currentTime;
      else if (this._resume) at = this._resume.at;
      localStorage.setItem('dsda_radio_state', JSON.stringify({
        key: String(st.frequency || st.name), track: this.track,
        url: (c && c.track && c.track.url) || null, at: (at != null && isFinite(at)) ? at : null,
        playing: !!this.playing, t: Date.now()
      }));
    } catch (e) {}
  },

  async _restoreState() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem('dsda_radio_state') || 'null'); } catch (e) {}
    let i = -1, hasSaved = false, fromExplicit = false;
    if (this.stationOpt) {
      i = this.manifest.stations.findIndex(st => st.id === this.stationOpt);
      if (i >= 0) fromExplicit = true;   // explicit param beats saved state
    }
    if (!fromExplicit && s && s.playing && this.manifest && Date.now() - (s.t || 0) <= 30 * 60 * 1000) {
      i = this.manifest.stations.findIndex(st => String(st.frequency || st.name) === s.key);
      hasSaved = i >= 0;
    }
    if (!fromExplicit && !hasSaved && this.defaultStation) {
      // No restorable state: the defaultStation option (embed pages) tunes to
      // the given station. Unknown id -> current default behaviour.
      i = this.manifest.stations.findIndex(st => st.id === this.defaultStation);
      if (i < 0) return;
    }
    if (i < 0) return;
    const st = this.manifest.stations[i];
    this.station = i; this._src = null; this._resume = null;
    if (this._isBroadcast(st)) {
      this._bcast = null;              // live clock: re-tunes to wherever the broadcast is now
    } else if (hasSaved) {
      const n = st.tracks.length;
      this.track = (Number.isInteger(s.track) && s.track >= 0 && s.track < n) ? s.track : 0;
      const url = st.tracks[this.track].url;
      const at = (s.at != null && s.url === url) ? s.at + (Date.now() - s.t) / 1000 : null;
      if (at != null) { if (this._isSeamless(st)) this._resume = { url, at }; else this._startAt = at; }
    } else {
      this.track = 0;
    }
    this.render();   // pre-tap label: show the tuned station before the first tap
    // some browsers leave Web Audio's resume() pending (not rejected) until a tap, so don't wait forever
    const done = await Promise.race([this._loadAndPlay().then(() => true), new Promise(r => setTimeout(() => r(false), 2500))]);
    const suspended = () => !!(this.ctx && this.ctx.state === 'suspended');
    if (done && this.playing && !suspended()) return;
    // this browser wants a tap first: start on the very next one, anywhere on the page
    const evs = ['pointerdown', 'keydown', 'touchstart'];
    const go = () => {
      evs.forEach(ev => window.removeEventListener(ev, go, true));
      try { if (suspended()) this.ctx.resume(); } catch (e) {}
      setTimeout(() => { if (!this.playing) this.play(); }, 350);
    };
    evs.forEach(ev => window.addEventListener(ev, go, true));
  },

  async loadManifest() {
    try {
      const r = await fetch(this.manifestUrl, { cache: 'no-cache' });
      this.manifest = await r.json();
    } catch (e) {
      console.warn('[DSDARadio] manifest load failed:', e);
      this.manifest = { stations: [] };
    }
  },

  buildUI() {
    if (this.compact || this.inline) { this._buildCompact(); return; }
    const el = this.el;
    el.innerHTML = '';
    el.classList.add('dsda-radio');
    // NOTE: innerHTML below is STATIC structure only (no untrusted content).
    // Station/track names (from stations.json) are set via textContent in render().
    // header (a toggle button — click to fold/unfold the radio to save space)
    const head = document.createElement('button');
    head.className = 'radio-head';
    head.type = 'button';
    head.setAttribute('aria-expanded', 'true');
    head.title = 'Fold / unfold the radio';
    head.innerHTML = '<span class="radio-live"></span><span class="radio-title">DSDA RADIO</span><span class="radio-chev">▾</span>';
    head.addEventListener('click', () => this.toggleFold());
    el.appendChild(head);
    // body (dial + now playing + controls) — hidden when folded
    const body = document.createElement('div');
    body.className = 'radio-body';
    // tuning dial — a frequency scale with a draggable knob (scan stations
    // left/right like a real radio; authentic static fuzz between stations).
    this._buildScale();
    body.appendChild(this._scaleEl);
    // now playing (broadcast stations get a freq readout + LIVE badge + credit)
    const now = document.createElement('div');
    now.className = 'radio-now';
    now.innerHTML = '<div class="radio-np-top"><span class="radio-np-stn"></span><span class="radio-np-freq"></span><span class="radio-np-live"></span></div><div class="radio-np-trk">—</div><div class="radio-np-credit"></div>';
    body.appendChild(now);
    // controls — prev station / play-pause / next station. The knob still
    // scans (with the static fuzz), but these buttons make it easy to jump
    // to a specific station on a small screen where the knob is fiddly
    // (103.7 and 107.7 are only 4 MHz apart, so the snap is easy to miss).
    const ctl = document.createElement('div');
    ctl.className = 'radio-ctl';
    const prevSt = document.createElement('button');
    prevSt.textContent = '⏮'; prevSt.title = 'Previous station';
    prevSt.setAttribute('aria-label', 'Previous station');
    prevSt.addEventListener('click', () => this.prevStation());
    ctl.appendChild(prevSt);
    this.els.prevSt = prevSt;
    const play = document.createElement('button');
    play.textContent = '▶'; play.title = 'Play / pause';
    play.setAttribute('aria-label', 'Play or pause');
    play.addEventListener('click', () => this.toggle());
    ctl.appendChild(play);
    this.els.play = play;
    const nextSt = document.createElement('button');
    nextSt.textContent = '⏭'; nextSt.title = 'Next station';
    nextSt.setAttribute('aria-label', 'Next station');
    nextSt.addEventListener('click', () => this.nextStation());
    ctl.appendChild(nextSt);
    this.els.nextSt = nextSt;
    body.appendChild(ctl);
    // volume control (slider, 0-100)
    const vol = document.createElement('div');
    vol.className = 'radio-vol';
    const volIcon = document.createElement('span');
    volIcon.className = 'radio-vol-icon';
    volIcon.textContent = '🔊';
    volIcon.title = 'Volume';
    const volSlider = document.createElement('input');
    volSlider.type = 'range';
    volSlider.className = 'radio-vol-slider';
    volSlider.min = '0';
    volSlider.max = '100';
    volSlider.step = '1';
    volSlider.value = String(Math.round(this.volume * 100));
    volSlider.title = 'Volume';
    volSlider.setAttribute('aria-label', 'Radio volume');
    volSlider.addEventListener('input', () => {
      this.setVolume(volSlider.value / 100);
    });
    this.els.volSlider = volSlider;
    vol.appendChild(volIcon);
    vol.appendChild(volSlider);
    body.appendChild(vol);
    el.appendChild(body);

    // audio element — used for the STREAM path only (playlist / cross-origin).
    // preload 'auto' (was 'metadata') so the next song is buffered before the
    // current one ends; shortens the gap between playlist tracks too.
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.volume = this.volume;
    this.audio.addEventListener('ended', () => this._onEnded());
    this.audio.addEventListener('error', () => {
      // skip to next on a bad track (don't stall the radio)
      if (this.playing) setTimeout(() => this.next(), 400);
    });
    this._injectStyle();
  },

  // FOLD: collapse the radio to a compact header pill (saves screen space).
  // Collapsed by default; opening it auto-refolds after 6s.
  toggleFold() {
    if (this.inline) return;   // inline box is always open
    if (!this.el) return;
    if (this.compact) { if (this.isOpen()) this.closePanel(); else this.openPanel(); return; }
    const folded = this.el.classList.toggle('folded');
    const head = this.el.querySelector('.radio-head');
    if (head) head.setAttribute('aria-expanded', String(!folded));
    if (this.foldTimer) { clearTimeout(this.foldTimer); this.foldTimer = null; }
    if (!folded && !this.persistent) {
      // opened — auto-refold after 6s (long enough to tune, short enough to clear).
      // Skipped when persistent (the hub page keeps the dial open as the hero).
      this.foldTimer = setTimeout(() => this.toggleFold(), 6000);
    }
  },
  // ==================================================================
  // COMPACT MODE (every page but the radio hub): the mount is one round
  // 📻 button; tapping it opens the STATION BOX over the page. The box is
  // a body-level overlay (not inside the mount) so no page skin, transform
  // or backdrop-filter on #radioBox can clip, squash or re-colour it, and
  // it's positioned next to whichever button opened it.
  // ==================================================================
  _buildCompact() {
    const el = this.el;
    el.innerHTML = '';
    el.classList.add('dsda-radio', this.inline ? 'dsda-radio-inline' : 'dsda-radio-compact');
    // the button keeps the .radio-head class: pages that open the dial from
    // their own UI (the profile's in-dash radio) click .radio-head
    if (this.inline) {
      this.els.fab = null;   // inline: the box IS the mount — no 📻 button
    } else {
    const fab = document.createElement('button');
    fab.type = 'button';
    fab.className = 'radio-head radio-fab';
    fab.title = 'DSDA Radio';
    fab.setAttribute('aria-label', 'DSDA Radio');
    fab.setAttribute('aria-haspopup', 'dialog');
    fab.setAttribute('aria-expanded', 'false');
    fab.innerHTML = '<span class="radio-fab-ico" aria-hidden="true">📻</span><span class="radio-fab-dot" aria-hidden="true"></span>';
    fab.addEventListener('click', () => this.toggleFold());
    el.appendChild(fab);
    this.els.fab = fab;
    }

    // ---- the station box ----
    const p = document.createElement('div');
    p.className = 'dsda-rp';
    p.id = 'dsdaRadioPanel';
    p.setAttribute('role', 'dialog');
    p.setAttribute('aria-label', 'DSDA Radio');
    p.hidden = !this.inline;
    if (this.inline) { p.classList.add('rp-inline', 'open'); this.el.appendChild(p); }
    else document.body.appendChild(p);
    this._panel = p;
    // STATIC structure only — station/track names go in as textContent (render)
    p.innerHTML =
      '<div class="rp-top">' +
        '<span class="rp-brand"><span class="rp-brand-ico" aria-hidden="true">📻</span>DSDA RADIO</span>' +
        '<span class="radio-np-live rp-live"></span>' +
        '<button type="button" class="rp-close" aria-label="Close">✕</button>' +
      '</div>' +
      '<div class="rp-main">' +
        '<div class="rp-left">' +
          '<div class="rp-now">' +
            '<div class="rp-now-txt">' +
              '<div class="radio-np-freq rp-freq"></div>' +
              '<div class="radio-np-stn rp-stn"></div>' +
              '<div class="radio-np-trk rp-trk">—</div>' +
              '<div class="radio-np-credit rp-credit"></div>' +
            '</div>' +
            '<div class="rp-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>' +
          '</div>' +
          '<div class="rp-tuner"></div>' +
          '<div class="rp-ctl">' +
            '<button type="button" class="rp-prev" aria-label="Previous station" title="Previous station">⏮</button>' +
            '<button type="button" class="rp-play" aria-label="Play or pause" title="Play / pause">▶</button>' +
            '<button type="button" class="rp-next" aria-label="Next station" title="Next station">⏭</button>' +
          '</div>' +
          '<div class="rp-vol">' +
            '<button type="button" class="rp-mute" aria-label="Mute" title="Mute">🔊</button>' +
            '<input type="range" class="rp-slider" min="0" max="100" step="1" aria-label="Radio volume" title="Volume">' +
            '<span class="rp-pct" aria-hidden="true"></span>' +
          '</div>' +
        '</div>' +
        '<div class="rp-right">' +
          '<div class="rp-lbl">STATIONS</div>' +
          '<div class="rp-list" role="list"></div>' +
          (this.inline ? '<a class="rp-all" href="/radio/stations/" target="_blank" rel="noopener">All stations ↗</a>' : '<a class="rp-all" href="/radio/stations/">All stations ↗</a>') +
        '</div>' +
      '</div>';
    const q = (s) => p.querySelector(s);
    // tuning dial: the same knob + static engine as the hub, slimmed into a
    // tuner strip (the station tiles below are the exact-pick path)
    this._buildScale();
    q('.rp-tuner').appendChild(this._scaleEl);
    q('.rp-close').addEventListener('click', () => this.closePanel());
    q('.rp-prev').addEventListener('click', () => this.prevStation());
    q('.rp-next').addEventListener('click', () => this.nextStation());
    q('.rp-play').addEventListener('click', () => this.toggle());
    q('.rp-mute').addEventListener('click', () => this.toggleMute());
    const sl = q('.rp-slider');
    sl.value = String(Math.round(this.volume * 100));
    sl.addEventListener('input', () => { this.setVolume(sl.value / 100); this._renderVol(); });
    this.els.play = q('.rp-play');
    this.els.volSlider = sl;
    this.els.mute = q('.rp-mute');
    this.els.pct = q('.rp-pct');
    // station tiles — one per station, in dial order
    const list = q('.rp-list');
    this._tiles = {};
    const order = this.manifest.stations.map((st, i) => i)
      .sort((a, b) => (parseFloat(this.manifest.stations[a].frequency) || 0) - (parseFloat(this.manifest.stations[b].frequency) || 0));
    order.forEach((i) => {
      const st = this.manifest.stations[i];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rp-st';
      b.setAttribute('role', 'listitem');
      b.setAttribute('aria-label', 'Tune to ' + (st.name || st.frequency));
      if (st.accent) b.style.setProperty('--st-c', st.accent);
      const f = document.createElement('span'); f.className = 'rp-st-f';
      f.textContent = st.frequency ? String(st.frequency) : '•';
      const n = document.createElement('span'); n.className = 'rp-st-n';
      // short name on the tile: the number is already on it ("Z107.7 Classic Rock" -> "Classic Rock")
      const fq = String(st.frequency || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      let short = String(st.name || '');
      if (fq) short = short.replace(new RegExp('\\w?' + fq), '');
      n.textContent = short.replace(/\s*\bFM\b\s*/, ' ').trim() || st.name || '';
      b.appendChild(f); b.appendChild(n);
      b.addEventListener('click', () => this.setStation(i));
      list.appendChild(b);
      this._tiles[i] = b;
    });
    // keep the page from reading taps/keys in the box as game input
    ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'keyup', 'wheel'].forEach(ev =>
      p.addEventListener(ev, (e) => { e.stopPropagation(); if (ev !== 'wheel' && ev !== 'keyup') this._poke(); }, { passive: ev !== 'keydown' }));
    // some phones only let audio start inside the tap itself (the async play()
    // lands too late in a game's busy frame loop): wake the audio graph here
    p.addEventListener('pointerdown', () => {
      try { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); } catch (e) {}
      try { if (this.audio && this.audio.paused && this.playing && this.audio.src) this.audio.play().catch(() => {}); } catch (e) {}
    }, true);
    // stream audio element (same as the full player)
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.volume = this.volume;
    this.audio.addEventListener('ended', () => this._onEnded());
    this.audio.addEventListener('error', () => { if (this.playing) setTimeout(() => this.next(), 400); });
    this._injectStyle();
    this._injectCompactStyle();
  },

  _hookNav() {
    if (!this._navSel) return;
    const a = document.querySelector(this._navSel);
    if (!a) return;
    this._navEl = a;
    this.el.classList.add('rp-nav-owned');    // the header button is this page's radio button
    a.setAttribute('aria-haspopup', 'dialog');
    a.setAttribute('aria-expanded', 'false');
    a.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;   // new tab = the full radio page
      e.preventDefault();
      if (this.isOpen() && this._anchor === a) this.closePanel(); else this.openPanel({ anchor: a });
    });
    this.render();
  },

  isOpen() { if (this.inline) return !!this._panel; return !!(this._panel && this._panelOpen); },

  openPanel(opts = {}) {
    if (!this._panel) return;
    if (this.inline) {
      // inline: the box is already in the mount and always open — no
      // positioning, no doc handlers, no auto-refold
      this._panelOpen = true;
      this._panel.classList.add('open');
      this.render();
      return;
    }
    const p = this._panel;
    const fabShown = this.els.fab && this.els.fab.getClientRects().length > 0;
    this._anchor = opts.anchor || (fabShown ? this.els.fab : (this._navEl || this.els.fab));
    const anchorShown = !!(this._anchor && this._anchor.getClientRects().length);
    p.hidden = false;
    this._panelOpen = true;
    p.classList.toggle('rp-padmode', !!opts.pad);
    this.el.classList.remove('folded');
    [this.els.fab, this._navEl].forEach(b => b && b.setAttribute('aria-expanded', 'true'));
    this._place();
    requestAnimationFrame(() => p.classList.add('open'));
    this._lastFocus = document.activeElement;
    // start on the play button (keyboard / pad users land somewhere useful)
    try { this.els.play.focus({ preventScroll: true }); } catch (e) {}
    if (opts.pad) this._padFocus(this.els.play);
    if (!this._docHandlers) {
      const outside = (e) => {
        if (!this.isOpen()) return;
        const t = e.target;
        if (p.contains(t) || (this.el && this.el.contains(t)) || (this._navEl && this._navEl.contains(t)) ||
            (this._anchor && this._anchor.contains && this._anchor.contains(t))) return;
        this.closePanel();
      };
      const key = (e) => {
        if (!this.isOpen()) return;
        if (e.key === 'Escape' || e.key === 'Esc') { e.preventDefault(); e.stopImmediatePropagation(); this.closePanel(); }
      };
      const place = () => { if (this.isOpen()) this._place(); };
      this._docHandlers = { outside, key, place };
    }
    const h = this._docHandlers;
    document.addEventListener('pointerdown', h.outside, true);
    window.addEventListener('keydown', h.key, true);
    window.addEventListener('resize', h.place);
    window.addEventListener('orientationchange', h.place);
    // the page hid the button under the box (a game screen change): close with it
    clearInterval(this._watch);
    this._watch = setInterval(() => {
      if (!this.isOpen() || !anchorShown) return;
      const a = this._anchor;
      if (!a || !a.isConnected || !a.getClientRects().length) this.closePanel();
    }, 500);
    this._poke();
    trackRadio('radio_box_open', { via: opts.pad ? 'pad' : (this._anchor === this._navEl ? 'nav' : 'button') });
  },

  closePanel() {
    if (this.inline) return;   // inline box never closes
    const p = this._panel;
    if (!p || p.hidden || !this._panelOpen) return;
    this._panelOpen = false;
    p.classList.remove('open');
    this.el.classList.add('folded');
    [this.els.fab, this._navEl].forEach(b => b && b.setAttribute('aria-expanded', 'false'));
    clearTimeout(this._idleT); clearInterval(this._watch);
    const h = this._docHandlers;
    if (h) {
      document.removeEventListener('pointerdown', h.outside, true);
      window.removeEventListener('keydown', h.key, true);
      window.removeEventListener('resize', h.place);
      window.removeEventListener('orientationchange', h.place);
    }
    const hadFocus = p.contains(document.activeElement);
    if (this._pf) { this._pf.classList.remove('rp-pf'); this._pf = null; }
    clearTimeout(this._hideT);
    this._hideT = setTimeout(() => { if (!this._panelOpen) p.hidden = true; }, 180);
    // hand focus back to the button that opened it (keyboard / pad flow)
    if (hadFocus) { try { (this._anchor || this.els.fab).focus({ preventScroll: true }); } catch (e) {} }
  },

  // auto-close after 12s with nobody touching the box (a game's screen comes back by
  // itself); any tap, key, pad press or a hovering mouse keeps it open
  _poke() {
    clearTimeout(this._idleT);
    if (!this._panel) return;
    this._idleT = setTimeout(() => {
      if (!this.isOpen()) return;
      if (this._panel.matches(':hover') || this._knobDragging) { this._poke(); return; }
      this.closePanel();
    }, 12000);
  },

  // put the box beside its button: opens away from the screen edge the button sits on,
  // clamped inside the viewport (portrait, landscape and desktop alike)
  _place() {
    const p = this._panel; if (!p) return;
    const vw = window.innerWidth, vh = window.innerHeight, m = 8, gap = 8;
    p.style.left = '0px'; p.style.top = '0px';
    const w = p.offsetWidth, h = p.offsetHeight;
    const a = this._anchor;
    const r = a && a.getClientRects().length ? a.getBoundingClientRect() : null;
    let left, top;
    if (!r) { left = (vw - w) / 2; top = vh - h - m; }
    else {
      left = (r.left + r.width / 2 < vw / 2) ? r.left : r.right - w;
      const below = r.bottom + gap, above = r.top - gap - h;
      if (r.top + r.height / 2 > vh / 2) top = above >= m ? above : Math.max(m, vh - h - m);
      else top = (below + h <= vh - m) ? below : Math.max(m, vh - h - m);
      // a button on a short screen's side (landscape phone): sit beside it instead of covering it
      if (top < r.bottom && top + h > r.top) {
        if (r.left + r.width / 2 < vw / 2 && r.right + gap + w <= vw - m) left = r.right + gap;
        else if (r.left - gap - w >= m) left = r.left - gap - w;
      }
    }
    left = Math.max(m, Math.min(left, vw - w - m));
    top = Math.max(m, Math.min(top, vh - h - m));
    p.style.left = Math.round(left) + 'px';
    p.style.top = Math.round(top) + 'px';
    const ox = r ? Math.max(0, Math.min(w, r.left + r.width / 2 - left)) : w / 2;
    const oy = r ? (r.top + r.height / 2 < top ? 0 : h) : h;
    p.style.transformOrigin = Math.round(ox) + 'px ' + Math.round(oy) + 'px';
  },

  _renderCompact(c) {
    const on = !!this.playing;
    this.el.classList.toggle('on-air', on);
    if (this._navEl) this._navEl.classList.toggle('on-air', on);
    if (this.els.fab) {
      const nm = c && c.station ? c.station.name : '';
      const t = 'DSDA Radio' + (on && nm ? ' — playing ' + nm : '');
      this.els.fab.title = t; this.els.fab.setAttribute('aria-label', t);
    }
    if (this._panel) this._panel.classList.toggle('on-air', on);
    if (this._tiles) {
      for (const k in this._tiles) {
        const b = this._tiles[k], act = parseInt(k, 10) === this.station;
        b.classList.toggle('on', act);
        if (act) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
      }
    }
    this._renderVol();
  },
  _renderVol() {
    if (!this.els.mute) return;
    const v = Math.round(this.volume * 100);
    this.els.mute.textContent = v === 0 ? '🔇' : v < 40 ? '🔉' : '🔊';
    this.els.mute.setAttribute('aria-label', v === 0 ? 'Unmute' : 'Mute');
    if (this.els.pct) this.els.pct.textContent = String(v);
    if (this.els.volSlider) this.els.volSlider.style.setProperty('--v', v + '%');
  },
  toggleMute() {
    if (this.volume > 0) { this._preMute = this.volume; this.setVolume(0); }
    else this.setVolume(this._preMute > 0 ? this._preMute : 0.35);
    if (this.els.volSlider) this.els.volSlider.value = String(Math.round(this.volume * 100));
    this._renderVol();
  },

  // ---- controller: while the box is open it owns the pad ----
  // D-pad = move between controls (← → on the volume bar = volume), A = press,
  // B = close, Select / RB = next station, LB = previous, ☰ / X = play-pause.
  // Pages call DSDARadio.pad(name) and stop when it returns true.
  pad(name) {
    if (!this.isOpen()) return false;
    this._poke();
    const p = this._panel, ae = document.activeElement;
    const f = (this._pf && p.contains(this._pf)) ? this._pf : (ae && p.contains(ae) ? ae : null);
    switch (name) {
      case 'B': this.closePanel(); return true;
      case 'BACK': case 'RB': this.nextStation(); return true;
      case 'LB': this.prevStation(); return true;
      case 'START': case 'X': this.toggle(); return true;
      case 'A':
        if (!f) { this._padFocus(this.els.play); return true; }
        if (f !== this.els.volSlider) f.click();
        return true;
      case 'UP': case 'DOWN': case 'LEFT': case 'RIGHT': {
        if (f === this.els.volSlider && (name === 'LEFT' || name === 'RIGHT')) {
          this.setVolume(Math.round(this.volume * 20 + (name === 'RIGHT' ? 1 : -1)) / 20);
          this.els.volSlider.value = String(Math.round(this.volume * 100));
          this._renderVol();
          return true;
        }
        this._padMove(name.toLowerCase(), f);
        return true;
      }
    }
    return true;
  },
  _padFocus(b) {
    if (!b) return;
    if (this._pf) this._pf.classList.remove('rp-pf');
    this._pf = b;
    b.classList.add('rp-pf');
    if (this._panel) this._panel.classList.add('rp-padmode');
    try { b.focus({ preventScroll: true }); } catch (e) {}
    try { b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
  },
  _padMove(dir, from) {
    const items = Array.prototype.filter.call(this._panel.querySelectorAll('button, a[href], input'),
      el => el.getClientRects().length > 0);
    if (!from || items.indexOf(from) < 0) { this._padFocus(this.els.play); return; }
    const a = from.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best = null, bs = 1e9;
    items.forEach(el => {
      if (el === from) return;
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const dx = x - ax, dy = y - ay;
      const main = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
      const off = (dir === 'left' || dir === 'right') ? Math.abs(dy) : Math.abs(dx);
      if (main <= 4) return;
      const sc = main + off * 2.2;
      if (sc < bs) { bs = sc; best = el; }
    });
    if (best) this._padFocus(best);
  },

  // 📻 "tuned to" card: a controller's Select (or anything else that changes station
  // without the box open) shows which station it landed on. Top centre, the station's
  // colour, 2.6 s; if the browser hasn't let audio start yet it says so on the same card.
  showTuned() {
    const c = this.cur;
    if (!c || !c.station || !document.body) return;
    if (this.isOpen && this.isOpen()) return;          // the box already shows it
    if (!document.getElementById('dsda-radio-tune-css')) {
      const s = document.createElement('style');
      s.id = 'dsda-radio-tune-css';
      s.textContent =
        '.dsda-rt{position:fixed;left:50%;top:max(12px,env(safe-area-inset-top));z-index:2147483002;display:flex;align-items:center;gap:12px;' +
        'max-width:calc(100vw - 24px);padding:10px 18px 10px 12px;border-radius:16px;box-sizing:border-box;pointer-events:none;' +
        'background:linear-gradient(135deg,rgba(18,20,38,.96),rgba(8,9,18,.96));color:#f2f4fb;' +
        'border:1.5px solid var(--radio-accent,#00e5ff);box-shadow:0 10px 30px rgba(0,0,0,.5),0 0 18px color-mix(in srgb,var(--radio-accent,#00e5ff) 35%,transparent);' +
        'font:600 15px/1.25 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;opacity:0;transform:translate(-50%,-14px) scale(.96);' +
        'transition:opacity .2s ease,transform .25s cubic-bezier(.2,.9,.3,1.2);}' +
        '.dsda-rt.show{opacity:1;transform:translate(-50%,0) scale(1);}' +
        '.dsda-rt .rt-ico{font-size:28px;line-height:1;flex:none;}' +
        '.dsda-rt .rt-txt{display:flex;flex-direction:column;min-width:0;}' +
        '.dsda-rt .rt-f{font-size:12px;font-weight:800;letter-spacing:.04em;color:var(--radio-accent,#00e5ff);font-variant-numeric:tabular-nums;}' +
        '.dsda-rt .rt-n{font-size:17px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
        '.dsda-rt .rt-h{font-size:12px;font-weight:500;color:rgba(242,244,251,.7);}' +
        '.dsda-rt .rt-h:empty{display:none;}' +
        '@media (prefers-reduced-motion:reduce){.dsda-rt{transition:opacity .2s;transform:translate(-50%,0);}}';
      document.head.appendChild(s);
    }
    let t = document.getElementById('dsdaRadioTune');
    if (!t) {
      t = document.createElement('div');
      t.id = 'dsdaRadioTune'; t.className = 'dsda-rt';
      t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite');
      t.innerHTML = '<span class="rt-ico" aria-hidden="true">📻</span><span class="rt-txt"><span class="rt-f"></span><span class="rt-n"></span><span class="rt-h"></span></span>';
      document.body.appendChild(t);
    }
    const st = c.station;
    t.style.setProperty('--radio-accent', st.accent || '#00e5ff');
    t.querySelector('.rt-f').textContent = st.frequency ? st.frequency + ' FM' : 'DSDA RADIO';
    // the number is already on the top line ("Jungle Massive FM 88.3" -> "Jungle Massive")
    let nm = String(st.name || 'DSDA Radio');
    if (st.frequency) {
      const fq = String(st.frequency).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      nm = nm.replace(new RegExp('\\w?' + fq), '').replace(/\s*\bFM\b\s*/, ' ').trim() || st.name;
    }
    t.querySelector('.rt-n').textContent = nm;
    t.querySelector('.rt-h').textContent = '';
    void t.offsetWidth;
    t.classList.add('show');
    const hide = (ms) => { clearTimeout(this._rtT); this._rtT = setTimeout(() => t.classList.remove('show'), ms); };
    hide(2600);
    clearTimeout(this._rtP);
    this._rtP = setTimeout(() => {
      if (this.playing || !t.classList.contains('show')) return;
      t.querySelector('.rt-h').textContent = 'Tap the screen once to let it play';
      hide(3000);
    }, 1500);
  },

  _injectCompactStyle() {
    if (this._compactStyled) return;
    this._compactStyled = true;
    const s = document.createElement('style');
    s.id = 'dsda-radio-compact-css';
    // The page keeps POSITIONING #radioBox (its corner, safe areas, per-screen
    // moves); everything about how it LOOKS is reset here so one 📻 button
    // reads the same on every cabinet.
    s.textContent =
      '#radioBox.dsda-radio.dsda-radio-compact{width:auto!important;min-width:0!important;max-width:none!important;height:auto!important;' +
      'padding:0!important;margin:0;background:none!important;border:0!important;border-radius:50%!important;box-shadow:none!important;' +
      'backdrop-filter:none!important;-webkit-backdrop-filter:none!important;gap:0!important;line-height:1;}' +
      '#radioBox.dsda-radio-compact.rp-nav-owned{display:none!important;}' +
      '#radioBox.dsda-radio-compact .radio-fab{position:relative;display:grid;place-items:center;width:44px;height:44px;margin:0;padding:0;' +
      'border-radius:50%;border:1.5px solid color-mix(in srgb,var(--radio-accent,#00e5ff) 55%,transparent);cursor:pointer;' +
      'background:radial-gradient(circle at 35% 30%,rgba(40,44,70,.96),rgba(10,10,20,.94));color:#fff;font:inherit;' +
      'box-shadow:0 4px 14px rgba(0,0,0,.45);-webkit-tap-highlight-color:transparent;transition:transform .15s,box-shadow .2s,border-color .2s;}' +
      '#radioBox.dsda-radio-compact .radio-fab:hover{transform:scale(1.06);}' +
      '#radioBox.dsda-radio-compact .radio-fab:active{transform:scale(.94);}' +
      '#radioBox.dsda-radio-compact .radio-fab:focus-visible,#radioBox.dsda-radio-compact .radio-fab.dsda-pad-focus{outline:3px solid #c9a227;outline-offset:3px;}' +
      '#radioBox.dsda-radio-compact .radio-fab-ico{font-size:22px;line-height:1;filter:drop-shadow(0 1px 1px rgba(0,0,0,.5));}' +
      '#radioBox.dsda-radio-compact .radio-fab-dot{position:absolute;top:3px;right:3px;width:9px;height:9px;border-radius:50%;' +
      'background:#e5484d;border:1.5px solid #0b0b16;opacity:0;transform:scale(.4);transition:opacity .2s,transform .2s;}' +
      '#radioBox.dsda-radio-compact.on-air .radio-fab{border-color:var(--radio-accent,#00e5ff);' +
      'animation:dsdaFabAir 2.2s ease-in-out infinite;}' +
      '#radioBox.dsda-radio-compact.on-air .radio-fab-dot{opacity:1;transform:scale(1);animation:dsdaRadioLive 1.4s ease-in-out infinite;}' +
      '@keyframes dsdaFabAir{0%,100%{box-shadow:0 4px 14px rgba(0,0,0,.45),0 0 0 0 color-mix(in srgb,var(--radio-accent,#00e5ff) 55%,transparent)}' +
      '60%{box-shadow:0 4px 14px rgba(0,0,0,.45),0 0 0 7px color-mix(in srgb,var(--radio-accent,#00e5ff) 0%,transparent)}}' +
      '@media (max-width:640px){#radioBox.dsda-radio-compact .radio-fab{width:40px;height:40px;}#radioBox.dsda-radio-compact .radio-fab-ico{font-size:20px;}}' +
      // header 📻 driven by this player: lit while playing
      'a.nav-radio.on-air .nav-dot{opacity:1;}' +
      // ---------------- the station box ----------------
      '.dsda-rp{position:fixed;left:0;top:0;z-index:2147482500;box-sizing:border-box;width:min(352px,calc(100vw - 16px));' +
      'max-height:calc(100vh - 16px);max-height:calc(100dvh - 16px);overflow:auto;overscroll-behavior:contain;' +
      'padding:12px 12px 10px;border-radius:18px;color:#eef0fa;font:14px/1.3 "Segoe UI",system-ui,-apple-system,Roboto,sans-serif;text-align:left;' +
      'background:linear-gradient(160deg,rgba(26,28,48,.97),rgba(9,9,18,.97) 60%);' +
      'border:1px solid color-mix(in srgb,var(--radio-accent,#00e5ff) 40%,rgba(255,255,255,.08));' +
      'box-shadow:0 18px 48px rgba(0,0,0,.6),0 0 0 1px rgba(0,0,0,.4),0 0 36px -10px color-mix(in srgb,var(--radio-accent,#00e5ff) 50%,transparent);' +
      'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);opacity:0;transform:scale(.92);transition:opacity .16s ease,transform .18s cubic-bezier(.2,.9,.3,1.2);' +
      'letter-spacing:normal;text-transform:none;-webkit-tap-highlight-color:transparent;}' +
      '.dsda-rp.open{opacity:1;transform:none;}' +
      '.dsda-rp[hidden]{display:none!important;}' +
      // inline (embed pages): the box IS the mount — static flow, full width,
      // always open, no overlay chrome
      '.dsda-rp.rp-inline{position:static;width:100%;max-width:none;max-height:none;overflow:visible;' +
      'opacity:1;transform:none;margin:0;border:0;border-radius:14px;box-shadow:none;backdrop-filter:none;-webkit-backdrop-filter:none;}' +
      '.dsda-rp.rp-inline .rp-close{display:none;}' +
      '#radioBox.dsda-radio.dsda-radio-inline{width:100%!important;min-width:0!important;max-width:none!important;height:auto!important;' +
      'padding:0!important;margin:0;background:none!important;border:0!important;}' +
      // the full-mode strip rules target #radioBox.dsda-radio and would leak
      // into the inline box (12px frequency labels collide at narrow widths)
      // — pin the strip to the true compact look: 30px tall, dot labels, knob
      '#radioBox.dsda-radio.dsda-radio-inline .radio-scale{height:30px!important;margin:2px 0 4px!important;}' +
      '#radioBox.dsda-radio.dsda-radio-inline .radio-scale-track{top:11px!important;height:10px!important;}' +
      '#radioBox.dsda-radio.dsda-radio-inline .radio-stn-label{top:13px!important;font-size:0!important;width:6px;height:6px;padding:0;' +
      'border-radius:50%;background:rgba(255,255,255,.55)!important;}' +
      // full-mode knob rule (top:28px on a 64px strip) would sink the knob
      // ~15px below the dot row — pin the knob line to the dot band (13-19px)
      // so the glowing disc sits centered on the dots, like the compact box
      '#radioBox.dsda-radio.dsda-radio-inline .radio-knob{top:11px!important;bottom:11px!important;}' +
      '.dsda-rp *{box-sizing:border-box;}' +
      '.dsda-rp button{font:inherit;color:inherit;margin:0;cursor:pointer;-webkit-tap-highlight-color:transparent;}' +
      '.dsda-rp button:focus{outline:none;}' +
      '.dsda-rp button:focus-visible,.dsda-rp a:focus-visible,.dsda-rp input:focus-visible,.dsda-rp .rp-pf{outline:3px solid #c9a227!important;outline-offset:2px;}' +
      '.dsda-rp .rp-top{display:flex;align-items:center;gap:8px;margin:0 0 10px;}' +
      '.dsda-rp .rp-brand{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:800;letter-spacing:2.2px;color:rgba(238,240,250,.72);}' +
      '.dsda-rp .rp-brand-ico{font-size:15px;letter-spacing:0;}' +
      '.dsda-rp .rp-live{margin-left:auto;font-size:10px;font-weight:800;letter-spacing:1.4px;color:#ff5a5f;animation:dsdaRadioLive 1.4s ease-in-out infinite;}' +
      '.dsda-rp .rp-close{margin-left:auto;width:34px;height:34px;flex:none;border-radius:50%;border:1px solid rgba(255,255,255,.12);' +
      'background:rgba(255,255,255,.06);font-size:15px;line-height:1;display:grid;place-items:center;}' +
      '.dsda-rp .rp-live:not(:empty)+.rp-close{margin-left:6px;}' +
      '.dsda-rp .rp-close:hover{background:rgba(255,255,255,.14);}' +
      // now playing card
      '.dsda-rp .rp-now{position:relative;display:flex;align-items:flex-end;gap:10px;padding:11px 12px 11px 14px;border-radius:13px;overflow:hidden;' +
      'background:linear-gradient(120deg,color-mix(in srgb,var(--radio-accent,#00e5ff) 22%,rgba(255,255,255,.03)),rgba(255,255,255,.03));' +
      'border:1px solid rgba(255,255,255,.07);}' +
      '.dsda-rp .rp-now:before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--radio-accent,#00e5ff);' +
      'box-shadow:0 0 12px var(--radio-accent,#00e5ff);}' +
      '.dsda-rp .rp-now-txt{flex:1;min-width:0;}' +
      '.dsda-rp .rp-freq{font-size:11px;font-weight:800;letter-spacing:1.6px;color:var(--radio-accent,#00e5ff);min-height:14px;}' +
      '.dsda-rp .rp-stn{font-size:19px;font-weight:800;line-height:1.15;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.dsda-rp .rp-trk{font-size:13px;color:rgba(238,240,250,.86);margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.dsda-rp .rp-trk:before{content:"♪ ";color:var(--radio-accent,#00e5ff);}' +
      '.dsda-rp .rp-credit{font-size:10.5px;color:rgba(238,240,250,.5);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.dsda-rp .rp-credit:empty{display:none;}' +
      '.dsda-rp .rp-eq{display:flex;align-items:flex-end;gap:2px;height:22px;flex:none;opacity:.35;}' +
      '.dsda-rp .rp-eq i{display:block;width:3px;height:5px;border-radius:1px;background:var(--radio-accent,#00e5ff);}' +
      '.dsda-rp.on-air .rp-eq{opacity:1;}' +
      '.dsda-rp.on-air .rp-eq i{animation:dsdaRpEq .9s ease-in-out infinite alternate;}' +
      '.dsda-rp.on-air .rp-eq i:nth-child(2){animation-duration:.62s}.dsda-rp.on-air .rp-eq i:nth-child(3){animation-duration:1.1s}' +
      '.dsda-rp.on-air .rp-eq i:nth-child(4){animation-duration:.74s}.dsda-rp.on-air .rp-eq i:nth-child(5){animation-duration:.95s}' +
      '@keyframes dsdaRpEq{0%{height:4px}100%{height:22px}}' +
      // tuner strip (the hub's knob + static, no number labels: the tiles carry those)
      '.dsda-rp .rp-tuner{margin:10px 2px 2px;}' +
      '.dsda-rp .radio-scale{position:relative;height:30px;cursor:ew-resize;touch-action:none;user-select:none;-webkit-user-select:none;}' +
      '.dsda-rp .radio-scale-track{position:absolute;left:0;right:0;top:11px;height:10px;border-radius:5px;' +
      'background:linear-gradient(180deg,#05050c,#14142a);border:1px solid rgba(255,255,255,.1);}' +
      '.dsda-rp .radio-tick{position:absolute;top:13px;width:1px;height:6px;background:rgba(255,255,255,.18);transform:translateX(-50%);}' +
      '.dsda-rp .radio-tick-major{top:12px;height:8px;background:rgba(255,255,255,.38);}' +
      '.dsda-rp .radio-stn-label{position:absolute;top:13px;width:6px;height:6px;padding:0;border-radius:50%;font-size:0;transform:translateX(-50%);' +
      'background:rgba(255,255,255,.55);cursor:pointer;z-index:1;}' +
      '.dsda-rp .radio-knob{position:absolute;top:3px;bottom:3px;width:3px;border-radius:2px;background:var(--radio-accent,#00e5ff);' +
      'transform:translateX(-50%);box-shadow:0 0 10px var(--radio-accent,#00e5ff);z-index:2;pointer-events:none;}' +
      '.dsda-rp .radio-knob-handle{position:absolute;top:-2px;left:50%;transform:translateX(-50%);width:13px;height:13px;border-radius:50%;' +
      'background:var(--radio-accent,#00e5ff);box-shadow:0 0 8px var(--radio-accent,#00e5ff);}' +
      // transport
      '.dsda-rp .rp-ctl{display:flex;align-items:center;justify-content:center;gap:18px;margin:6px 0 8px;}' +
      '.dsda-rp .rp-ctl button{width:44px;height:44px;border-radius:50%;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.06);' +
      'font-size:16px;line-height:1;display:grid;place-items:center;transition:background .15s,transform .1s;}' +
      '.dsda-rp .rp-ctl button:hover{background:rgba(255,255,255,.14);}' +
      '.dsda-rp .rp-ctl button:active{transform:scale(.93);}' +
      '.dsda-rp .rp-ctl .rp-play{width:58px;height:58px;font-size:21px;color:#07070e;border:none;background:var(--radio-accent,#00e5ff);' +
      'box-shadow:0 0 20px -2px color-mix(in srgb,var(--radio-accent,#00e5ff) 70%,transparent);}' +
      '.dsda-rp .rp-ctl .rp-play:hover{background:var(--radio-accent,#00e5ff);filter:brightness(1.12);}' +
      // volume
      '.dsda-rp .rp-vol{display:flex;align-items:center;gap:9px;padding:0 2px;}' +
      '.dsda-rp .rp-mute{width:34px;height:34px;flex:none;border-radius:50%;border:none;background:transparent;font-size:17px;line-height:1;display:grid;place-items:center;}' +
      '.dsda-rp .rp-mute:hover{background:rgba(255,255,255,.08);}' +
      '.dsda-rp .rp-slider{flex:1;min-width:0;height:22px;margin:0;-webkit-appearance:none;appearance:none;background:transparent;cursor:pointer;}' +
      '.dsda-rp .rp-slider::-webkit-slider-runnable-track{height:5px;border-radius:3px;' +
      'background:linear-gradient(90deg,var(--radio-accent,#00e5ff) var(--v,35%),rgba(255,255,255,.14) var(--v,35%));}' +
      '.dsda-rp .rp-slider::-moz-range-track{height:5px;border-radius:3px;background:rgba(255,255,255,.14);}' +
      '.dsda-rp .rp-slider::-moz-range-progress{height:5px;border-radius:3px;background:var(--radio-accent,#00e5ff);}' +
      '.dsda-rp .rp-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:17px;height:17px;margin-top:-6px;border-radius:50%;' +
      'background:#fff;border:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--radio-accent,#00e5ff) 60%,transparent),0 2px 6px rgba(0,0,0,.5);}' +
      '.dsda-rp .rp-slider::-moz-range-thumb{width:17px;height:17px;border-radius:50%;background:#fff;border:none;' +
      'box-shadow:0 0 0 3px color-mix(in srgb,var(--radio-accent,#00e5ff) 60%,transparent);}' +
      '.dsda-rp .rp-pct{width:26px;flex:none;text-align:right;font-size:11px;font-variant-numeric:tabular-nums;color:rgba(238,240,250,.55);}' +
      // stations
      '.dsda-rp .rp-right{margin-top:10px;padding-top:10px;border-top:1px solid rgba(255,255,255,.08);}' +
      '.dsda-rp .rp-lbl{font-size:10px;font-weight:800;letter-spacing:2px;color:rgba(238,240,250,.5);margin:0 2px 7px;}' +
      '.dsda-rp .rp-list{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;}' +
      '.dsda-rp .rp-st{display:flex;flex-direction:column;align-items:flex-start;gap:1px;min-width:0;min-height:44px;padding:6px 8px;border-radius:10px;text-align:left;' +
      'border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.04);transition:background .15s,border-color .15s;}' +
      '.dsda-rp .rp-st:hover{border-color:color-mix(in srgb,var(--st-c,#00e5ff) 60%,transparent);background:rgba(255,255,255,.08);}' +
      '.dsda-rp .rp-st-f{font-size:13px;font-weight:800;color:var(--st-c,#00e5ff);font-variant-numeric:tabular-nums;}' +
      '.dsda-rp .rp-st-n{max-width:100%;font-size:10.5px;color:rgba(238,240,250,.72);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.dsda-rp .rp-st.on{background:color-mix(in srgb,var(--st-c,#00e5ff) 22%,rgba(255,255,255,.03));border-color:var(--st-c,#00e5ff);' +
      'box-shadow:inset 0 0 0 1px var(--st-c,#00e5ff);}' +
      '.dsda-rp .rp-st.on .rp-st-n{color:#fff;}' +
      '.dsda-rp .rp-all{display:block;margin:9px 2px 0;font-size:12px;font-weight:600;color:rgba(238,240,250,.62);text-decoration:none;text-align:right;}' +
      '.dsda-rp .rp-all:hover{color:var(--radio-accent,#00e5ff);}' +
      '@media (max-width:359px){.dsda-rp .rp-list{grid-template-columns:repeat(2,minmax(0,1fr));}}' +
      // short + wide (phone landscape, the Claw): two columns, everything above the fold
      '@media (max-height:560px) and (min-width:560px){' +
      '.dsda-rp{width:min(640px,calc(100vw - 16px));padding:10px 12px 8px;}' +
      '.dsda-rp .rp-top{margin-bottom:8px;}' +
      '.dsda-rp .rp-main{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px;align-items:start;}' +
      '.dsda-rp .rp-right{margin-top:0;padding-top:0;border-top:0;padding-left:14px;border-left:1px solid rgba(255,255,255,.08);}' +
      '.dsda-rp .rp-ctl{margin:4px 0 4px;}.dsda-rp .rp-ctl .rp-play{width:52px;height:52px;}' +
      '.dsda-rp .rp-st{min-height:40px;padding:5px 7px;}}' +
      '@media (prefers-reduced-motion:reduce){.dsda-rp,#radioBox.dsda-radio-compact .radio-fab{transition:none;}' +
      '#radioBox.dsda-radio-compact.on-air .radio-fab,.dsda-rp.on-air .rp-eq i,.dsda-rp .rp-live{animation:none;}}';
    document.head.appendChild(s);
  },

  _injectStyle() {
    if (this._styleInjected) return;
    this._styleInjected = true;
    const s = document.createElement('style');
    s.textContent =
      '#radioBox.dsda-radio .radio-head{cursor:pointer;width:100%;background:none;border:none;' +
      'color:inherit;font:inherit;padding:0;text-align:left;}' +
      '#radioBox.dsda-radio .radio-chev{margin-left:auto;font-size:9px;opacity:.7;transition:transform .25s;}' +
      '#radioBox.dsda-radio.folded{width:auto;min-width:96px;}' +
      '#radioBox.dsda-radio.folded .radio-body{display:none;}' +
      '#radioBox.dsda-radio.folded .radio-chev{transform:rotate(-90deg);}' +
      '#radioBox.dsda-radio .radio-vol{display:flex;align-items:center;gap:6px;margin-top:3px;}' +
      '#radioBox.dsda-radio .radio-vol-icon{font-size:10px;opacity:.85;flex-shrink:0;}' +
      '#radioBox.dsda-radio .radio-vol-slider{flex:1;height:4px;-webkit-appearance:none;appearance:none;' +
      'background:rgba(0,229,255,0.22);border-radius:2px;outline:none;cursor:pointer;}' +
      '#radioBox.dsda-radio .radio-vol-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;' +
      'width:11px;height:11px;border-radius:50%;background:#00e5ff;cursor:pointer;box-shadow:0 0 6px rgba(0,229,255,0.6);}' +
      '#radioBox.dsda-radio .radio-vol-slider::-moz-range-thumb{width:11px;height:11px;border-radius:50%;' +
      'background:#00e5ff;border:none;cursor:pointer;box-shadow:0 0 6px rgba(0,229,255,0.6);}' +
      '#radioBox.dsda-radio .radio-np-top{display:flex;align-items:center;gap:5px;min-width:0;}' +
      '#radioBox.dsda-radio .radio-np-stn{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '#radioBox.dsda-radio .radio-np-freq{font-size:9px;font-weight:800;letter-spacing:1px;' +
      'color:var(--radio-accent,#00e5ff);flex-shrink:0;}' +
      '#radioBox.dsda-radio .radio-np-live{font-size:8px;font-weight:800;letter-spacing:1px;color:#ff4d4d;' +
      'margin-left:auto;flex-shrink:0;animation:dsdaRadioLive 1.4s ease-in-out infinite;}' +
      '#radioBox.dsda-radio .radio-np-credit{font-size:8px;opacity:.5;margin-top:1px;white-space:nowrap;' +
      'overflow:hidden;text-overflow:ellipsis;}' +
      '#radioBox.dsda-radio .radio-ctl{display:flex;align-items:center;justify-content:center;gap:16px;margin:3px 0;}' +
      '#radioBox.dsda-radio .radio-ctl button{background:none;border:none;color:inherit;cursor:pointer;font-size:17px;line-height:1;padding:5px 6px;opacity:.85;}' +
      '#radioBox.dsda-radio .radio-ctl button:hover{opacity:1;}' +
      // Open (unfolded) radio needs real width — the scale + 3 tappable labels
      // (103.7/107.7/137.7) are unreadable in a 130px corner widget. The folded
      // pill stays compact; only the expanded body is forced wider.
      '#radioBox.dsda-radio:not(.folded){min-width:240px;max-width:300px;}' +
      '#radioBox.dsda-radio .radio-scale{position:relative;height:64px;margin:2px 0 4px;cursor:ew-resize;touch-action:none;user-select:none;}' +
      '#radioBox.dsda-radio .radio-scale-track{position:absolute;left:0;right:0;top:36px;height:16px;' +
      'background:linear-gradient(180deg,#08080f,#12122a);border:1px solid var(--border);border-radius:4px;}' +
      '#radioBox.dsda-radio .radio-tick{position:absolute;top:38px;width:1px;height:9px;background:var(--border);transform:translateX(-50%);}' +
      '#radioBox.dsda-radio .radio-tick-major{top:36px;height:13px;background:var(--muted);}' +
      '#radioBox.dsda-radio .radio-stn-label{position:absolute;top:4px;transform:translateX(-50%);font-size:12px;font-weight:700;' +
      'letter-spacing:.5px;color:var(--radio-accent,#00e5ff);cursor:pointer;white-space:nowrap;padding:2px 3px;}' +
      '#radioBox.dsda-radio .radio-stn-label:hover{text-shadow:0 0 8px var(--radio-accent,#00e5ff);}' +
      '#radioBox.dsda-radio .radio-knob{position:absolute;top:28px;bottom:36px;width:4px;background:var(--radio-accent,#00e5ff);' +
      'transform:translateX(-50%);box-shadow:0 0 8px var(--radio-accent,#00e5ff);cursor:ew-resize;z-index:2;}' +
      '#radioBox.dsda-radio .radio-knob-handle{position:absolute;top:-6px;left:50%;transform:translateX(-50%);width:18px;height:18px;' +
      'border-radius:50%;background:var(--radio-accent,#00e5ff);box-shadow:0 0 10px var(--radio-accent,#00e5ff);}' +
      // --- destination-bubble dial (dest mode, hub page) ----------------
      // The dial becomes a route line with pill "destination" nodes (one per
      // station, colored by its accent) instead of MHz ticks + freq numbers.
      // Ticks aren't even rendered in dest mode; the display:none is belt.
      // The strip lets the route pan sideways on small screens.
      '#radioBox.dsda-radio .radio-scale-dest{overflow-x:auto;overflow-y:hidden;touch-action:pan-x;}' +
      '#radioBox.dsda-radio .radio-scale-strip{position:relative;height:100%;min-width:100%;}' +
      '#radioBox.dsda-radio .radio-scale-dest .radio-tick{display:none;}' +
      '#radioBox.dsda-radio .radio-scale-dest .radio-scale-track{top:38px;height:0;background:none;border:none;' +
      'border-top:2px dashed rgba(128,128,160,.5);border-radius:0;}' +
      // (innerHTML below is a static icon span — destination text is a text node)
      '#radioBox.dsda-radio .radio-dest{position:absolute;top:18px;transform:translateX(-50%);display:flex;align-items:center;gap:4px;' +
      'font-size:11px;font-weight:800;letter-spacing:.8px;white-space:nowrap;padding:3px 8px;border-radius:999px;cursor:pointer;' +
      'color:var(--dest-c,#00e5ff);background:rgba(8,8,15,.78);' +
      'border:1px solid color-mix(in srgb, var(--dest-c,#00e5ff) 60%, transparent);' +
      'transition:box-shadow .15s,background .15s,color .15s;}' +
      '#radioBox.dsda-radio .radio-dest:hover{box-shadow:0 0 10px color-mix(in srgb, var(--dest-c,#00e5ff) 55%, transparent);}' +
      '#radioBox.dsda-radio .radio-dest.active{background:var(--dest-c,#00e5ff);color:#05050a;' +
      'box-shadow:0 0 16px color-mix(in srgb, var(--dest-c,#00e5ff) 75%, transparent);}' +
      '#radioBox.dsda-radio .radio-dest-ico{font-size:9px;line-height:1;opacity:.9;}' +
      '@keyframes dsdaRadioLive{0%,100%{opacity:1}50%{opacity:.35}}';
    document.head.appendChild(s);
  },

  render() {
    const root = this._panel || this.el;
    if (!this.els.npStn && root) {
      this.els.npStn = root.querySelector('.radio-np-stn');
      this.els.npTrk = root.querySelector('.radio-np-trk');
      this.els.npFreq = root.querySelector('.radio-np-freq');
      this.els.npLive = root.querySelector('.radio-np-live');
      this.els.npCredit = root.querySelector('.radio-np-credit');
    }
    const c = this.cur;
    const isBcast = c && this._isBroadcast(c.station);
    if (this.els.npStn) this.els.npStn.textContent = c ? c.station.name : 'NO SIGNAL';
    if (this.els.npTrk) this.els.npTrk.textContent = (c && c.track) ? c.track.title : '—';
    if (this.els.npFreq) this.els.npFreq.textContent = isBcast ? (c.station.frequency + ' FM') : '';
    if (this.els.npLive) this.els.npLive.textContent = isBcast && this.playing ? '● LIVE' : '';
    if (this.els.npCredit) this.els.npCredit.textContent = (isBcast && c.track && c.track.credit) ? c.track.credit : '';
    // park the knob on the current station's label (unless mid-drag)
    if (this._knobEl && !this._knobDragging && c && c.station.frequency) {
      this._knobPct = this._knobPctFor(this.station);
      this._knobEl.style.left = this._knobPct + '%';
    }
    // light up the bubble for the tuned-in station (dest mode)
    if (this._bubbles) {
      for (const k in this._bubbles) {
        this._bubbles[k].classList.toggle('active', parseInt(k, 10) === this.station);
      }
    }
    if (this.els.play) this.els.play.textContent = this.playing ? '❚❚' : '▶';
    if (c && c.station.accent && this.el) {
      this.el.style.setProperty('--radio-accent', c.station.accent);
      if (this._panel) this._panel.style.setProperty('--radio-accent', c.station.accent);
      if (this._navEl) this._navEl.style.setProperty('--radio-accent', c.station.accent);
    }
    if (this.compact || this.inline) this._renderCompact(c);
  },

  // ---- path selection -------------------------------------------------
  _isBroadcast(st) { return !!(st && st.type === 'broadcast'); },
  _isSeamless(st) {
    if (!st || !st.tracks || !st.tracks.length) return false;
    if (typeof st.loop === 'boolean') return st.loop;   // manifest override
    return st.tracks.length === 1 && this._sameOrigin(st.tracks[0].url);
  },
  _sameOrigin(url) {
    try { return new URL(url, location.href).origin === location.origin; }
    catch (e) { return false; }
  },

  // ---- seamless path (Web Audio) --------------------------------------
  _actx() {
    if (this.ctx) return this.ctx;
    const bus = window.__dsdaAudioBus;
    if (bus && bus.context) {
      // share the game's context so the radio can be ducked under voice/SFX
      this.ctx = bus.context;
      this.gain = this.ctx.createGain();
      this.gain.connect(bus);
    } else {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
    }
    this.gain.gain.value = this.volume;
    return this.ctx;
  },

  /* Trim the loop to the audio that is actually there.
     Two kinds of junk sit at the edges of a rendered track:
       - format padding: MP3 is framed at 1152 samples, so the encoder pads
         the tail out to a frame boundary (and adds a short encoder delay).
       - dead air the render script left behind. ShatterBlock's four
         originals carry ~1.1s of literal zero samples at the end.
     Either one makes a "seamless" loop audibly skip, so the loop points are
     set to the first/last sample above -60 dBFS instead of 0..duration.
     -60 dBFS measured best on the real assets: it costs the Machine Elves
     tracks nothing (0ms trimmed — their audio runs hot to the last sample)
     and takes ShatterBlock's dead air off completely (1241ms vs 1088ms at
     -80 dBFS, where a 150ms breath survived). Each end is capped at 2s so a
     bad scan can never eat the track.

     Then both ends are SNAPPED to the quietest sample within 5ms (i.e. the
     nearest zero crossing). Trimming alone leaves a step at the splice —
     last sample of the loop vs first sample — and a step is a click. Machine
     Elves' "fairyland" steps 0.45 (-6.9 dBFS) raw; snapping takes it to
     0.0026 (-51.8 dBFS), inaudible, for under 5ms of loop-length change.
     A fade would also kill the click but would dip the level every bar.

     Auto-detection has a limit: it finds where the AUDIO ends, which is not
     the same thing as where the BAR ends. Where a final note's decay rings
     past the bar line the loop comes out long, and where the render was
     truncated it comes out short — either way the beat stumbles once a loop.
     Nothing measurable in the file fixes that, so a track may carry explicit
     "loopStart"/"loopEnd" (seconds) in stations.json, which win outright.
     Those come from the render script's own tempo and bar count, or from
     tuning by ear. */
  _loopPoints(buf, track) {
    if (track && (typeof track.loopEnd === 'number' || typeof track.loopStart === 'number')) {
      const s = Math.max(0, Math.min(buf.duration, +track.loopStart || 0));
      let e = (typeof track.loopEnd === 'number') ? +track.loopEnd : buf.duration;
      e = Math.max(s + 0.05, Math.min(buf.duration, e));
      return { start: s, end: e };
    }
    if (buf.__dsdaLoop) return buf.__dsdaLoop;
    const THR = 1e-3;                    // -60 dBFS
    const n = buf.length, sr = buf.sampleRate;
    const ch = [];
    for (let c = 0; c < buf.numberOfChannels; c++) ch.push(buf.getChannelData(c));
    const amp = (i) => {
      let a = 0;
      for (let c = 0; c < ch.length; c++) { const v = Math.abs(ch[c][i]); if (v > a) a = v; }
      return a;
    };
    // 1. trim format padding + dead air
    const cap = Math.floor(2 * sr);
    let s = 0, e = n - 1;
    while (s < n - 1 && s < cap && amp(s) <= THR) s++;
    while (e > s && (n - 1 - e) < cap && amp(e) <= THR) e--;
    e += 1;                              // e is now exclusive
    // 2. snap both ends to the nearest zero crossing (5ms window)
    const w = Math.floor(0.005 * sr);
    let bs = s, bv = Infinity;
    for (let i = s; i <= Math.min(s + w, n - 1); i++) { const a = amp(i); if (a < bv) { bv = a; bs = i; } }
    let be = e, bev = Infinity;
    for (let i = Math.max(bs + 1, e - w); i < Math.min(e + 1, n); i++) { const a = amp(i); if (a < bev) { bev = a; be = i + 1; } }
    s = bs; e = Math.min(be, n);
    const pts = { start: s / sr, end: e / sr };
    try { Object.defineProperty(buf, '__dsdaLoop', { value: pts }); } catch (err) {}
    return pts;
  },

  async _playSeamless(url, track) {
    const ctx = this._actx();
    if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (e) {} }
    let buf = this._buffers[url];
    if (!buf) {
      const r = await fetch(url);                     // same-origin (or CORS-enabled)
      if (!r.ok) throw new Error('radio fetch ' + r.status);
      buf = await ctx.decodeAudioData(await r.arrayBuffer());
      this._buffers[url] = buf;
    }
    const pts = this._loopPoints(buf, track);
    let from = pts.start;
    if (this._resume && this._resume.url === url &&
        this._resume.at >= pts.start && this._resume.at < pts.end) from = this._resume.at;
    this._resume = null;
    this._stopSeamless();
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = pts.start;
    src.loopEnd = pts.end;
    src.connect(this.gain);
    src.start(0, from);
    this.node = src;
    this._nodeStartedAt = ctx.currentTime;
    this._nodeOffset = from;
  },

  // where in the buffer we are right now (an AudioBufferSourceNode has no
  // currentTime, so it's derived from the context clock and wrapped)
  _seamlessPos() {
    const src = this.node;
    if (!src || !this.ctx) return null;
    const ls = src.loopStart, le = src.loopEnd || src.buffer.duration;
    const span = Math.max(1e-3, le - ls);
    let p = this._nodeOffset + (this.ctx.currentTime - this._nodeStartedAt);
    if (p >= le) p = ls + ((p - ls) % span);
    return p;
  },

  _stopSeamless() {
    if (!this.node) return;
    try { this.node.stop(); } catch (e) {}
    try { this.node.disconnect(); } catch (e) {}
    this.node = null;
  },

  // ---- tuning dial (frequency scale + draggable knob) ------------------
  // Builds the dial face: a frequency scale with tick marks, a label per
  // station, and a draggable knob. Dragging scans left/right; releasing
  // snaps to the nearest station and tunes in. Pointer Events cover both
  // mouse (desktop) and touch (mobile hold-and-drag).
  _buildScale() {
    const freqs = this.manifest.stations
      .map((st, i) => ({ st, i }))
      .filter(o => o.st.type === 'broadcast' && o.st.frequency);
    const vals = freqs.map(o => parseFloat(o.st.frequency));
    const pad = 2.0;
    const min = vals.length ? Math.min(...vals) - pad : 88;
    const max = vals.length ? Math.max(...vals) + pad : 108;
    this._scale = { min, max };

    const el = document.createElement('div');
    el.className = 'radio-scale';
    if (this.destMode) el.classList.add('radio-scale-dest');
    el.setAttribute('role', 'slider');
    el.setAttribute('aria-label', 'Radio tuning dial — drag to scan stations');
    // dest mode: an inner strip carries the dial face so it can be wider
    // than the box on small screens (the route pans sideways).
    let face = el;
    if (this.destMode) {
      const strip = document.createElement('div');
      strip.className = 'radio-scale-strip';
      el.appendChild(strip);
      face = strip;
      this._stripEl = strip;
    }
    // the scale track (in dest mode the CSS turns it into a dashed route line)
    const track = document.createElement('div');
    track.className = 'radio-scale-track';
    face.appendChild(track);
    // tick marks: 1 MHz minor, 5 MHz major (hidden in dest mode — the
    // destination bubbles are the whole dial, no MHz furniture)
    if (!this.destMode) {
      for (let f = Math.ceil(min); f <= Math.floor(max); f++) {
        const tick = document.createElement('div');
        tick.className = 'radio-tick' + (f % 5 === 0 ? ' radio-tick-major' : '');
        tick.style.left = this._freqToPct(f) + '%';
        face.appendChild(tick);
      }
    }
    // station frequency labels — TAP one to jump straight to that station
    // (a reliable way to pick a station without dragging the knob precisely).
    // 103.7 and 107.7 are only 4 MHz apart (≈10% of this 38 MHz scale), so
    // their labels would overlap and be unreadable — de-crowd them so each
    // stays visible + tappable. (Nudging is visual only: tapping a label tunes
    // to its true station via the click handler, not its on-screen position.)
    const labelSpecs = freqs
      .map(o => ({ o, pct: this._freqToPct(parseFloat(o.st.frequency)) }))
      .sort((a, b) => a.pct - b.pct);
    // dest mode: the bubbles are a travel-destination selector, not a MHz
    // scale — space them EVENLY (a route with equal stops) so 8 wide pills
    // never crowd the right half. Position->frequency accuracy is decorative
    // here; the lock/snap math follows suit (_knobDistMHz).
    if (this.destMode) {
      const n = Math.max(1, labelSpecs.length);
      labelSpecs.forEach((s, i) => { s.pct = (i + 0.5) * 100 / n; });
    }
    // pct; keeps labels clear. In dest mode the bubbles are much wider than
    // 4-char freq numbers, so a fixed 22% gap would cascade — cap it at
    // ~95% of the even spacing so the full set always fits.
    const MIN_GAP = this.destMode ? Math.min(22, (100 / Math.max(1, freqs.length)) * 0.95) : 22;
    for (let i = 1; i < labelSpecs.length; i++) {
      if (labelSpecs[i].pct - labelSpecs[i-1].pct < MIN_GAP) {
        const mid = (labelSpecs[i].pct + labelSpecs[i-1].pct) / 2;
        labelSpecs[i-1].pct = mid - MIN_GAP / 2;
        labelSpecs[i].pct = mid + MIN_GAP / 2;
      }
    }
    // keep labels on the scale (the leftmost one can get pushed off-edge)
    labelSpecs.forEach(s => { s.pct = Math.max(4, Math.min(96, s.pct)); });
    // remember each station's nudged label position so the knob can park
    // EXACTLY on its label (labels are de-crowded for readability; the knob
    // must match the label's on-screen position, not the raw frequency)
    this._labelPct = {};
    labelSpecs.forEach(spec => { this._labelPct[spec.o.i] = spec.pct; });
    this._bubbles = {};   // station index -> bubble el (dest mode)
    labelSpecs.forEach(spec => {
      const o = spec.o;
      const isDest = this.destMode && !!(o.st.name || o.st.destination);
      const lbl = document.createElement('div');
      lbl.className = isDest ? 'radio-dest' : 'radio-stn-label';
      if (isDest) {
        // destination bubble: pill node on the route line, colored by the
        // station's accent. Shows the station's NAME (it IS the
        // destination). Text is untrusted manifest data -> text node.
        lbl.style.setProperty('--dest-c', o.st.accent || '#00e5ff');
        lbl.innerHTML = '<span class="radio-dest-ico">✈</span>';
        lbl.appendChild(document.createTextNode(o.st.name || o.st.destination));
        this._bubbles[o.i] = lbl;
      } else {
        lbl.textContent = o.st.frequency;
      }
      lbl.style.left = spec.pct + '%';
      lbl.title = o.st.name;
      lbl.setAttribute('role', 'button');
      lbl.setAttribute('aria-label', 'Tune to ' + o.st.name);
      lbl.addEventListener('pointerdown', (e) => e.stopPropagation());  // don't start a knob drag
      lbl.addEventListener('click', (e) => { e.stopPropagation(); this.setStation(o.i); });
      face.appendChild(lbl);
    });
    // the draggable knob (pointer)
    const knob = document.createElement('div');
    knob.className = 'radio-knob';
    knob.innerHTML = '<div class="radio-knob-handle"></div>';  // static structure
    face.appendChild(knob);
    this._scaleEl = el;
    this._knobEl = knob;
    // park the knob on the current station's label (or center)
    this._knobPct = this._knobPctFor(this.station);
    knob.style.left = this._knobPct + '%';

    // --- pointer interaction (mouse + touch) ---
    const onDown = (e) => {
      this._knobDragging = true;
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
      this._knobMove(e);
      e.preventDefault();
    };
    const onMove = (e) => { if (this._knobDragging) this._knobMove(e); };
    const onUp = () => {
      if (!this._knobDragging) return;
      this._knobDragging = false;
      this._knobSnap();
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  },
  _freqToPct(f) { return (f - this._scale.min) / (this._scale.max - this._scale.min) * 100; },
  _pctToFreq(p) { return this._scale.min + (p / 100) * (this._scale.max - this._scale.min); },
  // where the knob should sit for a station: its nudged LABEL position (so the
  // knob lines up with the on-screen label), falling back to the raw frequency.
  _knobPctFor(idx) {
    const st = this.manifest.stations[idx];
    if (!st) return 50;
    if (this._labelPct && this._labelPct[idx] != null) return this._labelPct[idx];
    return this._freqToPct(parseFloat(st.frequency));
  },
  _knobMove(e) {
    const rect = (this._stripEl || this._scaleEl).getBoundingClientRect();
    if (rect.width === 0) return;   // folded/hidden — no measurable width
    let pct = (e.clientX - rect.left) / rect.width * 100;
    pct = Math.max(0, Math.min(100, pct));
    this._knobPct = pct;
    this._knobEl.style.left = pct + '%';
    this._tuneToKnob();
  },
  // MHz-equivalent distance from the knob to a station.
  // Non-dest: true frequency math (the dial is a real MHz scale).
  // Dest mode: bubbles sit at EVEN positions, not their true frequencies,
  // so distance is measured in dial position and scaled to the frequency
  // span — LOCK_TOL / FADE_RANGE keep their meaning, and a knob parked
  // exactly on a bubble reads 0 MHz (locked, no static).
  _knobDistMHz(i) {
    const st = this.manifest.stations[i];
    if (this.destMode && this._labelPct && this._labelPct[i] != null) {
      const span = this._scale.max - this._scale.min;
      return Math.abs(this._knobPct - this._labelPct[i]) / 100 * span;
    }
    const freq = this._pctToFreq(this._knobPct);
    return Math.abs(freq - parseFloat(st.frequency));
  },
  // While dragging: lock onto a station when close (clear audio), otherwise
  // cross-fade the current station out and the static in (the scan fuzz).
  _tuneToKnob() {
    let best = -1, bestDist = Infinity;
    this.manifest.stations.forEach((st, i) => {
      if (st.type === 'broadcast' && st.frequency) {
        const d = this._knobDistMHz(i);
        if (d < bestDist) { bestDist = d; best = i; }
      }
    });
    if (best < 0) return;
    if (bestDist < LOCK_TOL) {
      // locked — clear audio, no static
      if (best !== this.station) this.setStation(best);   // tune in (broadcast clock)
      this._setMix(1, 0);
    } else {
      const f = Math.min(1, (bestDist - LOCK_TOL) / (FADE_RANGE - LOCK_TOL));
      this._setMix(1 - f, f);   // current station fades out, static fades in
    }
  },
  // On release: snap the knob to the nearest station and tune in.
  _knobSnap() {
    let best = 0, bestDist = Infinity;
    this.manifest.stations.forEach((st, i) => {
      if (st.type === 'broadcast' && st.frequency) {
        const d = this._knobDistMHz(i);
        if (d < bestDist) { bestDist = d; best = i; }
      }
    });
    const st = this.manifest.stations[best];
    if (!st) return;
    this._knobPct = this._knobPctFor(best);
    this._knobEl.style.left = this._knobPct + '%';
    if (best !== this.station) this.setStation(best);
    this._setMix(1, 0);
  },
  // --- static (white-noise) engine + volume mix -------------------------
  _initStatic(ctx) {
    if (this._staticSrc) return;
    if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this._staticSrc = ctx.createBufferSource();
    this._staticSrc.buffer = buf;
    this._staticSrc.loop = true;
    this._staticGain = ctx.createGain();
    this._staticGain.gain.value = 0;
    this._staticSrc.connect(this._staticGain);
    this._staticGain.connect(this._dest());   // route through the ducking bus
    this._staticSrc.start();
  },
  _dest() {
    const bus = window.__dsdaAudioBus;
    if (bus && bus.duck) return bus.duck('radio');
    return this._actx().destination;
  },
  _setMix(stationFactor, staticFactor) {
    this._mixStation = stationFactor;
    this._mixStatic = staticFactor;
    this._applyVolume();
  },
  _applyVolume() {
    const sf = (this._mixStation != null) ? this._mixStation : 1;
    const stf = (this._mixStatic != null) ? this._mixStatic : 0;
    if (stf > 0.001 && !this._staticGain) this._initStatic(this._actx());
    if (this.audio) this.audio.volume = this.volume * sf;
    if (this.gain && this.ctx) this.gain.gain.setTargetAtTime(this.volume * sf, this.ctx.currentTime, 0.015);
    if (this._staticGain) this._staticGain.gain.setTargetAtTime(this.volume * stf * STATIC_LEVEL, this.ctx.currentTime, 0.01);
  },

  // ---- shared entry point ---------------------------------------------
  async _loadAndPlay() {
    const c = this.cur;
    if (!c) return;
    const st = this.manifest.stations[this.station];
    try {
      if (this._isBroadcast(st)) {
        // resume/re-tune: re-sync to the live clock (time passed while paused)
        if (!this._bcast) {
          await this._tuneBroadcast(this.station);
        } else {
          const r = this._bcastItemAt(this._bcast.manifest, this._bcastPos(this._bcast.manifest));
          this._bcast.itemIdx = r.index;
          await this._playBroadcastItem(r.offset);
        }
      } else if (this._isSeamless(st)) {
        this.audio.pause();                 // keep the stream path silent
        await this._playSeamless(c.track.url, c.track);
      } else {
        this._stopSeamless();
        this.audio.loop = (st.tracks.length === 1);
        if (this._src !== c.track.url) {
          this._src = c.track.url;
          this.audio.src = c.track.url;
          if (this._startAt != null) { try { this.audio.currentTime = this._startAt; } catch (e) {} }
        }
        this._startAt = null;
        await this.audio.play();
      }
      this.playing = true;
    } catch (e) {
      console.warn('[DSDARadio] play failed:', e);
      this.playing = false;
    }
    this._applyVolume();   // restore the station/static mix (e.g. after pause)
    this.render();
    this._saveState();
  },

  async play() {
    if (!this.audio) return;
    trackRadio('radio_play');
    await this._loadAndPlay();
  },
  pause() {
    trackRadio('radio_pause');
    if (this.node) {
      const at = this._seamlessPos();
      const c = this.cur;
      if (at != null && c) this._resume = { url: c.track.url, at };
      this._stopSeamless();
    }
    if (this.audio) this.audio.pause();
    if (this._staticGain) this._staticGain.gain.value = 0;   // static off while paused
    this.playing = false;
    this.render();
    this._saveState();
  },
  async toggle() {
    if (this.playing) this.pause();
    else await this.play();
  },
  next() {
    const st = this.manifest && this.manifest.stations[this.station];
    if (!st) return;
    if (this._isBroadcast(st)) { this._advanceBroadcast(); return; }  // live feed: re-sync, no skipping
    this.track = (this.track + 1) % st.tracks.length;
    this._resume = null;
    if (this.playing) this._loadAndPlay(); else this.render();
  },
  prev() {
    const st = this.manifest && this.manifest.stations[this.station];
    if (!st) return;
    if (this._isBroadcast(st)) { this._advanceBroadcast(); return; }  // live feed: re-sync, no skipping
    this.track = (this.track - 1 + st.tracks.length) % st.tracks.length;
    this._resume = null;
    if (this.playing) this._loadAndPlay(); else this.render();
  },
  setStation(i, trackIdx) {
    if (!this.manifest || !this.manifest.stations[i]) return;
    this.station = i;
    if (this.compact) this.render();   // the box's tile + now-playing follow the tap at once
    const st = this.manifest.stations[i];
    trackRadio('station_select', { station: st.name, frequency: st.frequency });
    this._src = null;
    this._resume = null;
    // Tuning to a station always starts playing it (real-radio behavior) —
    // the dial click is a user gesture so autoplay is allowed.
    if (this._isBroadcast(st)) {
      // live broadcast: fetch its manifest and tune to the shared wall clock
      this._bcast = null;
      this._tuneBroadcast(i);
    } else {
      // optional second arg: which track to land on (games use it to start
      // mid-playlist, e.g. a random track per match). Omitted -> 0.
      const nTracks = st.tracks.length;
      this.track = (Number.isInteger(trackIdx) && trackIdx >= 0 && trackIdx < nTracks) ? trackIdx : 0;
      this._loadAndPlay();
    }
    // park the knob on the station's label (unless mid-drag)
    if (this._knobEl && !this._knobDragging && st.frequency) {
      this._knobPct = this._knobPctFor(i);
      this._knobEl.style.left = this._knobPct + '%';
    }
  },
  // Cycle to the previous / next station on the dial (wraps around). Used by
  // the ⏮ / ⏭ buttons — a reliable way to pick a station when the tuning
  // knob is hard to land precisely on a small screen.
  _dialIndices() {
    return (this.manifest && this.manifest.stations)
      ? this.manifest.stations.map((_, i) => i) : [];
  },
  nextStation() {
    const idxs = this._dialIndices();
    if (!idxs.length) return;
    const pos = idxs.indexOf(this.station);
    this.setStation(idxs[(pos + 1) % idxs.length]);
  },
  prevStation() {
    const idxs = this._dialIndices();
    if (!idxs.length) return;
    const pos = idxs.indexOf(this.station);
    this.setStation(idxs[(pos - 1 + idxs.length) % idxs.length]);
  },

  // ---- broadcast (live clock) path -------------------------------------
  // A "broadcast" station points at a manifest.json with program[] + epoch +
  // totalDuration. Every listener shares the same wall clock, so tuning in
  // lands you mid-item (a real radio catch) and everyone is on the same second.
  // On track end we re-sync to the clock and advance to the next program item.
  // The program array may be keyed `program` (standard) or `items` (legacy) —
  // accept both so a manifest field-name typo never kills a station.
  _bcastProg(m) { return (m && (m.program || m.items)) || []; },
  async _fetchBcastManifest(st) {
    if (this._bcastCache[st.manifest]) return this._bcastCache[st.manifest];
    const r = await fetch(st.manifest, { cache: 'no-store' });
    const m = await r.json();
    this._bcastCache[st.manifest] = m;
    return m;
  },
  _bcastPos(m) {
    let pos = (Date.now() / 1000 - m.epoch) % m.totalDuration;
    if (pos < 0) pos += m.totalDuration;
    return pos;
  },
  _bcastItemAt(m, pos) {
    let acc = 0;
    for (let i = 0; i < this._bcastProg(m).length; i++) {
      if (pos < acc + this._bcastProg(m)[i].duration) return { index: i, offset: pos - acc };
      acc += this._bcastProg(m)[i].duration;
    }
    return { index: this._bcastProg(m).length - 1, offset: 0 };
  },
  async _tuneBroadcast(stationIdx) {
    const st = this.manifest.stations[stationIdx];
    let m;
    try { m = await this._fetchBcastManifest(st); }
    catch (e) { console.warn('[DSDARadio] broadcast manifest failed:', e); this.render(); return; }
    const r = this._bcastItemAt(m, this._bcastPos(m));
    // base = the manifest's location, so the program's RELATIVE urls resolve
    // correctly no matter which page (game / station) is playing the show.
    this._bcast = { manifest: m, itemIdx: r.index, base: new URL(st.manifest, location.href) };
    this._stopSeamless();
    await this._playBroadcastItem(r.offset);
  },
  async _playBroadcastItem(offset) {
    const m = this._bcast.manifest;
    const item = this._bcastProg(m)[this._bcast.itemIdx];
    const url = this._bcast.base ? new URL(item.url, this._bcast.base).href : item.url;
    this.audio.loop = false;
    this.audio.src = url;
    this.audio.load();
    const self = this;
    await new Promise((resolve) => {
      const onMeta = () => {
        self.audio.removeEventListener('loadedmetadata', onMeta);
        const o = Math.max(0, Math.min(offset || 0, self.audio.duration - 0.15));
        try { self.audio.currentTime = o; } catch (e) {}
        resolve();
      };
      self.audio.addEventListener('loadedmetadata', onMeta);
      if (self.audio.readyState >= 1) onMeta();   // already have metadata
    });
    await this.audio.play();
    this.playing = true;
    this.render();
  },
  _onEnded() {
    const st = this.manifest && this.manifest.stations[this.station];
    if (this._isBroadcast(st)) this._advanceBroadcast();
    else this.next();
  },
  async _advanceBroadcast() {
    const st = this.manifest && this.manifest.stations[this.station];
    // Re-fetch the station manifest (no-store) at every track boundary so a
    // listener who tuned in before a station update picks up new tracks /
    // totalDuration; on fetch failure keep the old manifest and carry on.
    if (st) {
      try {
        const m = await fetch(st.manifest, { cache: 'no-store' }).then(r => r.json());
        if (m && this._bcastProg(m).length) {
          this._bcastCache[st.manifest] = m;
          this._bcast.manifest = m;
        }
      } catch (e) { /* keep the old manifest */ }
    }
    const m = this._bcast.manifest;
    const r = this._bcastItemAt(m, this._bcastPos(m));
    if (r.index === this._bcast.itemIdx) {
      // Clock is still on this track (manifest duration longer than the real
      // file): advance to the next program item at 0 — keeping r.offset would
      // start the next song near its end (offset is a position in the OLD track).
      r.index = (this._bcast.itemIdx + 1) % this._bcastProg(m).length;
      r.offset = 0;
    }
    this._bcast.itemIdx = r.index;
    if (this.playing) await this._playBroadcastItem(r.offset);
    else this.render();
  },
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    this._applyVolume();
    if (this.els.volSlider && document.activeElement !== this.els.volSlider) {
      this.els.volSlider.value = String(Math.round(this.volume * 100));
    }
    try { localStorage.setItem('dsda_radio_volume', String(this.volume)); } catch (e) {}
  },
};
