# Profile → Console Hub (friends, messages, presence, guide overlay)

**Why:** controller support is live arcade-wide and 🏠 Guide already jumps to `/account/`. The profile is still a long
scrolling web page that the pad walks through top to bottom. Goal: make `/account/` feel like a console dashboard
(Xbox guide / PS home). Tabs on the bumpers, big focusable tiles, a button-hint bar. Then layer on the social
features consoles have: **friends, presence ("playing TappyCat"), messages, a friends feed, friends-only boards**,
plus a **Guide overlay** you can open mid-game without losing the run.

Ship in phases. Each phase gets its own branch off main and merges on Bender's go after his phone + MSI Claw playtest.
Phase 1 is frontend-only, so it can go out while the Worker work for phase 2 is in progress.

| Phase | What | Where | Worker/D1? |
|---|---|---|---|
| 1 | Tabbed console layout for `/account/` | `account/index.html`, `games/gamepad.js` | no |
| 2 | Friends + presence | Worker + D1, `account/`, `games/arcade-notify.js` | yes |
| 3 | Messages (quick-chat + text) + on-screen keyboard | Worker + D1, `account/`, new `games/osk.js` | yes |
| 4 | Guide overlay in cabinets, friends feed, friends-only boards | `games/gamepad.js`, `arcade-notify.js`, board drop-down | small |

**Defaults chosen (Bender can flip any of these before work starts):**
- Friends are **mutual**: request, then accept. Console-style, not a follow model.
- DMs **between accepted friends only**. Quick-chat presets come first, free text (280 chars) second.
- Presence is **on by default**, with an "Appear offline" toggle.
- No websockets. Polling piggybacks on the notifier's existing 90 s poll. Durable Objects only if this ever gets busy.

---

## Phase 1 — Console layout (frontend only)

### Layout
One page, same URL, same data calls as today. The existing sections get **re-homed into tabs**, not rewritten.
The same layout works with mouse/touch. A connected pad only adds the hint bar and the bigger focus styling.

```
┌─────────────────────────────────────────────────────────────┐
│ [pfp] bender  ● online   ⚡ 12,340 pts  🔥 5   💬 2  🔔 1     │  ← header strip (always visible)
├─────────────────────────────────────────────────────────────┤
│  LB  HOME · FRIENDS · MESSAGES · CHALLENGES · TROPHIES · WALLET  RB │  ← tab bar
├─────────────────────────────────────────────────────────────┤
│                                                             │
│   tab content: tile grid / lists                            │
│                                                             │
├─────────────────────────────────────────────────────────────┤
│ Ⓐ Select   Ⓑ Back   Ⓧ Challenge   Ⓨ Message   ☰ Settings   │  ← hint bar (pad only, contextual)
└─────────────────────────────────────────────────────────────┘
```

**Tabs, and what moves into each (existing ids in brackets):**
- **HOME**: banner + avatar + name/rank/tier (`#c-banner`, `#c-avatar`, `#c-name`, `#c-rank`, `#c-tier`, `#c-points`, `#c-streak`).
  A **"Jump back in"** row of big tiles for the last 4–6 cabinets played (`#c-recent-games`); A on a tile launches the cabinet.
  "Top games" row (`#c-top-games`), and the activity chart (`#c-chart-box`) at the bottom.
- **FRIENDS**: empty in phase 1 apart from a "Coming soon" tile. Phase 2 fills it.
- **MESSAGES**: same as FRIENDS, placeholder until phase 3.
- **CHALLENGES**: open challenges + mine + record (`#c-challenges`, `#c-chal-list`, `#c-chal-record`, `#c-new-chal`).
- **TROPHIES**: badges grouped by cabinet (`#c-badge-row`, `#c-badge-cabs`, `#c-badge-detail`) plus the trophy-case slot for 1Sat trophies (the open item from Nov 29).
- **WALLET**: SATS ON-CHAIN, tips, bounty collect, pending tips (`#c-onchain`, `#c-tip`, `#c-tips-pending`, `#c-bounty-*`), plus the admin payout list on Bender's own card.
- **Settings** (START / ☰ opens it as a sheet, not a tab): rename, link wallet, QR login, sign out, sign out everywhere,
  the light/dark theme, and from phase 2 "Appear offline".

