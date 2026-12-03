# Bounty #3: TappyCat 100k + trophy NFT

**Decided (Bender, Dec 1):** launch **tomorrow evening (Dec 2)**, fixed 24h, no early settle ·
TappyCat · **3 tries** · **open link** · **wallet-linked accounts only** (same rule as #1/#2, no age floor) ·
**100,000 sats** to the top verified score · winner also gets a **1-of-1 trophy NFT as a 1Sat ordinal**.

## Art
- Promo poster (full): bigboy `~/Downloads/` (Bender's original). Link-preview cut: `challenge/og/bounty-tappycat.jpg` (live, used by the OG route via `OG_BOUNTY.tappycat`).
- Trophy NFT (full-res, **this is what gets inscribed**): bigboy `~/Downloads/100k-tappycat-nft.jpg`, 2048×2048.
  Web copy for the page: `challenge/og/nft-tappycat-100k.jpg` (640px).

## Frontend (done on `bounty-tappycat-100k`)
- Bounty box on the challenge page shows a **🎁 WINNER ALSO GETS · TappyCat 100k Champion** panel with the
  trophy thumbnail, driven by `games/featured.json` → only appears on the challenge whose id matches.
  After the win: **TROPHY NFT · sent to the winner · view on chain ↗** once `nft.txid` is filled in.
- Arcade hero slot: **🏆 100,000 sats + 🎁 NFT · TappyCat · 3 tries · Xh left**.

## Launch steps (Dec 2 evening, in order)
1. **Danny: OG route check.** The deployed Worker picks the bounty poster through `OG_BOUNTY` (tappycat → `og/bounty-tappycat.jpg?v=1`), not the old dropblock-only check. Curl a test bounty or read the deployed code.
2. **Danny: create the bounty** through the same admin flow as #1/#2: game `tappycat`, attempts 3, open link, `requires_wallet`, prize 100000, window 24h. Fund it the same way. Note the challenge id + `closes_at`.
3. **Fill in `games/featured.json`** (Claude or Danny), then push to main:
   ```json
   "bounty": {
     "challenge": "<new challenge id>",
     "game": "TappyCat",
     "prize_sats": 100000,
     "tries": 3,
     "closes_at": <closes_at ms>,
     "nft": { "image": "/challenge/og/nft-tappycat-100k.jpg", "name": "TappyCat 100k Champion", "txid": "" }
   }
   ```
4. **Smoke:** arcade hall hero shows the bounty; the challenge page shows the 100,000 box + trophy panel; `curl -s 'https://ds-da.ca/challenge/?c=<id>' | grep og:` shows `🏆 100,000 SATS BOUNTY · TappyCat` + `og/bounty-tappycat.jpg`; FB Sharing Debugger on the link (Bender).
5. **Bender: post** the promo poster + challenge link on the DSDA FB page.

## Trophy NFT: 1Sat ordinal (dry run BEFORE launch)
The NFT is only needed after the win, but prove the path end-to-end first:
1. Inscribe a **test** copy (small image, same pipeline) as a 1Sat ordinal from the DSDA wallet.
2. Send it to a throwaway Fundy wallet the same way the winner will get theirs.
3. Confirm Fundy **shows** it (image renders, it's recognised as an ordinal, not just a 1-sat UTXO it might spend as change).
   If Fundy doesn't show ordinals yet, that's a Fundy change, or fall back to sending it to an ordinal-aware wallet the winner names.
4. Record the exact steps/tooling here so the real one is a repeat, not an improvisation.

**After the win:** inscribe `100k-tappycat-nft.jpg` (full-res) → send to the winner (to their identity/payout address, same wallet that collects the sats) →
put the inscription txid in `featured.json` `nft.txid` → the challenge page links it.

## Watch-outs
- 100k makes multi-account farming worth it. Decided: wallet-linked only, no extra floor. The admin payout panel already shows the winner's account age; worth a glance before paying.
- Bounties never auto verify_fail: if the top run is stuck in review at close, it holds in settling and alerts. Check replayd is healthy (one poller, journal clean) before launch.
- The hero slot hides itself once `closes_at` passes; leave `featured.json` pointing at #3 after it ends so the page keeps the trophy panel, and swap in the next bounty when there is one.
