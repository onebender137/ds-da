/* DSDA Arcade service worker — makes the arcade installable (PWA) and
   playable offline. Scope: /games/.
   Strategy:
   - Navigations (HTML): network-first, cache fallback  → fresh after each
     deploy, still works on a dead connection.
   - JSON (leaderboards): network-first, cache fallback → the board stays
     live when online, readable when offline.
   - Static assets (js/css/png/webmanifest): cache-first, then network →
     the 1.2MB vendored three.js + screenshots load instantly after visit 1.
   - Cross-origin (gtag.js, Google Fonts): never touched — plain network. */
// Bump this on any deploy that changes a cache-first asset (js/css/png/mp3).
// Static assets are cache-first, so a returning player keeps serving the old
// copy out of the cache until the version changes — activate() deletes every
// cache whose key isn't this one. v2: the gapless DSDA Radio (radio/radio.js).
// v3: new TappyCat screenshot (v2 six-world overhaul).
// v4: Beaverz pass 4 (particles/look/HP) — bust cache so a stale/corrupt
//     three.module.js entry (e.g. a cached Cloudflare challenge page) is
//     dropped and re-fetched; fixes players stuck on the loading screen.
// v5: Neon Circuit v2 — new cabinet screenshot/og image.
// v6: Poke It cabinet — new screenshot/og art + arcade-social.js learns 'poke-it'.
// v7: player accounts — arcade-social.js loads /games/arcade-account.js (absolute path).
// v9: challenge links use the account handle (fix getAccount call).
// v10: arcade-account.js v4 (purpose-scoped link nonce).
// v11: members post scores through each cabinet's board call under their handle.
// v12: board 429 -> 'slow down' toast (arcade-account.js v6).
// v13: arcade-account.js v7 — same-origin /api/account (3f5cb3b changed the file
//      without a version bump, so cached phones kept calling api.ds-da.ca).
// v15: Dragon Slalom three.js rebuild — new screenshot.png (cache-first) would
//      otherwise stay stale on returning phones.
//      + hub card pill goes dynamic — "🔑 Log In" when signed out, "🎴 Your
//      Card" when signed in (games/index.html inline script, no JS lib change).
//      Both landed on the same version, so the combined deploy bumps to v15.
// v16: Pipebombs cabinet — new screenshot.png (cache-first static).
// v17: member board gate + 429 pending-post queue (arcade-account.js v8,
//      arcade-social.js v11 bumps the injector). Members post a round to the
//      cabinet board only when it beats their personal best for that board;
//      a 429'd post is stashed in localStorage and retried, never dropped.
// v19: champ watch + hall ticker (arcade-social v13)
// v20: chicken cabinet (arcade-social v14)
// v23: Links realism pass (real ball physics, skinned golfer + golfer.glb).
// v24: Hustlers cabinet (8-ball pool, arcade-social v15).
// v28: shared games/gfx.js (AUTO/HIGH/LOW render quality); TappyCat wired first.
// v30: gfx.js v2 — PowerVR/crash guard (DPR pin + paused-3D overlay), loaded in every cabinet.
// v31: per-cabinet badges (arcade-social v21 — 32 new badges, cabinets award the in-the-moment ones).
// v36: arcade-tips v13 — no OPEN IN FUNDY intent link inside Fundy's own browser.
// v45: post-run share bar → top toast pill (arcade-social v25, gamepad v14: Y = challenge, hold Y = share).
// v46: share pill follows the arcade light/dark choice (arcade-social v26).
// v47: gamepad v15 — per-screen keyMenus; Slipstream's finish card is pad-navigable.
// v49: profile hub 1.5 — full-screen console dashboard (account page).
// v50: hub 1.5 polish — pfp fix, vivid hero, rail room, bar fits.
// v51: hub polish 2 — readable tabs (dim art off HOME), challenges layout, pad ring follows tab.
// v52: HOME boards drop-down shows handles, not initials.
// v53: gamepad v18 — profile hint bar retired.
// v54: light-theme board lists readable.
// v55: in-dash radio in the profile system bar.
// v56: radio v12 carries over between pages; challenge pages get the pad + radio (gamepad v19).
// v58: ADD FRIEND shows sent / friends state, no double-sends.
// v60: 🤝 FRIENDS tag on friends' cards.
// v61: Bioblocks challenges live (arcade-challenge v9).
// v62: MESSAGES tab + on-screen keyboard (gamepad v20, arcade-messages v1, osk v1).
// v63: messages — a chat never shows another chat's bubbles.
// v64: 💬 MESSAGE on friends' cards; ◀ BACK on someone's card.
// v65: arcade hall fits landscape phones; pad-picked grid card never clipped.
// v66: 🔔 RECENT notifications card on your own HOME.
// v67: 🏆 TROPHY CASE cards — bounty wins (name, prize, payout txid, NFT icon).
// v68: 🏆 trophy card: NFT art moves left, spans the text block height.
// v69: 🏆 trophy card showpiece: full NFT poster (no crop) + larger type.
// v70: CHECKMATE public launch — hall card + screenshot.png (cache-first), arcade-social v28.
// v71: CHECKMATE gauntlet live — ai.js (new, v2) + ai-worker.js (v2) + versus.js (v2)
//      + arcade-social v29. Cache-first statics, so bump the ?v= on each AND the
//      cache key so a returning player's stale old-page + new-worker mix is dropped.
// v72: legacy checkmate practice board hidden (CHAMP_SKIP) — champ toasts and the
//      hall ticker skip it; the public board is checkmate_gauntlet.
// v77: guide overlay (Phase 4.1) — new games/guide-overlay.js (lazy-loaded),
//      gamepad.js v27 (first Guide press pauses + slides in the panel; 2nd press
//      in 4s = /account/ as before; bioblocks versus = toast only). Bump the
//      cache key so a returning player's stale gamepad.js is dropped.
// v79: guide overlay fixes — no-pause fallback (a running cabinet we can't pause
//      toasts "press again" instead of floating the panel over a live sim),
//      JOIN uses the shared DSDA.challenge.playUrl (popper lands on
//      machine-elves.html), friends show the game LABEL not the key, sendQuick
//      toasts on 429/fail. gamepad.js v28 + guide-overlay.js v2 +
//      challenge-ui.js v2 (lazy-loaded alongside the overlay).
// v96: account page arcade-social.js ref v27 -> v32 (stale since before the
//      badge system; now picks up the MYCO badges). Same-URL cache-first asset,
//      so the cache key moves with it.
// v95: 3D hall phone fix — the info card's baseline + camera fit now clear the
//      measured bottom bar (--hallbar) and the radio dock (was a hardcoded 132px
//      that sat under the pills at 412px), and card tags shrink/truncate to one
//      line on narrow screens so long subtitles can't wrap the card into the bar.
// v94: MYCO MERGE cabinet — new games/myco-merge/ (screenshot + board mirror),
//      arcade-social.js v32 (cabinet name/emoji + two badges) and gamepad.js v38
//      (myco-merge entry). Bump the cache key so returning players get both.
//      (v93 was taken by the countdown cancel-on-hide fix in the same stack.)
// v100: MYCO MERGE challenge eligibility — challenge-ui.js v10 (CABS entry),
//       arcade-challenge.js v10 (EM), arcade-notify.js v7 (GAMES),
//       account/index.html CHAL_ELIGIBLE + new.html picker. Bump so cached
//       phones pick up the shared libs + the myco-merge cabinet card.
// v101: ?api= token-leak fix — bioblocks/versus.js v4 + checkmate/versus.js v3
//       only honour ?api= on dev (tailnet/localhost), not ds-da.ca.
// v102: TappyCat VERSUS RACE release — the race kind goes live (RACE_LIVE on).
//       versus-race.js v20 (DO-seeded same-seed run, score ticks, best-score
//       result, rematch, reconnect, lobby leave). Bump the cache key so
//       returning players pick up the race client.
// v103: TappyCat race GG tips — 💸 100 / 1,000 / 10,000 pills on the race
//       result card open the arcade tip sheet (versus-race.js v22, tappycat
//       now loads arcade-tips.js v17; v17 drops vs/room/api from the phone
//       handoff link, so challenge + account refs bump too).
// v104: daily boards on the leaderboards page (Daily #N tab, loads
//       dailies.js v1), MYCO MERGE "Arcade" default mode, guide overlay shows
//       the hall feed (guide-overlay.js v7, gamepad.js v41 everywhere).
// v105: the hall's phone pill row becomes the dock (solid bottom bar, 5 big
//       slots, Grid + GFX in the record strip, pad keycaps); shoutbox.js v4
//       builds its Shout button as icon + label spans for it.
// v106: the guide overlay's hall section gets a box + Send, so you can post
//       to the hall mid-game (guide-overlay.js v8, gamepad.js v42 everywhere).
// v107: DSDA Radio becomes a round 📻 button that opens a station box (now
//       playing, play/pause, volume, station tiles); the header 📻 opens it on
//       the hub + leaderboards (radio.js v14, nav-radio.js v1, site-bar.js v5,
//       style.css 2.1.0, gamepad.js v43: hold Select = station box).
// v108: sweep fixes — Authorization headers say 'Bearer ' again (were '***',
//       only worked because the Worker's base64 decoder skips junk chars):
//       arcade-notify.js v8, bioblocks/versus.js v6, checkmate/versus.js v5,
//       tappycat/versus-race.js v23 (staging ?api= allowlist by pattern, no
//       account subdomain in public code).
// v109: Neon Circuit pad layout — X = missile, Y = camera, RB = turbo, LB = oil
//       (gamepad.js v44 everywhere).
// v110: Neon Circuit hot-lap boards (neon-circuit-lap0..15) join the shared
//       skip list so they stay off the leaderboards page and champ toasts
//       (arcade-social.js v33 everywhere).
// v111: Neon Circuit pad layout v2 — RT gas, A missile, X turbo, Y camera, B drift,
//       RB oil (gamepad.js v45 everywhere).
// v113: shoutbox champ posts read as board name + lap time (arcade-social v35
//       prettyShout/fmtScore, shoutbox v5, guide-overlay v9 via gamepad v46).
// v114: ⚔ BEAT IT on hall champ posts (arcade-social v36 beatLink, shoutbox v6).
// v115: ⚔ BEAT IT lap-time challenges (lt=1) — Neon Circuit hot laps + TRACK MX Time
//       Trial judged in-cabinet (arcade-social v37, tracks game.js v18).
// v116: arcade-account.js v20 — member gate also blocks a 2nd post of a score already in flight (double board rows).
// v117: Neon Circuit hall card + og image re-shot after the realism overhaul (Backyard Boulevard).
// v118: 137 cabinet — daily numbers (gamepad.js v57: 137 CABS, arcade-social.js
//       v38: 137 name + emoji, hub/hall cards, featured slot, sitemap entry).
// v119: 137 end card — "← Back to DSDA Arcade" link under the Practice/Close
//       row (pad-focusable like the start card's), so a locked daily can't
//       strand you in the cabinet (gamepad.js v57, arcade-social.js v38).
// v120: Links VERSUS — water/OB penalty strokes ride the shot record, so the
//       match scorecard counts them (gamepad.js v57, arcade-social.js v38).
// v121: 137 — Practice is now "Free Play", and its board says so everywhere (shoutbox,
//       ticker, champ toasts, boards); BEAT IT / challenge links open the right mode
//       (gamepad.js v58 in 137, arcade-social.js v39 everywhere).
// v122: every Daily is ONE shot a day (arcade-social.js v40 DSDA.daily.watch/used/locked):
//       Cookie Frog, Chicken, MYCO MERGE, Angry Nerds join Links + 137 (dailies.js v2).
// v123: 👑 Daily Champ — hall hero, reigning-champ streak, dailies sheet (dailies.js v4), card trophy; Angry Nerds Daily board.
// v125: Angry Nerds v3 overhaul — new cabinet screenshot.png.
// v126: Angry Nerds gets a real controller scheme — stick = slingshot (gamepad.js v60 there, 'analog' layouts).
// v127: Angry Nerds cabinet shot retaken, versioned URL (?v=3) so browser/CDN caches can't serve the old one.
// v128: never cache a failed reply (it stuck and killed cabinet menus); new Machine Elves cabinet shot.
// v129: DAILY DONE card — every finished Daily shows its score, place so far and today's checklist
//       (arcade-social.js v41, dailies.js v5).
// v130: DropBlock look v2 (dropblock/look.js) — new cabinet screenshot and share card.
// v131: hall shoutbox reactions (shoutbox.js v7).
// v132: ShatterBlock look v2 (shatterblock/look.js) — new cabinet screenshot and share card.
// v133: Dragon Slalom look overhaul (dragon-slalom/look.js) — new cabinet screenshot.
// v134: hall shoutbox — mouse wheel/drag stay in the room, controller can react (Y) (shoutbox.js v8).
// v135: 3D hall — the mouse wheel lets go of the controller's pick instead of fighting it.
// v136: hall shoutbox — quick replies wrap on desktop, wheel + fade on the phone row (shoutbox.js v9).
// v137: leaderboards page gets the Overall season board; profile points chart: hover/tap readout + 24H/7D/30D.
// v138: BioBlocks look v3 + new sounds (bioblocks/look.js, sfx.js) — new cabinet screenshot and share card.
// v139: BioBlocks phones — radio button clear of the camera cut-out, SHOW BUTTONS chip, touch pad switch on the menu.
// v140: CHECKMATE look + sound overhaul (checkmate/look.js, sfx.js, versus.js v6) — new cabinet screenshot and share card.
// v141: BioBlocks solo pause / screen lock no longer breaks challenge replays.
// v142: logins renew while you play, a logged-out notice, guest Dailies move to your account at log in.
// v143: same code as v142, new URLs (an edge cache kept the old arcade-account.js under ?v=21).
// v144: BUSH RUN cabinet (games/bush-run/), hall card, home tile, featured; gamepad.js v61 + arcade-social.js v44 everywhere.
// v145: dailies.js v7 (BUSH RUN's Daily Trail on the DAILY pill / checklist past any cached v6) + arcade-social.js v45 everywhere.
// v146: PIPE FITTER cabinet (games/pipe-fitter/), hall card, home tile, featured; gamepad.js v62, arcade-social.js v46, dailies.js v8 everywhere.
const CACHE = 'dsda-arcade-v146';
const CORE = [
  './',
  './manifest.webmanifest',
  './three.module.js',
  './icon-192.png',
  './icon-512.png',
  '../style.css?v=2.1.0',
  '../theme.js?v=1'
];

self.addEventListener('install', (e) => {
  // Per-item (not c.addAll): one failed entry shouldn't zero the whole
  // precache. Offline on first visit is fine — we keep going.
  e.waitUntil(
    caches.open(CACHE)
      .then(async (c) => {
        for (const u of CORE) {
          try { await c.add(u); } catch (err) { /* skip this entry */ }
        }
      })
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;      // same origin only

  const isNav = req.mode === 'navigation';
  const isJson = url.pathname.endsWith('.json');
  const isStatic = /\.(js|css|png|webmanifest|ico|svg|woff2?|ogg|mp3)$/i.test(url.pathname);

  if (isNav || isJson) {
    // network-first with cache fallback (fresh code + live board when online)
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || Response.error()))
    );
  } else if (isStatic) {
    // cache-first (immutable per URL — cache-busting query params make new URLs)
    e.respondWith(
      caches.match(req).then((hit) =>
        (hit && hit.ok) ? hit :
        fetch(req).then((res) => {
          // only keep good replies: a stored 404/503 would be served forever, and one bad
          // game module leaves that cabinet's menu showing but dead until the next CACHE bump
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
      )
    );
  }
  // everything else (fonts, gtag): default network handling
});
