# versus8: the Bioblocks versus dev page, saved for a Treechat cartridge

**What this is:** a frozen snapshot of `games/bioblocks/versus-dev.html` + `sim.js` from branch `versus-v0` @ `d536192`, `sim.js` re-synced to `9a7e58c` (multi-batch garbage fix)
(Danny's V0, Dec 5 2026). It's two boards with garbage, counter/cancel, shared pause and a greedy bot. Bender liked it as a
little game in its own right, so it's parked here to become a **multiplayer HTML ordinal on Treechat**. It joins the 8-bit
cartridge series next to TappyCat 8 (`tappycat8` branch) and Machine Elves 8 (`elves8` branch). It gets **rebranded**
(new name/look, not Bioblocks) and stays **standalone**, outside the DSDA arcade, with no arcade accounts and no prizes.

Nothing here is linked from the hall. `games/bioblocks/versus-dev.html` keeps evolving for the real VERSUS mode;
this copy only changes when we work on the cart.

## Known before reworking
- **Re-sync `sim.js` after the V0 fix lands.** This snapshot has the one-batch-per-lock garbage bug Claude flagged on
  `d536192` (`applyGarbage()` should take up to 8 rows *across* batches). Copy the fixed `sim.js` from `versus-v0` once
  Danny pushes it, and also take whatever attack table Bender tunes.
- The page loads `sim.js` with a `<script src>`. An ordinal must be **one self-contained file**, so a `build.py`
  (same pattern as `lab/tappycat8/build.py`) inlines `sim.js` + `treechat-ordinal.js` and writes the final and `-TEST` builds.

## The multiplayer question (verify before building anything)
An ordinal is immutable HTML. Live 1v1 still needs a relay somewhere, so there are three tiers, cheapest first:

1. **Vs bot (always works).** The dev page already has it. Ship this as the baseline mode, so the cart stays playable
   forever even if every server dies.
2. **Live 1v1 through our relay.** The cart opens a WebSocket to a cart-only room on the V1 `VersusRoom` DO
   (e.g. `wss://api.ds-da.ca/api/versus8/v1`). This is a separate no-account mode: names come from `treechat.users()`,
   it's play-for-fun, and like the TappyCat 8 board anyone could fake it.
   - **Unknown #1:** does Treechat's ordinal viewer let the iframe open a cross-origin WebSocket? TappyCat 8 only talks
     to its own origin (gorillapool), so this has never been tested. **Test it with a throwaway TEST cart that only opens a
     socket and echoes**, before building the real thing.
   - The URL is baked in forever, so version the path and keep it alive. If the socket fails, the cart falls back to tier 1.
3. **Treechat-native relay.** If Treechat (metamitya) has, or wants to add, a messaging/presence hook in
   `treechat-ordinal.js` that carts can use, prefer it over our server: no endpoint to keep alive forever.
   Ask him alongside the pending `viewer().ordinalAddress` / `users()` question.

## Order
1. Danny's V0 fix → re-sync `sim.js` here.
2. Ask metamitya: cross-origin WebSocket allowed in carts? Any Treechat-native messaging for carts?
3. Socket-echo TEST cart to prove it on a real phone in Treechat.
4. Rebrand + 8-bit rework + build.py, after VERSUS V1 (the DO) exists. The cart reuses that relay.
5. TEST cart → play in the DSDA mini arcade group → main cart (same TEST/main split as the other carts).
