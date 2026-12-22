# BioBlocks solo pause/resume — proof test scripts

Test scripts backing the `bioblocks-pause-fix` branch (solo pause/resume fix for
challenge replay verification). These are proof artifacts — **do not merge this
branch into `main`.**

## Scripts

| File | Role |
|------|------|
| `proof-driver.js` | Drives the real page in headless Chromium, records the `[tick,bits]` run log with injected pauses, replays it, and diffs **score + ticks + final grid**. Modes: the 200-seed proof (1–3 random pauses per run, held keys / keys-during-pause / keys-during-GO) and the line-clear "hunter" batch (`node proof-driver.js <n> <worker> <nw> hunter` — fires pauses during `CLEARING` windows, incl. repeated pause/resume inside one clear). |
| `compare-replays.js` | Standalone replay comparator (mirrors `~/dsda-replay/replay_one.js`): replays recorded logs against the pinned sim and diffs score/ticks/grid. |
| `versus-gating-test.js` | Confirms the fix's solo gating: with `window.__bbVs.active` toggled, `resumeGame()` takes the legacy versus path (`G.mode='COUNTDOWN'`) vs the solo frozen-GO path. |
| `test-visibility.js` | Fires REAL `visibilitychange` events (document.hidden override) — screen-lock/app-switch during PLAY and during the frozen GO — with held keys + presses, recorded for replay. Complements proof-driver.js (which drives `__tl.pause()`); this exercises the actual handler at index.html:1855 incl. the `goT` snap-out. |

## Results (as run)

- **200-seed proof:** 200/200 replay match (score + ticks + grid); 227 pauses; 125 held-into-pause / 111 pressed-during-pause / 57 pressed-during-GO; 34/200 runs cleared lines organically.
- **Line-clear hunter batch:** 60/60 match; 48 pauses landing during `CLEARING` across 16 runs.
- **Versus gating:** `branch_proven=true`, 0 page errors (versus → legacy COUNTDOWN path; solo → frozen GO).
- **Visibility / screen-lock:** 15/15 runs — lock-during-play pauses, returning does NOT auto-resume, lock-during-frozen-GO snaps out onto the pause overlay; 15/15 replay match (score + ticks + grid), 0 page errors.
- **Staging E2E (service-handled):** a clean + a mid-air pause run were submitted to staging, then the `replayd` service (pointed at staging) pulled both from `_replay/pending`, replayed against pinned sim `808ee78`, and posted `verified=1` by itself — exact score/ticks match (246/201t, 258/220t). Read-back: pending empty.

## Notes

- Paths (`/home/coryr/.hermes/cache/scratch/bb-pause-repro`, `BASE=http://127.0.0.1:8898`) are environment-specific to where the proofs ran; adjust before rerunning.
- No tokens, cookies, or HMAC secrets are embedded (leak-checked against the live secret files).