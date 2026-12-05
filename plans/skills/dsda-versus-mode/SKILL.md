---
name: dsda-versus-mode
description: Add live 1P vs 2P network multiplayer (VERSUS) to a DSDA arcade cabinet. Use when Bender asks to make a game multiplayer / 1v1 / versus, or to extend the VersusRoom Durable Object to a new game. Distilled from the Bioblocks VERSUS build (Dec 2026) and every trap hit there.
---

# DSDA VERSUS mode: making a cabinet 1P vs 2P

Bioblocks was the first, **live on ds-da.ca since Dec 5 2026** (Worker tags prod-20261205-1620, then -1703 with the
lobby fix; sim pin 808ee78; Bender and Angel137 played two full matches on phones). Every later game reuses its parts.
**Read the Bioblocks docs once** before starting:
`ds-da/plans/2026-12-04_bioblocks-versus.md` (spec), `plans/2026-12-05_bioblocks-versus-roadmap.md` (runbook),
dsda-board `src/versus.js` (the Durable Object: the protocol includes `opp_join` + `lobby`), ds-da `games/bioblocks/versus.js`
(client). Where the spec and the live code disagree, **the live code wins**: it carries every fix below.

## 0. Classify the game first, because it decides the whole design
| Type | Examples | Multiplayer model | Difficulty |
|---|---|---|---|
| **A. Stack/attack** | Bioblocks, DropBlock, ShatterBlock | Each client runs its own sim, same seed. Mirror the opponent board. Attacks inject into the other sim (garbage). | known recipe |
| **B. Same-seed race/duel** | TappyCat, Slipstream, Chicken, Cookie Frog, Dragon Slalom, Poke It | Each client runs its own sim, same seed. Show the opponent as a ghost / progress bar / mini view. Little or no interference (optional power-up "attacks"). | easy |
| **C. Turn-based** | HUSTLERS (pool), Links (golf), Angry Nerds, Beaverz, Plumber Bob | The DO owns turn order. The active player's shot input is relayed and **both clients simulate the same shot deterministically** (needs a deterministic physics step). | medium: needs the sim to be deterministic first |
| **D. Shared real-time world** | Pipebomb (Bomberman), Neon Circuit with collisions, STUNTS | Needs authoritative state or rollback netcode. | **Don't start these alone.** Write a plan, then stop for Bender + Claude. |

Pick the type and write it in the first line of the plan. Types A and B are the next rounds. For a type C game, check first
whether its sim has a deterministic replay sim like the challenge sims (`sim.js` + gate). If it doesn't, building one is phase 0.

## 1. Reuse, don't rebuild
- **Server:** extend the existing `VersusRoom` DO. Don't make a new DO per game.
  - `POST /api/versus/room` takes `{game}`; the DO stores `st.game`; join/ws are unchanged.
  - Per-game rules live in a `GAME_RULES[game]` table in `src/versus.js`:
    `{ attacks: true|false, attackMax, snapFields, boardPattern, pauses, ... }`.
    The shared parts (tickets, identity, connId reconnect, pause state machine, chat, rate limits, alarms, result row) stay one copy.
  - `versus_matches` gets a `game` column (additive migration, `ADD COLUMN game TEXT DEFAULT 'bioblocks'`).
- **Client:** the first time you do a second game, **extract the generic half of `games/bioblocks/versus.js` into
  `games/versus/versus-core.js`**: socket + reconnect, REST + tickets, lobby (host / JOIN WITH CODE / link / QR), shared
  pause overlay, chat drawer + toast + quick chips, result card + rematch, sign-in redirect. Each cabinet then writes only a
  small **adapter**: `encodeSnap()`, `renderMirror(snap)`, `onAttack(ev)` / `onIncoming(msg)`, `startWithSeed(seed)`,
  `pause()/resume()`, `onTopout()`. Bioblocks moves onto the core in the same branch, and its versus must still pass.
- **Never fork a cabinet into a new folder** (e.g. `games/x-versus/`). Versus is a mode inside the real cabinet:
  a menu button + `?vs=CODE`. Forks drift and double every future fix.

## 2. Phases (one branch each, stop where marked)
| Phase | Work | Branch base | Gate |
|---|---|---|---|
| P0 sim | Versus hooks in the game's sim, **behind `opts.versus`**. Attacks are pure exported functions; external events (garbage, opponent effects) enter through a queue API and apply at a **deterministic point** (e.g. next non-clearing lock), never mid-step from outside | the game's main | existing challenge gate **bit-identical** + new versus unit tests (apply, multi-batch, caps, top-out, cancel, determinism with event log, same seed ⇒ same sequence) |
| P0 dev page | `games/<g>/versus-dev.html`: two sims on one page, fake 100 ms relay, a bot that can actually play, live-editable tuning table | P0 branch | **Bender plays it and locks the tuning.** Stop. |
| P1 server | `GAME_RULES[g]` + any game-specific validation in the DO | `prod` | E2E with the scripted opponent (below) green twice; route audit; `--dry-run` for prod **and** staging lists the DO binding |
| P2 client | Adapter + hooks inside the real cabinet, on versus-core | **P0 branch with current main merged in** | self-review below; staging playtest on vs.ds-da.ca |
| Playtest | Bender + Angel137 on real devices | | **Stop. Bender's go.** |
| Live | `docs/DEPLOY.md` template | | **Bender's go** for prod + merge |

