#!/usr/bin/env node
// Compare each captured proof run against an exact replay (mirrors replay_one.js
// bioblocks path + the pinned sim.js), on score, ticks AND final grid.
'use strict';
const fs = require('fs');
const D = '/home/coryr/.hermes/cache/scratch/bb-pause-repro';
const SIM = '/home/coryr/ds-da/games/bioblocks/sim.js';
const sim = require(SIM);

function canonical(grid) {
  try { return JSON.stringify(grid.map((r) => r.map((c) => (c ? c.type : null)))); } catch (e) { return null; }
}

// Faithful mirror of replay_one.js bioblocks branch (init startLevel:1 -> start ->
// held-level from change events -> step -> read state.tick -> done()).
function replay(log) {
  const events = log.events || [];
  const state = sim.init(log.seed >>> 0, { startLevel: 1 });
  sim.start(state);
  let bits = 0, ei = 0, ticks = 0, terminal = false;
  const MAX = 6 * 3600 * 60;
  for (let tick = 0; tick < MAX; tick++) {
    while (ei < events.length && events[ei][0] === tick) { bits = events[ei][1]; ei++; }
    if (sim.done(state) != null) break;
    sim.step(state, bits);
    state.events.length = 0;
    ticks = state.tick;
    const d = sim.done(state);
    if (d != null) { terminal = true; break; }
  }
  return { score: sim.score(state), ticks, terminal, grid: canonical(state.grid) };
}

const FILE = process.argv[2] || (D + '/proof-runs.jsonl');
const lines = fs.readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
let match = 0, mismatch = 0, skipped = 0;
const fails = [];
for (const r of lines) {
  if (!r.ok || !r.events || r.seed == null || !r.grid || r.recScore == null) {
    skipped++;
    if (fails.length < 25) fails.push({ run: r.runIdx, why: 'incomplete', ok: r.ok, gmode: r.gmode, simPhase: r.simPhase, err: (r.errors || [])[0] || null });
    continue;
  }
  const rp = replay({ seed: r.seed, events: r.events });
  const scoreOk = rp.score === r.recScore;
  const ticksOk = rp.ticks === r.recTicks;
  const gridOk = rp.grid === r.grid;
  if (scoreOk && ticksOk && gridOk) match++;
  else {
    mismatch++;
    if (fails.length < 25) fails.push({
      run: r.runIdx, scoreOk, ticksOk, gridOk,
      pageScore: r.recScore, rpScore: rp.score, pageTicks: r.recTicks, rpTicks: rp.ticks,
      simPhase: r.simPhase, rpTerminal: rp.terminal, seed: r.seed, nEvents: r.events.length,
    });
  }
}
console.log(JSON.stringify({ total: lines.length, match, mismatch, skipped, matchPct: +(100 * match / Math.max(1, lines.length - skipped)).toFixed(1), failSample: fails }, null, 2));