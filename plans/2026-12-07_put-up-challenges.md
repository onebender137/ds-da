# Put-Up Challenges: "beat my score, win my sats"

**Decided (Bender, Dec 7):** the next step after bounties and tips is player-funded challenges, done as **put-ups**:
a wallet-linked player puts sats up on their own score, anyone they challenge (or anyone at all, on an open link) tries to beat it **for free**,
and the best challenger who beats the mark takes the prize. If nobody beats it, the creator keeps their sats plus the bragging rights.

Two-sided wagers (both players put money in) are **Phase 3, parked until a lawyer has looked at it.**

Worker design, schema, routes and integrity work: private Worker repo, `dsda-board/docs/putup-design.md` (branch `putup-design`).

## The line we don't cross
- **Challengers never pay to enter.** Only the creator puts money up. That's what keeps this a skill prize and not a bet.
- **DSDA takes nothing.** No fee, no rake, ever.
- **DSDA never holds the prize.** Phase 1: it stays in the creator's wallet until they pay. Phase 2: it's locked in a script DSDA can't spend alone.
- Calling it something else changes nothing. The structure is what matters, so keep the structure clean.

## How it plays (Phase 1)
1. **Create:** CHALLENGE → new **PUT-UP** toggle → pick 1 challenge game (TappyCat, DropBlock, Machine Elves, Pipebombs, Slipstream, Bioblocks), prize (1,000 sats up to the cap), 1–3 tries for challengers, window, invites or open link. Wallet-linked accounts only.
2. **Set the mark:** the creator plays **one** run first. Once it verifies, that score is the mark and the put-up opens.
   If the creator's run fails verification or gets abandoned, the put-up is void and nothing is owed.
3. **Challengers play** their tries. To win they have to **beat** the mark; a tie doesn't count.
4. **Settle:** the best challenger above the mark wins the whole prize.
   - **Beaten:** the creator gets a **PAY UP** card (account dashboard + challenge page): one tap in Fundy, the same send as a tip, with the phone handoff on desktop. The winner gets **COLLECT**, same as tips and bounties.
   - **Unbeaten:** the creator gets an **UNBEATEN** trophy-case entry and badge. No money moves.
5. **Pay on time:** 72h to pay. Unpaid → the challenge and the creator's card show **WELSHED** for good, and no new put-ups until it's paid (paying late leaves a *late* mark).
   The public record is the enforcement in Phase 1. Phase 2 makes it automatic.

## Page / UI work (ds-da side)
- `challenge/new`: PUT-UP toggle, prize field with the SATS/BSV/fiat readout, a 1-game limit when it's on, copy explaining "challengers play free".
- Challenge page: a mark banner (**BEAT 48,210 · WIN 5,000 SATS**) with the creator's pfp, "waiting for the mark" before the creator has played, PAY UP / COLLECT / UNBEATEN / WELSHED end states.
- Player dashboard: PAY UP list, COLLECT list (alongside tips + bounties), trophy case gets UNBEATEN and PUT-UP WON entries. Card stats: PUT-UPS WON / UNBEATEN / WELSHED.
- Arcade hall: an open put-ups row next to the open challenges JOIN list.
- Share card / OG: put-up poster variant ("BEAT ME FOR SATS").
- Controller nav on all of it, like the rest of the challenge pages.
- Notifications: mark set, you've been beaten, PAY UP due, prize waiting to collect.

## Phases
- **P0 (before any prize money depends on it):** the integrity fixes in the Worker doc §4, which also cover bounties. Kill switch `PUTUPS_OFF`.
- **P1 pledge put-ups:** staging with throwaway wallets → real-money round Bender vs Angel137 (1,000 sats, beaten case and unbeaten case) → prod with cap 10,000 sats.
- **P2 locked put-ups (invite-only):** the creator's prize is locked at create with every possible ending pre-signed, so DSDA can only pay an invitee or refund the creator.
  Needs Fundy 1.8.9 (raw-signature prompt + the money bugs) and its own real-money gate. Open links stay pledge-only.
- **P3 two-sided wagers:** only after a lawyer.

## Prerequisites
- Fundy 1.8.9 money bugs, at least stuck-in-sending and phantom internalize (PAY UP is a real send).
- Replay-verified games only. A put-up never runs in trust mode.

## Bender's calls (defaults in brackets)
- Name on screen [PUT-UP] · prize cap [10,000 sats] · review threshold for big prizes [10,000] · time to pay [72h]
- Several challengers beat the mark: winner-take-all [yes] or split
- Optional DSDA "unbeaten bonus" paid from the DSDA wallet [off]

## Questions for the lawyer (Phase 3, or sooner if anything here worries them)
1. Is a put-up (only the creator pays, challengers enter free, best verified score above the mark wins) clear of the Criminal Code gaming and betting sections for DSDA as the platform?
2. Two-sided wagers: does DSDA running the matching, verification and oracle make it "engaged in the business of betting" even with zero rake and no custody?
3. Do the games count as pure skill, given each player gets randomised but replay-verified conditions? Does giving everyone identical seeds change the answer?
4. Phase 2 lock (2-of-2 with pre-signed endings, DSDA can't spend alone): is DSDA "dealing in virtual currency" for FINTRAC purposes?
5. New Brunswick rules on top of the federal ones? Players outside Canada?
