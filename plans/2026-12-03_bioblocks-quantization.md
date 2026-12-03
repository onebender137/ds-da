# Bioblocks → 60 Hz sim: tick-quantization table (for the phone feel-check)

Sim = `games/bioblocks/sim.js`, equivalence-gated 400/400 vs v1 @ `848b770`.
Everything below is what the sim does, next to v1's continuous-time value.
**The only things Bender should feel, if anything: DAS/repeat a hair late,
soft-drop rows a hair slow, clears a hair long. Locks, hard drop, rotations,
holds: sample-identical.**

TICK = 1/60 s = 16.67 ms. v1 ran on rAF deltas (variable ~16.7 ms at 60 fps).

## Fixed delays

| Thing | v1 (seconds) | v1 ms | ticks | sim ms | drift |
|---|---|---|---|---|---|
| DAS initial (first auto-step after keydown) | 0.16 | 160 | 10 | 166.7 | **+6.7 ms** |
| ARR repeat (each auto-step) | 0.038 | 38 | 3, then 2/2/3… (float carry) | 50 first, avg 41.7 | avg **+3.7 ms/step**, per-step jitter +12/−7 ms |
| Soft drop (per row) | 0.06 | 60 | 4 | 66.7 | **+6.7 ms/row** |
| Lock delay (grounded → lock) | 0.5 | 500 | 30 | 500 | **0 (exact)** |
| Line clear (clearing → next piece) | 0.44 | 440 | 27 | 450 | **+10 ms** |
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

- **Slow-mo** (tetris → `G.timeScale = .32`): v1's slow-mo scaled *game* time too.
  In the sim it is render-only (FX easing) — sim time never touches it. A tetris
  clear's board motion is ~3× longer visually, but the *next piece arrives on the
  exact same tick* as the gate-verified sim. This is the one "feel" delta Bender
  may notice: the board lingers a beat after a tetris, then play continues
  sample-exact.
- Cosmetic rand (particles/motes/noise) stays `Math.random`; game-state rand is
  one `mulberry32(seed)`.

## What to feel for on the phone (priority order)

1. **DAS**: hold ←/→ — first auto-step ~7 ms later than v1 (imperceptible),
   repeat rhythm 38 → 41.7 ms avg (slightly lazier wall of movement).
2. **Soft drop**: rows land ~7 ms slower per row — a very slightly floatier
   cushioned drop.
3. **Clears**: the board-drop after a clear takes 450 ms vs 440 — a hair longer
   pause before the next piece.
4. **Tetris slow-mo**: board lingers longer visually; piece timing after it is
   exact.
5. **Locks/hard drop/rotations/holds**: should be indistinguishable.
