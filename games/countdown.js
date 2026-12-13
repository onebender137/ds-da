/* countdown.js — DSDACountdown: the shared 3-2-1 resume countdown.
 *
 * Bender's rule (Dec 13): every cabinet pauses the same way — freeze, 3-2-1,
 * then play — so pausing can't be used for an advantage. Slipstream's resumeCd
 * proved the pattern: the sim stays frozen while the countdown runs and only
 * starts ticking when the last light turns, so a pause never adds ticks and
 * challenge replays stay valid.
 *
 * The cabinet freezes its own sim, hides its pause card, then calls
 *   DSDACountdown.start({ onDone })
 * The helper renders 3-2-1 on REAL time (rAF — not the cabinet's clock, which
 * is clamped/flushed around pauses) in a DOM overlay with a small blip per
 * light, and calls onDone when the last light turns. The cabinet's onDone does
 * the actual state flip, so the sim resumes exactly one frame later.
 * stop() cancels (re-pause mid-count) — the cabinet re-shows its pause card.
 * While the count is active, a hidden tab or a blurred window cancels it on
 * its own via opts.onCancel (the cabinet re-shows the pause card the same way
 * as a manual cancel), so a player can't come back to an already-running sim
 * with no pause card — rAF is frozen while the tab is hidden, and a t0-based
 * count would otherwise fire onDone on the first frame back.
 * The radio is untouched: this overlay is display + blips only. */
window.DSDACountdown = (function () {
  let el = null, numEl = null, raf = 0, active = false;
  let t0 = 0, secs = 3, last = 4, onDone = null, onTick = null, onCancel = null, actx = null;

  function beep(f) {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'square'; o.frequency.value = f;
      g.gain.setValueAtTime(0.05, actx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.12);
      o.connect(g); g.connect(actx.destination);
      o.start(); o.stop(actx.currentTime + 0.13);
    } catch (e) {}
  }
  function ensure() {
    if (el) return;
    el = document.createElement('div');
    el.id = 'dsda-countdown';
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = 'position:fixed;inset:0;z-index:2147482500;display:none;align-items:center;justify-content:center;pointer-events:none;';
    numEl = document.createElement('div');
    numEl.style.cssText = 'font:800 96px/1 "Segoe UI",system-ui,sans-serif;color:#fff;text-shadow:0 0 24px rgba(201,162,39,.9),0 4px 18px rgba(0,0,0,.6);opacity:0;';
    el.appendChild(numEl);
    document.body.appendChild(el);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('blur', onBlur);
    if (!document.getElementById('dsda-cd-css')) {
      const st = document.createElement('style'); st.id = 'dsda-cd-css';
      st.textContent = '@keyframes dsda-cd-pop{0%{transform:scale(1.6);opacity:0}18%{transform:scale(1);opacity:1}80%{opacity:1}100%{opacity:.15}}';
      document.head.appendChild(st);
    }
  }
  function pop(n) {
    numEl.textContent = n;
    numEl.style.animation = 'none';
    void numEl.offsetWidth;      // restart the pop on every light
    numEl.style.animation = 'dsda-cd-pop .95s ease-out';
  }
  function hide() { if (el) el.style.display = 'none'; }
  function cancel() {
    if (!active) return;
    active = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    const c = onCancel; onDone = null; onTick = null; onCancel = null;
    hide();
    if (c) c();
  }
  function onVis() { if (active && document.hidden) cancel(); }
  function onBlur() { if (active) cancel(); }
  function frame(ts) {
    if (!active) return;
    const left = secs - (ts - t0) / 1000;
    if (left <= 0) {
      active = false; hide();
      const d = onDone; onDone = null;
      if (d) d();
      return;
    }
    const n = Math.ceil(left);
    if (n !== last && n >= 1 && n <= 3) { last = n; pop(n); beep(392 + (3 - n) * 130); if (onTick) onTick(n); }
    raf = requestAnimationFrame(frame);
  }
  return {
    start(opts) {
      opts = opts || {};
      this.stop();
      ensure();
      secs = opts.seconds || 3; onDone = opts.onDone || null; onTick = opts.onTick || null; onCancel = opts.onCancel || null;
      el.style.display = 'flex';
      active = true; last = 4; t0 = performance.now();
      raf = requestAnimationFrame(frame);
    },
    stop() {
      active = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      onDone = null;
      hide();
    },
    get active() { return active; }
  };
})();
