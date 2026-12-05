// sim.test.js — equivalence gate: run the REAL v1 (v1ref.js, sliced from main @ 848b770)
// and sim.js in lockstep with the same per-tick inputs, compare full state every tick.
//
// Modes: 'keyboard' (DAS via keydown/keyup — pressDir re-arms) and 'touch'
// (canvas drag — direct tryMove/softStep, no DAS) + tap rotate / swipe hard / swipe hold.
// Both modes drive the ref and sim from the SAME per-tick input description, so any
// divergence is a sim bug, not an input-mapping artifact.
//
// The only intentional v1→sim delta is the tetris slow-mo, replaced by the agreed
// fixed-tick breather (CLEAR_DUR .44 -> .6 for n===4, 36 ticks ≈ v1's ~598 ms real);
// see v1ref.js header. Everything else must be bit-identical at 60 Hz.

'use strict';
const path = require('path');
const BioSim = require('./sim.js');
const v1ref = require('./v1ref.js');
const { mulberry32 } = v1ref;

const RUNS = parseInt(process.env.RUNS || '200', 10), TICKS = 20000, EPS = 1e-12;
const MODES = ['keyboard', 'touch', 'greedy'];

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

// ---------- greedy clearing bot (touch inputs; exercises clears + tetrises = the breather) ----------
// Plans a placement (minimize aggregate height + holes) when the piece spawns or rotates,
// then executes: rotate -> drag toward target column (1 cell/tick, v1 touch semantics)
// -> soft drop. Deterministic given the seed (rng only breaks score ties).
function makeGreedyBot(seed, getState) {
  const rng = mulberry32(seed ^ 0x600B);
  const rotN = (cells, n, r) => { let c = cells; for (let i = 0; i < r; i++) c = BioSim.rotCells(c, n, 1); return c; };
  let prev = null, cache = { rot: 0, tx: 4 };
  return function (t) {
    const inp = { pressL: 0, pressR: 0, upL: 0, upR: 0, softDn: 0, softUp: 0,
      rot: 0, hard: 0, hold: 0, pause: 0, dragL: 0, dragR: 0, softdrag: 0 };
    const s = getState();
    if (s.mode !== 'playing' || !s.piece) return inp;
    const p = s.piece;
    const spawned = prev && (p.type !== prev.type || p.py < prev.py - 1);
    if (!prev || p.type !== prev.type || p.rot !== prev.rot || spawned) {
      const def = BioSim.PIECES[p.type];
      let best = { score: Infinity, rot: p.rot, px: p.px };
      for (let rot = 0; rot < 4; rot++) {
        const cells = rotN(def.cells, def.n, rot);
        for (let px = 0; px <= 9 - def.n; px++) {
          let dy = 0;
          while (BioSim.fits(s, cells, px, p.py + dy + 1)) dy++;
          // exact 22x10 occupancy after placement
          const occ = s.grid.map(row => row.slice());
          for (const [cx, cy] of cells) { const gx = px + cx, gy = p.py + dy + cy; if (gy >= 0 && gy < 22) occ[gy][gx] = true; }
          // metrics
          let lines = 0, holes = 0, agg = 0, pits = 0, maxH = 0;
          const h = new Array(10);
          for (let x = 0; x < 10; x++) {
            let top = 21; for (let y = 0; y < 22; y++) if (occ[y][x]) { top = y; break; }
            h[x] = 21 - top; agg += h[x]; maxH = Math.max(maxH, h[x]);
            for (let y = top + 1; y < 22; y++) if (!occ[y][x]) holes++;
          }
          for (let y = 0; y < 22; y++) { let full = true; for (let x = 0; x < 10; x++) if (!occ[y][x]) { full = false; break; } if (full) lines++; }
          for (let x = 1; x < 9; x++) if (h[x] > h[x - 1] && h[x] > h[x + 1]) pits++; // local minima
          // lines dominate; then keep it flat, low, hole-free
          const score = -40 * lines + agg + 12 * holes + 4 * pits + 0.5 * maxH;
          if (score < best.score || (score === best.score && rng() < .3)) best = { score, rot, px };
        }
      }
      cache = { rot: best.rot, tx: best.px };
    }
    prev = { type: p.type, rot: p.rot, py: p.py };
    const d = (cache.rot - p.rot + 4) % 4;
    if (d === 1 || d === 2) inp.rot = 1;   // d===2: one CW now, finishes next tick
    else if (d === 3) inp.rot = -1;
    else if (p.px < cache.tx) inp.dragR = 1;
    else if (p.px > cache.tx) inp.dragL = 1;
    else inp.softdrag = 1;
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
    const bot = mode === 'greedy' ? makeGreedyBot(seed, () => ref.state()) : makeBot(mode, seed);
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

// ---------- scripted TETRIS breather test ----------
// Deterministic: bottom 4 rows full except column 0, drop a vertical I into column 0.
// This is the path that exercises the fixed-tick tetris breather (CLEAR_DUR .44 -> .6 =
// 36 ticks). Sim and ref must match tick-for-tick through the 4-line clear.
function tetrisBreatherTest() {
  const seed = 0x5EED1234;
  const ref = v1ref.create(seed, {});
  const sim = BioSim.init(seed, {});
  ref.tick([{ t: 'keydown', code: 'Enter' }], false);
  BioSim.start(sim);
  // advance both through the countdown to PLAYING (first piece has spawned)
  for (let t = 0; t < 160; t++) { ref.tick([]); BioSim.step(sim, 0); }
  const rm = ref.state().mode, sm = sim.mode;
  if (rm !== 'playing' || sm !== 'playing')
    return { pass: false, why: `not playing after countdown: ref=${rm} sim=${sm}` };
  // board: rows 18-21 full in columns 1-9, column 0 empty
  const rows = [];
  for (let y = 0; y < 22; y++) { const row = []; for (let x = 0; x < 10; x++) row.push(y >= 18 && x >= 1 ? 'T' : null); rows.push(row); }
  const cells = [];
  const grid = rows.map((row, gy) => row.map((type, gx) => { if (!type) return null; const cell = { gx, gy, type }; cells.push(cell); return cell; }));
  // ref (v1): G.cells is authoritative; grid is a derived view (rebuilt on clear).
  // Cells need v1's FX fields: atom (burst reads atom.mesh.position), target (shift sets it)
  const v1cell = c => ({ ...c, bonds: [], atom: { mesh: { position: { x: 0, y: 0, z: 0 } } }, target: { set() {} } });
  const G = ref.rawG();
  G.grid = grid.map(r => r.map(c => (c ? v1cell(c) : null)));
  G.cells = cells.map(c => v1cell(c));
  G.piece = ref.testPiece('I', 1, -2, 0); // vertical I, box col -2 -> board col 0
  G.lockT = 0; G.gravAcc = 0; G.grounded = false; G.lowestY = 0; G.resets = 0;
  // sim
  sim.grid = grid.map(r => r.map(c => (c ? { ...c } : null)));
  sim.cells = cells.map(c => ({ ...c }));
  const idef = BioSim.PIECES.I;
  let icells = BioSim.rotCells(idef.cells.map(c => [...c]), idef.n, 1);
  sim.piece = { type: 'I', n: idef.n, cells: icells, rot: 1, px: -2, py: 0 };
  sim.lockT = 0; sim.gravAcc = 0; sim.grounded = false; sim.lowestY = 0; sim.resets = 0;
  // run to completion, compare every tick
  let mismatches = 0, firstDiff = null, clearN = null;
  for (let t = 0; t < 1600; t++) {
    ref.tick([]);
    BioSim.step(sim, 0);
    for (const ev of sim.events.splice(0)) if (ev.t === 'clear') clearN = ev.n;
    if (sim.mode === 'over' || ref.state().mode === 'over') break;
    const diff = [];
    cmp(ref.state(), simSnapshot(sim), '', diff);
    if (diff.length) { mismatches += diff.length; if (!firstDiff) firstDiff = { tick: t, diff: diff.slice(0, 4) }; }
  }
  const tetrises = sim.stats.tetrises;
  const pass = mismatches === 0 && clearN === 4 && tetrises === 1;
  return { pass, mismatches, firstDiff, clearN, tetrises, score: sim.score };
}

// ================= V0 VERSUS GATE (2026-12-04) =================
// Append-only section: the equivalence gate above is untouched. These tests cover the
// behind-opts.versus hooks: queue/apply garbage, top-out by garbage, cancel math,
// determinism with a garbage log, and the shared-bag property.

function vsPlayingSim(seed) {
  const sim = BioSim.init(seed, { versus: true });
  BioSim.start(sim);
  for (let t = 0; t < 160; t++) BioSim.step(sim, 0); // countdown → playing, first piece spawned
  if (sim.mode !== 'playing') throw new Error('not playing after countdown: ' + sim.mode);
  return sim;
}

function emptyGrid22() { return Array.from({ length: 22 }, () => Array(10).fill(null)); }

const VTESTS = [];
const vtest = (name, fn) => VTESTS.push([name, fn]);

vtest('versus off: no s.vs; versus on: s.vs shape', () => {
  const plain = BioSim.init(0x1234, {});
  if (plain.vs !== undefined) return 'plain sim has a vs property';
  const vs = BioSim.init(0x1234, { versus: true });
  if (!vs.vs || !Array.isArray(vs.vs.pendingIn) || vs.vs.sentTotal !== 0 || vs.vs.recvTotal !== 0)
    return 'vs shape: ' + JSON.stringify(vs.vs);
  return null;
});

vtest('garbage apply: rows shift up, hole in the right column, cells/grid agree', () => {
  const sim = vsPlayingSim(0x7001);
  const grid = emptyGrid22(), cells = [];
  for (let x = 2; x <= 8; x++) { const c = { gx: x, gy: 19, type: 'T' }; grid[19][x] = c; cells.push(c); }
  sim.grid = grid; sim.cells = cells;
  const odef = BioSim.PIECES.O;
  sim.piece = { type: 'O', n: odef.n, cells: odef.cells.map(c => [...c]), rot: 0, px: 0, py: 16 };
  sim.lockT = 0; sim.gravAcc = 0;
  BioSim.queueGarbage(sim, 2, 5);
  if (sim.vs.pendingIn.length !== 1) return 'queueGarbage did not push';
  if (sim.grid[20][4]) return 'queueGarbage touched the grid';
  BioSim.step(sim, 32); // hard drop → non-clearing lock → applies the 2 rows
  if (sim.mode === 'over') return 'unexpected over';
  const tcells = sim.cells.filter(c => c.type === 'T');
  if (!tcells.every(c => c.gy === 17)) return 'T row not shifted to gy=17: ' + tcells.map(c => c.gy).join(',');
  const gcount = sim.cells.filter(c => c.type === 'G').length;
  if (gcount !== 18) return 'G count ' + gcount + ' (want 18 = 2 rows x 9 cols)';
  for (const gy of [20, 21]) for (let gx = 0; gx < 10; gx++) {
    const wantG = gx !== 5, c = sim.grid[gy][gx];
    if (wantG !== !!c || (c && c.type !== 'G')) return `grid[${gy}][${gx}]=${c && c.type} want ${wantG ? 'G' : 'null'}`;
  }
  for (const c of sim.cells) if (!c.dying && c.gy >= 0 && sim.grid[c.gy][c.gx] !== c)
    return `cell ${c.type}@${c.gx},${c.gy} missing from grid`;
  if (sim.vs.pendingIn.length !== 0) return 'pendingIn not drained: ' + JSON.stringify(sim.vs.pendingIn);
  if (sim.vs.recvTotal !== 2) return 'recvTotal ' + sim.vs.recvTotal + ' (want 2)';
  return null;
});

vtest('partial batch: 12 queued → 8 applied on one lock, 4 stay queued', () => {
  const sim = vsPlayingSim(0x7004);
  sim.grid = emptyGrid22(); sim.cells = [];
  const odef = BioSim.PIECES.O;
  sim.piece = { type: 'O', n: odef.n, cells: odef.cells.map(c => [...c]), rot: 0, px: 0, py: 16 };
  sim.lockT = 0; sim.gravAcc = 0;
  BioSim.queueGarbage(sim, 12, 1);
  BioSim.step(sim, 32);
  if (sim.mode === 'over') return 'unexpected over';
  if (sim.vs.pendingIn.length !== 1 || sim.vs.pendingIn[0].rows !== 4 || sim.vs.pendingIn[0].hole !== 1)
    return 'leftover batch: ' + JSON.stringify(sim.vs.pendingIn);
  if (sim.cells.filter(c => c.type === 'G').length !== 72) return 'G count ' + sim.cells.filter(c => c.type === 'G').length + ' (want 72 = 8 x 9)';
  return null;
});

vtest('multi-batch apply: 2+3+1 queued → one lock applies all 6, per-batch holes', () => {
  const sim = vsPlayingSim(0x7005);
  sim.grid = emptyGrid22(); sim.cells = [];
  const odef = BioSim.PIECES.O;
  sim.piece = { type: 'O', n: odef.n, cells: odef.cells.map(c => [...c]), rot: 0, px: 0, py: 16 };
  sim.lockT = 0; sim.gravAcc = 0;
  BioSim.queueGarbage(sim, 2, 1);
  BioSim.queueGarbage(sim, 3, 4);
  BioSim.queueGarbage(sim, 1, 8);
  BioSim.step(sim, 32); // hard drop → non-clearing lock → applies all 3 batches
  if (sim.mode === 'over') return 'unexpected over';
  if (sim.vs.pendingIn.length !== 0) return 'pendingIn: ' + JSON.stringify(sim.vs.pendingIn);
  if (sim.vs.recvTotal !== 6) return 'recvTotal ' + sim.vs.recvTotal + ' (want 6)';
  const evs = sim.events.filter(e => e.t === 'garbage');
  if (evs.length !== 3) return 'garbage events: ' + JSON.stringify(evs);
  if (evs[0].rows !== 2 || evs[0].hole !== 1) return 'ev1: ' + JSON.stringify(evs[0]);
  if (evs[1].rows !== 3 || evs[1].hole !== 4) return 'ev2: ' + JSON.stringify(evs[1]);
  if (evs[2].rows !== 1 || evs[2].hole !== 8) return 'ev3: ' + JSON.stringify(evs[2]);
  // final layout: batch 3 (1r, hole 8) @21; batch 2 (3r, hole 4) @18-20; batch 1 (2r, hole 1) @16-17
  const want = { 21: 8, 20: 4, 19: 4, 18: 4, 17: 1, 16: 1 };
  for (const [gyS, hole] of Object.entries(want)) {
    const gy = +gyS;
    for (let gx = 0; gx < 10; gx++) {
      const c = sim.grid[gy][gx], wantG = gx !== hole;
      if (wantG !== !!c || (c && c.type !== 'G')) return `grid[${gy}][${gx}]=${c && c.type} want ${wantG ? 'G' : 'null'} (hole ${hole})`;
    }
  }
  // O locked at 20,21 then shifted up 6 → 14,15 cols 0-1; everything else empty
  for (let gy = 0; gy < 22; gy++) for (let gx = 0; gx < 10; gx++) {
    const inWant = want[gy] !== undefined, isO = (gy === 14 || gy === 15) && gx < 2;
    const c = sim.grid[gy][gx];
    if (inWant || isO) continue;
    if (c) return `grid[${gy}][${gx}]=${c.type} should be empty`;
  }
  if (sim.cells.filter(c => c.type === 'G').length !== 54) return 'G count ' + sim.cells.filter(c => c.type === 'G').length + ' (want 54)';
  for (const c of sim.cells) if (!c.dying && sim.grid[c.gy][c.gx] !== c) return `cell ${c.type}@${c.gx},${c.gy} missing from grid`;
  return null;
});

vtest('cap 8 across batches: 6+6 queued → one lock applies 6+2, 2nd batch left with 4', () => {
  const sim = vsPlayingSim(0x7006);
  sim.grid = emptyGrid22(); sim.cells = [];
  const odef = BioSim.PIECES.O;
  sim.piece = { type: 'O', n: odef.n, cells: odef.cells.map(c => [...c]), rot: 0, px: 0, py: 16 };
  sim.lockT = 0; sim.gravAcc = 0;
  BioSim.queueGarbage(sim, 6, 2);
  BioSim.queueGarbage(sim, 6, 6);
  BioSim.step(sim, 32);
  if (sim.mode === 'over') return 'unexpected over';
  if (sim.vs.pendingIn.length !== 1 || sim.vs.pendingIn[0].rows !== 4 || sim.vs.pendingIn[0].hole !== 6)
    return 'leftover: ' + JSON.stringify(sim.vs.pendingIn);
  if (sim.vs.recvTotal !== 8) return 'recvTotal ' + sim.vs.recvTotal + ' (want 8)';
  const evs = sim.events.filter(e => e.t === 'garbage');
  if (evs.length !== 2 || evs[0].rows !== 6 || evs[0].hole !== 2 || evs[1].rows !== 2 || evs[1].hole !== 6)
    return 'events: ' + JSON.stringify(evs);
  // layout: batch 2 (2r, hole 6) @20-21; batch 1 (6r, hole 2) @14-19; O at 12,13 cols 0-1
  const want = { 21: 6, 20: 6, 19: 2, 18: 2, 17: 2, 16: 2, 15: 2, 14: 2 };
  for (const [gyS, hole] of Object.entries(want)) {
    const gy = +gyS;
    for (let gx = 0; gx < 10; gx++) {
      const c = sim.grid[gy][gx], wantG = gx !== hole;
      if (wantG !== !!c || (c && c.type !== 'G')) return `grid[${gy}][${gx}]=${c && c.type} want ${wantG ? 'G' : 'null'} (hole ${hole})`;
    }
  }
  for (let gy = 0; gy < 22; gy++) for (let gx = 0; gx < 10; gx++) {
    const inWant = want[gy] !== undefined, isO = (gy === 12 || gy === 13) && gx < 2;
    if ((inWant || isO) || !sim.grid[gy][gx]) continue;
    return `grid[${gy}][${gx}]=${sim.grid[gy][gx].type} should be empty`;
  }
  if (sim.cells.filter(c => c.type === 'G').length !== 72) return 'G count ' + sim.cells.filter(c => c.type === 'G').length + ' (want 72)';
  return null;
});

vtest('top-out by garbage triggers over', () => {
  const sim = vsPlayingSim(0x7002);
  const grid = emptyGrid22(), cells = [];
  for (let gy = 0; gy <= 1; gy++) for (let x = 3; x <= 6; x++) { const c = { gx: x, gy, type: 'J' }; grid[gy][x] = c; cells.push(c); }
  for (let gy = 20; gy <= 21; gy++) for (let x = 0; x <= 1; x++) { const c = { gx: x, gy, type: 'L' }; grid[gy][x] = c; cells.push(c); }
  sim.grid = grid; sim.cells = cells;
  const odef = BioSim.PIECES.O;
  sim.piece = { type: 'O', n: odef.n, cells: odef.cells.map(c => [...c]), rot: 0, px: 3, py: 5 };
  sim.lockT = 0; sim.gravAcc = 0;
  BioSim.queueGarbage(sim, 2, 7);
  BioSim.step(sim, 32);
  if (sim.mode !== 'over') return 'mode ' + sim.mode + ' (want over)';
  if (!sim.events.some(e => e.t === 'garbage')) return 'no garbage event';
  return null;
});

vtest('cancel: pending 4 vs outgoing tetris (4) ⇒ 0 sent, 0 pending', () => {
  const sim = vsPlayingSim(0x7003);
  const grid = emptyGrid22(), cells = [];
  for (let y = 18; y < 22; y++) for (let x = 1; x < 10; x++) { const c = { gx: x, gy: y, type: 'T' }; grid[y][x] = c; cells.push(c); }
  { const c = { gx: 9, gy: 5, type: 'S' }; grid[5][9] = c; cells.push(c); } // survivor → not a perfect clear
  sim.grid = grid; sim.cells = cells;
  const idef = BioSim.PIECES.I;
  const icells = BioSim.rotCells(idef.cells.map(c => [...c]), idef.n, 1); // vertical I
  sim.piece = { type: 'I', n: idef.n, cells: icells, rot: 1, px: -2, py: 0 };
  sim.lockT = 0; sim.gravAcc = 0;
  BioSim.queueGarbage(sim, 4, 3);
  BioSim.step(sim, 32); // hard drop → tetris → clear HOLDS the garbage
  const atk = sim.events.find(e => e.t === 'attack');
  if (!atk) return 'no attack event: ' + JSON.stringify(sim.events.map(e => e.t));
  if (atk.lines !== 0) return 'attack lines ' + atk.lines + ' (want 0)';
  if (atk.gross !== 4) return 'gross ' + atk.gross + ' (want 4)';
  if (sim.vs.pendingIn.length !== 0) return 'pendingIn ' + JSON.stringify(sim.vs.pendingIn);
  if (sim.vs.sentTotal !== 0) return 'sentTotal ' + sim.vs.sentTotal + ' (want 0)';
  if (sim.events.some(e => e.t === 'garbage')) return 'garbage applied on a clearing lock';
  return null;
});

vtest('attackFor table: 1→0 2→1 3→2 4→4, b2b +1, combo table, perfect 10', () => {
  const A = BioSim.attackFor;
  if (A(1, 0, 0, false) !== 0) return 'A(1)= ' + A(1, 0, 0, false);
  if (A(2, 0, 0, false) !== 1) return 'A(2)= ' + A(2, 0, 0, false);
  if (A(3, 0, 0, false) !== 2) return 'A(3)= ' + A(3, 0, 0, false);
  if (A(4, 0, 0, false) !== 4) return 'A(4)= ' + A(4, 0, 0, false);
  if (A(4, 1, 0, false) !== 5) return 'A(4,b2b)= ' + A(4, 1, 0, false);
  if (A(2, 0, 2, false) !== 2) return 'A(2,combo2)= ' + A(2, 0, 2, false);
  if (A(3, 0, 4, false) !== 4) return 'A(3,combo4)= ' + A(3, 0, 4, false);
  if (A(4, 1, 10, false) !== 9) return 'A(4,b2b,combo10)= ' + A(4, 1, 10, false);
  if (A(4, 0, 99, false) !== 9) return 'combo cap: ' + A(4, 0, 99, false);
  if (A(1, 0, 3, true) !== 10) return 'perfect: ' + A(1, 0, 3, true);
  return null;
});

vtest('determinism: same seed + inputs + garbage log ⇒ identical final state', () => {
  const seed = 0xD37;
  const simA = BioSim.init(seed, { versus: true }), simB = BioSim.init(seed, { versus: true });
  BioSim.start(simA); BioSim.start(simB);
  const bot = makeBot('keyboard', seed);
  const glog = [[500, 2, 3], [1200, 4, 0], [2000, 6, 9], [3000, 1, 5], [4200, 8, 2], [5100, 3, 7]];
  let gi = 0, heldL = false, heldR = false, soft = false;
  const hash = s => JSON.stringify({ ...simSnapshot(s),
    vs: { pendingIn: s.vs.pendingIn.map(b => [b.rows, b.hole]), sentTotal: s.vs.sentTotal, recvTotal: s.vs.recvTotal } });
  for (let t = 0; t < 6000; t++) {
    while (gi < glog.length && glog[gi][0] === t) {
      BioSim.queueGarbage(simA, glog[gi][1], glog[gi][2]);
      BioSim.queueGarbage(simB, glog[gi][1], glog[gi][2]);
      gi++;
    }
    const inp = bot(t);
    if (inp.pause) {
      if (simA.mode === 'paused') BioSim.resume(simA); else BioSim.pause(simA);
      if (simB.mode === 'paused') BioSim.resume(simB); else BioSim.pause(simB);
    }
    if (inp.upL) heldL = false;
    if (inp.upR) heldR = false;
    if (inp.softUp) soft = false;
    if (inp.pressL) heldL = true;
    if (inp.pressR) heldR = true;
    if (inp.softDn) soft = true;
    const bits = toSimBits(inp, heldL, heldR, soft);
    BioSim.step(simA, bits); BioSim.step(simB, bits);
    if (simA.mode === 'over' && simB.mode === 'over') break;
  }
  const hA = hash(simA), hB = hash(simB);
  if (hA !== hB) return 'final hashes differ (A/B first 100): ' + hA.slice(0, 100) + ' || ' + hB.slice(0, 100);
  return null;
});

vtest('same bag: two sims, same match seed ⇒ identical piece sequence', () => {
  const seed = 0xB465EED;
  const a = BioSim.init(seed, { versus: true }), b = BioSim.init(seed, { versus: true });
  BioSim.start(a); BioSim.start(b);
  const seqA = [], seqB = [];
  for (let t = 0; t < 8000; t++) { // ~6 gravity-only spawns (level 1 ≈ 1.0 s/row)
    BioSim.step(a, 0); for (const e of a.events.splice(0)) if (e.t === 'spawn') seqA.push(e.type);
    BioSim.step(b, 0); for (const e of b.events.splice(0)) if (e.t === 'spawn') seqB.push(e.type);
  }
  if (seqA.length < 5) return 'too few spawns: ' + seqA.length;
  if (JSON.stringify(seqA) !== JSON.stringify(seqB)) return 'bags diverged: ' + seqA + ' vs ' + seqB;
  if (JSON.stringify(a.queue) !== JSON.stringify(b.queue) || JSON.stringify(a.bag) !== JSON.stringify(b.bag))
    return 'queue/bag diverged: ' + JSON.stringify(a.queue) + '/' + JSON.stringify(a.bag);
  return null;
});

function runVersusTests() {
  let pass = true;
  for (const [name, fn] of VTESTS) {
    let err = null;
    try { err = fn(); } catch (e) { err = 'threw: ' + e.message; }
    if (err) { pass = false; console.log('FAIL versus: ' + name + ' — ' + err); }
    else console.log('PASS versus: ' + name);
  }
  return pass;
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
const tet = tetrisBreatherTest();
allPass = allPass && tet.pass;
allPass = allPass && runVersusTests(); // V0 versus gate (append-only section above)
console.log(`${tet.pass ? 'PASS' : 'FAIL'} tetris-breather: scripted 4-line clear — ` +
  `mismatches=${tet.mismatches}, clearN=${tet.clearN}, tetrises=${tet.tetrises}, score=${tet.score}` +
  (tet.firstDiff ? ` firstDiff@${tet.firstDiff.tick}=${JSON.stringify(tet.firstDiff.diff)}` : '') +
  (tet.why ? ` why=${tet.why}` : ''));
console.log(allPass ? `\nEQUIVALENCE GATE: PASS (${(MODES.length * RUNS)} runs + tetris breather, v1 @ ${v1ref.SHA} vs sim.js)`
  : '\nEQUIVALENCE GATE: FAIL');
process.exit(allPass ? 0 : 1);
