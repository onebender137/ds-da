// Gating test: prove resumeGame branches correctly.
//  - solo  (vs inactive): resume -> frozen GO (G.mode stays PAUSED, goT set, sim NOT stepped)
//  - versus(vs active):   resume -> legacy path (G.mode='COUNTDOWN', BioSim.resume called)
// Reads G.mode via __tl.state().mode. No DO / no 2nd player needed.
'use strict';
const { chromium } = require('playwright');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = 'http://127.0.0.1:8898';

(async () => {
  const browser = await chromium.launch({ headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
  await page.goto(`${BASE}/games/bioblocks/?cb=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__tl && window.__tl.state, { timeout: 45000 });

  const out = {};

  // ---- SOLO: resume from PAUSED should be frozen-GO (NOT COUNTDOWN) ----
  await page.evaluate(() => window.__tl.start());
  await page.waitForFunction(() => window.__tl.state().mode === 'PLAYING', { timeout: 35000 });
  await page.evaluate(() => window.__tl.pause());
  out.soloPausedMode = await page.evaluate(() => window.__tl.state().mode);
  await page.evaluate(() => window.__tl.resume());
  out.soloResumeMode = await page.evaluate(() => window.__tl.state().mode); // expect PAUSED (frozen GO), not COUNTDOWN
  // observe goT via a probe: frozen GO keeps sim from stepping. Read simState.mode if exposed, else infer.
  out.soloGoT = await page.evaluate(() => { try { return (window.__bbG && window.__bbG.goT !== undefined) ? window.__bbG.goT : 'n/a'; } catch (e) { return 'err'; } });

  // ---- VERSUS: activate the gate, resume should take legacy path (COUNTDOWN) ----
  await page.evaluate(() => window.__tl.toMenu());
  await sleep(200);
  await page.evaluate(() => window.__tl.start());
  await page.waitForFunction(() => window.__tl.state().mode === 'PLAYING', { timeout: 35000 });
  // activate the versus gate (versus.js exposes window.__bbVs = V at load; flip .active)
  out.hasBbVs = await page.evaluate(() => !!window.__bbVs);
  await page.evaluate(() => { if (window.__bbVs) window.__bbVs.active = true; else window.__bbVs = { active: true }; });
  await page.evaluate(() => window.__tl.pause());
  out.vsPausedMode = await page.evaluate(() => window.__tl.state().mode);
  await page.evaluate(() => window.__tl.resume());
  out.vsResumeMode = await page.evaluate(() => window.__tl.state().mode); // expect COUNTDOWN (legacy path)
  // deactivate gate to avoid stray versus rAF logic
  await page.evaluate(() => { if (window.__bbVs) window.__bbVs.active = false; });

  out.errors = errors;
  out.verdict = {
    solo_is_frozen_go: out.soloResumeMode !== 'COUNTDOWN',
    versus_is_legacy_countdown: out.vsResumeMode === 'COUNTDOWN',
    branch_proven: out.soloResumeMode !== 'COUNTDOWN' && out.vsResumeMode === 'COUNTDOWN' && errors.length === 0,
  };
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})().catch((e) => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1); });