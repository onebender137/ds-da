// sim.test.js — equivalence gate: run the REAL v1 (v1ref.js, sliced from main @ 848b770)
// and sim.js in lockstep with the same per-tick inputs, compare full state every tick.
//
// Modes: 'keyboard' (DAS via keydown/keyup — pressDir re-arms) and 'touch'
// (canvas drag — direct tryMove/softStep, no DAS) + tap rotate / swipe hard / swipe hold.
// Both modes drive the ref and sim from the SAME per-tick input description, so any
// divergence is a sim bug, not an input-mapping artifact.
//
// The only intentional v1→sim delta is the neutralized cosmetic slow-mo (G.timeScale=.32);
// see v1ref.js header. Everything else must be bit-identical at 60 Hz.

'use strict';
const path = require('path');
const BioSim = require('./sim.js');
const v1ref = require('./v1ref.js');
const { mulberry32 } = v1ref;

const RUNS = parseInt(process.env.RUNS || '200', 10), TICKS = 20000, EPS = 1e-12;
const MODES = ['keyboard', 'touch'];

// ---------- deterministic bot ----------
function makeBot(mode, seed) {
  const rng = mulberry32(seed ^ 0xC0FFEE);
  let heldL = false, heldR = false, soft = false;
  let lRel = -1, rRel = -1, sRel = -1, pauseRel = -1, paused = false;
  return function (t) {
    const inp = { pressL: 0, pressR: 0, upL: 0, upR: 0, softDn: 0, softUp: 0,
      rot: 0, hard: 0, hold: 0, pause: 0, dragL: 0, dragR: 0, softdrag: 0 };
    // scheduled releases first (never re-press on the release tick)
    if (t === lRel) { inp.upL = 1; heldL = false; lRel = -1; }
    if (t === rRel) { inp.upR = 1; heldR = false; rRel = -1; }
    if (t === sRel) { inp.softUp = 1; soft = false; sRel = -1; }
    const r = rng();
    if (mode === 'keyboard') {
      if (!heldL && !inp.upL && r < 0.22) { inp.pressL = 1; heldL = true; lRel = t + 4 + Math.floor(rng() * 36); }
      if (!heldR && !inp.upR && r > 0.78) { inp.pressR = 1; heldR = true; rRel = t + 4 + Math.floor(rng() * 36); }
      if (!soft && !inp.softUp && r > 0.42 && r < 0.54) { inp.softDn = 1; soft = true; sRel = t + 6 + Math.floor(rng() * 44); }
      if (r < 0.08) inp.rot = 1;
      else if (r < 0.14) inp.rot = -1;
      if (r > 0.93 && r < 0.97) inp.hard = 1;
      if (r > 0.99) inp.hold = 1;
    } else {
      // touch: one drag cell per tick max (v1 pointermove loop), taps/swipes
      if (r < 0.16) inp.dragL = 1;
      else if (r < 0.32) inp.dragR = 1;
      else if (r < 0.44) inp.softdrag = 1;
      else if (r < 0.54) inp.rot = 1;
      else if (r < 0.62) inp.rot = -1;
      if (r > 0.90 && r < 0.945) inp.hard = 1;
      if (r > 0.985) inp.hold = 1;
    }
    // rare pause (both modes)
    if (!paused && r > 0.997) { inp.pause = 1; paused = true; pauseRel = t + 6 + Math.floor(rng() * 20); }
    else if (paused && t === pauseRel) { inp.pause = 1; paused = false; pauseRel = -1; }
    return inp;
  };
}

