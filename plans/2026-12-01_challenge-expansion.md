# DSDA Challenges — expansion to Machine Elves, Pipebomb, Slipstream

**Date:** 2026-12-01 · **Branch:** `challenge-expansion` · **Status:** front-end DONE for all three — waiting on worker + replayd + the 50-run gate
**Asked for by:** players (Bender) — more challenge games: Machine Elves, Slipstream, Pipebombz.

Same recipe TappyCat and DropBlock went through on Nov 23: a pure `sim.js` the cabinet runs on,
the Phase-0 `[tick, bits]` recorder, `__dsdaGetChallengeSeed(key)`, then the 50-run gate before
the challenge can go `verify_mode='replay'`.

---

## 1. Machine Elves (`game_key: popper`)

**Files**
- `games/popper/sim.js` — `ElvesSim` (UMD: `require()` in Node, `window.ElvesSim` in the page)
- `games/popper/sim.test.js` — `node sim.test.js`
- `games/popper/machine-elves.html` — now a renderer bridge over the sim
- `games/popper/index.html` — redirect now keeps `location.search` (so `?c=` survives)

**Contract** (same shape as TappySim):
```
ElvesSim.init(seed, { difficulty })   // challenges: 'initiate' (cabinet forces it on ?c=)
ElvesSim.step(state, bits)            // one 1/60 s tick
ElvesSim.score(state)                 // int
ElvesSim.done(state)                  // null | 'over'
```
`state.tick` advances on every step while not over (also during the 2 s level-clear pause),
so the generic replay loop `for tick… apply events[tick]… step` lines up with the recorder.

**Input bits** (one int per tick, 0 = nothing):
| bits | meaning |
|---|---|
| 0 | FIRE pulse (exactly one tick) |
| 1–12 | aimQ 0..4095 → 15°..165° |
| 13–22 | powQ 0..1000 → charge 0..1 (MIN_FIRE floor applied in the sim) |
| 23 | shot parity — flips per shot so back-to-back identical shots are still 2 change-events |

Max value < 2^24 — fine for JSON and the worker's int handling, but **if the worker validates
`bits` as an 8-bit mask (DropBlock) it must allow up to 0xFFFFFF for `popper`.**

**Determinism notes**
- All state randomness on seeded mulberry32 (board fill, push rows, colours). Cosmetic randomness
  (falling-ball arcs, particles, confetti, radio station) stays on Math.random in the renderer.
