# Bioblocks VERSUS: roadmap to live (Danny's runbook)

**Read first:** `plans/2026-12-04_bioblocks-versus.md` (the spec). This file is the **order of work**: what "done" means
at each step and where to stop. Claude may not be around for reviews (credits). Where a step says **self-review**, run
the checklist yourself, write the answers into your report, and keep going. **Two things always wait for Bender's
explicit "go":** (1) anything on prod (D1 migration, Worker deploy), (2) merging to ds-da `main`. Everything up to
those lines is yours to drive.

## Where it stands (Dec 5 2026, ~3 am)
- **V0 done:** ds-da branch `versus-v0` @ `9a7e58c`. Sim garbage hooks, 600/600 gate plus the versus tests, `versus-dev.html`.
  Bender played it: **the default ATTACK_TABLE is locked**. Don't change it.
- **V1 in progress:** dsda-board branch `versus-room` @ `69074c0`. E2E 48/48 green, route audit clean (23 live routes,
  all in the toml, +2 versus). Claude's review is with you. **7 must-fixes + nits** (welcome state, away-pause resume,
  attack/topout while paused, holeN counter, staging DO binding, snap whitelist + rate cap, attack cap 12).
- Parked, **not part of this roadmap:** `versus8` (lab cart for Treechat, branch `versus8`). Don't touch it.

---

## Step 1: finish V1 (dsda-board `versus-room`)
Do every MUST and NIT from Claude's review note. Add E2E cases for each MUST (the note lists them).

**Also add a kill switch** (important, see Step 5): at the top of `handleVersusRoute`,
`if (env.VERSUS_OFF === '1') return json({ ok:false, error:'versus offline' }, 503);`
Set it as a **secret** (`wrangler secret put VERSUS_OFF`), not a `[vars]` entry (DEPLOY.md: no `[vars]` shadowing).
Also add an E2E case for it with `.dev.vars`.

**Done when:** E2E green **twice in a row**, the self-review below all yes, pushed, transcript in your report.

### Self-review (Worker), answer each one in your report
1. Identity only from the session/attachment, never from a client message field? (grep `m.handle`, `m.id`, `m.from`: none used)
2. Every state change goes through `_run` + `_save`? Nothing reads `this.ws` / instance fields for state after an await?
3. Every send resolves its socket via `_sockFor` (tag + connId)? No stale-socket path left?
4. Every client message type validated: types, ranges, string lengths, rate? Is anything forwarded with `...m`?
5. Every phase transition has an alarm story? Waiting → 15 min, lobby → 15 min, away → 20 s grace, over → 10 min cleanup. Nothing lives forever?
6. Reconnect at each phase (waiting, lobby, playing, paused, paused-away, over) gives the client everything it needs to redraw?
7. Holes: `mulberry32(seed ^ 0x9E3779B9)` advanced once per **forwarded** (lines > 0) attack, counter reset on start/rematch?
8. `__test` hook unreachable on prod? (CRON_HTTP unset on prod: check `wrangler.toml` top level has no CRON_HTTP.)
9. `wrangler deploy --dry-run` (prod) **and** `wrangler deploy --env staging --dry-run` both list the VERSUS binding + migration?
10. Route audit re-run: live routes ⊆ toml routes. Paste the counts.

## Step 2: V1 on **staging** (yours, no go needed)
1. Apply `migrations/versus-v1.sql` to the **staging** D1 (`dsda-board-staging`).
2. `wrangler deploy --env staging` from a clean worktree of the exact commit.
3. Point the E2E at the staging workers.dev URL (wss) with two seeded staging accounts and run it. It must be green.
4. Report: the staging version id, the E2E output, and any differences between local and staging behaviour.

**Stop if:** staging E2E fails in a way local doesn't reproduce. Write up what differs and wait.

## Step 3: V2 frontend (ds-da)
Branch `versus-v2` off `versus-v0`, then **merge current `main` into it** (V0 is behind main: touchpad toggle, radio, etc.).
Build exactly the spec's **V2** section. Summary of what must exist:
- `games/bioblocks/versus.js` (socket, protocol, UI). `index.html` only gains hooks. **No `?vs=` means solo/challenge behave
  byte-for-byte as today.**
- Socket URL comes from the API base: `(window.DSDA_API_BASE || location.origin).replace(/^http/, 'ws') + '/api/versus/ws?room=…&ticket=…'`.
  Both hostnames have the route.
- VERSUS button on the menu → create room → lobby (code, COPY LINK, QR, opponent slot, READY). `?vs=CODE` joins.
  Not logged in → the arcade's normal login prompt (no guests).
- In match: full 3D well (the real cabinet look). Grey "dead tissue" `G` cells (their own cheap geometry under gfx Low).
  Garbage meter. Send flare / receive shake. Opponent = **2D canvas mini board** (top-right on portrait phones, must not
  cover the well). Sends `snap` on every lock + ~10 Hz piece position. Answers `snap_req` with a full snap.
- **Shared pause:** START / P / ⏸ → `pause`. Dim both wells, banner "PAUSED by X · N left", the pauser's chat auto-opens
  with the 📞🐕🚽⏱ chips, RESUME timers (2:00 for the other side), CLAIM WIN at 5:00, 3-2-1 from `resumed` then `sim.resume()`.
