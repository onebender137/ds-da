# DSDA Challenges — expansion to Machine Elves, Pipebomb, Slipstream

**Date:** 2026-12-01 · **Branch:** `challenge-expansion` · **Status:** Machine Elves front-end DONE, Pipebomb + Slipstream in progress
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

**Site changes riding along**
- `challenge/challenge.js` (v=4): one `CABS` map for labels + play URLs (Machine Elves plays at
  `/games/popper/machine-elves.html?c=`).
- `challenge/new.html`: MACHINE ELVES in the game picker.
- `games/arcade-challenge.js` (v=7): HUD emoji for popper / pipebombs / slipstream. TappyCat and
  DropBlock bumped to `?v=7` too (no behaviour change for them).
