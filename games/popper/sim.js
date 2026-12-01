// ============================================================
//  MACHINE ELVES — sim.js  (DSDA Arcade Challenges, Phase 0)
//
//  Pure game logic. No DOM, no three.js, no audio, no window. The
//  cabinet (machine-elves.html) and replayd import this file at the
//  same git sha.
//
//  Contract (same shape as TappySim / DropBlockSim):
//      ElvesSim.init(seed, opts)   -> state   opts.difficulty: 'initiate' | 'master'
//      ElvesSim.step(state, bits)  -> mutates state one 1/60 s tick
//      ElvesSim.score(state)       -> int
//      ElvesSim.done(state)        -> null | 'over'
//
//  Input bits (one integer per tick; 0 = nothing happens):
//      bit 0       FIRE (one-tick pulse on the tick the shot leaves the wand)
//      bits 1-12   aimQ  0..4095  -> AIM_MIN..AIM_MAX (15°..165°)
//      bits 13-22  powQ  0..1000  -> charge 0..1 (MIN_FIRE floor applied here)
//      bit 23      shot parity — flips every shot so two identical shots on
//                  back-to-back ticks still log as two change-events
//  Charging and aiming are renderer-side (pure player input); only the
//  released shot enters the sim, already quantized. The renderer snaps
//  its wand to the dequantized aim so what you see is what was fired.
//
//  Determinism rules (same as TappyCat / DropBlock):
//    * ONE sim rate: 60 Hz, pinned. 16 sub-steps per tick for flight.
//    * mulberry32 for ALL state randomness (board fill, push rows, colors).
//    * No Math.sin/cos/atan2 in state: shot direction uses dsin(), a
//      plain +/* polynomial (bit-identical across V8 / Gecko / JSC).
//    * Time comes from ticks only (DOUBLE PUNCH 90 ticks, clear 120 ticks).
//
//  State vs cosmetic: grid, shots in flight, score, level, colors, the
//  push counter and the bonus timers are here. Falling-bubble arcs,
//  particles, the gnome, the fairy, banners, voices and SFX stay in the
//  renderer (driven by s.events).
// ============================================================
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.ElvesSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const HZ = 60;
    const DT = 1 / HZ;
    const SUB = 16;

    // Field geometry — unchanged from the v1 cabinet (board-comparable)
    const C = 11;
    const BUBBLE_R = 0.34;
    const COL_W = 0.68;
    const ROW_H = 0.589;
    const XOFF = -0.17;
    const TOP_Y = 12.4;
    const CEILING_Y = TOP_Y + 0.35;
    const WALL_X = 4.46;
    const DANGER_Y = 3.0;
    const SHOOTER_X = 0, SHOOTER_Y = 1.8;
    const WAND_LEN = 0.95;
    const START_ROWS = 6;
    const SHOTS_PER_PUSH = 3;
    const PI = 3.141592653589793;
    const AIM_MIN = PI / 12, AIM_MAX = 11 * PI / 12;
    const MIN_FIRE = 0.12;
    const SHOT_BASE = 8, SHOT_MAX = 13;
    const HIT2 = (2 * BUBBLE_R) * (2 * BUBBLE_R);

    const AIM_STEPS = 4095;
    const POW_STEPS = 1000;
    const CLEAR_TICKS = 120;   // v1: clearTimer = 2.0 s
    const PUNCH_TICKS = 90;    // v1: setTimeout(…, 1500)

    function levelColors(n) { return Math.min(5 + (n >= 3 ? 1 : 0), 6); }
    function levelRows(n) { return Math.min(START_ROWS + Math.floor((n - 1) / 3), 10); }
    function levelBonus(n) { return 300 + 150 * n; }

    function mulberry32(a) {
        return function () {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            let t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }

    // --- deterministic trig: Taylor to x^17 on |x| <= PI/2 (err < 1e-13) ---
    function dsin(x) {
        const x2 = x * x;
        return x * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 * (1 / 362880 +
            x2 * (-1 / 39916800 + x2 * (1 / 6227020800 + x2 * (-1 / 1307674368000 + x2 * (1 / 355687428096000)))))))));
    }
    // aim is always inside [AIM_MIN, AIM_MAX] ⊂ [0, PI]
    function sinA(a) { return dsin(a <= PI / 2 ? a : PI - a); }
    function cosA(a) { return dsin(PI / 2 - a); }

    // --- input packing (the renderer uses pack, the sim uses unpack) ---
    function aimToQ(a) {
        const q = Math.round((a - AIM_MIN) / (AIM_MAX - AIM_MIN) * AIM_STEPS);
        return q < 0 ? 0 : (q > AIM_STEPS ? AIM_STEPS : q);
    }
    function qToAim(q) { return AIM_MIN + (AIM_MAX - AIM_MIN) * (q / AIM_STEPS); }
    function powToQ(p) {
        const q = Math.round(p * POW_STEPS);
        return q < 0 ? 0 : (q > POW_STEPS ? POW_STEPS : q);
    }
    function packFire(aimQ, powQ, parity) {
        return 1 | ((aimQ & 4095) << 1) | ((powQ & 1023) << 13) | ((parity & 1) << 23);
    }

    // --- grid math (rowShift flips on every push so stagger stays put) ---
    function isOdd(s, r) { return ((r + s.rowShift) & 1) === 1; }
    function wx(s, r, c) { return (c - (C - 1) / 2) * COL_W + (isOdd(s, r) ? 0.5 : 0) * COL_W + XOFF; }
    function wy(r) { return TOP_Y - r * ROW_H; }
    function cellAt(s, r, c) { return (r >= 0 && c >= 0 && c < C && s.grid[r] && s.grid[r][c]) || null; }
    function ensureRow(s, r) { while (s.grid.length <= r) s.grid.push(new Array(C).fill(null)); }
    function neighbors(s, r, c) {
        const d = isOdd(s, r)
            ? [[-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0], [1, 1]]
            : [[-1, -1], [-1, 0], [0, -1], [0, 1], [1, -1], [1, 0]];
        const out = [];
        for (let i = 0; i < 6; i++) {
            const rr = r + d[i][0], cc = c + d[i][1];
            if (rr >= 0 && cc >= 0 && cc < C) out.push([rr, cc]);
        }
        return out;
    }
    function rebuildList(s) {
        const g = s.grid;
        while (g.length > 0 && g[g.length - 1].every(x => !x)) g.pop();
        s.list = [];
        for (let r = 0; r < g.length; r++) for (let c = 0; c < C; c++) {
            if (g[r][c]) s.list.push({ x: wx(s, r, c), y: wy(r), row: r, col: c });
        }
    }
    function ceilingConnected(s) {
        const seen = new Set();
        const stack = [];
        for (let c = 0; c < C; c++) if (s.grid[0] && s.grid[0][c]) { stack.push([0, c]); seen.add('0,' + c); }
        while (stack.length) {
            const cur = stack.pop();
            const nb = neighbors(s, cur[0], cur[1]);
            for (let i = 0; i < nb.length; i++) {
                const nr = nb[i][0], nc = nb[i][1], key = nr + ',' + nc;
                if (seen.has(key) || !(s.grid[nr] && s.grid[nr][nc])) continue;
                seen.add(key);
                stack.push([nr, nc]);
            }
        }
        return seen;
    }
    function floodFill(s, r, c, color) {
        const seen = new Set();
        const stack = [[r, c]];
        const out = [];
        while (stack.length) {
            const cur = stack.pop();
            const cr = cur[0], cc = cur[1], key = cr + ',' + cc;
            if (seen.has(key)) continue;
            seen.add(key);
            const cell = s.grid[cr] && s.grid[cr][cc];
            if (!cell || cell.color !== color) continue;
            out.push([cr, cc]);
            const nb = neighbors(s, cr, cc);
            for (let i = 0; i < nb.length; i++) stack.push(nb[i]);
        }
        return out;
    }
    // nearest EMPTY cell that touches the cluster (or is on the top row)
    function findStickCell(s, x, y) {
        let best = null, bestD = Infinity;
        for (let r = 0; r <= s.grid.length; r++) {
            for (let c = 0; c < C; c++) {
                if (cellAt(s, r, c)) continue;
                let anchored = (r === 0);
                if (!anchored) {
                    const nb = neighbors(s, r, c);
                    for (let i = 0; i < nb.length; i++) if (cellAt(s, nb[i][0], nb[i][1])) { anchored = true; break; }
                }
                if (!anchored) continue;
                const dx = wx(s, r, c) - x, dy = wy(r) - y;
                const d = dx * dx + dy * dy;
                if (d < bestD) { bestD = d; best = { r: r, c: c }; }
            }
        }
        return best || { r: 0, c: (C >> 1) };
    }

    function newCell(s, color) { return { id: s.nextId++, color: color }; }

    function newBoard(s, rows, colors) {
        s.grid = [];
        s.rowShift = 0;
        s.shots = [];
        for (let r = 0; r < rows; r++) {
            const row = [];
            for (let c = 0; c < C; c++) {
                const density = (r === 0) ? 1.0 : 0.96;
                if (s.rng() < density) row.push(newCell(s, (s.rng() * colors) | 0));
                else row.push(null);
            }
            s.grid.push(row);
        }
        const keep = ceilingConnected(s);
        for (let r = 0; r < s.grid.length; r++) for (let c = 0; c < C; c++) {
            if (s.grid[r][c] && !keep.has(r + ',' + c)) s.grid[r][c] = null;
        }
        rebuildList(s);
        s.events.push({ type: 'board' });
    }

    function popCell(s, r, c) {
        const cell = s.grid[r][c];
        s.events.push({ type: 'pop', id: cell.id, color: cell.color, x: wx(s, r, c), y: wy(r) });
        s.grid[r][c] = null;
        s.score += 10;
    }
    function dropOrphans(s) {
        const keep = ceilingConnected(s);
        let n = 0;
        for (let r = 0; r < s.grid.length; r++) for (let c = 0; c < C; c++) {
            const cell = s.grid[r][c];
            if (cell && !keep.has(r + ',' + c)) {
                s.events.push({ type: 'fall', id: cell.id, color: cell.color, x: wx(s, r, c), y: wy(r) });
                s.grid[r][c] = null;
                s.score += 2;
                n++;
            }
        }
        return n;
    }
    function resolveMatch(s, r, c) {
        const cell = cellAt(s, r, c);
        if (!cell) return { matched: 0, fell: 0, cx: 0, cy: 0 };
        const comp = floodFill(s, r, c, cell.color);
        if (comp.length < 3) return { matched: 0, fell: 0, cx: 0, cy: 0 };
        let cx = 0, cy = 0;
        for (let i = 0; i < comp.length; i++) { cx += wx(s, comp[i][0], comp[i][1]); cy += wy(comp[i][0]); }
        cx /= comp.length; cy /= comp.length;
        for (let i = 0; i < comp.length; i++) popCell(s, comp[i][0], comp[i][1]);
        const fell = dropOrphans(s);
        return { matched: comp.length, fell: fell, cx: cx, cy: cy };
    }

    function pushDown(s) {
        const colors = levelColors(s.level);
        const row = [];
        for (let c = 0; c < C; c++) {
            if (s.rng() < 0.9) row.push(newCell(s, (s.rng() * colors) | 0));
            else row.push(null);
        }
        s.rowShift ^= 1;
        s.grid.unshift(row);
        s.events.push({ type: 'push' });
    }

    function anyBelowDanger(s) {
        for (let i = 0; i < s.list.length; i++) if (s.list[i].y < DANGER_Y) return true;
        return false;
    }

    function startLevel(s, n) {
        s.level = n;
        newBoard(s, levelRows(n), levelColors(n));
        s.currentColor = (s.rng() * levelColors(n)) | 0;
        s.nextColor = (s.rng() * levelColors(n)) | 0;
        s.shotsThisPush = 0;
        s.pendingPush = false;
        s.punches = [];
        s.phase = 'play';
        s.events.push({ type: 'level', level: n });
    }

    function levelClear(s) {
        const bonus = levelBonus(s.level);
        s.score += bonus;
        s.phase = 'clearing';
        s.clearTicks = CLEAR_TICKS;
        s.shots = [];
        s.events.push({ type: 'clear', level: s.level, bonus: bonus });
    }

    function gameOver(s) {
        s.phase = 'over';
        s.reason = 'over';
        s.events.push({ type: 'over' });
    }

    function fire(s, bits) {
        const aim = qToAim((bits >>> 1) & 4095);
        let powQ = (bits >>> 13) & 1023;
        if (powQ > POW_STEPS) powQ = POW_STEPS;
        const p = Math.max(MIN_FIRE, powQ / POW_STEPS);
        const ca = cosA(aim), sa = sinA(aim);
        const speed = SHOT_BASE + p * (SHOT_MAX - SHOT_BASE);
        const shot = {
            id: s.nextId++,
            x: SHOOTER_X + WAND_LEN * ca,
            y: SHOOTER_Y + WAND_LEN * sa,
            vx: ca * speed, vy: sa * speed,
            color: s.currentColor, power: p
        };
        s.shots.push(shot);
        s.shotsFired++;
        s.events.push({ type: 'fire', id: shot.id, color: shot.color, x: shot.x, y: shot.y, power: p, aim: aim });
        s.shotsThisPush++;
        if (s.shotsThisPush >= SHOTS_PER_PUSH) { s.shotsThisPush = 0; s.pendingPush = true; }
        s.currentColor = s.nextColor;
        s.nextColor = (s.rng() * levelColors(s.level)) | 0;
    }

    function stick(s, b) {
        const cell = findStickCell(s, b.x, b.y);
        ensureRow(s, cell.r);
        const nc = { id: b.id, color: b.color };
        s.grid[cell.r][cell.c] = nc;
        s.events.push({ type: 'stick', id: b.id, r: cell.r, c: cell.c, x: wx(s, cell.r, cell.c), y: wy(cell.r), power: b.power });
        const res = resolveMatch(s, cell.r, cell.c);
        let bonus = 0;
        if (res.matched >= 10) bonus = 500;
        else if (res.matched >= 5) bonus = 150;
        else if (res.matched >= 4) bonus = 50;
        s.score += bonus;
        if (res.matched >= 3) s.events.push({ type: 'match', matched: res.matched, fell: res.fell, cx: res.cx, cy: res.cy, bonus: bonus });
        // DOUBLE PUNCH: 5+ fell → delayed second reward (lost if the phase changes first)
        if (res.fell >= 5) s.punches.push({ t: PUNCH_TICKS, fell: res.fell });
        if (s.pendingPush) { s.pendingPush = false; pushDown(s); dropOrphans(s); }
        rebuildList(s);
        if (s.list.length === 0) { levelClear(s); return; }
        if (anyBelowDanger(s)) { gameOver(s); return; }
    }

    function stepShots(s) {
        const step = DT / SUB;
        for (let i = s.shots.length - 1; i >= 0; i--) {
            const b = s.shots[i];
            let stuck = false, lost = false;
            for (let sub = 0; sub < SUB && !stuck && !lost; sub++) {
                b.x += b.vx * step; b.y += b.vy * step;
                if (b.x < -WALL_X || b.x > WALL_X) {
                    if (s.difficulty === 'master') { lost = true; break; }
                    if (b.x < -WALL_X) { b.x = -WALL_X; b.vx = Math.abs(b.vx); }
                    else { b.x = WALL_X; b.vx = -Math.abs(b.vx); }
                    s.events.push({ type: 'bounce' });
                }
                if (b.y > CEILING_Y) { stuck = true; break; }
                for (let k = 0; k < s.list.length; k++) {
                    const g = s.list[k];
                    const dx = b.x - g.x, dy = b.y - g.y;
                    if (dx * dx + dy * dy < HIT2) { stuck = true; break; }
                }
            }
            if (lost) {
                s.shots.splice(i, 1);
                s.events.push({ type: 'lost', id: b.id });
                continue;
            }
            if (stuck) {
                s.shots.splice(i, 1);
                stick(s, b);
                // v1 kept stepping the other balls after a clear/over in the same
                // frame; the sim stops — nothing after the round ends can score.
                if (s.phase !== 'play') return;
            }
        }
    }

    function init(seed, opts) {
        const s = {
            seed: seed >>> 0,
            rng: mulberry32(seed >>> 0),
            difficulty: (opts && opts.difficulty === 'master') ? 'master' : 'initiate',
            tick: 0,
            phase: 'play',
            reason: null,
            score: 0,
            level: 1,
            grid: [],
            rowShift: 0,
            list: [],
            shots: [],
            currentColor: 0,
            nextColor: 0,
            shotsThisPush: 0,
            shotsFired: 0,
            pendingPush: false,
            clearTicks: 0,
            punches: [],
            nextId: 1,
            events: []
        };
        startLevel(s, 1);
        return s;
    }

    // ------------------------------------------------------------
    //  step(s, bits) — one 1/60 s tick. Order mirrors the v1 frame:
    //  timers (v1 setTimeout fired between frames), input (v1 fire()
    //  ran in the key/pointer handler before the frame), flight,
    //  then the clearing countdown.
    // ------------------------------------------------------------
    function step(s, bits) {
        if (s.phase === 'over') return;

        // DOUBLE PUNCH timers
        for (let i = 0; i < s.punches.length; i++) {
            const p = s.punches[i];
            p.t--;
            if (p.t <= 0) {
                if (s.phase === 'play') {
                    const pts = p.fell * 15;
                    s.score += pts;
                    s.events.push({ type: 'punch', fell: p.fell, pts: pts });
                }
                s.punches.splice(i, 1); i--;
            }
        }

        if (s.phase === 'play' && (bits & 1)) fire(s, bits);

        if (s.phase === 'play') stepShots(s);

        if (s.phase === 'over') return;

        if (s.phase === 'clearing') {
            s.clearTicks--;
            if (s.clearTicks <= 0) startLevel(s, s.level + 1);
        }

        s.tick++;
    }

    function score(s) { return s.score; }
    function done(s) { return s.phase === 'over' ? s.reason : null; }

    return {
        HZ: HZ, DT: DT, C: C, BUBBLE_R: BUBBLE_R, COL_W: COL_W, ROW_H: ROW_H, XOFF: XOFF, TOP_Y: TOP_Y,
        CEILING_Y: CEILING_Y, WALL_X: WALL_X, DANGER_Y: DANGER_Y, SHOOTER_X: SHOOTER_X, SHOOTER_Y: SHOOTER_Y,
        WAND_LEN: WAND_LEN, SHOTS_PER_PUSH: SHOTS_PER_PUSH, AIM_MIN: AIM_MIN, AIM_MAX: AIM_MAX,
        MIN_FIRE: MIN_FIRE, SHOT_BASE: SHOT_BASE, SHOT_MAX: SHOT_MAX,
        init: init, step: step, score: score, done: done,
        levelColors: levelColors, wx: wx, wy: wy, cellAt: cellAt, findStickCell: findStickCell,
        aimToQ: aimToQ, qToAim: qToAim, powToQ: powToQ, packFire: packFire, sinA: sinA, cosA: cosA
    };
});
