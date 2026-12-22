# BioBlocks solo pause/resume — proof test scripts

Test scripts proving the solo pause/resume fix for challenge replay
verification — **live on `main`** as `bioblocks-pause-final` (merge `0c095e5`),
Claude's `releaseTick` key-release patch on top of the original `goT`-freeze +
`clearInput` fix. These are proof artifacts — **do not merge this branch into
`main`.**

## Scripts

| File | Role |
|------|------|
| `proof-driver.js` | Drives the real page in headless Chromium, records the `[tick,bits]` run log with injected pauses, replays it, and diffs **score + ticks + final grid**. Each run: 1–3 pauses; the first pause ALWAYS **re-presses** a held key *while frozen* (`pauseGame()` already drops it via `clearInput`, so holding straight through proves nothing), holds it through resume, and releases it only after the first live tick. Held soft keys get real `repeat:true` auto-repeats (~15 ms — ArrowDown has no `!e.repeat` guard). Counts held bits (2/8/16) from the recorded log. Modes: N-seed proof + line-clear "hunter" batch (`node proof-driver.js <n> <worker> <nw> hunter`). |
| `compare-replays.js` | Standalone replay comparator (mirrors `~/dsda-replay/replay_one.js`): replays recorded logs against the pinned sim and diffs score/ticks/grid. |
| `versus-gating-test.js` | Confirms the fix's solo gating: with `window.__bbVs.active` toggled, `resumeGame()` takes the legacy versus path (`G.mode='COUNTDOWN'`) vs the solo frozen-GO path. |
| `test-visibility.js` | Fires REAL `visibilitychange` events (document.hidden override) — screen-lock/app-switch during PLAY and during the frozen GO — with held keys + presses, recorded for replay. Exercises the actual handler at index.html:1855 incl. the `goT` snap-out. |

## ⚠️ Correction — the original runs had NO key input

The original proof runs (200/200, hunter 60/60, visibility 15/15) were driven by
a `key()` that dispatched `new KeyboardEvent('down'/'up')`. The page listens for
`'keydown'/'keyup'`, so the mismatched events hit **no listener** — and an empty
`catch` hid it. **No held or pressed key ever registered**; `holdsFired` only
counted attempts. Those runs did exercise *real pauses/resumes* (they show
pause/resume kept replays exact), but the held-key / press dimension was
**vacuous** — it proved nothing about the held-key fix. Do not cite them as
held-key proof.

## Held-key fix validation (the real proof)

The fixed driver dispatches real `'keydown'/'keyup'`, **re-presses** the held key
while frozen, holds it through resume, and gives soft keys real auto-repeats.
Held bits (**2**=left, **8**=right, **16**=soft) are counted from the *recorded
log* — proof the keys registered in the sim, not merely that `key()` was called.

The same 24 seeds were run against both versions (git worktrees at each commit,
each served on `:8899`; `compare-replays.js` against pinned sim `808ee78`):

| Version | Replay result | Runs w/ held bits | Held-through-resume |
|---|---|---|---|
| `3cea464` — buggy (no `releaseTick`) | ❌ **6/24 mismatch** (75% match, 0 skipped) | 23/24 | 22 |
| `0c095e5` — main (with `releaseTick`) | ✅ **24/24 match (100%)**, 0 mismatch, 0 skipped | 16/24 | 19 |

The test **fails on the broken version and passes 100% on main**, with real key
input in both. That is the point: *a test isn't proof until you've watched it
fail on the broken version* — a fix-verification test that passes against the
bug proves nothing. (The buggy mismatch count varies with real-time timing —
Bender's run saw 17/24, this run 6/24; the bar is "must fail", and both are
unambiguous failures.)

## Visibility / screen-lock rerun (fixed `key()`)

`test-visibility.js` (N=15) against `0c095e5` with the fixed `key()` — so its
held-key results finally count:

- **15/15 replay match** (score + ticks + grid), 0 mismatch, 0 skipped, 0 page errors.
- **Behavior 15/15:** lock-during-play pauses; returning does NOT auto-resume;
  lock-during-frozen-GO snaps out onto the pause overlay; lands on the pause
  overlay. (`goExpiredToPlay` 9/15 is a known sampling artifact — a queued
  hard-drop is in `CLEARING` when checked — not a visibility failure.)
- **Held bits now register:** 13/15 runs show held bits in the recorded log
  (left 10, right 6, soft 6) — unlike the original vacuous visibility run.

## Other results still standing

- **Versus gating:** `branch_proven=true`, 0 page errors (versus → legacy
  COUNTDOWN path; solo → frozen GO). Unaffected by the `key()` fix.
- **Staging E2E (service-handled):** a clean + a mid-air pause run were submitted
  to staging; the `replayd` service (pointed at staging) pulled both from
  `_replay/pending`, replayed against pinned sim `808ee78`, and posted
  `verified=1` by itself — exact score/ticks match (246/201t, 258/220t). Read-back:
  pending empty. (Pipeline proof; those runs predate the fixed `key()`.)

## Notes

- Paths (`/home/coryr/.hermes/cache/scratch/bb-pause-repro`, `BASE=http://127.0.0.1:8899`)
  are environment-specific to where the proofs ran; adjust before rerunning.
- Version comparison: `git worktree add --detach` at `3cea464` (buggy) and
  `0c095e5` (patched), each served with `python3 -m http.server 8899
  --directory <worktree>`; run `node runner.js <n> <workers> <tag>` then
  `node compare-replays.js proof-<tag>-<n>.jsonl` + `node analyze-bits.js …`.
- No tokens, cookies, or HMAC secrets are embedded (leak-checked against the
  live secret files).