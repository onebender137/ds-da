// ============================================================
//  PIPEBOMB — sim.js  (DSDA Arcade Challenges, Phase 0)
//
//  Pure game logic. No DOM, no three.js, no audio, no window. The
//  cabinet (index.html) and replayd import this file at the same sha.
//
//  Contract (same shape as TappySim / DropBlockSim / ElvesSim):
//      PipeSim.init(seed, opts)   -> state
//            opts.diff: 'casual' | 'standard' | 'over'   (challenges: standard)
//            opts.attract: true  -> title-screen demo (enemies wander, no player)
//      PipeSim.step(state, bits)  -> mutates state one 1/60 s tick
//      PipeSim.score(state)       -> int
//      PipeSim.done(state)        -> null | 'over' | 'win'
//
//  Input bits (one integer per tick):
//      bits 0-5    stick X  1..63 (32 = centre)   -> x = (q-32)/31
//      bits 6-11   stick Y  1..63 (32 = centre)   -> y = (q-32)/31
//                  (0 in a field also means centre, so an idle tick is bits = 0)
//      bit 12      BOMB press (one-tick pulse)
//      bit 13      CONTINUE press (one-tick pulse; leaves the sector-clear screen)
//  Keyboard is the same vector at full deflection (±31); the touch stick is
//  quantized to 63 steps per axis before it reaches the sim.
//
//  Determinism rules (same as the other challenge cabinets):
//    * ONE sim rate: 60 Hz, pinned.
//    * mulberry32 for ALL state randomness. Random-comparator sorts (engine-
//      dependent) are replaced by Fisher-Yates on the seeded stream.
//    * No Math.hypot (not correctly rounded, engines differ) — sqrt(x*x+y*y).
//    * No Math.sin in state: the wraith wobble uses dsin(), a +/* polynomial
//      with exact range reduction. Time = ticks / 60, never wall clock.
//
//  State vs cosmetic: grid, player, bombs, blasts, pickups, enemies, timers,
//  lives, stats and score live here. Particles, smoke, decals, camera, block
//  rotations/tints, enemy trail dust, the mocap animation and every toast /
//  banner / SFX stay in the renderer, driven by s.events.
// ============================================================
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.PipeSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const HZ = 60;
    const DT = 1 / HZ;

    // --- constants: unchanged from the v1 cabinet ---
    const W = 13, H = 11, DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const SPAWN = { x: 1, y: 1 };
    const FUSE = 2.15, BLAST_LIFE = .52, ARM_DELAY = .028, PLAYER_R = .34;
    const BASE_SPEED = 3.3, BOOT_STEP = .45, MAX_BOOTS = 5, MAX_BOMBS = 8, MAX_RANGE = 8;
    const SECTORS = [
        { name: 'RECEIVING BAY', density: .36, time: 240, enemies: ['drip', 'drip', 'drip'] },
        { name: 'PALLET ROWS', density: .42, time: 230, enemies: ['drip', 'drip', 'valve', 'drip'] },
        { name: 'CRACKING UNIT', density: .46, time: 220, enemies: ['drip', 'valve', 'drip', 'valve', 'drip'] },
        { name: 'TANK FARM', density: .50, time: 210, enemies: ['valve', 'drip', 'valve', 'wraith', 'valve'] },
        { name: 'TURBINE HALLOW', density: .52, time: 200, enemies: ['valve', 'valve', 'drip', 'wraith', 'valve', 'drip'] },
        { name: 'REACTOR SUMP', density: .55, time: 200, enemies: ['valve', 'wraith', 'valve', 'valve', 'wraith', 'valve', 'drip'] }
    ];
    const DIFFS = {
        casual: { label: 'CASUAL', lives: 4, spd: .85, density: -.04, extra: 0 },
        standard: { label: 'STANDARD', lives: 3, spd: 1, density: 0, extra: 0 },
        over: { label: 'OVERPRESSURE', lives: 2, spd: 1.15, density: .05, extra: 1 }
    };
    const ENEMY_SCORE = { drip: 100, valve: 250, wraith: 400 };
    const WRAITH_SLEEP = 8, WRAITH_SCATTER = 5;
    const E_TURN_T = .55;          // the gas-mask trooper's 180° about-face (drip)
    const CLEAR_MIN_TICKS = 57;    // the clear card is up after .95 s — CONTINUE before that is ignored
    const STICK_Q = 31;

    const idx = (x, y) => y * W + x;
    const inB = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
    const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

    function mulberry32(a) {
        return function () {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            let t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }
    function shuffle(rng, arr) {
        for (let i = arr.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
        }
        return arr;
    }
    function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }
    function hyp(x, y) { return Math.sqrt(x * x + y * y); }

    // --- deterministic sin: exact range reduction + Taylor to x^17 ---
    const PI = 3.141592653589793, TWO_PI = 6.283185307179586, HALF_PI = 1.5707963267948966;
    function poly(x) {
        const x2 = x * x;
        return x * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 * (1 / 362880 +
            x2 * (-1 / 39916800 + x2 * (1 / 6227020800 + x2 * (-1 / 1307674368000 + x2 * (1 / 355687428096000)))))))));
    }
    function dsin(x) {
        x = x - Math.round(x / TWO_PI) * TWO_PI;        // [-PI, PI]
        if (x > HALF_PI) x = PI - x;
        else if (x < -HALF_PI) x = -PI - x;
        return poly(x);
    }

    // --- input packing ---
    function packInput(x, y, bomb, cont) {
        const qx = clamp(Math.round(x * STICK_Q), -STICK_Q, STICK_Q) + 32;
        const qy = clamp(Math.round(y * STICK_Q), -STICK_Q, STICK_Q) + 32;
        const b = (bomb ? 4096 : 0) | (cont ? 8192 : 0);
        if (qx === 32 && qy === 32) return b;                 // idle stick packs as 0
        return qx | (qy << 6) | b;
    }
    function inputVector(bits) {
        const qx = (bits & 63) || 32, qy = ((bits >>> 6) & 63) || 32;
        let x = (qx - 32) / STICK_Q, y = (qy - 32) / STICK_Q;
        const l = hyp(x, y);
        if (l > 1) { x /= l; y /= l; }
        return { x: x, y: y, l: Math.min(1, l) };
    }

    // ------------------------------------------------------------
    //  grid / physics
    // ------------------------------------------------------------
    function bombAt(s, cx, cy) {
        for (let i = 0; i < s.bombs.length; i++) {
            const b = s.bombs[i];
            if (!b.dead && Math.round(b.cx) === cx && Math.round(b.cy) === cy) return b;
        }
        return undefined;
    }
    function solidFor(s, x, y, ent) {
        if (!inB(x, y)) return true;
        const id = idx(x, y);
        if (s.walls[id] || s.blocks[id]) return true;
        const b = bombAt(s, x, y);
        if (b && !(ent && ent.isPlayer && b.ghost)) return true;
        return false;
    }
    function collides(s, px, py, r, e) {
        const x0 = Math.round(px - r), x1 = Math.round(px + r), y0 = Math.round(py - r), y1 = Math.round(py + r);
        for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) if (solidFor(s, cx, cy, e)) return true;
        return false;
    }
    function moveEntity(s, e, dx, dy) {
        const r = e.r;
        if (dx) {
            const nx = e.x + dx;
            if (!collides(s, nx, e.y, r, e)) e.x = nx;
            else {
                const row = Math.round(e.y), col = Math.round(nx + Math.sign(dx) * r);
                if (Math.abs(e.y - row) > .02 && Math.abs(e.y - row) < .46 && !solidFor(s, col, row, e) && !collides(s, e.x, row, r * .92, e)) {
                    e.y += Math.sign(row - e.y) * Math.min(Math.abs(row - e.y), Math.abs(dx));
                }
            }
        }
        if (dy) {
            const ny = e.y + dy;
            if (!collides(s, e.x, ny, r, e)) e.y = ny;
            else {
                const col = Math.round(e.x), row = Math.round(ny + Math.sign(dy) * r);
                if (Math.abs(e.x - col) > .02 && Math.abs(e.x - col) < .46 && !solidFor(s, col, row, e) && !collides(s, col, e.y, r * .92, e)) {
                    e.x += Math.sign(col - e.x) * Math.min(Math.abs(col - e.x), Math.abs(dy));
                }
            }
        }
    }
    function armedBlastAt(s, cx, cy) { const r = s.blasts.get(idx(cx, cy)); return !!(r && r.armed && r.life > 0); }

    // ------------------------------------------------------------
    //  sector build
    // ------------------------------------------------------------
    function rollLoot(s, i, count) {
        const st = s.stats;
        const out = i === 0 ? ['bomb', 'flame', 'boot', 'shield'] : ['bomb', 'flame'];
        const owned = k => (k === 'kick' && st.kick) || (k === 'magnet' && st.magnet) || (k === 'pierce' && st.pierce);
        const table = [['bomb', 9], ['flame', 9], ['boot', 7], ['scrap', 13], ['shield', 7], ['freeze', 6], ['kick', i >= 1 ? 5 : 0], ['magnet', i >= 1 ? 5 : 0], ['overdrive', i >= 2 ? 5 : 0], ['pierce', i >= 2 ? 3 : 0], ['heart', i >= 1 ? 2 : 0]];
        while (out.length < count) {
            let total = 0; const pool = [];
            for (const [k, w] of table) { if (w <= 0 || owned(k)) continue; pool.push([k, w]); total += w; }
            let r = s.rng() * total, chosen = 'scrap';
            for (const [k, w] of pool) { r -= w; if (r <= 0) { chosen = k; break; } }
            out.push(chosen);
            if (chosen === 'kick' || chosen === 'magnet' || chosen === 'pierce') { const e = table.find(x => x[0] === chosen); if (e) e[1] = 0; }
        }
        return shuffle(s.rng, out);
    }
    function sectorConfig(s, i) {
        if (i < SECTORS.length) return SECTORS[i];
        const n = i - SECTORS.length + 1, count = Math.min(10, 6 + n), en = [];
        for (let k = 0; k < count; k++) { const r = s.rng(); en.push(r < .5 ? 'valve' : r < .8 ? 'wraith' : 'drip'); }
        return { name: 'DEEP LINE ' + n, density: Math.min(.58, .5 + .01 * n), time: 200, enemies: en };
    }
    function newEnemy(s, type, x, y, spd, sleep) {
        return { id: s.nextId++, type: type, x: x, y: y, r: .3, spd: spd, tx: null, ty: null, dx: 0, dy: 0, fx: 0, fz: 1,
            seed: s.rng() * 10, dead: false, sleep: sleep, scatter: 0, turnT: 0 };
    }
    function buildSector(s, i) {
        const attract = s.attract, diff = s.diff;
        s.bombs = []; s.blasts = new Map(); s.enemies = []; s.pickups = [];
        s.exitRevealed = false; s.exitArmed = false;
        s.freezeEnemiesT = 0; s.overT = 0;
        const cfg = sectorConfig(s, i);
        s.cfgName = cfg.name;
        s.walls.fill(0); s.blocks.fill(0);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            if (x === 0 || y === 0 || x === W - 1 || y === H - 1 || (x % 2 === 0 && y % 2 === 0)) s.walls[idx(x, y)] = 1;
        }
        const safe = new Set([idx(1, 1), idx(2, 1), idx(1, 2)]);
        const cand = [];
        for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
            if (s.walls[idx(x, y)]) continue;
            if (Math.abs(x - SPAWN.x) + Math.abs(y - SPAWN.y) >= 7) cand.push([x, y]);
        }
        shuffle(s.rng, cand);
        const types = cfg.enemies.slice();
        if (!attract) for (let k = 0; k < diff.extra; k++) types.push(types[types.length - 1] || 'drip');
        const spawns = [];
        for (const c of cand) {
            if (spawns.length >= types.length) break;
            if (spawns.every(sp => Math.abs(sp[0] - c[0]) + Math.abs(sp[1] - c[1]) >= 3)) spawns.push(c);
        }
        while (spawns.length < types.length && cand.length > spawns.length) spawns.push(cand[spawns.length]);
        spawns.sort((a, b) => (Math.abs(a[0] - SPAWN.x) + Math.abs(a[1] - SPAWN.y)) - (Math.abs(b[0] - SPAWN.x) + Math.abs(b[1] - SPAWN.y)));
        types.sort((a, b) => (a === 'wraith') - (b === 'wraith'));
        const reserved = new Set(safe);
        for (const sp of spawns) {
            reserved.add(idx(sp[0], sp[1]));
            for (const d of DIRS) {
                const nx = sp[0] + d[0], ny = sp[1] + d[1];
                if (inB(nx, ny) && !s.walls[idx(nx, ny)]) { reserved.add(idx(nx, ny)); break; }
            }
        }
        const density = clamp(cfg.density + (attract ? 0 : diff.density), .2, .62);
        const blockCells = [];
        for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
            const id = idx(x, y);
            if (s.walls[id] || reserved.has(id)) continue;
            if (s.rng() < density) { s.blocks[id] = 1; blockCells.push(id); }
        }
        const far = blockCells.filter(id => { const x = id % W, y = Math.floor(id / W); return Math.abs(x - SPAWN.x) + Math.abs(y - SPAWN.y) >= 6; });
        s.exitIdx = blockCells.length ? pick(s.rng, far.length ? far : blockCells) : -1;
        const shuffled = shuffle(s.rng, blockCells.filter(id => id !== s.exitIdx));
        s.under = new Map();
        const loot = rollLoot(s, i, 6 + Math.min(3, Math.floor(i / 2)));
        loot.forEach((type, k) => { if (k < shuffled.length) s.under.set(shuffled[k], type); });
        s.blockCells = blockCells;            // creation order — the renderer instances blocks in this order
        const spdMult = (attract ? .8 : diff.spd) * Math.min(1.15, 1 + i * .02);
        types.forEach((type, k) => {
            const sp = spawns[k] || [W - 2, H - 2];
            const base = { drip: 1.35, valve: 1.95, wraith: 2.25 }[type];
            s.enemies.push(newEnemy(s, type, sp[0], sp[1], base * spdMult, type === 'wraith' && !attract ? WRAITH_SLEEP : 0));
        });
        s.enemiesAlive = s.enemies.length;
        const p = s.player;
        p.x = SPAWN.x; p.y = SPAWN.y; p.dead = false; p.deathT = 0; p.invuln = attract ? 0 : 2;
        s.timeLeft = cfg.time; s.hurryDone = false; s.spikeDone = false; s.killChain = 0; s.chainT = 0;
        s.cellsBreached = 0; s.hostilesDown = 0; s.bfsT = 0;
        if (!attract) s.snapshot = { score: s.score, lives: s.lives, stats: Object.assign({}, s.stats) };
        s.events.push({ type: 'sector', sector: i, name: cfg.name });
    }

    // ------------------------------------------------------------
    //  bombs / blasts / blocks / pickups
    // ------------------------------------------------------------
    function placeBomb(s) {
        const p = s.player;
        if (s.phase !== 'play' || p.dead || s.freezeT > 0) return;
        const cx = Math.round(p.x), cy = Math.round(p.y);
        let active = 0;
        for (const b of s.bombs) if (!b.dead) active++;
        const capped = s.overT <= 0 && active >= s.stats.bombs;
        if (capped || bombAt(s, cx, cy) || s.walls[idx(cx, cy)] || s.blocks[idx(cx, cy)]) { s.events.push({ type: 'deny' }); return; }
        const b = { id: s.nextId++, cx: cx, cy: cy, fuse: FUSE, ghost: true, dead: false, spawnT: 0, slide: null };
        s.bombs.push(b);
        s.events.push({ type: 'place', id: b.id, cx: cx, cy: cy });
    }
    function kickBomb(s, b, dx, dy) {
        const nx = b.cx + dx, ny = b.cy + dy;
        if (nx < 1 || ny < 1 || nx > W - 2 || ny > H - 2 || s.walls[idx(nx, ny)] || s.blocks[idx(nx, ny)] || bombAt(s, nx, ny)) return false;
        b.slide = { dx: dx, dy: dy, tx: nx, ty: ny }; b.ghost = true;
        s.events.push({ type: 'kick', id: b.id, cx: b.cx, cy: b.cy });
        return true;
    }
    function destroyBlock(s, id) {
        if (!s.blocks[id]) return;
        s.blocks[id] = 0;
        s.cellsBreached++; s.score += 10;
        const x = id % W, y = Math.floor(id / W);
        s.events.push({ type: 'block', id: id, x: x, y: y });
        if (id === s.exitIdx) {
            s.exitRevealed = true;
            s.events.push({ type: 'exit', x: x, y: y });
            return;
        }
        const type = s.under.get(id);
        if (!type) return;
        const pk = { id: s.nextId++, type: type, cx: x, cy: y, t: 0, dead: false, burn: 0, grace: .6 };
        s.pickups.push(pk);
        s.events.push({ type: 'reveal', id: pk.id, ptype: type, x: x, y: y });
    }
    function spawnBlastCell(s, c) {
        const key = idx(c.x, c.y);
        let rec = s.blasts.get(key);
        if (rec) { rec.life = Math.max(rec.life, BLAST_LIFE); rec.delay = Math.min(rec.delay, c.delay); return; }
        rec = { key: key, cx: c.x, cy: c.y, delay: c.delay, life: BLAST_LIFE, age: 0, armed: false, seq: s.blastSeq++,
            center: !!c.center, ax: !!(c.dir && c.dir[0] !== 0), pierce: !!s.stats.pierce };
        if (rec.delay <= 0) rec.armed = true;
        s.blasts.set(key, rec);
        s.events.push({ type: 'blastcell', key: key, x: c.x, y: c.y, center: !!c.center });
        for (const p of s.pickups) { if (!p.dead && p.grace <= 0 && Math.round(p.cx) === c.x && Math.round(p.cy) === c.y) p.burn = .3; }
    }
    function detonate(s, b) {
        if (b.dead) return;
        b.dead = true;
        const bcx = Math.round(b.cx), bcy = Math.round(b.cy);
        const cells = [{ x: bcx, y: bcy, delay: 0, center: true, dir: null }];
        for (const d of DIRS) {
            for (let r = 1; r <= s.stats.range; r++) {
                const nx = bcx + d[0] * r, ny = bcy + d[1] * r;
                if (!inB(nx, ny) || s.walls[idx(nx, ny)]) break;
                const id = idx(nx, ny);
                const other = bombAt(s, nx, ny);
                if (other && !other.dead) other.fuse = Math.min(other.fuse, .06);
                cells.push({ x: nx, y: ny, delay: r * ARM_DELAY, center: false, dir: d, end: r === s.stats.range });
                if (s.blocks[id]) { destroyBlock(s, id); if (!s.stats.pierce) break; }
            }
        }
        s.events.push({ type: 'boom', id: b.id, x: bcx, y: bcy, cells: cells.map(c => [c.x, c.y, c.center ? 1 : 0]), pierce: !!s.stats.pierce });
        for (const c of cells) spawnBlastCell(s, c);
    }
    function updateBlasts(s, dt, damage) {
        for (const rec of Array.from(s.blasts.values())) {
            if (!rec.armed) { rec.delay -= dt; if (rec.delay <= 0) { rec.armed = true; rec.age = 0; } else continue; }
            rec.age += dt; rec.life -= dt;
            if (rec.life <= 0) { s.blasts.delete(rec.key); continue; }
        }
        if (!damage) return;
        const p = s.player;
        if (!p.dead && p.invuln <= 0 && armedBlastAt(s, Math.round(p.x), Math.round(p.y))) hitPlayer(s);
        for (const e of s.enemies) { if (!e.dead && armedBlastAt(s, Math.round(e.x), Math.round(e.y))) killEnemy(s, e); }
        for (const pk of s.pickups) { if (!pk.dead && pk.grace <= 0 && armedBlastAt(s, Math.round(pk.cx), Math.round(pk.cy))) pk.burn = .3; }
    }
    function updatePickups(s, dt) {
        const p = s.player;
        for (const pk of s.pickups) {
            if (pk.dead) continue;
            pk.t += dt; pk.grace = Math.max(0, pk.grace - dt);
            if (pk.burn > 0) {
                pk.burn -= dt;
                if (pk.burn <= 0) { pk.dead = true; s.events.push({ type: 'burnt', id: pk.id, x: pk.cx, y: pk.cy }); }
                continue;
            }
            if (s.stats.magnet && s.phase === 'play' && !p.dead && s.freezeT <= 0) {
                const dx = p.x - pk.cx, dy = p.y - pk.cy, d = hyp(dx, dy);
                if (d < 3.4 && d > .05) {
                    const pull = 1.5 + (3.4 - d) * 1.4;
                    pk.cx += dx / d * pull * dt; pk.cy += dy / d * pull * dt;
                }
            }
            if (s.phase === 'play' && !p.dead && hyp(p.x - pk.cx, p.y - pk.cy) < .55) collectPickup(s, pk);
        }
        s.pickups = s.pickups.filter(pk => !pk.dead);
    }
    function collectPickup(s, pk) {
        pk.dead = true;
        const st = s.stats;
        let dup = false;
        switch (pk.type) {
            case 'bomb': st.bombs = Math.min(MAX_BOMBS, st.bombs + 1); s.score += 50; break;
            case 'flame': st.range = Math.min(MAX_RANGE, st.range + 1); s.score += 50; break;
            case 'boot': st.boots = Math.min(MAX_BOOTS, st.boots + 1); s.score += 50; break;
            case 'scrap': s.score += 250; break;
            case 'shield': st.shield = 1; s.score += 50; break;
            case 'heart': s.lives = Math.min(6, s.lives + 1); s.score += 50; break;
            case 'kick': if (st.kick) { s.score += 150; dup = true; } else { st.kick = true; s.score += 100; } break;
            case 'magnet': if (st.magnet) { s.score += 150; dup = true; } else { st.magnet = true; s.score += 100; } break;
            case 'pierce': if (st.pierce) { s.score += 150; dup = true; } else { st.pierce = true; s.score += 100; } break;
            case 'freeze': s.freezeEnemiesT = Math.min(10, s.freezeEnemiesT + 6); s.score += 50; break;
            case 'overdrive': s.overT = Math.min(12, s.overT + 8); s.score += 50; break;
        }
        s.events.push({ type: 'collect', id: pk.id, ptype: pk.type, x: pk.cx, y: pk.cy, dup: dup });
    }

    // ------------------------------------------------------------
    //  enemies
    // ------------------------------------------------------------
    function computeBFS(s) {
        const bfs = s.bfs;
        bfs.fill(-1);
        const sx = Math.round(s.player.x), sy = Math.round(s.player.y);
        if (!inB(sx, sy)) return;
        bfs[idx(sx, sy)] = 0;
        const q = [[sx, sy]]; let h = 0;
        while (h < q.length) {
            const cur = q[h++], x = cur[0], y = cur[1], d = bfs[idx(x, y)];
            for (const dir of DIRS) {
                const nx = x + dir[0], ny = y + dir[1];
                if (!inB(nx, ny) || bfs[idx(nx, ny)] >= 0 || solidFor(s, nx, ny, null)) continue;
                bfs[idx(nx, ny)] = d + 1; q.push([nx, ny]);
            }
        }
    }
    function chooseDir(s, e) {
        const cx = Math.round(e.x), cy = Math.round(e.y);
        const chase = e.type === 'valve' && !s.attract && s.rng() < .68;
        const opts = [];
        for (const d of DIRS) {
            const nx = cx + d[0], ny = cy + d[1];
            if (nx < 1 || ny < 1 || nx > W - 2 || ny > H - 2) continue;
            if (solidFor(s, nx, ny, e)) continue;
            let w = 1 + s.rng() * 1.4;
            if (e.dx === -d[0] && e.dy === -d[1]) w -= .9;
            if (s.blasts.get(idx(nx, ny))) w -= 8;
            if (chase) { const di = s.bfs[idx(nx, ny)]; if (di >= 0) w += (14 - di) * .55; }
            opts.push({ d: d, w: w });
        }
        if (!opts.length) { e.tx = cx; e.ty = cy; e.dx = 0; e.dy = 0; return; }
        opts.sort((a, b) => b.w - a.w);
        const d = opts[0].d;
        // the gas-mask trooper (drip) plants his feet for a 180 (Walking Turn 180)
        if (e.type === 'drip' && (e.dx || e.dy) && d[0] === -e.dx && d[1] === -e.dy) { e.turnT = E_TURN_T; s.events.push({ type: 'turn', id: e.id }); }
        e.dx = d[0]; e.dy = d[1]; e.tx = cx + d[0]; e.ty = cy + d[1];
    }
    function updateEnemies(s, dt) {
        const attract = s.attract, frozen = s.freezeEnemiesT > 0, p = s.player;
        s.bfsT -= dt;
        if (s.bfsT <= 0 && !attract && !frozen) { computeBFS(s); s.bfsT = .35; }
        const time = s.tick * DT;
        for (const e of s.enemies) {
            if (e.dead) continue;
            if (!frozen) {
                if (e.type === 'wraith') {
                    if (e.sleep > 0) {
                        e.sleep -= dt;
                        if (e.sleep <= 0 && s.phase === 'play') s.events.push({ type: 'wraithwake', id: e.id });
                        continue;
                    }
                    const far = { x: SPAWN.x < W / 2 ? W - 2 : 1, y: SPAWN.y < H / 2 ? H - 2 : 1 };
                    if (e.scatter > 0) e.scatter -= dt;
                    const tgt = attract ? SPAWN : (p.dead || e.scatter > 0) ? far : p;
                    const dx = tgt.x - e.x, dy = tgt.y - e.y, d = hyp(dx, dy) || 1;
                    const wob = dsin(time * 2.1 + e.seed) * .55, px = -dy / d, py = dx / d;
                    const vx = (dx / d + px * wob) * e.spd, vy = (dy / d + py * wob) * e.spd;
                    e.x = clamp(e.x + vx * dt, 1, W - 2); e.y = clamp(e.y + vy * dt, 1, H - 2);
                    e.fx = vx; e.fz = vy;
                } else if (e.turnT > 0) {
                    e.turnT -= dt;
                    if (e.turnT <= 0) { e.turnT = 0; e.fx = e.dx; e.fz = e.dy; }
                } else {
                    if (e.tx === null || solidFor(s, e.tx, e.ty, e)) chooseDir(s, e);
                    const dx = e.tx - e.x, dy = e.ty - e.y, dist = hyp(dx, dy);
                    if (dist < 1e-4) chooseDir(s, e);
                    else {
                        const step = e.spd * dt;
                        if (dist <= step) { e.x = e.tx; e.y = e.ty; chooseDir(s, e); }
                        else { e.x += dx / dist * step; e.y += dy / dist * step; e.fx = dx; e.fz = dy; }
                    }
                }
            }
            if (!attract && !frozen && !p.dead && p.invuln <= 0 && s.freezeT <= 0 && hyp(p.x - e.x, p.y - e.y) < .58) hitPlayer(s);
        }
        s.enemies = s.enemies.filter(e => !e.dead);
    }
    function killEnemy(s, e) {
        if (e.dead) return;
        e.dead = true; s.enemiesAlive--; s.hostilesDown++;
        const val = ENEMY_SCORE[e.type];
        s.score += val;
        s.killChain++; s.chainT = .7;
        let bonus = 0;
        if (s.killChain >= 2) { bonus = 100 * s.killChain; s.score += bonus; }
        s.events.push({ type: 'kill', id: e.id, etype: e.type, x: e.x, y: e.y, val: val, chain: s.killChain, bonus: bonus });
    }
    function spawnWraiths(s) {
        const p = s.player;
        const corners = [[1, 1], [W - 2, 1], [1, H - 2], [W - 2, H - 2]];
        const d2 = c => (c[0] - p.x) * (c[0] - p.x) + (c[1] - p.y) * (c[1] - p.y);
        corners.sort((a, b) => d2(b) - d2(a));
        for (let k = 0; k < 3; k++) {
            const c = corners[k];
            const e = newEnemy(s, 'wraith', c[0], c[1], 2.45 * s.diff.spd, 1.5);
            s.enemies.push(e); s.enemiesAlive++;
            s.events.push({ type: 'spawnwraith', id: e.id, x: c[0], y: c[1] });
        }
        s.events.push({ type: 'spike' });
    }

    // ------------------------------------------------------------
    //  player
    // ------------------------------------------------------------
    function hitPlayer(s) {
        const p = s.player;
        if (s.phase !== 'play' || p.dead || p.invuln > 0 || s.freezeT > 0) return;
        if (s.stats.shield > 0) {
            s.stats.shield = 0; p.invuln = 1.2;
            s.events.push({ type: 'shield', x: p.x, y: p.y });
            return;
        }
        p.dead = true; p.deathT = 0; s.lives--;
        for (const e of s.enemies) if (e.type === 'wraith' && !e.dead) e.scatter = WRAITH_SCATTER;
        s.events.push({ type: 'hurt', x: p.x, y: p.y, lives: s.lives });
    }
    function respawn(s) {
        const p = s.player;
        p.x = SPAWN.x; p.y = SPAWN.y; p.dead = false; p.deathT = 0; p.invuln = 2.2;
        s.events.push({ type: 'respawn' });
    }
    function updatePlayer(s, dt, iv) {
        const p = s.player;
        if (p.dead) {
            p.deathT += dt;
            if (p.deathT > 1.35) {
                if (s.lives <= 0) { gameOver(s); return; }
                if (!collides(s, SPAWN.x, SPAWN.y, p.r, null) && !armedBlastAt(s, SPAWN.x, SPAWN.y)) respawn(s);
            }
            return;
        }
        p.invuln = Math.max(0, p.invuln - dt);
        const spd = BASE_SPEED + s.stats.boots * BOOT_STEP;
        p.moving = false;
        if (iv.l > .01 && s.freezeT <= 0) {
            if (s.stats.kick) {
                const horiz = Math.abs(iv.x) >= Math.abs(iv.y);
                const sx = horiz ? Math.sign(iv.x) : 0, sy = horiz ? 0 : Math.sign(iv.y);
                if (sx || sy) {
                    const ax = Math.round(p.x + sx * (PLAYER_R + .5)), ay = Math.round(p.y + sy * (PLAYER_R + .5));
                    const b = bombAt(s, ax, ay);
                    if (b && !b.slide && !b.ghost) {
                        const aligned = horiz ? Math.abs(p.y - ay) < .32 : Math.abs(p.x - ax) < .32;
                        if (aligned) kickBomb(s, b, sx, sy);
                    }
                }
            }
            moveEntity(s, p, iv.x * spd * dt, iv.y * spd * dt);
            p.moving = true;
            p.ivx = iv.x; p.ivy = iv.y; p.ivl = iv.l; p.spd = spd;
        }
        if (s.exitRevealed && s.exitArmed && hyp(p.x - (s.exitIdx % W), p.y - Math.floor(s.exitIdx / W)) < .5) startClear(s);
    }

    // ------------------------------------------------------------
    //  flow
    // ------------------------------------------------------------
    function startClear(s) {
        if (s.phase !== 'play') return;
        const tb = Math.ceil(s.timeLeft) * 5;
        s.tallies = { hostiles: s.hostilesDown, cells: s.cellsBreached, time: tb, bonus: 500 };
        s.score += tb + 500;
        s.phase = 'clear';
        s.clearTicks = 0;
        s.events.push({ type: 'clear', sector: s.sector, tallies: s.tallies });
    }
    function gameOver(s) {
        if (s.phase !== 'play') return;
        s.phase = 'over'; s.reason = 'over';
        s.events.push({ type: 'over' });
    }
    function beginSector(s, i, freeze) {
        s.sector = i;
        buildSector(s, i);
        s.freezeT = freeze;
        s.phase = 'play';
    }
    function continueNext(s) {
        if (!s.endless && s.sector === SECTORS.length - 1) {
            s.phase = 'win'; s.reason = 'win';
            s.events.push({ type: 'win' });
            return;
        }
        beginSector(s, s.sector + 1, 1.6);
    }

    function init(seed, opts) {
        opts = opts || {};
        const diffKey = DIFFS[opts.diff] ? opts.diff : 'standard';
        const s = {
            seed: seed >>> 0, rng: mulberry32(seed >>> 0),
            diffKey: diffKey, diff: DIFFS[diffKey], attract: !!opts.attract,
            tick: 0, phase: 'play', reason: null,
            sector: 0, endless: false, score: 0, lives: DIFFS[diffKey].lives,
            stats: { bombs: 1, range: 2, boots: 0, shield: 0, kick: false, magnet: false, pierce: false },
            walls: new Uint8Array(W * H), blocks: new Uint8Array(W * H), bfs: new Int16Array(W * H), bfsT: 0,
            exitIdx: -1, exitRevealed: false, exitArmed: false, under: new Map(), blockCells: [],
            bombs: [], blasts: new Map(), blastSeq: 0, pickups: [], enemies: [], enemiesAlive: 0,
            player: { x: SPAWN.x, y: SPAWN.y, r: PLAYER_R, isPlayer: true, dead: false, deathT: 0, invuln: 0, moving: false, ivx: 0, ivy: 0, ivl: 0, spd: BASE_SPEED },
            freezeT: 0, freezeEnemiesT: 0, overT: 0, timeLeft: 0, hurryDone: false, spikeDone: false,
            killChain: 0, chainT: 0, cellsBreached: 0, hostilesDown: 0,
            clearTicks: 0, tallies: null, snapshot: null, cfgName: '',
            nextId: 1, events: []
        };
        if (s.attract) { s.phase = 'title'; buildSector(s, 0); }
        else beginSector(s, 0, 1.6);
        return s;
    }

    // ------------------------------------------------------------
    //  step(s, bits) — one 1/60 s tick. Order mirrors v1 updateGame():
    //  input (v1 placeBomb ran in the key/pointer handler before the frame),
    //  start freeze, timers, player, bombs, blasts, enemies, pickups, exit.
    // ------------------------------------------------------------
    function step(s, bits) {
        if (s.phase === 'over' || s.phase === 'win') return;
        const dt = DT;

        if (s.phase === 'title') {              // attract demo: enemies only
            updateEnemies(s, dt);
            s.tick++;
            return;
        }

        if (s.phase === 'clear') {
            s.clearTicks++;
            updateBlasts(s, dt, false);
            if ((bits & 8192) && s.clearTicks >= CLEAR_MIN_TICKS) continueNext(s);
            if (s.phase !== 'win') s.tick++;
            return;
        }

        // --- play ---
        if (bits & 4096) placeBomb(s);
        const iv = inputVector(bits);

        if (s.freezeT > 0) {
            const prev = s.freezeT;
            s.freezeT -= dt;
            if (prev > 1.05 && s.freezeT <= 1.05) s.events.push({ type: 'ready' });
            if (prev > .15 && s.freezeT <= .15) s.events.push({ type: 'go' });
            updatePlayer(s, dt, iv);
            updateBlasts(s, dt, false);
            s.tick++;
            return;
        }
        const prevFr = s.freezeEnemiesT; s.freezeEnemiesT = Math.max(0, s.freezeEnemiesT - dt);
        if (prevFr > 0 && s.freezeEnemiesT <= 0) s.events.push({ type: 'thaw' });
        const prevOv = s.overT; s.overT = Math.max(0, s.overT - dt);
        if (prevOv > 0 && s.overT <= 0) s.events.push({ type: 'overvent' });
        s.timeLeft -= dt;
        if (s.timeLeft <= 30 && !s.hurryDone) { s.hurryDone = true; s.events.push({ type: 'hurry' }); }
        if (s.timeLeft <= 0 && !s.spikeDone) { s.spikeDone = true; s.timeLeft = 0; spawnWraiths(s); }
        s.chainT -= dt; if (s.chainT <= 0) s.killChain = 0;

        updatePlayer(s, dt, iv);
        if (s.phase !== 'play') { if (s.phase !== 'over') s.tick++; return; }

        const p = s.player;
        for (const b of s.bombs) {
            if (b.dead) continue;
            b.spawnT += dt;
            if (b.ghost && (p.dead || Math.abs(p.x - b.cx) > .86 || Math.abs(p.y - b.cy) > .86)) b.ghost = false;
            if (b.slide) {
                const dx = b.slide.tx - b.cx, dy = b.slide.ty - b.cy, d = hyp(dx, dy), stp = 6.5 * dt;
                if (d <= stp) {
                    b.cx = b.slide.tx; b.cy = b.slide.ty;
                    const nx = b.cx + b.slide.dx, ny = b.cy + b.slide.dy;
                    if (nx >= 1 && ny >= 1 && nx <= W - 2 && ny <= H - 2 && !s.walls[idx(nx, ny)] && !s.blocks[idx(nx, ny)] && !bombAt(s, nx, ny)) { b.slide.tx = nx; b.slide.ty = ny; }
                    else { b.slide = null; s.events.push({ type: 'slidestop', id: b.id, x: b.cx, y: b.cy }); }
                } else { b.cx += dx / d * stp; b.cy += dy / d * stp; }
            }
            b.fuse -= dt;
            if (b.fuse <= 0) detonate(s, b);
        }
        s.bombs = s.bombs.filter(b => !b.dead);
        updateBlasts(s, dt, true);
        // (hitPlayer never changes the phase — v1 checks state here too)
        updateEnemies(s, dt);
        updatePickups(s, dt);
        const armed = s.exitRevealed && s.enemiesAlive === 0;
        if (armed && !s.exitArmed) { s.exitArmed = true; s.events.push({ type: 'exitopen' }); }
        if (!armed) s.exitArmed = false;
        s.tick++;
    }

    // --- normal-play extras (never used in a challenge; not part of replay) ---
    function restartSector(s) {
        if (s.snapshot) { s.score = s.snapshot.score; s.lives = s.snapshot.lives; s.stats = Object.assign({}, s.snapshot.stats); }
        beginSector(s, s.sector, 1.3);
    }
    function continueEndless(s) {
        s.endless = true;
        beginSector(s, s.sector + 1, 1.6);
    }

    function score(s) { return s.score; }
    function done(s) { return (s.phase === 'over' || s.phase === 'win') ? s.reason : null; }

    return {
        HZ: HZ, DT: DT, W: W, H: H, SPAWN: SPAWN, SECTORS: SECTORS, DIFFS: DIFFS, FUSE: FUSE, BLAST_LIFE: BLAST_LIFE,
        PLAYER_R: PLAYER_R, CLEAR_MIN_TICKS: CLEAR_MIN_TICKS,
        init: init, step: step, score: score, done: done,
        packInput: packInput, inputVector: inputVector, idx: idx,
        // display-only name (never touches the rng — sectorConfig would, for deep lines)
        sectorName: i => i < SECTORS.length ? SECTORS[i].name : 'DEEP LINE ' + (i - SECTORS.length + 1),
        restartSector: restartSector, continueEndless: continueEndless, dsin: dsin,
        collides: collides, solidFor: solidFor
    };
});
