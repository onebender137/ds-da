#!/usr/bin/env node
// Visibility / screen-lock pause-fidelity proof. Complements proof-driver.js (which drives
// __tl.pause()); this fires REAL visibilitychange events (document.hidden override) to exercise
// the actual handler at index.html:1855 — including the frozen-GO snap-out (goT>0 branch).
//
// Each run:
//   1. start, play a bit
//   2. LOCK DURING PLAY: hold a key, setHidden(true) -> pauseGame()+clearInput; verify PAUSED +
//      #pause overlay; press a key while paused; setHidden(false) (NO auto-resume); manual resume
//   3. LOCK DURING GO: ~100ms into the frozen GO (goT>0), hold a key, setHidden(true) -> snap out
//      of GO (goT=0, prevMode restored) + pause; verify we land on the pause overlay (not auto-
//      resumed behind the player's back); setHidden(false); manual resume; let GO expire
//   4. drive to game over; capture {seed, events, score, ticks, grid} -> JSONL
// compare-replays.js then replays each log against the pinned sim.
'use strict';
const { chromium } = require('playwright');
const fs = require('fs');
const D = '/home/coryr/.hermes/cache/scratch/bb-pause-repro';
const BASE = 'http://127.0.0.1:8899';
const N = parseInt(process.argv[2] || '10', 10);
const OUT = D + '/visibility-runs.jsonl';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function makeSpec(runIdx) {
  const rnd = mulberry32(0x9151510C + runIdx * 7919);
  const holds = ['left', 'right', 'soft'];
  const presses = ['space', 'left', 'right', 'rotR', 'rotL'];
  return {
    runIdx,
    holdPlay: rnd() < 0.75 ? holds[Math.floor(rnd() * holds.length)] : null,
    pressPause: rnd() < 0.55 ? presses[Math.floor(rnd() * presses.length)] : null,
    pressGO: rnd() < 0.55 ? ['space', 'left', 'rotR'][Math.floor(rnd() * 3)] : null,
    holdGO: rnd() < 0.6 ? holds[Math.floor(rnd() * holds.length)] : null,
    pauseMs: 300 + Math.floor(rnd() * 800),
    maxMs: 60000,
  };
}

