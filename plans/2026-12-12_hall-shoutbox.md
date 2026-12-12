# Hall Shoutbox — one shared room in the arcade

**PLAN ONLY — no code, no deploys.** For Claude to review/mark up. Nothing here writes to ds-da.ca or api.ds-da.ca.

**Bender's calls (Dec 12):**
- Lives in the arcade hall (`ds-da.ca/games`), **one shared room** (not per-player, not per-friend-group).
- **Wallet-linked accounts only can post; everyone can read.**
- **Auto posts from the system:** new champ (#1 taken — `board_champs` already logs these), bounty won, new cabinet live.
- **No outside links** (`ds-da.ca` links only — same rule as messages); **text only, rendered with `textContent`.**
- **Mod tools from day one:** Bender can delete a post, mute a player (timed + permanent), slow mode; a **report** on every post that lands in his admin view.

## The lines we don't cross
- **No outside links.** `ds-da.ca` only — same rule as messages. (Text-only; no URL allowlist needed if we render with `textContent` and don't linkify, but if we linkify, restrict to `ds-da.ca`.)
- **Text only, `textContent` render.** No `innerHTML` anywhere — the XSS line, same as the message bodies.
- **Wallet-linked to post.** Everyone reads for free; posting requires a linked wallet (`requireLinkedWallet`, index.js:541).

## D1 tables
All additive; new migration file `shoutbox.sql`.

```sql
-- the room. account_id NULL = system/auto post (champ/bounty/cabinet).
CREATE TABLE IF NOT EXISTS shoutbox_posts (
  id          INTEGER PRIMARY KEY,
  account_id  TEXT,              -- NULL for system posts
  text        TEXT NOT NULL,
  is_system   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  deleted_at  INTEGER            -- set (not removed) on mod delete; hidden from reads
);
CREATE INDEX IF NOT EXISTS shoutbox_posts_created ON shoutbox_posts (created_at DESC);

-- mutes. until NULL = permanent.
CREATE TABLE IF NOT EXISTS shoutbox_mutes (
  account_id  TEXT PRIMARY KEY,
  until_at    INTEGER,           -- NULL = permanent
  reason      TEXT,
  created_at  INTEGER NOT NULL
);

-- reports (the mod queue).
CREATE TABLE IF NOT EXISTS shoutbox_reports (
  id          INTEGER PRIMARY KEY,
  post_id     INTEGER NOT NULL,
  reporter_id TEXT NOT NULL,
  reason      TEXT,
  status      TEXT NOT NULL DEFAULT 'open',   -- open | resolved | dismissed
  resolved_at INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS shoutbox_reports_status ON shoutbox_reports (status);

-- rate-limit counter. Counted from HERE, not shoutbox_posts — a mod delete
-- (deleted_at) must not reset the counter (same trap as messages: a spammer
-- posting 20, deleting, repeating). Mirrors message_send_log.
CREATE TABLE IF NOT EXISTS shoutbox_send_log (
  account_id  TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS shoutbox_send_log_acct ON shoutbox_send_log (account_id, created_at);
```

Slow mode is a single setting — a one-row `shoutbox_settings (id, slow_mode_sec)` table (or an env var; see Open Q3).

## Worker routes
New `src/shoutbox.js` (mirrors `messages.js`/`social.js`), routed from `index.js`.

| Route | Auth | Notes |
|---|---|---|
| `GET /api/shoutbox` | none | latest N posts (system + user) + slow-mode state. Edge-cacheable like the leaderboard meta. |
| `POST /api/shoutbox` | wallet-linked | `{ text }`. `cleanText` → rate limit → slow mode → mute check → insert. |
| `POST /api/shoutbox/:id/report` | signed in | `{ reason }`. Inserts a report (dedupe: one open report per reporter per post). |
| `GET /api/shoutbox/admin/reports` | `ADMIN_SECRET` | the open report queue (post text + reporter). |
| `POST /api/shoutbox/admin/delete` | `ADMIN_SECRET` | `{ secret, post_id }` → sets `deleted_at`. |
| `POST /api/shoutbox/admin/mute` | `ADMIN_SECRET` | `{ secret, account_id, until_at?, reason }` (omit `until_at` = permanent). |
| `POST /api/shoutbox/admin/slowmode` | `ADMIN_SECRET` | `{ secret, seconds }` (0 = off). |
| `POST /api/shoutbox/admin/announce` | `ADMIN_SECRET` | `{ secret, text }` → system post (the "new cabinet live" path). |

**wrangler `[[routes]]` — the Dec 12 lesson.** One new top-level path = **two** `[[routes]]` lines in the **same commit** as the handler, same style as friends/tips/feed (no slash before the `*`):
```toml
[[routes]]
pattern = "api.ds-da.ca/api/shoutbox*"
zone_name = "ds-da.ca"

[[routes]]
pattern = "ds-da.ca/api/shoutbox*"
zone_name = "ds-da.ca"
```
Staging's `workers.dev` routes everything, so a missing route only 404s on **prod** at the CF edge. Smoke the new endpoints on prod after the deploy.

## Rate limits
- **Per-account:** reuse the `message_send_log` pattern (messages.js:124) — count from `shoutbox_send_log`, not `shoutbox_posts` (a delete must not reset it). Suggest **10/min + 200/day** (Open Q2). 429 when over.
- **Slow mode (per-room):** min interval between any two posts (Bender sets seconds, 0 = off). Enforced server-side on the insert.
- **Muted:** 403 on post with `muted until <time>` (or `muted` if permanent).

## Retention
- Cap the room at **~500 posts** — prune oldest (by `created_at`) on insert, or a cheap periodic prune. (Open Q1: exact cap + whether pruned posts are archived or dropped.)
- **Keep** `shoutbox_mutes` + `shoutbox_reports` (small; the admin needs history).
- `shoutbox_send_log`: prune rows older than a day (it's only a rate-limit counter).

## Polling vs Durable Object
**Recommendation: polling.** No DO.

- The hall **already polls** — champ alerts fire on a `>=30s` visibility-guarded poll, leaderboards poll on the same cadence. The shoutbox is a **low-frequency shared feed** (a few posts/min at most), not a 20 msg/s real-time room. Poll `GET /api/shoutbox` every **5–10s** with the same visibility guard the champ poll uses.
- **Why not a DO:** `VersusRoom` is a Durable Object because it's a **real-time 2-player room** — websockets, sub-second state, a promise-chain serializer for ~20 msg/s, and a hibernation manager to keep the other player's socket live across idle gaps. A shoutbox has **none** of that: no per-user socket, no tight shared state, no need for the DO's guaranteed single-threaded ordering (the write path is a plain D1 insert; the read is a cheap SELECT). A DO would add hibernate/reconnect complexity for zero benefit.
- **Read is cheap:** the `GET` can be edge-cached (short TTL, like the leaderboard meta) so the poll doesn't hit D1 every time.
- **If we want live push later:** a lightweight DO broadcast (or reuse the Versus websocket infra) can be layered on. Start with polling; the UI doesn't feel the difference at this frequency.

## UI (phone + controller)
- **Phone:** a **SHOUT** pill in the hall (top-right, near the radio). Tap → the room: a scrollable list + an input + **POST**. Polls ~5s, visibility-guarded. `textContent` render. Muted state shows "muted until X". System posts get a distinct style (★ badge).
- **Controller:** the **🏠 Guide** (or a dedicated key) opens the shoutbox as an overlay. D-pad up/down to scroll, **A** to focus the input, type + **A** to post, **B** to close. It's an overlay, not a cabinet — no pause verification needed (no game is running behind it in the hall).
- **Both:** auto posts styled as system (★ NEW CHAMP / ★ BOUNTY WON / ★ NEW CABINET) so they read as the room's own announcements, not a player.

## Auto posts — which code paths write them
- **New champ** → hook `logChamp()` (social.js:185). After the `board_champs` INSERT, write a `shoutbox_posts` row (`is_system=1`, `text="★ <handle> took #1 in <game> — <score>"`). Same flow/transaction as the champ log — if the champ log works, the shout post does too.
- **Bounty won** → hook `handleBountyPayout()` (index.js:894). After the payout is recorded, write a system post (`"★ <handle> won the <game> bounty — <sats> sats"`).
- **New cabinet live** → **admin-triggered.** The cabinet going live is a ds-da *frontend* deploy, not a Worker event, so the Worker can't detect it. Bender calls `POST /api/shoutbox/admin/announce` with the cabinet name when it ships (`"★ NEW CABINET — <name> is live"`). (Open Q3: confirm admin-announce, or wire a deploy hook.)

## Reuse (don't reinvent)
- `cleanText()` (messages.js:87) — strip control chars, trim, cap length. Reuse verbatim for posts (same `textContent` XSS line).
- `rateLimit()` pattern (messages.js:124) — count from a send_log table, not the posts table (deletes don't reset it). Reuse for `shoutbox_send_log`.
- `requireLinkedWallet` (index.js:541) — the wallet-linked gate for posting.
- `ADMIN_SECRET` + `secretEqual` (index.js:903) — the mod-tools auth, exactly as bounties do it.
- The champ poll's visibility guard — the UI poll cadence.

## Open questions (Bender / Claude)
1. **Retention cap** — ~500 posts? Archive pruned posts or drop them?
2. **Rate limits** — 10/min + 200/day ok? Slow-mode default (off)?
3. **New-cabinet auto-post** — admin-announce (Bender fires it) confirmed, or is there a deploy hook we should call?
4. **Mute scope** — posting only, or does it also affect friends/messages?
5. **System posts** — can a mod delete an auto post? (suggest yes)
6. **Report reasons** — free text, or a fixed set (spam / rude / other)?
7. **Placement** — hall-only, or also surfaced on the profile/leaderboards?

---

## Claude review (Dec 12) — mark-up + recommended answers

Good plan: polling over a DO is the right call, the send_log trap is covered, the routes lesson is baked in. Changes before build:

### Must change
1. **Mod auth = session + `ADMIN_ACCOUNT_IDS`, not `ADMIN_SECRET`.** Bender moderates from the browser (his account page / the hall), so the admin routes must authenticate exactly like `/api/bounties/admin/pending|paid`: `requireAccount` → `ADMIN_ACCOUNT_IDS.includes(account.id)` → else 403. Never put `ADMIN_SECRET` in a browser request or a body field. (`ADMIN_SECRET` stays for scripts on bigboy only, if at all.) Drop `secret` from every admin body in the table above.
2. **Names resolve at read time.** Store `account_id` only; `GET` joins `players` for the current handle + avatar (renames update old posts, same as boards). Names link to `/account/?player=<id>`. System posts store their own text but also `ref_account_id` + `game` so the name in "★ X took #1" can link too.
3. **Edge cache vs moderation.** If `GET` is edge-cached, keep the TTL ≤ 5 s and have mod delete/mute purge the cache key (same `caches.default` key pattern as `/api/board/all`), so a deleted post is gone on the next poll. `POST` returns the fresh latest page, so the poster sees their own post instantly, uncached.
4. **Champ auto-posts need a throttle.** 30+ boards × every #1 swap can flood the room. Rule: max one ★ NEW CHAMP per board per 30 min (newest wins; skip the rest, the feed still has them). Bounty-won and new-cabinet posts are never throttled.
5. **Bounty hook point.** Post "★ X won the Y bounty" when the winner is determined/claimed (the moment the bounty becomes `claimed`), not at payout — payout can lag hours behind Bender's manual release. Check which of the two `handleBountyPayout` (index.js:894) actually is, and hook the claim if they differ.
6. **Auto-post failures never break the caller.** Wrap every system-post insert in try/catch like `logChamp` does (a shoutbox hiccup must not fail a score post or a bounty claim).

### Should add
7. **Controller typing:** reuse `games/osk.js` (the Phase 3 on-screen keyboard) when the input gets pad focus, plus a quick-chat chip row (GG 🤝 / Nice! / Rematch? / LOL / 🔥) so most pad posts need no typing — same server whitelist idea as messages' quick keys.
8. **Unread dot** on the SHOUT pill (last-seen post id in localStorage); never a sound/toast for player posts. ★ system posts may toast in the hall only.
9. **Mod actions in the UI, admin only:** a `⋯` on each post (visible only when `/api/account` says you're in `ADMIN_ACCOUNT_IDS`; add an `is_admin` flag to the existing account response) → Delete / Mute 1h / Mute 24h / Mute forever. Reports land as a 🚩 section on Bender's own account page (he doesn't use Telegram/ntfy/CEO bot for alerts), next to the bounty payout list.
10. **Anti-farm floor:** wallet-linked AND at least 1 game played (`players.plays >= 1`) to post. Cheap, stops drive-by fresh accounts.
11. **Muted players:** a permanent mute also hides that player's existing posts from reads (`deleted_at` stays NULL; filter by mute at read time) so lifting the mute restores them.

### Recommended answers to the open questions (Bender can override)
1. **Retention:** keep the latest 500 visible; drop older (no archive — it's a chat, and reports keep a copy of the reported text). → store `post_text` on the report row so deletes/prunes don't lose evidence.
2. **Rate limits:** 6/min + 200/day per account; slow mode off by default.
3. **New cabinet:** admin-announce, fired from a 📣 ANNOUNCE box in Bender's admin section (no deploy hook — Pages has nothing reliable to call).
4. **Mute scope:** shoutbox only. Friends/messages already have block.
5. **System posts:** yes, mods can delete them.
6. **Report reasons:** fixed set — spam / rude / cheating / other (+ optional 120-char note). One open report per reporter per post; 20 reports/day per reporter.
7. **Placement:** hall only for v1 (the Guide panel can show the last 3 posts read-only later).

Build order once Bender okays: Worker (migration + shoutbox.js + routes + is_admin flag) → staging smoke → prod on his go → frontend (hall pill + room + admin section) on a branch for his phone/Claw playtest.
