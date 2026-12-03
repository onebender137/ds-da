// ============================================================
//  SLIPSTREAM sim — determinism + race-flow test
//
//  1. The hardcoded 1-exp(-k/60) constants match Math.exp in this engine.
//  2. Bot races (keyboard lane-hopper and touch dragger) on all three modes,
//     recorded as [tick, bits] change-events and replayed exactly as replayd
//     does it: score / ticks / done() must match.
//  3. Race sanity: timed runs finish at TRACK_LEN with points = 600000 - ms,
//     endless passes checkpoints and ends on the clock, drafting happens,
//     crashes happen, boosts get taken.
//
//  Run:  node sim.test.js
// ============================================================
'use strict';
const sim = require('./sim.js');
let fails = 0;
function check(c, m) { if (!c) { fails++; console.log('FAIL ' + m); } }
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// ---------- 1. constants ----------
{
    const dt = 1 / 60, f = k => 1 - Math.exp(-dt * k);
    const want = [f(30), f(24), 1 - Math.exp(-dt / 0.22), 1 - Math.exp(-dt / 0.8), f(5), f(3)];
    const src = require('fs').readFileSync(__dirname + '/sim.js', 'utf8');
    const got = ['K_STEER_KEY', 'K_STEER_IDLE', 'K_DRAFT_IN', 'K_DRAFT_OUT', 'K_SPEED_BOOST', 'K_SPEED'].map(n => +src.match(new RegExp('const ' + n + ' = ([0-9.e-]+)'))[1]);
    let worst = 0; want.forEach((w, i) => worst = Math.max(worst, Math.abs(w - got[i])));
    check(worst < 1e-15, 'exp constants drift ' + worst);
    console.log('exp constants: max drift vs Math.exp = ' + worst);
}

// ---------- bots ----------
// keyboard: hops toward the lane with the most room ahead, tucks in behind cars to draft
// touch:    drags toward the same target with a finger (exercises the drag path)
function makeBot(seed, touchy) {
    const r = mulberry32(seed ^ 0x2545f491);
    let want = 0, think = 0, held = false, carry = 0;
    return function (s) {
        if (--think <= 0) {
            think = 6 + ((r() * 20) | 0);
            let best = -1, bestS = -1e9;
            for (let l = 0; l < 4; l++) {
                let sc = r() * 6;
                for (const c of s.traffic) { const g = c.p - s.playerDist; if (c.lane === l && g > 2 && g < 40) sc -= (g < 8 ? 30 : 0) - (g > 6 && g < 14 ? 8 : 0); }
                for (const w of s.walls) { const g = w.p - s.playerDist; if (w.lane === l && w.kt < 0 && g > 0 && g < 30) sc -= 40; }
                for (const d of s.dirt) { const g = d.pStart - s.playerDist; if (d.lane === l && g > -d.pEnd + d.pStart && g < 30) sc -= 15; }
                if (sc > bestS) { bestS = sc; best = l; }
            }
            want = sim.LANE_X[best] + (r() - 0.5) * 0.4;
            if (r() < 0.04) want = (r() - 0.5) * 7;       // the odd wild swerve
        }
        if (!touchy) {
            const e = want - s.carX;
            return sim.packInput(e < -0.15, e > 0.15, false, 0);
        }
        if (!held && r() < 0.3) held = true;
        if (held && r() < 0.01) held = false;            // lifts the finger now and then
        if (!held) return 0;
        const base = s.steerTarget === null ? s.carX : s.steerTarget;
        carry += Math.max(-0.25, Math.min(0.25, want - base));
        const q = Math.max(-2047, Math.min(2047, Math.round(carry * sim.DRAG_Q)));
        carry -= q / sim.DRAG_Q;
        return sim.packInput(false, false, true, q);
    };
}
function race(seed, mode, touchy, maxTicks) {
    const s = sim.init(seed, { mode });
    const bot = makeBot(seed, touchy);
    const events = []; let last = 0;
    const st = { rear: 0, wall: 0, ped: 0, boost: 0, cp: 0, draftTicks: 0, redeal: 0 };
    while (!sim.done(s) && s.tick < maxTicks) {
        const b = bot(s);
        if (b !== last) { events.push([s.tick, b]); last = b; }
        sim.step(s, b);
        if (s.drafting) st.draftTicks++;
        for (const e of s.events) {
            if (e.type === 'hitrear') st.rear++; else if (e.type === 'hitwall') st.wall++; else if (e.type === 'hitped') st.ped++;
            else if (e.type === 'boost') st.boost++; else if (e.type === 'checkpoint') st.cp++; else if (e.type === 'redeal') st.redeal++;
        }
        s.events.length = 0;
    }
    return { s, events, st };
}
function replay(seed, mode, events, maxTicks) {
    const r = sim.init(seed, { mode });
    let bits = 0, ei = 0;
    for (let tick = 0; tick < maxTicks && !sim.done(r); tick++) {
        while (ei < events.length && events[ei][0] === tick) { bits = events[ei][1]; ei++; }
        sim.step(r, bits); r.events.length = 0;
    }
    return r;
}

