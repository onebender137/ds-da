# Profile Hub 1.5 — full-screen console dashboard (PS5 / Xbox feel, DSDA skin)

**Why:** Phase 1 works (tabs, pad nav, hint bar), but it still lives inside the old centred "YOUR CARD" box. On the Claw
and on desktop the page is a small card floating in black space, and the tab row clips at the right edge (WALLET pill
cut off). The player-card look is played out. Now that the arcade has full controller support, `/account/` should feel
like turning on a console: edge-to-edge, big art, big type, the focused game taking over the screen.

Same page, same data, same pad behaviour from Phase 1. **This is a layout + styling pass, not a rewrite.**
Keep every `#c-*` section working. The Phase 2/3 friends + messages work slots into the tabs unchanged.

Branch: `profile-hub-1.5` off main. Previews on the dev host, merges on Bender's go.

---

## 1. Kill the card frame

- Remove the "YOUR CARD" label, the rounded gold card border, and the centred max-width container.
- The page becomes **100vw × 100vh** with no outer margin. Content sits on a 64px-ish safe inset (`clamp(16px, 3.5vw, 72px)`).
- Remove the "← Back to Arcade" button under the card. B does that on a pad. For mouse/touch, add a `◀ ARCADE` item at the far left of the top bar.
- Sizing is **10-foot UI**: everything scales with the viewport (`clamp()` on font sizes and tile sizes).
  The Claw is 8" at 1920×1200, so body text ≥ 18px there and tile titles ≥ 22px.

## 2. Layout

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ◀ ARCADE   HOME  PROFILE  FRIENDS  MESSAGES  CHALLENGES  TROPHIES  WALLET     │ ← system bar (fixed, 72px)
│                                          📻 Polkahole FM   💬2 🔔1  [pfp] bender ●  1:48 AM ⚙ │
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│   HERO: focused game's screenshot.png, full-bleed behind everything          │
│   (dark gradient left→right + bottom so text reads; NO backdrop blur)        │
│                                                                              │
│   SLIPSTREAM                         ← big game title (display font, ~64px)  │
│   Your best 526,616 · #1 on the board · played 2h ago                        │
│   [ ▶ PLAY ]  [ 🏆 BOARDS ]  [ 🎯 CHALLENGE ]   ← action row for the focused game │
│                                                                              │
│  ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐ →            │ ← game tile rail
│  │ art  │ │ART++ │ │ art  │ │ art  │ │ art  │ │ art  │ │ ALL  │              │   (focused tile bigger)
│  └──────┘ └──────┘ └──────┘ └──────┘ └──────┘ └──────┘ └──────┘              │
│                                                                              │
│  ░░ synthwave grid horizon fading in from the bottom edge ░░                 │
├──────────────────────────────────────────────────────────────────────────────┤
│  ⚡ 335 SEASON PTS   🔥 9-DAY STREAK   🏅 31/48 BADGES   🎮 546 PLAYS   ★ LEGENDARY │ ← stat strip
└──────────────────────────────────────────────────────────────────────────────┘
                     Ⓐ Select  Ⓑ Back  ☰ Settings  L/R Tab                      ← hint bar (unchanged)
```

### System bar (always visible, every tab)
- **Left:** `◀ ARCADE` (mouse/touch only), then the tabs as plain uppercase text, PS5 style. The active tab is white with
  a 3px gold underline glow; inactive tabs are dim. No pill buttons. Fixes the clipping: if the tabs don't fit, the row
  scrolls horizontally with the active tab kept in view.
- **Right:** DSDA Radio now-playing chip (reuse radio/radio.js; A opens the station picker); 💬 / 🔔 counts (hidden at 0);
  pfp + handle + ● online; a **clock** (local time, `h:mm A`, like a console); ⚙ = settings sheet (same as START).

### HOME tab = the games launcher (PS5 home screen)
- **Tile rail:** "Jump back in" becomes a horizontal rail of 16:9 tiles using each cabinet's `games/<id>/screenshot.png`
  (every cabinet has one). Order = recently played, then the rest of the arcade. The last tile is "ALL GAMES" → `/games/`.
- **Focus = takeover:** when a tile gets focus (pad, hover or tap):
  - it scales to ~1.15× with a gold/cyan glow ring and its name under it
  - the **hero background crossfades** (300ms) to that game's screenshot
  - the hero text updates: title, your best, your rank on that board, last played
- **Action row** under the hero text is for the focused game:
  - ▶ PLAY opens the cabinet
  - 🏆 BOARDS opens the existing live-leaderboard drop-down for that game
  - 🎯 CHALLENGE opens the challenge create page prefilled with the game, if it's challenge-eligible; otherwise hide the button
- **Pad flow:** D-pad ←/→ moves along the rail, ↑ jumps to the action row, ↓ returns to the rail. A on a tile = PLAY.
  X = CHALLENGE, Y = BOARDS (put both in the `data-pad-x/y` hint attributes).
- When nothing is focused yet (first paint), the hero shows the **player's own banner art** with "Welcome back, bender".
- The data is already on the page from `#c-recent-games` / `#c-top-games` plus the board fetches. No new API.

