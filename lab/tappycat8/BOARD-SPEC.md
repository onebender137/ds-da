# TappyCat 8: the fun board (`/api/tc8`)

TappyCat 8 is a standalone 8-bit TappyCat minted as an HTML ordinal for Treechat. It's one file with no tips and no prizes.
This is its leaderboard: a **quick fun board** (Bender's call, Dec 1). Scores are client-reported, with sanity
limits and rate limits. Names come from the player's Treechat account. It's completely separate from the DSDA boards,
accounts, challenges and season points.

The game source lives at `lab/tappycat8/index.html`. Paste `treechat-ordinal.js` over the marked spot before minting.
The board URL is baked into the ordinal **forever**: `https://api.ds-da.ca/api/tc8`. Keep these two routes stable.

## Routes

`GET /api/tc8/board` (public)
```json
{ "top": [ { "username": "angel137", "score": 141 } ] }
```
- Top 20, one row per `identityKey` (that key's best). Ties: earlier first.
- `Cache-Control: public, max-age=0, s-maxage=30`.

`POST /api/tc8/score` (public, JSON)
```json
{ "username": "bender", "identityKey": "02…66 hex", "score": 114, "ms": 61500, "flaps": 83, "ts": 1796175499835, "sig": "3045…" }
```
→ `{ "ok": true, "rank": 2 }`. `rank` is the key's position on the board after the write, or 0 if it's off the top 20.

The game only posts when a run beats that player's last posted best. If Treechat's wallet can sign, it sends `sig`.

## Validation (reject with 400 + `{ok:false,error}`)
- `username`: 1–32 chars of `[A-Za-z0-9_.-]`. Display only. Treechat names can't be verified server-side.
- `identityKey`: 66 hex chars, compressed pubkey (`02`/`03` prefix). One board row per key.
- `score`: integer, 1–100000.
- `ms`: run length, 1000–7 200 000. **Plausibility:** `score <= 6 * ms/1000 + 15`. The game's fastest real rate is
  about 5 pts/landing every ~1.05 s, plus +10 bird catches.
- `flaps`: integer ≥ 0. If `score > 20` it must be `flaps >= 1`. Keep it as a soft signal: log it, don't reject on it.
- `ts`: within ±10 min of server time. Reject a repeated `(identityKey, ts)` (replay guard, 1-day TTL is plenty).
- Only overwrite a key's row when the new score is higher.

## Signature (when present)
`sig` = hex DER signature from BRC-100 `createSignature` by the player's Treechat wallet:
- data = UTF-8 bytes of `tc8|<identityKey>|<score>|<ms>|<ts>`
- `protocolID: [2, 'tappycat8 score']`, `keyID: '1'`, `counterparty: 'anyone'`

Verify against `identityKey` with @bsv/sdk (`ProtoWallet('anyone').verifySignature({ data, signature, protocolID, keyID, counterparty: identityKey })`,
the same pattern as the Fundy login). **Store `signed: 1|0` on the row.** v1 accepts unsigned posts, because it's unknown
whether Treechat's wallet exposes `createSignature`. Once a real Treechat post shows it does, flip to **require `sig`**,
so nobody can post under someone else's key. Until then, an unsigned post can't overwrite a signed row's key.

## Limits / ops
- Rate limit: 10 posts/min per IP and per key.
- **CORS:** allow `https://ordinals.gorillapool.io` (where Treechat serves ordinals: one config value, it may change)
  and `https://ds-da.ca` (for testing at ds-da.ca/lab/tappycat8/). `POST` needs the preflight (`Content-Type: application/json`).
- Admin: delete a row by `identityKey` (behind the existing admin secret) for cleanup.
- Own D1 table, e.g. `tc8_scores(identity_key PK, username, score, ms, flaps, signed, created_at, updated_at)`. Additive migration, D1 export first.
- E2E: post → board shows it; lower score doesn't overwrite; implausible score 400; stale ts 400; repeated ts 400; bad sig 400; CORS preflight from the gorillapool origin.