// ---------- 2 + 3 ----------
const MAX = 60 * 60 * 20;
const agg = {};
for (const mode of ['normal', 'sunday', 'endless']) {
    const a = agg[mode] = { runs: 0, finished: 0, times: [], dists: [], rear: 0, wall: 0, ped: 0, boost: 0, cp: 0, draft: 0, events: 0 };
    for (let seed = 1; seed <= 40; seed++) {
        const touchy = seed % 2 === 0;
        const run = race(seed, mode, touchy, MAX);
        const r = replay(seed, mode, run.events, MAX);
        check(sim.score(r) === sim.score(run.s) && r.tick === run.s.tick && sim.done(r) === sim.done(run.s) && r.playerDist === run.s.playerDist,
            mode + ' seed ' + seed + ' replay mismatch ' + sim.score(run.s) + '/' + sim.score(r));
        const s = run.s;
        a.runs++; a.events += run.events.length;
        if (sim.done(s)) a.finished++;
        if (sim.MODES[mode].timed) {
            check(s.playerDist >= sim.TRACK_LEN, mode + ' seed ' + seed + ' finished short of the line');
            check(sim.score(s) === Math.round(600000 - s.elapsedTicks * 1000 / 60), mode + ' seed ' + seed + ' points formula');
            a.times.push(s.finishTime / 1000);
        } else a.dists.push(s.finishDist);
        a.rear += run.st.rear; a.wall += run.st.wall; a.ped += run.st.ped; a.boost += run.st.boost; a.cp += run.st.cp; a.draft += run.st.draftTicks;
    }
    check(a.finished === a.runs, mode + ': ' + (a.runs - a.finished) + ' runs never finished');
    check(a.draft > 0 && a.rear + a.wall > 0 && a.boost > 0, mode + ': race never drafted / crashed / boosted');
    if (mode === 'endless') check(a.cp > 0, 'endless: no checkpoints passed');
    const avg = xs => xs.length ? (xs.reduce((p, q) => p + q, 0) / xs.length) : 0;
    console.log(mode + ': ' + a.runs + ' races replayed identical · ' +
        (a.times.length ? 'avg ' + avg(a.times).toFixed(1) + 's (best ' + Math.min(...a.times).toFixed(2) + 's)' : 'avg ' + Math.round(avg(a.dists)) + ' m, ' + a.cp + ' checkpoints') +
        ' · rear-ends ' + a.rear + ' · barricades ' + a.wall + ' · peds ' + a.ped + ' · pads ' + a.boost + ' · avg log ' + Math.round(a.events / a.runs) + ' events');
}

if (fails) { console.log(fails + ' FAILURES'); process.exit(1); }
console.log('ALL PASS');