- **Chat:** 💬 button + BACK (pad) + Enter (keyboard). Chips-only strip while playing, full drawer while paused/over.
  Free text via `osk.js` on pads. Top toast + unread badge + blip + 60 ms rumble when the drawer is closed, and tapping the toast
  opens it. Mute-opponent toggle. **textContent only.**
- **Keyboard guards:** in versus, `KeyR` / P / Esc never call `startGame`/`pauseGame`/`resumeGame` directly (go through
  versus.js). Enter = chat during play/pause, = REMATCH on the result card. The `typingInInput()` Enter branch sends chat, not `doOverSave()`.
- Pad map (versus only): START = pause, BACK = chat, LB/RB cycle chips **only while the chip strip is open**.
- `visibilitychange` hidden → send `pause` (counts against the budget). Socket close → show "reconnecting…", retry with a fresh
  ticket via `/api/versus/join {code}`, then redraw from the welcome state.
- Result card: scores, lines, sent/recv, max combo. REMATCH (A) / GG chip (X) / BACK TO ARCADE (B). No solo board post.
- Every external event goes into a per-match log `{tick, g:[rows,hole]} / {tick, p:1|0}` next to the input bitmasks.
  Nothing uploads it yet (V4), but log it now.

**Test against staging:** serve `versus-v2` on the dev host with `DSDA_API_BASE` = the staging worker. Use two browsers
(desktop + phone, or two profiles) on two staging accounts.

### Self-review (frontend), answer each one in your report
1. `node games/bioblocks/sim.test.js` → 600/600 + every versus test PASS (paste the output).
2. Solo Bioblocks and a Bioblocks challenge (`?c=`) played start to finish with no `?vs=`. Nothing changed?
3. The whole V2 playtest checklist in the spec (8 items) run on staging, two devices. Result per item?
4. Fundy's browser: does versus start and play? (Bioblocks once failed to start in Fundy; check gfx Auto/Low.)
5. Pad on the MSI Claw-style layout: every versus action reachable without touch/keyboard?
6. Any `innerHTML` with opponent- or chat-sourced data? (must be none)
7. Two matches back to back plus a rematch: no leaked sockets, timers or listeners (DevTools: one open WS)?
8. The background-the-app auto-pause, and the 20 s drop (wifi off) both behave on a real phone?

**Done when:** all yes, branch pushed, a 1–2 min screen recording or screenshots of lobby / match / pause+chat / result in the report.

## Step 4: Bender's playtest gate
Send Bender: the dev-host link (pointed at staging), the self-review answers, and "ready for your playtest with Angel137".
**Wait here.** His feedback becomes fixes on the same branches. Repeat until he says go.

## Step 5: go live (only on Bender's explicit "go")
Follow `docs/DEPLOY.md` "Deploy template" in dsda-board, with these versus specifics:
1. Backup prod D1 (`wrangler d1 export … --remote`) and verify it.
2. Show Bender `migrations/versus-v1.sql` (additive, `IF NOT EXISTS`). Apply it to **prod D1 first**.
3. Record the rollback target. **Heads-up on rollback:** this deploy adds a Durable Object migration. Cloudflare may
   not allow `wrangler rollback` to a version from before a DO migration. **So don't plan on rollback. The rollback is
   `wrangler secret put VERSUS_OFF` = `1`** (kill switch, instant), then a forward-fix deploy. Confirm in the report that
   the kill switch was tested on staging.
4. `wrangler deploy --message <sha>` from a clean worktree of the merged `prod` commit (merge `versus-room` into `prod` first,
   same as previous phases). Re-assert BOARD_SECRET (standing habit).
5. Smoke: `/api/board/all` shape, `/api/proof/` 404 JSON, `POST /api/versus/room` 401 without auth, and a real room create→join→ws
   with Bender's + a second account. Bender retests prod login (standing rule).
6. Merge `versus-v2` into ds-da `main` (Pages goes live). Then one real match on prod between Bender and Angel137.
7. Tag `prod-YYYYMMDD-HHMM`, update `prod`, append to DEPLOY.md: version id, tag, kill-switch note.

**Frontend rollback:** revert the ds-da merge commit (same as every cabinet). **Worker:** VERSUS_OFF=1.

## Step 6: V3 (after V2 has been live a few days, Bender's call)
Spec V3: VERSUS on online friends in the FRIENDS tab plus the invite toast, versus W–L and head-to-head on player cards (reads
`versus_matches`), badges (First Blood, Garbage Man, Comeback; added through the existing badge system), Bioblocks pad entry
finished. Same pattern: Worker branch → staging → frontend branch → Bender playtest → go.

## Not in this roadmap (separate plans, explicit go only)
- **V4:** replay-verified results and any sats stakes. No money in versus until then.
- **versus8:** the Treechat multiplayer cart (waiting on metamitya's answer about WebSockets from carts).

## Stop and wait for Bender if
- anything would touch prod data or prod routes outside the steps above
- the 600/600 gate fails, or solo/challenge Bioblocks changes behaviour
- a fix needs a change to the spec's rules (pause numbers, chat rules, attack table)
- you've tried the same failing thing 3 times
