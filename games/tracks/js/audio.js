/* TRACK MX — audio.
   Engine: a 450cc 4-stroke single, synthesized at start-up into seamless loops from a physical-ish model
   (exhaust pressure pulses ringing the header + muffler resonances, combustion noise, valve-train tick,
   cycle-to-cycle variation). 3 rpm layers × on/off throttle are crossfaded by rpm/load and pitch-shifted
   (the way racing games use recorded loops). Each bike has its own engine voice with stereo pan + doppler.
   Everything runs through a soft-saturating bus, a venue reverb and a compressor. */

const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const LAYERS = [2600, 5600, 9400];          // base rpm of each rendered loop
const IDLE = 1900, REDLINE = 12400;

function mulberry(seed){ return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// One seamless loop of the engine at a fixed rpm and load (1 = on throttle, 0 = closed throttle / engine braking)
export function renderEngine(sr, rpm, load, seed){
  const rnd = mulberry(seed);
  const fire = rpm / 120;                      // 4-stroke single fires every 2 revolutions
  const N = Math.round(sr / fire);
  const cycles = Math.max(10, Math.round(1.1 * fire));
  const len = N * cycles, out = new Float32Array(len);
  const tw = Math.PI * 2;
  // exhaust resonances (fixed by pipe geometry) - slightly brighter with load
  const R1 = 190, R2 = 420, R3 = 95, R4 = 860, R5 = 1450, R6 = 2600;
  const pulseLen = Math.min(Math.round(sr * 0.05), N * 3);
  for (let c = 0; c < cycles; c++){
    let amp = (0.82 + 0.36 * rnd()) * (load ? 1 : 0.32);
    let burble = 0;
    if (!load){ const x = rnd(); if (x < 0.1) { amp *= 2.6; burble = 1; } else if (x < 0.22) amp *= 0.25; }   // decel pops & weak fires
    const t0 = c * N + Math.round((rnd() - 0.5) * 0.05 * N);
    const det = 1 + (rnd() - 0.5) * 0.06;
    const tauA = (load ? 0.0055 : 0.0035) * (1 + burble), tauB = 0.012, tauC = 0.02, tauN = load ? 0.005 : 0.003;
    const ph = rnd() * 0.6;
    for (let i = 0; i < pulseLen; i++){
      const t = i / sr;
      const eA = Math.exp(-t / tauA), eB = Math.exp(-t / tauB), eC = Math.exp(-t / tauC);
      if (eB < 0.0008 && eC < 0.0008) break;
      let v = 0;
      const att = 1 - Math.exp(-t / 0.00025);                             // ~0.25 ms rise: no digital click
      const eS = Math.exp(-t / 0.0022), eT = Math.exp(-t / 0.0012);
      v += 0.8 * eA * Math.sin(tw * R1 * det * t + ph);
      v += 0.75 * eA * Math.sin(tw * R2 * det * t + ph * 2);
      v += 0.3 * eC * Math.sin(tw * R3 * det * t);
      v += 0.55 * eB * eA * Math.sin(tw * R4 * det * t + ph * 3) * 1.6;
      v += (load ? 0.5 : 0.3) * eS * Math.sin(tw * R5 * det * t + ph * 5);     // the bark
      v += (load ? 0.28 : 0.12) * eT * Math.sin(tw * R6 * det * t + ph * 7);   // rasp
      v += 0.45 * Math.exp(-t / 0.0007) * att;                               // the pressure front itself
      v += (rnd() * 2 - 1) * Math.exp(-t / tauN) * (load ? 0.9 : 0.45) * (1 + burble);  // combustion roar
      v *= att;
      out[(t0 + i) % len] += v * amp;
    }
    // valve-train / cam chain tick (mechanical, independent of load)
    for (const off of [0.31, 0.62]){
      const tt = (t0 + Math.round(N * off)) % len;
      for (let i = 0; i < 90; i++) out[(tt + i) % len] += (rnd() * 2 - 1) * Math.exp(-i / 14) * 0.05;
    }
  }
  // intake hiss
  { const hiss = new Float32Array(len); for (let i = 0; i < len; i++) hiss[i] = rnd() * 2 - 1; let pk = 0;
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < len; i++){ pk = pk * 0.92 + hiss[i] * 0.08; if (pass) out[i] += pk * (load ? 0.12 : 0.06); } }
  // circular one-pole lowpass (brighter on throttle) + DC blocker, run twice so the loop seam is in steady state
  const lpA = 1 - Math.exp(-tw * (load ? 6500 : 3200) / sr);
  let y = 0, hpX = 0, hpY = 0; const hpR = 0.995;
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < len; i++){
    y += (out[i] - y) * lpA;
    const h = y - hpX + hpR * hpY; hpX = y; hpY = h;
    if (pass === 1) out[i] = h;
  }
  let rms = 0; for (let i = 0; i < len; i++) rms += out[i] * out[i]; rms = Math.sqrt(rms / len) || 1;
  const k = (load ? 0.26 : 0.13) / rms; for (let i = 0; i < len; i++) out[i] *= k;
  return out;
}

