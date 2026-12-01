// ============================================================
//  MACHINE ELVES sim — equivalence + determinism test
//
//  1. Equivalence: a straight transcription of the v1 cabinet's game
//     logic (machine-elves.html @ 5281d74: newBoard / fire / stickBubble /
//     updateActiveBubbles / pushDown / levelClear / the 1.5 s DOUBLE PUNCH
//     setTimeout) run at a fixed 1/60 s, fed the same seeded stream and
//     the same shots, must produce the same score/level/grid every tick.
//     Only allowed deviation: Math.cos/sin -> the sim's dsin polynomial
//     (checked separately against Math.sin, < 1e-12).
//  2. Determinism: same seed + log -> identical run, replayed from the
//     [tick, bits] change-event log exactly as replayd does it.
//
//  Run:  node sim.test.js
// ============================================================
'use strict';
const sim = require('./sim.js');
let fails = 0;
function check(cond, msg) { if (!cond) { fails++; console.log('FAIL ' + msg); } }

// ---------- 0. trig ----------
{
    let worst = 0;
    for (let q = 0; q <= 4095; q++) {
        const a = sim.qToAim(q);
        worst = Math.max(worst, Math.abs(sim.sinA(a) - Math.sin(a)), Math.abs(sim.cosA(a) - Math.cos(a)));
    }
    check(worst < 1e-12, 'dsin drift ' + worst);
    console.log('trig: max |dsin - Math.sin| over all 4096 aims = ' + worst.toExponential(2));
}

// ---------- v1 transcription (state parts only) ----------
const C = 11, BUBBLE_R = 0.34, COL_W = 0.68, ROW_H = 0.589, XOFF = -0.17, TOP_Y = 12.4, CEILING_Y = TOP_Y + 0.35,
    WALL_X = 4.46, DANGER_Y = 3.0, SHOOTER_X = 0, SHOOTER_Y = 1.8, WAND_LEN = 0.95, START_ROWS = 6, SHOTS_PER_PUSH = 3,
    MIN_FIRE = 0.12, SHOT_BASE = 8, SHOT_MAX = 13;
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function levelColors(n) { return Math.min(5 + (n >= 3 ? 1 : 0), 6); }
function levelRows(n) { return Math.min(START_ROWS + Math.floor((n - 1) / 3), 10); }

