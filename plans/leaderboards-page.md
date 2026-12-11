# DSDA Leaderboards Page — `/games/leaderboards/`

> **For Hermes:** Implement task-by-task. Frontend-only (one static page + small link/
> export edits), plus ONE additive Worker field (separate repo/deploy — Bender's go).
> **Branch: `leaderboards-page` (plan + build both live on it). Review before main;
> Bender's go for the merge.**

**Goal:** A full arcade leaderboards page at `/games/leaderboards/` — champions strip on
top, one card per cabinet with mode tabs — built entirely from the existing
`/api/board/all` endpoint. No new API endpoints.

**Architecture:** A static GitHub Pages page under `games/leaderboards/index.html` that
fetches `/api/board/all` same-origin (the board Worker already serves
`ds-da.ca/api/board/*` — the exact pattern `arcade-social.js` uses). It reuses
`boardName` / `boardEmoji` / `isMe` / `CHAMP_SKIP` from `arcade-social.js`, which gains
`CHAMP_SKIP` as a shared data export so the page and the champ watch can't drift.
Champions strip (**20 chips, one per cabinet, its main board**) → card per cabinet
(top 5, mode tabs, Play button, tap-to-expand, own-row highlight, profile links).
Mobile: one column, top 3 per card.

**Tech Stack:** vanilla HTML/CSS/JS single file (house pattern), site `style.css` +
inline `dsda-theme` script (same as the hall), DSDA navy+gold palette,
`arcade-social.js` `window.DSDA` namespace. Optional Worker phase: one additive column
in the existing `readBoard` SELECT.

**Live data snapshot:** taken 2026-12-11 from `https://api.ds-da.ca/api/board/all` (prod).

---

## Decisions (Bender, 2026-12-11 review)

1. **Profile links:** ship WITH name links — after the credential audit below
   (PASS). Additive `a` (account id) field on `/api/board/all` rows. **Guests (no `h`)
   never get `a`.** Page links a row only when `h && a` are both present.
2. **Champions strip:** **20 chips, one per cabinet, using its main board.** Modes stay
   inside the cards.
3. **Checkmate card:** Gauntlet only. (Legacy `checkmate` board stays CHAMP_SKIP.)
4. **Pipebombs:** main board is the first tab. Empty boards are NOT hidden — they show
   **"No scores yet. Be the first!"** with the Play button.
5. **Workflow:** plan pushed to branch `leaderboards-page`, build on the same branch,
   branch push + review before anything reaches main. **Bender's go for the merge.**

## Credential audit — is a bare account_id sensitive? (PASS)

Every route in the prod Worker (`git show prod:src/…`) that takes an account id / player
uuid in the URL:

| Route | Auth | What it does |
|---|---|---|
| `GET /api/account/profile/:id` | none (public) | **Read-only.** `readProfile` = pure SELECTs (0 INSERT/UPDATE/DELETE). This IS the public profile page's own endpoint — returns exactly what that page already shows; public views get day-rounded `recentGames`/`scoreHistory` timestamps. `friend_state` computed only when the caller has a session, else `'none'`. |
| `GET /api/account/avatar/<accountId>?v=` | none (public) | Single SELECT on `avatars`, returns image bytes (86400 cache). |
| `GET /api/account/banner/<accountId>?v=` | none (public) | Single SELECT on `banners`, returns image bytes (86400 cache). |
| `GET /api/player/:id/sats` | none (public) | Trophy case. SELECTs only on `bounties`/`tips`; display fields only (`won`/`tips` sats+counts). |
| `DELETE /api/friends/:player_id` | **Bearer required** (401 without) | Unfriend — session-gated. |
| `DELETE /api/block/:player_id` | **Bearer required** (401 without) | Unblock — session-gated. |
| `POST /api/block` `{player_id}` | **Bearer required** (401 without) | Block — session-gated. |

Everything else that parses an id from the path uses a **non-account** id
(`/api/tips/<tipId>/…`, `/api/bounties/<bountyId>/…`, `/api/challenge/<challengeId>/…`,
`/api/messages/<msgId>`, `/api/account/qr/*` uses the `r` QR-session token) and is
session/secret/signature-gated where it mutates. **No route acts on a bare account_id
without a signature or session.** → `a` is safe to expose in `/api/board/all`; the
worst a caller can do with it is fetch the same data the public profile page already
serves.

## 1. Public boards right now, and their modes

`/api/board/all` returns **35 board keys**, grouped under the **20 live hall cabinets**
(hall `GAMES` array in `games/index.html`, origin/main). One key is
`CHAMP_SKIP`-hidden (`checkmate`, legacy practice board — the cabinet's public board is
`checkmate_gauntlet`). Four boards are currently empty.

| Cabinet | Board key | Mode | top rows | saves | players |
|---|---|---|---|---|---|
| DropBlock | `dropblock` | — | 10 | 41 | 10 |
| ShatterBlock | `shatterblock` | — | 10 | 13 | 8 |
| Machine Elves | `popper` | — | 10 | 48 | 4 |
| Machine Elves | `popper_initiate` | Initiates | 10 | 54 | 10 |
| Machine Elves | `popper_master` | Masters | 10 | 45 | 6 |
| Slipstream | `slipstream` | — | 10 | 30 | 6 |
| STUNTS | `stunts` | — | 10 | 20 | 5 |
| BlockCrush | `blockcrush` | — | 10 | 99 | 6 |
| Plumber Bob | `plumber-bob` | — | 10 | 22 | 5 |
| Dragon Slalom | `dragon-slalom` | — | 5 | 5 | 4 |
| Dragon Slalom | `dragon-slalom_journey` | Journey (empty label in MODE_LABEL) | 7 | 7 | 2 |
| TappyCat | `tappycat` | — | 10 | 74 | 11 |
| Angry Nerds | `angry-nerds` | — | 10 | 11 | 2 |
| Neon Circuit | `neon-circuit` | — | 10 | 34 | 6 |
| Cookie Frog | `cookie-frog` | — | 10 | 24 | 6 |
| Beaverz | `beaverz` | — | 10 | 29 | 3 |
| Poke It | `poke-it` | — | 10 | 11 | 6 |
| Poke It | `poke-it_breeze` | Breeze | 1 | 1 | 1 |
| Poke It | `poke-it_storm` | Storm | 2 | 2 | 2 |
| Pipebombs | `pipebombs` | — | 0 | 0 | 0 |
| Pipebombs | `pipebombs_casual` | Casual | 0 | 0 | 0 |
| Pipebombs | `pipebombs_overpressure` | Overpressure | 0 | 0 | 0 |
| Pipebombs | `pipebombs_standard` | Standard | 10 | 21 | 4 |
| Links | `links` | — | 10 | 17 | 3 |
| Links | `links_canyon` | Canyon | 0 | 0 | 0 |
| Links | `links_glacier` | Glacier | 1 | 1 | 1 |
| Links | `links_hollow` | Hollow | 4 | 4 | 2 |
| Links | `links_maple` | Maple | 1 | 1 | 1 |
| Links | `links_ridge` | Ridge | 1 | 1 | 1 |
| Chicken | `chicken` | — | 10 | 23 | 4 |
| Chicken | `chicken_story` | Story | 2 | 2 | 1 |
| Hustlers | `hustlers` | — | 7 | 7 | 2 |
| Bioblocks | `bioblocks` | — | 10 | 17 | 5 |
| Checkmate | `checkmate` | — (CHAMP_SKIP, hidden) | 1 | 1 | 1 |
| Checkmate | `checkmate_gauntlet` | Gauntlet | 1 | 1 | 1 |

**Mode-tab groups (cabinets with >1 visible board):** Machine Elves (3 tabs: Classic /
Initiates / Masters), Poke It (3: Classic / Breeze / Storm), Pipebombs (4: Classic /
Casual / Standard / Overpressure — **Classic first**, per decision #4), Links (6:
Classic + Canyon / Glacier / Hollow / Maple / Ridge), Dragon Slalom (2: Classic /
Journey), Chicken (2: Classic / Story), Checkmate (1 visible — **Gauntlet only**, per
decision #3). The other 13 cabinets are single-board → no tab bar.

Mode labels come from the existing `MODE_LABEL` map in `arcade-social.js`
(`master: 'Masters', initiate: 'Initiates', casual, standard, overpressure, breeze,
storm, journey: ''`); unknown suffixes fall back to capitalized (`Canyon`, `Glacier`,
`Story`, `Gauntlet`, and `Journey` — the empty-label case). The page derives tab labels
from `DSDA.champs.boardName(k)` (single source of label truth).

## 2. What `/api/board/all` returns per board

- **Shape:** a JSON **object** keyed by board id (NOT an array — `resp.length` is 0;
  count with `Object.keys(resp).length`). One entry per board, all 35 boards in one
  call.
- **Per-board entry:** `{ updated: <ms>, top: [...], stats: { saves: <n>, initials:
  [...], players: <n> } }`.
- **`top` is capped at 10 rows** per board. Each row: `{ n: <initials>, s: <score>,
  d: <timestamp ms>, h: <account handle or null> }` (`h` present only for rows linked to
  an account; Phase 2 adds `a: <account id or null>`, null for guests). So the page
  gets at most the top 10 per board in ONE request — "tap to expand" can show the full
  top 10; there is no deeper history in this endpoint.
- **Edge-cached 20 s** (`ALL_CACHE_TTL`, `X-DSDA-All-Cache: HIT/MISS`). Fine for a
  browse page: fetch once on load, no polling (the champ watch on the hall already
  handles live "new champ" toasts). A manual reload refreshes.
- **Counts at snapshot time:** 35 boards, 20 of which return a full top-10; 9 return
  1–7 rows (fewer saves than that); 4 return empty `top: []` (`pipebombs`,
  `pipebombs_casual`, `pipebombs_overpressure`, `links_canyon`) → all render
  "No scores yet. Be the first!" (decision #4).
- **Champions strip:** **20 chips** (decision #2) — one per hall cabinet, using its
  **main board** = the bare base id, except when the base is in `DSDA.champs.skip`
  (checkmate) → first non-skipped board for that cabinet (`checkmate_gauntlet`).
  Cabinets whose main board is empty show the chip with "—" (not hidden).

## 3. Card mock (real data, 2026-12-11)

```
┌──────────────────────────────────────────────────────────────────┐
│ 🍄 Machine Elves                                   [ ▶ PLAY ]    │
│ ┌──────────────┬──────────────┬──────────────┐                   │
│ │  Classic     │  Initiates   │  Masters     │   ← mode tabs     │
│ └──────────────┴──────●───────┴──────────────┘  (active=2nd)     │
│                                                                  │
│  #  PLAYER        SCORE       WHEN                               │
│  1  angel137 →    32,866      19d ago                            │
│  2  AKH           20,616      21d ago                            │
│  3  ANG  ◀ you    18,868      3d ago        ← own row: gold      │
│  4  AKH           12,222      22d ago        highlight, no link  │
│  5  AKH            7,634      21d ago        (guest initials)    │
│                                                                  │
│            ⋯ 5 more — tap card to expand ⋯                       │
│  54 saves · 10 players                                           │
└──────────────────────────────────────────────────────────────────┘
```

- Row 1 name is a **link** (`h && a` → `/account/?player=<id>`); member rows without
  `a` (before the Worker phase) render bold text; guest rows (`h: null`) render plain
  initials, never a link (decision #1).
- `PLAY` → the cabinet's hall URL (Machine Elves is `popper/machine-elves.html` — read
  the URL from the hall `GAMES` array, don't assume `popper/`).
- Mobile (≤ ~760 px): single column, top **3** rows, expand shows the rest; tabs stay
  horizontally scrollable.
- **Empty board** (e.g. Pipebombs Classic, `links_canyon`): rows area shows
  **"No scores yet. Be the first!"**, Play button in the header stays visible — the
  tab is NOT hidden (decision #4).
- Champions strip above the cards: **20 chips**, one per cabinet main board:
  `👑 🍄 Machine Elves — AKH 13,092` style. Tap → scroll to the cabinet card + activate
  its main tab.

---

## 4. Changes

### Task 1 — Shared skip-list export in `arcade-social.js`
**Files:** Modify `games/arcade-social.js` (the `champs` object, ~line 613-618 on
origin/main).

`CHAMP_SKIP` is currently a module-local var exposed only as the predicate
`DSDA.champs.skipped(id)`. The leaderboards page needs the list itself (to filter
`Object.keys(all)` while iterating), so expose the object:

```js
var champs = {
  skip: CHAMP_SKIP,   // SHARED skip list — leaderboards page + champ watch read the same object
  poll: champPoll, last: function () { return champLast; },
  boardName: boardName, boardEmoji: boardEmoji, isMe: isMe,
  skipped: function (id) { return !!CHAMP_SKIP[id]; }, // kept for back-compat
  muted: champMuted,
  mute: function (on) { ... }
};
```

Nothing else in arcade-social.js changes. `boardName` / `boardEmoji` / `isMe` are
already exported — the page uses them as-is.

**Version bump (3-part set — house rule):**
1. `arcade-social.js?v=29` → `?v=30` on **every** referencing page (19+ cabinet pages —
   grep bare `arcade-social.js?v=29` for `../` and absolute forms).
2. `games/sw.js` `const CACHE = 'dsda-arcade-v72'` → `v73`.
3. `arcade-account.js?v=18` unchanged (not touched).

### Task 2 — The page: `games/leaderboards/index.html` (new)
Single file, house pattern (vanilla JS, no framework). Contents:

- **Head:** GA4 (`G-M9D0GNYMWJ`, `page_path: /games/leaderboards/`), title
  `DSDA Leaderboards — ds-da.ca`, meta description, og tags, canonical
  `https://ds-da.ca/games/leaderboards/`, favicon links, inline `dsda-theme` script
  (`light` default + `dark` class — same as the hall), `../style.css?v=2.0.7`, Playfair
  Display + Inter fonts. NO manifest link change (single start_url PWA — the page is
  reachable in-app via the hall link).
- **Header:** site header matching the hall (logo → `../`, Proof / Arcade / Fundy /
  Radio nav) + `◀ ARCADE` back link.
- **Body:** `#champions` strip (horizontal scroll, 20 chips) + `#cards` grid (20
  cards, hall order).
- **Script:**
  - `fetch('/api/board/all', { cache: 'no-store' })` once on load (same-origin → Worker
    route `ds-da.ca/api/board/*`; identical to what arcade-social.js does).
  - `load` `arcade-social.js?v=30` for `DSDA.champs.{skip, boardName, boardEmoji,
    isMe}` + `DSDA.CABINETS` / `DSDA.EMOJI` / `DSDA.fmt`.
  - **Filter:** iterate `Object.keys(all)`; skip `DSDA.champs.skip[id]` (the shared
    `CHAMP_SKIP` object). Group remaining keys by base id (`id.indexOf('_')`), same
    split `boardName` uses.
  - **Cabinet order + Play URLs:** hardcode the hall order (the 20 bases) with their
    hall URLs (Machine Elves → `popper/machine-elves.html`, all others `<base>/`). A
    board key whose base isn't in the hall list is ignored (future soft-launched
    cabinet — can't happen today since `/all` is gated by the Worker `GAMES` array).
  - **Champions strip (20 chips):** one per cabinet, main board = base unless
    `DSDA.champs.skip[base]` → first non-skipped board for that cabinet. Chip:
    `boardEmoji(main)` + `CABINETS[base]` + `top[0].h || top[0].n` + `fmt(score)` (or
    "—" when empty). Chip click → scroll to the cabinet card + set the main tab active.
  - **Cards:** one per hall cabinet. Header: emoji + `CABINETS[base]` + `▶ PLAY`
    (`<a href>`). Tab bar only when the base has >1 visible board; tab labels derived
    from `boardName(k)` (base → "Classic"; "Name · Label" → Label; no-`·` mode like
    journey → capitalized mode). **Default tab = the base board** (Pipebombs Classic
    first — decision #4). Rows: **top 5** collapsed (rank 1–3 in
    gold/silver/bronze, house pattern), name cell: `h && a` → `<a>`
    `/account/?player=` + `a`; `h` without `a` → bold text; guest → plain text.
    Score `fmt(s)`, age from `d` (`3d ago` style, like the hall ticker). **Own row:**
    `DSDA.champs.isMe(row)` → `.me` gold highlight. Footer: `<saves> saves ·
    <players> players` from `stats`.
    **Tap-to-expand:** collapsed = 5 rows + "⋯ N more" affordance; card click toggles
    `.expanded` → all 10 rows. **Empty board:** "No scores yet. Be the first!" (NOT
    hidden; Play button visible — decision #4).
  - **Mobile:** `@media (max-width: 760px)` → `#cards` one column, collapsed rows
    sliced to top **3** (expand affordance: "tap to see all 10"); tabs scroll.
  - **Failures:** fetch fails → "Leaderboards unavailable" panel (one source of truth —
    no static `leaderboard.json` fallback here).
- **Theme/palette:** DSDA arcade world (navy `#0a1628` + gold), theme-reactive via
  `dsda-theme` (light/dark). No 3D — data page.

### Task 3 — Hall link
**Files:** Modify `games/index.html` (origin/main, ~line 440-441 — the `arcade-pass`
strip: `#passBtn`, `#dailyLink`, `#cardLink`).

Add between `#dailyLink` and `#cardLink`:
```html
<a id="lbLink" href="leaderboards/">🏆 Leaderboards</a>
```
Style to match the strip links (same rule as `#dailyLink`/`#cardLink`).

### Task 4 — Profile page link
**Files:** Modify `account/index.html` (origin/main — the "GLOBAL LEADERBOARD" section
header, ~line 1449: `<div class="k"><span>GLOBAL LEADERBOARD</span><span class="note">
TOP 10 · SEASON</span></div>`).

Add a `FULL →` link in that header row → `/games/leaderboards/` (same style as the
existing `＋ NEW` link in the CHALLENGES header, ~line 1543). Works for both owner view
and public `?player=` view.

### Task 5 — SEO
**Files:** Modify `sitemap.xml` (add `https://ds-da.ca/games/leaderboards/`,
`changefreq weekly`, priority 0.8). `manifest.webmanifest` unchanged (single
start_url PWA — no per-page entries).

### Task 6 (separate repo + deploy) — profile-link ids: additive `a` field
**Files:** `~/dsda-board` Worker (own branch, standard Worker deploy procedure,
Bender's go).

Rows carry `h` (handle) but profile URLs are `/account/?player=<account-uuid>` — no
read-only handle→id route exists. The `readBoard` SELECT already joins `score_handles`
(which has `account_id`) and `players`:

```
SELECT s.initials AS n, s.score AS s, s.created AS d, s.meta AS meta,
       COALESCE(p.handle, sh.handle) AS h, sh.account_id AS a   -- ← +1 column
FROM scores s LEFT JOIN score_handles sh ON sh.score_id = s.id ...
```

row map gains `a: r.a || null`. **Additive only** — existing consumers (cabinets, hall,
mirror, champ watch) ignore unknown fields; everything they read stays
byte-identical. **Guests (no `score_handles` row) get `a: null`** (decision #1). The
ds-da page links `h && a` rows and degrades gracefully to bold text until this ships.

### Task 7 — Commit + push for review
- Worktree from `origin/main`: `git worktree add --detach /tmp/ds-da-leaderboards-page
  origin/main`; commit from the worktree (shared checkout carries WIP from other
  sessions); `git config --worktree user.name 'Danny (leaderboards-page)'`.
- Pre-push syntax check: `python3 ~/.hermes/skills/dsda-web/scripts/syntax_check.py`
  on every changed `.html`/`.js` (house rule — do not push if anything fails).
- `git push origin HEAD:refs/heads/leaderboards-page`. Post the branch +
  `git ls-remote` hash. **STOP — Claude reviews the diff.**
- After approval: merge `leaderboards-page` → main (`--no-ff`), push main, poll the
  live HTML for `arcade-social.js?v=30` (Pages propagation ~1–2 min, `?cb=`
  cache-buster).

## 5. Verification

1. **Local headless** (serve the worktree via a port that proxies `/api/*` — plain
   `http.server` 404s `/api/board/all`; use `dev-server.py` or the 8898 dev host):
   page loads, 20 cards in hall order, champions strip = 20 chips (one per cabinet,
   main board; checkmate chip shows Gauntlet data), Machine Elves shows 3 tabs with
   the Initiates data from §3, Pipebombs Classic (empty) shows "No scores yet. Be the
   first!" with a visible Play button, Links Canyon (empty) same.
2. **Own-row highlight:** set `localStorage['dsda-initials']='AKH'`, reload → AKH rows
   gold. Set a `dsda-token` (staging-minted) for a member handle → that handle's rows
   gold.
3. **Links:** hall strip has `🏆 Leaderboards` → 200; account page GLOBAL LEADERBOARD
   header has `FULL →` → 200. (After Task 6: `h && a` rows are `<a>` to
   `/account/?player=<id>`; guest rows are never links.)
4. **Mobile 390×844** (headless, `Emulation.setDeviceMetricsOverride`): one column,
   collapsed cards show 3 rows, tabs scroll, expand works.
5. **Live** (after merge): `curl 'https://ds-da.ca/games/leaderboards/?cb=$RANDOM'`
   200 + contains the v30 marker; `curl -s https://ds-da.ca/api/board/all` still 35
   keys; hall + account pages 200.
6. **No drift:** `CHAMP_SKIP` appears exactly once (arcade-social.js); the page reads
   `DSDA.champs.skip` — grep the page for any hardcoded skip list (expect zero).

## 6. Risks, tradeoffs

- **`/api/board/all` is edge-cached 20 s** — a fresh save won't show for up to 20 s
  after reload. Acceptable for a browse page (champ toasts cover the live moment).
- **`top` is capped at 10** — "tap to expand" reveals 5 more, not the full history.
  Deeper history would need a new endpoint (out of scope per spec).
- **Pipebombs base board is empty** (all saves are on `_standard`) — Classic tab
  first with the empty state, per decision #4.
- **New cabinets ship later:** the page derives everything from `/api/board/all` +
  the shared skip list, so a new *registered* cabinet appears automatically only if
  its base is added to the hardcoded hall-order list in the page (Task 2) — same
  one-line addition as anywhere else the hall list is curated.
- **`a` field timing:** the ds-da branch ships first with graceful degradation
  (member names as bold text); the Worker deploy (separate repo, Bender's go) turns
  them into links with no frontend change.

---

## Build log (2026-12-11, Danny)

- Credential audit PASS → `a` field approved (route table above).
- Built on branch `leaderboards-page` (worktree `/tmp/ds-da-leaderboards-page`
  from origin/main bfa81fa). Files: `games/leaderboards/index.html` (new),
  `games/arcade-social.js` (+`skip` export), 21 cabinet pages + hall
  (`?v=29→30`), `games/sw.js` (v72→73), `games/index.html` (🏆 link),
  `account/index.html` (FULL → link + `.global-board .k a` style),
  `sitemap.xml`.
- Headless test (dev-server.py → prod API, isolated browser session): 20 cards
  hall order, 20 chips (pipebombs chip "—" — main board empty; checkmate chip
  shows Gauntlet #1), Popper 3 tabs w/ real Initiates data, Pipebombs Classic
  first + "No scores yet. Be the first!" + Play, Checkmate card tabless
  (Gauntlet), Links 6 tabs, DS Classic/Journey, Chicken Classic/Story,
  member handles bold (0 name links until Worker ships `a`), own-row "you"
  highlight via `dsda-initials`, tab switch / expand-collapse counts, chip
  scroll+flash+tab activation, mobile 390px one column top-3 + "7 more".
- Bugs caught + fixed in testing: (1) `arcade-social.js` src needed `../`
  (page is one level deep); (2) `mainBoardOf` read `state[base]` before the
  cards loop seeded it → pre-seed state before the chip loop.

### Review round 2 (2026-12-11, four requested fixes)

- **Controller:** `gamepad.js` gains ONE page-mode registration
  (`/games/leaderboards/` → `cab = { menus: ['body'], page: true }`, same
  shape as account/challenge) — the D-pad/A/B page-mode logic itself was
  already in gamepad.js. Page loads `gamepad.js?v=25` (21 pages bumped
  v24→25, sw.js v73→v74). Cards got `tabindex="0"` (pad focus targets).
  Headless (fake pad stub + rAF shim for the frozen background tab):
  D-pad spatial nav chips→cards→tabs, A on chip = main tab, A on tab =
  activate + re-render, A on card = expand (single-toggle proof), B =
  back to `/games/`.
- **Live refresh:** `DSDA:boards` listener (arcade-social.js fires it on
  its 60 s `champPoll`, no extra fetch) — in-place row/chip re-render,
  per-card active tab + expanded state preserved; full rebuild only on
  cabinet-set change (state preserved there too). Verified with a
  dispatched modified payload.
- **Hardening:** `esc(k)` on `data-board` attrs; click/resize/`DSDA:boards`
  listeners registered once at IIFE level, not in `build()` (retry-safe).
- **Automatic cabinets:** hard-coded list dropped — `deriveCabs()` from
  `Object.keys(DSDA.CABINETS)` (hall order) + play URL `/games/<id>/` +
  one exception map `{ popper: '/games/popper/machine-elves.html' }`.
  Proven: runtime-injected `testcab` → 21st card + chip in hall order,
  `/games/testcab/` play URL, data rendered.
- **Bug found + fixed in round-2 testing:** chips duplicated on rebuild
  (20→41) — `champEl.innerHTML = ''` moved from `load()` into `build()`.

---

**Branch `leaderboards-page` carries both this plan and the build. Review before main;
Bender's go for the merge.**
