// ============================================================
//  PIPEBOMB sim — determinism + flow test
//
//  1. dsin vs Math.sin over the range the wraith wobble uses.
//  2. Bot runs (random walk + bombs + fleeing) on all three difficulties,
//     recorded as [tick, bits] change-events and replayed exactly as
//     replayd does it: score / ticks / done() must match.
//  3. Flow: rigged clears through all six sectors -> CONTINUE -> win,
//     plus the CONTINUE debounce, the clear bonus and the time spike.
//
//  Run:  node sim.test.js
// ============================================================
'use strict';
const sim = require('./sim.js');
let fails = 0;
function check(c, m) { if (!c) { fails++; console.log('FAIL ' + m); } }
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// ---------- 1. trig ----------
{
    let worst = 0;
    for (let x = -20; x < 8000; x += 0.137) worst = Math.max(worst, Math.abs(sim.dsin(x) - Math.sin(x)));
    check(worst < 1e-9, 'dsin drift ' + worst);
    console.log('trig: max |dsin - Math.sin| on [-20, 8000] = ' + worst.toExponential(2));
}

// ---------- bot ----------
// holds a direction for a while, drops a bomb now and then, then runs the
// other way; keyboard-style (full deflection) or stick-style (analog) per seed
function makeBot(seed) {
    const r = mulberry32(seed ^ 0x51ed270b);
    const analog = r() < 0.5;
    let hold = 0, vx = 0, vy = 0, flee = 0;
    return function (s) {
        if (s.phase === 'clear') return (s.clearTicks > 60 && r() < 0.05) ? sim.packInput(0, 0, false, true) : 0;
        if (--hold <= 0) {
            hold = 10 + ((r() * 50) | 0);
            if (analog) { const a = r() * Math.PI * 2, m = 0.3 + r() * 0.7; vx = Math.cos(a) * m; vy = Math.sin(a) * m; }
            else { const d = (r() * 5) | 0; vx = [1, -1, 0, 0, 0][d]; vy = [0, 0, 1, -1, 0][d]; }
        }
        let bomb = false;
        if (flee > 0) flee--;
        else if (r() < 0.02) { bomb = true; flee = 40; vx = -vx || (r() < .5 ? 1 : -1); vy = -vy; hold = 40; }
        return sim.packInput(vx, vy, bomb, false);
    };
}
function playRecorded(seed, diff, maxTicks) {
    const s = sim.init(seed, { diff });
    const bot = makeBot(seed);
    const events = []; let last = 0, kills = 0, blocks = 0, pickups = 0, clears = 0;
    while (!sim.done(s) && s.tick < maxTicks) {
        const b = bot(s);
        if (b !== last) { events.push([s.tick, b]); last = b; }
        sim.step(s, b);
        for (const e of s.events) { if (e.type === 'kill') kills++; else if (e.type === 'block') blocks++; else if (e.type === 'collect') pickups++; else if (e.type === 'clear') clears++; }
        s.events.length = 0;
    }
    return { s, events, kills, blocks, pickups, clears };
}
function replay(seed, diff, events, maxTicks) {
    const r = sim.init(seed, { diff });
    let bits = 0, ei = 0;
    for (let tick = 0; tick < maxTicks && !sim.done(r); tick++) {
        while (ei < events.length && events[ei][0] === tick) { bits = events[ei][1]; ei++; }
        sim.step(r, bits); r.events.length = 0;
    }
    return r;
}