function V1(seed, difficulty) {
    const v = { rng: mulberry32(seed >>> 0), difficulty, phase: 'play', score: 0, level: 1, grid: [], bubbleList: [], active: [],
        rowShift: 0, shotsThisPush: 0, pendingPush: false, currentColor: 0, nextColor: 1, clearTimer: 0, timers: [], clock: 0 };
    const isOddRow = r => ((r + v.rowShift) & 1) === 1;
    const worldX = (r, c) => (c - (C - 1) / 2) * COL_W + (isOddRow(r) ? 0.5 : 0) * COL_W + XOFF;
    const worldY = r => TOP_Y - r * ROW_H;
    const cellAt = (r, c) => (r >= 0 && c >= 0 && c < C && v.grid[r] && v.grid[r][c]) || null;
    const ensureRow = r => { while (v.grid.length <= r) v.grid.push(new Array(C).fill(null)); };
    function neighbors(r, c) {
        const d = isOddRow(r) ? [[-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0], [1, 1]] : [[-1, -1], [-1, 0], [0, -1], [0, 1], [1, -1], [1, 0]];
        const out = []; for (const [dr, dc] of d) { const rr = r + dr, cc = c + dc; if (rr >= 0 && cc >= 0 && cc < C) out.push([rr, cc]); } return out;
    }
    function rebuildList() {
        while (v.grid.length > 0 && v.grid[v.grid.length - 1].every(x => !x)) v.grid.pop();
        v.bubbleList = [];
        for (let r = 0; r < v.grid.length; r++) for (let c = 0; c < C; c++) if (v.grid[r] && v.grid[r][c]) v.bubbleList.push({ x: worldX(r, c), y: worldY(r) });
    }
    function ceilingConnected() {
        const seen = new Set(), stack = [];
        for (let c = 0; c < C; c++) if (v.grid[0] && v.grid[0][c]) { stack.push([0, c]); seen.add(0 + ',' + c); }
        while (stack.length) { const [cr, cc] = stack.pop(); for (const [nr, nc] of neighbors(cr, cc)) { const k = nr + ',' + nc; if (seen.has(k) || !(v.grid[nr] && v.grid[nr][nc])) continue; seen.add(k); stack.push([nr, nc]); } }
        return seen;
    }
    function newBoard(rows, colors) {
        v.rowShift = 0; v.grid = []; v.active = [];
        for (let r = 0; r < rows; r++) { const row = []; for (let c = 0; c < C; c++) { const density = (r === 0) ? 1.0 : 0.96; if (v.rng() < density) row.push({ color: (v.rng() * colors) | 0 }); else row.push(null); } v.grid.push(row); }
        const keep = ceilingConnected();
        for (let r = 0; r < v.grid.length; r++) for (let c = 0; c < C; c++) if (v.grid[r][c] && !keep.has(r + ',' + c)) v.grid[r][c] = null;
        rebuildList();
    }
    function floodFill(r, c, color) {
        const seen = new Set(), stack = [[r, c]], out = [];
        while (stack.length) { const [cr, cc] = stack.pop(); const k = cr + ',' + cc; if (seen.has(k)) continue; seen.add(k); const cell = v.grid[cr] && v.grid[cr][cc]; if (!cell || cell.color !== color) continue; out.push([cr, cc]); for (const n of neighbors(cr, cc)) stack.push(n); }
        return out;
    }
    function dropOrphans() { const keep = ceilingConnected(); let n = 0; for (let r = 0; r < v.grid.length; r++) for (let c = 0; c < C; c++) if (v.grid[r][c] && !keep.has(r + ',' + c)) { v.grid[r][c] = null; v.score += 2; n++; } return n; }
    function resolveMatch(r, c) {
        const cell = v.grid[r] && v.grid[r][c]; if (!cell) return { matched: 0, fell: 0 };
        const comp = floodFill(r, c, cell.color); if (comp.length < 3) return { matched: 0, fell: 0 };
        let matched = 0; for (const [cr, cc] of comp) { v.grid[cr][cc] = null; v.score += 10; matched++; }
        return { matched, fell: dropOrphans() };
    }
    function findStickCell(x, y) {
        let best = null, bestD = Infinity;
        for (let r = 0; r <= v.grid.length; r++) for (let c = 0; c < C; c++) {
            if (cellAt(r, c)) continue; let anchored = (r === 0);
            if (!anchored) for (const [nr, nc] of neighbors(r, c)) if (cellAt(nr, nc)) { anchored = true; break; }
            if (!anchored) continue; const dx = worldX(r, c) - x, dy = worldY(r) - y, d = dx * dx + dy * dy;
            if (d < bestD) { bestD = d; best = { r, c }; }
        }
        return best || { r: 0, c: (C >> 1) };
    }
    function pushDown() {
        const colors = levelColors(v.level), row = [];
        for (let c = 0; c < C; c++) { if (v.rng() < 0.9) row.push({ color: (v.rng() * colors) | 0 }); else row.push(null); }
        v.rowShift ^= 1; v.grid.unshift(row);
    }
    function startLevel(n) {
        v.level = n; newBoard(levelRows(n), levelColors(n));
        v.currentColor = (v.rng() * levelColors(n)) | 0; v.nextColor = (v.rng() * levelColors(n)) | 0;
        v.shotsThisPush = 0; v.pendingPush = false; v.phase = 'play';
    }
    function levelClear() { v.score += 300 + 150 * v.level; v.phase = 'clearing'; v.clearTimer = 2.0; }
    function stickBubble(b) {
        const cell = findStickCell(b.x, b.y); ensureRow(cell.r);
        v.grid[cell.r][cell.c] = { color: b.color };
        const res = resolveMatch(cell.r, cell.c);
        if (res.matched >= 10) v.score += 500; else if (res.matched >= 5) v.score += 150; else if (res.matched >= 4) v.score += 50;
        if (res.fell >= 5) { const f = res.fell; v.timers.push({ at: v.clock + 1.5, fn: () => { if (v.phase !== 'play') return; v.score += f * 15; } }); }
        if (v.pendingPush) { v.pendingPush = false; pushDown(); dropOrphans(); }
        rebuildList();
        if (v.bubbleList.length === 0) { levelClear(); return; }
        if (v.bubbleList.some(b => b.y < DANGER_Y)) { v.phase = 'over'; return; }
    }
    v.fire = function (aim, power) {
        if (v.phase !== 'play') return;
        const p = Math.max(MIN_FIRE, power);
        // the only substitution: Math.cos/sin -> the sim's dsin
        const ca = sim.cosA(aim), sa = sim.sinA(aim);
        const tip = { x: SHOOTER_X + WAND_LEN * ca, y: SHOOTER_Y + WAND_LEN * sa };
        const speed = SHOT_BASE + p * (SHOT_MAX - SHOT_BASE);
        v.active.push({ x: tip.x, y: tip.y, vx: ca * speed, vy: sa * speed, color: v.currentColor, power: p });
        v.shotsThisPush++; if (v.shotsThisPush >= SHOTS_PER_PUSH) { v.shotsThisPush = 0; v.pendingPush = true; }
        v.currentColor = v.nextColor; v.nextColor = (v.rng() * levelColors(v.level)) | 0;
    };
    v.update = function (dt) {
        if (v.phase === 'play') {
            for (let i = v.active.length - 1; i >= 0; i--) {
                const b = v.active[i]; const SUB = 16, step = dt / SUB; let stuck = false, lost = false;
                for (let sub = 0; sub < SUB && !stuck && !lost; sub++) {
                    b.x += b.vx * step; b.y += b.vy * step;
                    if (b.x < -WALL_X || b.x > WALL_X) {
                        if (v.difficulty === 'master') { lost = true; break; }
                        if (b.x < -WALL_X) { b.x = -WALL_X; b.vx = Math.abs(b.vx); } else { b.x = WALL_X; b.vx = -Math.abs(b.vx); }
                    }
                    if (b.y > CEILING_Y) { stuck = true; break; }
                    for (const g of v.bubbleList) { const dx = b.x - g.x, dy = b.y - g.y; if (dx * dx + dy * dy < (2 * BUBBLE_R) * (2 * BUBBLE_R)) { stuck = true; break; } }
                }
                if (lost) { v.active.splice(i, 1); continue; }
                if (stuck) { v.active.splice(i, 1); stickBubble(b); if (v.phase !== 'play') break; }
            }
        }
        if (v.phase === 'clearing') { v.clearTimer -= dt; if (v.clearTimer <= 1e-9) startLevel(v.level + 1); }
        v.clock += dt;
    };
    // setTimeouts fire between frames (before the next frame's input+update)
    v.timersDue = function () {
        for (let i = 0; i < v.timers.length; i++) if (v.timers[i].at <= v.clock + 1e-9) { v.timers[i].fn(); v.timers.splice(i, 1); i--; }
        if (v.phase === 'play' && v.timers.length === 0) {} // nothing
    };
    v.snap = () => JSON.stringify([v.score, v.level, v.phase, v.rowShift, v.grid.map(r => r.map(c => c ? c.color : -1))]);
    startLevel(1);
    return v;
}
function simSnap(s) { return JSON.stringify([s.score, s.level, s.phase === 'over' ? 'over' : s.phase, s.rowShift, s.grid.map(r => r.map(c => c ? c.color : -1))]); }

