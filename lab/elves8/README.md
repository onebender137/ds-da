# Machine Elves 8: an 8-bit Machine Elves for Treechat (HTML ordinal)

The second 8-bit cartridge, after TappyCat 8 (`lab/tappycat8`). It's standalone: no DSDA accounts or servers.
It's one file of about 71 KB, minted as a 1Sat ordinal and played inside Treechat. There are no tips and no prizes.

## The game
The rules are the ds-da.ca cabinet's (`games/popper/sim.js`), redrawn in pixels.
- The field is the same 11-column staggered lattice, 15 rows deep.
- Aim the gnome's wand and fire. Link 3+ same-colour blossoms to pop them (10 each).
- Blossoms cut off from the ceiling fall (2 each).
- Bonuses: 4 = +50, 5+ = +150, 10+ = +500 MEGA BLOOM.
- DOUBLE PUNCH: 5+ fall → 1.5 s later, +15 per fallen blossom.
- A new row pushes in every 3 shots. Walls bounce.
- Clear the garden for `300 + 150 × level`. A blossom stuck past row 14 has hit the roots, and the game ends.
- Colours: 5, and 6 from level 3. Rows: `6 + floor((level-1)/3)`, max 10.
- One kindness over the cabinet: the next blossom is always a colour still on the board.
- Each colour carries its own rune, so the Game Boy / CGA / Virtual Red palettes stay playable.

Realms (by level), which also set the score-card tier:

| Levels | Realm | Card tier |
|---|---|---|
| 1–2 | Twilight Grove | BRONZE |
| 3–4 | Mushroom Hollow | SILVER |
| 5–6 | Crystal Caves | GOLD |
| 7+ | THE MACHINE | COSMIC |

Controls:
- Touch: drag sideways to aim, and **tap to fire**. Lifting after a drag never fires, so you can swipe, lift and swipe again to ratchet the wand across. Aiming is relative, and the gain follows drag speed: a slow creep is precise (0.04°/px) and a quick swipe swings far (up to 0.3°/px). A tap (under 280 ms and 10 px) fires at the aim from before the tap. A second finger tapping while the first holds the aim fires too. The title hint reads DRAG TO AIM, TAP TO FIRE on touch screens.
- Mouse: hover for the rough aim. Hold the button to fine-tune the same way as touch, and let go to fire. The wheel nudges 0.5° a notch.
- Keys: ←/→ to aim, Space to fire, M to mute. A tap nudges about 0.2°, and holding ramps up to full swing speed in about 0.6 s.
- Cabinet: hold the left or right half of the joystick to swing the wand, the FIRE button fires, and tapping the marquee changes the palette.

HUD: the right panel shows your BEST and, under the gold crown, the board's #1 (name + score). Once your live score passes #1, the spot flashes YOU! with your score.

Music: "Elf Hop", an original A-minor folk-dance chiptune on four Game Boy-style channels: a 25% pulse lead, 12.5% pulse oom-PAH stabs, a triangle bass, and noise drums. It loops two 8-bar halves. Each realm raises the key and the tempo. Mushroom Hollow adds a snare, Crystal Caves adds 16th hats, and THE MACHINE adds a high echo on the lead. M mutes it with the SFX.

## On-chain board
It works exactly like TappyCat 8; see `lab/tappycat8/README.md`.
- **Posting:** each new personal best is a 96×64 PNG score card, inscribed to the player's Treechat address. It uses `viewer().ordinalAddress` when Treechat provides it, else `paymentAddress`.
- **Tags:** MAP `app=elves8 type=score|score-test score ms shots level tier name v=1`.
- **Reading:** GorillaPool search on `{"map":{"app":"elves8","type":…}}`. Names come from `treechat.users()`.
- **Plausibility:** `score <= 300 × seconds + 3000`.

## Build
`python3 build.py index.html <treechat-ordinal.js or a built file that inlines it> <outdir>` writes:
- `elves8.html` (final)
- `elves8-TEST.html` (marquee **ELVES8 TEST**, cards tagged `score-test`, so the final board starts clean)

Verified with the real treechat-ordinal 1.0.0 inside the fake Treechat host:
getContext → getUsers → getViewer → createAction. The card script decodes, and its MAP tags are right.
