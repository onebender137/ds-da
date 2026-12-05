# Bioblocks VERSUS: live 1v1, garbage lines, shared pause, in-match chat

**Why:** Bender wants OG-Tetris head-to-head. Two players on their own devices, each sees their own well plus a
live mini view of the opponent's. Clearing lines sends garbage rows to the other side. Pause on either side
pauses both. A 💬 button opens in-match chat so whoever paused can say why. When a message arrives with the
chat closed, the other player gets a toast + badge and taps it to open the chat.

**Shape:** each client runs its **own** `BioSim` (games/bioblocks/sim.js). We never simulate the opponent. A
**Cloudflare Durable Object (one per match)** holds both WebSockets and does five jobs: relay, referee (start,
pause, result), garbage router, chat relay, and seed source. Lag is mostly harmless: the opponent board is a
mirror, and garbage landing 150 ms late changes nothing.

| Phase | What | Where | Worker? | Gate before next phase |
|---|---|---|---|---|
| V0 | Versus hooks in the sim + local 2-board dev page | `games/bioblocks/sim.js`, `sim.test.js`, `versus-dev.html` | no | existing 600/600 gate still passes, new garbage tests pass, Bender tunes garbage feel on the dev page |
| V1 | `VersusRoom` DO + routes | `onebender137/dsda-board` | yes | **Claude reviews the branch before deploy** |
| V2 | Versus mode in the cabinet (mirror, meter, shared pause, chat, invite link, rematch) | `games/bioblocks/index.html`, new `games/bioblocks/versus.js` | no | Bender phone vs Angel137 playtest |
| V3 | VERSUS button on online friends, invite notification, W/L on player card, badges | `account/`, `arcade-social.js`, `arcade-notify.js` | small | Bender's go |
| V4 | Replay-verified results, then (only if wanted) sats stakes | Worker + replayd | yes | separate plan, explicit go, real-money gate like bounties |

Branches: `versus-v0` (ds-da), `versus-room` (dsda-board), `versus-v2` (ds-da). Nothing merges without Bender's go.
**No stakes until V4. V1–V3 are play-for-fun only.**

**Defaults chosen (Bender can flip any of these before work starts):**
- **Pause on either side pauses both.** 3 pauses per player per match. Whoever paused can resume any time. After
  2 min the other player can resume too. After 5 min the other player gets **CLAIM WIN**.
- **Free-text chat only while paused or after the match.** Quick-chat chips work any time, even mid-game.
  Reason: typing a sentence while pieces fall buries you, and a chat drawer over the well mid-game is how the opponent loses a run.
- Chat is **ephemeral**: it lives in the match DO, gets no D1 storage, and dies with the room.
- Both players start at **level 1**, and level-up from lines works as it does in solo. No extra speed creep yet.
- Invites in V1/V2 go by **link / room code / QR**. Friends-tab invites come in V3.

---

## V0: sim hooks (no network)

**Genesis lock applies:** solo/challenge mechanics are frozen. Every addition sits behind `opts.versus`.
With `versus` off, `sim.test.js` must still be bit-identical 600/600. Run it before and after.

### Garbage in the sim
- `init(seed, { versus: true })` adds `s.vs = { pendingIn: [], sentTotal: 0, recvTotal: 0 }`.
- **New API** `queueGarbage(s, rows, hole)` pushes `{rows, hole}` onto `pendingIn` and does **not** touch the grid.
  The driver calls it when a `garbage` message arrives. Logged for replay as `{tick, g:[rows,hole]}` (see V4).
- **Apply point:** garbage lands **when a piece locks without clearing** (lockPiece's no-clear branch, before
  `spawnNext`). That is the guideline behaviour: clearing lines holds incoming garbage back.
  Do not apply garbage in `finishClear`.
  - Apply at most **8 rows per lock**. Anything left over stays queued.
  - To apply: shift every live cell in `s.cells` up by `rows` (`gy -= rows`), rebuild `s.grid` from `s.cells`
    (same pattern startClear uses; **no in-place shift**), then add `rows` bottom rows of `{gx, gy, type:'G'}` with a
    gap at `hole`. One hole column per batch.
  - If any live cell ends up at `gy < 0` → `gameOver()` (top-out by garbage). `spawnNext()` already
    ends the game if the spawn is blocked.
  - Push a renderer event `{t:'garbage', rows, hole}`, then `updateDanger()`.
- **Attack value**: new pure exported `attackFor(n, b2b, combo, perfect)`.
  - Lines: 1 → 0, 2 → 1, 3 → 2, 4 → 4
  - Back-to-back tetris +1
  - Combo bonus by `combo` index: `[0,0,1,1,2,2,3,3,4,4,4,5]`, capped at 5
  - Perfect clear → 10 flat (replaces the line value)
