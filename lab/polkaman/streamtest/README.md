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

## v6: whole song first (Dec 16 2026)
metamitya says Treechat's mint limits are lifted, so v6 asks the question again from the top: can a whole song go up as ONE inscription?
- **Pick a song MP3 (whole first)** and **Built-in 72 KB clip (whole first)** send the file as one `audio/mpeg` inscription with MAP
  `app=polkaman type=song-test song=<sha256[:16]> bytes=<n> title artist v=1`. That's exactly the shape the real song drop wants.
- Only a size-type refusal falls back to parts (those are refused before the confirm, so they cost nothing). Anything else, such as a cancel or a timeout, stops with no fallback, so nothing goes up twice.
- The fallback finds the new per-part limit by sending part 1 alone at 1024, 512, 256, 128, 64, 32, 16 KB until one passes, then batches the rest as v5 did (bisecting the per-action total cap). Memory is keyed by song + part size.
- Learned limits use a new storage prefix (`pm6:`) so the pre-lift 16 KB numbers from v5 don't carry over.
- The log shows every refusal's exact error text (message, code, raw object) and how long each `createAction` took. Big actions get a 10-minute timeout.
- Search and playback are unchanged: whole songs show their size, parts still stitch by song id.

Build: `python3 build.py index.html clip.mp3 polkaman-streamtest.html polkaman-streamtest-v6.html` (the v5 built cart supplies treechat-ordinal.js).
Offline check: `node test-fakehost.mjs` with a fake Treechat wallet, one scenario per run (`S=1..5`), all pass:
1. limits lifted: the 1.77 MB song goes up as one output, bytes identical, OP_PUSHDATA4, MAP right, pays to the viewer's P2PKH;
2. the clip goes up whole, bytes identical;
3. 600 KB/output + 1.2 MB/action cap: whole refused, part probe settles on 512 KB, 4 parts in 3 actions stitch back exactly;
4. the old limits (16 KB/output, ~400 KB/action): 116 parts of 15 KB in 6 actions stitch back exactly;
5. a cancel on the whole-song confirm: no fallback, nothing sent.
