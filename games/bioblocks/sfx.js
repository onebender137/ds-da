// BioBlocks sound — a wet lab made of glass, liquid and high voltage. All synthesized, no files. (2026-12-21)
//
// SOUND ONLY: index.html calls these after the sim has stepped. The music is DSDA Radio's job; this file
// never touches it. Everything melodic sits in A minor pentatonic, so clears and combos stay in key with
// each other, and each element rings its own note when it lands.
export function createSfx({ getMuted, setMutedStore }) {
  let ctx = null, sfx, master, noiseBuf, wet, muted = getMuted(), beatAt = 0; const last = {};
  const hz = m => 440 * Math.pow(2, (m - 69) / 12), PENT = [0, 3, 5, 7, 10], rnd = (a, b) => a + Math.random() * (b - a);
  const NOTE = { I: 76, O: 72, T: 69, S: 74, Z: 67, J: 64, L: 62, G: 45 };                       // what each element rings when it lands
  const deg = i => PENT[((i % 5) + 5) % 5] + 12 * Math.floor(i / 5);
  function build(c) {                                                                             // also used by the offline level check
    ctx = c; const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -15; comp.knee.value = 14; comp.ratio.value = 5; comp.attack.value = .003; comp.release.value = .18; comp.connect(ctx.destination);
    master = ctx.createGain(); master.gain.value = muted ? 0 : 1; master.connect(comp); sfx = ctx.createGain(); sfx.gain.value = .9; sfx.connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 1.5, ctx.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    // the room: a big steel vessel (short, bright, metallic tail)
    const len = Math.floor(ctx.sampleRate * 1.5), ir = ctx.createBuffer(2, len, ctx.sampleRate); for (let ch = 0; ch < 2; ch++) { const q = ir.getChannelData(ch); let lp = 0; for (let i = 0; i < len; i++) { const t = i / len; lp += ((Math.random() * 2 - 1) - lp) * (.75 - .6 * t); q[i] = lp * Math.pow(1 - t, 3.2); } }
    const cv = ctx.createConvolver(); cv.buffer = ir; wet = ctx.createGain(); wet.gain.value = 1; const wo = ctx.createGain(); wo.gain.value = .55; wet.connect(cv); cv.connect(wo); wo.connect(master);
  }
  function ensure() { if (!ctx) { try { build(new (window.AudioContext || window.webkitAudioContext)()); } catch (e) { ctx = null; return; } } if (ctx.state === 'suspended' && ctx.resume) ctx.resume().catch(() => {}); }
  const on = () => ctx && !muted;
  const gate = (k, ms) => { const t = performance.now(); if (last[k] && t - last[k] < ms) return false; last[k] = t; return true; };
  // o: at, a(ttack), dur, g(ain), pan, wet, lp / f0>f1
  function env(o, src) {
    const t = ctx.currentTime + (o.at || 0), a = o.a || .003, g = ctx.createGain(); g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(o.g, t + a); g.gain.exponentialRampToValueAtTime(.0001, t + a + o.dur);
    let n = src; const all = [src, g]; if (o.lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(o.lp, t); if (o.lp1) f.frequency.exponentialRampToValueAtTime(o.lp1, t + a + o.dur); f.Q.value = o.lq || .7; n.connect(f); n = f; all.push(f); }
    n.connect(g); let end = g; if (o.pan && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, o.pan)); g.connect(p); end = p; all.push(p); }
    end.connect(sfx); if (o.wet) { const w = ctx.createGain(); w.gain.value = o.wet; end.connect(w); w.connect(wet); all.push(w); }
    src.start(t); src.stop(t + a + o.dur + .05); src.onended = () => all.forEach(q => { try { q.disconnect(); } catch (e) {} });
  }
  function tone(o) { if (!on()) return; const s = ctx.createOscillator(), t = ctx.currentTime + (o.at || 0); s.type = o.type || 'sine'; s.frequency.setValueAtTime(o.f0, t); if (o.f1) s.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + (o.sweep || o.dur)); if (o.det) s.detune.value = o.det; env(o, s); }
  function noise(o) { if (!on()) return; const s = ctx.createBufferSource(), t = ctx.currentTime + (o.at || 0), f = ctx.createBiquadFilter(); s.buffer = noiseBuf; s.loop = true; s.loopStart = Math.random(); f.type = o.ft || 'lowpass'; f.frequency.setValueAtTime(o.f0, t); if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t + o.dur); f.Q.value = o.q || .8; s.connect(f); const w = { connect: n => f.connect(n), disconnect: () => { s.disconnect(); f.disconnect(); }, start: q => s.start(q), stop: q => s.stop(q), set onended(fn) { s.onended = fn; } }; env(o, w); }
  // ---- the four materials ----
  const bubble = (f, g, at, pan, dur) => tone({ f0: f, f1: f * rnd(1.7, 2.4), dur: dur || rnd(.045, .09), g, at, pan, a: .004, wet: .25 });                                  // liquid
  const glass = (f, g, dur, at, pan, w) => { tone({ f0: f, dur, g, at, pan, wet: w === undefined ? .35 : w }); tone({ f0: f * 2.76, dur: dur * .45, g: g * .38, at, pan, wet: .3 }); tone({ f0: f * 5.4, dur: dur * .16, g: g * .22, at, pan }); };   // struck glass
  const thud = (f, g, dur, at) => { tone({ f0: f, f1: f * .28, dur, g, at }); noise({ f0: 700, f1: 120, dur: dur * .5, g: g * .5, at }); };                                   // weight
  const zap = (g, dur, at, f) => { for (let i = 0; i < Math.ceil(dur / .028); i++) noise({ ft: 'bandpass', f0: rnd(1800, 6500), q: 3, dur: rnd(.012, .03), g: g * rnd(.35, 1) * (1 - i * .028 / dur * .7), at: (at || 0) + i * .028, pan: rnd(-.5, .5), wet: .2 }); tone({ type: 'sawtooth', f0: f || 95, f1: (f || 95) * .8, dur, g: g * .35, at, lp: 1500 }); };   // high voltage
  const fizz = (n, g, over, at, lo, hi) => { for (let i = 0; i < n; i++) bubble(rnd(lo || 420, hi || 1700), g * rnd(.4, 1), (at || 0) + Math.random() * over, rnd(-.6, .6)); };
  function setMuted(m) { muted = m; setMutedStore(m); if (ctx && master) master.gain.setTargetAtTime(m ? 0 : 1, ctx.currentTime, .03); }
  return {
    ensure, build, setMuted, get muted() { return muted; },
    startMusic() {}, duck() {}, setIntensity() {},                                                  // DSDA Radio is the music (2026-12-03)
    move(pan) { if (!gate('mv', 40)) return; tone({ f0: 1500, f1: 1150, dur: .022, g: .035, pan }); noise({ ft: 'highpass', f0: 5200, dur: .014, g: .022, pan }); },
    rotate(cw, pan) { bubble(cw ? 360 : 470, .085, 0, pan, .07); noise({ ft: 'bandpass', f0: cw ? 700 : 1700, f1: cw ? 1900 : 700, q: 1.6, dur: .07, g: .035, pan }); },
    soft() { if (gate('sf', 55)) bubble(210, .035, 0, 0, .03); },
    hard(rows, pan) { const k = Math.min(1, (rows || 0) / 16); noise({ ft: 'bandpass', f0: 2600, f1: 500, q: 1, dur: .07, g: .05 + .05 * k, pan }); thud(170 + 30 * k, .26 + .10 * k, .15 + .05 * k, .012); fizz(3 + Math.round(4 * k), .055, .13, .03, 300, 1000); },
    lock(type, pan) { const f = hz(NOTE[type] || 69); glass(f, .085, .22, 0, pan); glass(f * 1.5, .03, .14, .018, pan); tone({ f0: 120, f1: 70, dur: .06, g: .10 }); if (Math.random() < .6) bubble(rnd(400, 800), .03, .05, pan); },
    hold() { noise({ ft: 'bandpass', f0: 380, f1: 2100, dur: .13, g: .075, q: 2.2, wet: .3 }); bubble(300, .07, .02); bubble(520, .06, .075); },
    deny() { tone({ type: 'triangle', f0: 150, f1: 120, dur: .07, g: .13, lp: 700 }); tone({ type: 'triangle', f0: 120, f1: 92, dur: .09, g: .13, lp: 600, at: .09 }); },
    spawn() { bubble(620, .022, 0, 0, .04); },
    clear(n, combo) {
      const c = Math.min(10, Math.max(0, combo || 0)); zap(.10 + .03 * n, .10 + .05 * n, 0, 80 + 10 * n);
      for (let i = 0; i < n + 3; i++) glass(hz(69 + deg(i + c)), .055, .34, .07 + i * .05, -.4 + .8 * i / (n + 2), .6);          // climbs with lines, starts higher with combo
      fizz(6 + n * 5, .055, .34, .09); thud(110, .13 + .04 * n, .22 + .06 * n, .08);
      if (n === 4) {
        tone({ type: 'sawtooth', f0: 110, f1: 1760, dur: .34, g: .055, lp: 2600, wet: .5 }); thud(78, .25, .75, .30); noise({ f0: 7000, f1: 300, dur: 1.0, g: .08, at: .30, wet: .7 });
        [45, 57, 64, 69, 72, 76, 81].forEach((m, i) => [-7, 7].forEach(d => tone({ type: 'sawtooth', f0: hz(m), dur: 1.25, a: .03, g: .019, lp: 3400, lp1: 500, det: d, at: .31, pan: (i - 3) / 5, wet: .6 })));
        for (let i = 0; i < 9; i++) glass(hz(81 + deg(i)), .035, .5, .42 + i * .055, rnd(-.8, .8), .8);
      }
    },
    perfect() { [69, 72, 76, 79, 81, 84, 88, 93].forEach((m, i) => glass(hz(m), .06, .8, i * .07, -.7 + i * .2, .9)); fizz(26, .045, .9, .1, 700, 2600); tone({ f0: 55, dur: 1.2, g: .22, a: .05 }); },
    levelup() { fizz(16, .06, .45, 0, 260, 900); noise({ ft: 'bandpass', f0: 300, f1: 3200, q: 1.2, dur: .5, g: .07, a: .1, wet: .4 }); [57, 64, 69, 72, 76].forEach((m, i) => tone({ type: 'triangle', f0: hz(m), dur: .55, a: .01, g: .075, at: .12 + i * .06, wet: .6 })); glass(hz(88), .06, .9, .46, 0, .9); },
    garbage(rows) { noise({ f0: 420, f1: 90, dur: .32, g: .20 }); for (let i = 0; i < Math.min(6, 2 + rows); i++) { tone({ type: 'square', f0: rnd(70, 130), f1: 50, dur: .07, g: .07, lp: 420, at: i * .045 }); noise({ ft: 'bandpass', f0: rnd(500, 1200), q: 2, dur: .05, g: .07, at: i * .045 + .01 }); } },
    attack(lines) { tone({ type: 'sawtooth', f0: 320, f1: 1500 + 150 * lines, dur: .20, g: .06, lp: 3000, at: .12, wet: .4 }); zap(.07, .12, .28); },
    over() {
      for (const at of [0, .28]) { tone({ type: 'sawtooth', f0: 660, f1: 495, dur: .20, g: .06, lp: 1700, at }); }
      noise({ ft: 'highpass', f0: 1800, f1: 5200, dur: 1.5, g: .055, a: .04, at: .10, wet: .5 }); for (let i = 0; i < 12; i++) glass(rnd(900, 3400), .035, rnd(.1, .3), .16 + Math.random() * .5, rnd(-.9, .9), .6);
      thud(120, .25, .7, .14); tone({ type: 'sawtooth', f0: 220, f1: 36, dur: 1.5, g: .11, lp: 700, at: .25 }); fizz(14, .05, 1.1, .4, 140, 500);
    },
    count() { glass(hz(69), .10, .22, 0, 0, .5); bubble(330, .05, .01); },
    go() { [69, 76, 81].forEach((m, i) => glass(hz(m), .085, .5, i * .025, (i - 1) * .4, .7)); zap(.05, .09, 0); tone({ f0: 90, f1: 50, dur: .2, g: .18 }); },
    ui() { glass(hz(81), .035, .09, 0, 0, .2); bubble(500, .03, .008); },
    record() { [69, 72, 76, 81, 84, 88].forEach((m, i) => glass(hz(m), .10, .7, i * .085, (i - 2.5) * .25, .8)); fizz(18, .045, .8, .2, 600, 2200); [57, 64, 69, 72].forEach(m => tone({ type: 'sawtooth', f0: hz(m), dur: 1.2, a: .06, g: .028, lp: 1800, at: .5, wet: .5 })); },
    // called every frame while the stack is in the red: a slow heartbeat
    danger(isOn, now) { if (!isOn) { beatAt = 0; return; } if (!on()) return; if (!beatAt) beatAt = now + .15; if (now < beatAt) return; beatAt = now + 1.0; tone({ f0: 74, f1: 44, dur: .12, g: .24 }); tone({ f0: 62, f1: 38, dur: .15, g: .17, at: .19 }); },
  };
}
