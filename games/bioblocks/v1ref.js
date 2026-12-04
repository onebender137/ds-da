// v1ref.js — slices the REAL v1 games/bioblocks/index.html (main @ 848b770, pre-sim) into a
// Node vm with THREE/DOM/audio stubbed, so sim.test.js can run the actual game logic and
// compare it against sim.js tick-by-tick at 60 Hz.
//
// Extraction: the game's own constants/functions are pulled VERBATIM from the source by
// brace-matched slicing (no transcription). The per-frame mode logic is sliced from loop()
// between its `/* ---- mode logic ---- */` and `/* ---- piece animation ---- */` markers —
// everything between is pure state (rendering/FX animation is outside the slice).
//
// The ONE intentional deviation: v1's cosmetic slow-mo (`G.timeScale=.32` in startClear,
// lerped back over ~1 s) is replaced by the agreed fixed-tick tetris breather
// (CLEAR_DUR .44 -> .6 for n===4, i.e. 36 ticks ≈ v1's ~598 ms of real time).
// Bender's call 2026-12-03: KEEP THE BREATHER, in-sim, replay-exact. The residual
// post-clear slow-mo stretch (~135 ms spread over the following second) is not
// modeled — sub-tick per frame, imperceptible. The timeScale lerp stays, no-op at 1.0.
// v1 Math.random (bag shuffles only) is patched to mulberry32(seed) so runs are
// reproducible; the sim consumes the identical stream in the identical order.

'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execSync } = require('child_process');

const SHA = '848b770'; // v1 main sha (pre-sim extraction)
const REPO = path.join(__dirname, '..', '..');

const src = execSync(`git -C ${JSON.stringify(REPO)} show ${SHA}:games/bioblocks/index.html`,
  { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });

function sliceBalanced(start) {
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}
function fn(name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error('fn not found: ' + name);
  return sliceBalanced(start);
}
function constLine(name) {
  const m = src.match(new RegExp(`^const ${name}=[^\\n]*\\n`, 'm'));
  if (!m) throw new Error('const not found: ' + name);
  return m[0];
}
function constBalanced(name) {
  const start = src.indexOf(`const ${name}=`);
  if (start < 0) throw new Error('const not found: ' + name);
  return sliceBalanced(start);
}
function block(from, to) {
  const a = src.indexOf(from), b = src.indexOf(to);
  if (a < 0 || b < 0 || b < a) throw new Error('block markers not found: ' + from + ' / ' + to);
  return src.slice(a, b);
}

const piecesSrc = constBalanced('PIECES');
const pairsLoop = sliceBalanced(src.indexOf('for(const t of TYPES){'));
const kj = constBalanced('K_J'), ki = constBalanced('K_I');
const gridSrc = constBalanced('G');
const modeLogic = block(' /* ---- mode logic ---- */', ' /* ---- piece animation ---- */');

function listener(name) {
  const start = src.indexOf(`window.addEventListener('${name}'`);
  if (start < 0) throw new Error('listener not found: ' + name);
  return sliceBalanced(src.indexOf('e=>{', start));
}
const keydownBody = listener('keydown').replace(/^e=>\{/, '').replace(/\}$/, '');
const keyupBody = listener('keyup').replace(/^e=>\{/, '').replace(/\}$/, '');

const fns = [
  'emptyGrid', 'bagDraw', 'fits', 'dropDist', 'makePiece', 'releasePiece', 'syncPieceTargets',
  'afterSuccessfulShift', 'tryMove', 'tryRotate', 'softStep', 'hardDrop', 'holdSwap', 'spawnNext',
  'addScore', 'lockPiece', 'releaseBondObj', 'startClear', 'finishClear', 'updateDanger', 'gameOver',
  'updateDAS', 'pressDir', 'releaseDir', 'clearInput', 'pauseGame', 'resumeGame', 'startGame',
  'resumeCountdown', 'resetGame', 'computeGhost', 'typingInInput',
].map(fn).join('\n');