function impulse(AC, seconds, damp){
  const sr = AC.sampleRate, len = Math.round(sr * seconds), b = AC.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++){
    const d = b.getChannelData(ch); let lp = 0;
    for (let i = 0; i < len; i++){ const t = i / len; lp += ((Math.random() * 2 - 1) - lp) * (0.9 - t * damp); d[i] = lp * Math.pow(1 - t, 2.4) * (i < sr * 0.012 ? i / (sr * 0.012) : 1); }
  }
  return b;
}

export function createAudio(){
  let AC = null, out = null, master = null, bus = null, verb = null, verbIn = null, white = null, pink = null;
  let engBufs = null, muted = false, venue = 'pine';
  const samples = {};
  const engines = [];
  let roll = null, wind = null, roost = null, crowd = null, amb = null, ambWant = { rain:false, sea:false };

  function noiseSource(buf){ const s = AC.createBufferSource(); s.buffer = buf; s.loop = true; s.loopStart = Math.random(); s.start(0, Math.random() * 2); return s; }
  function filt(type, f, q){ const b = AC.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; }
  function gain(v){ const g = AC.createGain(); g.gain.value = v; return g; }

  function init(){
    if (AC){ if (AC.state === 'suspended') AC.resume(); return; }
    try { AC = new (window.AudioContext || window.webkitAudioContext)({ latencyHint:'interactive' }); } catch (e){ AC = null; return; }
    const sr = AC.sampleRate;
    // master: comp → out
    const comp = AC.createDynamicsCompressor(); comp.threshold.value = -16; comp.knee.value = 10; comp.ratio.value = 3.5; comp.attack.value = 0.004; comp.release.value = 0.2;
    out = gain(muted ? 0 : 1); comp.connect(out).connect(AC.destination);
    master = gain(0.9); master.connect(comp);
    // reverb send
    verb = AC.createConvolver(); verb.buffer = impulse(AC, 1.4, 0.5);
    verbIn = gain(0.0); const verbOut = gain(0.55); verbIn.connect(verb).connect(verbOut).connect(comp);
    setVenue(venue);
    // engine bus: gentle tube-style saturation (oversampled, so no aliasing fizz) + air lowpass
    bus = gain(1);
    const sat = AC.createWaveShaper(); const curve = new Float32Array(2048);
    for (let i = 0; i < 2048; i++){ const x = i / 1024 - 1; curve[i] = Math.tanh(x * 1.6) / Math.tanh(1.6); }
    sat.curve = curve; sat.oversample = '4x';
    const air = filt('lowpass', 9000, 0.5), body = filt('peaking', 120, 0.9); body.gain.value = 3;
    bus.connect(sat).connect(body).connect(air).connect(master); air.connect(verbIn);
    // noise beds
    white = AC.createBuffer(1, sr * 2, sr); pink = AC.createBuffer(1, sr * 2, sr);
    { const w = white.getChannelData(0), p = pink.getChannelData(0); let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < w.length; i++){ const x = Math.random() * 2 - 1; w[i] = x; b0 = 0.997 * b0 + x * 0.029591; b1 = 0.985 * b1 + x * 0.032534; b2 = 0.95 * b2 + x * 0.048056; p[i] = (b0 + b1 + b2 + x * 0.05) * 1.6; } }
    // tyres on dirt: low rumble + gritty crackle
    roll = { g:gain(0), f:filt('lowpass', 500, 0.8) }; noiseSource(pink).connect(roll.f).connect(roll.g).connect(master);
    roost = { g:gain(0), f:filt('bandpass', 2400, 0.7) }; noiseSource(white).connect(roost.f).connect(roost.g).connect(master);
    wind = { g:gain(0), f:filt('bandpass', 700, 0.35) }; noiseSource(pink).connect(wind.f).connect(wind.g).connect(master);
    // ambience: rain (hiss + patter) and surf (slow low swells)
    amb = { rainHiss:gain(0), rainPat:gain(0), sea:gain(0), seaPh:0 };
    { const f = filt('highpass', 4200, 0.5); noiseSource(white).connect(f).connect(amb.rainHiss).connect(master); }
    { const f = filt('bandpass', 1400, 0.8); noiseSource(pink).connect(f).connect(amb.rainPat).connect(master); amb.rainPat.connect(verbIn); }
    { const f = filt('lowpass', 520, 0.6); noiseSource(pink).connect(f).connect(amb.sea).connect(master); }
    setAmb(ambWant);
    // crowd: three formant bands of pink noise with independent slow swells
    crowd = { base:0.0, excite:0, bands:[] };
    for (const [f, q, v] of [[420, 1.2, 0.8], [1050, 1.6, 0.6], [2500, 1.4, 0.3]]){
      const g = gain(0), fl = filt('bandpass', f, q); noiseSource(pink).connect(fl).connect(g); g.connect(master); g.connect(verbIn);
      crowd.bands.push({ g, v, ph:Math.random() * 6, rate:0.3 + Math.random() * 0.4 });
    }
    // engine loops: rendered once (≈ 20-40 ms of work)
    engBufs = LAYERS.map((rpm, i) => [1, 0].map(load => {
      const data = renderEngine(sr, rpm, load, 1234 + i * 77 + load * 999);
      const b = AC.createBuffer(1, data.length, sr); b.copyToChannel ? b.copyToChannel(data, 0) : b.getChannelData(0).set(data); return b;
    }));
    // samples shared with Stunts (impacts) + DSDA announcer callouts
    const load = (name, url) => fetch(url).then(r => r.arrayBuffer()).then(b => AC.decodeAudioData(b)).then(b => { samples[name] = b; }).catch(() => {});
    for (const n of ['land1', 'land2', 'land3', 'crash1', 'crash2', 'crash3']) load(n, '../stunts/sounds/' + n + '.mp3');
    for (const n of ['nice', 'slick', 'dope', 'phenomenal']) load('vo_' + n, '../shatterblock/combo/' + n + '.ogg');
  }

  // ---------- engines ----------
  function makeEngine(vol, tune = 1){
    if (!AC) return null;
    const e = { vol, tune, rpm:IDLE, rpmV:0, load:0, cut:0, gear:1, gainNode:gain(0), pan:AC.createStereoPanner ? AC.createStereoPanner() : null, layers:[], lastDist:null, shiftT:0 };
    const tone = filt('lowpass', 6000, 0.6); e.tone = tone;
    if (e.pan){ e.gainNode.connect(e.pan).connect(tone); } else e.gainNode.connect(tone);
    tone.connect(bus);
    e.wet = gain(0); tone.connect(e.wet).connect(verbIn);   // far bikes are heard more through the venue than direct
    engBufs.forEach((pair, i) => {
      const lay = { base:LAYERS[i], on:null, off:null };
      ['on', 'off'].forEach((k, j) => {
        const src = AC.createBufferSource(); src.buffer = pair[j]; src.loop = true;
        const g = gain(0); src.connect(g).connect(e.gainNode); src.start(0, Math.random() * pair[j].duration);
        lay[k] = { src, g };
      });
      e.layers.push(lay);
    });
    engines.push(e);
    return e;
  }

  // gear model for a 5-speed MX box; v in m/s → target rpm under load
  const RATIOS = [0, 10, 7.4, 5.8, 4.8, 4.0];
  function gearRpm(v, gear){ return IDLE * 0.8 + v * RATIOS[gear] * 60; }

  /* drive one engine. st = { v, air, throttle (0..1), boost, crashed, dt }, pos = { pan, dist, vRel } */
  function driveEngine(e, st, dt, pos){
    if (!e || !AC) return;
    const t = AC.currentTime;
    let target;
    if (st.crashed){ target = IDLE; e.load = Math.max(0, e.load - dt * 4); }
    else if (st.air){
      // wheel freewheels: the rider holds it pinned or blips it
      target = st.throttle > 0.3 ? REDLINE * 0.93 : REDLINE * 0.55;
    } else {
      // pick a gear: upshift near the top, downshift when lugging
      let r = gearRpm(st.v, e.gear);
      if (r > 10200 && e.gear < 5){ e.gear++; e.cut = 0.075; e.shiftT = 0; r = gearRpm(st.v, e.gear); }
      else if (r < 6000 && e.gear > 1){ e.gear--; r = gearRpm(st.v, e.gear); e.rpm = Math.max(e.rpm, r); }
      target = clamp(r, IDLE, REDLINE);
      if (st.throttle < 0.2) target = Math.max(IDLE, target * 0.96);
    }
    if (st.boost) target = Math.min(REDLINE, target * 1.06 + 300);
    if (st.slide && !st.air) target = Math.min(REDLINE, target * 1.1 + 500);   // rear tyre spinning up in a slide
    // rpm follows like a flywheel: fast up when free, slower when loaded
    const k = st.air ? 9 : 7;
    e.rpm += (target - e.rpm) * Math.min(1, k * dt);
    e.cut = Math.max(0, e.cut - dt);
    const load = e.cut > 0 ? 0 : clamp(st.throttle, 0, 1);
    e.load += (load - e.load) * Math.min(1, 14 * dt);
    // doppler (rivals only)
    const dop = pos && pos.vRel != null ? clamp(1 + pos.vRel / 340, 0.85, 1.15) : 1;
    const rpm = e.rpm * dop * e.tune;
    // equal-power crossfade between adjacent layers in log-rpm
    const lr = Math.log(rpm);
    e.layers.forEach((lay, i) => {
      const lo = i > 0 ? Math.log(LAYERS[i - 1]) : -1e9, mid = Math.log(LAYERS[i]), hi = i < LAYERS.length - 1 ? Math.log(LAYERS[i + 1]) : 1e9;
      let w = 0;
      if (lr <= mid) w = i === 0 ? 1 : clamp((lr - lo) / (mid - lo), 0, 1);
      else w = i === LAYERS.length - 1 ? 1 : clamp((hi - lr) / (hi - mid), 0, 1);
      w = Math.sin(w * Math.PI / 2);
      const rate = rpm / lay.base;
      for (const [node, lv] of [[lay.on, e.load], [lay.off, 1 - e.load]]){
        node.src.playbackRate.setTargetAtTime(rate, t, 0.012);
        node.g.gain.setTargetAtTime(w * Math.sqrt(lv), t, 0.018);
      }
    });
    // distance: ~inverse-square-ish falloff past 4 m (a bike 10 m away is ~13 dB under yours, 40 m ~29 dB), silent past 160 m
    const att = pos ? Math.pow(4 / Math.max(4, pos.dist), 1.35) * clamp((160 - pos.dist) / 40, 0, 1) : 1;
    const level = e.vol * att * (st.crashed ? 0.35 : 1) * (0.75 + 0.25 * e.load + (st.boost ? 0.2 : 0));
    e.gainNode.gain.setTargetAtTime(level, t, 0.03);
    e.wet.gain.setTargetAtTime(pos ? e.vol * clamp(pos.dist / 60, 0.05, 0.6) * clamp((160 - pos.dist) / 40, 0, 1) * 0.5 : 0.02, t, 0.08);
    // air soaks up the top end with distance
    e.tone.frequency.setTargetAtTime(pos ? clamp(9000 * Math.pow(6 / Math.max(6, pos.dist), 0.75), 900, 9000) : 7500 + (st.boost ? 1500 : 0), t, 0.05);
    if (e.pan && pos) e.pan.pan.setTargetAtTime(clamp(pos.pan, -0.9, 0.9), t, 0.04);
  }
  function silence(e){ if (e && AC) e.gainNode.gain.setTargetAtTime(0, AC.currentTime, 0.08); }

  // ---------- beds ----------
  function beds(p){
    if (!AC || !roll) return;
    const t = AC.currentTime;
    const on = p.riding && !p.air;
    roll.g.gain.setTargetAtTime(on ? (0.05 + p.v * 0.006) * (p.grass ? 1.3 : 1) + p.slide * 0.08 : 0, t, 0.05);
    roll.f.frequency.setTargetAtTime(p.grass ? 300 : 380 + p.v * 14, t, 0.08);
    roost.g.gain.setTargetAtTime(on ? clamp(p.accel * 0.006, 0, 0.035) + p.slide * 0.05 + (p.drift ? 0.07 : 0) + (p.boost ? 0.02 : 0) : 0, t, 0.06);
    roost.f.frequency.setTargetAtTime(p.drift ? 1500 : 2400, t, 0.08);
    wind.g.gain.setTargetAtTime(p.riding ? (p.air ? 0.05 + p.v * 0.004 : p.v * 0.002) + (p.boost ? 0.05 : 0) : 0, t, 0.12);
    wind.f.frequency.setTargetAtTime(500 + p.v * 30, t, 0.2);
    // surf swells
    if (amb && ambWant.sea){ amb.seaPh += p.dt * 0.16; const sw = Math.pow(0.5 + 0.5 * Math.sin(amb.seaPh * Math.PI * 2), 2); amb.sea.gain.setTargetAtTime(0.035 + 0.09 * sw, t, 0.4); }
    // crowd swells
    crowd.excite = Math.max(0, crowd.excite - p.dt * 0.45);
    const lvl = crowd.base + crowd.excite * 0.09;
    for (const b of crowd.bands){ b.ph += p.dt * b.rate; const sw = 0.75 + 0.25 * Math.sin(b.ph) * Math.sin(b.ph * 0.37 + 1); b.g.gain.setTargetAtTime(lvl * b.v * sw * (1 + crowd.excite * 0.6), t, 0.15); }
  }

  // ---------- one-shots ----------
  const now = () => AC.currentTime;
  function env(node, a, peak, d, at = now()){ node.gain.setValueAtTime(0.0001, at); node.gain.linearRampToValueAtTime(peak, at + a); node.gain.exponentialRampToValueAtTime(0.0001, at + a + d); }
  function osc(type, f, a, peak, d, { slide = 0, dest = master, at = now(), detune = 0 } = {}){
    if (!AC) return; const o = AC.createOscillator(), g = gain(0); o.type = type; o.frequency.setValueAtTime(f, at); o.detune.value = detune;
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, f * slide), at + a + d);
    env(g, a, peak, d, at); o.connect(g).connect(dest); o.start(at); o.stop(at + a + d + 0.05);
  }
  function noise(type, f, q, a, peak, d, { sweep = 0, dest = master, at = now(), buf = null } = {}){
    if (!AC) return; const s = AC.createBufferSource(); s.buffer = buf || white; const fl = filt(type, f, q), g = gain(0);
    if (sweep) fl.frequency.exponentialRampToValueAtTime(Math.max(40, f * sweep), at + a + d);
    env(g, a, peak, d, at); s.connect(fl).connect(g).connect(dest); s.start(at, Math.random()); s.stop(at + a + d + 0.05);
  }
  function sample(n, vol, rate = 1, wet = 0.25){
    if (!AC || !samples[n]) return false; const s = AC.createBufferSource(); s.buffer = samples[n]; s.playbackRate.value = rate;
    const g = gain(vol); s.connect(g); g.connect(master); if (wet){ const w = gain(wet); g.connect(w).connect(verbIn); } s.start(); return true;
  }
  function bell(f, vol, at = now()){ // struck-metal chime: inharmonic partials
    [[1, 1], [2.76, 0.45], [5.4, 0.22], [8.93, 0.1]].forEach(([m, v]) => osc('sine', f * m, 0.002, vol * v, 0.5 / m + 0.25, { at, dest:master }));
    osc('sine', f, 0.002, vol * 0.5, 0.8, { at, dest:verbIn });
  }
  let lastVo = 0;
  const sfx = {
    beep: hi => { if (!AC) return; osc('sine', hi ? 1046 : 523, 0.005, 0.16, hi ? 0.6 : 0.22); osc('triangle', hi ? 2092 : 1046, 0.005, 0.04, hi ? 0.4 : 0.15); if (hi) noise('bandpass', 900, 0.8, 0.01, 0.05, 0.5, { dest:verbIn }); },
    tick: k => { if (!AC) return; osc('triangle', 700 + k * 900, 0.001, 0.03, 0.035); },
    star: i => { if (!AC) return; const f = [1047, 1319, 1760][i] || 1047; osc('sine', 90, 0.002, 0.28, 0.2, { slide:0.5 }); noise('bandpass', 2600, 1.5, 0.002, 0.07, 0.12); bell(f, 0.11); bell(f * 1.5, 0.06, now() + 0.06); },
    slam: () => { if (!AC) return; osc('sine', 72, 0.003, 0.42, 0.45, { slide:0.5 }); noise('lowpass', 900, 0.7, 0.002, 0.22, 0.25, { buf:pink }); },
    sigh: () => { if (!AC) return; [392, 330, 294].forEach((f, i) => osc('triangle', f, 0.02, 0.07, 0.45, { at:now() + i * 0.16 })); },
    chime: () => { if (!AC) return; bell(1318, 0.09); bell(1976, 0.07, now() + 0.07); },
    perfect: () => { if (!AC) return; bell(1568, 0.08); bell(2093, 0.07, now() + 0.06); bell(2637, 0.05, now() + 0.12); },
    boost: () => { if (!AC) return; noise('bandpass', 380, 1.4, 0.05, 0.22, 0.7, { sweep:7 }); noise('highpass', 3000, 0.5, 0.02, 0.06, 0.5, { sweep:1.5 }); osc('sine', 70, 0.01, 0.2, 0.35, { slide:0.6 }); },
    pop: ch => { if (!AC) return; osc('sine', 110 + ch * 40, 0.004, 0.25, 0.16, { slide:0.45 }); noise('lowpass', 900, 0.7, 0.003, 0.12, 0.09); },
    bump: () => { if (!AC) return; noise('bandpass', 650, 1.5, 0.002, 0.18, 0.08); osc('sine', 95, 0.002, 0.18, 0.12, { slide:0.6 }); },
    tap: () => { if (!AC) return; noise('bandpass', 1800, 2, 0.001, 0.08, 0.04); },
    land: v => {
      if (!AC) return;
      const n = v > 0.85 ? 'land3' : v > 0.55 ? 'land2' : 'land1';
      sample(n, clamp(0.25 + v * 0.55, 0.2, 0.85), 0.9 + Math.random() * 0.15, 0.15);
      osc('sine', 62, 0.003, clamp(v * 0.45, 0.08, 0.5), 0.28, { slide:0.55 });     // chassis thump
      noise('lowpass', 1400, 0.6, 0.004, clamp(v * 0.18, 0.04, 0.22), 0.22, { buf:pink }); // dirt
      noise('bandpass', 260, 3, 0.03, clamp(v * 0.08, 0.02, 0.1), 0.25, { sweep:0.5 });   // fork bottoming squish
    },
    crash: () => {
      if (!AC) return;
      sample(['crash1', 'crash2', 'crash3'][Math.floor(Math.random() * 3)], 0.75, 1, 0.35);
      for (let i = 0; i < 5; i++){ const at = now() + 0.12 + i * (0.12 + Math.random() * 0.12); noise('lowpass', 500 + Math.random() * 900, 0.8, 0.004, 0.2 / (1 + i * 0.5), 0.18, { at, buf:pink }); osc('sine', 70 + Math.random() * 40, 0.003, 0.18 / (1 + i * 0.4), 0.15, { at, slide:0.6 }); }
      noise('bandpass', 3200, 2.5, 0.01, 0.05, 0.6, { sweep:0.4 });   // plastic scrape
      crowd.excite = Math.max(crowd.excite, 0.6);
    },
    finish: () => { if (!AC) return; [523, 659, 784, 1047, 1319].forEach((f, i) => { const at = now() + i * 0.11; osc('triangle', f, 0.01, 0.1, 0.5, { at }); osc('sine', f * 2, 0.01, 0.03, 0.4, { at }); }); bell(2093, 0.08, now() + 0.55); },
    cheer: v => { if (!AC) return; crowd.excite = Math.min(1.6, crowd.excite + v); noise('bandpass', 750, 3, 0.25, 0.05 * v, 1.4, { buf:pink, dest:verbIn }); noise('bandpass', 1200, 3, 0.3, 0.04 * v, 1.2, { buf:pink }); },
    boom: () => { if (!AC) return; osc('sine', 55, 0.005, 0.5, 1.1, { slide:0.5 }); noise('lowpass', 400, 0.7, 0.005, 0.35, 1.0, { buf:pink, dest:verbIn }); noise('highpass', 3500, 0.5, 0.15, 0.06, 0.8, { at:now() + 0.15 }); },
    whoosh: v => { if (!AC) return; noise('bandpass', 600, 1.2, 0.05, 0.08 * v, 0.35, { sweep:2.5 }); },
    shift: () => { if (!AC) return; noise('bandpass', 1500, 4, 0.001, 0.03, 0.03); },
    slide: lvl => { if (!AC) return; noise('bandpass', 500, 1.1, 0.03, 0.12 + lvl * 0.05, 0.5 + lvl * 0.1, { sweep:4 }); osc('sine', 80, 0.005, 0.18 + lvl * 0.05, 0.3, { slide:0.5 }); if (lvl >= 2) bell(1760 + lvl * 220, 0.05); },
    splat: v => { if (!AC) return; noise('lowpass', 700, 1.2, 0.002, 0.16 * v, 0.12, { buf:pink, sweep:0.4 }); noise('bandpass', 2200, 3, 0.001, 0.05 * v, 0.06); },
    voice: (n, force) => { if (!AC) return; const t = performance.now(); if (!force && t - lastVo < 4000) return; if (sample('vo_' + n, 0.7, 1, 0.3)) lastVo = t; }
  };

  function setVenue(v){
    venue = v;
    if (!AC) return;
    const big = v === 'stadium';
    verb.buffer = impulse(AC, big ? 2.4 : v === 'canyon' ? 1.8 : v === 'hollow' ? 1.4 : v === 'coast' ? 0.8 : 1.1, big ? 0.3 : 0.6);   // canyon walls echo, stadium roof booms, woods close in, the beach is open
    verbIn.gain.value = big ? 0.32 : v === 'canyon' ? 0.22 : v === 'hollow' ? 0.16 : v === 'coast' ? 0.07 : 0.12;
    if (crowd) crowd.base = big ? 0.05 : 0.02;
  }
  function setAmb(o){
    ambWant = { rain:!!o.rain, sea:!!o.sea };
    if (!amb) return;
    const t = AC.currentTime;
    amb.rainHiss.gain.setTargetAtTime(ambWant.rain ? 0.05 : 0, t, 0.6);
    amb.rainPat.gain.setTargetAtTime(ambWant.rain ? 0.07 : 0, t, 0.6);
    if (!ambWant.sea) amb.sea.gain.setTargetAtTime(0, t, 0.6);
  }
  function setMuted(m){ muted = m; if (out) out.gain.setTargetAtTime(m ? 0 : 1, AC.currentTime, 0.03); }

  return {
    init, setMuted, setVenue, setAmb, makeEngine, driveEngine, silence, beds, sfx,
    get ready(){ return !!AC && !!engBufs; }, get ctx(){ return AC; }
  };
}
