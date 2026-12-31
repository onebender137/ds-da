/* DSDA Arcade — shared controller support (games/gamepad.js)
 *
 * Any "standard" gamepad (Xbox, PlayStation, 8BitDo, the MSI Claw's built-in
 * pad…) drives a cabinet by sending the SAME keyboard events the cabinet already
 * handles. No game logic changes, and challenge replays stay valid: a pad press
 * reaches the sim through the cabinet's normal keyboard path, so the recorder
 * logs ordinary key bits (keyboard DAS profile, never the touch one).
 *
 * House layout (every cabinet):
 *   D-pad / left stick  move · steer · aim (per cabinet, see `stick`)
 *   A                   main action (flap, drop, bomb, boost…)
 *   Start               on a menu: press the visible PLAY / RETRY / NEXT button
 *                       in a game: pause / resume
 *   B                   back / secondary
 *   Back/View           mute or next radio station (per cabinet)
 *
 * Per-cabinet tables below. `confirm` = selectors of primary buttons; when one is
 * visible, A and Start click it instead of sending their in-game key. Menus that
 * are keyboard-driven list {sel, key}: while `sel` is visible, A/Start send `key`.
 *
 * Browsers only reveal a pad after a button press on the page (privacy rule), so
 * the first press shows a small "Controller connected" toast and is otherwise
 * swallowed.
 *
 * Include once per cabinet, after the page body exists:
 *   <script src="../gamepad.js?v=1" defer></script>
 */