### PROFILE tab (new — the old card's identity part lives here)
- Full-width: the player's banner art as a wide header (~35vh) with the pfp large over its bottom-left edge (PS5 profile
  style), handle, ✓ verified, tier badge (LEGENDARY), the short address, rename/edit pencils (owner only).
- Below: the stat tiles (cabinets, games played, top score, total score, daily streak, badges), season points bar, the
  activity chart (`#c-chart-box`) and the global rank line. Same data, laid out wide in a 3–4 column grid.
- Viewer mode (someone else's card): their PROFILE is the default tab. The action row ADD FRIEND · MESSAGE · CHALLENGE ME · 💸 TIP
  sits under their name.

### Other tabs
- **CHALLENGES / TROPHIES / WALLET / FRIENDS / MESSAGES** keep their current content but go full-width: big tiles in a
  responsive grid (`repeat(auto-fill, minmax(clamp(220px, 18vw, 340px), 1fr))`). No content inside a narrow column.
- **WALLET:** the three SATS ON-CHAIN numbers become big hero numbers (~56px) across the top, with the BSV/sats/fiat
  toggle top-right, and the tips/bounty sections below.
- **TROPHIES:** badges as a big icon grid. Locked ones are dimmed silhouettes, and focusing one shows its description
  in a detail panel on the right (PS5 trophy list feel). The trophy case (1Sat trophies) goes on top when present.

### Stat strip (bottom, HOME only)
- One line of the headline stats as compact chips. Focusable, and A jumps to the PROFILE tab.

## 3. The DSDA touch (what makes it ours, not a PS5 clone)
- **Synthwave horizon:** a CSS perspective grid (magenta/cyan lines) fading up from the bottom of the hero, slowly
  scrolling toward the viewer (CSS animation, `prefers-reduced-motion` = static).
- **Subtle CRT scanlines** over the hero art only (a repeating-linear-gradient at ~4% opacity), never over text panels.
- **Palette:** the arcade's existing gold (`#ffd54a`) + cyan (`#00e5ff`) + neon green (`#6cffb2`) on near-black.
  Light theme keeps working: a light glass-free version with dark text and the hero gradient flipped to white.
- **Display font** for game titles and the handle: whatever the arcade hall uses for its big titles (keep it consistent with the hall).
- **Boot sting (first load per session only):** 600ms DSDA logo glow + short chime (from `games/sfx/`, respects the
  SFX toggle, which is off by default; the visual sting still plays). Skipped on return visits in the same session via sessionStorage.
- **Radio in the bar:** the arcade already has DSDA Radio everywhere; putting now-playing in the system bar is the
  most "console OS" touch we have.

## 4. Rules / don'ts
- **No `backdrop-filter` blur anywhere.** Bender dropped glass panels on Nov 29 because they blurred text. Use solid/gradient
  darkening over the art instead.
- Hero art is decoration, so text never sits on raw art without a gradient under it (contrast ≥ 4.5:1).
- Performance: one `<img>` per hero layer (two for the crossfade), tiles lazy-load (`loading="lazy"`), no three.js on
  this page. It has to stay smooth in Fundy's browser on a mid phone.
- **Mobile (≤ 700px wide):** the system bar collapses to tabs on a scrolling row plus pfp and ⚙. The hero is 40vh, the
  rail swipes, the action row is full-width buttons, and the clock and radio chip hide. Touch still works everywhere.
- Keep all Phase 1 pad behaviour: LB/RB tabs, LT/RT scroll, START settings, B closes sheets then leaves, per-tab
  focus memory, hint bar, rumble, glyph detection.
- `gamepad.js` page mode should only need the rail ↑/↓ behaviour, and the existing `moveFocus()` spatial nav probably
  handles it already. Don't add a second nav routine.

## 5. Acceptance (Bender's checks)
- Claw (1920×1200, pad):
  - the page fills the screen edge to edge
  - Guide from a cabinet → HOME with the hero showing the first rail tile's art
  - ←/→ along the rail crossfades the hero
  - A launches the game
  - LB/RB walks every tab and nothing clips
- Desktop 1920×1080 with a mouse: hover drives the hero the same way, and ◀ ARCADE works.
- Pixel 9 in Fundy: usable one-handed, smooth scrolling, no layout overflow sideways.
- Someone else's profile: opens on PROFILE with the action row.
- Light theme on all of the above.
- Rollback = revert the merge commit.