// per-tick description -> v1 events (applied before the frame, like real key events)
function toRefEvents(inp) {
  const ev = [];
  const kd = (code) => ev.push({ t: 'keydown', code });
  const ku = (code) => ev.push({ t: 'keyup', code });
  if (inp.upL) ku('ArrowLeft');
  if (inp.upR) ku('ArrowRight');
  if (inp.softUp) ku('ArrowDown');
  if (inp.pressL) kd('ArrowLeft');
  if (inp.pressR) kd('ArrowRight');
  if (inp.softDn) kd('ArrowDown');
  if (inp.dragL) ev.push({ t: 'drag', dir: -1, cells: 1 });
  if (inp.dragR) ev.push({ t: 'drag', dir: 1, cells: 1 });
  if (inp.rot === 1) kd('ArrowUp');
  else if (inp.rot === -1) kd('KeyZ');
  if (inp.softdrag) ev.push({ t: 'softdrag' });
  if (inp.hard) kd('Space');
  if (inp.hold) kd('KeyC');
  // (pause is delivered separately via ref.keydown in the harness — not here)
  return ev;
}

// per-tick description -> sim input bitmask (12 bits, see sim.js header)
function toSimBits(inp, heldL, heldR, soft) {
  let b = 0;
  if (inp.pressL) b |= 1;
  if (heldL) b |= 2;
  if (inp.pressR) b |= 4;
  if (heldR) b |= 8;
  if (soft) b |= 16;
  if (inp.hard) b |= 32;
  if (inp.rot === 1) b |= 64;
  if (inp.rot === -1) b |= 128;
  if (inp.hold) b |= 256;
  if (inp.dragL) b |= 512;
  if (inp.dragR) b |= 1024;
  if (inp.softdrag) b |= 2048;
  return b;
}

function simSnapshot(s) {
  return {
    mode: s.mode,
    grid: s.grid.map(row => row.map(c => (c ? c.type : null))),
    bag: [...s.bag], queue: [...s.queue],
    hold: s.hold, usedHold: s.usedHold,
    piece: s.piece ? { type: s.piece.type, rot: s.piece.rot, px: s.piece.px, py: s.piece.py,
      cells: s.piece.cells.map(c => [...c]) } : null,
    score: s.score, lines: s.lines, level: s.level,
    combo: s.combo, b2bChain: s.b2bChain, lastTetris: s.lastTetris,
    gravAcc: s.gravAcc, lockT: s.lockT, resets: s.resets,
    grounded: s.grounded, lowestY: s.lowestY,
    clearT: s.clearT, countT: s.countT, countI: s.countI,
    time: s.time,
    stats: { ...s.stats },
    danger: s.danger,
    das: { lh: s.kL.h, lt: s.kL.t, la: s.kL.a, rh: s.kR.h, rt: s.kR.t, ra: s.kR.a,
      soft: s.soft, lastDir: s.lastDir },
  };
}

const INT_FIELDS = ['mode', 'score', 'lines', 'level', 'combo', 'b2bChain', 'lastTetris',
  'resets', 'grounded', 'lowestY', 'countI', 'danger', 'usedHold'];
const FLOAT_FIELDS = ['gravAcc', 'lockT', 'clearT', 'countT', 'time',
  'das.lt', 'das.la', 'das.rt', 'das.ra'];

function cmp(a, b, path, out) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (Math.abs(a - b) > EPS) out.push(`${path}: ref=${a} sim=${b}`);
    return;
  }
  if (a === b) return;
  if (a == null || b == null) { out.push(`${path}: ref=${JSON.stringify(a)} sim=${JSON.stringify(b)}`); return; }
  if (typeof a !== typeof b) { out.push(`${path}: ref=${JSON.stringify(a)} sim=${JSON.stringify(b)}`); return; }
  if (Array.isArray(a)) {
    if (a.length !== b.length) { out.push(`${path}.len: ref=${a.length} sim=${b.length}`); return; }
    for (let i = 0; i < a.length; i++) cmp(a[i], b[i], `${path}[${i}]`, out);
    return;
  }
  if (a && typeof a === 'object') {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    if (ka.join() !== kb.join()) { out.push(`${path}.keys: ref=${ka} sim=${kb}`); return; }
    for (const k of ka) cmp(a[k], b[k], `${path}.${k}`, out);
    return;
  }
  out.push(`${path}: ref=${JSON.stringify(a)} sim=${JSON.stringify(b)}`);
}