(function () {
  'use strict';
  if (window.DSDAGamepad || !navigator.getGamepads) return;

  // ---- keys we can send (code + key, as a real keyboard would) ----
  var KEY = {
    up: ['ArrowUp', 'ArrowUp'], down: ['ArrowDown', 'ArrowDown'],
    left: ['ArrowLeft', 'ArrowLeft'], right: ['ArrowRight', 'ArrowRight'],
    space: ['Space', ' '], enter: ['Enter', 'Enter'], esc: ['Escape', 'Escape'],
    shift: ['ShiftLeft', 'Shift'],
    a: ['KeyA', 'a'], d: ['KeyD', 'd'], e: ['KeyE', 'e'], f: ['KeyF', 'f'], m: ['KeyM', 'm'],
    p: ['KeyP', 'p'], q: ['KeyQ', 'q'], r: ['KeyR', 'r'], t: ['KeyT', 't'], x: ['KeyX', 'x'], z: ['KeyZ', 'z'],
    bl: ['BracketLeft', '['], br: ['BracketRight', ']'],
    w: ['KeyW', 'w'], s: ['KeyS', 's'], c: ['KeyC', 'c'], v: ['KeyV', 'v'], g: ['KeyG', 'g'], h: ['KeyH', 'h'],
    tab: ['Tab', 'Tab'], backspace: ['Backspace', 'Backspace']
  };

  // ---- standard gamepad button indices ----
  var BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, GUIDE: 16 };

  // ---- per-cabinet layouts (keyed by /games/<folder>/) ----
  // stick: which directions the LEFT STICK may send ('lr' = left/right only,
  //        'lrd' = no up — DropBlock's Up is HARD DROP, a sloppy stick must not
  //        fire it; 'all'). The D-pad always sends all four.
  var CABS = {
    dropblock: {
      menus: ['#menu', '#howto', '#pause', '#scores', '#overlay'], keyMenus: true,
      stick: 'lrd', A: 'space', B: 'esc', START: 'p', BACK: 'm',
      confirm: [{ sel: '#scores', key: 'esc' }, { sel: '#menu', key: 'enter' }]
    },
    shatterblock: {
      menus: ['#menu', '#pause', '#scores'], keyMenus: true,
      stick: 'lr', A: 'space', B: 'esc', START: 'p', BACK: 'm',
      confirm: [{ sel: '#scores', key: 'esc' }, { sel: '#menu', key: 'enter' }]
    },
    slipstream: {
      // title + scores keep Slipstream's own ↑↓/Enter nav; the finish card has none, so the pad drives it
      // #pause is the real mid-run pause (P / Esc in the game); START = p so Guide can verify the pause
      menus: ['#menu', '#scores', '#overlay', '#pause'], keyMenus: ['#menu', '#scores'],
      stick: 'lr', A: 'space', B: 'esc', START: 'p',
      confirm: [{ sel: '#scores', key: 'esc' }, { sel: '#menu', key: 'enter' }]
    },
    tappycat: {
      menus: ['#start-screen', '#gameover-screen', '#pause-screen'],
      stick: 'none', A: 'space', RT: 'space', START: 'p',
      pause: '#pauseBtn',
      confirm: ['#restart-btn', '#start-btn', '#pause-resume']
    },
    'cookie-frog': {
      menus: ['#titleScreen', '#cardScreen', '#overScreen', '#pauseScreen', '#scoresOv'],
      stick: 'all', A: 'enter', B: 'esc', START: 'p', BACK: 'm',
      confirm: ['#btnResume', '#btnAgain', '#btnPlay']
    },
    chicken: {
      menus: ['[id^="scr-"]:not(#scr-loading)', '#scr-pause'],
      stick: 'all', A: 'enter', B: 'esc', START: 'p', BACK: 'm',
      pause: '#btn-pause',
      confirm: ['#btn-resume', '#btn-next', '#btn-retry', '#btn-replay', '#btn-win-again', '#btn-play']
    },
    pipebombs: {
      menus: ['[id^="ov"]', '#ovPause'],
      stick: 'all', A: 'space', X: 'x', B: 'esc', START: 'p', BACK: 'm',
      pause: '#btnPause',
      confirm: ['#btnResume', '#btnNext', '#btnRetry', '#btnEndless', '#btnStart']
    },
    'dragon-slalom': {
      menus: ['#menu', '#endPanel', '#pausePanel', '#scoresPanel'],
      stick: 'all', A: 'space', RT: 'shift', START: 'p', BACK: 'm',
      confirm: ['#resumeBtn', '#againBtn', '#startBtn']
    },
    'neon-circuit': {
      menus: ['.screen.show', '#pauseScreen'],
      // KEY_ALIAS: up=gas, down=brake, space/shift=drift, e/t=turbo, f/x=fire, q=oil, c=camera
      // Bender's layout (Dec 17 2026, v2): RT gas, LT brake, A = missile, X = turbo,
      // Y = camera, B = drift, RB = oil, LB = radio back
      // (in options / leaderboard the game reads LB/RB as difficulty -/+)
      stick: 'all', RT: 'up', LT: 'down', A: 'f', X: 'e', Y: 'c', B: 'space', RB: 'q', LB: 'bl',
      START: 'p', BACK: 'm',
      pause: '#pauseBtn',
      confirm: ['#resumeBtn', '#raceBtn', '#nextBtn', '#ngBtn', '#contBtn', '#startBtn']
    },

    /* ---- phase 2 ----
       cursor: a virtual mouse. Left stick = fast cursor, right stick = fine aim,
       hold A = mouse button (press / drag / release, menus too). dpad: 'cursor'
       nudges the cursor; 'keys' sends arrows like phase 1. */
    stunts: {
      menus: ['#menu', '#boardOverlay', '#gameover', '#pause', '#runSummary'],
      // keys only (Escape = quit to menu here, so B is a trick, never Escape)
      stick: 'all', A: 'space', X: 'a', Y: 'w', B: 's', RB: 'd', LB: 'r', BACK: 't', START: 'p',
      pause: '#pauseBtn',
      confirm: ['#goAgain', '#startBtn', '#pause-resume', '#rsRetry', '#rsMenu', '#rsShare']
    },
    // TRACK MX: stick steers on the ground, picks the trick / leans in the air (↑ superman, ↓ heel clicker, ←/→ whip); B = power slide
    tracks: {
      menus: ['#menu', '#career', '#summary', '#pause', '#howto', '#settings','#topTimes','#garage'],
      stick: 'all',
      A: 'space', RT: 'space', X: 'e', RB: 'e', LT: 'down', Y: 'c',
      B: 'shift',   // power slide in a race; on menus/pause B is still back/resume (handled above); START pauses
      pause: '#pauseBtn',
      confirm: ['#sumNext', '#sumRetry', '#resumeBtn', '#howClose', '#setClose', '#carGo', '#careerBtn', '#startBtn']
    },
    'angry-nerds': {
      // analog: the game reads the raw sticks itself through window.DSDAPadGame (slingshot
      // pull on the left stick, fine aim on the right stick / D-pad, A or RT = launch / power)
      menus: ['#titleScr', '#levelScr', '#winScr', '#loseScr', '#runScr', '#boardScr', '#pauseScr', '#glScr'],
      analog: true, stick: 'none', BACK: 'm', pause: '#pauseBtn',
      confirm: ['#resumeBtn', '#winNextBtn', '#loseRetryBtn', '#runRetryBtn', '#levelGrid .lvcard[role="button"]', '#playBtn'] },
    'poke-it': {
      menus: ['#menu', '#pause', '#roundend', '#board'], cursor: true, dpad: 'cursor', pause: '#btn-pause' },
    'plumber-bob': {
      menus: ['#menu', '#over', '#pause'], cursor: true, dpad: 'cursor', START: 'p',
      pause: '#pauseBtn',
      confirm: ['#pause-resume'] },
    // Machine Elves (popper/machine-elves.html): NOT a cursor game — a cursor you point at
    // the target is an aimbot (Angel137, Dec 3). Stick / D-pad ← → turn the wand like the
    // keyboard (held = auto-repeat; slight tilt = slow fine aim), hold A = charge,
    // release = fire. Menus: ↑↓ + A; ← → on the difficulty row flips the path.
    // Start = Enter: confirms the selected item on every menu (menu, scores,
    // help, pause, game over) — the game's own keydown handler drives all of them.
    popper: {
      menus: ['#menu', '#scores', '#help', '#pause', '#overlay'], keyMenus: true, stick: 'lr', A: 'space', B: 'esc', START: 'enter', BACK: 'm', repeat: ['left', 'right'],
      // mid-run the game pauses on P/Esc, not Enter: Start + the Guide click its own pause button (Dec 12 fix)
      pause: '#pauseBtn' },
    blockcrush: {
      menus: ['[id$="Ov"]', '#pauseOv'], cursor: true, dpad: 'cursor', B: 'esc', START: 'esc', BACK: 'm',
      pause: '#pauseBtn',
      confirm: ['#resumeBtn'] },
    hustlers: {
      menus: ['#menuOverlay', '#pauseOverlay', '#endOverlay', '#boardOverlay', '#helpOverlay'],
      // D-pad ←→ nudge aim, ↑↓ power; X = hold to charge the shot; LB/RB = fine aim (Shift)
      cursor: true, dpad: 'keys', X: 'space', LB: 'shift', RB: 'shift', Y: 'c', B: 'esc', START: 'esc', BACK: 'm'
    },
    links: {
      menus: ['#lobby', '#pauseModal', '#summary', '#cardModal', '#helpModal', '#lbModal'],
      // D-pad ↑↓ = club; X = shot; LB/RB = club −/+; Y = target cam; B = pause
      cursor: true, dpad: 'keys', X: 'space', LB: 'q', RB: 'e', Y: 't', B: 'esc', START: 'esc', BACK: 'v'
    },
    // Bioblocks (Bender's layout, 2026-12-03): A = rotate CW, X = rotate CCW,
    // hold B = soft drop (fast, not instant), Y / LB = hold piece, D-pad ↑ = hard drop,
    // ↓ = soft drop. The game runs its own DAS off keydown/keyup, so directions are
    // plain holds; the stick is left/right/down only, so a thumb never hard-drops.
    bioblocks: {
      menus: ['#menu', '#pause', '#over', '#records', '#scoresOv', '#bootFail'],
      stick: 'lrd', dirKeys: { up: 'space' },
      A: 'x', X: 'z', B: 'down', Y: 'c', LB: 'c', START: 'p',
      confirm: ['#btnResume', '#btnAgain', '#btnStart']
    },
    beaverz: {
      menus: ['#titleScreen', '#setupScreen', '#pauseScreen', '#overScreen', '#scoresOv', '#howScreen'],
      // D-pad = move / aim; X = hold to charge; RB = jump, LB = backflip; Y = weapons; B = pause
      cursor: true, dpad: 'keys', X: 'space', RB: 'enter', LB: 'shift', Y: 'tab', B: 'esc', BACK: 'm', pause: '#btnPause'
    },
    // MYCO MERGE: stick/D-pad ←→ aim (held keys), A = drop, X = shake the jar,
    // START = pause (P, 3-2-1 back in), B = back out of a card. Cards are #overlay
    // (it carries the class "pause" while the pause card is up, for the guide overlay).
    'myco-merge': {
      menus: ['#overlay'],
      stick: 'lr', A: 'space', X: 'x', B: 'esc', START: 'p', BACK: 'm', pause: '#pauseBtn'
    },
    checkmate: {
      menus: ['#menu', '#gameover', '#pause', '#boardOverlay', '#vsLobby', '#vsPause', '#vsResult', '#vsChat'],
      // stick/D-pad = board cursor, A/Enter = select + move, B/Esc = cancel,
      // Y = cycle camera (C), START = pause (P, routes through the DO in versus), mouse wheel = zoom
      stick: 'all', A: 'enter', B: 'esc', Y: 'c', START: 'p', BACK: 'm',
      confirm: ['#startBtn', '#goAgain', '#pauseResume', '#vsReady', '#vsResume', '#vsRematch', '#vsChatSend', '#vsJoinBtn']
    },
    // 137: number-fuse daily. A = enter (select/confirm), B = backspace (undo),
    // X = r (reset the day), Y = l (two-tap lock-in), START = pause (P). B on the
    // start card walks the [id^="ov"] menu (watch BACK_RE picking the arcade link)
    '137': { menus: ['[id^="ov"]', '#ovPause'], stick: 'all', A: 'enter', B: 'backspace', X: 'r', Y: 'l', START: 'p', BACK: 'm', pause: '#bPause' },
    // BUSH RUN: lane runner. D-pad / stick = one lane per press (←→), ↑ jump, ↓ slide; A = jump in a run and
    // PLAY / RUN IT AGAIN / KEEP RUNNING on a card (the page maps Space); any button skips the crash replay;
    // START = pause, B = pause/resume (Esc), BACK = mute. The page turns its own pad loop off when this file is loaded.
    'bush-run': { menus: ['#menu', '#over', '#pause'], stick: 'all', A: 'space', B: 'esc', START: 'p', BACK: 'm', pause: '#pauseBtn' },
    // PIPE FITTER: spool fit-up puzzle, every menu drawn on the canvas and run on keys (no menus list).
    // In a shift: stick/D-pad moves the spool, A = set it (Enter), B or X = roll it (Backspace / R),
    // Y / RB = next spool (E), LB = previous (Q), START = pause (P), BACK = mute (M).
    // On menus: stick moves, A picks, B backs out. The page turns its own pad loop off when this file is loaded.
    'pipe-fitter': { stick: 'all', A: 'enter', B: 'backspace', X: 'r', Y: 'e', LB: 'q', RB: 'e', START: 'p', BACK: 'm', repeat: ['up', 'down', 'left', 'right'] }
  };

  var m = location.pathname.match(/\/games\/([^\/]+)\//);
  var cab = m && CABS[m[1]];
  // the gamer profile (/account/): the whole page is one pad-driven menu, B = back to the arcade
  if (!cab && /^\/account\/?(index\.html)?$/.test(location.pathname)) { cab = { menus: ['body'], page: true }; m = ['', 'account']; }
  // challenge pages (view + create): same pad-driven page mode — D-pad between buttons, A = press, B = back
  if (!cab && /^\/challenge\/(index\.html|new\.html)?$/.test(location.pathname)) { cab = { menus: ['body'], page: true }; m = ['', 'challenge']; }
  // leaderboards page: pad-driven page mode — D-pad between chips/cards/tabs, A = select/expand, B = back to the hall
  if (!cab && /^\/games\/leaderboards\/?(index\.html)?$/.test(location.pathname)) { cab = { menus: ['body'], page: true }; m = ['', 'leaderboards']; }
  if (!cab) return;   // cabinet not mapped yet (phase 2) — do nothing

  // ---- helpers ----
  function typing() {
    var el = document.activeElement;
    return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
  }
  function visible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden], .hidden')) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      var cs = getComputedStyle(n);
      // Opacity counts: pointer-events is 'auto' by default on nearly every node, so it
      // can't stand in for "shown". Fade-in overlays (pipebombs' .ov, 0.25s) are handled
      // by the Guide's pause check polling until the screen settles, not here.
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return false;
    }
    return true;
  }
  var held = {};   // keyName -> how many pad inputs hold it (A and D-pad-up can both mean "gas")
  function send(type, name) {
    var k = KEY[name]; if (!k) return;
    if (type === 'keydown') { held[name] = (held[name] || 0) + 1; if (held[name] > 1) return; }
    else { if (!held[name]) return; if (--held[name] > 0) return; delete held[name]; }
    var ev = new KeyboardEvent(type, { key: k[1], code: k[0], bubbles: true, cancelable: true });
    (document.activeElement && document.activeElement !== document.body ? document.activeElement : document).dispatchEvent(ev);
  }
  function repeatKey(name) {   // an OS-style auto-repeat keydown (e.repeat = true)
    var k = KEY[name]; if (!k || !held[name]) return;
    var ev = new KeyboardEvent('keydown', { key: k[1], code: k[0], bubbles: true, cancelable: true, repeat: true });
    (document.activeElement && document.activeElement !== document.body ? document.activeElement : document).dispatchEvent(ev);
  }
  function tap(name) { send('keydown', name); setTimeout(function () { send('keyup', name); }, 60); }
  function releaseAll() { Object.keys(held).forEach(function (n) { held[n] = 1; send('keyup', n); }); }
  // padMode — "last input wins" for cabinets with an on-screen touch pad.
  // Pad input sets the html.dsda-pad class; a real finger touch (or the pad
  // disconnecting) clears it. Cabinets opt in with ONE css line:
  //   html.dsda-pad #theirTouchPad{display:none!important}
  // Display-only: pad input already reaches the sim through the keyboard path,
  // so challenge replays are untouched.
  function padMode(on) {
    document.documentElement.classList.toggle('dsda-pad', !!on);
  }

  // A / Start on a menu: click the visible primary button or send the menu key.
  // Returns true if the press was used as a menu confirm.
  function confirmMenu() {
    var list = cab.confirm || [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (typeof c === 'string') {
        var b = document.querySelector(c);
        if (visible(b)) { b.click(); return true; }
      } else {
        var s = document.querySelector(c.sel);
        if (visible(s)) { tap(c.key); return true; }
      }
    }
    return false;
  }

  // ---- toast ----
  function toast(msg) {
    if (!document.body) return;
    var old = document.getElementById('dsda-pad-toast'); if (old) old.remove();
    var t = document.createElement('div');
    t.id = 'dsda-pad-toast';
    t.textContent = msg;
    t.setAttribute('role', 'status');
    t.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:2147483001;' +
      'background:rgba(8,14,28,.92);color:#e8eef8;border:1px solid #2a4370;border-radius:12px;padding:8px 14px;' +
      'font:600 13px/1.3 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;pointer-events:none;transition:opacity .4s';
    document.body.appendChild(t);
    setTimeout(function () { t.style.opacity = '0'; }, 2600);
    setTimeout(function () { t.remove(); }, 3100);
  }

  // ---- polling ----
  var prev = {};          // button index -> pressed last frame
  var stickDir = {};      // 'left'|'right'|'up'|'down' -> active
  var rep = {};           // dir -> time of the next auto-repeat keydown
  var announced = false, active = null;
  var ON = 0.55, OFF = 0.35;   // stick hysteresis

  function btnDown(gp, i) {
    var b = gp.buttons[i];
    if (!b) return false;
    return typeof b === 'object' ? (b.pressed || b.value > 0.5) : b > 0.5;
  }
  // Non-'standard' pads (common for generic USB pads on Windows) often report the
  // D-pad as one hat axis (usually axes[9]): -1 up, -0.43 right, 0.14 down,
  // 0.71 left, ±1.28-ish = centred. Map it onto the standard D-pad buttons.
  function hat(gp) {
    if (gp.mapping === 'standard') return null;
    var v = gp.axes.length > 9 ? gp.axes[9] : null;
    if (v === null || v === undefined || Math.abs(v) > 1.05) return null;
    var dirs = { up: false, right: false, down: false, left: false };
    var a = Math.round((v + 1) / (2 / 7));   // 0..7 clockwise from up
    if (a === 7 || a === 0 || a === 1) dirs.up = true;
    if (a >= 1 && a <= 3) dirs.right = true;
    if (a >= 3 && a <= 5) dirs.down = true;
    if (a >= 5 && a <= 7) dirs.left = true;
    return dirs;
  }
  // ALL connected pads count at once (OR'd buttons, strongest stick). The MSI Claw
  // and other handhelds expose their built-in pad as #0, so a plugged-in pad is
  // #1 — reading only the first pad ignored it (Bender, Dec 3 2026).
  function readPads() {
    var pads = navigator.getGamepads ? navigator.getGamepads() : [];
    var list = [];
    for (var i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected) list.push(pads[i]);
    if (!list.length) return null;
    var hats = list.map(hat);
    var ax = 0, ay = 0, rx = 0, ry = 0;
    list.forEach(function (gp) {
      var x = gp.axes[0] || 0, y = gp.axes[1] || 0;
      if (Math.abs(x) > Math.abs(ax)) ax = x;
      if (Math.abs(y) > Math.abs(ay)) ay = y;
      var x2 = gp.axes[2] || 0, y2 = gp.axes[3] || 0;   // right stick (standard mapping)
      if (Math.abs(x2) > Math.abs(rx)) rx = x2;
      if (Math.abs(y2) > Math.abs(ry)) ry = y2;
    });
    return {
      axes: [ax, ay, rx, ry],
      buttons: function (i) {
        for (var k = 0; k < list.length; k++) {
          if (btnDown(list[k], i)) return true;
          var h = hats[k];
          if (h && ((i === 12 && h.up) || (i === 13 && h.down) || (i === 14 && h.left) || (i === 15 && h.right))) return true;
        }
        return false;
      }
    };
  }
  function pressed(gp, i) { return gp.buttons(i); }

  /* ---- virtual mouse (phase 2) ----
     Pointer + mouse events at the cursor, pointerType 'mouse', pointerId 1 (what a
     real mouse uses). While A is held the target is "captured" like a real drag:
     moves/up go to the element that got the down. setPointerCapture on our id is
     made safe (it throws for pointers the browser didn't create). */
  var VID = 1;
  var cur = { x: innerWidth / 2, y: innerHeight / 2, el: null, down: null, shownAt: 0, on: false };
  if (cab.cursor) {
    ['setPointerCapture', 'releasePointerCapture'].forEach(function (fn) {
      var orig = Element.prototype[fn];
      if (!orig) return;
      Element.prototype[fn] = function (id) {
        try { return orig.call(this, id); } catch (e) { if (id === VID && cur.on) return; throw e; }
      };
    });
  }
  function cursorEl() {
    if (cur.el || !document.body) return cur.el;
    var d = document.createElement('div');
    d.setAttribute('aria-hidden', 'true');
    d.style.cssText = 'position:fixed;left:0;top:0;width:30px;height:30px;margin:-15px 0 0 -15px;z-index:2147483000;' +
      'pointer-events:none;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 2px rgba(0,0,0,.55),0 0 14px rgba(0,229,255,.9);' +
      'background:radial-gradient(circle,#fff 0 2px,transparent 3px);transition:opacity .25s,transform .08s;opacity:0';
    document.body.appendChild(d);
    return (cur.el = d);
  }
  function drawCursor() {
    var d = cursorEl(); if (!d) return;
    d.style.left = cur.x + 'px'; d.style.top = cur.y + 'px';
    d.style.opacity = cur.on ? '1' : '0';
    d.style.transform = cur.down ? 'scale(.8)' : 'scale(1)';
  }
  function targetAt() { return document.elementFromPoint(cur.x, cur.y) || document.body; }
  function firePointer(type, target) {
    var o = { bubbles: true, cancelable: true, composed: true, view: window, clientX: cur.x, clientY: cur.y,
              screenX: cur.x, screenY: cur.y, pointerId: VID, pointerType: 'mouse', isPrimary: true,
              button: type === 'pointermove' ? -1 : 0, buttons: (type === 'pointerup' || !cur.down) ? 0 : 1,
              width: 1, height: 1, pressure: cur.down && type !== 'pointerup' ? 0.5 : 0 };
    target.dispatchEvent(new PointerEvent(type, o));
    var mt = { pointerdown: 'mousedown', pointermove: 'mousemove', pointerup: 'mouseup' }[type];
    o.button = type === 'pointermove' ? 0 : 0;
    target.dispatchEvent(new MouseEvent(mt, o));
  }
  function cursorMove(dx, dy) {
    if (!dx && !dy) return;
    cur.x = Math.max(0, Math.min(innerWidth - 1, cur.x + dx));
    cur.y = Math.max(0, Math.min(innerHeight - 1, cur.y + dy));
    cur.on = true; cur.shownAt = cur.movedAt = performance.now();
    drawCursor();
    firePointer('pointermove', cur.down || targetAt());
  }
  function cursorButton(down) {
    cur.on = true; cur.shownAt = performance.now();
    if (down) {
      var t = targetAt();
      cur.down = t;
      firePointer('pointerdown', t);
    } else if (cur.down) {
      var downT = cur.down, upT = targetAt();
      firePointer('pointerup', downT);
      cur.down = null;
      // a real click lands where down and up share an ancestor; buttons/links via .click()
      if (downT === upT || downT.contains(upT) || upT.contains(downT)) {
        var act = upT.closest && upT.closest('a,button,[role="button"],label,summary,input,select,.btn');
        if (act) act.click();
        else upT.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: cur.x, clientY: cur.y }));
      }
    }
    drawCursor();
  }

  /* Select (Back/View) = next DSDA Radio station, on every cabinet. The shared
     radio is a global (radio/radio.js); tuning a station always starts it playing.
     Browsers may not count a pad press as a user gesture for audio, so if it
     can't start we say so instead of failing silently. Falls back to the
     cabinet's own BACK key if a page has no radio. */
  function radioNext() {
    var R = (typeof DSDARadio !== 'undefined') ? DSDARadio : null;
    if (!R || !R.manifest || !R.nextStation) return false;
    try { R.nextStation(); } catch (e) { return false; }
    // the radio's own "tuned to" card (radio.js v14); older radio.js: the small pad toast
    if (R.showTuned) { try { R.showTuned(); return true; } catch (e) {} }
    var st = R.manifest.stations && R.manifest.stations[R.station];
    var nm = (st && st.name) || 'DSDA Radio', fq = st && st.frequency ? String(st.frequency) : '';
    toast('📻 ' + nm + (fq && nm.indexOf(fq) < 0 ? ' · ' + fq : ''));
    setTimeout(function () { if (!R.playing) toast('🔇 Tap the screen once to let the radio play'); }, 1200);
    return true;
  }
  /* 📻 station box (radio.js compact mode): hold Select opens it; while it's open
     it owns the pad (A pick · B close · LB/RB or Select = station · ☰ / X play-pause ·
     D-pad move, ←/→ on the volume slider = volume). */
  function radioOk() { var R = (typeof DSDARadio !== 'undefined') ? DSDARadio : null; return !!(R && R.manifest && R.nextStation); }
  function radioBoxOpen() { return typeof DSDARadio !== 'undefined' && DSDARadio.isOpen && DSDARadio.isOpen(); }
  function radioBox() {
    var R = (typeof DSDARadio !== 'undefined') ? DSDARadio : null;
    if (!R || !R.openPanel || !R.compact) return false;
    releaseAll();
    // mid-run: pause first, the same way the 🏠 Guide does (☰ resumes after)
    if (!cab.page && !board.open && !menuActive() && !(window.__bbVs && window.__bbVs.active)) tryPause();
    try { R.openPanel({ pad: true }); } catch (e) { return false; }
    return true;
  }

  /* ==================== menu mode ====================
     When one of the cabinet's `menus` screens is up (title, pause, game over,
     scores…), the pad drives the MENU, not the game: D-pad/stick move a glowing
     highlight between that screen's buttons, A = select, B = back.
     Cabinets with keyboard-driven menus (`keyMenus`) keep their own ↑↓/Enter nav.
     ☰ Menu (Start) on any menu = the live leaderboards drop-down.            */
  var FOCUSABLE = 'button:not([disabled]), a[href]:not(.chip-a), [role="button"], [role="radio"], [role="tab"], select, summary, ' +
                  'input:not([type="hidden"]):not([disabled]), [tabindex]:not([tabindex="-1"])';
  var menuCache = { t: 0, top: null }, menuSince = 0, lastMenuTop = null;
  function menuTop() {
    var now = performance.now();
    if (now - menuCache.t < 150) return menuCache.top;
    menuCache.t = now; menuCache.top = null;
    // the arcade-wide "You've been logged out" notice sits over everything (arcade-account.js)
    var exp = document.getElementById('dsda-expired'); if (exp) { menuCache.top = exp; if (exp !== lastMenuTop) { lastMenuTop = exp; menuSince = now; } return exp; }
    var list = cab.menus || [];
    for (var i = 0; i < list.length; i++) {
      var els = document.querySelectorAll(list[i]);
      for (var j = 0; j < els.length; j++) {
        if (!visible(els[j])) continue;
        // a screen with nothing to press ("GET READY…" cards, splashes) isn't a menu — let input through
        if (!els[j].querySelector(FOCUSABLE) || !focusables(els[j]).length) continue;
        // topmost = last in document order (modals sit after the screens they cover)
        if (!menuCache.top || (menuCache.top.compareDocumentPosition(els[j]) & Node.DOCUMENT_POSITION_FOLLOWING)) menuCache.top = els[j];
      }
    }
    if (menuCache.top !== lastMenuTop) { lastMenuTop = menuCache.top; menuSince = now; }
    return menuCache.top;
  }
  function menuActive() { return !!menuTop(); }
  // keyMenus: true = every menu runs its own keyboard nav; an array = only those screens do
  function keyMenu() {
    if (document.getElementById('dsda-expired')) return false;
    var k = cab.keyMenus; if (!k) return false; if (k === true) return true;
    var top = menuTop(); if (!top) return false;
    for (var i = 0; i < k.length; i++) { try { if (top.matches(k[i])) return true; } catch (e) {} }
    return false;
  }
  // the biggest scrollable box inside the current menu (or the menu itself) — right stick scrolls it
  var scrollCache = { top: null, el: null, t: 0 };
  function menuScroller(top) {
    var now = performance.now();
    if (scrollCache.top === top && now - scrollCache.t < 800) return scrollCache.el;
    var best = null, area = 0, list = [top].concat(Array.prototype.slice.call(top.querySelectorAll('div,ul,ol,section,main,article')));
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (e.scrollHeight <= e.clientHeight + 4) continue;
      var oy = getComputedStyle(e).overflowY; if (oy !== 'auto' && oy !== 'scroll') continue;
      var a = e.clientWidth * e.clientHeight; if (a > area) { area = a; best = e; }
    }
    if (!best && top === document.body) best = document.scrollingElement || document.documentElement;
    scrollCache = { top: top, el: best, t: now };
    return best;
  }
  function focusables(root) {
    return Array.prototype.filter.call(root.querySelectorAll(FOCUSABLE), function (el) { return visible(el); });
  }
  var focusEl = null;
  function setFocus(el) {
    if (focusEl && focusEl !== el) focusEl.classList.remove('dsda-pad-focus');
    focusEl = el;
    if (!el) return;
    boardCss();   // ring styles must exist before the first highlight, not only after ☰
    el.classList.add('dsda-pad-focus');
    try { el.focus({ preventScroll: true }); } catch (e) {}
    try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
    if (cab.page) {
      hintUpdate();   // contextual hints follow the focus (data-pad-x/y)
      try { window.dispatchEvent(new CustomEvent('dsda-pad-focus', { detail: el.id || null })); } catch (e) {}
    }
  }
  function primaryIn(root, items) {
    var c = cab.confirm || [];
    for (var i = 0; i < c.length; i++) {
      if (typeof c[i] === 'string') { var b = root.querySelector(c[i]); if (b && items.indexOf(b) >= 0) return b; }
    }
    var cls = items.filter(function (x) { return x.matches('.primary, .btn.primary, .pulse'); })[0];
    if (cls) return cls;
    // name match: play / start / resume / again beats whatever sits first in DOM (often a back-to-arcade link)
    var PRIMARY_RE = /^\W*(play|start|tee off|resume|continue|play again|again|retry|go)\b/i;
    var named = items.filter(function (x) { return x.tagName !== 'INPUT' && x.tagName !== 'TEXTAREA' && x.tagName !== 'SELECT'; }).filter(function (x) { return PRIMARY_RE.test((x.textContent || '').trim()) || /play|start|resume|again|retry/i.test(x.id || ''); })[0];
    if (named) return named;
    var notOut = items.filter(function (x) { return x.tagName !== 'INPUT' && !(x.tagName === 'A' && /\/games\/?$/.test(x.getAttribute('href') || '')); })[0];
    return notOut || items[0];
  }
  function ensureFocus() {
    var top = menuTop(); if (!top) { if (focusEl) setFocus(null); return null; }
    var items = focusables(top);
    if (!items.length) return null;
    if (!focusEl || items.indexOf(focusEl) < 0) setFocus(primaryIn(top, items));
    return items;
  }
  function moveFocus(dir) {
    var items = ensureFocus(); if (!items || !focusEl) return;
    var a = focusEl.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    var best = null, bs = 1e9;
    items.forEach(function (el) {
      if (el === focusEl) return;
      var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      var dx = x - ax, dy = y - ay, main, off;
      if (dir === 'left') { main = -dx; off = Math.abs(dy); }
      else if (dir === 'right') { main = dx; off = Math.abs(dy); }
      else if (dir === 'up') { main = -dy; off = Math.abs(dx); }
      else { main = dy; off = Math.abs(dx); }
      if (main <= 4) return;                       // must actually be in that direction
      var score = main + off * 2.2;
      if (score < bs) { bs = score; best = el; }
    });
    if (best) setFocus(best);
  }
  function selectFocused() {
    ensureFocus();
    if (!focusEl) return;
    if (focusEl.tagName === 'INPUT' && /^(text|search|email|number|tel)?$/i.test(focusEl.type || '')) return;  // can't type with a pad
    focusEl.click();
    menuCache.t = 0;
  }
  var BACK_RE = /^\s*(?:[←‹<✕×]\s*)?(back|close|cancel|done|resume|continue|return|ok|got it|main menu|menu)\b/i;
  // B on a pause screen always means "get me back in the game"
  function resumeFrom(top) {
    var r = focusables(top).filter(function (x) {
      return /^\W*(resume|continue|unpause|back to game|keep playing)/i.test((x.textContent || '').trim()) || /resume/i.test(x.id || '');
    })[0];
    if (r) { r.click(); return; }
    tap(typeof cab.START === 'string' ? cab.START : 'esc');
  }
  function goBack() {
    if (cab.page) {
      // a sheet/overlay open (settings, avatar, rename) closes before leaving
      var dlg = pageDialog();
      if (dlg) {
        var closeBtn = null;
        focusables(dlg).forEach(function (el) {
          if (closeBtn) return;
          if (/close|skip$/i.test(el.id || '')) { closeBtn = el; return; }
          var t = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
          if (/^[✕×xX]$/.test(t)) t = 'close';
          if (BACK_RE.exec(t)) closeBtn = el;
        });
        if (closeBtn) { closeBtn.click(); return; }
        dlg.classList.remove('on'); return;
      }
      releaseAll();
      var ref = null; try { ref = document.referrer && new URL(document.referrer); } catch (e) {}
      if (ref && ref.origin === location.origin && history.length > 1) history.back(); else location.href = '/games/';
      return;
    }
    var top = menuTop();
    if (top) {
      var items = focusables(top), pick = null, rank = 99;
      items.forEach(function (el) {
        var t = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (/^[✕×xX]$/.test(t)) t = 'close';
        var m = BACK_RE.exec(t); if (!m) return;
        var w = m[1].toLowerCase(), r = /close|back|cancel|done|ok|got it/.test(w) ? 0 : /resume|continue|return/.test(w) ? 1 : 2;
        if (r < rank) { rank = r; pick = el; }
      });
      if (pick) { pick.click(); menuCache.t = 0; return; }
    }
    tap('esc');
    menuCache.t = 0;
  }

  /* ==================== live leaderboards drop-down ==================== */
  var NAMES = { dropblock: 'DropBlock', shatterblock: 'ShatterBlock', popper: 'Machine Elves', slipstream: 'Slipstream',
    stunts: 'STUNTS', blockcrush: 'BlockCrush', 'plumber-bob': 'Plumber Bob', 'dragon-slalom': 'Dragon Slalom',
    tappycat: 'TappyCat', 'angry-nerds': 'Angry Nerds', 'cookie-frog': 'Cookie Frog', beaverz: 'Beaverz',
    'neon-circuit': 'Neon Circuit', 'poke-it': 'Poke It', pipebombs: 'Pipebombs', chicken: 'Chicken', links: 'Links',
    hustlers: 'Hustlers', bioblocks: 'Bioblocks', 'myco-merge': 'MYCO MERGE', '137': '137', 'bush-run': 'BUSH RUN', 'pipe-fitter': 'PIPE FITTER' };
  var board = { open: false, el: null, tabs: [], tab: 0, all: null, daily: null, timer: 0, at: 0 };
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function fmtN(n) { try { return Number(n).toLocaleString(); } catch (e) { return String(n); } }
  function ago(d) {
    var s = Math.max(0, (Date.now() - d) / 1000);
    return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + 'm ago' : s < 129600 ? Math.round(s / 3600) + 'h ago' : Math.round(s / 86400) + 'd ago';
  }
  function meMatch(e) {
    try {
      var h = window.DSDA && DSDA.member && DSDA.member();
      if (h && e.h && String(e.h).toLowerCase() === String(h).toLowerCase()) return true;
      var ini = (localStorage.getItem('dsda-initials') || '').toUpperCase();
      return !e.h && !!ini && e.n === ini;
    } catch (x) { return false; }
  }
  function modeLabel(id) {
    var i = id.indexOf('_'); if (i < 0) return id === '137' ? 'Free Play' : 'All-time';
    var m = id.slice(i + 1); return m.charAt(0).toUpperCase() + m.slice(1);
  }
  function boardCss() {
    if (document.getElementById('dsda-pad-css')) return;
    var st = document.createElement('style'); st.id = 'dsda-pad-css';
    st.textContent =
      // outer ring + an inset ring/glow: slanted buttons with clip-path (neon, hustlers, links…) cut the outer one off
      '.dsda-pad-focus{outline:3px solid #00e5ff!important;outline-offset:3px!important;box-shadow:0 0 0 6px rgba(0,229,255,.18),0 0 22px rgba(0,229,255,.75),inset 0 0 0 2px #00e5ff,inset 0 0 22px rgba(0,229,255,.38)!important;filter:brightness(1.18)!important}' +
      '#dsda-lb{position:fixed;left:50%;top:0;z-index:2147483002;width:min(560px,94vw);max-height:84vh;display:flex;flex-direction:column;' +
      'transform:translate(-50%,-110%);transition:transform .38s cubic-bezier(.2,.9,.25,1.15);font:500 14px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#e8eef8;' +
      'background:linear-gradient(180deg,#0e182e,#060a16);border:1px solid rgba(0,229,255,.35);border-top:0;border-radius:0 0 22px 22px;' +
      'box-shadow:0 24px 70px rgba(0,0,0,.65),0 0 40px rgba(0,229,255,.18),inset 0 -1px 0 rgba(255,61,242,.35);overflow:hidden}' +
      '#dsda-lb.open{transform:translate(-50%,0)}' +
      '#dsda-lb .hd{padding:16px 18px 10px;display:flex;align-items:center;gap:10px;border-bottom:1px solid rgba(255,255,255,.07)}' +
      '#dsda-lb .ttl{font-weight:800;letter-spacing:.08em;font-size:15px;text-transform:uppercase;background:linear-gradient(90deg,#ffd23f,#ff3df2,#00e5ff);-webkit-background-clip:text;background-clip:text;color:transparent}' +
      '#dsda-lb .live{margin-left:auto;font-size:11px;letter-spacing:.14em;color:#9dff20;display:flex;align-items:center;gap:6px}' +
      '#dsda-lb .live i{width:8px;height:8px;border-radius:50%;background:#9dff20;box-shadow:0 0 10px #9dff20;animation:dsdaPulse 1.4s infinite}' +
      '@keyframes dsdaPulse{50%{opacity:.25}}' +
      '#dsda-lb .tabs{display:flex;gap:6px;padding:10px 14px 4px;overflow-x:auto;scrollbar-width:none}' +
      '#dsda-lb .tab{flex:none;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:.04em;color:#9fb3cc;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.03)}' +
      '#dsda-lb .tab.on{color:#05111c;background:linear-gradient(90deg,#00e5ff,#9dff20);border-color:transparent;box-shadow:0 0 14px rgba(0,229,255,.5)}' +
      '#dsda-lb .bd{overflow-y:auto;padding:6px 10px 12px}' +
      '#dsda-lb .row{display:grid;grid-template-columns:38px 1fr auto;align-items:center;gap:8px;padding:8px 10px;margin:4px 0;border-radius:12px;background:rgba(255,255,255,.035)}' +
      '#dsda-lb .row.me{background:linear-gradient(90deg,rgba(255,61,242,.22),rgba(0,229,255,.12));box-shadow:inset 0 0 0 1px rgba(255,61,242,.5)}' +
      '#dsda-lb .rk{font-weight:800;text-align:center;color:#9fb3cc}' +
      '#dsda-lb .nm{font-weight:700;letter-spacing:.06em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '#dsda-lb .nm small{display:block;font-weight:500;letter-spacing:0;color:#7f93ad;font-size:11px}' +
      '#dsda-lb .sc{font-weight:800;font-variant-numeric:tabular-nums;color:#ffd23f;text-shadow:0 0 10px rgba(255,210,63,.35)}' +
      '#dsda-lb .sec{margin:14px 6px 4px;font-size:11px;font-weight:800;letter-spacing:.16em;color:#ff7ef5}' +
      '#dsda-lb .empty{padding:18px;text-align:center;color:#7f93ad}' +
      '#dsda-lb .ft{padding:9px 14px;font-size:11px;color:#7f93ad;border-top:1px solid rgba(255,255,255,.07);display:flex;gap:14px;justify-content:center;flex-wrap:wrap}' +
      '#dsda-lb .ft b{color:#e8eef8}';
    document.head.appendChild(st);
  }
  function rowsHtml(top, n) {
    if (!top || !top.length) return '<div class="empty">No scores yet — be the first on the board.</div>';
    return top.slice(0, n).map(function (e, i) {
      var medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : (i + 1);
      return '<div class="row' + (meMatch(e) ? ' me' : '') + '"><div class="rk">' + medal + '</div>' +
        '<div class="nm">' + esc(e.h || e.n || '???') + (e.d ? '<small>' + ago(e.d) + '</small>' : '') + '</div>' +
        '<div class="sc">' + fmtN(e.s) + '</div></div>';
    }).join('');
  }
  // friends board cache: key -> {at, top}; fetched lazily for the tab being shown
  var friendsCache = {}, friendsBusy = {};
  function boardFriends(key) {
    var t = ''; try { t = localStorage.getItem('dsda-token') || ''; } catch (e) {}
    if (!t) return null;
    var c = friendsCache[key];
    if ((!c || performance.now() - c.at > 60000) && !friendsBusy[key]) {
      friendsBusy[key] = true;
      fetch('/api/board/leaderboard?game=' + encodeURIComponent(key) + '&scope=friends', { cache: 'no-store', headers: { 'Authorization': 'Bearer ' + t } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) { friendsBusy[key] = false; friendsCache[key] = { at: performance.now(), top: (j && j.top) || [] }; if (board.open) renderBoard(); })
        .catch(function () { friendsBusy[key] = false; friendsCache[key] = { at: performance.now(), top: [] }; });
    }
    return c || null;
  }
  function renderBoard() {
    if (!board.el) return;
    var base = m[1], name = NAMES[base] || base;
    var tabs = board.tabs, cur = tabs[board.tab];
    var html = '<div class="hd"><div class="ttl">🏆 ' + esc(name) + ' · Live Boards</div><div class="live"><i></i>LIVE</div></div>';
    if (tabs.length > 1) html += '<div class="tabs">' + tabs.map(function (id, i) {
      return '<div class="tab' + (i === board.tab ? ' on' : '') + '">' + esc(modeLabel(id)) + '</div>'; }).join('') + '</div>';
    html += '<div class="bd">';
    if (!board.all) html += '<div class="empty">Loading the boards…</div>';
    else html += (tabs.length === 1 && cur === '137' ? '<div class="sec">♾️ FREE PLAY</div>' : '') + rowsHtml(cur && board.all[cur] ? board.all[cur].top : [], 10);
    if (board.daily && board.daily.top && board.daily.top.length) {
      html += '<div class="sec">📅 TODAY’S DAILY' + (board.daily.n ? ' · #' + board.daily.n : '') + '</div>' + rowsHtml(board.daily.top, 5);
    }
    // Phase 4: friends-only board for the current tab (signed in; me + accepted friends, best run each)
    if (cur) {
      var fb = boardFriends(cur);
      if (fb && fb.top && fb.top.length > 1) html += '<div class="sec">👥 FRIENDS</div>' + rowsHtml(fb.top, 5);
    }
    html += '</div><div class="ft">' + (tabs.length > 1 ? '<span><b>◀ ▶</b> switch board</span>' : '') +
      '<span><b>↑ ↓</b> scroll</span><span><b>B</b> or <b>☰</b> close</span></div>';
    board.el.innerHTML = html;
    var on = board.el.querySelector('.tab.on'); if (on) try { on.scrollIntoView({ inline: 'nearest', block: 'nearest' }); } catch (e) {}
  }
  function loadBoards() {
    var base = m[1];
    fetch('/api/board/all', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (all) {
      if (!all) return;
      board.all = all;
      var ids = Object.keys(all).filter(function (id) { return id === base || id.indexOf(base + '_') === 0; });
      ids.sort(function (a, b) { return a === base ? -1 : b === base ? 1 : 0; });
      if (!ids.length) ids = [base];
      var keep = board.tabs[board.tab]; board.tabs = ids;
      board.tab = Math.max(0, ids.indexOf(keep));
      renderBoard();
    }).catch(function () {});
    try {
      var D = window.DSDA && DSDA.daily;
      if (D && D.key && D.board) {
        var k = D.key();
        fetch('/api/board/leaderboard?game=' + encodeURIComponent(D.board(base, k)), { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (j) { if (j && Array.isArray(j.top)) { board.daily = { top: j.top, n: D.number ? D.number(k) : null }; renderBoard(); } })
          .catch(function () {});
      }
    } catch (e) {}
  }
  function openBoard() {
    boardCss();
    if (!board.el) {
      board.el = document.createElement('div'); board.el.id = 'dsda-lb'; board.el.setAttribute('role', 'dialog'); board.el.setAttribute('aria-label', 'Live leaderboards'); document.body.appendChild(board.el);
      board.el.addEventListener('click', function () { if (board.open) closeBoard(); });   // mouse/touch can close it too (it's read-only)
    }
    board.open = true; board.tabs = board.tabs.length ? board.tabs : [m[1]];
    renderBoard();
    requestAnimationFrame(function () { board.el.classList.add('open'); });
    loadBoards();
    clearInterval(board.timer); board.timer = setInterval(loadBoards, 30000);
  }
  function closeBoard() {
    board.open = false; clearInterval(board.timer);
    if (board.el) board.el.classList.remove('open');
  }
  function boardButton(name) {
    if (name === 'B' || name === 'START' || name === 'Y') { closeBoard(); return; }
  }
  function boardDir(d) {
    if (d === 'left' || d === 'right') {
      if (board.tabs.length > 1) { board.tab = (board.tab + (d === 'right' ? 1 : -1) + board.tabs.length) % board.tabs.length; renderBoard(); }
    } else {
      var bd = board.el && board.el.querySelector('.bd'); if (bd) bd.scrollBy({ top: d === 'down' ? 120 : -120, behavior: 'smooth' });
    }
  }

  /* ==================== page mode (gamer profile /account/) ====================
     The whole page is one pad-driven menu:
       LB / RB    previous / next tab (wraps)
       LT / RT    page up / down in the active tab's long list
       D-pad / stick  2D spatial navigation (nearest by rect centre — a tile
                      grid that walks in DOM order feels broken)
       A  activate · B  close sheet/overlay, else back
       X / Y  contextual actions read from data-pad-x / data-pad-y on the
              focused element (markup drives the hint bar)
       START  settings sheet · right stick  scroll (unchanged)
     Focus memory is per tab: leaving a tab saves its focus, returning restores
     it, a first visit lands on the tab's primary tile.
     The hint bar rebuilds on every focus change. PlayStation glyphs when the
     pad id matches, Xbox letters otherwise. Rumble = a short dual-rumble,
     guarded (many browsers lack vibrationActuator), toggleable in Settings. */
  var page = { cur: null, focus: {} };
  // wraps moveFocus() — the page just gates the existing nav routine
  function spatialNext(dir) { if (cab.page) moveFocus(dir); }
  function padId() {
    var pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (var i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected) return pads[i].id || '';
    return '';
  }
  function pageRumble() {
    try {
      if (localStorage.getItem('dsda-pad-rumble') === 'off') return;
      var pads = navigator.getGamepads ? navigator.getGamepads() : [];
      for (var i = 0; i < pads.length; i++) {
        var p = pads[i];
        if (p && p.connected && p.vibrationActuator && p.vibrationActuator.playEffect) {
          p.vibrationActuator.playEffect('dual-rumble', { duration: 60, strongMagnitude: 0.3, weakMagnitude: 0.1 });
        }
      }
    } catch (e) {}
  }
  function pageTabs() {
    return Array.prototype.filter.call(document.querySelectorAll('[role="tab"]'), function (t) { return visible(t); });
  }
  function pageTabIndex() {
    var tabs = pageTabs();
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i].classList.contains('on') || tabs[i].getAttribute('aria-selected') === 'true') return i;
    }
    return 0;
  }
  function pageSwitchTab(delta) {
    var tabs = pageTabs();
    if (tabs.length < 2) return;
    var i = (pageTabIndex() + delta + tabs.length) % tabs.length;
    var el = tabs[i];
    if (page.cur === el) return;
    if (page.cur && focusEl) page.focus[page.cur.id] = focusEl;   // memory per tab
    page.cur = el;
    el.click();   // the page's tab handler swaps panes + fires tabSwitched
    pageRumble();
  }
  // The page calls this on every tab change (mouse or pad): restore this tab's
  // last focus, else land on its primary tile (first "Jump back in" tile).
  function pageTabSwitched(id) {
    var el = document.getElementById('tab-' + id);
    if (!el) return;
    if (page.cur && page.cur !== el && focusEl) page.focus[page.cur.id] = focusEl;
    page.cur = el;
    var saved = page.focus[el.id];
    if (saved && visible(saved)) { setFocus(saved); return; }
    var pane = document.querySelector('.hub-pane.active');
    var items = pane ? focusables(pane) : [];
    // nothing to press on this tab (e.g. a "coming soon" pane) → the ring sits on the tab itself,
    // never left behind on the tab you came from
    setFocus(items.length ? primaryIn(pane, items) : el);
  }
  function pagePageScroll(dir) {
    var pane = document.querySelector('.hub-pane.active') || menuTop();
    if (!pane) return;
    var best = null, area = 0;
    var list = [pane].concat(Array.prototype.slice.call(pane.querySelectorAll('div,ul,ol,section,main,article')));
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (e.scrollHeight <= e.clientHeight + 4) continue;
      var oy = getComputedStyle(e).overflowY; if (oy !== 'auto' && oy !== 'scroll') continue;
      var a = e.clientWidth * e.clientHeight; if (a > area) { area = a; best = e; }
    }
    if (best) { best.scrollBy({ top: dir * best.clientHeight * 0.8, behavior: 'smooth' }); return; }
    var se = document.scrollingElement || document.documentElement;
    se.scrollBy({ top: dir * se.clientHeight * 0.8, behavior: 'smooth' });
  }
  function pageSecondary(name) {
    if (!focusEl) return;
    var act = focusEl.getAttribute(name === 'X' ? 'data-pad-x' : 'data-pad-y');
    if (!act) return;
    var A = window.DSDA_PAGE_ACTIONS;
    if (A && typeof A[act] === 'function') A[act](focusEl);
  }
  function pageSettings() {
    var A = window.DSDA_PAGE_ACTIONS;
    if (A && typeof A.settings === 'function') { A.settings(); return; }
    var b = document.getElementById('c-hub-settings');
    if (b) b.click();
  }
  // B in page mode: the open sheet/overlay (settings, avatar, rename) closes
  // before the pad leaves the page.
  function pageDialog() {
    var ds = document.querySelectorAll('[role="dialog"]');
    for (var i = ds.length - 1; i >= 0; i--) {
      var d = ds[i];
      if (d.classList.contains('on') && visible(d)) return d;
    }
    return null;
  }

  /* ---- hint bar (page mode, pad only) ---- */
  var hint = { el: null };
  function hintCss() {
    if (document.getElementById('dsda-pad-hint-css')) return;
    var st = document.createElement('style'); st.id = 'dsda-pad-hint-css';
    st.textContent =
      '#dsda-pad-hint{position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:2147483001;display:flex;gap:10px;align-items:center;' +
      'background:rgba(8,14,28,.92);border:1px solid #2a4370;border-radius:999px;padding:8px 14px;max-width:94vw;' +
      'font:600 11.5px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#c8d4e8;pointer-events:none;white-space:nowrap;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.5),0 0 18px rgba(0,229,255,.12);transition:opacity .25s;opacity:0}' +
      '#dsda-pad-hint.show{opacity:1}' +
      '#dsda-pad-hint .h{display:flex;align-items:center;gap:5px}' +
      '#dsda-pad-hint .g{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 5px;border-radius:5px;' +
      'background:rgba(0,229,255,.12);border:1px solid rgba(0,229,255,.5);color:#00e5ff;font-weight:800;font-size:10.5px}';
    document.head.appendChild(st);
  }
  function hintUpdate() {
    if (!cab.page || !document.body) return;
    if (!hint.el) {
      hintCss();
      hint.el = document.createElement('div');
      hint.el.id = 'dsda-pad-hint';
      hint.el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(hint.el);
    }
    var ps = /054c|playstation|dualsense|dualshock/i.test(padId());
    var GA = ps ? '✕' : 'A', GB = ps ? 'Ⓞ' : 'B', GX = ps ? '▢' : 'X', GY = ps ? 'ⓟ' : 'Y', GS = ps ? '⚙' : '☰';
    var items = [];
    if (focusEl) {
      var x = focusEl.getAttribute('data-pad-x'), y = focusEl.getAttribute('data-pad-y');
      if (x) items.push([GX, x]);
      if (y) items.push([GY, y]);
    }
    items.push([GA, 'Select'], [GB, 'Back'], [GS, 'Settings'], ['L', 'Tab'], ['R', 'Tab']);
    hint.el.innerHTML = items.map(function (it) {
      return '<span class="h"><span class="g">' + it[0] + '</span>' + it[1] + '</span>';
    }).join('');
  }
  function hintShow(on) {
    if (hint.el) hint.el.classList.toggle('show', !!on);
  }

  // 🏠 Guide (Xbox / PS button) → your gamer profile. R3 does the same from menus,
  // because Windows Game Bar / Steam / Android often grab the Guide button first.
  // Mid-run the first press pauses (where the game can) and a second press goes.
  var guideArm = 0, guideLoading = null;
  function goProfile() { releaseAll(); location.href = '/account/'; }
  function loadGuideScript(cb) {
    if (window.DSDAGuide) { cb(); return; }
    if (guideLoading) { guideLoading.push(cb); return; }
    guideLoading = [cb];
    function finishLoad() { var q = guideLoading; guideLoading = null; q.forEach(function (f) { try { f(); } catch (e) {} }); }
    var s = document.createElement('script');
    s.src = '/games/guide-overlay.js?v=9';
    s.onload = finishLoad;
    s.onerror = function () { guideLoading = null; guideArm = performance.now(); toast('🏠', 'Guide', "Couldn't load the guide — press again for your profile", false, 2200); };
    (document.head || document.documentElement).appendChild(s);
    // The JOIN url + game labels come from DSDA.playUrl / DSDA.gameLabel in
    // arcade-social.js (already on every cabinet) — no lazy-load needed here.
  }
  // Returns true when the panel is opening (or about to), false when we fell back
  // to the "press again" toast (a running cabinet we couldn't pause).
  // Rule: the panel only ever shows over a game that is VERIFIED paused — after the
  // pause click/key we wait a beat and check the cabinet's pause screen is up
  // (menuActive). If it isn't, retry once; still not → toast, no panel.
  var guidePending = false;
  function tryPause() {
    var pb = cab.pause && document.querySelector(cab.pause);   // the element, not visible()'s boolean
    if (pb && visible(pb)) { pb.click(); return true; }
    if (typeof cab.START === 'string') { tap(cab.START); return true; }
    return false;
  }
  function openGuideOverlay(fromMenu) {
    var wasRunning = !fromMenu && !menuActive() && !board.open;
    function show(wePaused) {
      var ctx = {
        wePaused: wePaused,
        resume: function () {
          if (!wePaused) return;
          var top = menuTop();
          if (top) { resumeFrom(top); return; }
          if (typeof cab.START === 'string') tap(cab.START);
        },
        goProfile: goProfile,
        openBoard: function () { if (!board.open) openBoard(); }
      };
      loadGuideScript(function () { if (!window.DSDAGuide.isOpen()) window.DSDAGuide.open(ctx); });
    }
    if (!wasRunning) { show(false); return true; }
    if (!tryPause()) { toast('🏠', 'Guide', 'Press again for your profile', true, 1800); return false; }
    // Only cabinets with a registered pause screen can be verified; any cabinet
    // without a "paus" selector in menus falls back to trusting the key.
    // (Dec 12: slipstream, chicken, pipebombs, neon-circuit and blockcrush now
    // all register a real pause screen, so they verify like the rest.)
    var canVerify = (cab.menus || []).some(function (m) { return /paus/i.test(m); });
    if (!canVerify) { show(true); return true; }
    guidePending = true;
    loadGuideScript(function () {});                  // warm the script while we verify
    // Poll for the pause screen instead of one fixed look: fade-in overlays (pipebombs'
    // .ov is 0.25s) read opacity ~0 for the first frames. Only after ~450ms with no menu
    // do we press pause again; pressing again while a pause is still fading in would
    // toggle the game straight back to running.
    var waitMenu = function (ms, done) {
      var t0 = performance.now();
      (function poll() {
        if (menuActive()) return done(true);
        if (performance.now() - t0 >= ms) return done(false);
        setTimeout(poll, 50);
      })();
    };
    waitMenu(450, function (ok) {
      if (ok) { guidePending = false; show(true); return; }
      tryPause();                                      // the first press didn't take (e.g. a phase that ignores P)
      waitMenu(450, function (ok2) {
        guidePending = false;
        if (ok2) { show(true); return; }
        guideArm = performance.now();
        toast('🏠', 'Guide', "Couldn't pause here — press again for your profile", true, 2000);
      });
    });
    return true;
  }
  // Guide = the panel, everywhere (console convention). Profile / Arcade hall
  // are buttons inside it. The 4s "press again = profile" only arms when the
  // panel could NOT open (unpausable run, or the script failed to load), so a
  // Guide press after closing the panel never throws you out of a run.
  function onGuide(name, inMenu) {
    if (cab.page) { if (name === 'GUIDE') { releaseAll(); location.href = m[1] === 'account' ? '/games/' : '/account/'; } return; }
    if (guideLoading || guidePending) return;        // first open still loading/verifying: ignore repeat presses
    if (window.__bbVs && window.__bbVs.active) { toast('🏠', 'Guide', 'Off during versus', true, 1800); return; }
    if (inMenu || board.open) {                      // title / pause / game-over / leaderboards: no run to pause
      if (board.open) closeBoard();
      guideArm = 0; openGuideOverlay(true); return;
    }
    if (name === 'R3') return;                       // an accidental stick click never interrupts a live run
    if (guideArm && performance.now() - guideArm < 4000) { guideArm = 0; goProfile(); return; }
    guideArm = openGuideOverlay(false) ? 0 : performance.now();
  }
  function onButton(name, down) {
    // 🏠 Guide overlay: while it's open it eats the pad (page-mode style focus)
    if (window.DSDAGuide && window.DSDAGuide.isOpen()) { if (window.DSDAGuide.pad(name, down)) return; }
    // 📻 station box: while it's open it eats the pad (🏠 closes it and carries on to the Guide)
    if (radioBoxOpen()) {
      if (down && (name === 'GUIDE' || name === 'R3')) DSDARadio.closePanel();
      else { if (down) { prev['_rp_' + name] = true; DSDARadio.pad(name); } else delete prev['_rp_' + name]; return; }
    }
    if (prev['_rp_' + name] && !down) { delete prev['_rp_' + name]; return; }   // release of a press the box took
    // versus: while a match is live, send only the raw game-action keys
    // (rotate CW/CCW, soft drop, hard drop) so they reach the sim through the
    // cabinet's normal keyboard path. P/Esc/R/Enter are routed through the DO by
    // the versus UI's onKey hook, so skip START/B/menu-confirm/cursor here.
    if (window.__bbVs && window.__bbVs.active) {
      var vkey = cab[name];
      if (vkey && (name === 'A' || name === 'X' || name === 'Y' || name === 'LB' || name === 'B')) send(down ? 'keydown' : 'keyup', vkey);
      prev[name] = down;
      return;
    }
    if (name === 'GUIDE' || name === 'R3') { if (down) onGuide(name, menuActive()); return; }
    // the leaderboard drop-down eats the pad while it's open
    if (board.open) { if (down) boardButton(name); prev['_lb_' + name] = true; return; }
    if (prev['_lb_' + name] && !down) { delete prev['_lb_' + name]; return; }
    // MESSAGES / OSK: the on-screen keyboard + an open message thread eat the pad
    // (down-edges only). OSK.pad / DSDAMessages.handlePad return true if handled.
    if (down && cab.page) {
      if (window.OSK && OSK.isOpen() && OSK.pad(name.toLowerCase())) return;
      if (window.DSDAMessages && DSDAMessages.threadOpen() && DSDAMessages.handlePad(name.toLowerCase())) return;
    }
    // post-run share pill (arcade-social.js): Y = challenge, hold Y = share, while it's showing
    if (name === 'Y') {
      var st = window.DSDA && window.DSDA.shareToast;
      if (st && (st.active() || prev._shareY)) { st.pad(down); prev._shareY = down; return; }
    }
    // page mode: bumpers = tabs, triggers = page scroll, START = settings,
    // X / Y = contextual actions (data-pad-x / data-pad-y on the focus)
    if (cab.page && (name === 'LB' || name === 'RB')) { if (down) pageSwitchTab(name === 'RB' ? 1 : -1); return; }
    if (cab.page && (name === 'LT' || name === 'RT')) { if (down) pagePageScroll(name === 'RT' ? 1 : -1); return; }
    if (cab.page && name === 'START') { if (down) pageSettings(); return; }
    if (cab.page && (name === 'X' || name === 'Y')) { if (down) pageSecondary(name); return; }
    var inMenu = menuActive();
    // ☰ Menu on any menu / pause / game-over screen = live leaderboards
    if (name === 'START' && inMenu) {
      // START on a PAUSE screen resumes (console convention: START toggles pause);
      // on any other menu (title / game over) it opens the live leaderboards.
      // On release, clear the held key (P/Esc): a START that paused the game
      // otherwise never sends its keyup, so held stays 1 and swallows every
      // later keydown (keyMenus cabinets never hit the frame-loop releaseAll).
      var st = menuTop();
      if (st && /pause/i.test((st.id || '') + ' ' + (typeof st.className === 'string' ? st.className : ''))) { if (down) resumeFrom(st); if (!down) send('keyup', cab[name]); return; }
      if (down && !cab.page) openBoard(); if (!down) send('keyup', cab[name]); return;
    }
    if (name === 'B' && inMenu) {
      var mt = menuTop();
      if (/pause/i.test((mt.id || '') + ' ' + (typeof mt.className === 'string' ? mt.className : ''))) { if (down) resumeFrom(mt); if (!down) send('keyup', cab[name]); return; }
    }
    if (name === 'START' && cab.pause && !inMenu) {
      if (down) { var pb = document.querySelector(cab.pause); if (pb && visible(pb)) pb.click(); }
      return;
    }
    if (inMenu && !keyMenu()) {
      // anti-mash: A held over from gameplay (hard drop, flap…) can't fire a menu that just appeared
      if (name === 'A' && !cur.down) { if (down && performance.now() - menuSince > 500) selectFocused(); return; }
      if (name === 'B') { if (down) goBack(); return; }
    }
    if (typing()) return;
    if (name === 'BACK') {
      // tap Select = next station (on release), hold Select = the 📻 station box (frame loop)
      if (down && radioOk()) { prev._radio = true; prev._selAt = performance.now(); return; }
      if (!down && prev._radio) { delete prev._radio; var tapped = prev._selAt; prev._selAt = 0; if (tapped) radioNext(); return; }
    }
    if (cab.cursor && name === 'A') { cursorButton(down); return; }
    if (cab.analog && window.DSDAPadGame && !inMenu && window.DSDAPadGame.button(name, down)) return;
    if (name === 'A' || name === 'START') {
      if (down && confirmMenu()) { prev['_confirmed_' + name] = true; return; }
      if (!down && prev['_confirmed_' + name]) { delete prev['_confirmed_' + name]; return; }
    }
    var key = cab[name];
    if (!key) return;
    send(down ? 'keydown' : 'keyup', key);
  }

  // ---- pad ownership: only the ds-da.ca page you're actually using reads the pad ----
  // A pad is global: every open ds-da.ca tab/WebView sees the same button presses. Background
  // WebViews (Fundy tabs, Android) keep running rAF and may never get visibilitychange, so an
  // old DropBlock page kept reacting to presses made in Bioblocks (its game-over SHARE prompt
  // popped over the game). The page the player last touched/focused/opened owns the pad;
  // every other page goes deaf until it gets a real interaction of its own.
  var PAD_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);
  var padOwner = PAD_ID, padBC = null;
  function claimPad() {
    if (padOwner === PAD_ID && claimPad.at && Date.now() - claimPad.at < 500) return;
    claimPad.at = Date.now(); padOwner = PAD_ID;
    try { localStorage.setItem('dsda-pad-owner', PAD_ID + '|' + Date.now()); } catch (e) {}
    try { if (padBC) padBC.postMessage(PAD_ID); } catch (e) {}
  }
  function lostPad(id) {
    if (!id || id === PAD_ID) return;
    padOwner = id; releaseAll();
    if (cur.down) cursorButton(false);
  }
  try { padBC = new BroadcastChannel('dsda-pad'); padBC.onmessage = function (e) { lostPad(e.data); }; } catch (e) {}
  window.addEventListener('storage', function (e) { if (e.key === 'dsda-pad-owner' && e.newValue) lostPad(e.newValue.split('|')[0]); });
  function ownsPad() { return !document.hidden && padOwner === PAD_ID; }
  ['pointerdown', 'touchstart', 'keydown'].forEach(function (t) {
    window.addEventListener(t, function (e) { if (e.isTrusted) claimPad(); }, { passive: true, capture: true });
  });
  window.addEventListener('focus', claimPad);
  window.addEventListener('pageshow', claimPad);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) claimPad(); });
  claimPad();

  function frame() {
    if (!ownsPad()) {
      if (active !== null) { releaseAll(); active = null; prev = {}; stickDir = {}; }
      requestAnimationFrame(frame);
      return;
    }
    var gp = readPads();
    try { diagTick(gp); } catch (e) {}
    if (!gp) {
      if (active !== null) { releaseAll(); active = null; prev = {}; stickDir = {}; }
      hintShow(false);
      requestAnimationFrame(frame);
      return;
    }
    active = true;
    // padMode: any live pad input keeps the on-screen touch pad hidden. The
    // reveal press itself counts (checked before it's swallowed below), so the
    // bar hides in the same frame the pad first appears.
    if (!document.documentElement.classList.contains('dsda-pad')) {
      var padLive = false;
      for (var pn in BTN) { if (pressed(gp, BTN[pn])) { padLive = true; break; } }
      if (!padLive) { for (var pi = 0; pi < gp.axes.length; pi++) { if (Math.abs(gp.axes[pi] || 0) > OFF) { padLive = true; break; } } }
      if (padLive) padMode(true);
    }
    // the profile's bottom hint bar is retired (Bender: it covered the stat strip); the connect toast lists the controls
    if (!announced) {
      announced = true;
      toast(cab.page ? '🎮 Controller · A = select · B = back · LB/RB = tabs · right stick = scroll'
          : cab.analog && window.DSDAPadGame ? window.DSDAPadGame.toast
          : cab.cursor ? '🎮 Controller connected · stick = cursor · hold A = click · ☰ = boards · Select = radio (hold = stations) · 🏠 = profile'
                       : '🎮 Controller connected · A = select · B = back · ☰ = pause / boards · Select = radio (hold = stations) · 🏠 = profile');
      // the reveal press is swallowed: mark everything currently down as seen
      Object.keys(BTN).forEach(function (n) { prev[n] = pressed(gp, BTN[n]); });
    }

    // buttons (D-pad handled with the stick below)
    ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'BACK', 'START', 'R3', 'GUIDE'].forEach(function (n) {
      var p = pressed(gp, BTN[n]);
      if (p !== !!prev[n]) { prev[n] = p; onButton(n, p); }
    });

    var now = performance.now();
    var dt = Math.min(0.05, (now - (frame.last || now)) / 1000); frame.last = now;

    // hold Select ≥ 450 ms = 📻 station box (Select + ☰ is the pad readout combo: no box)
    if (prev._selAt) {
      if (pressed(gp, BTN.START)) prev._selAt = 0;
      else if (now - prev._selAt >= 450) { prev._selAt = 0; if (!radioBox()) radioNext(); }
    }
    // ---- 📻 STATION BOX directions (edge + hold-repeat) ----
    if (radioBoxOpen()) {
      if (focusEl) setFocus(null);
      var rx0 = gp.axes[0] || 0, ry0 = gp.axes[1] || 0;
      var rd = {
        left: pressed(gp, BTN.LEFT) || rx0 < -ON, right: pressed(gp, BTN.RIGHT) || rx0 > ON,
        up: pressed(gp, BTN.UP) || ry0 < -ON, down: pressed(gp, BTN.DOWN) || ry0 > ON
      };
      ['left', 'right', 'up', 'down'].forEach(function (d) { if (prev['dir_' + d]) { prev['dir_' + d] = false; send('keyup', (cab.dirKeys && cab.dirKeys[d]) || d); } });
      Object.keys(rd).forEach(function (d) {
        var k = '_rd_' + d;
        if (rd[d] && !prev[k]) { prev[k] = now + 300; DSDARadio.pad(d.toUpperCase()); }
        else if (rd[d] && now >= prev[k]) { prev[k] = now + 140; DSDARadio.pad(d.toUpperCase()); }
        else if (!rd[d]) prev[k] = 0;
      });
      requestAnimationFrame(frame); return;
    }

    // ---- 🏠 GUIDE PANEL directions (edge + hold-repeat) ----
    // While the panel is open it owns the D-pad / left stick too, not just the
    // buttons: nothing reaches the game or its pause menu behind it.
    if (window.DSDAGuide && window.DSDAGuide.isOpen()) {
      if (focusEl) setFocus(null);                    // one focus ring on screen: the panel's (the game's menu ring comes back on close)
      var gx = gp.axes[0] || 0, gy = gp.axes[1] || 0;
      var gd = {
        left: pressed(gp, BTN.LEFT) || gx < -ON, right: pressed(gp, BTN.RIGHT) || gx > ON,
        up: pressed(gp, BTN.UP) || gy < -ON, down: pressed(gp, BTN.DOWN) || gy > ON
      };
      ['left', 'right', 'up', 'down'].forEach(function (d) { if (prev['dir_' + d]) { prev['dir_' + d] = false; send('keyup', (cab.dirKeys && cab.dirKeys[d]) || d); } });
      Object.keys(gd).forEach(function (d) {
        var k = '_gd_' + d, nm = d.toUpperCase();
        if (gd[d] && !prev[k]) { prev[k] = now + 300; window.DSDAGuide.pad(nm, true); }
        else if (gd[d] && now >= prev[k]) { prev[k] = now + 140; window.DSDAGuide.pad(nm, true); }
        else if (!gd[d]) prev[k] = 0;
      });
      requestAnimationFrame(frame); return;
    }
    // ---- MESSAGES / OSK directions (edge + hold-repeat) ----
    // the OSK + an open message thread aren't "menus" in menuActive(), so route
    // the D-pad to them before the menu branch.
    if (cab.page && ((window.OSK && OSK.isOpen()) || (window.DSDAMessages && DSDAMessages.threadOpen()))) {
      var mdo = {
        left: pressed(gp, BTN.LEFT) || (gp.axes[0] || 0) < -ON, right: pressed(gp, BTN.RIGHT) || (gp.axes[0] || 0) > ON,
        up: pressed(gp, BTN.UP) || (gp.axes[1] || 0) < -ON, down: pressed(gp, BTN.DOWN) || (gp.axes[1] || 0) > ON
      };
      var msgR = (window.OSK && OSK.isOpen()) ? function (d) { OSK.pad(d); } : function (d) { DSDAMessages.handlePad(d); };
      Object.keys(mdo).forEach(function (d) {
        var k = '_msg_' + d;
        if (mdo[d] && !prev[k]) { prev[k] = now + 220; msgR(d); }
        else if (mdo[d] && now >= prev[k]) { prev[k] = now + 130; msgR(d); }
        else if (!mdo[d]) prev[k] = 0;
      });
    }
    // ---- menu-mode / leaderboard directions (edge + hold-repeat) ----
    // while the on-screen keyboard or a message thread has the pad, the page behind it doesn't move
    var msgOwns = cab.page && ((window.OSK && OSK.isOpen()) || (window.DSDAMessages && DSDAMessages.threadOpen()));
    var inMenu = !board.open && menuActive() && !keyMenu() && !msgOwns;
    if (board.open || inMenu) {
      var mx0 = gp.axes[0] || 0, my0 = gp.axes[1] || 0;
      var md = {
        left: pressed(gp, BTN.LEFT) || mx0 < -ON, right: pressed(gp, BTN.RIGHT) || mx0 > ON,
        up: pressed(gp, BTN.UP) || my0 < -ON, down: pressed(gp, BTN.DOWN) || my0 > ON
      };
      // drop every key still held from gameplay (arrows AND held buttons — e.g. B = soft drop
      // held through a top-out must not stay "down" into the next game)
      ['left', 'right', 'up', 'down'].forEach(function (d) { if (prev['dir_' + d]) { prev['dir_' + d] = false; send('keyup', (cab.dirKeys && cab.dirKeys[d]) || d); } });
      if (!frame.wasMenu) releaseAll();
      frame.wasMenu = true;
      Object.keys(md).forEach(function (d) {
        var k = '_m_' + d;
        if (md[d] && !prev[k]) { prev[k] = now + 380; (board.open ? boardDir : (cab.page ? spatialNext : moveFocus))(d); }
        else if (md[d] && now >= prev[k]) { prev[k] = now + 140; (board.open ? boardDir : (cab.page ? spatialNext : moveFocus))(d); }
        else if (!md[d]) prev[k] = 0;
      });
      if (inMenu) {
        ensureFocus();
        var ry = gp.axes[3] || 0;
        if (Math.abs(ry) > 0.2) { var sc = menuScroller(menuTop()); if (sc) sc.scrollTop += ry * Math.abs(ry) * 1400 * dt; }
      }
      // menus are highlight-only: the aimer hides and stays out of the way until gameplay
      if (cab.cursor) {
        if (cur.down) cursorButton(false);
        if (cur.on) { cur.on = false; cur.movedAt = 0; drawCursor(); }
      }
      requestAnimationFrame(frame); return;
    } else { frame.wasMenu = false; if (focusEl && !menuActive()) setFocus(null); }
    if (cab.analog && window.DSDAPadGame) {
      window.DSDAPadGame.frame({ lx: gp.axes[0] || 0, ly: gp.axes[1] || 0, rx: gp.axes[2] || 0, ry: gp.axes[3] || 0,
        dx: (pressed(gp, BTN.RIGHT) ? 1 : 0) - (pressed(gp, BTN.LEFT) ? 1 : 0),
        dy: (pressed(gp, BTN.UP) ? 1 : 0) - (pressed(gp, BTN.DOWN) ? 1 : 0) }, dt);
      requestAnimationFrame(frame); return;
    }
    if (cab.cursor) {
      // left stick: fast cursor (squared response), right stick: fine aim
      var sz = Math.min(innerWidth, innerHeight);
      var dz = function (v) { return Math.abs(v) < 0.15 ? 0 : (v - Math.sign(v) * 0.15) / 0.85; };
      var lx = dz(gp.axes[0]), ly = dz(gp.axes[1]), rx = dz(gp.axes[2]), ry = dz(gp.axes[3]);
      var fast = 1.5 * sz, fine = 0.22 * sz;
      var mx = (lx * Math.abs(lx)) * fast + rx * fine, my = (ly * Math.abs(ly)) * fast + ry * fine;
      if (cab.dpad === 'cursor' && !inMenu) {
        var nudge = 0.12 * sz;
        if (pressed(gp, BTN.LEFT)) mx -= nudge; if (pressed(gp, BTN.RIGHT)) mx += nudge;
        if (pressed(gp, BTN.UP)) my -= nudge; if (pressed(gp, BTN.DOWN)) my += nudge;
      }
      if (mx || my) cursorMove(mx * dt, my * dt);
      if (cur.on && !cur.down && now - cur.shownAt > 6000) { cur.on = false; drawCursor(); }
      if (cab.dpad === 'cursor' || inMenu) { requestAnimationFrame(frame); return; }
    }

    // directions: D-pad (all four) OR left stick (allowed directions only)
    var ax = cab.cursor ? 0 : (gp.axes[0] || 0), ay = cab.cursor ? 0 : (gp.axes[1] || 0);
    var allow = cab.stick || 'all';
    function stick(dir, v) {
      var ok = allow === 'all' || (allow !== 'none' && (dir === 'left' || dir === 'right' || (allow === 'lrd' && dir === 'down')));
      if (!ok) return false;
      stickDir[dir] = stickDir[dir] ? v > OFF : v > ON;
      return stickDir[dir];
    }
    var dirs = {
      left: pressed(gp, BTN.LEFT) || stick('left', -ax),
      right: pressed(gp, BTN.RIGHT) || stick('right', ax),
      up: pressed(gp, BTN.UP) || stick('up', -ay),
      down: pressed(gp, BTN.DOWN) || stick('down', ay)
    };
    Object.keys(dirs).forEach(function (d) {
      var p = dirs[d] && !typing();
      if (p !== !!prev['dir_' + d]) {
        prev['dir_' + d] = p; send(p ? 'keydown' : 'keyup', (cab.dirKeys && cab.dirKeys[d]) || d);
        if (p) rep[d] = now + 220;   // first repeat after a short delay, like a keyboard
      } else if (p && cab.repeat && cab.repeat.indexOf(d) >= 0 && now >= (rep[d] || 0)) {
        // held: repeat. D-pad = 30/s; stick = 6..34/s by tilt, so a slight tilt aims finely.
        var mag = (d === 'left' || d === 'right') ? Math.abs(ax) : Math.abs(ay);
        var viaPad = pressed(gp, BTN[d.toUpperCase()]);
        var hz = viaPad ? 30 : 6 + 28 * Math.max(0, Math.min(1, (mag - OFF) / (1 - OFF)));
        // catch up when frames are slow (heavy cabinet / weak phone): the turn rate
        // follows the clock, not the frame rate — capped so a long hitch can't spin
        var step = 1000 / hz, n = 0;
        if (!rep[d] || now - rep[d] > 250) rep[d] = now;
        while (now >= rep[d] && n < 6) { repeatKey(d); rep[d] += step; n++; }
      }
    });

    requestAnimationFrame(frame);
  }

  window.addEventListener('blur', function () { releaseAll(); if (cur.down) cursorButton(false); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) releaseAll(); });
  window.addEventListener('gamepaddisconnected', function () { releaseAll(); hintShow(false); padMode(false); });
  // last input wins: a REAL finger touch (isTrusted) hands control back to the thumbs
  window.addEventListener('touchstart', function (e) {
    if (e.isTrusted) padMode(false);
  }, { passive: true, capture: true });
  requestAnimationFrame(frame);

  /* ==================== controller readout (diagnostics) ====================
     ?pad=1 on any cabinet, or hold Select + ☰ for 1.5s: shows every connected pad
     raw (id, mapping, axes, buttons), what this file decoded, the keys it sent, and
     any key events the page got that did NOT come from here (isTrusted — e.g. an OS
     turning a thumbstick into arrow keys). Screenshot it to diagnose a pad. */
  var diag = { on: /[?&]pad=1\b/.test(location.search), el: null, sent: [], native: [], comboAt: 0 };
  var _send0 = send;
  send = function (type, name) { if (diag.on && type === 'keydown') { diag.sent.unshift(name); diag.sent.length = Math.min(diag.sent.length, 8); } return _send0(type, name); };
  ['keydown'].forEach(function (t) {
    window.addEventListener(t, function (e) {
      if (!diag.on || !e.isTrusted) return;
      diag.native.unshift(e.code + (e.repeat ? '(r)' : '')); diag.native.length = Math.min(diag.native.length, 8);
    }, true);
  });
  function diagTick(gp) {
    var combo = gp && pressed(gp, BTN.BACK) && pressed(gp, BTN.START);
    if (combo) { if (!diag.comboAt) diag.comboAt = performance.now(); else if (performance.now() - diag.comboAt > 1500) { diag.on = !diag.on; diag.comboAt = 1e15; } }
    else diag.comboAt = 0;
    if (!diag.on) { if (diag.el) diag.el.style.display = 'none'; return; }
    if (!diag.el) {
      diag.el = document.createElement('pre'); diag.el.id = 'dsda-pad-diag';
      diag.el.style.cssText = 'position:fixed;left:8px;top:8px;z-index:2147483003;margin:0;padding:10px 12px;max-width:min(560px,96vw);max-height:80vh;overflow:auto;' +
        'background:rgba(4,8,16,.92);color:#9dff20;font:11px/1.45 ui-monospace,Menlo,Consolas,monospace;border:1px solid #00e5ff;border-radius:10px;pointer-events:none;white-space:pre-wrap';
      document.body.appendChild(diag.el);
    }
    diag.el.style.display = '';
    var raw = navigator.getGamepads ? navigator.getGamepads() : [], out = ['🎮 PAD READOUT  (Select+☰ 1.5s to hide)  cabinet: ' + (m && m[1])];
    for (var i = 0; i < raw.length; i++) {
      var g = raw[i]; if (!g) continue;
      var b = []; for (var k = 0; k < g.buttons.length; k++) if (g.buttons[k] && (g.buttons[k].pressed || g.buttons[k].value > 0.5)) b.push(k);
      out.push('#' + i + ' ' + (g.mapping || 'NON-standard') + ' · ' + String(g.id).slice(0, 48));
      out.push('   axes  ' + Array.prototype.map.call(g.axes, function (v, k) { return k + ':' + (v >= 0 ? ' ' : '') + v.toFixed(2); }).join(' '));
      out.push('   btns  ' + (b.length ? b.join(',') : '–') + '   hat ' + JSON.stringify(hat(g)));
    }
    if (gp) {
      var d = { up: pressed(gp, BTN.UP), down: pressed(gp, BTN.DOWN), left: pressed(gp, BTN.LEFT), right: pressed(gp, BTN.RIGHT) };
      out.push('decoded  D-pad ' + Object.keys(d).filter(function (k) { return d[k]; }).join('+') + '   stick x ' + gp.axes[0].toFixed(2) + ' y ' + gp.axes[1].toFixed(2) +
        '   R ' + gp.axes[2].toFixed(2) + ',' + gp.axes[3].toFixed(2));
    }
    out.push('sent by gamepad.js  ' + (diag.sent.join(' ') || '–'));
    out.push('NATIVE keys (not from us)  ' + (diag.native.join(' ') || '–'));
    diag.el.textContent = out.join('\n');
  }

  // ---- 🏠 Guide for keyboard / mouse / touch (no controller needed) ----
  // Keyboard: ` (Backquote) or Home opens it from anywhere, through the same
  // pause-verified path as the pad's Guide button (G is taken by Hustlers).
  // Touch / mouse: a small 🏠 GUIDE pill shows only while a menu, pause or
  // game-over screen is up, so it never covers a live run's HUD: pause first,
  // then Guide, like a console. Hidden on hub pages, in versus, with a pad in
  // use (the pad has its own button), and while the panel/boards are open.
  if (!cab.page) {
    window.addEventListener('keydown', function (e) {
      if (!e.isTrusted || e.repeat || (e.code !== 'Backquote' && e.code !== 'Home')) return;
      if (window.DSDAGuide && window.DSDAGuide.isOpen()) return;          // the panel handles its own keys
      var t = e.target; if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault(); e.stopImmediatePropagation();
      onGuide('GUIDE', menuActive());
    }, true);
    var pill = null;
    // Corner placement: default top-right, but the pill must never cover a
    // cabinet's own top controls (angry-nerds/dragon-slalom mute, blockcrush
    // top buttons, neon-circuit pause). Probe both corners for interactive
    // elements; flip to top-left if the right is occupied, and if BOTH corners
    // are covered (full-width top bar) drop the pill below the barrier.
    var pillPos = function () {
      var W = window.innerWidth;
      var probe = function (xs) {
        for (var i = 0; i < xs.length; i++) {
          var els = document.elementsFromPoint(xs[i][0], xs[i][1]) || [];
          for (var j = 0; j < els.length; j++) {
            var t = els[j];
            if (t === pill) continue;
            if (t.closest && t.closest('button, a, [role="button"], input, select')) return t;
          }
        }
        return null;
      };
      // sample the pill's whole footprint (it is ~90x30 at the corner), not just its centre
      var rightHit = probe([[W - 20, 20], [W - 45, 25], [W - 70, 25], [W - 45, 35]]);
      var leftHit = probe([[20, 20], [45, 25], [70, 25], [45, 35]]);
      if (!rightHit) return { side: 'right', top: 10 };
      if (!leftHit) return { side: 'left', top: 10 };
      var h = Math.max(rightHit.getBoundingClientRect().bottom, leftHit.getBoundingClientRect().bottom);
      var top = h + 8;
      if (top > window.innerHeight * 0.4) top = 10;  // clamp: never bury the pill mid-screen — fall back to top-right
      return { side: 'right', top: top };
    };
    var pillTick = function () {
      var show = document.body && !document.hidden && menuActive() && !board.open && !guideLoading && !guidePending &&
        !(window.DSDAGuide && window.DSDAGuide.isOpen()) && !(window.__bbVs && window.__bbVs.active) &&
        !document.documentElement.classList.contains('dsda-pad');
      var pos = show ? pillPos() : null;
      if (show && !pill) {
        pill = document.createElement('button');
        pill.id = 'dsda-guide-pill'; pill.type = 'button'; pill.textContent = '🏠 GUIDE';
        pill.setAttribute('aria-label', 'Open the Guide (profile, friends, leaderboards)');
        pill.style.cssText = 'position:fixed;top:calc(10px + env(safe-area-inset-top,0px));z-index:2147482500;' +
          'padding:7px 14px;border-radius:999px;border:1px solid rgba(108,255,178,.45);background:rgba(6,14,20,.82);color:#ffd54a;' +
          'font:800 12px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;letter-spacing:.08em;cursor:pointer;' +
          '-webkit-tap-highlight-color:transparent;backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);box-shadow:0 4px 18px rgba(0,0,0,.35)';
        // pointerdown, not click: some cabinets eat clicks on their menu layer
        pill.addEventListener('pointerdown', function (e) { e.preventDefault(); e.stopPropagation(); onGuide('GUIDE', true); });
        pill.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); });
        document.body.appendChild(pill);
      }
      if (pill) {
        pill.style.display = show ? '' : 'none';
        if (show) {
          var inset = pos.side === 'right' ? 'env(safe-area-inset-right,0px)' : 'env(safe-area-inset-left,0px)';
          pill.style.right = pos.side === 'right' ? 'calc(10px + ' + inset + ')' : 'auto';
          pill.style.left = pos.side === 'left' ? 'calc(10px + ' + inset + ')' : 'auto';
          pill.style.top = 'calc(' + pos.top + 'px + env(safe-area-inset-top,0px))';
        }
      }
    };
    setInterval(pillTick, 400);
  }

  window.DSDAGamepad = { cabinet: m[1], layout: cab, releaseAll: releaseAll, padMode: padMode, cursor: function () { return { x: cur.x, y: cur.y, on: cur.on, down: !!cur.down }; },
    cursorTo: function (x, y) { if (cab.cursor) cursorMove(x - cur.x, y - cur.y); },
    menu: function () { var t = menuTop(); return t ? { top: t.id || t.className, focus: focusEl ? (focusEl.id || (focusEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24)) : null } : null; },
    boards: function () { return { open: board.open, tabs: board.tabs.slice(), tab: board.tab, rows: board.el ? board.el.querySelectorAll('.row').length : 0 }; },
    spatialNext: spatialNext, rumble: pageRumble, tabSwitched: pageTabSwitched,
    guide: function () { onGuide('GUIDE', menuActive()); } };
})();
