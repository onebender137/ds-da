# Polkaman: a Polkahole rhythm game (flagship Treechat cart, prototype)

The first proof for the flagship Treechat original: a 4-lane rhythm game on Polkahole songs.
Level 1 is "The Polka Man Prevails" (polkahole.ca ?song=34, album Whoa Polka!).

## Polish pass (Dec 9 2026)
- **The band:** three canvas-drawn Polkahole players on a bandstand at the far end of the highway: an accordionist whose bellows breathe on the beat, the Polka Man raising his stein, and a tuba player. They bounce to the tracked beats and bounce harder with the multiplier. They go wild during Polka Power and slump for a second after a fumble. Spotlight cones sit over each of them.
- **Juicier hits:** the string lights pulse on every beat, harder on the 2/4 downbeat. Each hit sends an expanding ring off the pad, and perfects add beer-foam bubbles. The rails glow with the multiplier (brass x1, green x2, sky x3, pink x4). A whiff plays a sad tuba blat.
- **Polka Power:** perfects add 2.5, goods 1.2 and OKs 0.4, up to 100. Fire it with Y, Space or the POLKA POWER! button (bottom centre in portrait, right side in landscape). It doubles the multiplier (up to x8) and drains over 10 s. During it the notes turn gold, the lights chase in colours, the highway glows and the band goes wild. Watch mode fires it automatically.
- **Controller** (standard mapping): D-pad left/down and A/B are mirrored for the two thumbs; LB LT RT RB work as an alternative. Y fires Polka Power and Start pauses. On the menu, D-pad left/right picks the difficulty and A plays. On the end screen, A plays again and B goes back to the menu.
- The horizon moved down from 16% to 21% of the height to give the band room.
- Tested headless: clean player 19/19 perfect with the meter at 47.5% after 9 s; Polka Power fires on Space and drains; a fake gamepad with 45 ms presses hit 20/20 perfect, and menu navigation plus Start-to-pause work.

## The band: photo cut-out puppets (Dec 9 2026)
The cartoon band is gone. The real Polkahole band is made from five Gemini photos (one per player, each on solid magenta, in `band/raw/`), in the album-cover style.
`band/cut.py` keys out the magenta (with despill), keeps the largest figure, and splits off a head piece at the collar. Below the jaw the head narrows to the neck.
The body keeps a ring of pixels under every head edge, so no hairline seam shows after resizing, and a band of neck under the head so a bobble never shows a gap.
The heads are cut like this:
- polkaman: `cut=0.235 hx=0.40,0.60`
- tuba: `cut=0.276 hx=0.365,0.557 jaw=0.247 nx=0.40,0.52`
- chicken: `cut=0.348 hx=0.385,0.612 jaw=0.30 nx=0.42,0.565`
The trumpet and flute players stay as one piece each, because their instrument is at their lips. The chicken's waving wing is split off afterwards with a slanted, feathered armpit cut (pivot 0.713, 0.283).
All nine pieces together come to about 90 KB of WebP at 360 px tall.
On stage, from left to right: flute (sways), tuba (head bobble), the Polka Man (head bobble, centre, 10% bigger, in front), trumpet (leans back on the beat), and the chicken (head bobble and wing flap).
Each player has a spotlight. They bounce harder with the multiplier. Under Polka Power they jump on alternate beats and the chicken flaps wildly. After a fumble they slump.

## The Treechat cart (Dec 16 2026)
`cart/` builds the real cart: one HTML with the game, chart, band and fonts inlined, which loads the song from its on-chain inscription. See `cart/README.md`.

## Files
- `index.html`: the prototype. A canvas perspective highway in a night beer hall, with lanes TUBA / SQUEEZE / MELODY / HIGH.
  Controls are touch, D F J K, 1-4 or the arrows. It has Easy/Normal/Hard, a watch mode (the chart plays itself), a latency slider (saved per browser),
  timing windows of 45/90/135 ms, a combo multiplier up to x4, and an end grade (S/A/B/C/D on notes hit out of notes + whiffs; timing quality is its own line). Two calibrations, saved per browser: Audio sync (moves the notes against the music, for laggy or Bluetooth audio) and Tap timing (moves only the judging, to absorb a steady early or late lean). The end card shows your median lean and sets Tap timing in one tap. (The first version set the audio latency, which can't fix a lean for someone playing by eye: the picture moved too, so the lean followed. The old 'lat' key is retired, which resets it.) A tap with no note in reach is a "whiff": it breaks the combo and counts against accuracy, so mashing can't sweep the chart. `#dev` exposes `window.__polka` for tests.
- `chart.py`: auto-charts a song from the stereo mix. `python3 chart.py <song.mp3> <chart.json>` (librosa + numpy).
  1. Track the beats, then smooth them with a local linear fit over +-6 beats. That removes tracker jitter but keeps the song's real tempo drift.
  2. Build a 16th-note grid and take per-band onset strength: low 30-180 Hz (tuba/kick), mid 180-900 Hz (oom-pah stabs), hi 900-4000 Hz (melody).
  3. Each slot goes to the strongest band. Melody splits into MELODY/HIGH by the spectral centroid against the song's median.
  4. Difficulty: Easy is beats only (>= 0.8 s apart), Normal is 8ths, and Hard adds strong 16ths plus two-lane chords on big downbeats.
  5. Global sync: every note shifts by the median gap to the nearest detected attack (-21 ms on this song).
- `chart.json`: the chart output. Easy 156 / Normal 471 / Hard 693 notes, 140.0 BPM, 147.7 s.
- `song.mp3`: the song re-encoded to 96 kbps (1.77 MB, down from 3.5 MB), the size an on-chain inscription would be.

## Sync check (headless)
- Chart notes against detected attacks in the mix: median ~0 ms, and 97-99% within 30 ms.
- A simulated player pressing exactly on chart times: 100/100 perfect in the first 28 s.

## Next (once the feel is confirmed on a phone)
- Stems via Demucs on bigboy if the stereo chart feels mushy (the accordion lands in "other").
- Hold notes, a hand-polished chart pass, more songs.
- The Treechat build: inscribe the song once and load it by ordinal; game-over tip screen (100k / 250k / 1M sats).