function runMode(mode) {
  let mismatches = 0, overRuns = 0, totalTicks = 0, maxScore = 0, totalClears = 0;
  for (let run = 0; run < RUNS; run++) {
    const seed = 0xBEEF0000 + run * 7919;
    const ref = v1ref.create(seed, {});
    const sim = BioSim.init(seed, {});
    const bot = makeBot(mode, seed);
    // start: ref Enter from MENU (before the first frame, like a real keydown); sim start()
    ref.tick([{ t: 'keydown', code: 'Enter' }], false);
    BioSim.start(sim);
    let heldL = false, heldR = false, soft = false;
    let doneAt = -1;
    let dbgDone = false;
    let dbgDone2 = false;
    const recent = [];
    for (let t = 0; t < TICKS; t++) {
      const inp = bot(t);
      recent.push(inp); if (recent.length > 4) recent.shift();
      if (inp.pause) { ref.keydown('KeyP'); if (sim.mode !== 'paused') BioSim.pause(sim); else BioSim.resume(sim); }
      // held bits are physical KEY LEVELS (renderer records keydown/keyup unconditionally);
      // the sim + v1 gate the EDGE effects by mode internally
      if (inp.upL) heldL = false;
      if (inp.upR) heldR = false;
      if (inp.softUp) soft = false;
      if (inp.pressL) heldL = true;
      if (inp.pressR) heldR = true;
      if (inp.softDn) soft = true;
      ref.tick(toRefEvents(inp));
      BioSim.step(sim, toSimBits(inp, heldL, heldR, soft));
      if (doneAt < 0 && (sim.mode === 'over' || ref.state().mode === 'over')) doneAt = t;
      if (doneAt >= 0) continue;   // terminal: game state is frozen after over (v1 OVER only touches DOM)
      const diff = [];
      cmp(ref.state(), simSnapshot(sim), '', diff);
      if (process.env.DEBUG && !dbgDone2 && diff.length && !diff.every(d => d.startsWith('.mode') || d.startsWith('.clearT'))) {
        dbgDone2 = true;
        console.log(`DEBUG [${mode}#${run}] first non-mode diff at tick ${t}:`);
        diff.slice(0, 10).forEach(d => console.log('   ' + d));
        recent.forEach((r2, i) => console.log(`  bot[t-${recent.length - 1 - i}]=${JSON.stringify(r2)}`));
      }
      if (process.env.DEBUG && !dbgDone && !(ref.rawMode() === 'OVER_ANIM' || ref.rawMode() === 'OVER' ? sim.mode === 'over' : ref.rawMode().toLowerCase() === sim.mode)) {
        dbgDone = true;
        console.log(`DEBUG [${mode}#${run}] raw-mode divergence first at tick ${t}: ref=${ref.state().mode} sim=${sim.mode}`);
        recent.forEach((r2, i) => console.log(`  bot[t-${recent.length - 1 - i}]=${JSON.stringify(r2)}`));
      }
      if (diff.length) {
        mismatches += diff.length;
        if (mismatches < 12) console.log(`  [${mode} run ${run} tick ${t}]`, diff.slice(0, 4).join(' | '));
      }
      totalTicks++;
    }
    if (doneAt >= 0) overRuns++;
    maxScore = Math.max(maxScore, sim.score);
    totalClears += Math.floor(sim.lines / 1); // lines cleared
  }
  return { mismatches, overRuns, totalTicks, maxScore, totalClears };
}

let allPass = true;
for (const mode of MODES) {
  const r = runMode(mode);
  const pass = r.mismatches === 0;
  allPass = allPass && pass;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${mode}: ${RUNS} runs x ${TICKS} ticks — ` +
    `mismatches=${r.mismatches}, over-runs=${r.overRuns}/${RUNS}, ` +
    `ticks-compared=${r.totalTicks}, maxScore=${r.maxScore}, totalLines=${r.totalClears}`);
}
console.log(allPass ? `\nEQUIVALENCE GATE: PASS (${(MODES.length * RUNS)} runs, v1 @ ${v1ref.SHA} vs sim.js)`
  : '\nEQUIVALENCE GATE: FAIL');
process.exit(allPass ? 0 : 1);
