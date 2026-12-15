# Links VERSUS — 1P vs 2P golf on the DSDA arcade

**Game type: C (turn-based, "relay" kind)** — the DO owns the scorecard + turn order,
relays the active player's shot input, and **both clients simulate the same shot
deterministically**. The DO never simulates the ball (no pure engine.js like chess);
the 120 Hz golf physics stays in the cabinet. This is the first relay-kind game on
the VersusRoom DO (after mirror/bioblocks, authoritative/checkmate, race/tappycat).

## Match format
- **9-hole match play** on the course the host picks in the lobby (all 6 courses are 9 holes).
- A seat wins a hole with fewer strokes; tied hole = halved. Match = most holes won;
  tie = halved (draw). DO decides every call from the results the clients report.
- **Turn order = real golf**: the ball further from the pin plays first (DO decides
  from reported rest positions; on the tee, seat A tees first).
- Max 10 strokes per hole per seat (the existing solo rule) — a picked-up ball rests
  at its last position, hole ends when both are done.
- Results are **friendly only** V1 (no season points/trophies) — client-trusted
  results, same trust model as the race kind.

## Determinism audit (done 2026-12-14, against `games/links/index.html` @ main)
| Piece | Verdict |
|---|---|
| `flightStep`, `turfImpact`, `rollStep`, `launch`, `puttRollOut` | pure, fixed dt = 1/120 (the main loop already substeps on `FIXED`) |
| Course geometry `buildHole(course, idx)` | deterministic — seeded `mulberry32`, no `Math.random` in the builder (trees via `makePine(seed)`, `fbm` is sin-noise) |
| Per-hole wind base/dir | `mulberry32(G.holeWindSeed + idx*31)` — deterministic given the seed |
| Wind gust at strike | **static snapshot per shot** (`G.wind.cur` → `{x,z}` m/s at `strike()` time). Relayed **inside the shot input** → no clock sync needed between the two clients |
| Tree-canopy hits | **3× `Math.random()`** — the one physics non-determinism. Fix: match-seeded RNG in versus mode (`vrand()`, solo keeps `Math.random`) |
| `G.holeWindSeed` | `Math.random` at `startRound` — in versus, derived from the DO match seed |
| `G.ball.hold` (launch delay), splash `setTimeout(900)`, 28 s flight cap, `G.time` wall clock | cosmetic/timing only — the rest position is a pure function of (terrain, shot input, wind snapshot, seeded RNG, step count) |

**Conclusion:** the sim is deterministic-by-construction once (a) tree hits use the
match RNG and (b) the wind snapshot travels with the shot. No sim extraction needed
for P0 (Links is not a Phase-0 challenge game — there is no `sim.js` gate to keep
bit-identical; the solo-play gate is "solo stays byte-for-byte when `G.vs` is off").

## Shot protocol (relay kind)
- **Shot input** (striker → DO → opponent): `{t:'shot', club, aim, power, acc, wind:{x,z}}`
  - `club` = `CLUBS` index, `aim` = radians, `power` = locked gauge 0..1,
    `acc` = timing accuracy −0.32..1, `wind` = the striker's wind snapshot (m/s).
  - `perfect` (|acc|≤.07), lie, `eff`, launch params are all *derived* — never sent.
- **Shot result** (each seat → DO): `{t:'shot_end', strokes, pos:{x,z}, inHole, lie}`
  - DO updates the scorecard, picks the next turn, ends the hole/match, relays
    `opp_shot` / `hole_result` / `result` frames.
- The opponent replays the shot with `__lkVs.replayShot(input)` → sets
  `G.clubIdx/G.aim/G.gauge/G.wind` and runs the existing `strike()` → identical
  launch → identical flight on the shared terrain.

## Phases (one branch each, per the versus-mode skill)
| Phase | Work | Gate |
|---|---|---|
| **P0 sim** | versus hooks in `games/links/index.html` behind `G.vs`: `vrand()` tree RNG, match-seeded `holeWindSeed`, `__lkVs` API (`begin`, `botShot`, `replayShot`, `rest`, `state`); solo byte-for-byte when off | solo boot + `__lk` harness unchanged; determinism: same seed + same shot list ⇒ identical rest positions, two real JS contexts (iframes) |
| **P0 dev page** | `games/links/versus-dev.html`: two iframes (seat A / seat B), fake 100 ms relay, a bot that plays full 9-hole matches, live-editable tuning table, per-shot determinism check (both contexts' rest positions must match bit-for-bit) | **Bender plays it and locks the tuning. Stop.** |
| **P1 server** | `GAME_RULES.links` in `dsda-board/src/versus.js`: relay kind — DO owns course id, match seed, per-seat scorecard, turn order (furthest from pin), hole/match end, `shot`/`shot_end` relay + reject frames, away/grace, `result` row (**done 2026-12-15**: score = holes won, lines = total strokes) | **DONE** — `test/versus-links-e2e.mjs` 36/36 (dev D1); checkmate 49/49 + bioblocks 60/60 unchanged |
| **P2 client** | VERSUS button + lobby (host picks course) + `?vs=CODE` join + in-match HUD (opponent ball ghost, scorecard, turn indicator, opponent chip) + result card (scorecard, REMATCH/SOLO) inside the real cabinet, on the shared versus plumbing | self-review per skill §4; staging two-tab playtest |
| Playtest | Bender + Angel137 on real devices vs.ds-da.ca | **Stop. Bender's go.** |
| Live | deploy per DEPLOY.md; button gated on `VS_LIVE` + Worker deploy | **Bender's go** |

## Traps to check (links-specific)
- Solo must stay byte-for-byte: every versus hook behind `G.vs.on`; the `vrand()`
  helper must return `Math.random()` when off (same call site count).
- The relayed `wind` snapshot must be the striker's **exact** `G.wind.cur/curDir`
  values at strike time — capture them in the same statement as the launch.
- `replayShot` must run `strike()` with the gauge pre-loaded (`G.gauge.locked/acc`)
  and `G.phase='ACC'`; it must NOT re-run the gauge timers.
- Opponent's ball: render as a second ball mesh on the same course (cheap, no second
  scene). In P2 the opponent ball sits at its reported rest position between shots
  and animates the replayed flight.