- No `Math.sin/cos/atan2` in state: shot direction uses a +/* Taylor polynomial (`dsin`, err 4e-14
  vs Math.sin) — bit-identical across engines. Aim/power are quantized before they enter the sim.
- Flight: 16 sub-steps per tick, same as v1 at 60 fps. DOUBLE PUNCH = 90 ticks, clear = 120 ticks.

**Replay cap:** Machine Elves has **no clock** — a careful player can stay on a board a long
time. The in-page `__tl.headless` uses a 432 000-tick (2 h) cap. replayd's cap for `popper`
needs to be at least that (tappycat's 36 000 is too small). Cost per idle tick is ~nothing.

**Behaviour changes vs live (tiny, all deliberate)**
- DOUBLE PUNCH bonus is no longer lost if you pause inside its 1.5 s window (v1 used setTimeout
  on wall clock; pause killed it). Now tick-based.
- After a clear / game over in a frame, other balls still in flight stop (v1 could keep sticking
  them for the rest of that frame).
- Aim snaps to 4096 steps (0.04°) on release — invisible; the guide line uses the same snap.
- Sim runs on real frame time (0.1 s cap, 6-step backlog) instead of the 0.05 s visual clamp, so
  slow phones no longer play in slow motion.
- `__tl` grid-poking hooks removed (setCell, matchAt, popAt, pushDown, seedBoard, setLevel,
  setScore, setColor, debugMatch). Added: `sim()`, `recordStart()`, `recordStop()`,
  `headless(seed, events, diff)`. `fire(angle, power)` still works (queues a shot).

**Verified here**
- `sim.test.js`: 80 full runs lock-stepped tick-for-tick against a transcription of the v1 logic
  (initiate + master, incl. rigged clears → level 2, DOUBLE PUNCH), 100 log round-trips. ALL PASS.
- Headless Chrome (V8) on the real cabinet: 8 bot runs recorded via `__tl.recordStart/Stop`,
  replayed in Node against `sim.js` — score, ticks, reason identical. No page errors.
- NOT done here: Firefox / WebKit / Pixel legs (no browser downloads from this box). That's your
  50-run gate harness.

**Danny — to make it live**
1. Worker (`~/dsda-board/`): add `popper` to the challenge game allowlist; pin `sim_sha` for it
   (sha of `games/popper/sim.js` at merge); allow bits up to 0xFFFFFF for popper.
2. replayd: driver for `popper` → `ElvesSim.init(seed, {difficulty:'initiate'})`, generic loop,
   cap ≥ 432000 ticks, compare `score` + `ticks` + `done()`.
3. 50-run gate on chromium / firefox / webkit / Pixel with `__tl.start()` + `__tl.fire(angle, power)`
   bot + `__tl.recordStart/recordStop`; logs → `games/popper/gate-logs/` like the others.
4. Only then merge `challenge-expansion` → main (the create page lists MACHINE ELVES on this branch).

---

## 2. Pipebomb (`game_key: pipebombs`)

**Files:** `games/pipebombs/sim.js` (`PipeSim`), `sim.test.js`, `index.html` (renderer bridge).

**Contract:** `PipeSim.init(seed, { diff })` — challenges force `'standard'` (cabinet ignores
the saved difficulty on `?c=`). `step / score / done` as usual; `done()` → `'over' | 'win'`
(a full purge of all six sectors ends the run; ENDLESS and RESTART SECTOR are disabled in a
challenge, both still work in normal play via `PipeSim.continueEndless/restartSector`, which
are never part of a replay).

**Input bits:**
| bits | meaning |
|---|---|
| 0–5 | stick X, 1..63 (32 = centre; 0 also = centre) |
| 6–11 | stick Y, same |
| 12 | BOMB pulse (one tick) |
| 13 | CONTINUE (held from the NEXT click until the sim leaves the clear card; ignored before 57 ticks) |

Idle tick = 0. Max < 2^14.

**Determinism fixes vs live** (these were real cross-engine hazards, not cosmetic):
- `arr.sort(() => Math.random() - .5)` ×3 (spawn candidates, loot order, block shuffle) — the
  result depends on each engine's sort algorithm. Now Fisher-Yates on the seeded stream.
- `Math.hypot` everywhere in state → `sqrt(x*x+y*y)` (hypot isn't correctly rounded; engines differ).
- Wraith wobble `Math.sin(t*2.1+seed)` on wall-clock `t` → polynomial sin on tick time.
- The gas-mask trooper's 180° turn pause used to apply only if the mocap GLB had loaded on that
  device. Now always on for drips (it was the normal live behaviour).
- The title-screen demo is an attract-mode sim instance (no player).

**Verified:** 210 bot runs × replay identical (casual/standard/over); rigged full campaign 6 clears
→ CONTINUE → win; time-spike releases 3 wraiths once; headless Chrome: 3 bot games replayed exact,
clicked through all six clear cards to the win screen; mocked-API e2e (below) PASS.

**Replay cap:** 6 sectors × ≤240 s + clear cards ≈ 25 min worst case → 432000 ticks is plenty.

---

## 3. Slipstream (`game_key: slipstream`)

**Files:** `games/slipstream/sim.js` (`SlipSim`), `sim.test.js`, `index.html` (renderer bridge).

**Contract:** `SlipSim.init(seed, { mode })` — challenges force `'normal'`. The sim starts at the
green light: the countdown / starter chat stays in the renderer (its length depends on whether
her mocap loaded, and Enter skips it — not something to replay). `done()` → `'finish'`.
`score()` = board points `round(600000 - finishMs)` for timed modes (higher = faster, same as the
board), metres for endless. finishMs = ticks × 1000 / 60.

**Input bits:**
| bits | meaning |
|---|---|
| 0 | LEFT held |
| 1 | RIGHT held |
| 2 | TOUCH held |
| 3–14 | this tick's drag, signed 12-bit, 1/512 world unit (renderer carries the remainder) |

The touch steer target lives IN the sim (starts at carX on touch-down, snaps to carX on a
side-swipe) — it depends on sim state, so it can't be an input.

**Determinism fixes vs live:**
- Every `Math.exp` in the race code had a constant argument at a fixed dt → six hardcoded
  literals (`sim.test.js` checks them against Math.exp).
- Pedestrian behaviour (walking pace, step-out timing, near-miss corkscrew) used to depend on
  whether `ped.glb` loaded (low-tier phones got different peds = a different race). Now the
  mocap crew's rules on every device; low-tier phones just draw the low-poly ped.
- Wall-clock `elapsed += dt` → tick count.

**Verified:** 120 bot races (normal/sunday/endless, keyboard + touch-drag bots) replay identical;
headless Chrome: keyboard race + a real pointer-drag race replayed exact; endless ran through a
checkpoint to TIME UP; mocked-API e2e PASS.

**Behaviour note:** the board stays as is. Peds on low-GFX devices now dodge/walk like everyone
else's — tiny, and it makes the board fairer.

---

## 4. Mocked end-to-end (all three) — PASS

Playwright with `/api/challenge/**` mocked: open the cabinet on `?c=`, arcade-challenge.js loads
the challenge, `run/start` hands seed 2026120101, a bot plays, and the test captures the
`run/finish` body and replays its `log` in Node with the sim. Score + ticks + seed match for all
three; exactly one `run/start`; zero posts to `/api/board/score`; saved difficulty `master` /
`over` was correctly overridden; no page errors. Game-over cards show "CHALLENGE RUN IN · ATTEMPT
n OF m" + BACK TO CHALLENGE, and hide retry once attempts are spent.

---

## 5. Danny checklist (all three)

1. Worker: allowlist `popper`, `pipebombs`, `slipstream`; pin each `sim_sha`; bits range per key
   (popper ≤ 0xFFFFFF, pipebombs ≤ 0x3FFF, slipstream ≤ 0x7FFF).
2. replayd drivers: generic loop, per-key init opts (`{difficulty:'initiate'}`, `{diff:'standard'}`,
   `{mode:'normal'}`), cap 432000 ticks, compare `score()` + `tick` + `done()`.
3. 50-run gate per cabinet on chromium / firefox / webkit / Pixel. Bots via `__tl`:
   Elves `start()` + `fire(angle, power)`; Pipebomb `start()` + `hold(dx,dy)` + `bomb()`
   (wait for `ready()`); Slipstream `start()` + `steer(-1|0|1)` (and real pointer drags for touch).
   Logs → `games/<cab>/gate-logs/`.
4. Merge `challenge-expansion` → main only after 1–3 (the create page lists all three on this branch).

**Site changes riding along**
- `challenge/challenge.js` (v=4): one `CABS` map for labels + play URLs (Machine Elves plays at
  `/games/popper/machine-elves.html?c=`).
- `challenge/new.html`: MACHINE ELVES in the game picker.
- `games/arcade-challenge.js` (v=7): HUD emoji for popper / pipebombs / slipstream. TappyCat and
  DropBlock bumped to `?v=7` too (no behaviour change for them).
