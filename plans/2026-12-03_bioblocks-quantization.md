# Bioblocks → 60 Hz sim: tick-quantization table (for the phone feel-check)

Sim = `games/bioblocks/sim.js`, equivalence-gated 600/600 + scripted tetris breather
vs v1 @ `848b770` (keyboard, touch, greedy modes + a deterministic 4-line clear).
Everything below is what the sim does, next to v1's continuous-time value.
**What Bender should feel, if anything: the first DAS auto-step ~7 ms late, and
non-tetris clears ~10 ms long. ARR, soft drop, gravity, locks, hard drop,
rotations, holds: average-identical to sample-identical.**

TICK = 1/60 s = 16.67 ms. v1 ran on rAF deltas (variable ~16.7 ms at 60 fps).
The sim uses **float accumulators with carry** for DAS/ARR/soft/gravity — the
remainder carries into the next tick, so the LONG-RUN AVERAGE is exactly v1's
value; only the per-step pattern jitters.

## Fixed delays

| Thing | v1 (seconds) | v1 ms | ticks | sim ms | drift |
|---|---|---|---|---|---|
| DAS initial (first auto-step after keydown) | 0.16 | 160 | 10 | 166.7 | **+6.7 ms** (true quantization — the first step can't fire before tick 10) |
| ARR repeat (each auto-step) | 0.038 | 38 | 3,2,2,3,2,2,3,2… (float carry) | **avg 38.0** | **avg 0**; per-step jitter +12/−7.3 ms; first repeat 50 ms |
| Soft drop (per row) | 0.06 | 60 | 4,4,3,4,3,4… (float carry) | **avg 60.0** | **avg 0**; per-row jitter +6.7/−6.7 ms; first row 66.7 ms |
| Lock delay (grounded → lock) | 0.5 | 500 | 30 | 500 | **0 (exact)** |
| Line clear, 1–3 lines (clearing → next piece) | 0.44 | 440 | 27 | 450 | **+10 ms** |
| Line clear, TETRIS (the breather) | ~0.598 (slow-mo .32 lerp stretched real time) | ~598 | 36 (fixed) | 600 | **+2 ms** — in-sim fixed-tick pause, replay-exact |
| Countdown 3-2-1-GO (per number) | 0.62 | 620 | flips at ticks 38/75/112/149 | 633/617/617/617 | total **+3 ms** over 4 numbers |
| Pause resume GO | 0.5 | 500 | 30 | 500 | **0 (exact)** |
| Hard drop / rotate / hold / move press | event | 0 | same tick | same tick | **0** (event phase, before gravity — v1's keydown-handler ordering preserved) |

Lock resets on move: 15 (MAX_RESETS, unchanged).

## Gravity per level (float accumulator, s/row → ticks/row)

Rows arrive in a bursty carry pattern (e.g. lv10 = 3.85 ticks/row → 4,4,3,4,3…):

| lvl | v1 ms/row | ticks/row | lvl | v1 ms/row | ticks/row |
|---|---|---|---|---|---|
| 1 | 1000 | 60.0 | 8 | 135 | 8.1 |
| 2 | 793 | 47.6 | 9 | 94 | 5.6 |
| 3 | 618 | 37.1 | 10 | 64 | 3.9 |
| 4 | 473 | 28.4 | 11 | 43 | 2.6 |
| 5 | 355 | 21.3 | 12 | 28 | 1.7 |
| 6 | 262 | 15.7 | 13+ | 18 → 16 floor | 1.1 → 0.96 |
| 7 | 190 | 11.4 | 14+ | 16 (floor) | 0.96 |

`speedFor(lv) = max(.016, (.8 − (lv−1)·.007)^(lv−1))` — verbatim from v1.
Soft drop at lv11+ follows gravity (gravity faster than 60 ms/row) — same as v1.

## What is intentionally different (by design, not drift)

- **Tetris breather**: v1's slow-mo (`G.timeScale = .32` lerped back over ~1 s)
  stretched *game* time. Bender's call (2026-12-03): **keep the breather, in-sim,
  replay-exact** — modeled as a fixed 36-tick (600 ms) tetris clear vs 27 ticks
  (450 ms) for 1–3 lines. That matches v1's measured ~598 ms real time for the
  clear itself. The residual post-clear slow-mo stretch (~135 ms spread over the
  following ~1 s) is NOT modeled — it's sub-tick per frame, imperceptible. The
  renderer keeps its `timeScale` easing purely for FX smoothness (it never
  touches sim time).
- Cosmetic rand (particles/motes/noise) stays `Math.random`; game-state rand is
  one `mulberry32(seed)`.

## What to feel for on the phone (priority order)

1. **DAS**: hold ←/→ — first auto-step ~7 ms later than v1 (imperceptible).
   Repeat rhythm is 38 ms average (identical); individual steps land 7–12 ms
   early/late in a 3,2,2,3… pattern — should feel the same.
2. **Soft drop**: 60 ms/row average (identical); rows land in a 4,4,3,4,3…
   pattern, ±7 ms per row — should feel the same cushioned drop.
3. **Clears (1–3 lines)**: the board-drop pause is 450 ms vs 440 — a hair
   longer before the next piece.
4. **Tetris**: the breather is real (gameplay pauses) and lasts 600 ms vs v1's
   ~598 — +2 ms, imperceptible. After it, play is sample-exact.
5. **Locks/hard drop/rotations/holds**: should be indistinguishable.
