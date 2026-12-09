# Polkaman stream test (diagnostic Treechat cart)

This cart answers the question the whole song-drop plan depends on: can a cart inscribe a song, then find it on chain and play it back from inside Treechat?

1. **Connect, then inscribe:** like the 8-bit carts, it calls `context()` on load and `viewer()` only on a tap of Connect Treechat. The first mint asked for `viewer()` on load, and Treechat never answered, so Inscribe stayed greyed out. Treechat calls get timeouts that write to the log. The cart then inscribes a 12 s, 72 KB clip of The Polka Man Prevails as a 1Sat ordinal to the viewer's ordinals address. It uses Treechat's `createAction`, the same path as the 8-bit score cards, with MAP `app=polkaman type=song-test title artist v=1`.
   The clip is just over 64 KB on purpose, so it exercises the new OP_PUSHDATA4 push. The score-card `push()` stops at 64 KB, and real songs are about 1.8 MB.
   "Or pick an MP3…" tests a bigger file, if Treechat's frame allows file inputs.
2. **Find and stream:** it searches GorillaPool for the tag, then downloads the audio from `ordinals.gorillapool.io/content/<outpoint>` (falling back to `ordfs.network`), decodes it with WebAudio and plays it. You can also paste an outpoint.

Every step is logged on screen with timings, including the raw shape of the createAction result and of the first search result. That's what we need to design the real cart.

Build: `python3 build.py index.html clip.mp3 <a built 8-bit cart that inlines treechat-ordinal.js> polkaman-streamtest.html`.
Verified offline: the envelope parses back, the clip bytes come out identical, the MAP is right, and a typo'd address fails the checksum.

## v3: size limit probe + songs in parts (Dec 9 2026)
On the real Treechat, the v2 mint connected fine (context, viewer, address checksum all ✓). Then `createAction` refused the 72 KB script with
`outputs[0].lockingScript must be hex`. It is valid hex: it parses back byte for byte, and the treechat-ordinal library passes it through untouched.
The score cards that work are 1-2 KB, so this looks like a size cap in Treechat's wallet that reports itself as a hex error.
The refusal comes before any confirm prompt, so a refused try costs nothing.
- **Find the size limit** tries 72, 48, 32, 24, 16 and 8 KB until one passes validation. That one goes to the confirm prompt and becomes the test inscription. The limit is saved per device.
- **Inscribe in parts** splits the clip into parts of (limit - 1 KB) and sends them all in ONE `createAction` with several outputs (one confirm).
  Each part is `application/octet-stream` with MAP `app=polkaman type=song-part song=<sha256[:16]> part=i of=n title artist v=1`.
- **Search** finds both whole test songs and song parts. It groups parts by `song`, downloads them all, stitches them in order and decodes.
- Fake-host test with a 30 KB cap: 72/48/32 refused, 24 passed, then 4 parts in one action. The parts parse back and stitch to the exact original clip.

## Measured Treechat limits (real runs, Dec 9 2026)
- Per-output script: **16 KB passes, 24 KB is refused** (reported as `lockingScript must be hex`), so parts are 15 KB.
- Per action: **1-100 outputs** (`outputs must list 1-100 outputs`). v4 sends a song as several actions of up to 90 parts, split evenly (a 1.77 MB song is 116 parts in 2 actions of 58). Sent parts are remembered per song hash, so picking the same file again sends only what's missing.
- GorillaPool indexed both test inscriptions straight from the mempool: search found them seconds after the confirm.
- The 5-part, 12 s clip was found, stitched and played back inside Treechat. The chain-to-cart-to-speaker path works.
- Per action, total size: **5 parts / 76 KB passes, 58 parts / 883 KB is refused** (`outputs are too large in total`). The exact cap is unknown.
  v5 finds the cap by itself: it starts at the batch that last worked (or 90), steps down on a total-size refusal (free, refused before the confirm), then homes in on the largest batch that fits by bisecting between the largest that passed and the smallest refused. The result is remembered.
  Fake-host runs of the full song: a 130 KB cap means 15 confirms, a 300 KB cap means 7.
- So uploading a song through Treechat takes many confirms. Players don't care: the cart only *reads* songs, and it can't tell how they were inscribed.
  Recommended path for real songs: inscribe each one **outside Treechat** (a script on bigboy from a DSDA publisher wallet) as ONE inscription with the same MAP tags. The cart trusts that publisher address. The Treechat uploader stays as a fallback.
