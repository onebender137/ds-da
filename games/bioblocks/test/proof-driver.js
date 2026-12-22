#!/usr/bin/env node
// 200-seed pause-fidelity proof, driven through the REAL shipped page (no ?dev=1).
// Real rAF loop + real KeyboardEvents + real pauseGame/resumeGame + real recorder.
// Bot: flat-stack (steer each piece over the lowest column, then hard drop) so rows
// actually fill -> line clears happen; occasional bad moves so it still tops out.
// Each run: 1-3 pauses at random ticks (some wait for a line clear). The first pause
// ALWAYS RE-PRESSES a held key while frozen (pauseGame() drops it via clearInput, so a
// straight hold tests nothing) and holds it through resume, released only after the
// first live tick — the "pressed while frozen, STILL HELD when play resumes" bug case.
// Held soft keys get real auto-repeat keydowns (repeat:true ~15ms). Captures {seed,
// events, score, ticks, grid} -> JSONL; compare-replays.js replays each vs the sim.
'use strict';
const { chromium } = require('playwright');
const fs = require('fs');
const D = '/home/coryr/.hermes/cache/scratch/bb-pause-repro';
const BASE = 'http://127.0.0.1:8899';
const N = parseInt(process.argv[2] || '200', 10);
const WORKER = parseInt(process.argv[3] || '0', 10);
const NW = parseInt(process.argv[4] || '1', 10);
const HUNTER = process.argv[5] === 'hunter';
const TAG = HUNTER ? 'hunter' : 'runs';
const OUT = D + (NW > 1 ? `/proof-${TAG}-w${WORKER}.jsonl` : `/proof-${TAG}.jsonl`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function makeSpec(runIdx) {
  const rnd = mulberry32(0xB10B10C0 + runIdx * 7919);
  const numPauses = HUNTER ? 3 : 1 + Math.floor(rnd() * 3); // 1-3 (hunter: up to 3 clear-pauses)
  const holds = ['left', 'right', 'soft'];
  const presses = ['space', 'left', 'right', 'rotR', 'rotL'];
  const pauses = [];
  let t = 0;
  for (let i = 0; i < numPauses; i++) {
    t += (i === 0 ? 160 + Math.floor(rnd() * 40) : 120 + Math.floor(rnd() * 240));
    pauses.push({
      atTick: t,
      // first pause ALWAYS holds -> every run exercises held-while-frozen-through-resume
      hold: (i === 0 || rnd() < 0.55) ? holds[Math.floor(rnd() * holds.length)] : null,
      pressPause: rnd() < 0.5 ? presses[Math.floor(rnd() * presses.length)] : null,
      pressGO: rnd() < 0.3 ? ['space', 'left', 'rotR'][Math.floor(rnd() * 3)] : null,
      pauseMs: 300 + Math.floor(rnd() * 1200),
      waitForClear: HUNTER ? true : (i > 0 && rnd() < 0.45), // never the first pause (guarantee >=1 pause lands)
    });
  }
  return { runIdx, pauses, maxMs: HUNTER ? 70000 : 90000, hunter: HUNTER };
}

async function pageDrive(page, spec) {
  return page.evaluate(async (spec) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const KEY = { left: 'ArrowLeft', right: 'ArrowRight', soft: 'ArrowDown', space: 'Space', rotR: 'ArrowUp', rotL: 'KeyZ' };
    // NB: event type must be 'keydown'/'keyup' — the page listens for those. Dispatching
    // 'down'/'up' matches nothing and (wrapped in an empty catch) failed silently.
    const key = (name, type) => { window.dispatchEvent(new KeyboardEvent('key' + type, { code: KEY[name], cancelable: true, bubbles: true })); };
    // real keyboards auto-repeat a held key; ArrowDown has NO !e.repeat guard (index.html
    // ~1720), so a held soft key needs repeat:true keydowns or its drop timing goes stale
    let softRepeatTimer = null;
    const startSoftRepeat = () => { if (!softRepeatTimer) softRepeatTimer = setInterval(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowDown', repeat: true, cancelable: true, bubbles: true })); }, 15); };
    const stopSoftRepeat = () => { if (softRepeatTimer) { clearInterval(softRepeatTimer); softRepeatTimer = null; } };
    const gmode = () => window.__bbGmode();
    const tick = () => window.__dsdaTick();
    const gridCanon = () => { try { return JSON.stringify(window.__bbSim.state.grid.map((r) => r.map((c) => (c ? c.type : null)))); } catch (e) { return null; } };

    const errors = [];
    window.addEventListener('error', (e) => errors.push(String(e.message).slice(0, 120)));

    window.__dsdaStartRunLog();
    window.__tl.start();
    let g = 0;
    while (gmode() !== 'PLAYING' && g++ < 400) await sleep(50);
    if (gmode() !== 'PLAYING') return { ok: false, why: 'never-played', gmode: gmode() };

    const rnd = (function () { let a = (spec.runIdx + 1) * 2654435761; return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; })();

    // single-column nudge: press edge + immediate release (no DAS overshoot)
    const nudge = (d) => {
      window.__tl.move(d);
      window.dispatchEvent(new KeyboardEvent('keyup', { code: d > 0 ? 'ArrowRight' : 'ArrowLeft', cancelable: true, bubbles: true }));
    };
    const fitsAt = (grid, cells, px, py) => {
      for (let i = 0; i < cells.length; i++) { const gx = px + cells[i][0], gy = py + cells[i][1]; if (gx < 0 || gx > 9 || gy < 0 || gy > 21) return false; if (grid[gy][gx]) return false; }
      return true;
    };
    // flat-stack bot: evaluate every column at the current rotation, pick the placement
    // that clears the most lines, else fewest holes / lowest aggregate height; steer there, drop.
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
      let bestCol = bestCols.length ? bestCols[(rnd() * bestCols.length) | 0] : piece.px; // random among optimal -> spreads
      if (rnd() < 0.04) bestCol = ((rnd() * 10) | 0) - 2; // occasional suboptimal -> holes -> eventual topout
      const px = piece.px;
      if (px < bestCol) nudge(1);
      else if (px > bestCol) nudge(-1);
      else window.__tl.hardDrop();
    }

    async function doPause(P) {
      if (P.hold) { key(P.hold, 'down'); holdsFired++; if (P.hold === 'soft') startSoftRepeat(); }
      await sleep(130);
      try { window.__tl.pause(); } catch (e) { errors.push('pause:' + e.message); }
      await sleep(60);
      if (P.pressPause) { pressPauseFired++; key(P.pressPause, 'down'); await sleep(90); key(P.pressPause, 'up'); }
      await sleep(P.pauseMs);
      // THE BUG CASE: RE-PRESS while frozen. pauseGame() already dropped the held key
      // (clearInput), so holding straight through tests nothing — the key has to be
      // pressed AGAIN during the freeze, then held through resume.
      if (P.hold) {
        if (P.hold === 'soft') stopSoftRepeat();
        key(P.hold, 'up'); await sleep(50);
        key(P.hold, 'down'); if (P.hold === 'soft') startSoftRepeat();
        await sleep(60);
      }
      const ticksBeforeResume = tick();
      try { window.__tl.resume(); } catch (e) { errors.push('resume:' + e.message); }
      if (P.pressGO) { pressGOFired++; await sleep(120); key(P.pressGO, 'down'); await sleep(90); key(P.pressGO, 'up'); }
      // held through resume: release only after the game is live again (first live tick
      // steps), a few ticks later, so the release lands after the boundary.
      if (P.hold) {
        let waited = 0, sawLiveTick = false;
        while (waited < 3000) {
          const gm2 = gmode();
          if (gm2 === 'OVER' || gm2 === 'OVER_ANIM') break; // topped out mid-hold — still counts
          if (gm2 === 'PLAYING' && tick() > ticksBeforeResume) { sawLiveTick = true; break; }
          await sleep(20); waited += 20;
        }
        heldAtResume++; if (sawLiveTick) heldAtResumeLive++;
        await sleep(60 + Math.floor(rnd() * 140)); // a few live ticks, key still held
        key(P.hold, 'up'); if (P.hold === 'soft') stopSoftRepeat();
      } else {
        await sleep(680);
      }
      await sleep(80);
    }

    let pi = 0;
    let waitClearUntil = 0;
    let clearPauses = 0;
    let holdsFired = 0, pressPauseFired = 0, pressGOFired = 0, heldAtResume = 0, heldAtResumeLive = 0;
    let steerStall = 0, lastPx = null;
    const t0 = Date.now();
    while (gmode() !== 'OVER' && gmode() !== 'OVER_ANIM' && Date.now() - t0 < spec.maxMs) {
      const curTick = tick();
      const gm = gmode();
      const P = spec.pauses[pi];
      if (spec.hunter) {
        // hunter mode: fire the pause DURING the CLEARING window — the tricky
        // mid-line-clear case — so every clear in the run yields a clear-pause.
        if (P && gm === 'CLEARING') { clearPauses++; pi++; await doPause(P); continue; }
      } else if (P && curTick >= P.atTick) {
        const inClear = gm === 'CLEARING';
        if (P.waitForClear && !inClear) {
          if (waitClearUntil === 0) waitClearUntil = Date.now() + 7000;
          if (Date.now() < waitClearUntil) { /* keep driving toward a clear */ }
          else { waitClearUntil = 0; pi++; await doPause(P); continue; }
        } else {
          waitClearUntil = 0; if (inClear) clearPauses++; pi++; await doPause(P); continue;
        }
      }
      const st = window.__bbSim.state;
      if (st && st.piece) {
        // stall guard: if px stuck for a while, force a drop
        if (lastPx === st.piece.px) steerStall++; else steerStall = 0;
        lastPx = st.piece.px;
        if (steerStall > 6) { window.__tl.hardDrop(); steerStall = 0; }
        else botStep(st);
      }
      await sleep(waitClearUntil > 0 ? 25 : 55 + Math.floor(rnd() * 45));
    }

    await sleep(300);
    let log = null;
    try { log = window.__dsdaGetRunLog(); } catch (e) { errors.push('getlog:' + e.message); }
    // count HELD BITS in the recorded log (2=left, 8=right, 16=soft) — proof the keys
    // actually registered in the sim, not merely that key() was called
    let hbLeft = 0, hbRight = 0, hbSoft = 0;
    if (log && log.events) { for (const ev of log.events) { const b = ev[1] | 0; if (b & 2) hbLeft++; if (b & 8) hbRight++; if (b & 16) hbSoft++; } }
    stopSoftRepeat();
    const st = window.__tl.state();
    return {
      ok: gmode() === 'OVER' || gmode() === 'OVER_ANIM',
      gmode: gmode(), seed: log ? log.seed : null, events: log ? log.events : null,
      recScore: log ? log.score : null, recTicks: log ? log.ticks : null, simPhase: log ? log.phase : null,
      score: st.score, ticks: window.__bbSim.state.tick, pausesFired: pi, linesCleared: st.lines,
      clearPauses, holdsFired, pressPauseFired, pressGOFired, heldAtResume, heldAtResumeLive, heldBitsLeft: hbLeft, heldBitsRight: hbRight, heldBitsSoft: hbSoft, grid: gridCanon(), errors,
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
  const fh = fs.openSync(OUT, 'a');
  for (let i = WORKER; i < N; i += NW) {
    const spec = makeSpec(i);
    let res;
    try { res = await pageDrive(page, spec); }
    catch (e) {
      res = { ok: false, why: 'drive-threw: ' + String(e).slice(0, 160) };
      // page may be wedged — reload to recover for the next run
      try {
        await page.goto(`${BASE}/games/bioblocks/index.html?cb=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(() => window.__tl && window.__bbSim && window.__bbSim.state, { timeout: 45000 });
      } catch (e2) {}
    }
    res.runIdx = i;
    fs.writeSync(fh, JSON.stringify(res) + '\n');
    done++;
    if (res.ok && res.events) okCount++;
    if (done % 5 === 0 || i >= N - NW) console.log(`[proof w${WORKER}] ${done} runs done, ${okCount} captured ok, pageErrors=${pageErrors.length}`);
    try { await page.evaluate(() => window.__tl.toMenu()); } catch (e) {}
    await sleep(150);
  }
  fs.closeSync(fh);
  console.log(`[proof w${WORKER}] COMPLETE ${done} runs, ${okCount} with logs. pageErrors=${pageErrors.length}`);
  if (pageErrors.length) console.log('[proof] pageErrors sample:', pageErrors.slice(0, 5));
  await browser.close();
})().catch((e) => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1); });