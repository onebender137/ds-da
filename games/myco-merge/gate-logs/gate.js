#!/usr/bin/env node
/*
 * MYCO MERGE multi-engine determinism gate.
 *
 * For a batch of (seed, botSeed) pairs, a deterministic bot is driven tick-by-tick
 * (60 Hz) in THREE real browsers (Chromium, Firefox, WebKit) via the page's
 * ?dev=1 harness (__myco.freeze/tick/state), AND in Node (the reference). Every
 * engine's input log + final score must be identical, and each log must replay
 * to the same score in Node. Proves the in-page sim.js is engine-deterministic
 * and replay-verifiable — the bar for flipping a challenge to verify_mode='replay'.
 */
'use strict';
const { chromium, firefox, webkit } = require('playwright');
const SIM = require(require('path').join(__dirname, '..', 'sim.js'));
const BASE = 'http://127.0.0.1:8899/games/myco-merge/index.html?dev=1';

function mulberry32(a){ return function(){ a|=0; a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a);
  t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; }; }

// Node reference: drive the bot in Node, return { log, score, step, over }.
function nodeRun(seed, botSeed){
  const s = SIM.create(seed); const brng = mulberry32(botSeed>>>0); let g=0;
  while(!s.over && g<6*3600*60){ g++;
    if(s.shakes>0 && brng()<0.02) SIM.shake(s);
    if(s.cool===0){ let t=null; for(const b of s.bodies) if(b.t===s.cur && b.age>15 && (!t||b.y>t.y)) t=b;
      const x=(t&&brng()<0.8)?t.x+(brng()-0.5)*10:20+brng()*(SIM.W-40); SIM.drop(s,x); }
    SIM.step(s); s.events.length=0; }
  return { log: s.log.slice(), score: s.score, step: s.step, over: s.over };
}
function nodeReplay(seed, log){ const s = SIM.replay(seed, log, 6*3600*60); return { score: s.score, step: s.step, over: s.over }; }

// The in-page bot (runs entirely inside one evaluate — no per-tick round-trips).
const BOT_FN = ({ seed, botSeed }) => {
  function mulberry32(a){ a|=0; return function(){ a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a);
    t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; }; }
  const M = window.__myco;
  M.freeze(true);
  M.start(seed, false);
  const brng = mulberry32(botSeed>>>0);
  let g = 0;
  while (g < 6*3600*60){
    const st = M.state();
    if (st.over) break;
    const acts = [];
    if (st.shakes>0 && brng()<0.02) acts.push({type:'shake'});
    if (st.cool===0){
      let target=null;
      for (const b of st.bodies) if (b.t===st.cur && b.age>15 && (!target||b.y>target.y)) target=b;
      const x = (target && brng()<0.8) ? target.x+(brng()-0.5)*10 : 20+brng()*340;
      acts.push({type:'drop', x});
    }
    M.tick(acts);
    g++;
  }
  const fin = M.state();
  return { log: fin.log, score: fin.score, step: fin.step, over: fin.over };
};

const BATCH = [];
const seeds = [20261213, 20261214, 1, 42, 123456789, 987654321, 777777, 31337];
for (let b=0; b<seeds.length; b++) BATCH.push({ seed: seeds[b], botSeed: 1000 + b*7919 });

async function runEngine(name, factory, args){
  const browser = await factory.launch({ headless: true, args: args || [] });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForFunction('window.__myco && window.__myco.dev === true', null, { timeout: 15000 });
  const results = {};
  for (const { seed, botSeed } of BATCH){
    const r = await page.evaluate(BOT_FN, { seed, botSeed });
    results[seed + ':' + botSeed] = r;
  }
  await browser.close();
  return { results, errors };
}

(async () => {
  // Node reference for all runs
  const node = {};
  for (const { seed, botSeed } of BATCH) node[seed+':'+botSeed] = nodeRun(seed, botSeed);

  const engines = {};
  for (const [name, factory] of [['chromium',chromium],['firefox',firefox],['webkit',webkit]]){
    const t0 = Date.now();
    // swiftshader GL args are Chromium-only; firefox/webkit run fine without.
    // --no-zygote avoids the D-Bus/zygote flake in this container.
    const args = name === 'chromium' ? ['--use-gl=angle','--use-angle=swiftshader','--no-zygote'] : [];
    let attempt = 0, results, errors;
    while (true) {
      attempt++;
      try {
        ({ results, errors } = await runEngine(name, factory, args));
        break;
      } catch (e) {
        if (attempt >= 3) throw e;
        console.error(`[${name}] attempt ${attempt} failed (${String(e).slice(0,80)}) — retrying`);
        await new Promise(r => setTimeout(r, 1500));
      }
    }
    engines[name] = { results, errors, ms: Date.now()-t0 };
    console.error(`[${name}] ${BATCH.length} runs in ${Date.now()-t0}ms, pageerrors=${errors.length}` + (errors.length? ' :: '+errors.slice(0,3).join(' | '):''));
  }

  // Compare: for each run, all engines' log+score must equal the Node reference,
  // and each log must replay to the same score in Node.
  let pass=0, fail=0; const rows=[];
  for (const { seed, botSeed } of BATCH){
    const k = seed+':'+botSeed;
    const ref = node[k];
    const row = { seed, botSeed, nodeScore: ref.score, nodeTicks: ref.step, nodeLogN: ref.log.length };
    let ok = true;
    for (const name of ['chromium','firefox','webkit']){
      const e = engines[name].results[k];
      row[name+'Score'] = e.score; row[name+'Ticks'] = e.step; row[name+'LogN'] = e.log.length;
      const logSame = JSON.stringify(e.log) === JSON.stringify(ref.log);
      const scoreSame = e.score === ref.score;
      row[name+'LogSame'] = logSame; row[name+'ScoreSame'] = scoreSame;
      if (!logSame || !scoreSame) ok = false;
    }
    // replay each engine's log in Node
    for (const name of ['chromium','firefox','webkit']){
      const e = engines[name].results[k];
      const rep = nodeReplay(seed, e.log);
      row[name+'Replay'] = rep.score;
      if (rep.score !== e.score) ok = false;
    }
    row.ok = ok;
    if (ok) pass++; else fail++;
    rows.push(row);
  }
  const out = { pass, fail, total: rows.length, engines: Object.fromEntries(Object.entries(engines).map(([n,v])=>[n,{ms:v.ms,pageerrors:v.errors.length}])), rows };
  console.log(JSON.stringify(out, null, 1));
  process.exit(fail?1:0);
})();
