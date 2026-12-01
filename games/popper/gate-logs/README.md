# Popper (Machine Elves) 50-run determinism gate (2026-12-01)

All 51 runs replayed identical in Node against
`git show f0530c9:games/popper/sim.js` (sha256 aa29ce57…) — score, ticks, and
`done()` all match for every run. **51/51, 0 mismatches.**

| Leg | Engine | Runs | Log |
| --- | --- | --- | --- |
| Chromium desktop (headless) | V8 | 13 | logs-chromium.json |
| Firefox desktop (headless) | Gecko | 14 | logs-firefox.json |
| WebKit (headless WPE) | JavaScriptCore | 12 | logs-webkit.json |
| Android Chrome (Pixel 9, real device over adb/CDP) | V8 on Android | 12 | logs-android.json |

Log format: `{seed, events: [[tick, bits] change-events], score, ticks, reason, level, wallSec, rate}`.
`bits` are **24-bit shot words** (fire + aimQ 12b + powQ 10b + parity) — popper
is the first cabinet with bits > 8 (the Worker caps popper at `0xFFFFFF`, the
rest at `255`).

Replay: `node ~/.dsda-replay/replay_one.js <sim.js> popper <seed> <log>` — the
popper driver uses `sim.init(seed, {difficulty:'initiate'})`, steps at 60 Hz,
mirrors the in-page `headless()` (clears `state.events` per tick, reads
`state.tick`), and detects game-over via `sim.done(state)`. 51/51 match.

Harness: Playwright headless (chromium/firefox/webkit) for the desktop legs; a
**one-tab, in-page N-run BOT** on the Pixel for the android leg (open one tab,
inject a loop that plays all N runs and pushes each `recordStop()` log to
`window.__gate.logs`; the driver polls with `returnByValue:true` and appends
logs incrementally — no per-run tab churn). `svc power stayon true` during the
leg (screen sleep pauses the page → sim stops stepping).

Bot policy: difficulty pinned to `initiate` every run (`diffInitiate.click()`);
fire when `shots===0` with random aim 0.26–2.88, power 0.30–1.00, 120–600 ms
cadence. Policy is non-deterministic per run (random shots) — determinism is
asserted by REPLAY of the recorded input level, not by re-running the bot.
