# Bounty #3: TappyCat 100k + trophy NFT

**Decided (Bender, Dec 1):** launch **tomorrow evening (Dec 2)**, fixed 24h, no early settle ·
TappyCat · **3 tries** · **open link** · **wallet-linked accounts only** (same rule as #1/#2, no age floor) ·
**100,000 sats** to the top verified score · winner also gets a **1-of-1 trophy NFT as a 1Sat ordinal**.

## Art
- Promo poster (full): bigboy `~/Downloads/` (Bender's original). Link-preview cut: `challenge/og/bounty-tappycat.jpg` (live, used by the OG route via `OG_BOUNTY.tappycat`).
- Trophy NFT (full-res, **this is what gets inscribed**): bigboy `~/Downloads/100k-tappycat-nft.jpeg`, 2048×2048, 3.25 MB original.
  **Inscribed version (q88 re-encode, 2026-12-03): `~/Downloads/100k-tappycat-nft-q88.jpg` — 986 KB, 2048×2048 kept,
  metadata stripped, presentation quality (side-by-side approved: `scratch/trophy-compare.jpg`).**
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

## Trophy NFT: 1Sat ordinal — PROVEN (dry run done 2026-11-30)
Dry run passed: the Nov 30 trophy mint to Angel137's wallet proved the 1Sat path
(Fundy shows it as an ordinal). No new dry run needed — repeat these exact steps after the win.

**Tooling:** `~/1sat-mint/mint.mjs` (the Nov 25 mint toolbox, image mint verified on-chain
2026-11-25 txid `0d0f054c…bf9`, 74 KB JPG). Full recipe + pitfalls: `bsv-dev` skill →
`references/1sat-ordinals.md`.

**Steps (after the win, winner identity confirmed):**
1. Content file: `cp ~/Downloads/100k-tappycat-nft-q88.jpg ~/1sat-mint/fundy-nft.jpg`
   (the script hardcodes that path; q88 re-encode = 986 KB, 2048×2048 kept).
2. **Fee (updated 2026-12-03):** mint.mjs now pays **0.2 sat/byte** (2x the 0.1 sat/byte
   BSV relay minimum) + 500 sats slack — the old 1 sat/byte model was 10x the relay fee.
   For the 986 KB q88 image: tx ≈ 1.03 MB → **fee ≈ 206,880 sats (0.00207 BSV)**; relay
   minimum 103,216 sats. **Bender: fund the payer wallet ~0.003 BSV** (not 0.05).
   Payer = DSDA notary wallet (`14nn7V37RkgaYjieZQeafeYeyeWxgkJTsQ`, WIF
   `~/dsda-proof-of-creation/.wallet/notary.wif`) — its 1230678 / 1231172-sat utxos cover it.
   (The 1.23M-sat utxo `a9ace8dc…:1` was spent 2026-12-03 by a feeQuote dry run, txid
   `f0549013…fd548` — it inscribed the q88 image to Angel137's login address
   `1DJuv6Sn44pkuz9ECfchFBj4HYohoC9amw` as a bonus preview. arc.gorillapool.io ignores
   the feeQuote flag and broadcasts; the official bsvblockchain.tech ARC nodes time out
   from bigboy, so the fee is computed at 0.2 sat/byte, not quoted.)
3. Destination = the winner's **Fundy receiving address** (the one shown on Fundy's receive
   screen — the date-derived BRC-42 address Fundy watches). Read it from the winner/Bender at
   mint time; do not derive it by hand (Fundy address = BRC-42 `[2,'3241645161d8']` keyID
   `base64(date) base64('legacy')` — derivable, but the receive screen is ground truth).
   The NFT must land at an address Fundy watches or it won't render in her wallet.
4. `cd ~/1sat-mint && node mint.mjs <winner-address>` → prints the txid (broadcast via
   `POST https://ordinals.gorillapool.io/api/tx`, base64 rawtx).
5. Verify (after 1 confirmation — the indexer only picks up confirmed txs):
   - `GET https://ordinals.gorillapool.io/api/inscriptions/{txid}_0` → owner = winner address
   - `GET https://api.1sat.app/content/{txid}_0` → sha256 of the bytes == sha256 of the
     source file (byte-identical delivery)
6. Put the inscription txid in `games/featured.json` → `bounty.nft.txid`, push to main
   (the challenge page then shows "TROPHY NFT · sent to the winner · view on chain ↗").

**If Fundy shows a plain 1-sat row instead of the ordinal** (sweeper ate it): transfer
recipe in `references/1sat-ordinals.md` (spend the OrdP2PKH output → plain 1-sat P2PKH to
the recipient; provenance follows the 1-sat descendant).

## Watch-outs
- 100k makes multi-account farming worth it. Decided: wallet-linked only, no extra floor. The admin payout panel already shows the winner's account age; worth a glance before paying.
- Bounties never auto verify_fail: if the top run is stuck in review at close, it holds in settling and alerts. Check replayd is healthy (one poller, journal clean) before launch.
- The hero slot hides itself once `closes_at` passes; leave `featured.json` pointing at #3 after it ends so the page keeps the trophy panel, and swap in the next bounty when there is one.
