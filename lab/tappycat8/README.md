# TappyCat 8: an 8-bit TappyCat for Treechat (HTML ordinal)

Standalone. It doesn't use the DSDA arcade, its accounts or its servers. It's one file of about 40 KB, minted as a 1Sat ordinal and played inside Treechat.
There are no tips and no prizes.

## On-chain leaderboard (no server of ours)
- **Posting:** at game over, a new personal best shows **POST SCORE ON CHAIN**. It builds a 96×64 pixel PNG "score card"
  (`score-card-example.png`) and inscribes it as a **1Sat ordinal to the player's own Treechat payment address** through
  `treechat.wallet().createAction` (1 sat output, plus a few sats fee). Treechat shows its own confirmation. The player keeps the card.
- **Tags** (MAP, after OP_RETURN in the same output): `app=tappycat8 type=score score ms flaps name v=1`.
- **Reading:** `GET https://ordinals.gorillapool.io/api/inscriptions/search?q=<base64 of {"map":{"app":"tappycat8","type":"score"}}>&limit=100&offset=0&dir=DESC`
  (format confirmed against the live API by Danny, Dec 1: reply is a JSON array, MAP at `data.map`, address at `owner`;
  **confirmed blocks only**, so a fresh card shows on the board after its block. The game keeps the player's own new card on their
  device, marked `*`, until the indexer has it).
  The ordinal runs on that same origin, so there's no CORS to arrange. Best per owner address. Implausible rows are dropped
  (`score <= 6*ms/1000 + 15`). **Names come from `treechat.users(addresses)`** (who owns the address), not from the card,
  so nobody can claim someone else's name.
- **It's a fun board.** Anyone can inscribe a fake card. The plausibility cap and owner-based names keep it honest enough for a game with no prizes.

## Verify before minting the final build (all assumptions about live systems)
1. ~~GorillaPool filter encoding + response shape~~: **confirmed** (q = base64 `{"map":{…}}`, `data.map`, `owner`). A multi-key map filter
   (app + type) is assumed to AND. The game also re-checks app/type itself, so a looser match is harmless.
2. **Treechat `createAction`** accepts the custom inscription locking script with a 1-sat output.
3. **`treechat.users()`** resolves a payment address to a username.
4. **Treechat's wallet treats the 1-sat card as an ordinal** (shows it, doesn't spend it as change).
5. **Indexer delay:** the game shows the player's own new card right away; the board refetches after 15 s.

Best way to check 2–5: mint a cheap **TEST** build first, play it in Treechat, post a score, and see the card land and the board pick it up.
Only then mint the final.

## treechat-ordinal.js 1.0.0 quirks (found by Danny, Dec 1)
- The library declares `const { treechat } = …` at the top level: a global *lexical* binding, **not** `window.treechat`.
  The game resolves it once as `TCAPI` (bare `treechat`, falling back to `window.treechat`).
- `treechat.wallet()` returns the wallet object directly, not a promise. The game wraps it in `Promise.resolve()`.
- Verified with the real inlined library inside a fake Treechat host that answers its postMessage protocol
  (`{type:'TREECHAT'|'CWI', isInvocation, id, call, args}`): getContext → getUsers → getViewer → CWI createAction, card script decoded OK.

## TEST build
Set `var BUILD = 'TEST';` at the top. The marquee reads **TC8 TEST**, the title shows **TEST BUILD**, and score cards are tagged
`type=score-test` (the test board reads only those), so the final board starts clean. The final build has `BUILD = ''`.

## Card destination (Dec 1)
Treechat (metamitya) is adding `viewer().ordinalAddress`. The game mints each card to `ordinalAddress` when present, else to
`paymentAddress`, so the immutable final does the right thing before AND after Treechat ships it. The board merges a player's
cards across both addresses into one row (by their Treechat name), and the post button only appears for a score above your best
anywhere (this device or the board). Open question for Treechat: `users()` must resolve ordinal addresses too, or names on
new cards fall back to the name written on the card (shown with a `?`).

## Files + build
- `index.html`: the **source** (library marker in place, `BUILD = ''`). Edit this one.
- `build.py <source> <lib-or-previous-build> <outdir>` writes the two mint files (`tappycat8.html`, `tappycat8-TEST.html`)
  with treechat-ordinal.js inlined before the game script, and prints size + sha256.

## Cabinet extras (Dec 1)
CRT power-on (white line → picture), stage-coloured neon on the cabinet, a reactive cabinet (FLAP flashes on each flap,
joystick tilts with the cat, shudder + screen glitch on death, marquee flashes on a new best / stage / bird),
palette cartridges (tap the marquee: ORIGINAL, GAME BOY, CGA, VIRTUAL RED; remembered per device), and score card
tiers by stage reached (BRONZE / SILVER / GOLD / COSMIC, also in MAP as `tier`).

## Before minting
- Paste `https://treechat.com/treechat-ordinal.js` (about 8 KB) over the `/* TREECHAT_ORDINAL_JS */` marker.
- Test hooks only run with `?dev`, so the minted build loads without them.
