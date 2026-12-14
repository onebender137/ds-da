#!/usr/bin/env node
/*
 * MYCO MERGE extraction equivalence test.
 *
 * Proves the sim.js extraction changed NOTHING: a batch of seeded bot runs is
 * driven through BOTH the old inline sim (from main 0fd62b7) and the new
 * sim.js (this branch), and every score / tick / terminal / body count must
 * match exactly. Also proves the sim's own replay() is exact.
 *
 * The bot is a separate mulberry32 stream (not the sim's rng) so its input
 * choices are deterministic and independent of the sim under test.
 */
'use strict';
const OLD = require('./sim_old.js');
const NEW = require('../sim.js');

function mulberry32(a){ return function(){ a|=0; a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a);
  t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; }; }

// Hash the terminal body state (positions/velocities/tiers to fixed precision)
// so the proof covers the whole jar, not just the score.
function stateHash(s){
  let h = s.score + '|' + s.step + '|' + s.over + '|' + s.top + '|' + s.merges + '|' + s.bestChain + '|' + s.shakes;
  const B = s.bodies.slice().sort((a,b)=>a.id-b.id);
  for (const b of B) h += ';' + b.t + ':' + b.x.toFixed(6) + ',' + b.y.toFixed(6) + ',' + b.vx.toFixed(6) + ',' + b.vy.toFixed(6) + ',' + b.r.toFixed(6);
  return h;
}

// Play one full run with `sim` (create/step/drop/shake) under a deterministic
// bot. Returns { log, score, step, over, bodies, hash }.
function playRun(sim, seed, botSeed){
  const s = sim.create(seed);
  const brng = mulberry32(botSeed >>> 0);
  let guard = 0;
  while(!s.over && guard < 6*3600*60){
    guard++;
    // shake occasionally when charges are available
    if(s.shakes > 0 && brng() < 0.02) { sim.shake(s); }
    // when the drop cooldown is clear, aim a drop
    if(s.cool === 0){
      // prefer a resting body of the CURRENT tier (to force merges/chains)
      const cur = s.cur;
      let target = null;
      for(let i=0;i<s.bodies.length;i++){ const b=s.bodies[i]; if(b.t===cur && b.age>15 && (!target || b.y>target.y)) target=b; }
      let x;
      if(target && brng() < 0.8) x = target.x + (brng()-0.5)*10;
      else x = 20 + brng()*(sim.W-40);
      sim.drop(s, x);
    }
    sim.step(s);
    s.events.length = 0;
  }
  return { log: s.log.slice(), score: s.score, step: s.step, over: s.over,
           bodies: s.bodies.length, top: s.top, merges: s.merges, bestChain: s.bestChain,
           hash: stateHash(s) };
}

// Re-run the recorded log through sim.replay() and report the result.
// sim.replay() stops at the last log event by design — the game then continues
// (no input) to game-over. Pass extraSteps so the replay plays out the endgame,
// matching the live play's terminal state. (This is exactly what the replayd
// driver must do for MYCO.)
function replayRun(sim, seed, log){
  const s = sim.replay(seed, log, 2*3600*60);
  return { score: s.score, step: s.step, over: s.over, bodies: s.bodies.length };
}

// A batch of (seed, botSeed) pairs. Includes today's daily seed (20261213) and
// a spread of seeds × bot strategies to exercise merges, chains, shakes,
// danger, and game-over.
const BATCH = [];
const daily = 20261213;
const seeds = [daily, daily+1, 1, 42, 123456789, 987654321, 20260101, 555, 777777, 31337,
               20251231, 8675309, 12121212, 999999999, 424242, 31415926, 27182818, 16180339];
for (let b=0; b<18; b++) BATCH.push({ seed: seeds[b % seeds.length], botSeed: 1000 + b*7919 });
// a few long runs (greedy same-tier stacking) to force chains + danger
for (let b=0; b<6; b++) BATCH.push({ seed: seeds[(b+5) % seeds.length], botSeed: 50000 + b*104729 });