// ---------- 2. bot runs + log round-trip ----------
{
    let n = 0, ticks = 0, kills = 0, blocks = 0, pickups = 0, ended = 0, maxScore = 0;
    for (const diff of ['casual', 'standard', 'over']) {
        for (let seed = 1; seed <= 70; seed++) {
            const MAX = 60 * 60 * 6;
            const run = playRecorded(seed, diff, MAX);
            const r = replay(seed, diff, run.events, MAX);
            check(r.score === run.s.score && r.tick === run.s.tick && sim.done(r) === sim.done(run.s) && r.lives === run.s.lives,
                diff + ' seed ' + seed + ' replay mismatch: ' + run.s.score + '/' + r.score + ' ticks ' + run.s.tick + '/' + r.tick);
            // same seed twice -> same board (no hidden global state)
            const a = sim.init(seed, { diff }), b = sim.init(seed, { diff });
            check(a.exitIdx === b.exitIdx && a.blocks.join() === b.blocks.join() && JSON.stringify(a.enemies) === JSON.stringify(b.enemies), diff + ' seed ' + seed + ' init not reproducible');
            n++; ticks += run.s.tick; kills += run.kills; blocks += run.blocks; pickups += run.pickups;
            if (sim.done(run.s)) ended++;
            maxScore = Math.max(maxScore, run.s.score);
        }
    }
    console.log('bot runs: ' + n + ' (' + ended + ' ended on their own), ' + ticks + ' ticks · kills ' + kills + ' · blocks ' + blocks + ' · pickups ' + pickups + ' · best ' + maxScore + ' · all replays identical');
}

// ---------- 3. flow: rigged clears through the whole campaign ----------
{
    const s = sim.init(777);
    let wins = 0;
    for (let sector = 0; sector < sim.SECTORS.length; sector++) {
        check(s.sector === sector && s.phase === 'play', 'flow: expected sector ' + sector + ' in play, got ' + s.sector + ' ' + s.phase);
        // ride out the start freeze
        for (let i = 0; i < 100; i++) sim.step(s, 0);
        // rig: no hostiles, exit uncovered, player next to it
        for (const e of s.enemies) e.dead = true;
        s.enemies = []; s.enemiesAlive = 0;
        s.blocks[s.exitIdx] = 0; s.exitRevealed = true;
        const ex = s.exitIdx % sim.W, ey = Math.floor(s.exitIdx / sim.W);
        s.player.x = ex; s.player.y = ey; s.player.invuln = 0;
        const before = s.score, tl = s.timeLeft;
        sim.step(s, 0);                       // arms the exit
        sim.step(s, 0);                       // steps onto it -> clear
        check(s.phase === 'clear', 'flow: sector ' + sector + ' did not clear (' + s.phase + ')');
        check(s.score - before === Math.ceil(tl - 2 / 60) * 5 + 500, 'flow: clear bonus ' + (s.score - before));
        // CONTINUE before the card is up is ignored
        sim.step(s, sim.packInput(0, 0, false, true));
        check(s.phase === 'clear', 'flow: early CONTINUE was accepted');
        for (let i = 0; i < 60; i++) sim.step(s, 0);
        sim.step(s, sim.packInput(0, 0, false, true));
        if (sector < sim.SECTORS.length - 1) check(s.phase === 'play' && s.sector === sector + 1, 'flow: CONTINUE did not advance');
        else { check(sim.done(s) === 'win', 'flow: last CONTINUE did not win'); wins++; }
    }
    check(wins === 1, 'flow: no win');
    console.log('flow: 6 rigged clears -> win · score ' + s.score + ' · done=' + sim.done(s));
}
// time spike releases 3 wraiths exactly once
{
    const s = sim.init(31337);
    let spikes = 0, wraiths = 0;
    s.player.invuln = 1e9;
    const T = Math.ceil(s.timeLeft * 60) + 200;
    for (let i = 0; i < T && !sim.done(s); i++) {
        s.player.invuln = 1e9;
        sim.step(s, 0);
        for (const e of s.events) { if (e.type === 'spike') spikes++; if (e.type === 'spawnwraith') wraiths++; }
        s.events.length = 0;
    }
    check(spikes === 1 && wraiths === 3, 'spike: ' + spikes + ' spikes, ' + wraiths + ' wraiths');
    console.log('time spike: ' + spikes + ' spike, ' + wraiths + ' wraiths released');
}

if (fails) { console.log(fails + ' FAILURES'); process.exit(1); }
console.log('ALL PASS');
