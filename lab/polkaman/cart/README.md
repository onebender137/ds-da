# Polkaman: the Treechat cart (v1)

The real game cart: one self-contained HTML (`polkaman.html`, about 246 KB) that plays The Polka Man Prevails straight off the chain.

- **Built in:** the whole game from `../index.html` (highway, the photo cut-out band, Polka Power, controller, calibration), the chart (`../chart.json`, Easy 156 / Normal 471 / Hard 693), all nine band pieces as WebP data URIs, and the Lilita One + Nunito fonts (latin woff2, OFL).
- **Not built in: the song.** It is one 1Sat ordinal, inscribed whole through Treechat on Dec 16 2026:
  `4aa69e164333aec171919155849ae825c31e27d192d07fb8d6e6afab4a153877_0` (1,778,516 bytes, sha256 51f80c04…dd16).
  The cart fetches `https://ordinals.gorillapool.io/content/<outpoint>` and falls back to `https://ordfs.network/<outpoint>`. A source that errors, sends nothing for 20 s, or sends bytes that won't decode is skipped. The menu shows a progress bar with the source name; if both fail, it says what each one returned and offers TRY AGAIN.
- **Chart sync:** the inscribed file is `../song.mp3` with a bigger ID3 tag at the front (about 5.8 KB of C2PA provenance from a download). The MPEG audio after the tag is byte-identical, and ffmpeg decodes both files to the same PCM (sha256 4caf304a…352e), so the chart lines up unchanged.
- **Cart-frame fixes:** the gamepad API is wrapped (a frame's permissions policy can make `getGamepads()` throw), and the sync sliders are folded under "Sync settings" so the menu fits a small frame.
- No Treechat calls in v1: playing needs none.

Build: `python3 build.py` → `polkaman.html`.
Test (offline, stub DOM / canvas / Web Audio / fetch): `node test-cart.mjs polkaman.html <the inscribed mp3> ../chart.json`.
It checks the load paths (GorillaPool, ORDFS fallback on a 503, on a hang, on junk bytes, both down then TRY AGAIN), that the inlined chart equals chart.json, watch mode through the whole song on every difficulty at 390x844, 844x390, 360x360 and 1280x720 with no exceptions, and a player tapping exactly on the chart (471/471 perfect, grade S). 64/64 pass. No real browser was available, so the visual check is on the phone.

## Later (not in v1)
- Score-card ordinals and a leaderboard, like the 8-bit carts (posting fee puts the name on the board).
- Sats tip at game over (100k / 250k / 1M).
- More songs dropped on chain that the cart finds by tag.