- **Counter / cancel** (in `startClear` when `s.vs`): `out = attackFor(...)`. Cancel against `pendingIn` oldest first
  (partial batches shrink), then whatever is left becomes the outgoing attack.
  Emit `{t:'attack', lines: out}` as a renderer event. The driver forwards it to the DO.
  The counter-attack is what makes versus feel like a duel. Keep it in.
- **Breather:** the 36-tick tetris clear stays as it is. A clear never applies garbage, so incoming rows just
  queue during the breather. Nothing else needed.
- **Pause:** `pause()`/`resume()` already exist and `step()` keeps counting ticks while paused. Versus reuses them
  unchanged. The driver calls them on DO `paused`/`resumed` messages.

### Tests (append to sim.test.js, never edit the existing gate)
- Versus off ⇒ the existing 600/600 gate is unchanged.
- Applying garbage: rows shift, the hole sits in the right column, `s.cells` and `s.grid` agree.
- Top-out by garbage triggers `over`.
- Cancel math: a pending 4 vs an outgoing tetris (4) ⇒ 0 sent, 0 pending.
- Determinism: the same seed + inputs + garbage log ⇒ an identical final state hash (what V4 needs).
- **Same bag for both players:** two sims with the match seed draw the identical piece sequence.

### `games/bioblocks/versus-dev.html` (dev only, not linked from the hall)
Two sims side by side on one page, wired through a fake in-page relay. The left board takes keyboard, the right
runs a dumb greedy bot (the greedy mode from sim.test.js). This lets Bender feel the garbage tables before any
Worker exists. Put the attack table in a `<details>` with live-edit inputs so it can be tuned by hand.

---

## V1: `VersusRoom` Durable Object (dsda-board, branch `versus-room`)

### Wiring
- wrangler: a `durable_objects` binding `VERSUS` → class `VersusRoom`, plus a migration with
  `new_sqlite_classes = ["VersusRoom"]`.
- Use the **Hibernation API** (`ctx.acceptWebSocket`, `webSocketMessage`, `webSocketClose`) so idle rooms cost nothing.
- Routes on the existing Worker under `/api/versus/*`. **Check the Cloudflare route covers it**: api.ds-da.ca paths that
  aren't Worker routes tunnel to bigboy. A WebSocket upgrade hitting the tunnel fails in confusing ways.

### Auth
Browsers can't set headers on a WebSocket, so use a short-lived ticket:
- `POST /api/versus/room` (Bearer token, same as `/api/friends`) → `{room, code, ticket}`. Creates the room and seats the caller.
- `POST /api/versus/join` `{code}` → `{room, ticket}`. Fails if the room is full, started or expired.
- `GET  /api/versus/ws?room=&ticket=` → upgrade. The ticket is single-use, lasts 60 s, and is bound to account id + room.
- Handle, avatar and account id always come **from the session**, never from client messages.
- An unjoined room expires after 15 min. A finished room is cleaned up 10 min after the result.
- Logged-in players only. No guests in versus (same rule as the challenge system, so W/L tracks the account).

### Protocol (JSON, one object per frame, `t` = type)
Client → DO:
| t | fields | notes |
|---|---|---|
| `ready` | | both ready → DO sends `start` |
| `snap` | `tick, board, piece, score, lines, lv, pend` | **on every lock** + piece position at ~10 Hz. `board` = 200-char string of the visible rows (`.`, piece letter, `G`) |
| `attack` | `seq, lines` | after the local cancel. The DO assigns a hole and forwards it |
| `topout` | `tick, score, lines` | first top-out loses |
| `pause` | | rejected if out of pauses, already paused or not playing |
| `resume` | | allowed for the pauser, or for either player after 2 min |
| `chat` | `quick` (whitelisted key) **or** `text` (≤200 chars) | text is rejected unless paused or over |
| `claim` | | only allowed after 5 min paused |
| `rematch` | | both send it → new seed, same room |
| `ping` | `ts` | keepalive + RTT for the HUD |

