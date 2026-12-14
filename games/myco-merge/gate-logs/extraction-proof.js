#!/usr/bin/env node
/*
 * MYCO MERGE extraction proof: old inline sim (from main's index.html) vs
 * new sim.js, driven by the same deterministic bot. For every run:
 *   - final score must match
 *   - tick count must match
 *   - input log must be byte-identical
 *   - terminal whole-jar state hash must match
 *   - each log must replay (in both sims) to the same score
 * Run #1 is TODAY's real daily seed (20261213) — the exact seed the live
 * board's runs used — so the proof covers the seed people actually play.
 */
'use strict';
const OLD = require('/home/coryr/ds-da/games/myco-merge/gate-logs/sim_old.js');
const NEW = require('/home/coryr/ds-da/games/myco-merge/sim.js');

function mulberry32(a){ return function(){ a|=0; a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a);
  t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; }; }

function playRun(sim, seed, botSeed){
  const s = sim.create(seed); const brng = mulberry32(botSeed>>>0); let g=0;
  while(!s.over && g<6*3600*60){ g++;
    if(s.shakes>0 && brng()<0.02) sim.shake(s);
    if(s.cool===0){ let t=null; for(const b of s.bodies) if(b.t===s.cur && b.age>15 && (!t||b.y>t.y)) t=b;
      const x=(t&&brng()<0.8)?t.x+(brng()-0.5)*10:20+brng()*(sim.W-40); sim.drop(s,x); }
    sim.step(s); s.events.length=0; }
  return s;
}
// whole-jar state hash: every body's tier/x/y/age + score/step/over, 6dp snap
function stateHash(s){
  let h = s.seed + '|' + s.score + '|' + s.step + '|' + (s.over?1:0) + '|' + s.cur + '|' + s.shakes + '|';
  for (const b of s.bodies) h += b.t + ',' + (Math.round(b.x*1e6)/1e6) + ',' + (Math.round(b.y*1e6)/1e6) + ',' + (Math.round(b.age*1e6)/1e6) + ';';
  return h;
}
function h64(str){ // FNV-1a 64-bit -> hex
  let h = 0xcbf29ce484222325n; const P = 0x100000001b3n, M = (1n<<64n)-1n;
  for (let i=0;i<str.length;i++){ h ^= BigInt(str.charCodeAt(i)); h = (h*P)&M; }
  return h.toString(16).padStart(16,'0');
}

const BATCH = [
  { seed: 20261213,  botSeed: 1000,  note: 'TODAY daily (live board seed)' },
  { seed: 20261214,  botSeed: 1001,  note: 'tomorrow daily' },
  { seed: 1,         botSeed: 1002,  note: '' },
  { seed: 42,        botSeed: 1003,  note: '' },
  { seed: 123456789, botSeed: 1004,  note: '' },
  { seed: 987654321, botSeed: 1005,  note: '' },
  { seed: 777777,    botSeed: 1006,  note: '' },
  { seed: 31337,     botSeed: 1007,  note: '' },
  { seed: 20260101,  botSeed: 1008,  note: '' },
  { seed: 555,       botSeed: 1009,  note: '' },
  { seed: 88888888,  botSeed: 1010,  note: '' },
  { seed: 161803398, botSeed: 1011,  note: 'phi*1e8' },
];

const rows = []; let pass=0, fail=0;
for (const { seed, botSeed, note } of BATCH){
  const so = playRun(OLD, seed, botSeed);
  const sn = playRun(NEW, seed, botSeed);
  const logSame = JSON.stringify(so.log) === JSON.stringify(sn.log);
  const scoreSame = so.score === sn.score;
  const tickSame = so.step === sn.step;
  const hashO = h64(stateHash(so)), hashN = h64(stateHash(sn));
  const hashSame = hashO === hashN;
  // replay each log in both sims
  const repOld = OLD.replay(seed, so.log, 6*3600*60).score;
  const repNew = NEW.replay(seed, sn.log, 6*3600*60).score;
  const repSame = repOld === so.score && repNew === sn.score;
  const ok = logSame && scoreSame && tickSame && hashSame && repSame;
  if (ok) pass++; else fail++;
  rows.push({ seed, botSeed, note, oldScore: so.score, newScore: sn.score, ticks: so.step,
    logN: so.log.length, logSame, scoreSame, tickSame, hashSame, hashO, repOld, repNew, repSame, ok });
}
console.log(JSON.stringify({ pass, fail, total: rows.length, rows }, null, 1));
process.exit(fail?1:0);
