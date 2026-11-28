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
 */
(function () {
  'use strict';
  var KEY = 'dsda:gfx';
  var ORDER = ['auto', 'high', 'low'];

  function store(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { return null; }
    return null;
  }

  var dpr = Math.max(1, window.devicePixelRatio || 1);
  var touch = false;
  try { touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window; } catch (e) {}
  var mobileUA = /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent || '');
  var isMobile = touch || mobileUA;

  function pref() {
    var v = store(KEY);
    return ORDER.indexOf(v) >= 0 ? v : 'auto';
  }

  function autoLowKey(game) { return KEY + ':autolow:' + (game || 'all'); }

  // The effective tier: 'high' | 'mid' | 'low'.
  function tier(game) {
    var p = pref();
    if (p === 'high') return 'high';
    if (p === 'low') return 'low';
    if (store(autoLowKey(game)) === '1') return 'low';
    return isMobile ? 'mid' : 'high';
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
    if (p === 'auto') return 'GFX: AUTO' + (t === 'low' ? ' (LOW)' : '');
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

  window.DSDAGfx = { profile: profile, watch: watch, frame: frame, set: set, pref: pref, onChange: onChange, button: button, label: label, isMobile: isMobile };
})();
