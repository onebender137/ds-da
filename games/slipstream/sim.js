// ============================================================
//  SLIPSTREAM — sim.js  (DSDA Arcade Challenges, Phase 0)
//
//  Pure race logic. No DOM, no three.js, no audio, no window. The
//  cabinet (index.html) and replayd import this file at the same sha.
//
//  Contract (same shape as the other challenge sims):
//      SlipSim.init(seed, opts)   -> state     opts.mode: 'normal' | 'sunday' | 'endless'
//                                              (challenges: normal)
//      SlipSim.step(state, bits)  -> mutates state one 1/60 s tick
//      SlipSim.score(state)       -> int       timed: 600000 - ms (board points) · endless: metres
//      SlipSim.done(state)        -> null | 'finish'
//
//  The sim starts at the green light: the countdown / starter chat is pure
//  presentation (its length depends on whether her mocap loaded) and runs in
//  the renderer before the first step.
//
//  Input bits (one integer per tick):
//      bit 0       LEFT held
//      bit 1       RIGHT held
//      bit 2       TOUCH held (a finger is steering)
//      bits 3-14   drag this tick, signed 12-bit, units of 1/512 world unit
//                  (the renderer converts px -> world with TOUCH_SENS and carries
//                  the rounding remainder to the next tick)
//  The touch steer target lives in the sim (it starts at carX on touch-down and
//  snaps back to carX on a side-swipe crash, both of which depend on sim state).
//
//  Determinism rules:
//    * ONE sim rate: 60 Hz, pinned.
//    * mulberry32 for ALL state randomness (track, traffic, re-deals, endless chunks).
//    * No Math.exp in state: every exp in the v1 race code had a constant
//      argument at a fixed dt, so they are hardcoded literals below.
//    * Pedestrians always use the mocap crew's rules (walking pace, step-out
//      timing, near-miss corkscrew) — in v1 those depended on whether the GLB
//      loaded on that device, which made the race device-dependent.
// ============================================================
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.SlipSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const HZ = 60;
    const DT = 1 / HZ;

    // --- world + race constants: unchanged from the v1 cabinet ---
    const LANES = 4;
    const LANE_X = [-3.0, -1.0, 1.0, 3.0];
    const ROAD_HALF = 4.6;
    const CAR_MIN_X = -3.75, CAR_MAX_X = 3.75;
    const TRACK_LEN = 2400;
    const BASE_SPEED = 24, DRAFT_SPEED = 40, DIRT_SPEED = 12;
    const DRAFT_FAR = 15, DRAFT_PEAK = 6.5, DRAFT_NOSE = 3.0, DRAFT_CUSHION = 0.3;
    const DRAFT_LAT_IN = 0.55, DRAFT_LAT_OUT = 1.35;
    const COL_DIST = 3.0, CAR_LANE_TOL = 1.2;
    const WALL_TOL = 1.4, WALL_DEPTH = 1.5, DIRT_TOL = 1.3;
    const PED_TOL_X = 1.1, PED_TOL_Z = 1.5;
    const BOOST_SPEED = 56, BOOST_TIME = 2.5;
    const POINTS_MAX = 600000;
    const M_PER_UNIT = 0.889;
    const STEER_SPEED = 7.5;
    const PED_REAL_SPEED = 1.3;
    const CP_LEN = 640, CLOCK_START = 32, TRAFFIC_MAX = 9;
    const CHUNK = 100, GEN_AHEAD = 280;
    const DRAG_Q = 512;
    const MODES = {
        normal: { timed: true, traffic: 7, tSpeed: [15, 21], dirt: 16, walls: 22, peds: 6, boosts: 7 },
        sunday: { timed: true, traffic: 4, tSpeed: [13, 18], dirt: 5, walls: 7, peds: 2, boosts: 9 },
        endless: { timed: false, traffic: 5, tSpeed: [15, 21] }
    };
    const cpBonus = stage => Math.max(10, 25 - 1.1 * (stage - 1));
    const endlessDensity = stage => Math.min(1.7, 0.6 + 0.1 * stage);
    const endlessTraffic = stage => Math.min(9, 5 + Math.floor(stage / 2));

    // 1 - exp(-k * dt) at dt = 1/60, precomputed (Math.exp is not bit-identical across engines)
    const K_STEER_KEY = 0.3934693402873666;    // k = 30
    const K_STEER_IDLE = 0.3296799539643607;   // k = 24
    const K_DRAFT_IN = 0.07295908348740654;    // 1/0.22
    const K_DRAFT_OUT = 0.02061781866875978;   // 1/0.8
    const K_SPEED_BOOST = 0.07995558537067671; // k = 5
    const K_SPEED = 0.048770575499285984;      // k = 3

    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

    function mulberry32(a) {
        return function () {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            let t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }
    const rand = (s, a, b) => a + s.rng() * (b - a);
    const randi = (s, a, b) => Math.floor(rand(s, a, b + 1));

    // --- input packing ---
    function packInput(left, right, touch, dragQ) {
        const d = clamp(dragQ | 0, -2047, 2047) & 4095;
        return (left ? 1 : 0) | (right ? 2 : 0) | (touch ? 4 : 0) | (d << 3);
    }
    function dragOf(bits) { const f = (bits >>> 3) & 4095; return f >= 2048 ? f - 4096 : f; }

    // --- slipstream wake field (unchanged) ---
    function wakeAt(gap, dx) {
        if (gap >= DRAFT_FAR || gap <= DRAFT_NOSE - 1.6) return 0;
        let s;
        if (gap > DRAFT_PEAK) {
            const t = (DRAFT_FAR - gap) / (DRAFT_FAR - DRAFT_PEAK);
            s = t * t;
        } else {
            const u = clamp((gap - DRAFT_NOSE) / (DRAFT_PEAK - DRAFT_NOSE), 0, 1);
            s = DRAFT_CUSHION + (1 - DRAFT_CUSHION) * u * u * (3 - 2 * u);
        }
        const a = Math.abs(dx);
        if (a >= DRAFT_LAT_OUT) return 0;
        const l = a <= DRAFT_LAT_IN ? 1 : 1 - (a - DRAFT_LAT_IN) / (DRAFT_LAT_OUT - DRAFT_LAT_IN);
        return s * l * l;
    }

    // ------------------------------------------------------------
    //  track
    // ------------------------------------------------------------
    function blockedLanes(s, p, lane) {
        const set = new Set();
        for (const w of s.walls) if (w.lane !== lane && Math.abs(w.p - p) < 26) set.add(w.lane);
        for (const d of s.dirt) if (d.lane !== lane && p > d.pStart - 14 && p < d.pEnd + 14) set.add(d.lane);
        return set.size;
    }
    function newPed(s, p, wait) {
        const dir = s.rng() < 0.5 ? 1 : -1;
        let speed = rand(s, 1.4, 2.2);
        speed = Math.min(speed, PED_REAL_SPEED * rand(s, 0.85, 1.0));   // the mocap crew's walking pace
        return { id: s.nextId++, p: p, x: dir > 0 ? -(ROAD_HALF + 1) : (ROAD_HALF + 1), dir: dir, speed: speed,
            alive: true, t: 0, kt: -1, kx: 0, evT: -1, wait: wait };
    }
    function newWall(s, lane, p) { return { id: s.nextId++, lane: lane, p: p, cd: 0, kt: -1, kx: 0, kv: 0 }; }
    function newDirt(s, lane, pStart, pEnd) { return { id: s.nextId++, lane: lane, pStart: pStart, pEnd: pEnd }; }
    function newBoost(s, lane, p) { return { id: s.nextId++, lane: lane, p: p, taken: false }; }

    function genTrack(s) {
        s.dirt = []; s.walls = []; s.peds = []; s.boosts = [];
        if (s.mode === 'endless') { s.genUpTo = 150; streamHazards(s, 0); return; }
        const C = MODES[s.mode];
        const used = new Set();
        const near = p => Math.floor(p / 40);
        for (let i = 0; i < C.dirt; i++) {
            let lane, p, tries = 0;
            do { lane = randi(s, 0, 3); p = rand(s, 160, TRACK_LEN - 80); tries++; }
            while (tries < 40 && (near(p) === 0 || used.has('d' + lane + ':' + near(p)) || s.dirt.filter(d => d.lane !== lane && p < d.pEnd + 20 && p + 46 > d.pStart - 20).length >= 2));
            const len = rand(s, 24, 46);
            s.dirt.push(newDirt(s, lane, p, p + len));
            used.add('d' + lane + ':' + near(p));
            used.add('w' + lane + ':' + near(p));
        }
        for (let i = 0; i < C.walls; i++) {
            let lane, p, tries = 0;
            do { lane = randi(s, 0, 3); p = rand(s, 150, TRACK_LEN - 60); tries++; }
            while (tries < 60 && (near(p) === 0 || used.has('w' + lane + ':' + near(p)) || blockedLanes(s, p, lane) >= 2));
            s.walls.push(newWall(s, lane, p));
            used.add('w' + lane + ':' + near(p));
            used.add('d' + lane + ':' + near(p));
        }
        for (let i = 0; i < C.peds; i++) {
            const p = 300 + i * ((TRACK_LEN - 500) / C.peds) + rand(s, 0, 120);
            s.peds.push(newPed(s, p, true));      // every mode: the crew waits at the shoulder
        }
        for (let i = 0; i < C.boosts; i++) {
            let lane, p, tries = 0, bad;
            do {
                lane = randi(s, 0, 3); p = 220 + i * ((TRACK_LEN - 420) / C.boosts) + rand(s, 0, 140); tries++;
                bad = s.dirt.some(d => d.lane === lane && p > d.pStart - 6 && p < d.pEnd + 6) || s.walls.some(w => w.lane === lane && Math.abs(w.p - p) < 10);
            } while (bad && tries < 30);
            s.boosts.push(newBoost(s, lane, p));
        }
        s.events.push({ type: 'hazards' });
    }
    function stochN(s, x) { const n = Math.floor(x); return n + (s.rng() < x - n ? 1 : 0); }
    function genChunk(s, p0, p1) {
        const k = endlessDensity(s.stage), L = p1 - p0, near = p => Math.floor(p / 40);
        const taken = (lane, p) => s.walls.some(w => w.lane === lane && near(w.p) === near(p)) || s.dirt.some(d => d.lane === lane && near(d.pStart) === near(p));
        for (let i = stochN(s, 16 / 2240 * L * k); i > 0; i--) {
            let lane, p, tries = 0;
            do { lane = randi(s, 0, 3); p = rand(s, p0, p1); tries++; }
            while (tries < 40 && (taken(lane, p) || s.dirt.filter(d => d.lane !== lane && p < d.pEnd + 20 && p + 46 > d.pStart - 20).length >= 2));
            if (tries >= 40) continue;
            s.dirt.push(newDirt(s, lane, p, p + rand(s, 24, 46)));
        }
        for (let i = stochN(s, 22 / 2240 * L * k); i > 0; i--) {
            let lane, p, tries = 0;
            do { lane = randi(s, 0, 3); p = rand(s, p0, p1); tries++; }
            while (tries < 60 && (taken(lane, p) || blockedLanes(s, p, lane) >= 2));
            if (tries >= 60) continue;
            s.walls.push(newWall(s, lane, p));
        }
        for (let i = stochN(s, 6 / 2240 * L * Math.min(1.3, k)); i > 0; i--) {
            s.peds.push(newPed(s, rand(s, p0, p1), true));
        }
        for (let i = stochN(s, 8 / 2240 * L); i > 0; i--) {
            let lane, p, tries = 0, bad;
            do {
                lane = randi(s, 0, 3); p = rand(s, p0, p1); tries++;
                bad = s.dirt.some(d => d.lane === lane && p > d.pStart - 6 && p < d.pEnd + 6) || s.walls.some(w => w.lane === lane && Math.abs(w.p - p) < 10);
            } while (bad && tries < 30);
            s.boosts.push(newBoost(s, lane, p));
        }
    }
    function streamHazards(s, dist) {
        let made = false;
        while (s.genUpTo < dist + GEN_AHEAD) { genChunk(s, s.genUpTo, s.genUpTo + CHUNK); s.genUpTo += CHUNK; made = true; }
        const behind = dist - 40;
        let culled = false;
        if (s.dirt.some(d => d.pEnd < behind) || s.walls.some(w => w.p < behind) || s.peds.some(p => p.p < behind) || s.boosts.some(b => b.p < behind)) {
            s.dirt = s.dirt.filter(d => d.pEnd >= behind);
            s.walls = s.walls.filter(w => w.p >= behind);
            s.peds = s.peds.filter(p => p.p >= behind);
            s.boosts = s.boosts.filter(b => b.p >= behind);
            culled = true;
        }
        if (made || culled) s.events.push({ type: 'hazards' });
    }

    // ------------------------------------------------------------
    //  traffic
    // ------------------------------------------------------------
    function buildTraffic(s) {
        s.traffic = [];
        const C = MODES[s.mode];
        for (let i = 0; i < C.traffic; i++) {
            const lane = i % LANES;
            const p = 40 + i * rand(s, 18, 34) + rand(s, 0, 12);
            s.traffic.push({ lane: lane, p: p, speed: rand(s, C.tSpeed[0], C.tSpeed[1]), cd: 0, prevGap: 1 });
        }
    }
    function addTrafficCar(s) {
        if (s.traffic.length >= TRAFFIC_MAX) return;
        const C = MODES[s.mode];
        const p = s.playerDist + rand(s, 110, 140);
        let bestL = 0, bestS = -1;
        for (let l = 0; l < LANES; l++) { let nr = 1e9; for (const o of s.traffic) if (o.lane === l) nr = Math.min(nr, Math.abs(o.p - p)); if (nr > bestS) { bestS = nr; bestL = l; } }
        s.traffic.push({ lane: bestL, p: p, speed: rand(s, C.tSpeed[0], C.tSpeed[1]), cd: 0.4, prevGap: 1 });
        s.events.push({ type: 'addcar', i: s.traffic.length - 1 });
    }

    // ------------------------------------------------------------
    //  collisions
    // ------------------------------------------------------------
    function hitRear(s, c, ci) {
        s.cleanRun = false;
        s.boostTimer = 0;
        s.speed = 9;
        s.recoverTimer = 1.0;
        s.collisionCooldown = 0.7;
        const gap = c.p - s.playerDist, cx = LANE_X[c.lane];
        let side = 0;
        if (gap < 1.2) {
            side = s.carX >= cx ? 1 : -1;
            s.carX = clamp(cx + side * (CAR_LANE_TOL + 0.06), CAR_MIN_X, CAR_MAX_X);
            s.carVX = side * 3.5;
            s.steerTarget = s.steerTarget === null ? null : s.carX;
        } else {
            c.p = Math.max(c.p + 0.6, s.playerDist + COL_DIST + 0.5);
        }
        c.speed = Math.max(c.speed, 24);
        s.events.push({ type: 'hitrear', i: ci, side: side, gap: gap, cx: cx });
    }
    function hitWall(s, w) {
        if (w.cd > 0) return;
        s.cleanRun = false;
        w.cd = 0.8;
        s.boostTimer = 0;
        s.speed = 10;
        s.recoverTimer = 1.0;
        w.kt = 0; w.kx = (s.carX - LANE_X[w.lane]) < 0 ? 1 : -1; w.kv = 20;
        s.events.push({ type: 'hitwall', id: w.id, lane: w.lane, kx: w.kx });
    }
    function hitPed(s, p) {
        if (s.pedCooldown > 0) return;
        s.cleanRun = false;
        s.pedCooldown = 0.9;
        p.alive = false;
        p.kt = 0; p.kx = p.x >= s.carX ? 1 : -1;
        s.boostTimer = 0;
        s.speed = 12;
        s.recoverTimer = 0.8;
        s.events.push({ type: 'hitped', id: p.id, kx: p.kx });
    }

    function finish(s) {
        if (s.phase !== 'play') return;
        s.phase = 'finish';
        s.reason = 'finish';
        s.finishTime = s.elapsedTicks * 1000 / HZ;
        if (s.mode === 'endless') s.finishDist = Math.round(s.playerDist * M_PER_UNIT);
        s.events.push({ type: 'finish', time: s.finishTime, dist: s.finishDist, clean: s.cleanRun });
    }

    function init(seed, opts) {
        opts = opts || {};
        const mode = MODES[opts.mode] ? opts.mode : 'normal';
        const s = {
            seed: seed >>> 0, rng: mulberry32(seed >>> 0), mode: mode,
            tick: 0, phase: 'play', reason: null, elapsedTicks: 0,
            playerDist: 0, speed: 0, carX: 0, carVX: 0, target: BASE_SPEED,
            drafting: false, draftPull: 0, onDirt: false,
            recoverTimer: 0, boostTimer: 0, collisionCooldown: 0, pedCooldown: 0,
            clockLeft: CLOCK_START, stage: 1, nextCp: CP_LEN, finishDist: 0, finishTime: 0, cleanRun: true,
            steerTarget: null, touchActive: false,
            dirt: [], walls: [], peds: [], boosts: [], traffic: [], genUpTo: 0,
            nextId: 1, events: []
        };
        genTrack(s);
        buildTraffic(s);
        return s;
    }

    // ------------------------------------------------------------
    //  step(s, bits) — one 1/60 s tick of the race. Order mirrors the v1
    //  'play' frame: clock, steering, wake + rear-ends, speed, dirt, walls,
    //  pedestrians, speed pads, traffic, timers, finish / endless clock.
    // ------------------------------------------------------------
    function step(s, bits) {
        if (s.phase !== 'play') return;
        const dt = DT;
        s.elapsedTicks++;

        // --- touch steer target (v1 touchStart / touchMove / touchEnd) ---
        const touch = (bits & 4) !== 0;
        if (!touch) s.steerTarget = null;
        else {
            if (!s.touchActive || s.steerTarget === null) s.steerTarget = s.carX;
            const dq = dragOf(bits);
            if (dq) s.steerTarget = clamp(s.steerTarget + dq / DRAG_Q, CAR_MIN_X, CAR_MAX_X);
        }
        s.touchActive = touch;

        // --- steering ---
        let steer = 0;
        if (bits & 1) steer -= 1;
        if (bits & 2) steer += 1;
        if (s.steerTarget !== null && steer === 0) s.carVX = clamp((s.steerTarget - s.carX) * 20, -13, 13);
        else { if (steer !== 0) s.steerTarget = null; s.carVX += (steer * STEER_SPEED - s.carVX) * (steer !== 0 ? K_STEER_KEY : K_STEER_IDLE); }
        const nx = s.carX + s.carVX * dt;
        s.carX = clamp(nx, CAR_MIN_X, CAR_MAX_X);
        if (s.carX !== nx) s.carVX = 0;

        // --- slipstream + rear collision ---
        let wake = 0;
        for (let i = 0; i < s.traffic.length; i++) {
            const c = s.traffic[i];
            const gap = c.p - s.playerDist;
            const dxl = Math.abs(LANE_X[c.lane] - s.carX);
            const w = wakeAt(gap, dxl);
            if (w > wake) wake = w;
            if (dxl < CAR_LANE_TOL && gap < COL_DIST && gap > -2.3 && s.collisionCooldown <= 0) hitRear(s, c, i);
            if (c.cd > 0) c.cd -= dt;
        }
        s.draftPull += (wake - s.draftPull) * (wake > 0.05 ? K_DRAFT_IN : K_DRAFT_OUT);
        s.drafting = s.draftPull > 0.12;
        let target = BASE_SPEED + (DRAFT_SPEED - BASE_SPEED) * s.draftPull;
        if (s.recoverTimer > 0) target = Math.min(target, BASE_SPEED * 0.72);
        if (s.boostTimer > 0) target = BOOST_SPEED;
        s.target = target;
        s.speed += (target - s.speed) * (s.boostTimer > 0 ? K_SPEED_BOOST : K_SPEED);
        s.playerDist += s.speed * dt;

        // --- dirt ---
        s.onDirt = false;
        for (const d of s.dirt) {
            if (Math.abs(LANE_X[d.lane] - s.carX) < DIRT_TOL && s.playerDist >= d.pStart && s.playerDist <= d.pEnd) { s.onDirt = true; break; }
        }
        if (s.onDirt) s.speed = Math.min(s.speed, DIRT_SPEED + 4);

        // --- barricades ---
        for (const w of s.walls) {
            if (w.cd > 0) w.cd -= dt;
            if (w.kt >= 0) { w.kt += dt; w.kv *= 1 - 2.2 * dt; w.p += w.kv * dt; continue; }
            if (Math.abs(LANE_X[w.lane] - s.carX) < WALL_TOL && Math.abs(s.playerDist - w.p) < WALL_DEPTH) hitWall(s, w);
        }

        // --- pedestrians (the mocap crew's rules on every device) ---
        if (s.pedCooldown > 0) s.pedCooldown -= dt;
        for (const p of s.peds) {
            if (p.kt >= 0) { p.kt += dt; p.x += p.kx * 5 * dt; p.p += Math.max(0, 9 - p.kt * 8) * dt; }
            if (!p.alive) continue;
            if (p.wait) { if (p.p - s.playerDist < Math.max(45, s.speed * (5.0 / p.speed))) p.wait = false; else continue; }
            if (p.evT >= 0) {
                p.evT += dt; if (p.evT > 2.5) p.evT = -2;
                if (Math.abs(s.carX - p.x) < PED_TOL_X && Math.abs(s.playerDist - p.p) < PED_TOL_Z) hitPed(s, p);
                continue;
            }
            if (p.evT === -1) {
                const ahead = p.p - s.playerDist, dx = Math.abs(s.carX - p.x);
                if (ahead > 0 && ahead < Math.max(2.5, s.speed * 0.32) && dx >= PED_TOL_X && dx < 2.6) {
                    p.evT = 0; s.events.push({ type: 'pedevade', id: p.id, x: p.x });
                }
            }
            p.x += p.dir * p.speed * dt;
            p.t += dt;
            if (p.x < -(ROAD_HALF + 1.2) || p.x > ROAD_HALF + 1.2) { p.alive = false; continue; }
            if (Math.abs(s.carX - p.x) < PED_TOL_X && Math.abs(s.playerDist - p.p) < PED_TOL_Z) hitPed(s, p);
        }

        // --- speed pads ---
        for (const b of s.boosts) {
            if (b.taken) continue;
            if (Math.abs(LANE_X[b.lane] - s.carX) < 1.0 && Math.abs(s.playerDist - b.p) < 1.6) {
                b.taken = true; s.boostTimer = BOOST_TIME;
                s.events.push({ type: 'boost', id: b.id });
            }
        }

        // --- traffic movement + recycle ---
        const C = MODES[s.mode];
        for (let ci = 0; ci < s.traffic.length; ci++) {
            const c = s.traffic[ci];
            let ahead = 0, slow = c.speed;
            for (const o of s.traffic) if (o !== c) { const d = o.p - c.p; if (d > 0 && d < 15) { ahead++; slow = Math.min(slow, o.speed); } }
            c.p += (ahead >= 2 ? Math.min(c.speed, slow) : c.speed) * dt;
            const gap = c.p - s.playerDist;
            if (c.prevGap > 0 && gap <= 0) s.events.push({ type: 'pass', i: ci, dx: LANE_X[c.lane] - s.carX, rel: s.speed - c.speed });
            c.prevGap = gap;
            if (-gap > 14) {
                c.p = s.playerDist + rand(s, 45, 110);
                let bestL = 0, bestS = -1;
                for (let l = 0; l < LANES; l++) {
                    let near = 1e9;
                    for (const o of s.traffic) if (o !== c) { const d = Math.abs(o.p - c.p); if (o.lane === l) near = Math.min(near, d); }
                    const sc = Math.min(near, 60) + s.rng() * 25;
                    if (sc > bestS) { bestS = sc; bestL = l; }
                }
                c.lane = bestL;
                let crowd = 0; for (const o of s.traffic) if (o !== c && Math.abs(o.p - c.p) < 14) crowd++;
                if (crowd >= 2) c.p += 22;
                c.speed = rand(s, C.tSpeed[0], C.tSpeed[1]);
                c.cd = 0.4; c.prevGap = 1;
                s.events.push({ type: 'redeal', i: ci });
            }
        }
        if (s.recoverTimer > 0) s.recoverTimer -= dt;
        if (s.boostTimer > 0) s.boostTimer -= dt;
        if (s.collisionCooldown > 0) s.collisionCooldown -= dt;

        // --- finish (timed) / clock, checkpoints and streaming (endless) ---
        if (s.mode === 'endless') {
            streamHazards(s, s.playerDist);
            s.clockLeft -= dt;
            if (s.playerDist >= s.nextCp) {
                const bonus = cpBonus(s.stage);
                s.clockLeft += bonus;
                s.stage++;
                s.nextCp += CP_LEN;
                while (s.traffic.length < endlessTraffic(s.stage)) addTrafficCar(s);
                s.events.push({ type: 'checkpoint', bonus: bonus, stage: s.stage });
            }
            if (s.clockLeft <= 0) { s.clockLeft = 0; finish(s); }
        } else if (s.playerDist >= TRACK_LEN) finish(s);

        if (s.phase === 'play') s.tick++;
    }

    function score(s) {
        if (MODES[s.mode].timed) return s.phase === 'finish' ? Math.round(POINTS_MAX - s.finishTime) : 0;
        return s.phase === 'finish' ? s.finishDist : Math.round(s.playerDist * M_PER_UNIT);
    }
    function done(s) { return s.phase === 'finish' ? 'finish' : null; }

    return {
        HZ: HZ, DT: DT, LANE_X: LANE_X, TRACK_LEN: TRACK_LEN, CAR_MIN_X: CAR_MIN_X, CAR_MAX_X: CAR_MAX_X,
        DRAG_Q: DRAG_Q, MODES: MODES, POINTS_MAX: POINTS_MAX, M_PER_UNIT: M_PER_UNIT,
        init: init, step: step, score: score, done: done, packInput: packInput, dragOf: dragOf, wakeAt: wakeAt
    };
});