DO → client:
| t | fields |
|---|---|
| `room` | `you, opp:{handle,avatar}, code, pausesLeft` |
| `start` | `seed, at` (both run the sim's 3-2-1 countdown from `start`) |
| `opp` | the opponent's `snap` passed through |
| `garbage` | `rows, hole, seq` → client calls `queueGarbage` |
| `paused` | `by, pausesLeft:{you,opp}, since` |
| `resumed` | `by` → both run a 3-2-1 in the renderer, **then** `sim.resume()` (the sim's own 0.5 s GO follows) |
| `chat` | `from, quick|text, ts` |
| `opp_away` | `grace` (seconds) |
| `opp_back` | |
| `result` | `winner, reason: topout|forfeit|claim|left` |
| `rematch_offer` | |

### Referee rules in the DO
- **Seed:** one `crypto.getRandomValues` u32 per game. Both sims `init(seed, {versus:true})`, so both get the same bag.
- **Garbage hole:** `mulberry32(seed ^ 0x9E3779B9)` advanced once per forwarded attack, so it's deterministic for V4 replay.
  The DO logs `{from, seq, rows, hole}` for every attack.
- **Pause state machine:** `playing → paused(by, since) → resuming → playing`. Keep a per-player count (3).
  Store it in DO storage so a hibernate/wake doesn't reset it.
- **Disconnect:** on socket close → auto-pause (doesn't count against the budget) + `opp_away {grace:20}`.
  A reconnect inside the grace (new ticket, same account) → `opp_back`; the client resends a full `snap`.
  After the grace → `result {reason:'left'}`.
- **App backgrounded** (`visibilitychange` hidden, e.g. Fundy goes to the background): the client sends `pause`, and it **does**
  count against the budget (otherwise app-switching becomes a free pause). With none left, the 20 s away grace still applies.
- **Chat abuse guard:** 1 msg/s, 20/min per player; excess is dropped silently. `quick` keys use the same server whitelist
  as `/api/messages` (`gg, rematch, beat, nice, lol, brb, on, …` + the versus keys below). Text is trimmed, ≤200 chars,
  control chars stripped.
- **Result write:** on `result`, write one D1 row to a new `versus_matches` table
  (`id, a_id, b_id, winner_id, reason, a_score, b_score, a_lines, b_lines, seed, started_at, ended_at`)
  so V3 can show W/L. This is the only D1 write in V1. **Migration first, then deploy** (same order as Phase 2).

### Versus quick-chat keys (add to the server whitelist)
`pause_phone` 📞 Phone call · `pause_dog` 🐕 Dog · `pause_brb` 🚽 BRB · `pause_1min` ⏱ 1 min · `vs_nice` 🔥 Nice tetris ·
`vs_garbage` 🗑 Enjoy the garbage · `vs_close` 😅 That was close · plus the existing `gg`, `rematch`, `lol`.

---

## V2: versus mode in the cabinet (ds-da, branch `versus-v2`)

New `games/bioblocks/versus.js` (socket, protocol, UI). index.html only gains hooks, so solo and challenge play don't change.
Entry: `?vs=CODE` joins the room. The Bioblocks menu gets a **VERSUS** button → create room → lobby.

### Lobby
Shows the room code (big), a **COPY LINK**, a **QR** (ds-da.ca/games/bioblocks/?vs=CODE, same QR helper as the
desktop login), the opponent slot (pfp + handle when they join) and a **READY** button. Pad: A = ready, X = copy link.

### In-match layout
```
┌──────────────────────────────┬───────────┐
│                              │ [pfp] Angel│
│        YOUR WELL             │ ┌───────┐ │
│ ▌                            │ │ mini  │ │  ← opponent board (scaled 2D canvas,
│ ▌ ← garbage meter            │ │ well  │ │    not three.js: cheap, Fundy-safe)
│ ▌   (red = incoming rows)    │ └───────┘ │
│                              │ 12,400 L23│
│                              │ 💬 (2)  ⏸ │  ← chat button w/ unread badge, pause
└──────────────────────────────┴───────────┘
```
- On phones in portrait the mini board goes **top-right, over the HUD area**, ~22% width. It must not cover the well.
- **Garbage meter:** a bar on the left edge of your well. Height = rows pending. It flashes when incoming rows apply.
- **Sending:** a short flare/particle from your well toward the mini board + "+4" text. **Receiving:** the well shakes
  slightly and the rows rise. The `G` cell mesh is a grey "dead tissue" molecule (dull, no glow) to fit the bio theme,
  and it gets its own geometry under gfx Low.
- **The opponent's board mirrors their last `snap`.** There's no interpolation beyond drawing the active piece at its last reported spot.

### Shared pause
- **⏸ / Start / P** sends `pause`. Both screens dim the wells (still visible, which is symmetric, so neither
  side gains planning time) and show **"⏸ PAUSED by Angel137 · 2 pauses left"**.
- **The pauser's screen auto-opens the chat drawer** with the pause chips on top (📞 🐕 🚽 ⏱), so explaining is one tap.
  Free text is enabled (pad: Y = on-screen keyboard via `osk.js`, same as MESSAGES).
- The other player's pause overlay shows incoming messages **inline in the overlay**, with no toast needed while paused.
- **RESUME** shows for the pauser right away. For the other player it shows greyed with a 2:00 countdown, then enables.
  **CLAIM WIN** appears for the other player at 5:00.
- On resume: a 3-2-1 on both screens from the `resumed` message, then `sim.resume()`.

### In-match chat
- **💬 button** in the HUD. Pad: **BACK / View** (unmapped on Bioblocks today). Keyboard: **Enter**. Today Enter only
  starts a game from MENU/OVER, so in versus Enter = chat during play/pause and = REMATCH on the result card.
- **Keyboard guards in versus (index.html keydown handler, ~line 2043):** `KeyR` (restart while paused/over) and the
  local P/Escape toggle **must not** call `startGame()`/`pauseGame()`/`resumeGame()` directly. They go through
  versus.js → DO, because a local restart mid-match desyncs everything. While the chat text box has focus, the existing
  `typingInInput()` early-return already keeps game keys out. Make sure its Enter branch sends chat in versus,
  not `doOverSave()`.
- **While playing:** the drawer opens as a **thin strip of quick-chat chips only** along the bottom of the well (one row,
  LB/RB cycle on a pad, A sends, B closes). The well stays visible and the game keeps running.
- **While paused / after the match:** the full drawer (history + chips + text box). Phone = bottom sheet, desktop = right-side panel.
- **A message arriving with the drawer closed:**
  - a **top-of-screen toast** in the same style as the share pill: `💬 Angel137: 📞 Phone call`
  - unread count on the 💬 badge (it stays until the drawer opens)
  - a soft blip (respects the mute setting) + a 60 ms rumble on pads
  - **tap the toast, or press BACK / Enter, to open the drawer.** The toast auto-hides after 5 s and never blocks input.
- **Mute opponent** toggle in the drawer (hides their text, quick chips still show as icons). For when trash talk gets old.
- Messages render with **textContent only**. Same XSS line as arcade-messages.js.

### End of match
A WIN / LOSS card: both scores, lines, attack sent/received, max combo. Buttons: **REMATCH** (A) ·
**GG** quick-chip (X) · **BACK TO ARCADE** (B). The full chat drawer stays open here. No solo leaderboard post from versus
(it's a different mode; V3 tracks W/L instead).

### Pad map in versus (added to the bioblocks entry in gamepad.js, only when `?vs=`)
Unchanged: A rotate CW, X rotate CCW, B soft drop, Y/LB hold, ↑ hard drop. Added: **START = pause (shared)**,
**BACK = chat**, LB/RB cycle chips **only while the chip strip is open** (LB = hold otherwise).

### Playtest checklist (Bender, phone vs Angel137, before merge)
1. Create → link → join → ready → countdown in sync (within ~0.2 s).
2. A tetris sends 4 rows, the meter shows them, they land on the next non-clearing lock.
3. Counter: clearing while rows are pending cancels them.
4. A pause from either side freezes both. Chips send. The toast appears on the other side. RESUME timers work.
5. Background Fundy mid-game → auto-pause on both sides. Come back, resume.
6. Kill wifi on one phone → `opp_away` → reconnect inside 20 s resumes. Past 20 s ends the match.
7. Top-out → result on both sides → REMATCH gives a new seed.
8. Solo + challenge Bioblocks still behave exactly as before (no `?vs=`).

---

## V3: friends + record (after V2 has been live a bit)
- FRIENDS tab: online friends (Phase 2 presence) get **VERSUS** on their tile (pad: X). It creates a room and sends an invite.
  The invite goes through the notifier as a toast: `🧪 Angel137 wants to battle · JOIN`.
  The notifier's 90 s poll is too slow for a live invite. While a room is waiting, the inviter's lobby long-polls
  `/api/versus/invites` every 5 s, and the invitee gets it on their next notifier tick. If that still feels slow, a per-user
  inbox DO is the upgrade path. Don't build it yet.
- Player card: **VERSUS W–L** stat + a head-to-head line on someone else's card ("You 4 – 2 Angel137").
- Badges: First Blood (first versus win), Garbage Man (send 20 rows in one match), Comeback (win with 15+ rows pending at some point).

## V4: verification, then maybe stakes (separate plan, explicit go only)
Each client keeps its per-tick input bitmask **plus** an external-event log: `{tick, g:[rows,hole]}`,
`{tick, p:1}` pause, `{tick, p:0}` resume. At match end both logs go to the DO → replayd. A result is **verified** when:
- both replays reproduce the reported scores and top-out ticks
- each side's received garbage matches the other side's sent attacks (same seq, rows and holes from the DO log)

Only verified matches can ever carry sats. That reuses the challenge escrow/collect path and gets a real-money gate
with Bender as one player, same as bounties. **Nothing in V1–V3 should take shortcuts that make V4 impossible:
log everything with ticks from day one.**

---

## Open questions for Bender (defaults above hold if unanswered)
1. 3 pauses / 2 min / 5 min claim: right numbers?
2. Free text mid-game: keep it off (chips only), or allow it and let players bury themselves?
3. Attack table: guideline-ish as written, or spicier (e.g. triples send 3)? Tune on versus-dev.html.
4. Should a versus win count toward Passport/year-end points, or stay bragging-rights only?