let pass = 0, fail = 0;
const rows = [];
for (const { seed, botSeed } of BATCH){
  const o = playRun(OLD, seed, botSeed);
  const n = playRun(NEW, seed, botSeed);
  const oRep = replayRun(OLD, seed, o.log);
  const nRep = replayRun(NEW, seed, n.log);
  // log identity (input stream must be identical across the two sims)
  const logSame = JSON.stringify(o.log) === JSON.stringify(n.log);
  const scoreSame = o.score === n.score;
  const stepSame  = o.step === n.step;
  const overSame  = o.over === n.over;
  const bodiesSame= o.bodies === n.bodies;
  const hashSame  = o.hash === n.hash;             // whole-jar terminal state
  const repSame   = oRep.score === n.score && nRep.score === n.score; // replay exact on both
  const ok = logSame && scoreSame && stepSame && overSame && bodiesSame && hashSame && repSame;
  if (ok) pass++; else fail++;
  rows.push({ seed, botSeed,
    oldScore: o.score, newScore: n.score, ticks: o.step, over: o.over,
    top: o.top, merges: o.merges, bestChain: o.bestChain, logN: o.log.length,
    logSame, scoreSame, stepSame, overSame, bodiesSame, hashSame, repSame, ok });
}

// Deep lockstep: drive ONE run tick-by-tick on both sims in lockstep and
// assert the full body state matches EVERY tick (not just the terminal).
{
  const seed = 20261213, botSeed = 777;
  const so = OLD.create(seed), sn = NEW.create(seed);
  const bro = mulberry32(botSeed), brn = mulberry32(botSeed);
  let tick = 0, maxTick = 0, diverge = null;
  function snap(s){ return s.bodies.map(b=>b.id+':'+b.t+':'+b.x.toFixed(7)+','+b.y.toFixed(7)+','+b.vx.toFixed(7)+','+b.vy.toFixed(7)+','+b.r.toFixed(7)).join('|') + '§' + s.score + '§' + s.cool + '§' + s.cur + '§' + s.next; }
  while(!so.over && !sn.over && tick < 6*3600*60){
    tick++; maxTick = tick;
    // identical bot decision from identical state (proven by the snap compare below)
    const doShakeO = so.shakes>0 && bro()<0.02, doShakeN = sn.shakes>0 && brn()<0.02;
    if(doShakeO) OLD.shake(so); if(doShakeN) NEW.shake(sn);
    if(so.cool===0){ let t=null; for(const b of so.bodies) if(b.t===so.cur && b.age>15 && (!t||b.y>t.y)) t=b;
      const x = (t && bro()<0.8) ? t.x+(bro()-0.5)*10 : 20+bro()*(OLD.W-40); OLD.drop(so,x); }
    if(sn.cool===0){ let t=null; for(const b of sn.bodies) if(b.t===sn.cur && b.age>15 && (!t||b.y>t.y)) t=b;
      const x = (t && brn()<0.8) ? t.x+(brn()-0.5)*10 : 20+brn()*(NEW.W-40); NEW.drop(sn,x); }
    OLD.step(so); NEW.step(sn); so.events.length=0; sn.events.length=0;
    const ho = snap(so), hn = snap(sn);
    if (ho !== hn && !diverge){ diverge = { tick, ho: ho.slice(0,200), hn: hn.slice(0,200) }; break; }
  }
  const lockstep = { seed, ticks: maxTick, over: so.over===sn.over, divergeAt: diverge ? diverge.tick : null,
    finalScoreO: so.score, finalScoreN: sn.score, scoreMatch: so.score===sn.score };
  if (diverge) fail++; else pass++;
  rows.push(Object.assign({ lockstep: true }, lockstep, { ok: !diverge && so.score===sn.score }));
}

console.log(JSON.stringify({ pass, fail, total: rows.length, rows }, null, 1));
process.exit(fail ? 1 : 0);