// slow-mo -> fixed tetris breather (matches sim.js CLEAR_DUR_TET); CLEAR_DUR becomes
// mutable so startClear can extend it and finishClear resets it
const startClearNeutral = fns.includes('function startClear') ? fns
  .replace(/if\(n===4&&!RM\)G\.timeScale=\.32;/, 'if(n===4&&!RM)CLEAR_DUR=.6;')
  .replace('function finishClear(){', 'function finishClear(){CLEAR_DUR=.44;')
  : (() => { throw new Error('slow-mo line not found in startClear'); })();

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeV3() {
  return {
    x: 0, y: 0, z: 0,
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; },
    clone() { return makeV3().copy(this); },
    add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; },
    lerp(v, t) { this.x += (v.x - this.x) * t; this.y += (v.y - this.y) * t; this.z += (v.z - this.z) * t; return this; },
  };
}
const makeColor = () => ({ copy() { return this; }, lerp() { return this; }, set() { return this; }, offsetHSL() { return this; } });
const makeEl = () => ({
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  style: {}, textContent: '', innerHTML: '', offsetWidth: 100,
  getAnimations: () => [], setPointerCapture() {}, appendChild() {}, addEventListener() {},
  focus() {}, blur() {}, value: '',
});

function create(seed, opts) {
  opts = opts || {};
  const gRef = [null];
  const ctx = {
    console,
    Math: Object.assign(Object.create(Math), { random: mulberry32(seed) }),
    document: {
      activeElement: null,
      documentElement: { style: { setProperty() {} } },
      createElement: makeEl, getElementById: makeEl, querySelector: makeEl,
      addEventListener() {},
    },
    matchMedia: () => ({ matches: false }),
    store: { get: (k, d) => (k === 'bioblocks_lv' ? (opts.startLevel || 1) : d), set() {}, del() {} },
    // THREE stubs (only what the sliced code touches)
    THREE: {
      Group: class { constructor() { this.position = makeV3(); } add() {} remove() {} },
      Vector3: class { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
        set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
        copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
        clone() { return new THREE.Vector3(this.x, this.y, this.z); }
        add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; } },
      Color: class { copy() { return this; } lerp() { return this; } },
    },
    $: makeEl,
    audio: new Proxy({}, { get: () => () => {} }), // swallows every v1 audio.* call
    // FX / mesh pool stubs
    acquireAtom: () => ({ mesh: { position: makeV3(), scale: { setScalar() {}, set() {} }, visible: true },
      sprite: { position: makeV3(), scale: { set() {} }, visible: true } }),
    acquireRing: () => ({}), releaseRing() {}, acquireBond: () => ({ mesh: {} }),
    releaseBond() {}, releaseAtom() {},
    fireRing() {}, fireStreak() {}, burst() {}, flashScreen() {}, addTrauma() {}, fxLater() {},
    clearFxTimeouts() {},
    rings: [], streaks: [],
    pData: { life: new Float32Array(220) }, pGeo: { attributes: { aLife: { needsUpdate: false } } },
    CLEAR_CSS: { 1: '#9dff20', 2: '#ffdf3d', 3: '#ff4757', 4: '#00e5ff' },
    CLEAR_NAMES: { 1: 'SINGLE BOND', 2: 'DOUBLE BOND', 3: 'TRIPLE BOND', 4: 'TETRA-REACT' },
    fmt: (n) => String(n), fmtTime: (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`,
    rand: (a, b) => a,
    best: 0,
    pieceLayer: { add() {}, remove() {} }, atomLayer: {}, bondLayer: {}, fxLayer: {},
    ghostVisible: true, ghostGroup: { visible: true }, ghostTarget: makeV3(),
    ghostLines: { geometry: { attributes: { position: { setXYZ() {}, needsUpdate: false } }, setDrawRange() {} },
      material: { color: { set() {} } } },
    ghostAtoms: [0, 1, 2, 3].map(() => ({ position: makeV3() })),
    ghostMat: {},
    desaturables: [],
    railStripMatL: { emissive: makeColor() }, railStripMatR: { emissive: makeColor() },
    topBarMat: { emissiveIntensity: 0 },
    // UI refresh stubs (state-neutral)
    refreshSpecimen() {}, refreshQueue() {}, refreshStats() {}, refreshBadges() {},
    refreshHold() {}, refreshPauseBtn() {}, refreshAll() {}, showBanner() {}, popup() {},
    showGameOver() { gRef[0].mode = 'OVER'; },
    track() {}, doOverSave() {}, toggleMute() {},
  };
  vm.createContext(ctx);

  const program = [
    'const COLS=10, ROWS=22, HIDDEN=2, FOV=42;',
    'const DAS=.16, ARR=.038, SOFT_INT=.06, LOCK_DELAY=.5, MAX_RESETS=15; let CLEAR_DUR=.44; // tetris breather mutates it',
    'const speedFor=lv=>Math.max(.016,Math.pow(.8-(lv-1)*.007,lv-1));',
    piecesSrc,
    'const TYPES=Object.keys(PIECES);',
    pairsLoop,
    'const rotCells=(cells,n,dir)=>cells.map(([x,y])=>dir===1?[n-1-y,x]:[y,n-1-x]);',
    kj, ki,
    'const lerp=(a,b,t)=>a+(b-a)*t;',
    'const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));',
    'const wx=x=>x-4.5; const wy=r=>11.5-r;',
    'const RM=matchMedia("(prefers-reduced-motion: reduce)").matches;',
    gridSrc,
    'const inp={l:{h:false,t:0,a:0},r:{h:false,t:0,a:0},soft:false,lastDir:0};',
    startClearNeutral,
    'function onKey(e){ ' + keydownBody + ' }',
    'function onKeyUp(e){ ' + keyupBody + ' }',
    'function __testPiece(type,rot,px,py){ const def=PIECES[type]; let cells=def.cells.map(c=>[...c]); for(let i=0;i<rot;i++)cells=rotCells(cells,def.n,1); const atoms=[]; for(let i=0;i<def.cells.length;i++)atoms.push(acquireAtom(type)); return {type,def,cells,rot,px,py,group:new THREE.Group(),atoms,bonds:[],rings:[],target:new THREE.Vector3()}; }',
    'function frameUpdate(dtRaw){ const dt=dtRaw*G.timeScale;' + modeLogic + ' }',
  ].join('\n');

  vm.runInContext(program, ctx);
  // const/let bindings live in the context's lexical environment, not on the object
  const { G, inp } = vm.runInContext('({G, inp})', ctx);
  gRef[0] = G;
  const onKey = ctx.onKey, onKeyUp = ctx.onKeyUp, frameUpdate = ctx.frameUpdate;
  const tryMove = ctx.tryMove, softStep = ctx.softStep, tryRotate = ctx.tryRotate;
  const hardDrop = ctx.hardDrop, holdSwap = ctx.holdSwap;
  const lerp = vm.runInContext('lerp', ctx);

  return {
    rawMode() { return G.mode; },
    rawG() { return G; },
    state() {
      return {
        mode: (G.mode === 'OVER_ANIM' || G.mode === 'OVER') ? 'over' : G.mode.toLowerCase(),
        grid: G.grid.map(row => row.map(c => (c ? c.type : null))),
        bag: [...G.bag], queue: [...G.queue],
        hold: G.hold, usedHold: G.usedHold,
        piece: G.piece ? { type: G.piece.type, rot: G.piece.rot, px: G.piece.px, py: G.piece.py,
          cells: G.piece.cells.map(c => [...c]) } : null,
        score: G.score, lines: G.lines, level: G.level,
        combo: G.combo, b2bChain: G.b2bChain, lastTetris: G.lastTetris,
        gravAcc: G.gravAcc, lockT: G.lockT, resets: G.resets,
        grounded: G.grounded, lowestY: G.lowestY,
        clearT: G.clearT, countT: G.countT, countI: G.countI,
        time: G.time,
        stats: { ...G.stats },
        danger: G.danger,
        das: { lh: inp.l.h, lt: inp.l.t, la: inp.l.a, rh: inp.r.h, rt: inp.r.t, ra: inp.r.a,
          soft: inp.soft, lastDir: inp.lastDir },
      };
    },
    tick(events, frame = true) {
      for (const ev of events) {
        if (ev.t === 'keydown') onKey({ code: ev.code, repeat: !!ev.repeat, preventDefault() {} });
        else if (ev.t === 'keyup') onKeyUp({ code: ev.code, preventDefault() {} });
        else if (ev.t === 'drag') for (let i = 0; i < ev.cells; i++) tryMove(ev.dir);
        else if (ev.t === 'softdrag') softStep();
        else if (ev.t === 'rot') tryRotate(ev.dir);
        else if (ev.t === 'hard') hardDrop();
        else if (ev.t === 'hold') holdSwap();
      }
      if (!frame) return;
      const dtRaw = 1 / 60;
      G.timeScale = lerp(G.timeScale, 1, 1 - Math.exp(-dtRaw * 4)); // v1 loop() line (no-op at 1.0)
      frameUpdate(dtRaw);
    },
    // direct controls (mirrors window key handlers the bot would send)
    keydown(code) { onKey({ code, repeat: false, preventDefault() {} }); },
    keyup(code) { onKeyUp({ code, preventDefault() {} }); },
    // test hook: build a logic-compatible piece (for scripted board setups)
    testPiece: (type, rot, px, py) => vm.runInContext(`__testPiece(${JSON.stringify(type)}, ${rot}, ${px}, ${py})`, ctx),
  };
}

module.exports = { create, SHA, mulberry32 };
