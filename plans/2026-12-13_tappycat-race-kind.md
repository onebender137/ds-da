# TappyCat race kind — plan (generic same-seed race)

Status: **PLAN + client branch. No dsda-board (Worker) change in this branch.**
Stop before any Worker deploy — Bender's go required (standing rule).

Written 2026-12-13 by Danny (bigboy) against `onebender137/ds-da` main +
`dsda-board` `src/versus.js`. Companion to the 2026-12-14 challenge + versus
audit (Bender): "make the first new one a generic same-seed race kind … Nearly
every game below then reuses it."

---

## 1. Goal

A new VersusRoom DO kind: **race**. The DO seeds both players with the same u32
seed, both play the same deterministic run live, scores tick across the WS, and
the winner is decided by **best score** (fastest-finish is a later knob).
**TappyCat is the first game** because its sim + seed hook already exist — it
proves the kind.

## 2. Why a generic race kind (and not per-game)

Three DO kinds exist today:

| kind | who runs the sim | DO role | example |
| --- | --- | --- | --- |
| **mirror** | each client | passive relay (snaps/garbage) | Bioblocks |
| **authoritative turn-based** | the DO | validates every move, owns clocks | Checkmate |
| **race** (new) | each client | seed source + score relay + result rule | TappyCat (first) |

A race is "play the same seeded run, highest score wins." That is the shape of
almost every arcade cabinet (Slipstream, Machine Elves, Pipebombs, MYCO, Poke It,
BlockCrush, …). So the kind is built **once**; each new race game is then a
`GAME_RULES` table entry + a client score-tick hook (small), not a new protocol.

The seed is already shared: `createRoom` → start generates one
`crypto.getRandomValues` u32 (`randomSeedU32()`) and both seats' sims init from
it. No seed change needed — the race kind reuses it.

## 3. Trust model

Race scores are **client-trusted** (same as the Bioblocks mirror) in V1: the
client reports its score, the DO relays it and applies the result rule. The
upgrade path is **replay verification**: once a cabinet also has a challenge
(replayd driver + sim_sha pin), the DO can request the run log at `over` and
verify the reported score via replayd before finalizing the result. This is why
the audit pairs each versus with its challenge — the challenge is the trust
anchor the race leans on.

## 4. Worker (dsda-board) changes — STOP, Bender's go before deploy

All in `src/versus.js`. None of this is in the current branch.

1. **`GAME_RULES` entry.**
   ```js
   tappycat: { chatTextAnytime: false, race: { winRule: 'bestScore' } },
   ```
   `race` marks the kind; `winRule` is the knob (`bestScore` now, `fastest`
   later). A future generic race game is one more line here.

2. **`_handle` race cases** (alongside the existing bioblocks snap/attack and
   checkmate move cases):
   - **`score` tick** — client sends `{t:'score', score:int}`. Sanitize: integer,
     `>= 0`, monotonically non-decreasing per seat, capped (e.g. 10 000 000).
     Update `stats[seat].score` and relay to the opponent as
     `{t:'score', seat, score}`. Throttle: drop ticks that arrive < 150 ms apart
     (the client already batches).
   - **`over`** — client sends `{t:'over', score:int, log}` at game over (the run
     log rides along — the recorder already exists, so the DO stores it beside
     the result for later replayd verification). Record the final
     `stats[seat].score` and mark the seat finished; relay
     `{t:'opp_over', seat, score}`.
   - **Race finish rule** — the match ends on the FIRST of:
     - **clinch**: one seat is `over` AND the other seat's live score already
       passes it → end immediately (no waiting for the AFK seat to finish);
     - **both finished**: both seats `over` → compare final scores;
     - **time cap**: 5:00 from match start, counted on the DO, as a backstop for
       a stalled/AFK seat (revisit the value once challenge logs show real
       TappyCat run lengths — the envelope ticks).
     
     On finish, compare `stats.A.score` vs `stats.B.score` and call
     `_finish(winnerSeat, 'score')` (equal → `null` winner, a draw). A seat that
     disconnects before finishing is scored at its last reported tick
     (`reason:'left'` path already exists).

3. **Result row** — reuse the existing `versus_matches` columns
   (`a_score` / `b_score`) for the race scores. No schema change.

4. **No seed, no clock, no move validation** — the race kind is intentionally
   thin: seed source (existing) + score relay + result rule.

## 5. Client (TappyCat) changes — ON THIS BRANCH (not a Worker change)

