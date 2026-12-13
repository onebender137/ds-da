/* DSDA Arcade — shared graphics quality (games/gfx.js)
 *
 * RENDER ONLY. Nothing here may touch game logic, the sim, timing or input.
 * Replay-gated cabinets (TappyCat, DropBlock) keep their gameplay in sim.js;
 * this file only decides how many pixels and how much shadow work a frame costs.
 *
 * One setting for the whole arcade, remembered per device: localStorage 'dsda:gfx'
 *   'auto' (default) — desktop: full quality; phone/touch: 1.5x resolution,
 *                      no MSAA, hard shadows. Watches frame times and steps
 *                      down to LOW if the device still can't keep up (and
 *                      remembers that per cabinet, so the next visit starts low).
 *   'high'           — 2x resolution, MSAA, soft shadows, everywhere.
 *   'low'            — 1x resolution, no MSAA, no shadows.
 *
 * Usage in a cabinet (load BEFORE the game script that creates the renderer):
 *   const G = DSDAGfx.profile('tappycat');
 *   new THREE.WebGLRenderer({ antialias: G.antialias, ... });
 *   renderer.setPixelRatio(G.pixelRatio);
 *   renderer.shadowMap.enabled = G.shadows !== 'off';
 *   renderer.shadowMap.type = G.shadows === 'soft' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
 *   DSDAGfx.watch({ game: 'tappycat', onLow: () => { ...drop pixel ratio / shadows... } });
 *   // each frame:  DSDAGfx.frame();
 *   DSDAGfx.button(el)  — wires a button that cycles AUTO → HIGH → LOW.
 *
 * Antialias can only be chosen when the renderer is created, so an AA change
 * applies on the next page load; pixel ratio and shadows apply immediately.
 *
 * v2 (Nov 30 2026) — weak-GPU + crash protection, arcade-wide:
 *   - Probes the GPU once per device (cached in 'dsda:gfx:gpu'). PowerVR /
 *     Imagination chips (Pixel 10's Tensor G5 and others; the renderer string
 *     also shows up as "IMG", "B-Series", "D-Series", "DXT-…") go to LOW on AUTO.
 *     Their WebGL driver falls over under 1.5–2x render targets, and when it
 *     does, Chromium-based browsers (Chrome, Brave, BSV Browser) block WebGL
 *     for the WHOLE ds-da.ca domain, so every cabinet then fails with
 *     "Error creating WebGL context".
 *   - A lost WebGL context while the page is visible, or a failed WebGL
 *     context creation, sets the sticky flag 'dsda:gfx:autolow:all' → LOW
 *     everywhere from then on (and resets a manual HIGH back to AUTO).
 *   - When the device is on LOW (weak GPU, crash flag, or a manual LOW),
 *     window.devicePixelRatio is pinned to 1 BEFORE the game scripts run, so
 *     cabinets that never wired DSDAGfx.profile() — the ones that hardcode
 *     Math.min(devicePixelRatio, 2) — still render at 1x. That's why every
 *     cabinet loads this file in <head>.
 *   - If WebGL can't be created at all, cabinets get a plain-language
 *     "3D is paused, close and reopen your browser" overlay instead of a raw
 *     BOOT ERROR. The arcade hall skips it (it falls back to the grid).
 */