- Reload mid-match = resync via welcome (DO sends course/seed/scorecard/turn + both
  rest positions; the client rebuilds the hole + both balls).
- `?vs=CODE` joiner: force `G.vs.on` + hide the lobby, same as 18b for other cabinets.
- Turn-order tie (balls equidistant from pin): DO breaks ties in favour of seat A.
- The dev page iframes must load `index.html?vsdev=1` from the SAME origin (board API
  CORS is irrelevant — the dev page posts no scores; the bot never calls `postRound`).

## Status
- 2026-12-14: plan written, determinism audit done. **P0 in progress** (branch
  `links-versus` off `origin/main`).
- 2026-12-15: **P0 sim complete + verified.** `__lkVs` API in `index.html`
  (begin/teeOpp/hole/skip/wind/input/setClub/botShot/replayShot/rest/state),
  `teeOppBall()` in `loadHole`, per-shot canopy RNG (shotN in the input),
  wind vector relayed verbatim (`windOverride`), perfect-strike re-derived on
  replay, `accOpp` accumulator for the opp ball. In-page two-ball test: 5/5
  shots bit-identical. **P0 dev page** `versus-dev.html` written — two
  independent iframe clients, parent relay + bot + per-shot `===` determinism
  check + match scorecard.
- 2026-12-15 (late): **P0 proven across two independent browser contexts, full
  9-hole match, 0 mismatches (4 consecutive runs).** Playwright E2E driver
  (`scratch/links-versus-e2e.cjs`) runs two headless Chromium pages, one seed,
  parent relay + Gaussian bots, per-shot `===` check on all four balls.
  Fixes found by the cross-context runs (all invisible to the in-page test):
  1. **Per-ball canopy RNG** (`b._rng`, seeded from relayed shotN at launch) —
     one shared `G.vs.rng` meant a replay reseed mid-flight offset the
     striker's in-flight draws (proven: same tree, same position, draw #1 vs #3).
  2. **Splash penalty drop synchronous in versus** — the 900 ms solo delay left
     the ball "settled" underwater on one client while the other had already
     dropped; `waterDrop()` is pure so the sync drop is deterministic.
  3. **`treeCount` pinned to full in versus** — it was `SET.quality`-dependent,
     so two clients on different quality settings built different trees
     (canopy = physics).
  4. **Solo auto-advance gated** (`!G.vs.on` on `nextHole`) — each client was
     independently advancing holes.
  5. `replayShot` accepts the intro screen (hole geometry already built).
  `__lkVs.pump()` + `NO_RENDER` for headless drivers; `__lk.setQ()` dev hook.
  Solo path untouched (all hooks behind `G.vs.on`).
- 2026-12-15 (P1): **P1 server complete + verified.** dsda-board branch
  `links-versus` (commit `c703d8d`): `GAME_RULES.links = { relay: {} }` — the
  first true relay kind. DO state: 9-hole match play, most-holes-won (tie =
  halved), max 10 strokes/hole/seat, tee-off seat alternates each hole AND
  each match (rematch swaps `teeFirst`). New `_handle` cases:
  - `shot`: validates phase/turn/strokes/payload + **monotonic per-match
    `shotN`** (a dropped/duplicate relay can't double-count a stroke),
    counts the stroke, relays `{club,aim,power,acc,shotN,wind}` **verbatim**
    (`opp_shot`).
  - `shot_end`: records rest/inHole; hole result (fewer strokes wins, tie =
    halved); next turn (furthest from pin; **on-tee = furthest**; tie → A);
    picked up at 10; match end after hole 9 → `_finish`.
  - Course from the host's **ready** frame (validated against the 6 known
    courses) — recorded at ready time because the start branch is triggered
    by the guest's ready, which carries no course.
  - `welcome`/`start`/`state` frames carry the links state; resync rebuilds
    from (course, seed, hole, scorecard, `lastShot`).
  - Result row: `a_score`/`b_score` = **holes won** (higher wins, like
    bestScore), `a_lines`/`b_lines` = total strokes. (Deviation from the
    original plan's "total strokes in score": keeps the score column on the
    standard higher-wins semantics the board UI already renders.)
  E2E `test/versus-links-e2e.mjs`: **36/36** (relay verbatim, rejects, turn
  order, hole results, pickup@10, full 9-hole match 5-4, rematch swap,
  reconnect resync). D1 row verified. Checkmate 49/49 + bioblocks 60/60
  unchanged (one 15d flake, green on re-run).
- **Next: P2 client** — VERSUS button + lobby (host picks course) +
  `?vs=CODE` join + in-match HUD (opponent ball ghost, scorecard, turn
  indicator) + result card (scorecard, REMATCH/SOLO) in `games/links/index.html`.
