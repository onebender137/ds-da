// BioBlocks sim — pure deterministic 60 Hz. House rules (Phase 0): no DOM/three/audio/window,
// one mulberry32 for all state randomness, tick-only time, per-tick input bitmask (12 bits):
//   bit0 L press · bit1 L held (final) · bit2 R press · bit3 R held (final)
//   bit4 soft drop held · bit5 hard drop press · bit6 rotate CW press · bit7 rotate CCW press
//   bit8 hold press · bit9 touch move L (drag) · bit10 touch move R (drag) · bit11 soft drag step
// press bit = a keydown/tap event arrived this tick (v1: immediate action + DAS re-arm);
// hold bit = the key's FINAL held state after all events of the tick.
// bit9/bit10 are canvas-drag moves: v1 calls tryMove() per cell of finger travel,
// BYPASSING DAS (no re-arm) — distinct from pressDir, which re-arms. bit11 is a
// canvas-drag soft step (v1 softStep: one row down + gravAcc reset + 1 pt).
// Max value 0xFFF — the worker's BITS_MAX for bioblocks must allow up to 0xFFF
// (same note as popper's 24-bit shot word).
//
// v1 functions are COPIED from games/bioblocks/index.html @ 848b770 (state lines verbatim;
// mesh/audio/FX lines stripped — the grid stores {gx,gy,type} | null, exactly v1's logical
// shape, so fits/tryMove/tryRotate/lockPiece/startClear run the same code as v1).
// Time quantization (v1 @ 60 Hz, measured):
//   gravity speedFor(lv) s/row — float accumulator stepped by TICK per tick, SAME op order
//     as v1 (gravAcc += dt; while (gravAcc >= interval) gravAcc -= interval) → exact at
//     60 Hz, no rounding (level 1: 1.0 s/row = 60 ticks/row).
//   DAS 0.16 s → first repeat on tick 10 (0.1667 s, +6.7 ms); ARR 0.038 s → cadence kept
//     exact by the float accumulator (~2.28 ticks/repeat average, v1's own pattern).
//   soft drop 0.06 s/row → 3.6 ticks/row (accumulator, exact).
//   lock delay 0.5 s → exactly 30 ticks.
//   clear 0.44 s → 27 ticks (0.45 s, +10 ms); tetris clear 0.6 s → 36 ticks (breather).
//   countdown 3-2-1-GO: 0.62 s/step → 149 ticks total (2.4833 s, +3 ms);
//     pause-resume GO: 0.5 s → exactly 30 ticks.
// Tetris breather (Bender's call 2026-12-03: KEEP IT, in-sim, replay-exact): v1's slow-mo
// (G.timeScale=.32 lerped back) stretched game time; the clear itself took ~598 ms of
// real time. Modeled as a fixed 36-tick (0.6 s) tetris clear (CLEAR_DUR_TET) vs 27 ticks
// (0.44 s) for 1–3 lines. sim.test.js models the same fixed extension in the reference
// (v1ref.js) and proves everything else bit-identical at 60 Hz. The residual post-clear
// slow-mo stretch (~135 ms over the following second) is unmodeled — sub-tick per frame.
// Mechanics frozen: any tick rounding that changes feel needs Cory's sign-off (genesis lock).