**Someone else's card** uses the same shell with fewer tabs: **OVERVIEW · TROPHIES · CHALLENGES**. Its action row
sits under the header: **ADD FRIEND · MESSAGE · CHALLENGE ME · 💸 TIP** (MESSAGE greyed until you're friends).
`#c-back-to-mine` becomes B (or the header pfp).

### Controller behaviour (gamepad.js page mode)
- **LB / RB** = previous/next tab (wraps). **LT / RT** = page up/down inside long lists.
- **D-pad / left stick = 2D spatial navigation**: move to the nearest focusable in that direction using rect centres,
  not DOM order. This is the big one. A tile grid that walks in DOM order feels broken.
  Implement as `spatialNext(dir)` in gamepad.js, used only when `cab.page` is set.
- **Focus memory per tab**: switching back to a tab restores the last focused element; the first visit lands on the tab's primary tile.
- **A** = activate, **B** = close the sheet/overlay if one is open, else back (existing `goBack()`).
  **X / Y** = contextual secondary actions, read from `data-pad-x` / `data-pad-y` attributes on the focused element,
  so markup drives the hint bar. Example: friend tile `data-pad-x="challenge" data-pad-y="message"`.
- **START** = Settings sheet. **Guide** on the profile still goes to `/games/` (unchanged).
- **Right stick** = scroll (unchanged).
- **Hint bar** rebuilds on every focus change from the focused element's `data-pad-*` attrs plus the globals.
- **Glyphs**: PlayStation shapes if `gamepad.id` matches `/054c|playstation|dualsense|dualshock/i`, Xbox letters otherwise.
- **Rumble**: a short `vibrationActuator.playEffect('dual-rumble', {duration:60, strongMagnitude:.3})` on tab switch
  and on new message/friend request. Guard with try/catch, since many browsers lack it. Add a toggle in Settings.

### Styling rules
- Focus = 3px cyan glow ring + `scale(1.04)`, 120 ms. **No backdrop blur** anywhere (Bender dropped the glass panels on Nov 29 because they blurred text).
- Minimum tile 72px tall, touch targets ≥ 48px. Text ≥ 15px on tiles.
- Tab change = 150 ms slide/fade, disabled under `prefers-reduced-motion`.
- Optional UI sounds (soft tick on focus, whoosh on tab) through `games/sfx/`, **off by default**, with a toggle in Settings.
- Keep the light theme working.

### Phase 1 E2E
MSI Claw + USB pad, Pixel 9 touch, desktop mouse:
- every tab reachable by LB/RB
- every control reachable by D-pad, with no focus traps
- B closes sheets before leaving the page
- Guide from any cabinet lands on HOME with focus on the first "Jump back in" tile
- another player's card shows the action row
- light theme still renders
- nothing touched in the cabinets

---

## Phase 2 — Friends + presence

### D1 migration
```sql
CREATE TABLE friends (
  a_id TEXT NOT NULL,            -- lower player id of the pair
  b_id TEXT NOT NULL,            -- higher player id
  status TEXT NOT NULL,          -- 'pending' | 'accepted'
  requested_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  PRIMARY KEY (a_id, b_id)
);
CREATE INDEX friends_b ON friends(b_id);

CREATE TABLE blocks (
  blocker_id TEXT NOT NULL, blocked_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);

ALTER TABLE players ADD COLUMN last_seen_at INTEGER;
ALTER TABLE players ADD COLUMN last_game TEXT;          -- cabinet id or NULL (= in menus)
ALTER TABLE players ADD COLUMN presence_hidden INTEGER DEFAULT 0;
```
Pair ordering (`a_id < b_id`) means one row per friendship, so there are no duplicates and no mirror rows.
Scores/accounts stay keyed on the stable player id, never on the handle (same rule as the rename work).

### Worker endpoints (all auth'd with the same session as `/api/account`)
| Method | Route | Does |
|---|---|---|
| GET | `/api/friends` | accepted friends + pending in/out. Each row: `id, handle, avatar, status, presence {online, game, last_seen_at}` |
| POST | `/api/friends/request` | body `{handle}` or `{player_id}`. If they already requested you, auto-accept |
| POST | `/api/friends/respond` | `{player_id, accept: true/false}`. Decline deletes the row silently, so the requester never sees "declined" |
| DELETE | `/api/friends/:player_id` | unfriend (either side) |
| POST | `/api/block` / DELETE `/api/block/:player_id` | block also deletes any friendship and pending request |
| GET | `/api/friends/suggest` | up to 10 recent opponents: challenge co-players, tip partners, players within ±3 ranks on your top boards. Excludes friends, blocked, self |
| POST | `/api/presence` | heartbeat `{game: 'tappycat' \| null}`. Writes only if `game` changed or `last_seen_at` is older than 60 s |
| GET | `/api/account/profile/:id` | add `friend_state: 'none'\|'pending_out'\|'pending_in'\|'friends'\|'blocked'` (for the action row) |

- **Online** = `last_seen_at` within 3 min. `presence_hidden=1` → always reported offline with no game, including to friends.
- Presence is only returned to accepted friends. Public profile shows nothing about online state.
- **Rate limits:** 20 friend requests/day/player, max 300 friends.
- **Route order:** register `/api/friends/request`, `/respond`, `/suggest` BEFORE `/api/friends/:player_id`
  (same trap as `/handle` and `/api/challenge/open`).
- **Cache:** `/api/friends` is `private, no-store`.

### Frontend
- **FRIENDS tab:** three rows. ONLINE (sorted by game, "▶ Playing TappyCat"), REQUESTS (A = accept, X = decline),
  OFFLINE (last seen "2h ago"). Plus a SUGGESTED row, an "ADD BY NAME" tile (search by handle) and a "MY FRIEND LINK" tile
  (QR + `ds-da.ca/account/?add=<handle>`, which opens a confirm sheet).
- Friend tile pad actions: A = open their card, X = challenge (prefills the create page), Y = message (phase 3),
  RB-hold = **JOIN**, which opens the cabinet they're in.
- **Header strip:** ● online dot + friends-online count.
- **`games/arcade-notify.js` (v5):** send the presence heartbeat on its existing 90 s tick, and send `{game}` immediately on
  `game_start` (it already hears the gtag events). Toasts: `👋 FRIEND REQUEST · angel137 · VIEW` and
  `🟢 angel137 is playing Slipstream · JOIN` (the latter once per friend per session, off by default, toggle in Settings).

### Phase 2 E2E
Two accounts (Bender + a throwaway):
- request → accept → both lists show it; request both ways at once → auto-accept
- decline is silent to the requester; unfriend from either side clears both
- block clears the friendship and blocks new requests and DMs
- presence flips to "Playing X" within one tick of `game_start` and goes offline after 3 min idle
- appear-offline hides presence even from friends
- route order: `/api/friends/suggest` doesn't 404 into the `:player_id` handler
- 21st request in a day → 429

---

## Phase 3 — Messages

### D1 migration
```sql
CREATE TABLE messages (
  id TEXT PRIMARY KEY,           -- ulid
  a_id TEXT NOT NULL, b_id TEXT NOT NULL,   -- pair, ordered like friends
  from_id TEXT NOT NULL,
  kind TEXT NOT NULL,            -- 'text' | 'quick' | 'system'
  body TEXT NOT NULL,            -- text ≤ 280 chars; quick = preset key; system = JSON {type, ref}
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX messages_pair ON messages(a_id, b_id, created_at);
CREATE INDEX messages_unread ON messages(a_id, b_id, read_at);
```

### Worker endpoints
| Method | Route | Does |
|---|---|---|
| GET | `/api/messages` | thread list: other player, last message preview, unread count, sorted by latest |
| GET | `/api/messages/:player_id?before=<ulid>` | 30 messages per page, newest last |
| POST | `/api/messages/:player_id` | `{kind:'text', body}` or `{kind:'quick', body:'gg'}`. **403 unless accepted friends and not blocked either way** |
| POST | `/api/messages/:player_id/read` | marks all incoming as read |
| DELETE | `/api/messages/:player_id` | "delete conversation" for both sides (keeps it simple, no per-side soft delete) |
| GET | `/api/inbox/count` | `{unread_messages, friend_requests}`; fold into the notifier's existing poll response if that's cheaper |

- **Quick-chat presets** (server whitelist; client renders the label): `gg` "GG 🤝", `rematch` "Rematch?",
  `beat` "Beat that 😤", `nice` "Nice run!", `lol` "LOL", `brb` "BRB", `on` "Hop on?", `ty` "Thanks for the tip 💸".
- **System cards:** the Worker inserts these when a challenge invite, tip or bounty win happens between two friends,
  so the thread doubles as a history. Example: `{type:'tip', ref:tip_id}` renders as "💸 bender tipped you 500 sats".
- **Safety:**
  - bodies are plain text, trimmed, control characters stripped, max 280 chars
  - rendered with `textContent` only, never innerHTML; that's the XSS line
  - `ds-da.ca` links auto-link, all other URLs stay plain text
  - rate limit 20 msgs/min and 300/day per sender
  - "Report" on a thread emails/flags to Bender's admin view (reuse the admin payout list pattern on his card)
- **Retention:** keep the latest 500 per pair; the Worker trims older rows on insert.

### Frontend
- **MESSAGES tab:** thread list (pfp, name, preview, unread dot). A opens the thread as a full-height sheet.
- **Thread sheet:** bubbles plus a quick-chat chip row above the input. Pads use D-pad up to the chips and A to send, so
  most pad messaging never needs a keyboard. Y = open the keyboard for free text. Poll the open thread every 10 s,
  everything else rides the 90 s notifier tick.
- **`games/osk.js`** (new, shared): an on-screen keyboard that opens when a text input gets focus *from a pad*
  (touch and physical keyboards keep the native behaviour).
  - Layout: QWERTY grid + emoji row.
  - Buttons: A = key, X = backspace, Y = space, LT = shift, RT = symbols, START = send/done, B = close.
  - Also use it for ADD BY NAME and rename, so the whole profile is pad-complete.
- **Header strip:** 💬 unread badge. **Notifier:** `💬 angel137: Rematch? · REPLY` toast plus a rumble. Don't toast while you're in that thread.

### Phase 3 E2E
- non-friends get 403
- blocked either way gets 403
- `<img onerror>` and similar bodies render as literal text
- 281-char body → 400
- 21st message in a minute → 429
- quick key not on the whitelist → 400
- read receipts clear the badge on both devices
- delete conversation clears both sides
- OSK only appears for pad focus, and typing a full sentence with a pad only works
- system card appears in the thread after a tip between friends

---

## Phase 4 — Console polish

1. **Guide overlay in cabinets.** Today Guide in a cabinet navigates to `/account/`, which kills the run.
   - New behaviour: one Guide press opens a slide-in overlay (right side, 360px) over the paused game: you + friends online (JOIN),
     unread messages, quick-chat reply to the latest thread, "Profile", "Arcade hall", "Resume".
   - Pressing Guide again (inside the existing 4 s `guideArm` window) still goes straight to the profile.
   - The overlay pauses via the cabinet's existing pause mapping and resumes on close.
   - Build it inside gamepad.js so every mapped cabinet gets it for free. Lazy-load the data on first open.
2. **Friends feed** on HOME: "angel137 took #1 on DropBlock", "josh earned 🏅 Cookie Frog: Ghostbuster",
   "angel137 won a bounty". Built from the events the new-champ alerts, badges and bounties already produce.
   - Worker: `GET /api/feed` returns the last 30 events from friends only.
3. **Friends-only boards:** a FRIENDS tab in the live leaderboard drop-down (gamepad START menu + board page), so
   "beat my score" is against people you know. Worker: `?scope=friends` on the board route (join on friends, logged in only).
4. **Showcase:** the player picks 3 badges/trophies and a favourite cabinet to pin on their card, plus a 60-char status line
   ("grinding Bioblocks 🧬"). Status goes through the same text sanitising as messages.
5. **Rematch button** on ended challenges between friends: one tap → same games/tries, invite prefilled.

---

## Handoff notes for Danny
- Branches:
  - `profile-hub-p1` (frontend only, can start now)
  - `friends-presence` (Worker + D1 first, then frontend)
  - `messages`
  - `guide-overlay`
- Each merges to main only on Bender's go after his playtest on the MSI Claw + Pixel 9.
- D1 migrations: back up first, same as the tips migration. No board or score tables are touched in any phase,
  and **don't clear any leaderboard** (standing order).
- Worker changes go out before the frontend that calls them. Each frontend should degrade silently if its endpoint 404s,
  same pattern as open challenges.
- Bump script versions (`gamepad.js?v=`, `arcade-notify.js?v=5`) so the service worker (`games/sw.js`) doesn't serve stale copies.
- Bioblocks gets its pad mapping when `challenge-bioblocks` merges. Not part of this work.
- Run Claude's review on the Worker contract for phases 2 and 3 before deploying. That's where auth/XSS/rate-limit mistakes would live.