// ---------- a bot: aims at a same-colored bubble most of the time ----------
function makeBot(seed) {
    const r = mulberry32(seed ^ 0x9e3779b9);
    let cooldown = 20, parity = 0;
    return function (s) {
        if (s.phase !== 'play') return 0;
        if (--cooldown > 0) return 0;
        cooldown = 10 + ((r() * 50) | 0);
        // trace ~80 candidate aims (input side — any math is fine here) and pick
        // the landing cell with the most same-colour neighbours; 15% random shots
        const pq = sim.powToQ(r());
        let aq = (r() * 4096) | 0;
        if (r() < 0.85) {
            let best = -1;
            const p = Math.max(sim.MIN_FIRE, pq / 1000), sp = sim.SHOT_BASE + p * (sim.SHOT_MAX - sim.SHOT_BASE);
            for (let q = 0; q < 4096; q += 91) {
                const a = sim.qToAim(q);
                let x = sim.WAND_LEN * Math.cos(a), y = 1.8 + sim.WAND_LEN * Math.sin(a), vx = Math.cos(a) * sp, vy = Math.sin(a) * sp, ok = true;
                for (let i = 0; i < 4000; i++) {
                    x += vx / 960; y += vy / 960;
                    if (x < -sim.WALL_X || x > sim.WALL_X) { if (s.difficulty === 'master') { ok = false; break; } vx = -vx; x = Math.max(-sim.WALL_X, Math.min(sim.WALL_X, x)); }
                    if (y > sim.CEILING_Y || s.list.some(g => (x - g.x) ** 2 + (y - g.y) ** 2 < 0.4624)) break;
                }
                if (!ok) continue;
                const cell = sim.findStickCell(s, x, y);
                let n = 0;
                for (const g of s.list) { const c = sim.cellAt(s, g.row, g.col); if (c && c.color === s.currentColor && (sim.wx(s, g.row, g.col) - sim.wx(s, cell.r, cell.c)) ** 2 + (g.y - sim.wy(cell.r)) ** 2 < 0.5) n++; }
                n += r() * 0.5;
                if (n > best) { best = n; aq = q; }
            }
        }
        parity ^= 1;
        return sim.packFire(aq, pq, parity);
    };
}