(function () {
  'use strict';
  var KEY = 'dsda:gfx';
  var ORDER = ['auto', 'high', 'low'];

  function store(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; }
    return null;
  }

  var dpr = Math.max(1, window.devicePixelRatio || 1);   // the REAL ratio, read before any pin below
  var touch = false;
  try { touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window; } catch (e) {}
  var mobileUA = /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent || '');
  var isMobile = touch || mobileUA;

  function pref() {
    var v = store(KEY);
    return ORDER.indexOf(v) >= 0 ? v : 'auto';
  }

  function autoLowKey(game) { return KEY + ':autolow:' + (game || 'all'); }

  // ---- GPU probe (once per device) ----
  var GPU_KEY = KEY + ':gpu';
  var WEAK_GPU = /PowerVR|Imagination|\bIMG\b|\b[BD]-Series\b|\bDXT-\d/i;
  var origGetContext = (window.HTMLCanvasElement && HTMLCanvasElement.prototype.getContext) || null;
  var glBlockedAtProbe = false;

  function probeGpu() {
    var cached = store(GPU_KEY);
    if (cached !== null) return cached;
    if (!origGetContext) return '';
    var r = '';
    try {
      var c = document.createElement('canvas'); c.width = c.height = 1;
      var gl = origGetContext.call(c, 'webgl') || origGetContext.call(c, 'experimental-webgl');
      if (!gl) { glBlockedAtProbe = true; return ''; }   // blocked/unavailable right now — don't cache
      var ext = gl.getExtension('WEBGL_debug_renderer_info');
      r = String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
      var lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();   // detached canvas: no event reaches window
    } catch (e) {}
    store(GPU_KEY, r || '?');
    return r;
  }
  var gpu = probeGpu();
  var weakGpu = WEAK_GPU.test(gpu);

  // ---- crash flag ----
  function crashed() { return store(autoLowKey()) === '1'; }
  function markCrash() {
    if (crashed()) return;
    store(autoLowKey(), '1');
    if (pref() === 'high') store(KEY, null);   // a manual HIGH that crashed the GPU goes back to AUTO
    try { if (typeof gtag === 'function') gtag('event', 'gfx_crash', { gpu: gpu || '?', path: location.pathname }); } catch (e) {}
  }
  if (glBlockedAtProbe) markCrash();

  // The effective tier: 'high' | 'mid' | 'low'.
  function tier(game) {
    var p = pref();
    if (p === 'high') return 'high';
    if (p === 'low') return 'low';
    if (weakGpu || crashed() || store(autoLowKey(game)) === '1') return 'low';
    return isMobile ? 'mid' : 'high';
  }

  function reason() {
    var p = pref();
    if (p !== 'auto') return 'manual';
    if (weakGpu) return 'gpu';
    if (crashed()) return 'crash';
    return 'auto';
  }

  // ---- pin devicePixelRatio to 1 on LOW devices (covers un-wired cabinets) ----
  var pinned = false;
  if (tier() === 'low' && dpr > 1) {
    try {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: function () { return 1; } });
      pinned = true;
    } catch (e) {}
  }

  // ---- watch for GPU trouble ----
  var leaving = false, glOk = false, failTimer = 0, glFailed = false;
  window.addEventListener('pagehide', function () { leaving = true; });
  window.addEventListener('webglcontextlost', function () {
    // Capture phase on window sees every in-page canvas. Backgrounded tabs and
    // page unloads lose contexts legitimately — only a visible loss counts.
    if (!leaving && document.visibilityState === 'visible') markCrash();
  }, true);

  var isHall = /\/games\/(index\.html)?$/.test(location.pathname);
  if (origGetContext) {
    HTMLCanvasElement.prototype.getContext = function (type) {
      var ctx = origGetContext.apply(this, arguments);
      if (/^(webgl2?|experimental-webgl)$/.test(type)) {
        if (ctx) glOk = true;
        else if (!failTimer) {
          // Some engines try webgl2 then fall back to webgl — wait a beat and
          // only call it a failure if nothing on the page got a context.
          failTimer = setTimeout(function () { if (!glOk) onGlFail(); }, 1200);
        }
      }
      return ctx;
    };
  }

  function onGlFail() {
    markCrash();
    if (isHall) return;   // the hall falls back to the grid on its own
    glFailed = true;
    showPaused();
  }

  function showPaused() {
    if (!document.body) { document.addEventListener('DOMContentLoaded', showPaused); return; }
    if (document.getElementById('dsda-gl-paused')) return;
    // Wording by device: phone fix-up only on touch/mobile, plain fix-up on desktop.
    var why = isMobile
      ? 'Your browser has switched off 3D for this site. That usually happens after a graphics crash on this phone.'
      : 'Your browser has switched off 3D for this site. That usually happens after a graphics crash, or when hardware acceleration is turned off.';
    var fix = isMobile
      ? '<b>To fix it:</b> close your browser completely (swipe it away in recent apps), then open it again. We’ve set this device to low graphics so it shouldn’t happen again.'
      : '<b>To fix it:</b> close the tab and open it again — and if it keeps happening, check that hardware acceleration is on in your browser settings. We’ve set this device to low graphics so it shouldn’t happen again.';
    var o = document.createElement('div');
    o.id = 'dsda-gl-paused';
    o.setAttribute('role', 'alertdialog');
    o.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(5,10,20,.92);font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#e8eef8';
    o.innerHTML =
      '<div style="max-width:380px;background:#0f1f38;border:1px solid #2a4370;border-radius:16px;padding:22px 20px;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.5)">' +
        '<div style="font-size:34px;line-height:1;margin-bottom:8px">🕹️</div>' +
        '<div style="font-weight:800;font-size:19px;color:#ffd23f;margin-bottom:8px">3D graphics are paused</div>' +
        '<p style="margin:0 0 10px">' + why + '</p>' +
        '<p style="margin:0 0 16px">' + fix + '</p>' +
        '<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">' +
          '<button type="button" data-a="retry" style="font:inherit;font-weight:700;border:0;border-radius:10px;padding:10px 18px;background:#ffd23f;color:#0a1628;cursor:pointer">Try again</button>' +
          '<button type="button" data-a="hall" style="font:inherit;font-weight:700;border:1px solid #2a4370;border-radius:10px;padding:10px 18px;background:transparent;color:#e8eef8;cursor:pointer">Back to arcade</button>' +
        '</div>' +
      '</div>';
    o.addEventListener('click', function (e) {
      var a = e.target && e.target.getAttribute && e.target.getAttribute('data-a');
      if (a === 'retry') location.reload();
      else if (a === 'hall') location.href = '/games/';
    });
    document.body.appendChild(o);
  }

  function profile(game) {
    var t = tier(game);
    if (t === 'high') return { mode: pref(), tier: t, pixelRatio: Math.min(dpr, 2), antialias: true, shadows: 'soft', shadowMapSize: 1024 };
    if (t === 'mid') return { mode: pref(), tier: t, pixelRatio: Math.min(dpr, 1.5), antialias: false, shadows: 'hard', shadowMapSize: 1024 };
    return { mode: pref(), tier: t, pixelRatio: 1, antialias: false, shadows: 'off', shadowMapSize: 512 };
  }

  // ---- Auto step-down: average real frame interval over a window of play ----
  var W = { game: null, onLow: null, armed: false, last: 0, acc: 0, n: 0, skip: 90, done: false };
  var SLOW_MS = 31;          // ~32 fps average or worse → too slow (same bar as Angry Nerds)
  var WINDOW = 180;          // ~3 s at 60 fps

  function watch(opts) {
    W.game = opts && opts.game; W.onLow = opts && opts.onLow;
    W.armed = pref() === 'auto' && tier(W.game) !== 'low';
    W.last = 0; W.acc = 0; W.n = 0; W.skip = 90; W.done = false;
  }

  function frame() {
    if (!W.armed || W.done) return;
    var now = performance.now();
    if (document.hidden) { W.last = 0; return; }
    if (W.last) {
      var dt = now - W.last;
      if (W.skip > 0) W.skip--;                       // let shaders compile / world warm up
      else if (dt < 250) {                            // ignore hitches + tab switches
        W.acc += dt; W.n++;
        if (W.n >= WINDOW) {
          if (W.acc / W.n > SLOW_MS) {
            store(autoLowKey(W.game), '1');
            W.done = true;
            try { if (W.onLow) W.onLow(profile(W.game)); } catch (e) {}
          } else { W.acc = 0; W.n = 0; }            // fine for now — keep watching
        }
      }
    }
    W.last = now;
  }

  function set(mode) {
    if (ORDER.indexOf(mode) < 0) mode = 'auto';
    store(KEY, mode);
    if (mode !== 'low') { // a manual choice clears any remembered auto step-down
      try { for (var i = localStorage.length - 1; i >= 0; i--) { var k = localStorage.key(i); if (k && k.indexOf(KEY + ':autolow:') === 0) localStorage.removeItem(k); } } catch (e) {}
    }
    for (var j = 0; j < listeners.length; j++) { try { listeners[j](profile(W.game), mode); } catch (e) {} }
  }

  var listeners = [];
  function onChange(fn) { listeners.push(fn); }

  function label(game) {
    var p = pref(), t = tier(game);
    if (p === 'auto') return 'GFX: AUTO' + (t === 'low' ? ' (LOW)' : '');   // weak GPU / crash / slow-frame step-down
    return 'GFX: ' + p.toUpperCase();
  }

  function button(el, game) {
    if (!el) return;
    var paint = function () { el.textContent = label(game); };
    paint();
    el.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      var i = ORDER.indexOf(pref());
      set(ORDER[(i + 1) % ORDER.length]);
      paint();
    });
    onChange(paint);
  }

  window.DSDAGfx = { profile: profile, watch: watch, frame: frame, set: set, pref: pref, onChange: onChange, button: button, label: label, isMobile: isMobile,
                     gpu: gpu, weakGpu: weakGpu, reason: reason, pinnedDpr: pinned, realDpr: dpr, glFailed: function () { return glFailed; } };
})();
