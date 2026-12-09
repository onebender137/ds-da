# Polkaman stream test (diagnostic Treechat cart)

This cart answers the question the whole song-drop plan depends on: can a cart inscribe a song, then find it on chain and play it back from inside Treechat?

1. **Connect, then inscribe:** like the 8-bit carts, it calls `context()` on load and `viewer()` only on a tap of Connect Treechat. The first mint asked for `viewer()` on load, and Treechat never answered, so Inscribe stayed greyed out. Treechat calls get timeouts that write to the log. The cart then inscribes a 12 s, 72 KB clip of The Polka Man Prevails as a 1Sat ordinal to the viewer's ordinals address. It uses Treechat's `createAction`, the same path as the 8-bit score cards, with MAP `app=polkaman type=song-test title artist v=1`.
   The clip is just over 64 KB on purpose, so it exercises the new OP_PUSHDATA4 push. The score-card `push()` stops at 64 KB, and real songs are about 1.8 MB.
   "Or pick an MP3…" tests a bigger file, if Treechat's frame allows file inputs.
2. **Find and stream:** it searches GorillaPool for the tag, then downloads the audio from `ordinals.gorillapool.io/content/<outpoint>` (falling back to `ordfs.network`), decodes it with WebAudio and plays it. You can also paste an outpoint.

Every step is logged on screen with timings, including the raw shape of the createAction result and of the first search result. That's what we need to design the real cart.

Build: `python3 build.py index.html clip.mp3 <a built 8-bit cart that inlines treechat-ordinal.js> polkaman-streamtest.html`.
Verified offline: the envelope parses back, the clip bytes come out identical, the MAP is right, and a typo'd address fails the checksum.
