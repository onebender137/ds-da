# MYCO MERGE — extraction equivalence evidence

Proves the `sim.js` extraction (Phase 0) changed NOTHING: the physics block is
byte-identical to the inline `==SIM START== / ==SIM END==` block it was cut from
(`games/myco-merge/index.html` @ main 0fd62b7).

## What it checks
A batch of 24 seeded bot runs + 1 deep lockstep run (25 total) is driven through
BOTH:
- `sim_old.js` — the verbatim OLD inline sim (extracted from main 0fd62b7), and
- `../sim.js`  — the NEW extracted sim (this branch).

For every run it asserts, old vs new:
- **log identity** — the `[step,x]`/`[step,-1]` input stream is identical
- **score** — identical final score
- **ticks / terminal / body count** — identical
- **whole-jar state hash** — every body's position/velocity/tier/radius to 1e-6
- **replay() exact** — `sim.replay(seed, log, extraSteps)` reproduces the live score
  on both sims (note: `replay()` stops at the last log event by design — the
  endgame must be played out via `extraSteps`; the replayd driver does this)

The lockstep run drives one run tick-by-tick on both sims and asserts the full
body state matches **every tick** (not just the terminal) — zero divergence over
10,669 ticks.

## Run it
    node eq-test.js     # from this dir; exit 0 = all match

## Result (2026-12-13)
    PASS/FAIL/TOTAL: 25 0 25
See `eq-result.json` for the per-run matching scores.

## Extraction proof: old inline sim vs new sim.js (12/12)

The live question: does pulling the sim out of `index.html` into `sim.js` change
anything? `extraction-proof.js` drives the SAME deterministic bot through the OLD
inline sim (`sim_old.js`, captured verbatim from main's `index.html`) and the NEW
`sim.js`, then asserts, per run:

- final score identical
- tick count identical
- input log byte-identical
- terminal whole-jar state hash identical (every body's tier/x/y/age + score/step/over)
- each log replays (in both sims) to the same score

Run #1 is **TODAY's real daily seed (20261213)** — the exact seed the live board's
runs used (top: BEN 7059, ANG 5663, MP 5457, MIC 5208). The bot's score differs
from the humans' (different inputs), but the proof is that old-sim == new-sim on
that seed. No input logs are stored on the board, so seeded bot runs are the
fallback (per the audit).

### Result (2026-12-13)
    PASS/FAIL/TOTAL: 12 0 12
    every run: old==new on score, ticks, log, state hash, replay
See `extraction-result.json` for the per-run table.

## Multi-engine determinism gate (3 browsers + Node)

`gate.js` drives the same deterministic bot tick-by-tick (60 Hz) in THREE real
browsers (Chromium, Firefox, WebKit) via the page's `?dev=1` harness
(`__myco.freeze/tick/state`), plus Node as the reference. For every run it asserts:
- all four engines' input logs are byte-identical
- all four engines' final scores are identical
- each engine's log replays to the same score in Node (`sim.replay`)

This is the bar for flipping a challenge to `verify_mode='replay'`.

### Run it
    # serve the repo root, then:
    python3 -m http.server 8899 --bind 127.0.0.1
    XDG_CACHE_HOME=$HOME/.cache NODE_PATH=<playwright-modules> node gate.js

Requires Playwright with chromium+firefox+webkit installed. The in-page bot runs
entirely inside one `page.evaluate` per run (no per-tick round-trips).

### Result (2026-12-13)
    PASS/FAIL/TOTAL: 8 0 8
    chromium: 0 pageerrors · firefox: 0 pageerrors · webkit: 0 pageerrors
    every run: node = chromium = firefox = webkit (log + score), all replays exact
See `gate-result.json` for the per-run cross-engine scores.

**Pixel leg (Android): pending** — the 4th engine in the house gate. The three
desktop engines + Node are identical, so the sim is engine-deterministic; the
Pixel leg is the remaining confirmation before the per-cabinet replay gate.
