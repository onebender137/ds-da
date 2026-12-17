# Neon Circuit multiplayer — ghosts, then live races

Status: **Phase 1 client shipped on branch `neon-circuit-polish` (5f40e65). Worker work below
is NOT done. Stop before any dsda-board deploy — Bender's go required (standing rule).**

Written 2026-12-17 by Claude for Danny. Bender's call: ghosts first, then live races.

---

## Phase 1 — ghosts (async: race the hot-lap #1)

### What the game already does (client, live once pushed)

- Records the player's car at 10 Hz through every lap: x, y, z, heading.
- Keeps the best lap per circuit **in the browser** (`localStorage["dsda_nc_ghosts"]`), so
  "race your own best" works today with no server.
- After a hot lap posts OK to `POST /api/board/score` (game `neon-circuit-lapN`), it also
  sends the ghost to `POST /api/board/ghost` (below). Failures are ignored.
- At race start with Options → GHOST CAR = "ARCADE #1" it calls
  `GET /api/board/ghost?game=neon-circuit-lapN`. Any non-200 or missing `d` → falls back to
  the player's own ghost. So the client is safe to ship before the Worker lands.

### Payload

```
POST /api/board/ghost   (same auth/headers as /api/board/score; members via the session wrapper)
{ game:"neon-circuit-lap7", initials:"BEN", secret:"<SCORE_SECRET>",
  score:22432,            // == the hot-lap score just posted (round(1e6/seconds))
  lap:44.58,              // seconds, 3 dp
  dt:0.1, st:"buggy",     // sample period, car style (buggy|touring|truck)
  d:"<base64>" }          // Int16 deltas, 4 per sample, ~3.5 KB for a 40 s lap
```

`GET /api/board/ghost?game=neon-circuit-lap7` →
`{ n:"BEN", h:"bender"|null, s:22432, lap:44.58, dt:0.1, st:"buggy", d:"<base64>" }`
— the ghost of the **current #1** on that board (404 if none).

### Worker asks (dsda-board)

1. A `ghosts` table: `(game TEXT, player_key TEXT, score INT, lap REAL, dt REAL, st TEXT,
   d TEXT, created INT, PRIMARY KEY(game, player_key))`. `player_key` = the same identity the
   score row uses (account id for members, initials for guests).
2. `POST /api/board/ghost`: same secret/auth checks as `/score`. Accept only
   `game` matching `^neon-circuit-lap([0-9]|1[0-5])$`, `d` ≤ 16 KB, `st` in the 3 styles,
   and `score` equal to that player's best score on that board (so a ghost can't outrank
   its lap). Upsert per player; optionally prune to the top 10 per board.
3. `GET /api/board/ghost?game=…`: join to the board's #1 score row, return its ghost.
   Cache-Control a minute is fine.
4. Leave `/all`, champs and stats alone — ghosts are not scores.

Trust: client-trusted like the scores (same as everything on the board today).

---

## Phase 2 — live races (2–4 players, AI fills the grid)

### Shape

The existing **mirror** kind (Bioblocks: each client runs its own sim, the DO relays) is the
right model, widened to **up to 4 seats**. Each client is authoritative for its own car only.

- **Lobby/room:** reuse `/api/versus/room`, `/join`, `/ws`, room codes, share link
  (`?vs=1&room=XXXX`), tickets, reconnect. Host picks the circuit + laps; the DO broadcasts
  `{t:'start', seed, track, laps, t0}` and everyone counts down from `t0` (server time).
- **AI:** the host's client runs the AI cars for empty seats and includes them in its
  snapshots (marked `ai:true`). If the host drops, the lowest seat takes over AI.
- **Snapshots:** each client sends `{t:'car', seat, k, x,y,z,h, vx,vz, lap, prog, fx}` at
  ~15 Hz (`fx` = drift/turbo/spin bits for visuals). DO relays to the other seats unchanged.
  Clients render remote cars ~100 ms in the past and interpolate.
- **Items:** firing is broadcast as an event `{t:'fx', kind:'missile'|'oil', seat, x,z,h}`;
  every client spawns the same visual. **The victim decides hits** (its own sim checks the
  missile/oil against its own car) and broadcasts `{t:'hit', seat}` for the spin visual.
  No one gets hit by lag they can't see.
- **Finish:** each client reports `{t:'fin', seat, time, best}`; the DO orders by time,
  waits for all humans or 30 s after the first finisher, then sends
  `{t:'result', order:[seat…], times}`. Podium + scores use that order.
- **Size:** 15 Hz × 4 seats × ~60 B ≈ 3.6 KB/s per client down — fine.

### Worker asks (Phase 2)

1. `GAME_RULES['neon-circuit'] = { mirror:{ seats:4, relay:['car','fx','hit'] },
   race:{ winRule:'fastest', graceMs:30000 } }` (or whatever the existing tables call it —
   Danny's call on the exact shape).
2. N-seat rooms (today's rooms are 2-seat): seat letters A–D, `opp_join`/`opp_away` per seat,
   host flag + host hand-off.
3. Relay `car`/`fx`/`hit` without inspecting them; rate-limit to ~30 msg/s per seat.
4. `fin` handling + the `fastest` result rule + grace timer.

The client side (lobby UI, netcode, interpolation, host AI, results) is Claude's.
Build Phase 2 client once Danny confirms the DO shape (message names/fields above are a
proposal — change them and Claude follows).
