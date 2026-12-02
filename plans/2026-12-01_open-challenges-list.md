# Open challenges: discoverable without the link

**Why:** an open-link challenge was only findable if the creator sent you the link. Now the frontend shows
them in two places, both live on main once this branch merges and both silent until the endpoint exists:
- **Profile (your own card):** an `OPEN · ANYONE CAN JOIN` block at the top of CHALLENGES. Rows show the creator's pfp vs a `?` seat,
  game, tries, how many are in, time left, and a JOIN button. Hides challenges you're already in or created.
- **Notifier (`games/arcade-notify.js` v4):** a cyan `🔓 OPEN CHALLENGE · angel137 opened a challenge · JOIN` toast, once per
  challenge per device (`OPEN BOUNTY` + 🏆 if it carries a bounty). Same filters. First run on a device: only ones created in the last 12h.
  Viewing your card marks them seen.

## Worker: `GET /api/challenge/open` (public, no auth)

```
SELECT … FROM challenges
 WHERE open_link = 1
   AND status IN ('open','live')
   AND closes_at > :now
 ORDER BY created_at DESC
 LIMIT 20
```

Response:
```json
{ "challenges": [
  { "id": "01M8T296…", "title": "…", "status": "live",
    "creator": "bender", "creator_id": "3d4a…", "creator_avatar": "img:179…",
    "games": ["tappycat"], "attempts": 3, "players_n": 2,
    "created_at": 1796171143771, "closes_at": 1796257543771,
    "bounty": { "prize_sats": 100000 } | null }
] }
```
- `players_n` = accepted players. `creator_avatar` uses the same format as the `/mine` items.
- **Route order:** register it BEFORE the `/api/challenge/:id` matcher, or `open` gets parsed as a challenge id
  (same trap as `/handle`).
- **Cache:** `Cache-Control: public, max-age=0, s-maxage=30`. Every logged-in arcade tab polls it every 90 s.
- Only open-link challenges, which are already public to anyone holding the link. Invite-only challenges never appear.
- E2E: an open-link challenge appears; an invite-only one doesn't; it disappears after close or cancel;
  `/api/challenge/open` doesn't 404 into the `:id` handler.
