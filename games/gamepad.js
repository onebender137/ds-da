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
    p: ['KeyP', 'p'], q: ['KeyQ', 'q'], r: ['KeyR', 'r'], t: ['KeyT', 't'], x: ['KeyX', 'x'],
    bl: ['BracketLeft', '['], br: ['BracketRight', ']']
  };

  // ---- standard gamepad button indices ----
  var BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 };

  // ---- per-cabinet layouts (keyed by /games/<folder>/) ----
  // stick: which directions the LEFT STICK may send ('lr' = left/right only,
  //        'lrd' = no up — DropBlock's Up is HARD DROP, a sloppy stick must not
  //        fire it; 'all'). The D-pad always sends all four.
  var CABS = {
    dropblock: {
      stick: 'lrd', A: 'space', B: 'esc', START: 'p', BACK: 'm',
      confirm: [{ sel: '#scores', key: 'esc' }, { sel: '#menu', key: 'enter' }]
    },
    shatterblock: {
      stick: 'lr', A: 'space', B: 'esc', START: 'p', BACK: 'm',
      confirm: [{ sel: '#scores', key: 'esc' }, { sel: '#menu', key: 'enter' }]
    },
    slipstream: {
      stick: 'lr', A: 'space', B: 'esc', START: 'enter',
      confirm: [{ sel: '#scores', key: 'esc' }, { sel: '#menu', key: 'enter' }]
    },
    tappycat: {
      stick: 'none', A: 'space', RT: 'space',
      confirm: ['#restart-btn', '#start-btn']
    },
    'cookie-frog': {
      stick: 'all', A: 'enter', B: 'esc', START: 'p', BACK: 'm',
      confirm: ['#btnResume', '#btnAgain', '#btnPlay']
    },
    chicken: {
      stick: 'all', A: 'enter', B: 'esc', START: 'p', BACK: 'm',
      confirm: ['#btn-resume', '#btn-next', '#btn-retry', '#btn-replay', '#btn-win-again', '#btn-play']
    },
    pipebombs: {
      stick: 'all', A: 'space', X: 'x', B: 'esc', START: 'p', BACK: 'm',
      confirm: ['#btnResume', '#btnNext', '#btnRetry', '#btnEndless', '#btnStart']
    },
    'dragon-slalom': {
      stick: 'all', A: 'space', RT: 'shift', START: 'p', BACK: 'm',
      confirm: ['#resumeBtn', '#againBtn', '#startBtn']
    },
    'neon-circuit': {
      // KEY_ALIAS: up=gas, down=brake, space/shift=drift, e/t=turbo, f/x=fire, q=oil
      stick: 'all', A: 'up', RT: 'up', LT: 'down', B: 'space', X: 'e', Y: 'f', RB: 'q',
      START: 'p', BACK: 'm', LB: 'bl',
      confirm: [{ sel: '.screen.show', key: 'enter' }]
    }
  };

  var m = location.pathname.match(/\/games\/([^\/]+)\//);
  var cab = m && CABS[m[1]];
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
  function tap(name) { send('keydown', name); setTimeout(function () { send('keyup', name); }, 60); }
  function releaseAll() { Object.keys(held).forEach(function (n) { held[n] = 1; send('keyup', n); }); }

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
    var t = document.createElement('div');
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
    var ax = 0, ay = 0;
    list.forEach(function (gp) {
      var x = gp.axes[0] || 0, y = gp.axes[1] || 0;
      if (Math.abs(x) > Math.abs(ax)) ax = x;
      if (Math.abs(y) > Math.abs(ay)) ay = y;
    });
    return {
      axes: [ax, ay],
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

  function onButton(name, down) {
    if (typing()) return;
    if (name === 'A' || name === 'START') {
      if (down && confirmMenu()) { prev['_confirmed_' + name] = true; return; }
      if (!down && prev['_confirmed_' + name]) { delete prev['_confirmed_' + name]; return; }
    }
    var key = cab[name];
    if (!key) return;
    send(down ? 'keydown' : 'keyup', key);
  }

  function frame() {
    var gp = readPads();
    if (!gp) {
      if (active !== null) { releaseAll(); active = null; prev = {}; stickDir = {}; }
      requestAnimationFrame(frame);
      return;
    }
    active = true;
    if (!announced) {
      announced = true;
      toast('🎮 Controller connected · A = action · Start = play / pause');
      // the reveal press is swallowed: mark everything currently down as seen
      Object.keys(BTN).forEach(function (n) { prev[n] = pressed(gp, BTN[n]); });
    }

    // buttons (D-pad handled with the stick below)
    ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'BACK', 'START'].forEach(function (n) {
      var p = pressed(gp, BTN[n]);
      if (p !== !!prev[n]) { prev[n] = p; onButton(n, p); }
    });

    // directions: D-pad (all four) OR left stick (allowed directions only)
    var ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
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
      if (p !== !!prev['dir_' + d]) { prev['dir_' + d] = p; send(p ? 'keydown' : 'keyup', d); }
    });

    requestAnimationFrame(frame);
  }

  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', function () { if (document.hidden) releaseAll(); });
  window.addEventListener('gamepaddisconnected', function () { releaseAll(); });
  requestAnimationFrame(frame);

  window.DSDAGamepad = { cabinet: m[1], layout: cab, releaseAll: releaseAll };
})();