## 3. The traps (each one cost a round on Bioblocks; check them all)
**Server (DO)**
1. A WebSocket can't cross RPC. The Worker validates and burns the ticket, then `stub.fetch(request)` with the Upgrade headers kept.
   The pair is created **inside** the DO: `acceptWebSocket(server, [accountId])` (tags are for lookup),
   `serializeAttachment({id, conn})` (data), welcome, `101`.
2. Hibernation wipes instance fields. Resolve sockets with `ctx.getWebSockets(accountId)` + `readyState===1` + matching `connId`.
   All state lives in storage, mutated on the `_run` chain.
3. On reconnect: close the old socket (4000 "replaced") and ignore any `webSocketClose` whose connId isn't current. A late close
   must not re-trigger away/auto-pause.
4. The welcome must carry the **full match state** (phase, seed, started_at, pausedBy/since, pausesLeft, over, rematch flags)
   and ask the opponent for a full snap (`snap_req`).
5. Accept `attack` / `topout` while `paused` too. They can be in flight when the pause lands.
6. Deterministic RNG (holes etc.) advances on a **dedicated counter** of forwarded events, never derived from log length.
7. Whitelist forwarded fields (never `...m`), validate patterns, rate-cap snaps (~30/s), cap attack size to the real game max.
8. Away-pause: nobody can resume while the away player is still away.
9. Every phase has an expiry alarm (waiting, lobby, away grace, over cleanup). Nothing lives forever.
10. `[env.staging]` does **not** inherit `durable_objects`. Add it, and prove it with `wrangler deploy --env staging --dry-run`.
11. A DO migration probably can't be rolled back. The rollback is the `VERSUS_OFF` secret, so keep the kill switch working for every game.
    **Never set `VERSUS_OFF` as a deploy step.** `=1` turns versus OFF. At deploy you only confirm it is unset
    (`wrangler secret list`). It's Bender's emergency switch.
11b. **On every connect, tell the other seat.** The welcome only goes to the connecting socket, so the other side needs
    `{t:'opp_join', opp}` on first connect, `opp_back` after an away, and a `{t:'lobby', ready:{you,opp}}` frame to both after every
    `ready` and on any connect while in lobby. Without it, the host never sees the joiner (that was the first live bug).

**Client**
12. API base is **same-origin**: `q.get('api') || window.DSDA_API_BASE || ''`. Never default to `https://api.ds-da.ca`.
    The ws URL is derived from `location.origin`.
13. Only the DO makes the seed. The client never sends `start`/seed. Name every handler to match the DO
    (`paused`/`resumed`/`rematch_offer`/`opp_away`/`snap_req`…). Run `test/versus-protocol.mjs` (every DO→client `t` has a handler,
    every client→DO message matches a DO case + field names). Chat: `{quick:key}` for chips any time; `{text}` only paused/over.
14. Anything that changes a board from outside the local input (garbage, opponent effects) goes **through the sim**,
    then a **render sync pass**: every visual re-targeted to the sim position, missing visuals created, ghost recomputed. Bioblocks'
    "prediction off / weird gaps" was a missing sync. Add a `?dev=1` assert that visuals == sim after every step.
15. Injected cells/objects use the **same geometry and size** as normal ones, with a distinct dull material. No placeholder boxes.
15b. **Stale-socket guard on the client.** `const ws = new WebSocket(url); V.ws = ws;` and every handler starts with
    `if (V.ws !== ws) return;`. A close with code 4000 ("replaced") never reconnects. Log loudly at >3 reconnects in 10 s.
    Without it, an old socket's onclose nulls the live one, a 1.5 s reconnect loop starts, and sends (READY!) vanish.
    That was the second live bug, and it survived every scripted test.
15c. Keep the room id (`vs-XXXX`) and the join code (`XXXX`) in separate fields. Never overwrite one with the other.
    On every (re)connect while in lobby, resend `ready` if the player already pressed it.
16. Reconnect ≠ restart. Socket drop with a live sim → keep the board and resend a snap. Page reload mid-match → counts as a loss
    (send topout, "match lost (left)"). Restarting from the seed is a reload-to-escape exploit.