(function (root) {
  'use strict';

  const COLS = 10, ROWS = 22, HIDDEN = 2;
  const DAS = .16, ARR = .038, SOFT_INT = .06, LOCK_DELAY = .5, MAX_RESETS = 15, CLEAR_DUR = .44,
    CLEAR_DUR_TET = .6; // tetris breather: v1's slow-mo (timeScale .32 lerp) took ~598 ms of
                        // real time for the clear; modeled as a fixed 36-tick pause (Bender's
                        // call, 2026-12-03: KEEP THE BREATHER, replay-exact)
  const TICK = 1 / 60;
  const speedFor = lv => Math.max(.016, Math.pow(.8 - (lv - 1) * .007, lv - 1));

  const PIECES = {
    I: { n: 4, cells: [[0, 1], [1, 1], [2, 1], [3, 1]] },
    O: { n: 2, cells: [[0, 0], [1, 0], [0, 1], [1, 1]] },
    T: { n: 3, cells: [[1, 0], [0, 1], [1, 1], [2, 1]] },
    S: { n: 3, cells: [[1, 0], [2, 0], [0, 1], [1, 1]] },
    Z: { n: 3, cells: [[0, 0], [1, 0], [1, 1], [2, 1]] },
    J: { n: 3, cells: [[0, 0], [0, 1], [1, 1], [2, 1]] },
    L: { n: 3, cells: [[2, 0], [0, 1], [1, 1], [2, 1]] },
  };
  const TYPES = Object.keys(PIECES);
  for (const [t, def] of Object.entries(PIECES)) {
    def.pairs = [];
    for (let i = 0; i < def.cells.length; i++) for (let j = i + 1; j < def.cells.length; j++) {
      const [x1, y1] = def.cells[i], [x2, y2] = def.cells[j];
      if (Math.abs(x1 - x2) + Math.abs(y1 - y2) === 1) def.pairs.push([i, j]);
    }
  }
  // SRS kicks, published y-up (negated on apply)
  const K_J = { '01': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]], '10': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
    '12': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]], '21': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
    '23': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]], '32': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
    '30': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]], '03': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]] };
  const K_I = { '01': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]], '10': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
    '12': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]], '21': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
    '23': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]], '32': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
    '30': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]], '03': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]] };
  const rotCells = (cells, n, dir) => cells.map(([x, y]) => dir === 1 ? [n - 1 - y, x] : [y, n - 1 - x]);

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function emptyGrid() { return Array.from({ length: ROWS }, () => Array(COLS).fill(null)); }

  // ---- Versus (V0) — every addition sits behind opts.versus / s.vs (genesis lock:
  // with versus off none of this runs, sim.test.js stays bit-identical) ----
  // Guideline-ish default attack table. The table OBJECT is read at clear time, so a
  // driver can swap/mutate s.vs.table live (versus-dev.html tunes it by hand).
  const ATTACK_TABLE = {
    lines: [0, 0, 1, 2, 4],                        // 1..4 lines
    b2b: 1,                                        // back-to-back tetris
    combo: [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5],   // by combo index, capped at 5
    perfect: 10,                                   // flat, replaces the line value
  };
  Object.freeze(ATTACK_TABLE.lines);
  Object.freeze(ATTACK_TABLE.combo);
  Object.freeze(ATTACK_TABLE); // shared default — drivers get a clone (see init)

  // Pure: lines, b2b-tetris, combo index, perfect clear, optional table override.
  function attackFor(n, b2b, combo, perfect, table) {
    table = table || ATTACK_TABLE;
    if (perfect) return table.perfect;
    let a = table.lines[n] || 0;
    if (n === 4 && b2b) a += table.b2b;
    a += table.combo[Math.max(0, Math.min(combo, table.combo.length - 1))];
    return a;
  }

  function init(seed, opts) {
    opts = opts || {};
    const startLevel = opts.startLevel || 1; // challenges force 1 on ?c= (like other cabinets lock their mode)
    const s = {
      tick: 0,
      mode: 'menu',            // menu | countdown | paused | playing | clearing | over
      prevMode: 'playing',
      grid: emptyGrid(),       // {gx,gy,type} | null
      cells: [],               // v1 G.cells — authoritative cell list (includes off-board gx<0 cells)
      bag: [], queue: [],
      hold: null, usedHold: false,
      piece: null,             // {type, n, cells, rot, px, py}
      score: 0, lines: 0, level: startLevel, startLevel: startLevel,
      combo: -1, b2bChain: 0, lastTetris: false,
      gravAcc: 0, lockT: 0, resets: 0, grounded: false, lowestY: 0,
      clearT: 0, clearRows: null,
      countT: 0, countI: -1, countSeq: ['3', '2', '1', 'GO'], countStep: .62, countFresh: true,
      time: 0,
      stats: { pieces: 0, tetrises: 0, maxCombo: 0, perfects: 0 },
      danger: false,
      kL: { h: false, t: 0, a: 0 }, kR: { h: false, t: 0, a: 0 },
      soft: false, lastDir: 0, _softPrev: false,
      events: [],              // per-tick renderer events (driver/renderer clears each step)
      _rng: mulberry32(seed >>> 0),
    };
    if (opts.versus) {
      s.vs = {
        pendingIn: [],   // {rows, hole} batches, oldest first (queueGarbage)
        sentTotal: 0,    // rows sent as attacks (after local cancel), for the end card
        recvTotal: 0,    // rows applied to this board
        table: opts.attackTable || JSON.parse(JSON.stringify(ATTACK_TABLE)), // clone: never share the frozen default
      };
    }
    return s;
  }

  // v1 resetGame() + startGame() state lines (DOM/audio stripped)
  function start(s) {
    s.grid = emptyGrid();
    s.cells = [];
    s.bag = []; s.queue = [];
    for (let i = 0; i < 5; i++) s.queue.push(bagDraw(s));
    s.hold = null; s.usedHold = false;
    s.piece = null;
    s.score = 0; s.lines = 0; s.level = s.startLevel;
    s.combo = -1; s.b2bChain = 0; s.lastTetris = false;
    s.gravAcc = 0; s.lockT = 0; s.resets = 0; s.grounded = false;
    s.time = 0; s.stats = { pieces: 0, tetrises: 0, maxCombo: 0, perfects: 0 };
    s.danger = false;
    s.kL = { h: false, t: 0, a: 0 }; s.kR = { h: false, t: 0, a: 0 }; s.soft = false; s.lastDir = 0; s._softPrev = false;
    s.countSeq = ['3', '2', '1', 'GO']; s.countStep = .62; s.countT = 0; s.countI = -1; s.countFresh = true;
    s.mode = 'countdown';
    s.tick = 0;
    s.events.length = 0;
    if (s.vs) { s.vs.pendingIn.length = 0; s.vs.sentTotal = 0; s.vs.recvTotal = 0; } // rematch on the same sim
  }

  // v1 pauseGame() (PLAYING/CLEARING only) — inputs cleared
  function pause(s) {
    if (s.mode !== 'playing' && s.mode !== 'clearing') return;
    s.prevMode = s.mode;
    s.mode = 'paused';
    s.kL.h = false; s.kR.h = false; s.soft = false; s.lastDir = 0;
  }

  // v1 resumeGame() → resumeCountdown(): one GO (0.5 s), then back to prevMode
  function resume(s) {
    if (s.mode !== 'paused') return;
    s.countSeq = ['GO']; s.countStep = .5; s.countT = 0; s.countI = -1; s.countFresh = false;
    s.mode = 'countdown';
  }

  // ---- v1 functions (state lines verbatim from 848b770; FX lines stripped) ----

  function bagDraw(s) {
    if (!s.bag.length) {
      s.bag = TYPES.slice();
      for (let i = s.bag.length - 1; i > 0; i--) {
        const j = Math.floor(s._rng() * (i + 1));
        [s.bag[i], s.bag[j]] = [s.bag[j], s.bag[i]];
      }
    }
    return s.bag.pop();
  }

  function fits(cells, px, py) {
    for (const [cx, cy] of cells) {
      const gx = px + cx, gy = py + cy;
      if (gx < 0 || gx >= COLS || gy >= ROWS) return false;
      if (gy >= 0 && s0.grid[gy][gx]) return false;
    }
    return true;
  }

  // module-scoped alias so fits/dropDist keep v1's single-arg shape
  let s0 = null;

  function dropDist() {
    if (!s0.piece) return 0; // no piece (between spawns / top-out): nothing to drop
    let d = 0;
    while (fits(s0.piece.cells, s0.piece.px, s0.piece.py + d + 1)) d++;
    return d;
  }

  function makePiece(type) {
    const def = PIECES[type];
    const px = type === 'I' ? 3 : type === 'O' ? 4 : 3, py = 0;
    const p = { type, n: def.n, cells: def.cells.map(c => [...c]), rot: 0, px, py };
    s0.piece = p;
    s0.gravAcc = 0; s0.lockT = 0; s0.resets = 0; s0.grounded = false; s0.lowestY = py;
    if (fits(p.cells, px, py + 1)) p.py++;
    s0.events.push({ t: 'spawn', type });
    return p;
  }

  function afterSuccessfulShift() {
    const p = s0.piece;
    if (p.py > s0.lowestY) { s0.lowestY = p.py; s0.resets = 0; }
    if (fits(p.cells, p.px, p.py + 1)) { s0.grounded = false; s0.lockT = 0; }
    else if (s0.resets < MAX_RESETS) { s0.lockT = 0; s0.resets++; }
  }

  function tryMove(dx) {
    const p = s0.piece;
    if (!p || s0.mode !== 'playing') return false;
    if (fits(p.cells, p.px + dx, p.py)) { p.px += dx; afterSuccessfulShift(); s0.events.push({ t: 'move' }); return true; }
    return false;
  }

  function tryRotate(dir) {
    const p = s0.piece;
    if (!p || s0.mode !== 'playing') return false;
    const nc = rotCells(p.cells, p.n, dir);
    const to = (p.rot + dir + 4) % 4;
    const kicks = p.type === 'O' ? [[0, 0]] : (p.type === 'I' ? K_I : K_J)[p.rot + '' + to];
    for (const [kx, ky] of kicks) {
      const nx = p.px + kx, ny = p.py - ky;
      if (fits(nc, nx, ny)) {
        p.cells = nc; p.rot = to; p.px = nx; p.py = ny;
        afterSuccessfulShift();
        s0.events.push({ t: 'rotate', dir });
        return true;
      }
    }
    return false;
  }

  function softStep() {
    const p = s0.piece;
    if (!p || s0.mode !== 'playing') return;
    if (fits(p.cells, p.px, p.py + 1)) { p.py++; addScore(1); s0.gravAcc = 0; afterSuccessfulShift(); s0.events.push({ t: 'soft' }); }
  }

  function hardDrop() {
    const p = s0.piece;
    if (!p || s0.mode !== 'playing') return;
    const d = dropDist();
    if (d > 0) { addScore(2 * d); p.py += d; }
    s0.events.push({ t: 'harddrop', rows: d });
    lockPiece();
  }

  function holdSwap() {
    if (s0.mode !== 'playing' || !s0.piece) return;
    if (s0.usedHold) { s0.events.push({ t: 'deny' }); return; }
    const cur = s0.piece.type;
    if (s0.hold) { const h = s0.hold; s0.hold = cur; makePiece(h); }
    else { s0.hold = cur; spawnNext(); }
    s0.usedHold = true;
    s0.events.push({ t: 'hold', type: cur });
  }

  function spawnNext() {
    const type = s0.queue.shift();
    s0.queue.push(bagDraw(s0));
    const p = makePiece(type);
    if (!fits(p.cells, p.px, p.py)) { s0.piece = null; gameOver(); return; }
  }

  function addScore(n) { s0.score += n; }

  function lockPiece() {
    const p = s0.piece;
    if (!p) return;
    s0.stats.pieces++;
    let lockOut = true;
    const locked = [];
    p.cells.forEach(([cx, cy]) => {
      const gx = p.px + cx, gy = p.py + cy;
      if (gy < 0) return;
      if (gy >= HIDDEN) lockOut = false;
      const cell = { gx, gy, type: p.type };
      s0.grid[gy][gx] = cell;
      s0.cells.push(cell);     // v1 G.cells.push — includes off-board (gx<0) cells
      locked.push(cell);
    });
    s0.piece = null;
    s0.usedHold = false;
    s0.events.push({
      t: 'lock',
      cells: p.cells.map(([cx, cy]) => [p.px + cx, p.py + cy]),
      locked: locked.map(c => [c.gx, c.gy]),
      cellsObj: locked,  // sim cell OBJECTS (renderer keys its visual Map on identity)
      pairs: PIECES[p.type].pairs,
      type: p.type,
    });
    if (lockOut) { gameOver(); return; }
    const full = [];
    for (let r = 0; r < ROWS; r++) if (s0.grid[r].every(c => c)) full.push(r);
    if (full.length) startClear(full);
    else {
      s0.combo = -1;
      applyGarbage();              // versus: non-clearing lock applies queued garbage
      if (s0.mode === 'over') return;
      updateDanger();
      spawnNext();
    }
  }

  function startClear(rows) {
    const n = rows.length;
    s0.mode = 'clearing'; s0.clearT = 0; s0.clearRows = rows;
    s0.clearDur = n === 4 ? CLEAR_DUR_TET : CLEAR_DUR; // tetris breather (v1 slow-mo, fixed ticks)
    s0.combo++; s0.stats.maxCombo = Math.max(s0.stats.maxCombo, s0.combo);
    let pts = [0, 100, 300, 500, 800][n] * s0.level;
    let b2b = false;
    if (n === 4) { s0.b2bChain = s0.lastTetris ? s0.b2bChain + 1 : 1; s0.lastTetris = true; s0.stats.tetrises++; if (s0.b2bChain >= 2) { pts = Math.floor(pts * 1.5); b2b = true; } }
    else { s0.b2bChain = 0; s0.lastTetris = false; }
    if (s0.combo >= 1) pts += 50 * s0.combo * s0.level;
    addScore(pts);
    s0.lines += n;
    const newLevel = s0.startLevel + Math.floor(s0.lines / 10);
    const leveled = newLevel > s0.level; s0.level = newLevel;
    const rowSet = new Set(rows);
    // v1 startClear VERBATIM: dying/survivors from the CELL LIST (G.cells), dying
    // marked (they stay in the list, v1 never removes them), grid REBUILT from
    // emptyGrid() with survivors re-inserted at shifted positions. An in-place row
    // shift leaves residue at old positions — this is not equivalent.
    const dying = s0.cells.filter(c => rowSet.has(c.gy));
    dying.forEach(c => { c.dying = true; s0.grid[c.gy][c.gx] = null; });
    const survivors = s0.cells.filter(c => !c.dying);
    s0.grid = emptyGrid();
    survivors.forEach(c => {
      const shift = rows.filter(r => r > c.gy).length;
      if (shift > 0) c.gy += shift;
      s0.grid[c.gy][c.gx] = c;
    });
    const perfect = survivors.length === 0;
    if (perfect) { addScore(2000 * s0.level); s0.stats.perfects++; }
    s0.events.push({ t: 'clear', n, rows, dying: dying.map(c => [c.gx, c.gy]), pts, b2b, combo: s0.combo, leveled, level: s0.level, perfect });
    if (s0.vs) {
      // counter/cancel: the gross attack cancels pendingIn oldest first (partial
      // batches shrink); the remainder is the outgoing attack the driver forwards.
      // A clear never applies garbage, so incoming rows just queue (breather-safe).
      const gross = attackFor(n, b2b, s0.combo, perfect, s0.vs.table);
      let out = gross;
      while (out > 0 && s0.vs.pendingIn.length) {
        const b0 = s0.vs.pendingIn[0];
        if (b0.rows <= out) { out -= b0.rows; s0.vs.pendingIn.shift(); }
        else { b0.rows -= out; out = 0; }
      }
      s0.vs.sentTotal += out;
      s0.events.push({ t: 'attack', lines: out, gross, n, b2b, combo: s0.combo, perfect });
    }
  }

  function finishClear() {
    s0.mode = 'playing';
    updateDanger();
    spawnNext();
  }

  // v1 updateDanger VERBATIM — scans the cell list (off-board cells count!), not the grid
  function updateDanger() {
    let minRow = ROWS;
    for (const c of s0.cells) if (!c.dying && c.gy < minRow) minRow = c.gy;
    const d = minRow <= 6 && s0.cells.length > 0;
    s0.danger = d;
  }

  function gameOver() {
    if (s0.mode === 'over') return;
    s0.piece = null;
    s0.mode = 'over';
    s0.events.push({ t: 'over' });
  }

  // v1 input handlers (state lines verbatim)
  function pressDir(dir) {
    if (s0.mode !== 'playing') return;
    const k = dir < 0 ? s0.kL : s0.kR;
    tryMove(dir); k.h = true; k.t = 0; k.a = 0; s0.lastDir = dir;
  }

  function releaseDir(dir) { (dir < 0 ? s0.kL : s0.kR).h = false; }

  // ---- Versus (V0) — garbage. All paths gate on s.vs (genesis lock). ----
  // Driver calls this when a `garbage` message arrives. Queues ONLY — the grid is
  // untouched until a non-clearing lock applies it. Replay log: {tick, g:[rows,hole]}.
  function queueGarbage(s, rows, hole) {
    if (!s.vs) return;
    s.vs.pendingIn.push({ rows: rows | 0, hole: hole | 0 });
  }

  // Apply up to 8 queued rows PER LOCK, across batches (oldest first; a partial
  // batch shrinks and keeps its hole). Guideline behaviour: a clearing lock HOLDS
  // incoming garbage, so this runs from lockPiece's no-clear branch only — never
  // from finishClear. Rebuild pattern mirrors startClear (shift the cell list,
  // rebuild the grid; no in-place shift). One {t:'garbage'} event per batch.
  function applyGarbage() {
    if (!s0.vs || !s0.vs.pendingIn.length) return;
    let applied = 0;
    while (applied < 8 && s0.vs.pendingIn.length) {
      const batch = s0.vs.pendingIn[0];
      const rows = Math.min(8 - applied, batch.rows);
      if (rows < batch.rows) batch.rows -= rows; else s0.vs.pendingIn.shift();
      // re-snapshot each pass: G cells from earlier batches shift with the rest
      const live = s0.cells.filter(c => !c.dying);
      live.forEach(c => { c.gy -= rows; });
      s0.grid = emptyGrid();
      live.forEach(c => { if (c.gy >= 0) s0.grid[c.gy][c.gx] = c; });
      for (let r = 0; r < rows; r++) {
        const gy = ROWS - 1 - r;
        for (let gx = 0; gx < COLS; gx++) {
          if (gx === batch.hole) continue;
          const cell = { gx, gy, type: 'G' };
          s0.cells.push(cell);
          s0.grid[gy][gx] = cell;
        }
      }
      s0.vs.recvTotal += rows;
      s0.events.push({ t: 'garbage', rows, hole: batch.hole });
      applied += rows;
    }
    if (s0.cells.some(c => !c.dying && c.gy < 0)) gameOver(); // top-out by garbage
  }

  function updateDAS() {
    if (s0.mode !== 'playing') return;
    for (const [dir, k] of [[-1, s0.kL], [1, s0.kR]]) {
      if (!k.h || (s0.kL.h && s0.kR.h && dir !== s0.lastDir)) continue;
      k.t += TICK;
      if (k.t > DAS) { k.a += TICK; let guard = 0; while (k.a > ARR && guard++ < 10) { k.a -= ARR; if (!tryMove(dir)) { k.a = 0; break; } } }
    }
  }

  // ---- 60 Hz step (v1 loop() mode logic, dt = TICK; timeScale excluded) ----

  function step(s, bits) {
    bits |= 0;
    s0 = s;
    const softNow = !!(bits & 16);
    // soft edge = level rising this tick (tracked EVERY tick, like the renderer's
    // physical key state — a keydown during countdown/clearing is a real edge that
    // v1 discards via its mode gate)
    const softEdge = softNow && !s._softPrev;
    s._softPrev = softNow;
    // v1's keyup handlers run UNCONDITIONALLY (any mode):
    if (!(bits & 2)) s.kL.h = false;
    if (!(bits & 8)) s.kR.h = false;
    if (!softNow) s.soft = false;
    if (s.mode === 'over' || s.mode === 'menu' || s.mode === 'paused') { s.tick++; return; }
    // EVENT PHASE — v1's keydown/pointer handlers run BEFORE the frame block
    // (v1: key event → rAF frame). hardDrop/holdSwap can lock+clear HERE, so the
    // mode chain below re-reads s.mode: a hard-drop clear runs its CLEARING block
    // in the same tick (v1 loop()'s else-if chain sees the new mode).
    if (s.mode === 'playing') {
      const lPress = bits & 1, rPress = bits & 4;
      const hard = bits & 32;
      const rotR = bits & 64, rotL = bits & 128;
      const hold = bits & 256;
      const tL = bits & 512, tR = bits & 1024;
      const softDrag = bits & 2048;
      if (lPress) pressDir(-1);
      if (rPress) pressDir(1);
      // press bits are EDGES (v1 keydown, PLAYING-gated inside pressDir); the
      // level clears at the top mirror v1's unconditional keyup handlers.
      if (softEdge) s.soft = true;  // v1: keydown, PLAYING-gated (we are in playing)
      // canvas-drag moves: immediate tryMove, DAS untouched (v1 pointermove loop)
      if (tL) tryMove(-1);
      if (tR) tryMove(1);
      if (rotR) tryRotate(1);
      if (rotL) tryRotate(-1);
      if (softDrag) softStep();
      if (hard) hardDrop();
      if (hold) holdSwap();
    }
    // FRAME PHASE — v1 loop() mode chain (mode re-read after the event phase)
    if (s.mode === 'countdown') {
      s.countT += TICK;
      const idx = Math.floor(s.countT / s.countStep);
      if (idx !== s.countI && idx < s.countSeq.length) {
        s.countI = idx;
        s.events.push({ t: s.countSeq[idx] === 'GO' ? 'go' : 'count' });
      }
      if (s.countT >= s.countStep * s.countSeq.length) {
        s.mode = s.countFresh ? 'playing' : s.prevMode;
        if (s.countFresh && !s.piece) spawnNext();
      }
    } else if (s.mode === 'playing') {
      s.time += TICK;
      updateDAS();
      const p = s.piece;
      if (p) {
        const spd = speedFor(s.level);
        const interval = s.soft ? Math.min(SOFT_INT, spd) : spd;
        s.gravAcc += TICK;
        let steps = 0;
        while (s.gravAcc >= interval && steps++ < 24) {
          s.gravAcc -= interval;
          if (fits(p.cells, p.px, p.py + 1)) {
            p.py++;
            if (s.soft) { addScore(1); s.events.push({ t: 'soft' }); }
            afterSuccessfulShift();
          } else { s.grounded = true; s.gravAcc = 0; break; }
        }
        if (s.grounded || !fits(p.cells, p.px, p.py + 1)) {
          s.grounded = true; s.lockT += TICK;
          if (s.lockT >= LOCK_DELAY) lockPiece();
        } else { s.lockT = 0; s.grounded = false; }
      }
    } else if (s.mode === 'clearing') {
      s.time += TICK;
      s.clearT += TICK;
      if (s.clearT >= (s.clearDur || CLEAR_DUR)) finishClear();
    }
    s.tick++;
  }

  const score = (s) => s.score;
  const done = (s) => (s.mode === 'over' ? 'over' : null);

  const api = {
    init, start, pause, resume, step, score, done,
    queueGarbage, attackFor, ATTACK_TABLE,
    fits: (state, cells, px, py) => { s0 = state; return fits(cells, px, py); },
    dropDist: (state) => { s0 = state; return dropDist(); },
    speedFor, PIECES, TYPES, K_J, K_I, rotCells,
    COLS, ROWS, HIDDEN, TICK, DAS, ARR, SOFT_INT, LOCK_DELAY, MAX_RESETS, CLEAR_DUR,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BioSim = api;
})(typeof window !== 'undefined' ? window : globalThis);
