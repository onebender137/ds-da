// CHECKMATE sound — wood, stone, glass and voltage on a heavy board. All synthesized, no files. (2026-12-22)
//
// SOUND ONLY: index.html calls these when something happens on the board. The music is DSDA Radio's job.
// Every knock is two things at once: what the piece is made of (the piece set) and what it lands on (the
// board), scaled by how heavy that piece is. Everything melodic sits in D minor, so check, promotion and
// the endings stay in key with each other.
export function createSfx({ getMuted, setMutedStore }) {
  let ctx = null, master, sfx, wet, noiseBuf, muted = getMuted(), piece = 'standard', board = 'classic'; const last = {};
  const hz = m => 440 * Math.pow(2, (m - 69) / 12), rnd = (a, b) => a + Math.random() * (b - a);
  const WT = { P: .30, N: .55, B: .50, R: .72, Q: .88, K: 1 };
  function build(c) {                                                                             // also used by the offline level check
    ctx = c; const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.knee.value = 12; comp.ratio.value = 5; comp.attack.value = .003; comp.release.value = .2; comp.connect(ctx.destination);
    master = ctx.createGain(); master.gain.value = muted ? 0 : 1; master.connect(comp); sfx = ctx.createGain(); sfx.gain.value = .95; sfx.connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 1.5, ctx.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const len = Math.floor(ctx.sampleRate * 1.9), ir = ctx.createBuffer(2, len, ctx.sampleRate); for (let ch = 0; ch < 2; ch++) { const q = ir.getChannelData(ch); let lp = 0; for (let i = 0; i < len; i++) { const t = i / len; lp += ((Math.random() * 2 - 1) - lp) * (.55 - .45 * t); q[i] = lp * Math.pow(1 - t, 3.4); } }
    const cv = ctx.createConvolver(); cv.buffer = ir; wet = ctx.createGain(); wet.gain.value = 1; const wo = ctx.createGain(); wo.gain.value = .60; wet.connect(cv); cv.connect(wo); wo.connect(master);
  }
  function ensure() { if (!ctx) { try { build(new (window.AudioContext || window.webkitAudioContext)()); } catch (e) { ctx = null; return; } } if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {}); }
  // only a tap/key may create the context; everything else plays if it is already there
  const on = () => ctx && !muted;
  const gate = (k, ms) => { const t = performance.now(); if (last[k] && t - last[k] < ms) return false; last[k] = t; return true; };
  function env(o, src) {
    const t = ctx.currentTime + (o.at || 0), a = o.a || .002, g = ctx.createGain(); g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(o.g, t + a); g.gain.exponentialRampToValueAtTime(.0001, t + a + o.dur);
    let n = src; const all = [src, g]; if (o.lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(o.lp, t); if (o.lp1) f.frequency.exponentialRampToValueAtTime(o.lp1, t + a + o.dur); f.Q.value = o.lq || .7; n.connect(f); n = f; all.push(f); }
    n.connect(g); let end = g; if (o.pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, o.pan)); g.connect(p); end = p; all.push(p); }
    end.connect(sfx); if (o.wet) { const w = ctx.createGain(); w.gain.value = o.wet; end.connect(w); w.connect(wet); all.push(w); }
    src.start(t); src.stop(t + a + o.dur + .05); src.onended = () => all.forEach(q => { try { q.disconnect(); } catch (e) {} });
  }
  function tone(o) { if (!on()) return; const s = ctx.createOscillator(), t = ctx.currentTime + (o.at || 0); s.type = o.type || 'sine'; s.frequency.setValueAtTime(o.f0, t); if (o.f1) s.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + (o.sweep || o.dur)); if (o.det) s.detune.value = o.det; env(o, s); }
  function noise(o) { if (!on()) return; const s = ctx.createBufferSource(), t = ctx.currentTime + (o.at || 0), f = ctx.createBiquadFilter(); s.buffer = noiseBuf; s.loop = true; s.loopStart = Math.random(); f.type = o.ft || 'lowpass'; f.frequency.setValueAtTime(o.f0, t); if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t + o.dur); f.Q.value = o.q || .8; s.connect(f); env(o, { connect: n => f.connect(n), disconnect: () => { s.disconnect(); f.disconnect(); }, start: q => s.start(q), stop: q => s.stop(q), set onended(fn) { s.onended = fn; } }); }
  // ---- a struck object: a few inharmonic partials that die at different speeds ----
  const MODES = { wood: [[1, 1, .075], [2.57, .55, .045], [4.2, .30, .026], [6.6, .16, .014]], stone: [[1, .8, .050], [1.83, .6, .040], [3.9, .45, .028], [7.1, .28, .016]], glass: [[1, .8, .42], [2.76, .42, .24], [5.40, .22, .11], [8.9, .10, .05]] };
  const strike = (mat, f, g, o) => { o = o || {}; const j = rnd(.985, 1.015); for (const [r, a, d] of MODES[mat]) if (f * r < 15000) tone({ f0: f * r * j, dur: d * (o.len || 1), g: g * a, at: o.at, pan: o.pan, wet: o.wet === undefined ? .16 : o.wet }); };
  const thump = (f, g, dur, at) => { tone({ f0: f, f1: f * .42, dur, g, at, wet: .12 }); };
  function knock(type, k, at, pan) {
    const w = WT[type] || .5, g = .26 * (.65 + .6 * w) * k;
    // the piece
    if (piece === 'crystal') strike('glass', 1500 - 700 * w, g * .75, { at, pan, len: .55 + .5 * w, wet: .4 });
    else if (piece === 'block') { strike('stone', 720 - 330 * w, g * .9, { at, pan }); noise({ ft: 'bandpass', f0: 2600, q: .9, dur: .02, g: g * .8, at, pan }); }
    else if (piece === 'neon') { tone({ type: 'triangle', f0: 880 - 420 * w, f1: 440 - 210 * w, dur: .09, g: g * 1.15, at, pan, wet: .35 }); tone({ type: 'square', f0: 2200 - 900 * w, f1: 700, dur: .025, g: g * .20, at, pan, lp: 5000 }); noise({ ft: 'bandpass', f0: 5200, q: 3, dur: .03, g: g * .4, at, pan }); }
    else { strike('wood', 640 - 270 * w, g, { at, pan }); noise({ ft: 'bandpass', f0: 1900, q: 1, dur: .012, g: g * .9, at, pan }); }
    // what it lands on
    if (board === 'classic') { strike('wood', 205 - 45 * w, g * .65, { at, pan, len: 1.5 }); } else if (board === 'marble') { strike('stone', 330 - 60 * w, g * .45, { at, pan, len: 1.3, wet: .5 }); } else if (board === 'aurora') { strike('glass', 620 - 160 * w, g * .16, { at, pan, len: .8, wet: .6 }); } else { strike('glass', 310 - 60 * w, g * .22, { at, pan, len: .5, wet: .5 }); }
    thump(150 - 55 * w, g * (.5 + .9 * w), .08 + .08 * w, at);
  }
  const bell = (m, g, dur, at, pan, w) => { const f = hz(m); tone({ f0: f, dur, g, at, pan, a: .004, wet: w === undefined ? .6 : w }); tone({ f0: f * 2.0, dur: dur * .6, g: g * .35, at, pan, wet: .5 }); tone({ f0: f * 3.01, dur: dur * .35, g: g * .22, at, pan, wet: .4 }); tone({ f0: f * 5.43, dur: dur * .12, g: g * .20, at, pan }); };
  const brass = (ms, g, dur, at, lp) => ms.forEach((m, i) => [-6, 6].forEach(d => tone({ type: 'sawtooth', f0: hz(m), dur, a: .025, g, det: d, at, lp: lp || 1500, lp1: 380, pan: (i - ms.length / 2) * .22, wet: .5 })));
  const drum = (g, at, f) => { tone({ f0: f || 92, f1: (f || 92) * .52, dur: .75, sweep: .22, g, at, wet: .45 }); noise({ f0: 480, f1: 90, dur: .16, g: g * .5, at, wet: .3 }); };
  function setMuted(m) { muted = m; setMutedStore(m); if (ctx && master) master.gain.setTargetAtTime(m ? 0 : 1, ctx.currentTime, .03); }
  const panOf = p => p ? Math.max(-.6, Math.min(.6, p)) : 0;
  return {
    ensure, build, setMuted, get muted() { return muted; },
    material(p, b) { piece = p || piece; board = b || board; },
    // hands on pieces
    lift(type, pan) { if (!gate('lift', 30)) return; const w = WT[type] || .5; noise({ ft: 'bandpass', f0: 900, f1: 2600, q: 1.1, dur: .055, g: .040, pan: panOf(pan) }); if (piece === 'crystal') strike('glass', 1900 - 700 * w, .022, { pan: panOf(pan), len: .4 }); else if (piece === 'neon') tone({ type: 'triangle', f0: 420, f1: 840, dur: .06, g: .05, pan: panOf(pan), wet: .2 }); else strike(piece === 'block' ? 'stone' : 'wood', 980 - 300 * w, .045, { pan: panOf(pan) }); },
    put(type, pan) { noise({ ft: 'bandpass', f0: 1500, f1: 700, q: 1, dur: .04, g: .025, pan: panOf(pan) }); knock(type, .32, 0, panOf(pan)); },
    whoosh(k, dur) { noise({ ft: 'bandpass', f0: 420, f1: 1500 + 700 * k, q: 1.1, dur: dur || .22, a: .05, g: .028 + .035 * k, wet: .15 }); },
    land(type, pan) { knock(type, 1, 0, panOf(pan)); },
    capture(type, victim, pan) {
      const w = WT[type] || .5, v = WT[victim] || .4, p = panOf(pan); knock(type, 1.35, 0, p); thump(120 - 30 * v, .30 + .22 * v, .20 + .16 * v, 0); noise({ ft: 'highpass', f0: 1700, dur: .05, g: .10, pan: p }); noise({ f0: 3800, f1: 300, dur: .26 + .22 * v, g: .11 + .07 * v, pan: p, wet: .35 });
      const mat = piece === 'crystal' || piece === 'neon' ? 'glass' : piece === 'block' ? 'stone' : 'wood', n = Math.round(9 + 11 * v);                 // the pieces of the piece
      for (let i = 0; i < n; i++) { const at = .015 + Math.pow(Math.random(), 1.6) * (.45 + .3 * v); strike(mat, rnd(600, 2600) * (mat === 'wood' ? .7 : 1.1), rnd(.015, .055) * (1 - at) * (mat === 'glass' ? .8 : 1), { at, pan: Math.max(-1, Math.min(1, p + rnd(-.5, .5))), len: mat === 'glass' ? .35 : .7 }); }
      if (piece === 'neon') { tone({ type: 'sawtooth', f0: 1400, f1: 60, dur: .34, g: .10, lp: 3200, lp1: 300, pan: p, wet: .3 }); } if (victim === 'Q') { drum(.34, .02, 80); brass([38, 45, 50], .020, .7, .03, 1200); }
    },
    castle() { knock('K', 1, 0, 0); knock('R', 1.2, .13, 0); thump(80, .30, .25, .13); },
    check() { drum(.26, .02, 98); bell(62, .13, 1.0, .02, -.2); bell(68, .10, .9, .02, .2); brass([50, 56], .022, .45, .02, 1700); },                                     // tritone: something is wrong
    promote() { [62, 65, 69, 74, 77, 81, 86].forEach((m, i) => bell(m, .07, .9, i * .055, -.6 + i * .2, .8)); noise({ ft: 'bandpass', f0: 500, f1: 6000, q: 1.4, dur: .5, a: .1, g: .06, wet: .5 }); brass([50, 57, 62, 66], .022, 1.1, .38, 2400); drum(.24, .38, 80); },
    deny() { if (!gate('deny', 120)) return; tone({ type: 'triangle', f0: 156, f1: 124, dur: .07, g: .14, lp: 700 }); tone({ type: 'triangle', f0: 124, f1: 96, dur: .09, g: .14, lp: 600, at: .085 }); },
    // the king goes over: a creak, the fall, and a wobble as it settles
    topple() { noise({ ft: 'bandpass', f0: 240, f1: 760, q: 6, dur: .42, a: .12, g: .10, wet: .3 }); knock('K', 1.05, .62, 0); thump(74, .34, .5, .62); [.86, 1.02, 1.13, 1.20, 1.25].forEach((t, i) => knock('K', .55 - i * .10, t, (i % 2 ? .15 : -.15))); },
    mate(won) { drum(.42, 0, 74); drum(.30, .16, 74); if (won) brass([38, 50, 57, 62, 66], .024, 1.5, .02, 2600); else brass([38, 45, 50, 53, 56], .024, 1.7, .02, 1100); },
    win() { [[62, 0], [66, .12], [69, .24], [74, .36], [78, .50], [81, .64], [86, .80]].forEach(([m, t], i) => bell(m, .10, 1.1, t, -.5 + i * .17, .8)); brass([50, 57, 62, 66, 69], .026, 1.8, .80, 3000); drum(.30, .80, 74); },
    lose() { [[65, 0], [62, .26], [57, .52], [50, .82]].forEach(([m, t]) => { bell(m, .10, 1.3, t, 0, .8); }); brass([38, 45, 50, 53], .022, 2.0, .82, 850); drum(.26, .82, 64); },
    draw() { bell(62, .09, 1.2, 0, -.2); bell(69, .09, 1.2, .2, .2); brass([50, 57], .016, 1.2, .2, 1000); },
    // the board is set: pieces go down in a wave
    deal(n) { for (let i = 0; i < n; i++) knock(i < n / 2 ? 'P' : 'BNRQKRNB'[i % 8], rnd(.22, .42), .30 + i * .034, -.5 + (i % 8) / 7); drum(.20, .30 + n * .034, 82); bell(62, .06, 1.0, .30 + n * .034); bell(69, .05, 1.0, .34 + n * .034); },
    tick(hot) { strike('wood', hot ? 1500 : 1050, hot ? .10 : .055, { wet: .1 }); if (hot) thump(110, .16, .09, 0); },
    unlock() { [74, 78, 81, 86].forEach((m, i) => bell(m, .08, .8, i * .07, 0, .8)); },
    ui() { strike('wood', 1250, .10, { wet: .08 }); noise({ ft: 'highpass', f0: 4200, dur: .010, g: .03 }); },
    party() { noise({ f0: 1800, f1: 160, dur: .5, g: .13, wet: .6, pan: rnd(-.6, .6) }); for (let i = 0; i < 6; i++) noise({ ft: 'highpass', f0: 5000, dur: .015, g: rnd(.02, .06), at: .12 + Math.random() * .4, pan: rnd(-.8, .8) }); },
  };
}