17. Keyboard/pad guards: in versus, restart/pause/menu keys go through versus-core → DO, never straight to local
    `startGame/pauseGame`. `gamepad.js` changes must be a **no-op unless versus is active**. Spot-check two other cabinets on a pad.
    Bump `?v=` on every touched include.
18. Lobby needs HOST **and** JOIN WITH CODE (osk.js on pad). The signed-out flow goes through
    `/games/challenge-login.html?next=` and keeps **all** query params, then auto-joins.
19. The opponent mirror is a cheap 2D canvas. Never a second 3D scene (Fundy and low-end phones).
19b. **Phone layout (412-wide portrait) rules from the Bioblocks playtests:**
    - the mirror never covers the well: put it in the margin or the header, as big as fits (Bioblocks: 54×108 on a dark panel)
    - HUD text ≥ 11 px; shorten labels before shrinking text, and make it obvious which score is yours (color YOU vs OPP)
    - the radio / pause / sound controls must not collide with the versus HUD
    - the 💬 chat button stays reachable mid-match (a header icon ≥ 36 px with an unread badge). Chat must never need a pause,
      because pauses cost budget. Scope its CSS to versus, e.g. `html.vs-on #hdrChat`: a bare `#hdrChat{display:grid!important}`
      beats `.hidden` and shows it in solo too. **Screenshot it in a live match**, because it can sit under the HUD.
    - injected cells: mid-tone (Bioblocks G = #6b7c86, emissive .5) so the gap column reads at a glance. A short fading tick over the gap helps.
20. Solo and challenge must stay byte-for-byte when `?vs` is absent. If the sim file changed: **challenge re-gate +
    `SIM_BUILDS`/`GATE_CLEARED` bump** on the Worker in the same go-live window, and before merge, one real challenge run from the
    new client **with no `?dev=1`** verified by replayd end to end (log_ref set, verified=1). "The functions exist" is not that test.

**Testing**
21. The scripted Node opponent must exercise **everything**: ready, snaps, attacks both ways, pause/resume (both sides, the 2-min rule),
    chip mid-game, text while paused, text rejected while playing, away + back, away past grace, claim, topout, rematch.
    A happy-path bot is how Bioblocks V2 shipped broken pause/chat/rematch.
22. Headless tabs throttle `requestAnimationFrame`. Run the browser visible or with
    `--disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding`.
23. The playtest host is `https://vs.ds-da.ca` (vs-playtest-proxy → **staging only**). Players sign in **on vs.ds-da.ca** (different
    origin, staging accounts). Angel137's phone is **not on the tailnet**, so the link must be public. Never `bigboy:port`.
24. Feature branches carry only that feature. Radio/asset commits go on main from their own session or worktree.
25. **Two real browser tabs/devices, plain invite link, no `?api=`** is the lobby test that matters: host in tab A, join in tab B →
    A shows the opponent within 1 s with no refresh → both READY → both start on the same seed. Then repeat with a forced double
    `connect()` in tab B and with A leaving + rejoining. Node bots never double-connect, which is why both live lobby bugs passed E2E.
26. **One Danny session per working tree.** Two sessions in `~/ds-da` at once edit the same files (it happened mid-render-fix).
    A second task gets its own session **only** if it touches a different repo or its own `git worktree`.
27. "Re-gate" means the dsda-board-ops **real-run gate** (recorded browser runs verified by replayd under the new pin), not
    sim.test.js + registering the sim. The recorder (`recordStart/recordStop`, `__dsdaStartRunLog/__dsdaGetRunLog`) is **never**
    inside `if(DEV)`. After merge, one real prod run with no `?dev=1` must come back verified (log_ref set).
28. Verifying Pages after a merge: Cloudflare can serve a stale copy, so check with a cache-busting query (`?cb=<ts>`) before
    calling it live.
29. Direct D1 writes (manual verdict overrides etc.) skip the endpoint's hooks (early settle, notifications). Say so in the report,
    and log any manual override in DEPLOY.md as MANUAL.

## 4. Self-review (paste the answers in every report)
- Game type + model chosen, and why
- Challenge gate output (bit-identical) + versus unit tests
- Protocol conformance test output
- Scripted-opponent E2E transcript (every item in trap 21)
- Real browser on vs.ds-da.ca: lobby → match → pause+chat → result screenshots
- Traps 11b–20 and 25–28 each answered yes/no with evidence
- 412-wide portrait screenshot **in a live match** (trap 19b) + a Claw/landscape one
- What you could NOT verify (Fundy, pad, real phone), said plainly

## 5. Stop and wait for Bender
Prod deploys, D1 migrations on prod, merges to ds-da `main`, changing tuning or pause/chat rules, type-D games,
or the same failure three times.
