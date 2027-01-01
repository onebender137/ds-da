/* DSDA Arcade — social layer (games/arcade-social.js)
   One drop-in for every cabinet: <script src="../arcade-social.js?v=31"></script>
   Zero per-game wiring needed for the basics, because it listens to the
   gtag('event','game_start'|'game_over',…) calls every cabinet already makes:

   - PASSPORT  arcade-wide badges + per-cabinet plays/bests in localStorage
               ('dsda-passport'), shown on the arcade page.
   - SHARE     after a game_over with a final_score, a bar offers
               "Share score" (native share sheet / clipboard) and
               "Challenge a friend" (link with your score baked in).
   - CHALLENGE ?vs=INI-SCORE on any cabinet URL shows a "beat this" card and
               calls the result at game over.
   - ANALYTICS adds duration_s + a play counter to every game_over event.
   - DAILY     DSDA.daily helpers (day key in the arcade's own time zone,
               seeded RNG, streaks) for cabinets that opt in (Cookie Frog).

   Cabinets can also call DSDA.share(...), DSDA.badge(id) and DSDA.daily.*
   directly. Everything is wrapped in try/catch: a broken social layer must
   never take a cabinet down with it. */
(function () {
  'use strict';
  if (window.DSDA && window.DSDA.__social) return;

  var TZ = 'America/Moncton';
  var DAY0 = Date.UTC(2026, 10, 18); // Daily #1 = Nov 18 2026
  var KEY = 'dsda-passport';
  var INITS_KEY = 'dsda-initials';

  var CABINETS = {
    'dropblock': 'DropBlock', 'shatterblock': 'ShatterBlock', 'popper': 'Machine Elves',
    'slipstream': 'Slipstream', 'stunts': 'STUNTS', 'blockcrush': 'BlockCrush',
    'plumber-bob': 'Plumber Bob', 'dragon-slalom': 'Dragon Slalom', 'tappycat': 'TappyCat',
    'angry-nerds': 'Angry Nerds', 'neon-circuit': 'Neon Circuit', 'cookie-frog': 'Cookie Frog',
    'beaverz': 'Beaverz', 'poke-it': 'Poke It', 'pipebombs': 'Pipebombs', 'chicken': 'Chicken', 'links': 'Links', 'hustlers': 'Hustlers', 'bioblocks': 'Bioblocks', 'checkmate': 'Checkmate', 'myco-merge': 'MYCO MERGE', 'tracks': 'TRACK MX', '137': '137', 'bush-run': 'BUSH RUN', 'pipe-fitter': 'PIPE FITTER'
  };
  var EMOJI = {
    'dropblock': '🧱', 'shatterblock': '💥', 'popper': '🍄', 'slipstream': '🏎️', 'stunts': '🚲',
    'blockcrush': '🍬', 'plumber-bob': '🪠', 'dragon-slalom': '🐉', 'tappycat': '🐱',
    'angry-nerds': '🤓', 'neon-circuit': '🏁', 'cookie-frog': '🐸', 'beaverz': '🦫', 'poke-it': '🎈',
    'pipebombs': '💣', 'chicken': '🐔', 'links': '⛳', 'hustlers': '🎱', 'bioblocks': '🧪', 'checkmate': '♞', 'myco-merge': '🫙', 'tracks': '🏍️', '137': '⚛️', 'bush-run': '🌲', 'pipe-fitter': '🔧'
  };

  /* ---- cabinet id helpers (SHARED: Guide overlay JOIN + account frJoin) ----
     A board/game id may carry a mode suffix (checkmate_gauntlet, popper_master).
     base = the part before the first '_'; mode = the part after. These are the
     ONE source of truth for "where does this cabinet live" + "what do we call it",
     so the Guide overlay, the account card, and the /challenge pages all agree. */
  function cabBase(id) { id = String(id || ''); var i = id.indexOf('_'); return i < 0 ? id : id.slice(0, i); }
  function cabMode(id) { id = String(id || ''); var i = id.indexOf('_'); return i < 0 ? '' : id.slice(i + 1); }
  // Cabinet URL. popper's page is machine-elves.html; everything else is /games/<base>/.
  function playUrl(id) {
    var base = cabBase(id);
    if (base === 'popper') return '/games/popper/machine-elves.html';
    return '/games/' + encodeURIComponent(base) + '/';
  }
  // Label = emoji + name (+ ' · Mode' when the id has a mode suffix).
  function gameLabel(id) {
    var base = cabBase(id), mode = cabMode(id);
    var label = (EMOJI[base] ? EMOJI[base] + ' ' : '') + (CABINETS[base] || base);
    if (mode) label += ' · ' + mode.charAt(0).toUpperCase() + mode.slice(1);
    return label;
  }

  /* ---------------- badges ---------------- */
  var N_CABS = Object.keys(CABINETS).length;
  var BADGES = [
    { id: 'first-coin', icon: '🪙', name: 'First Coin', desc: 'Play any cabinet' },
    { id: 'tourist', icon: '🧭', name: 'Tourist', desc: 'Play 3 different cabinets' },
    { id: 'regular', icon: '🎟️', name: 'Regular', desc: 'Play 7 different cabinets' },
    { id: 'all-cabinets', icon: '👑', name: 'Arcade Royalty', desc: 'Play every cabinet in the arcade' },
    { id: 'marathon', icon: '🏃', name: 'Marathon', desc: '25 games played' },
    { id: 'century', icon: '💯', name: 'Century', desc: '100 games played' },
    { id: 'deep-diver', icon: '🤿', name: 'Deep Diver', desc: 'Reach level 5 in any cabinet' },
    { id: 'night-owl', icon: '🦉', name: 'Night Owl', desc: 'Finish a game between 2 and 5 AM' },
    { id: 'loudmouth', icon: '📣', name: 'Loudmouth', desc: 'Share a score' },
    { id: 'gauntlet', icon: '🧤', name: 'Gauntlet Thrown', desc: 'Send a challenge link' },
    { id: 'giant-slayer', icon: '🗡️', name: 'Giant Slayer', desc: 'Beat a friend\'s challenge score' },
    { id: 'daily-1', icon: '📅', name: 'Daily Dipper', desc: 'Finish a Daily challenge' },
    { id: 'streak-3', icon: '🔥', name: 'On Fire', desc: '3-day Daily streak' },
    { id: 'streak-7', icon: '☄️', name: 'Week Warrior', desc: '7-day Daily streak' },
    { id: 'frog-frost', icon: '❄️', name: 'Thin Ice', desc: 'Cookie Frog: reach Frost Pond (level 4)', cab: 'cookie-frog' },
    { id: 'frog-marsh', icon: '🐸', name: 'Marsh King', desc: 'Cookie Frog: reach Amber Marsh (level 6)', cab: 'cookie-frog' },
    /* Per-cabinet badges (cab = cabinet id). Score/level ones fire from the
       cabinet's game_over params in onOver(); the moment ones ("in one shot",
       "in a row") are called by the cabinet itself via DSDA.badge(id). */
    { id: 'dropblock-5k', icon: '📚', name: 'Top Shelf', desc: 'DropBlock: score 5,000', cab: 'dropblock' },
    { id: 'dropblock-chain', icon: '⛓️', name: 'Chain Reaction', desc: 'DropBlock: set off a 4-chain', cab: 'dropblock' },
    { id: 'shatter-wall', icon: '🚪', name: 'Through the Wall', desc: 'ShatterBlock: reach level 11', cab: 'shatterblock' },
    { id: 'shatter-all', icon: '💎', name: 'Shattered', desc: 'ShatterBlock: clear all 20 levels', cab: 'shatterblock' },
    { id: 'elves-master', icon: '✨', name: 'Master Spark', desc: 'Machine Elves: burst 5+ in one shot', cab: 'popper' },
    { id: 'elves-phenom', icon: '🌌', name: 'Phenomenal', desc: 'Machine Elves: burst 10+ in one shot', cab: 'popper' },
    { id: 'slip-fast', icon: '⏱️', name: 'Fast Lane', desc: 'Slipstream: score 515,000 in Normal', cab: 'slipstream' },
    { id: 'slip-clean', icon: '🧼', name: 'Clean Run', desc: 'Slipstream: finish a Normal race without hitting anything', cab: 'slipstream' },
    { id: 'stunts-triple', icon: '🎯', name: 'Triple Threat', desc: 'STUNTS: land all 3 runs clean', cab: 'stunts' },
    { id: 'stunts-mctwist', icon: '🌀', name: 'McTwist', desc: 'STUNTS: land a MCTwist clean', cab: 'stunts' },
    { id: 'crush-fever', icon: '🌡️', name: 'Fever Pitch', desc: 'BlockCrush: trigger FEVER ×2', cab: 'blockcrush' },
    { id: 'crush-150k', icon: '🍭', name: 'Sugar Rush', desc: 'BlockCrush: score 150,000', cab: 'blockcrush' },
    { id: 'bob-redseal', icon: '🔴', name: 'Red Seal', desc: 'Plumber Bob: score 800', cab: 'plumber-bob' },
    { id: 'bob-perfect', icon: '🪠', name: 'Perfect Plunge', desc: 'Plumber Bob: land all 10 plungers on the board', cab: 'plumber-bob' },
    { id: 'dragon-4k', icon: '⛷️', name: 'Slalom Pro', desc: 'Dragon Slalom: score 4,000', cab: 'dragon-slalom' },
    { id: 'dragon-combo', icon: '🐉', name: 'Dragon Combo', desc: 'Dragon Slalom: 10 rings in a row', cab: 'dragon-slalom' },
    { id: 'tappy-100', icon: '🐾', name: 'Nine Lives', desc: 'TappyCat: score 100', cab: 'tappycat' },
    { id: 'tappy-150', icon: '😼', name: 'Purrfect', desc: 'TappyCat: score 150', cab: 'tappycat' },
    { id: 'nerds-daily', icon: '🗓️', name: 'Daily Nerd', desc: 'Angry Nerds: win a Daily', cab: 'angry-nerds' },
    { id: 'nerds-campaign', icon: '🎓', name: 'Campaign Hero', desc: 'Angry Nerds: win campaign level 10', cab: 'angry-nerds' },
    { id: 'neon-podium', icon: '🥈', name: 'Podium', desc: 'Neon Circuit: finish top 3', cab: 'neon-circuit' },
    { id: 'neon-win', icon: '🏁', name: 'Checkered Flag', desc: 'Neon Circuit: win a race', cab: 'neon-circuit' },
    { id: 'poke-40k', icon: '🎈', name: 'Pop Star', desc: 'Poke It: score 40,000', cab: 'poke-it' },
    { id: 'poke-combo', icon: '🎪', name: 'Combo King', desc: 'Poke It: max out the ×8 combo', cab: 'poke-it' },
    { id: 'pipe-clear', icon: '💣', name: 'All Clear', desc: 'Pipebombs: clear every sector', cab: 'pipebombs' },
    { id: 'pipe-8k', icon: '🧨', name: 'Demo Expert', desc: 'Pipebombs: score 8,000', cab: 'pipebombs' },
    { id: 'chicken-2k', icon: '🐔', name: 'Crossed Up', desc: 'Chicken: score 2,000', cab: 'chicken' },
    { id: 'chicken-row100', icon: '🛣️', name: 'Long Road', desc: 'Chicken: reach row 100 on the road', cab: 'chicken' },
    { id: 'links-under', icon: '⛳', name: 'Under Par', desc: 'Links: finish a course under par', cab: 'links' },
    { id: 'links-pro', icon: '🏌️', name: 'Pro Tour', desc: 'Links: finish a top-difficulty course', cab: 'links' },
    { id: 'hustlers-shark', icon: '🦈', name: 'Shark Bait', desc: 'Hustlers: beat the Shark', cab: 'hustlers' },
    { id: 'hustlers-runout', icon: '🎱', name: 'Run the Table', desc: 'Hustlers: break and run', cab: 'hustlers' },
    { id: 'myco-toadstool', icon: '🍄', name: 'Great Toadstool', desc: 'MYCO MERGE: grow the Great Toadstool', cab: 'myco-merge' },
    { id: 'myco-15k', icon: '🫙', name: 'Full Jar', desc: 'MYCO MERGE: score 15,000', cab: 'myco-merge' },
    { id: 'checkmate-first-win', icon: '♟️', name: 'First Win', desc: 'Checkmate: beat the AI on any difficulty (practice or gauntlet)', cab: 'checkmate' },
    { id: 'checkmate-grandmaster', icon: '♛', name: 'Grandmaster', desc: 'Checkmate: beat Master (practice Master or gauntlet stage 3+)', cab: 'checkmate' },
    { id: 'checkmate-mate', icon: '💀', name: 'Checkmate', desc: 'Checkmate: win an online match by mate', cab: 'checkmate' }
  ];
  var BADGE_BY_ID = {};
  BADGES.forEach(function (b) { BADGE_BY_ID[b.id] = b; });

  /* Data-only mode: pages outside the arcade (the player card at /account/)
     set window.DSDA_SOCIAL_DATA_ONLY = true before loading this file to get the
     cabinet names, emoji and badge list from this single source, with none of
     the hooks below (no gtag wrapping, champ polling, toasts or share bar). */
  if (window.DSDA_SOCIAL_DATA_ONLY) {
    window.DSDA = Object.assign(window.DSDA || {}, { CABINETS: CABINETS, EMOJI: EMOJI, BADGES: BADGES, playUrl: playUrl, gameLabel: gameLabel, cabBase: cabBase, cabMode: cabMode });
    return;
  }

  /* ---------------- storage ---------------- */
  function load() {
    var p = null;
    try { p = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
    if (!p || typeof p !== 'object') p = {};
    p.games = p.games || {};
    p.badges = p.badges || {};
    p.daily = p.daily || { days: {}, streak: 0, last: '' };
    p.plays = p.plays || 0;
    return p;
  }
  function save(p) { try { localStorage.setItem(KEY, JSON.stringify(p)); window.dispatchEvent(new CustomEvent('DSDA:passport-saved', { detail: p })); } catch (e) {} }
  function inits() {
    try { return (localStorage.getItem(INITS_KEY) || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3); }
    catch (e) { return ''; }
  }

  /* ---------------- time / daily ---------------- */
  function dayKey(d) {
    d = d || new Date();
    try {
      var parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
      var o = {}; parts.forEach(function (x) { o[x.type] = x.value; });
      return o.year + o.month + o.day;
    } catch (e) {
      var u = new Date(d.getTime() - 4 * 3600e3);
      return u.toISOString().slice(0, 10).replace(/-/g, '');
    }
  }
  function keyToUTC(k) { return Date.UTC(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8)); }
  function dayNumber(k) { return Math.round((keyToUTC(k || dayKey()) - DAY0) / 864e5) + 1; }
  function prevKey(k) { var t = new Date(keyToUTC(k) - 864e5); return t.toISOString().slice(0, 10).replace(/-/g, ''); }
  function hashStr(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) {
    var a = typeof seed === 'number' ? seed >>> 0 : hashStr(String(seed));
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function msToNextDay() {
    // walk forward in 5-minute steps until the arcade day flips (cheap + DST-proof)
    var now = Date.now(), k = dayKey(new Date(now)), t = now;
    for (var i = 0; i < 400; i++) { t += 300e3; if (dayKey(new Date(t)) !== k) return t - now; }
    return 864e5;
  }

  /* ---------------- UI ---------------- */
  var css = '' +
    '.dsda-x-toasts{position:fixed;left:50%;top:calc(12px + env(safe-area-inset-top));transform:translateX(-50%);z-index:2147483000;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none;width:min(92vw,420px)}' +
    '.dsda-x-toast{font:700 13px/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.04em;color:#1d1200;background:linear-gradient(90deg,#ffd54a,#ffb02e);border-radius:14px;padding:10px 14px;box-shadow:0 8px 28px rgba(0,0,0,.45),0 0 22px rgba(255,200,60,.35);display:flex;gap:10px;align-items:center;opacity:0;transform:translateY(-10px);transition:opacity .3s,transform .3s;pointer-events:auto}' +
    '.dsda-x-toast.on{opacity:1;transform:none}.dsda-x-toast .i{font-size:22px}.dsda-x-toast small{display:block;font-weight:600;opacity:.75;letter-spacing:.02em}' +
    '.dsda-x-toast.cool{color:#e9fff6;background:linear-gradient(90deg,#123d33,#0d2b3d);border:1px solid rgba(108,255,178,.45);box-shadow:0 8px 28px rgba(0,0,0,.5),0 0 18px rgba(108,255,178,.2)}' +
    // post-run share/challenge: a slim pill in the top toast lane, never over the game-over menu
    '.dsda-x-bar{position:relative;display:flex;align-items:center;gap:9px;width:100%;box-sizing:border-box;padding:7px 7px 9px 12px;border-radius:999px;background:rgba(8,14,20,.94);border:1px solid rgba(255,213,74,.45);box-shadow:0 8px 26px rgba(0,0,0,.5),0 0 18px rgba(255,200,60,.18);color:#fff;font:700 13px/1.25 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.03em;opacity:0;transform:translateY(-12px);transition:opacity .25s,transform .3s cubic-bezier(.2,.9,.3,1.2),box-shadow .2s;pointer-events:none;overflow:hidden}' +
    '.dsda-x-bar.on{opacity:1;transform:none;pointer-events:auto}' +
    '.dsda-x-bar .i{font-size:20px;flex:none}' +
    '.dsda-x-bar .m{flex:1;min-width:0}.dsda-x-bar .m b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.dsda-x-bar .m small{display:block;font-weight:600;font-size:11px;color:#9fb3ad;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.dsda-x-bar .k{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;font:800 10px/1 system-ui,sans-serif;color:#1d1200;background:#ffd54a;vertical-align:-3px;margin:0 2px}' +
    '.dsda-x-bar .k.ps{background:#2fd6a0;color:#04201a}' +
    '.dsda-x-bar button{flex:none;font:800 12px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.05em;border:0;border-radius:999px;padding:9px 11px;cursor:pointer;white-space:nowrap;touch-action:manipulation}' +
    '.dsda-x-bar .c{color:#1d1200;background:linear-gradient(90deg,#ffd54a,#ffb02e)}' +
    '.dsda-x-bar .s{color:#e9fff6;background:#173a30;border:1px solid rgba(108,255,178,.45);padding:8px 10px}' +
    '.dsda-x-bar .t{position:absolute;left:16px;right:16px;bottom:2px;height:2px;border-radius:2px;pointer-events:none;background:linear-gradient(90deg,#ffd54a,#6cffb2);transform-origin:left center;opacity:.8}' +
    '.dsda-x-bar.hold{box-shadow:0 8px 26px rgba(0,0,0,.5),0 0 0 2px #6cffb2,0 0 22px rgba(108,255,178,.5)}' +
    '.dsda-x-bar.hit{box-shadow:0 8px 26px rgba(0,0,0,.5),0 0 0 2px #ffd54a,0 0 26px rgba(255,213,74,.7)}' +
    // light theme (the arcade's ☀️/🌙 choice, localStorage 'dsda-theme')
    '.dsda-x-bar.lt{color:#1a2430;background:linear-gradient(120deg,rgba(8,145,178,.10),rgba(255,255,255,0) 45%,rgba(219,39,119,.08)),#fff;border-color:rgba(154,123,26,.5);box-shadow:0 8px 26px rgba(0,0,0,.22)}' +
    '.dsda-x-bar.lt .m small{color:#5f6d78}.dsda-x-bar.lt .s{color:#0b5a40;background:#e6fbf2;border-color:rgba(16,150,100,.45)}' +
    '.dsda-x-bar.lt .t{background:linear-gradient(90deg,#c99a12,#10a070)}' +
    '@keyframes dsdaBarFuse{from{transform:scaleX(1)}to{transform:scaleX(0)}}' +
    '@media (max-width:380px){.dsda-x-bar .s{display:none}}' +
    '.dsda-x-toast.champ{pointer-events:none;font-size:12px;padding:7px 13px;border-radius:999px;gap:8px;max-width:100%;color:#1d1200;background:linear-gradient(90deg,#ffe27a,#ffb02e);box-shadow:0 6px 20px rgba(0,0,0,.4),0 0 18px rgba(255,200,60,.35)}' +
    '.dsda-x-toast.champ .i{font-size:17px}.dsda-x-toast.champ small{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    // DAILY DONE card: score, place so far, today's checklist as pips
    '.dsda-x-day{position:relative;width:100%;box-sizing:border-box;overflow:hidden;border-radius:16px;padding:12px 14px 13px;color:#fafaf8;background:linear-gradient(135deg,#14233c,#0a1322 60%,#1c1430);border:1px solid rgba(255,213,74,.6);box-shadow:0 12px 36px rgba(0,0,0,.6),0 0 26px rgba(255,200,60,.28);font:600 12px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;opacity:0;transform:translateY(-26px) scale(.94);transition:opacity .25s,transform .45s cubic-bezier(.2,1.3,.4,1);pointer-events:none;cursor:pointer}' +
    '.dsda-x-day.on{opacity:1;transform:none;pointer-events:auto}' +
    '.dsda-x-day:after{content:"";position:absolute;top:-20%;bottom:-20%;left:0;width:34%;background:linear-gradient(100deg,transparent,rgba(255,255,255,.22),transparent);transform:translateX(-140%) skewX(-14deg);pointer-events:none}' +
    '.dsda-x-day.on:after{animation:dsdaDaySheen 1s .35s ease-out}' +
    '@keyframes dsdaDaySheen{to{transform:translateX(420%) skewX(-14deg)}}' +
    '.dsda-x-day .r{display:flex;align-items:center;gap:12px}' +
    '.dsda-x-day .i{position:relative;flex:none;width:44px;height:44px;display:grid;place-items:center;font-size:25px;border-radius:12px;background:rgba(255,213,74,.13);border:1px solid rgba(255,213,74,.4)}' +
    '.dsda-x-day .i:after{content:"✓";position:absolute;right:-6px;bottom:-6px;width:19px;height:19px;border-radius:50%;display:grid;place-items:center;background:#2fd6a0;color:#04201a;font:900 12px/1 system-ui,sans-serif;box-shadow:0 0 0 2px #0f1a2d}' +
    '.dsda-x-day .m{flex:1;min-width:0}.dsda-x-day .m b{display:block;color:#ffd54a;font-size:11px;letter-spacing:.12em}' +
    '.dsda-x-day .m span{display:block;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.dsda-x-day .n{flex:none;font-weight:800;font-size:25px;line-height:1;letter-spacing:-.02em;font-variant-numeric:tabular-nums;color:#fff;text-shadow:0 0 18px rgba(255,213,74,.65)}' +
    '.dsda-x-day .n.w{font-size:16px;letter-spacing:0}' +
    '.dsda-x-day .p{margin-top:9px;color:#7ff0c4;min-height:1.35em}' +
    '.dsda-x-day .f{display:flex;align-items:center;gap:5px;margin-top:6px;color:#a9b8cb;font-size:11px}' +
    '.dsda-x-day .f i{flex:1;max-width:30px;height:5px;border-radius:9px;background:rgba(255,255,255,.14)}.dsda-x-day .f i.y{background:linear-gradient(90deg,#ffd54a,#ffb02e)}' +
    '.dsda-x-day .f i.me{animation:dsdaDayPip .9s .5s 2}.dsda-x-day .f em{font-style:normal;margin-left:5px;white-space:nowrap}' +
    '@keyframes dsdaDayPip{50%{box-shadow:0 0 0 3px rgba(255,213,74,.35);background:#fff}}' +
    '.dsda-x-day.all{border-color:#ffd54a;box-shadow:0 12px 36px rgba(0,0,0,.6),0 0 38px rgba(255,200,60,.6)}' +
    '@media (prefers-reduced-motion:reduce){.dsda-x-day{transform:none;transition:opacity .2s}.dsda-x-day.on:after,.dsda-x-day .f i.me{animation:none}}';
  function injectCSS() {
    if (document.getElementById('dsda-x-css')) return;
    var st = document.createElement('style'); st.id = 'dsda-x-css'; st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }
  var toastBox = null;
  function toast(icon, title, sub, cool, ms) {
    try {
      injectCSS();
      if (!toastBox) { toastBox = document.createElement('div'); toastBox.className = 'dsda-x-toasts'; document.body.appendChild(toastBox); }
      var t = document.createElement('div'); t.className = 'dsda-x-toast' + (cool === true ? ' cool' : (cool ? ' ' + cool : ''));
      t.innerHTML = '<span class="i"></span><span><b></b><small></small></span>';
      t.querySelector('.i').textContent = icon; t.querySelector('b').textContent = title; t.querySelector('small').textContent = sub || '';
      toastBox.appendChild(t);
      void t.offsetWidth; setTimeout(function () { t.classList.add('on'); }, 20);
      setTimeout(function () { t.classList.remove('on'); setTimeout(function () { t.remove(); }, 400); }, ms || 3800);
    } catch (e) {}
  }

  function badge(id) {
    var b = BADGE_BY_ID[id]; if (!b) return false;
    var p = load(); if (p.badges[id]) return false;
    p.badges[id] = Date.now(); save(p);
    toast(b.icon, 'BADGE · ' + b.name.toUpperCase(), b.desc);
    try { if (typeof _gtag === 'function') _gtag('event', 'badge_unlock', { badge: id }); } catch (e) {}
    return true;
  }

  /* ---------------- share ---------------- */
  function share(opts) {
    opts = opts || {};
    var text = opts.text || '', url = opts.url || location.href.split('#')[0];
    var full = text + (url ? '\n' + url : '');
    var done = function (how) { if (how !== 'failed') badge(opts.challenge ? 'gauntlet' : 'loudmouth'); return how; };
    try {
      if (navigator.share) {
        return navigator.share({ title: opts.title || document.title, text: text, url: url })
          .then(function () { return done('shared'); })
          .catch(function (e) { if (e && e.name === 'AbortError') return 'cancelled'; return copy(full).then(done); });
      }
    } catch (e) {}
    return copy(full).then(done);
  }
  function copy(s) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(s).then(function () { toast('📋', 'COPIED', 'Paste it anywhere — text, Messenger, the group chat', true, 2600); return 'copied'; },
          function () { return legacyCopy(s); });
      }
    } catch (e) {}
    return Promise.resolve(legacyCopy(s));
  }
  function legacyCopy(s) {
    try {
      var ta = document.createElement('textarea'); ta.value = s; ta.style.cssText = 'position:fixed;opacity:0;top:0';
      document.body.appendChild(ta); ta.select(); var ok = document.execCommand('copy'); ta.remove();
      if (ok) { toast('📋', 'COPIED', 'Paste it anywhere', true, 2600); return 'copied'; }
    } catch (e) {}
    toast('⚠️', 'COULDN\'T COPY', 'Long-press the address bar to share instead', true, 3000);
    return 'failed';
  }

  /* ---------------- challenge links ---------------- */
  function gameIdFromPath() {
    var m = location.pathname.match(/\/games\/([a-z0-9-]+)/);
    return m ? m[1] : 'arcade';
  }
  function cabinetUrl(game) {
    var base = location.origin && location.origin.indexOf('http') === 0 ? location.origin : 'https://ds-da.ca';
    return base + '/games/' + game + '/';
  }
  function parseChallenge() {
    try {
      var v = new URLSearchParams(location.search).get('vs'); if (!v) return null;
      var m = v.match(/^([A-Za-z0-9_-]{1,16})-(\d{1,9})$/); if (!m) return null;
      var c = { n: m[1], s: +m[2] };
      var d = new URLSearchParams(location.search).get('d'); if (d && /^\d{8}$/.test(d)) c.day = d;
      // optional cabinet-specific details (e.g. Neon Circuit's track + difficulty) and a readable label
      var sp = new URLSearchParams(location.search), q = {}, any = false;
      sp.forEach(function (val, key) { if (['vs', 'd', 'daily', 'cl'].indexOf(key) < 0 && /^[a-z]{1,4}$/.test(key) && /^[A-Za-z0-9_-]{1,12}$/.test(val)) { q[key] = val; any = true; } });
      if (any) c.q = q;
      var cl = sp.get('cl'); if (cl) c.label = cl.replace(/[<>&"]/g, '').slice(0, 48);
      return c;
    } catch (e) { return null; }
  }
  function challengeLink(game, score, extra) {
    // Use account handle if logged in, otherwise fall back to initials
    var me = 'YOU';
    try {
      var acc = window.DSDA && window.DSDA.account && window.DSDA.account.getAccount && window.DSDA.account.getAccount();
      if (acc && acc.handle) me = acc.handle;
      else me = inits() || 'YOU';
    } catch (e) {}
    me = me.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16);
    var u = cabinetUrl(game) + '?vs=' + me + '-' + Math.round(score);
    if (extra && extra.day) u += '&d=' + extra.day + '&daily=1';
    if (extra && extra.q) for (var k in extra.q) u += '&' + k + '=' + encodeURIComponent(extra.q[k]);
    if (extra && extra.label) u += '&cl=' + encodeURIComponent(extra.label);
    return u;
  }
  // Logged-in arcade member's handle ('' for casual players). Reads storage
  // directly so it works before arcade-account.js has finished loading.
  function member() {
    try {
      if (!localStorage.getItem('dsda-token')) return '';
      var a = JSON.parse(localStorage.getItem('dsda-account') || 'null');
      return a && a.handle ? String(a.handle).replace(/[^a-z0-9_-]/gi, '').slice(0, 16) : '';
    } catch (e) { return ''; }
  }
  // 3-char placeholder for cabinets whose save flow needs initials. The Worker
  // ignores it for members (handle comes from the token).
  function memberInits() {
    var h = member().toUpperCase().replace(/[^A-Z0-9]/g, '');
    return (h || 'YOU').slice(0, 3).padEnd(3, 'X');
  }
  function fmt(n) { try { return Math.round(n).toLocaleString('en-US'); } catch (e) { return String(n); } }

  /* ---------------- passport recording (gtag hook) ---------------- */
  var CH = parseChallenge();
  var startedAt = 0, current = null;
  function onStart(game) { startedAt = Date.now(); current = game; hideBar(); }
  function onOver(game, params) {
    var p = load();
    var g = p.games[game] = p.games[game] || { plays: 0, best: 0, bestLevel: 0, first: Date.now() };
    g.plays++; g.last = Date.now(); p.plays++;
    var score = typeof params.final_score === 'number' ? params.final_score : (params.final_score != null && !isNaN(+params.final_score) ? +params.final_score : null);
    var lvl = +(params.level_reached || params.level || 0) || 0;
    var newBest = false;
    if (score != null && score > (g.best || 0)) { g.best = Math.round(score); newBest = true; }
    if (lvl > (g.bestLevel || 0)) g.bestLevel = lvl;
    save(p);
    // Opt-in: submit the score to the account (wallet-signed or session; no-op if not logged in).
    // Challenge runs (Phase 1) skip this — their scores go to the challenge
    // run/finish, not the account score history (window.__dsdaChallengeActive
    // is set by arcade-challenge.js on ?c= URLs).
    if (score != null && score > 0 && !window.__dsdaChallengeActive && window.DSDA.account && window.DSDA.account.submitScore) {
      window.DSDA.account.submitScore(game, score);
    }
    var played = Object.keys(p.games).length;
    badge('first-coin');
    if (played >= 3) badge('tourist');
    if (played >= 7) badge('regular');
    if (played >= N_CABS) badge('all-cabinets');
    if (p.plays >= 25) badge('marathon');
    if (p.plays >= 100) badge('century');
    if (lvl >= 5) badge('deep-diver');
    var h = new Date().getHours(); if (h >= 2 && h < 5) badge('night-owl');
    if (game === 'cookie-frog') { if (lvl >= 4) badge('frog-frost'); if (lvl >= 6) badge('frog-marsh'); }
    try { cabinetBadges(game, score || 0, lvl, params || {}); } catch (e) {}
    // challenge verdict
    var sameQ = !(CH && CH.q && params.challenge_q) || Object.keys(CH.q).every(function (k) { return String(params.challenge_q[k]) === String(CH.q[k]); });
    if (CH && !(CH.q && CH.q.lt) && score != null && game === gameIdFromPath() && sameQ && !params.vs_skip) {   // vs_skip: the cabinet says this run was in another mode
      if (score > CH.s) { toast('🗡️', 'YOU BEAT ' + CH.n + '!', fmt(score) + ' vs ' + fmt(CH.s) + ' — send it back to them', false, 5200); badge('giant-slayer'); }
      else toast('🎯', CH.n + ' STILL LEADS', 'Short by ' + fmt(CH.s - score) + ' — run it back', true, 4200);
    }
    if (score != null && score > 0 && !params.no_share) showBar(game, score, params);
    return { duration_s: startedAt ? Math.round((Date.now() - startedAt) / 1000) : undefined, arcade_plays: p.plays, new_best: newBest };
  }
  // Per-cabinet badges that the game_over params already prove. (The
  // in-the-moment ones are awarded by the cabinets: DSDA.badge(id).)
  function cabinetBadges(game, sc, lvl, P) {
    switch (game) {
      case 'dropblock': if (sc >= 5000) badge('dropblock-5k'); break;
      case 'shatterblock': if (lvl >= 11) badge('shatter-wall'); if (lvl >= 21) badge('shatter-all'); break;
      case 'slipstream': if (P.mode === 'normal' && sc >= 515000) badge('slip-fast'); break;
      case 'stunts': {
        var runs = String(P.runs || '').split(',').filter(function (x) { return x !== ''; });
        if (runs.length >= 3 && runs.every(function (x) { return +x > 0; })) badge('stunts-triple');
        break;
      }
      case 'blockcrush': if (sc >= 150000) badge('crush-150k'); break;
      case 'plumber-bob': if (sc >= 800) badge('bob-redseal'); break;
      case 'dragon-slalom': if (sc >= 4000) badge('dragon-4k'); break;
      case 'tappycat': if (sc >= 100) badge('tappy-100'); if (sc >= 150) badge('tappy-150'); break;
      case 'angry-nerds':
        if (P.result === 'win' && P.mode === 'daily') badge('nerds-daily');
        if (P.result === 'win' && P.mode === 'campaign' && lvl >= 10) badge('nerds-campaign');
        break;
      case 'neon-circuit': { var pos = +P.position || 0; if (pos >= 1 && pos <= 3) badge('neon-podium'); if (pos === 1) badge('neon-win'); break; }
      case 'poke-it': if (sc >= 40000) badge('poke-40k'); break;
      case 'pipebombs': if (P.win === true) badge('pipe-clear'); if (sc >= 8000) badge('pipe-8k'); break;
      case 'chicken': {
        if (sc >= 2000) badge('chicken-2k');
        var m = /^ROW (\d+)/.exec(String(P.share_extra || ''));
        if (m && +m[1] >= 100) badge('chicken-row100');
        break;
      }
      case 'links': if (typeof P.to_par === 'number' && P.to_par < 0) badge('links-under'); if (lvl >= 3) badge('links-pro'); break;
      case 'hustlers': if (P.win === true && P.diff === 'shark') badge('hustlers-shark'); break;
      case 'myco-merge': if (+P.top_tier >= 10) badge('myco-toadstool'); if (sc >= 15000) badge('myco-15k'); break;
    }
  }

  var _gtag = null;
  function hookGtag() {
    var orig = window.gtag;
    if (typeof orig !== 'function' || orig.__dsda) return;
    _gtag = orig;
    var wrapped = function (cmd, name, params) {
      try {
        if (cmd === 'event' && (name === 'game_start' || name === 'game_over')) {
          var game = (params && params.game) || gameIdFromPath();
          if (name === 'game_start') { onStart(game); try { window.dispatchEvent(new CustomEvent('DSDA:game-start', { detail: { game: game } })); } catch (e) {} }
          else {
            var extra = onOver(game, params || {});
            params = Object.assign({}, params || {}, extra);
            return orig.call(this, cmd, name, params);
          }
        }
      } catch (e) {}
      return orig.apply(this, arguments);
    };
    wrapped.__dsda = true;
    window.gtag = wrapped;
  }
  // Cabinet with no gtag (offline / blocked) — give it a no-op one so the hook still fires.
  if (typeof window.gtag !== 'function') { window.dataLayer = window.dataLayer || []; window.gtag = function () { window.dataLayer.push(arguments); }; }
  hookGtag();

  /* ---------------- share toast ---------------- */
  // Xbox-style: a slim pill drops into the top toast lane after a run. Pad: tap Y = challenge,
  // hold Y = share (gamepad.js routes Y here while it's up). Touch/mouse: the two chips.
  // Auto-hides on a fuse (paused while a pointer is on it) and on the next game_start.
  var bar = null, barTimer = 0, BAR_MS = 6000, barLeft = 0, barAt = 0, barAct = null, holdT = 0, HOLD_MS = 450;
  function hideBar() {
    clearTimeout(barTimer); clearTimeout(holdT); holdT = 0;
    if (bar) bar.classList.remove('on', 'hold', 'hit');
  }
  function barOn() { return !!(bar && bar.classList.contains('on')); }
  function barFuse() { return bar && bar.querySelector('.t'); }
  function runBar(ms) {
    clearTimeout(barTimer); barLeft = ms; barAt = Date.now(); barTimer = setTimeout(hideBar, ms);
    var t = barFuse(); if (t) t.style.animationPlayState = 'running';
  }
  function holdBar() {
    if (!barOn()) return;
    clearTimeout(barTimer); barLeft = Math.max(0, barLeft - (Date.now() - barAt));
    var t = barFuse(); if (t) t.style.animationPlayState = 'paused';
  }
  function padInfo() {
    try {
      var ps = navigator.getGamepads ? navigator.getGamepads() : [];
      for (var i = 0; i < ps.length; i++) if (ps[i] && ps[i].connected) return { ps: /054c|playstation|dualsense|dualshock/i.test(ps[i].id) };
    } catch (e) {}
    return null;
  }
  function fireBar(kind) {
    if (!barOn() || !barAct) return;
    holdBar(); bar.classList.remove('hold'); bar.classList.add('hit');
    try { barAct[kind](); } catch (e) {}
    setTimeout(hideBar, 700);
  }
  // gamepad.js calls this for Y while the pill is up
  function padY(down) {
    if (down) {
      if (holdT || !barOn()) return;
      holdBar(); bar.classList.add('hold');
      holdT = setTimeout(function () { holdT = 0; fireBar('share'); }, HOLD_MS);
    } else if (holdT) {
      clearTimeout(holdT); holdT = 0; fireBar('challenge');
    }
  }
  // same rule as the rest of the arcade: a page's data-theme wins, then theme.js's html.dark,
  // then the saved choice (theme.js defaults to light)
  function barTheme() {
    if (!bar) return;
    var root = document.documentElement, dt = root.getAttribute('data-theme'), t;
    if (dt) t = dt;
    else if (root.classList.contains('dark')) t = 'dark';
    else { try { t = localStorage.getItem('dsda-theme') || 'light'; } catch (e) { t = 'dark'; } }
    bar.classList.toggle('lt', t === 'light');
  }
  window.addEventListener('dsda-theme-change', barTheme);
  window.addEventListener('storage', function (e) { if (e.key === 'dsda-theme') barTheme(); });
  function showBar(game, score, params) {
    clearTimeout(barWait);
    // a DAILY DONE card is up: the pill takes its turn after it (one thing at a time over the end screen)
    if (dayUntil > Date.now()) { barWait = setTimeout(function () { showBar(game, score, params); }, dayUntil - Date.now() + 350); return; }
    try {
      injectCSS();
      if (!toastBox) { toastBox = document.createElement('div'); toastBox.className = 'dsda-x-toasts'; document.body.appendChild(toastBox); }
      if (!bar) {
        bar = document.createElement('div'); bar.className = 'dsda-x-bar';
        bar.innerHTML = '<span class="i"></span><span class="m"><b></b><small></small></span>' +
          '<button class="c">🎯 CHALLENGE</button><button class="s" aria-label="Share score">📣</button><i class="t"></i>';
        bar.querySelector('.c').onclick = function () { fireBar('challenge'); };
        bar.querySelector('.s').onclick = function () { fireBar('share'); };
        bar.addEventListener('pointerenter', holdBar);
        bar.addEventListener('pointerleave', function () { if (barOn()) runBar(Math.max(2500, barLeft)); });
        // keep taps on the pill from reaching the game underneath
        ['pointerdown', 'touchstart', 'mousedown', 'click'].forEach(function (ev) { bar.addEventListener(ev, function (e) { e.stopPropagation(); }, { passive: true }); });
      }
      toastBox.insertBefore(bar, toastBox.firstChild);
      var name = CABINETS[game] || document.title, em = EMOJI[game] || '🕹️';
      var daily = params && params.daily_day;
      var line = em + ' ' + name + (daily ? ' Daily #' + dayNumber(daily) : '') + ': ' + fmt(score) +
        (params.level_reached ? ' · LV ' + params.level_reached : '') + (params.share_extra ? ' · ' + params.share_extra : '');
      barAct = {
        share: function () { share({ title: name, text: line, url: daily ? cabinetUrl(game) + '?daily=1' : cabinetUrl(game) }); },
        challenge: function () {
          var lab = params.challenge_label ? ' — ' + params.challenge_label : '';
          var ex = { day: daily || null, q: params.challenge_q || null, label: params.challenge_label || null };
          share({ title: name, challenge: true, text: em + ' Beat my ' + fmt(score) + ' on ' + name + lab + (daily ? ' (Daily #' + dayNumber(daily) + ')' : '') + ' 👀',
            url: challengeLink(game, score, ex) });
        }
      };
      bar.querySelector('.i').textContent = em;
      bar.querySelector('b').textContent = fmt(score) + ' · ' + name + (daily ? ' Daily #' + dayNumber(daily) : '');
      var pad = padInfo(), sm = bar.querySelector('small');
      if (pad) {
        var k = pad.ps ? '<span class="k ps">△</span>' : '<span class="k">Y</span>';
        sm.innerHTML = k + ' challenge · hold ' + k + ' share';
      } else sm.textContent = 'Send it to a friend';
      bar.classList.remove('hold', 'hit'); barTheme();
      void bar.offsetWidth; setTimeout(function () { bar.classList.add('on'); }, 20);
      var t = barFuse(); if (t) { t.style.animation = 'none'; void t.offsetWidth; t.style.animation = 'dsdaBarFuse ' + BAR_MS + 'ms linear forwards'; }
      runBar(BAR_MS);
    } catch (e) {}
  }

  /* ---------------- challenge card on arrival ---------------- */
  function showChallengeCard() {
    if (!CH || (CH.q && CH.q.lt)) return;   // lap-time challenge: the cabinet shows its own card (a lap, not a score)
    var game = gameIdFromPath(); if (!CABINETS[game]) return;
    setTimeout(function () { toast('🎯', CH.n + ' CHALLENGED YOU', 'Beat ' + fmt(CH.s) + ' on ' + CABINETS[game] + (CH.label ? ' — ' + CH.label : '') + (CH.day ? ' — Daily #' + dayNumber(CH.day) : ''), true, 6500); }, 900);
  }

  /* ---------------- one shot a day ----------------
     Every Daily is ONE run per player per arcade day. The shot is burned the moment
     the run scores (or the cabinet says it has started: on), not at game over, so a
     restart, a quit or a reload can't buy a second go. A run cut off by leaving the
     page counts with the score it had: the next visit settles it.
     Signed-in players are locked on every device through the synced passport, and the
     Worker keeps only an account's first post per daily board.
       DSDA.daily.watch(game, get, post)  one line per cabinet. get() -> {k, s, on} while a
                                          Daily run is live, else null; post(score, k)
                                          posts a run that was cut off
       DSDA.daily.used(game, k)           has today's shot been taken?
       DSDA.daily.locked(game, k)         the "one shot a day" toast                        */
  var SHOTS = 'dsda-daily-shots';
  function shots() { try { return JSON.parse(localStorage.getItem(SHOTS) || 'null') || {}; } catch (e) { return {}; } }
  function shotSet(game, k, o) {
    try {
      var a = shots(); a[k] = a[k] || {}; a[k][game] = Object.assign(a[k][game] || { s: 0 }, o, { t: Date.now() });
      var ks = Object.keys(a).sort(); while (ks.length > 4) delete a[ks.shift()];
      localStorage.setItem(SHOTS, JSON.stringify(a));
    } catch (e) {}
  }
  function shotGet(game, k) { var a = shots(); return (a[k] && a[k][game]) || null; }

  /* ---------------- DAILY DONE card ----------------
     Every finished Daily drops one card in the top toast lane: the score, where it
     stands on today's board and how many of today's dailies are done. daily.finish()
     fires it, so a cabinet gets it for free. Names, score formats and the checklist
     come from dailies.js (the hall's list), loaded here the first time it's needed.
     Tap to dismiss; a new game_start clears it. */
  var dayCard = null, dayTimer = 0, dayUntil = 0, dayTok = 0, barWait = 0, DAY_MS = 7500;
  function hideDay() {
    clearTimeout(dayTimer); dayTok++; dayUntil = 0;
    var c = dayCard; dayCard = null; if (!c) return;
    c.classList.remove('on'); setTimeout(function () { c.remove(); }, 450);
  }
  window.addEventListener('DSDA:game-start', function () { clearTimeout(barWait); hideDay(); });
  function withDailies(cb) {
    var once = false, go = function () { if (!once) { once = true; cb(window.DSDADailies || null); } };
    if (window.DSDADailies) { go(); return; }
    var s = document.createElement('script'); s.src = '/games/dailies.js?v=8'; s.onload = s.onerror = go;
    (document.head || document.documentElement).appendChild(s); setTimeout(go, 1500);   // offline: a plainer card
  }
  function nth(n) { var t = n % 100, u = n % 10; return n + (t > 10 && t < 14 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th'); }
  // Where this score lands, from the board as it stands, so it doesn't matter whether our own
  // post has landed yet. Signed in: accounts only, same rule and points as the Worker's Daily
  // Champ tally (dsda-board src/daily.js). The board reply is a top 10, so below it we don't guess.
  function dayPlace(top, score) {
    var mem = !!member(), above = {}, n = 0;
    top.forEach(function (t, i) { if (isMe(t) || !(t.s > score) || (mem && !t.a)) return; var id = mem ? t.a : i; if (!above[id]) { above[id] = 1; n++; } });
    if (top.length >= 10 && top.every(function (t) { return t.s > score && !isMe(t); })) return 'Outside today’s top 10' + (mem && n >= 4 ? ' · +1 Daily Champ pt' : '');
    var pts = [10, 7, 5, 3][n] || 1;
    return (n ? nth(n + 1) + ' place so far today' : '👑 Top of today’s board so far') +
      (mem ? ' · +' + pts + ' Daily Champ pt' + (pts === 1 ? '' : 's') : '');
  }
  function showDay(game, score, k, streak, cut) {
    hideDay(); var tok = dayTok; dayUntil = Date.now() + DAY_MS;
    withDailies(function (L) {
      if (tok !== dayTok) return;
      try {
        injectCSS();
        if (!toastBox) { toastBox = document.createElement('div'); toastBox.className = 'dsda-x-toasts'; document.body.appendChild(toastBox); }
        var e = L && L.list.filter(function (x) { return x.id === game; })[0] || {}, f = e.fmt || fmt;
        var st = L && k === dayKey() ? L.status() : null, all = !!(st && st.total && st.done === st.total);
        var c = dayCard = document.createElement('div'); c.className = 'dsda-x-day' + (all ? ' all' : ''); c.setAttribute('role', 'status');
        c.innerHTML = '<div class="r"><span class="i"></span><span class="m"><b></b><span></span></span><span class="n"></span></div><div class="p"></div><div class="f"></div>';
        c.querySelector('.i').textContent = EMOJI[game] || '📅';
        c.querySelector('.m b').textContent = all ? 'ALL ' + st.total + ' DAILIES DONE' : cut ? 'DAILY COUNTED' : 'DAILY DONE';
        c.querySelector('.m span').textContent = (e.title || (CABINETS[game] || game) + ' Daily') + ' #' + dayNumber(k);
        var n = c.querySelector('.n'), end = score > 0 ? f(score) : (e.zero || '0');
        n.textContent = end; if (!/^[\d,]+$/.test(end)) n.classList.add('w');
        var p = c.querySelector('.p'); p.textContent = cut ? 'Left mid-run, so this score counts' : score > 0 ? ' ' : 'Nothing for the board today';
        var ft = c.querySelector('.f');
        if (st) st.rows.forEach(function (r) { var i = document.createElement('i'); i.className = (r.done ? 'y' : '') + (r.e.id === game ? ' me' : ''); ft.appendChild(i); });
        var em = document.createElement('em');
        em.textContent = (st ? st.done + '/' + st.total + ' today' : '') + (streak > 1 ? (st ? ' · ' : '') + '🔥 ' + streak + '-day streak' : '');
        ft.appendChild(em);
        c.onclick = function (ev) { ev.stopPropagation(); hideDay(); };
        ['pointerdown', 'touchstart', 'mousedown'].forEach(function (ev) { c.addEventListener(ev, function (x) { x.stopPropagation(); }, { passive: true }); });
        toastBox.insertBefore(c, toastBox.firstChild);
        void c.offsetWidth; setTimeout(function () { c.classList.add('on'); }, 20);
        dayUntil = Date.now() + DAY_MS; dayTimer = setTimeout(hideDay, DAY_MS);
        // plain numbers roll up to the score
        var calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (score > 0 && !e.fmt && !calm) {
          var t0 = Date.now(), roll = setInterval(function () {
            var q = Math.min(1, (Date.now() - t0) / 800); n.textContent = q < 1 ? fmt(Math.round(score * (1 - Math.pow(1 - q, 3)))) : end; if (q >= 1) clearInterval(roll);
          }, 33);
        }
        if (score > 0 && !cut) fetch('/api/board/leaderboard?game=' + encodeURIComponent(daily.board(game, k)), { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (b) { if (b && Array.isArray(b.top)) p.textContent = dayPlace(b.top, score); })
          .catch(function () {});
      } catch (err) { dayUntil = 0; }
    });
  }

  /* ---------------- daily helpers ---------------- */
  var daily = {
    key: dayKey, number: dayNumber, rng: rng, msToNext: msToNextDay,
    requested: function () { try { return new URLSearchParams(location.search).get('daily') === '1'; } catch (e) { return false; } },
    board: function (game, k) { return game + '-d' + (k || dayKey()); },
    // call when a Daily run ends; shows the DAILY DONE card, returns the streak
    // (cut: a run the player left mid-way, settled on their next visit)
    finish: function (game, score, k, cut) {
      k = k || dayKey(); var p = load(), d = p.daily;
      shotSet(game, k, { s: Math.round(score || 0), done: 1 });
      var day = d.days[k] = d.days[k] || {};
      day[game] = Math.max(day[game] || 0, Math.round(score || 0));
      if (d.last !== k && !(d.last > k)) { d.streak = (d.last === prevKey(k)) ? (d.streak || 0) + 1 : 1; d.last = k; }
      // keep 60 days
      var ks = Object.keys(d.days).sort(); while (ks.length > 60) delete d.days[ks.shift()];
      save(p);
      try { showDay(game, Math.round(score || 0), k, d.streak, cut === true); } catch (e) {}
      badge('daily-1'); if (d.streak >= 3) badge('streak-3'); if (d.streak >= 7) badge('streak-7');
      return d.streak;
    },
    used: function (game, k) {
      k = k || dayKey(); if (shotGet(game, k)) return true;
      var day = load().daily.days[k]; return !!day && Object.prototype.hasOwnProperty.call(day, game);
    },
    locked: function (game, k) {
      var b = daily.best(game, k), m = Math.max(1, Math.round(msToNextDay() / 60000));
      toast('📅', 'ONE SHOT A DAY', (b > 0 ? 'You scored ' + fmt(b) + ' · ' : 'Today’s is played · ') + 'new one in ' + (m < 60 ? m + 'm' : Math.round(m / 60) + 'h'), true, 4200);
    },
    watch: function (game, get, post) {
      var cur = null;   // day key of the run live in THIS tab
      function tick() {
        var r = null; try { r = get(); } catch (e) {}
        if (!r || !r.k || !(r.on || r.s > 0)) { cur = null; return; }
        cur = r.k; var o = shotGet(game, r.k), s = Math.round(r.s || 0);
        if (o && o.done) return;
        if (!o || o.s !== s || o.left || Date.now() - o.t > 60000) shotSet(game, r.k, { s: s, left: 0 });
      }
      setInterval(tick, 300);
      window.addEventListener('pagehide', function () {
        tick(); var o = cur && shotGet(game, cur); if (o && !o.done) shotSet(game, cur, { left: 1 });
      });
      // a run the player left mid-way: it counts, with the score it had
      var a = shots();
      Object.keys(a).forEach(function (k) {
        var o = a[k][game]; if (!o || o.done || !(o.left || Date.now() - o.t > 600000)) return;
        daily.finish(game, o.s, k, true);
        if (o.s > 0 && post) try { post(o.s, k); } catch (e) {}
      });
    },
    best: function (game, k) { var p = load(), day = p.daily.days[k || dayKey()]; return day && day[game] || 0; },
    streak: function () { var p = load(), d = p.daily, k = dayKey(); return (d.last === k || d.last === prevKey(k)) ? d.streak || 0 : 0; }
  };

  /* ---------------- champ watch ----------------
     Every cabinet + the hall polls /api/board/all (once a minute, only while the
     tab is visible). When a board's #1 changes to a new, recent, higher score that
     isn't the local player's, a small non-interactive pill says so:
       "👑 ANG is the new champ!  Cookie Frog · 5,400"
     The last #1 seen per board lives in localStorage, so a first visit is a silent
     baseline, open tabs don't double up, and backdated manual restores (old `d`)
     never fire. Mute: DSDA.champs.mute(true) — the hall ticker has a 🔔 toggle.   */
  var CHAMP_KEY = 'dsda-champs', CHAMP_MUTE = 'dsda-champ-mute', CHAMP_FRESH = 6 * 3600e3;
  // Soft-launch skip list: board keys that exist in /api/board/all but are NOT
  // public cabinets yet. The champ watch iterates every /api/board/all key, so a
  // soft-launched board would otherwise fire "👑 … is the new champ!" toasts
  // before launch. Add a key here while it's unlisted; REMOVE it at public launch.
  var CHAMP_SKIP = { checkmate: true }; // legacy practice board, hidden in the cabinet UI; the public board is checkmate_gauntlet
  // Neon Circuit hot-lap boards (neon-circuit-lap0..15): lap times encoded as 1e6/seconds,
  // shown inside the cabinet only — not cabinets of their own, and no champ toasts.
  for (var nl = 0; nl < 16; nl++) CHAMP_SKIP['neon-circuit-lap' + nl] = true;
  var MODE_LABEL = { master: 'Masters', initiate: 'Initiates', casual: 'Casual', standard: 'Standard',
    overpressure: 'Overpressure', breeze: 'Breeze', storm: 'Storm', journey: '' };
  // TRACK MX (2026-12-18): per-track board names (Time Trial + freestyle).
  Object.assign(MODE_LABEL, { pine:'Pine Valley', canyon:'Red Canyon', stadium:'Night Stadium', hollow:'Muddy Hollow', coast:'Surf Sands', fs_pine:'Freestyle · Pine Valley', fs_canyon:'Freestyle · Red Canyon', fs_stadium:'Freestyle · Night Stadium', fs_hollow:'Freestyle · Muddy Hollow', fs_coast:'Freestyle · Surf Sands' });
  // Neon Circuit hot-lap boards (neon-circuit-lap0..15) — names MUST match TRACKS in games/neon-circuit
  var NC_LAP_NAMES = ['Backyard Boulevard', 'Poolside Eight', 'Garden Serpentine', 'Midnight Finale', 'Couch Climb', 'Kitchen Jump', 'Garage Drop', 'Rug Run',
    'Halo Loop', 'Night Market', 'The Gauntlet', 'Void Jump', 'Skate Bowl', 'Halfpipe Hustle', 'Boardwalk', 'Sunset Pier'];
  // Cabinets whose bare board id is a MODE, not the main event: 137's is unlimited
  // Free Play (its one-go-a-day board is 137-dYYYYMMDD, "today's 137 daily").
  var BASE_MODE = { '137': 'Free Play', 'bush-run': 'Bush Run', 'pipe-fitter': 'Overtime' };
  function boardName(id) {
    var lm = /^neon-circuit-lap(\d+)$/.exec(String(id));
    if (lm) return 'Neon Circuit · ' + (NC_LAP_NAMES[+lm[1]] || 'Circuit ' + (+lm[1] + 1)) + ' hot lap';
    var i = String(id).indexOf('_'), base = i < 0 ? id : id.slice(0, i), mode = i < 0 ? '' : id.slice(i + 1);
    var name = CABINETS[base] || base;
    var lbl = mode ? (MODE_LABEL[mode] !== undefined ? MODE_LABEL[mode] : mode.charAt(0).toUpperCase() + mode.slice(1)) : (BASE_MODE[base] || '');
    return lbl ? name + ' · ' + lbl : name;
  }
  function boardEmoji(id) { if (/^neon-circuit-lap\d+$/.test(String(id))) return EMOJI['neon-circuit']; var i = String(id).indexOf('_'); return EMOJI[i < 0 ? id : id.slice(0, i)] || '🕹️'; }
  // Score as the cabinet shows it: boards that store a time encoded as points
  // (TRACK MX Time Trial = 600000 - ms; Neon Circuit hot laps = 1e6 / seconds)
  // come back as a lap time, everything else as a plain number.
  function clock(t) { var m = Math.floor(t / 60), x = t - m * 60; return m + ':' + (x < 10 ? '0' : '') + x.toFixed(2); }
  function fmtScore(id, s) {
    id = String(id); s = Number(s);
    if (/^tracks_(?!fs_)/.test(id) && s > 0 && s <= 600000) return clock((600000 - s) / 1000);
    if (/^neon-circuit-lap\d+$/.test(id) && s > 0) return clock(1e6 / s);
    return fmt(s);
  }
  // Hall Shoutbox system posts carry the raw board id + raw score
  // ("★ bender set a new record in neon-circuit-lap7 — 29704"); show them the way
  // the boards do ("… in 🏁 Neon Circuit · Rug Run hot lap — 0:33.67"). Daily
  // banners ("in today's myco-merge daily — 9443") get the cabinet name.
  // ⚔ BEAT IT (Dec 20 2026): a champ/record post in the hall -> a ?vs= challenge
  // link onto the same board (the arrival card + "YOU BEAT …" verdict already
  // work on every cabinet). null = no button: not a champ post, your own post,
  // yesterday's daily. Time boards (Neon Circuit hot laps / TRACK MX Time
  // Trial get a lap-time challenge, lt=1, that the cabinet judges on your best lap).
  var PLAY_PATH = { popper: '/games/popper/machine-elves.html' };
  function beatLink(post) {
    try {
      if (!post || !post.is_system) return null;
      var m = /^★ ([A-Za-z0-9_-]{1,16}) (?:took #1|set a new record) in (today's )?(\S+?)( daily)? — (\d{1,9})$/.exec(String(post.text || ''));
      if (!m) return null;
      var who = m[1], key = m[3], score = m[5], me = member();
      if (me && me.toLowerCase() === who.toLowerCase()) return null;
      var q = 'vs=' + encodeURIComponent(who + '-' + score);
      // time boards: a lap-time challenge (lt=1) the cabinet judges itself on your best lap
      var lm = /^neon-circuit-lap(\d+)$/.exec(key);
      if (lm) return '/games/neon-circuit/?' + q + '&t=' + lm[1] + '&lt=1';
      var tm = /^tracks_(?!fs_)([a-z]{1,12})$/.exec(key);
      if (tm) return '/games/tracks/?' + q + '&trk=' + tm[1] + '&lt=1';
      if (m[2] && m[4]) {                                  // daily banner: today's only
        if (!CABINETS[key]) return null;
        var day = dayKey(new Date(Number(post.created_at) || Date.now()));
        if (day !== dayKey()) return null;
        return (PLAY_PATH[key] || '/games/' + key + '/') + '?daily=1&d=' + day + '&' + q;
      }
      if (m[2] || m[4]) return null;
      var i = key.indexOf('_'), base = i < 0 ? key : key.slice(0, i);
      if (!CABINETS[base]) return null;
      var name = boardName(key), dot = name.indexOf(' · ');
      if (dot >= 0) q += '&cl=' + encodeURIComponent(name.slice(dot + 3).replace(/[<>&"]/g, '').slice(0, 48));
      if (BASE_MODE[key]) q += '&free=1';                  // open the cabinet in Free Play, not on today's daily
      return (PLAY_PATH[base] || '/games/' + base + '/') + '?' + q;
    } catch (e) { return null; }
  }
  function prettyShout(text) {
    text = String(text || '');
    var m = /^(★ .+? (?:took #1|set a new record) in )(today's )?(\S+?)( daily)? — (\d+(?:\.\d+)?)$/.exec(text);
    if (!m) return text;
    if (m[2] && m[4]) return m[1] + "today's " + boardEmoji(m[3]) + ' ' + (CABINETS[m[3]] || m[3]) + ' daily — ' + fmt(m[5]);
    if (m[2] || m[4]) return text;
    return m[1] + boardEmoji(m[3]) + ' ' + boardName(m[3]) + ' — ' + fmtScore(m[3], m[5]);
  }
  function champMuted() { try { return localStorage.getItem(CHAMP_MUTE) === '1'; } catch (e) { return false; } }
  function isMe(e) {
    try {
      var m = member(); if (m && e.h && String(e.h).toLowerCase() === m.toLowerCase()) return true;
      var ini = (localStorage.getItem('dsda-initials') || '').toUpperCase();
      return !e.h && !!ini && e.n === ini;
    } catch (x) { return false; }
  }
  var champLast = null, champAt = 0, champBusy = false;
  function champPoll() {
    if (champBusy || document.visibilityState === 'hidden') return;
    champBusy = true; champAt = Date.now();
    /* the abort only guards a connection that never answers; once headers land
       there's no deadline (a busy page — the 3D hall, a slow phone — may take a
       while to run the callbacks). A failed poll retries in 10 s, not 60. */
    var ok = false, ctl = window.AbortController ? new AbortController() : null, kill = setTimeout(function () { if (ctl) ctl.abort(); }, 8000);
    fetch('/api/board/all', { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
      .then(function (r) { clearTimeout(kill); return r.ok ? r.json() : null; })
      .then(function (all) {
        if (!all || typeof all !== 'object') return;
        ok = true;
        champLast = all;
        try { window.dispatchEvent(new CustomEvent('DSDA:boards', { detail: all })); } catch (e) {}
        var seen = null; try { seen = JSON.parse(localStorage.getItem(CHAMP_KEY) || 'null'); } catch (e) {}
        var first = !seen || typeof seen !== 'object'; seen = first ? {} : seen;
        var news = [], now = Date.now();
        Object.keys(all).forEach(function (id) {
          if (CHAMP_SKIP[id]) return; // soft-launched / unlisted board
          var b = all[id], t = b && b.top && b.top[0];
          if (!t || !(t.s > 0)) return;
          var sig = t.s + '|' + t.d, prev = seen[id];
          if (!first && prev && prev !== sig) {
            var prevS = +String(prev).split('|')[0] || 0;
            if (t.s > prevS && t.d > now - CHAMP_FRESH && !isMe(t)) news.push({ id: id, t: t, prevS: prevS });
          }
          seen[id] = sig;
        });
        try { localStorage.setItem(CHAMP_KEY, JSON.stringify(seen)); } catch (e) {}
        if (champMuted()) return;
        news.slice(0, 3).forEach(function (x, i) {
          setTimeout(function () {
            toast('👑', (x.t.h || x.t.n) + ' is the new champ!',
              boardEmoji(x.id) + ' ' + boardName(x.id) + ' · ' + fmt(x.t.s) + (x.prevS ? '  (beat ' + fmt(x.prevS) + ')' : ''), 'champ', 4500);
          }, i * 5200);
        });
      })
      .catch(function () {})
      .then(function () { clearTimeout(kill); champBusy = false; if (!ok) setTimeout(champPoll, 10000); });
  }
  function champStart() {
    var hall = /\/games\/?$/.test(location.pathname);
    setTimeout(champPoll, hall ? 800 : 7000);
    setInterval(champPoll, 60000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && Date.now() - champAt > 30000) champPoll();
    });
  }
  var champs = {
    skip: CHAMP_SKIP, // SHARED skip list — the leaderboards page and the champ watch read the same object
    poll: champPoll, last: function () { return champLast; }, boardName: boardName, boardEmoji: boardEmoji, fmtScore: fmtScore, prettyShout: prettyShout, beatLink: beatLink, isMe: isMe,
    skipped: function (id) { return !!CHAMP_SKIP[id]; }, // legacy / hidden boards — the hall ticker skips them too
    muted: champMuted,
    mute: function (on) { try { on ? localStorage.setItem(CHAMP_MUTE, '1') : localStorage.removeItem(CHAMP_MUTE); } catch (e) {} return champMuted(); }
  };

  window.DSDA = Object.assign(window.DSDA || {}, {
    champs: champs,
    __social: true, shareToast: { active: barOn, pad: padY }, CABINETS: CABINETS, EMOJI: EMOJI, BADGES: BADGES,
    playUrl: playUrl, gameLabel: gameLabel, cabBase: cabBase, cabMode: cabMode,
    passport: load, badge: badge, toast: toast, share: share,
    challenge: CH, challengeLink: challengeLink, daily: daily, fmt: fmt,
    member: member, memberInits: memberInits
  });

  // Opt-in account sync: load arcade-account.js once (no-op if the player
  // isn't logged in). It reads the token, pulls persistent state into
  // localStorage on load, and pushes on every DSDA:passport-saved.
  try {
    if (!document.getElementById('dsda-account-script')) {
      var s = document.createElement('script');
      s.id = 'dsda-account-script';
      s.src = '/games/arcade-account.js?v=22';
      s.async = true;
      (document.head || document.documentElement).appendChild(s);
    }
  } catch (e) {}

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showChallengeCard);
  else showChallengeCard();
  try { champStart(); } catch (e) {}
})();