1. **`games/tappycat/versus-race.js`** — new client lib, following the
   `games/bioblocks/versus.js` pattern (ticket auth, WS connect/reconnect,
   lobby, ready, result, rematch, chat) but race-specific:
   - Exposes `window.__tcVs`: `openLobby()`, `startMatch(seed)`, `endMatch()`,
     `onSimOver()`, `onFrame()`, `onKey(e)`.
   - Sets `window.__tcVsOn = true` and `window.__tcVsSeed = seed` on `start`.
   - **Score tick**: `onFrame()` (called every rAF) batches the current
     `simState.score` and sends `{t:'score', score}` at most every ~150 ms (and
     always on a score change).
   - **Game over**: `onSimOver()` sends `{t:'over', score}` once and defers the
     result screen to the DO's `result` message (so the winner is authoritative).
   - **Opponent score**: renders the incoming `{t:'score', seat, score}` in a
     compact HUD (top edge, never covers the play field).

2. **`games/tappycat/index.html`** wiring:
   - `<script src="versus-race.js?v=1">` next to the other shared scripts.
   - `startGame()` seed override (first thing, before the challenge provider):
     `if (window.__tcVsOn && window.__tcVsSeed != null) seed = window.__tcVsSeed >>> 0;`
     — the DO seed wins; the client never generates its own in a match.
   - `window.__tcVsStart = startGame;` (the lib calls it on `start`).
   - A **VERSUS** button in the menu → `window.__tcVs.openLobby()`.
   - Game-over path: `if (window.__tcVs && window.__tcVs.active)
     { window.__tcVs.onSimOver(); return; }` (DO drives the result).
   - Frame path: `if (window.__tcVs && window.__tcVs.onFrame)
     window.__tcVs.onFrame();`

## 6. Protocol messages (race)

Client → DO: `{t:'ready'}` · `{t:'score', score:int}` · `{t:'over', score:int,
log}` · `{t:'pause'}` / `{t:'resume'}` · `{t:'chat', …}` (quick + text, per
`chatTextAnytime`)

DO → client: `{t:'room'}` · `{t:'start', seed}` · `{t:'opp'}` ·
`{t:'score', seat, score}` · `{t:'opp_over', seat, score}` · `{t:'lobby'}` ·
`{t:'opp_join'}` · `{t:'paused'}` / `{t:'resumed'}` · `{t:'opp_away'}` /
`{t:'opp_back'}` · `{t:'result', winner, reason}` · `{t:'rematch_offer'}` ·
`{t:'chat'}` · `{t:'pong'}`

(The shared envelope — tickets, identity from the DO attachment, connId
reconnect, pause state machine, chat relay, rate limits, alarms, the result row
— is the ONE existing copy; the race kind only adds the `score`/`over` cases and
the finish rule.)

## 7. Rollout (after this branch)

1. **Worker branch** (separate, Bender's go): the `GAME_RULES` entry + `_handle`
   race cases + finish rule in `dsda-board/src/versus.js`. Deploy to **staging**
   only.
2. **Staging two-account playtest** with this branch's client lib (a
   `versus-dev.html` harness like Bioblocks' if useful).
3. **Bender's phone playtest.**
4. **Merge + prod deploy.** No leaderboard clears; bump any shared `?v=` if a
   shared file changes (none expected — `versus-race.js` is new, `index.html`
   is TappyCat-only).

## 8. What's in this branch

- This plan.
- `games/tappycat/versus-race.js` (client lib).
- `games/tappycat/index.html` (wiring: script tag, seed override, `__tcVsStart`,
  VERSUS button, `onSimOver`, `onFrame`).

**Not in this branch:** any `dsda-board` (Worker) change. That is the follow-up
gated by Bender's go.

## 9. Bender's answers (decided, 2026-12-14)

- **Time cap**: 5:00 from match start, counted on the DO, as a backstop for a
  stalled/AFK seat. **Plus a clinch rule**: once one seat is `over` and the other
  seat's live score already passes it, end the match immediately. Revisit the
  5:00 once challenge logs show real TappyCat run lengths (the envelope ticks).
- **Best score vs fastest**: a **per-game `winRule` knob** in `GAME_RULES` (as
  the plan already has it). `bestScore` for TappyCat, `fastest` for Slipstream
  when it comes.
- **Replay verification**: don't build full verification into V1, but **send the
  run log with `over` now** (the recorder already exists, so the DO stores the
  log beside the result). Keep V1 results **friendly only** — no season points,
  trophies or bounties — because a client-trusted score can be typed into the
  console. Turn on replayd verification **before anything rides on a race result**.