async function pageDrive(page, spec) {
  return page.evaluate(async (spec) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const KEY = { left: 'ArrowLeft', right: 'ArrowRight', soft: 'ArrowDown', space: 'Space', rotR: 'ArrowUp', rotL: 'KeyZ' };
    // NB: event type must be 'keydown'/'keyup' — dispatching 'down'/'up' matched no
    // listener and failed silently inside an empty catch. No empty catch around input.
    const key = (name, type) => { window.dispatchEvent(new KeyboardEvent('key' + type, { code: KEY[name], cancelable: true, bubbles: true })); };
    const gmode = () => window.__bbGmode();
    const overlayVisible = () => { const p = document.getElementById('pause'); return !!p && !p.classList.contains('hidden'); };
    const gridCanon = () => { try { return JSON.stringify(window.__bbSim.state.grid.map((r) => r.map((c) => (c ? c.type : null)))); } catch (e) { return null; } };
    // real screen-lock / app-switch simulation: override document.hidden + fire visibilitychange
    const setHidden = (h) => {
      try {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
        document.dispatchEvent(new Event('visibilitychange'));
        return true;
      } catch (e) { return false; }
    };

    const errors = [];
    window.addEventListener('error', (e) => errors.push(String(e.message).slice(0, 120)));

    window.__dsdaStartRunLog();
    window.__tl.start();
    let g = 0;
    while (gmode() !== 'PLAYING' && g++ < 400) await sleep(50);
    if (gmode() !== 'PLAYING') return { ok: false, why: 'never-played', gmode: gmode() };

    const rnd = (function () { let a = (spec.runIdx + 1) * 2654435761; return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; })();

    const nudge = (d) => { window.__tl.move(d); window.dispatchEvent(new KeyboardEvent('keyup', { code: d > 0 ? 'ArrowRight' : 'ArrowLeft', cancelable: true, bubbles: true })); };
    const fitsAt = (grid, cells, px, py) => { for (let i = 0; i < cells.length; i++) { const gx = px + cells[i][0], gy = py + cells[i][1]; if (gx < 0 || gx > 9 || gy < 0 || gy > 21) return false; if (grid[gy][gx]) return false; } return true; };
    function botStep(st) {
      const grid = st.grid, piece = st.piece;
      if (!piece) return;
      const cells = piece.cells;
      let bestScore = -Infinity; const bestCols = [];
      for (let col = -2; col <= 7; col++) {
        let py = piece.py;
        if (!fitsAt(grid, cells, col, py)) continue;
        while (fitsAt(grid, cells, col, py + 1) && py < 21) py++;
        const g2 = grid.map((r) => r.slice());
        for (const c of cells) { const gx = col + c[0], gy = py + c[1]; if (gy >= 0 && gy < 22 && gx >= 0 && gx < 10) g2[gy][gx] = 1; }
        let clears = 0;
        for (let gy = 0; gy < 22; gy++) { let full = true; for (let gx = 0; gx < 10; gx++) if (!g2[gy][gx]) { full = false; break; } if (full) clears++; }
        let holes = 0, agg = 0;
        for (let gx = 0; gx < 10; gx++) { let seen = false; for (let gy = 0; gy < 22; gy++) { if (g2[gy][gx]) { if (!seen) { seen = true; agg += 22 - gy; } } else if (seen) holes++; } }
        const score = clears * 10000 - holes * 100 - agg;
        if (score > bestScore) { bestScore = score; bestCols.length = 0; bestCols.push(col); }
        else if (score === bestScore) bestCols.push(col);
      }
      let bestCol = bestCols.length ? bestCols[(rnd() * bestCols.length) | 0] : piece.px;
      if (rnd() < 0.04) bestCol = ((rnd() * 10) | 0) - 2;
      const px = piece.px;
      if (px < bestCol) nudge(1);
      else if (px > bestCol) nudge(-1);
      else window.__tl.hardDrop();
    }

    const R = { visPausePlay: false, noAutoResume: false, visPauseGO: false, landedOnPause: false, goExpiredToPlay: false };

    // warm-up: play ~1.2s so the board has some mass
    const tw = Date.now();
    while (Date.now() - tw < 1200 && gmode() === 'PLAYING') {
      const st = window.__bbSim.state;
      if (st && st.piece) botStep(st);
      await sleep(60);
    }

    // === LOCK #1: DURING PLAY ===
    if (spec.holdPlay) key(spec.holdPlay, 'down');
    await sleep(130);
    setHidden(true);                       // screen lock / app switch while PLAYING
    await sleep(70);
    R.visPausePlay = (gmode() === 'PAUSED' && overlayVisible());
    if (spec.pressPause) { key(spec.pressPause, 'down'); await sleep(80); key(spec.pressPause, 'up'); }
    await sleep(spec.pauseMs);
    setHidden(false);                      // app returns — handler must NOT auto-resume
    await sleep(70);
    R.noAutoResume = (gmode() === 'PAUSED' && overlayVisible());
    window.__tl.resume();                  // manual resume -> frozen GO
    await sleep(60);

    // === LOCK #2: DURING the frozen GO (goT>0) ===
    if (spec.holdGO) key(spec.holdGO, 'down');
    await sleep(100);                      // ~100ms into GO: goT ~0.4 (>0), sim still frozen
    setHidden(true);                       // lock DURING GO -> snap out (goT=0) + pause
    await sleep(70);
    R.visPauseGO = overlayVisible();       // landed on the pause overlay, not auto-resumed
    R.landedOnPause = (gmode() === 'PAUSED' && overlayVisible());
    if (spec.pressGO) { key(spec.pressGO, 'down'); await sleep(80); key(spec.pressGO, 'up'); }
    await sleep(180);
    setHidden(false);
    await sleep(60);
    window.__tl.resume();                  // resume from snap-out pause -> frozen GO
    await sleep(700);                      // let GO expire -> PLAYING
    R.goExpiredToPlay = (gmode() === 'PLAYING');
    if (spec.holdGO) key(spec.holdGO, 'up');
    if (spec.holdPlay) key(spec.holdPlay, 'up');
    await sleep(80);

    // drive to game over
    let steerStall = 0, lastPx = null;
    const t0 = Date.now();
    while (gmode() !== 'OVER' && gmode() !== 'OVER_ANIM' && Date.now() - t0 < spec.maxMs) {
      const st = window.__bbSim.state;
      if (st && st.piece) {
        if (lastPx === st.piece.px) steerStall++; else steerStall = 0;
        lastPx = st.piece.px;
        if (steerStall > 6) { window.__tl.hardDrop(); steerStall = 0; }
        else botStep(st);
      }
      await sleep(55 + Math.floor(rnd() * 45));
    }
    await sleep(300);
    let log = null;
    try { log = window.__dsdaGetRunLog(); } catch (e) { errors.push('getlog:' + e.message); }
    // leave the page in a visible state for the next run
    try { setHidden(false); } catch (e) {}
    const st = window.__tl.state();
    return {
      ok: gmode() === 'OVER' || gmode() === 'OVER_ANIM',
      gmode: gmode(), seed: log ? log.seed : null, events: log ? log.events : null,
      recScore: log ? log.score : null, recTicks: log ? log.ticks : null, simPhase: log ? log.phase : null,
      score: st.score, ticks: window.__bbSim.state.tick, linesCleared: st.lines,
      visPausePlay: R.visPausePlay, noAutoResume: R.noAutoResume, visPauseGO: R.visPauseGO,
      landedOnPause: R.landedOnPause, goExpiredToPlay: R.goExpiredToPlay,
      grid: gridCanon(), errors,
    };
  }, spec);
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader'] });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 160)));
  await page.goto(`${BASE}/games/bioblocks/index.html?cb=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__tl && window.__bbSim && window.__bbSim.state, { timeout: 45000 });

  fs.writeFileSync(OUT, '');
  let done = 0, okCount = 0;
  const tally = { visPausePlay: 0, noAutoResume: 0, visPauseGO: 0, landedOnPause: 0, goExpiredToPlay: 0 };
  const fh = fs.openSync(OUT, 'a');
  for (let i = 0; i < N; i++) {
    const spec = makeSpec(i);
    let res;
    try { res = await pageDrive(page, spec); }
    catch (e) {
      res = { ok: false, why: 'drive-threw: ' + String(e).slice(0, 160) };
      try {
        await page.goto(`${BASE}/games/bioblocks/index.html?cb=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(() => window.__tl && window.__bbSim && window.__bbSim.state, { timeout: 45000 });
      } catch (e2) {}
    }
    res.runIdx = i;
    fs.writeSync(fh, JSON.stringify(res) + '\n');
    done++;
    if (res.ok && res.events) okCount++;
    for (const k of Object.keys(tally)) if (res[k]) tally[k]++;
    console.log(`[vis ${i}] ok=${res.ok} gmode=${res.gmode} visPausePlay=${res.visPausePlay} noAutoResume=${res.noAutoResume} visPauseGO=${res.visPauseGO} landedOnPause=${res.landedOnPause} goExpired=${res.goExpiredToPlay} score=${res.score} err=${(res.errors||[]).length}`);
    try { await page.evaluate(() => window.__tl.toMenu()); } catch (e) {}
    await sleep(150);
  }
  fs.closeSync(fh);
  console.log(`\n[vis] COMPLETE ${done} runs, ${okCount} captured ok. pageErrors=${pageErrors.length}`);
  console.log('[vis] behavior tally:', JSON.stringify(tally));
  if (pageErrors.length) console.log('[vis] pageErrors sample:', pageErrors.slice(0, 5));
  await browser.close();
})().catch((e) => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1); });