// ---------- 1. equivalence vs v1 ----------
const rig = [];
let eqRuns = 0, eqTicks = 0, levels = 0, maxScore = 0, punches = 0;
for (const diff of ['initiate', 'master']) {
    for (let seed = 1; seed <= 40; seed++) {
        const s = sim.init(seed, { difficulty: diff });
        const v = V1(seed, diff);
        // every 4th seed: rig an almost-clear board in BOTH (2 of the loaded
        // colour either side of the centre slot) so the clear -> next level
        // -> fresh board path is exercised, then the bot plays on.
        if (seed % 4 === 0) {
            const col = s.currentColor;
            const mk = (k) => { const row = new Array(11).fill(null); row[5] = k(); row[6] = k(); return row; };
            s.grid = [mk(() => ({ id: 9000 + Math.random(), color: col }))]; s.rowShift = 0;
            v.grid = [mk(() => ({ color: col }))]; v.rowShift = 0;
            // refresh both flat lists
            s.list = [{ x: sim.wx(s, 0, 5), y: sim.wy(0), row: 0, col: 5 }, { x: sim.wx(s, 0, 6), y: sim.wy(0), row: 0, col: 6 }];
            v.bubbleList = s.list.map(b => ({ x: b.x, y: b.y }));
            rig.push(seed);
        }
        const bot = makeBot(seed);
        check(simSnap(s) === v.snap(), diff + ' seed ' + seed + ' init mismatch');
        for (let t = 0; t < 216000 && s.phase !== 'over'; t++) {
            let bits = bot(s);
            if (rig.includes(seed) && t < 90) bits = (t === 1) ? sim.packFire(sim.aimToQ(Math.PI / 2), 1000, 1) : 0;
            v.timersDue();
            if (bits & 1) v.fire(sim.qToAim((bits >>> 1) & 4095), ((bits >>> 13) & 1023) / 1000);
            v.update(1 / 60);
            sim.step(s, bits);
            for (const e of s.events) if (e.type === "punch") punches++;
            s.events.length = 0;
            if (simSnap(s) !== v.snap()) { check(false, diff + ' seed ' + seed + ' diverged at tick ' + t + '\n sim ' + simSnap(s).slice(0, 120) + '\n v1  ' + v.snap().slice(0, 120)); break; }
            eqTicks++;
        }
        check(s.phase === 'over', diff + ' seed ' + seed + ' never ended');
        if (rig.includes(seed)) check(s.level >= 2, diff + ' seed ' + seed + ' rigged clear did not advance');
        levels = Math.max(levels, s.level); maxScore = Math.max(maxScore, s.score);
        eqRuns++;
    }
}
console.log('equivalence: ' + eqRuns + ' runs, ' + eqTicks + ' ticks lock-stepped vs v1 · best level ' + levels + ' · best score ' + maxScore + ' · double punches ' + punches);

// ---------- 2. log round-trip (what the cabinet records, what replayd does) ----------
let rt = 0;
for (let seed = 1000; seed < 1100; seed++) {
    const s = sim.init(seed);
    const bot = makeBot(seed);
    const events = []; let last = 0;
    while (s.phase !== 'over' && s.tick < 216000) {
        const b = bot(s);
        if (b !== last) { events.push([s.tick, b]); last = b; }
        sim.step(s, b); s.events.length = 0;
    }
    // replay
    const r = sim.init(seed);
    let bits = 0, ei = 0;
    for (let tick = 0; tick < 216000 && r.phase !== 'over'; tick++) {
        while (ei < events.length && events[ei][0] === tick) { bits = events[ei][1]; ei++; }
        sim.step(r, bits); r.events.length = 0;
    }
    check(r.score === s.score && r.tick === s.tick && sim.done(r) === sim.done(s), 'replay mismatch seed ' + seed);
    rt++;
}
console.log('replay round-trip: ' + rt + ' runs identical');

if (fails) { console.log(fails + ' FAILURES'); process.exit(1); }
console.log('ALL PASS');
