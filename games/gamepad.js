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
    bl: ['BracketLeft', '['], br: ['BracketRight', ']'],
    w: ['KeyW', 'w'], s: ['KeyS', 's'], c: ['KeyC', 'c'], v: ['KeyV', 'v'], g: ['KeyG', 'g'], h: ['KeyH', 'h'],
    tab: ['Tab', 'Tab'], backspace: ['Backspace', 'Backspace']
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
    },

    /* ---- phase 2 ----
       cursor: a virtual mouse. Left stick = fast cursor, right stick = fine aim,
       hold A = mouse button (press / drag / release, menus too). dpad: 'cursor'
       nudges the cursor; 'keys' sends arrows like phase 1. */
    stunts: {
      // keys only (Escape = quit to menu here, so B is a trick, never Escape)
      stick: 'all', A: 'space', X: 'a', Y: 'w', B: 's', RB: 'd', LB: 'r', BACK: 't',
      confirm: ['#goAgain', '#startBtn']
    },
    'angry-nerds': { cursor: true, dpad: 'cursor', BACK: 'm' },
    'poke-it': { cursor: true, dpad: 'cursor' },
    'plumber-bob': { cursor: true, dpad: 'cursor' },
    // Machine Elves (popper/machine-elves.html): NOT a cursor game — a cursor you point at
    // the target is an aimbot (Angel137, Dec 3). Stick / D-pad ← → turn the wand like the
    // keyboard (held = auto-repeat; slight tilt = slow fine aim), hold A = charge,
    // release = fire. Menus: ↑↓ + A. Start pauses.
    popper: { stick: 'lr', A: 'space', B: 'esc', START: 'p', BACK: 'm', repeat: ['left', 'right'] },
    blockcrush: { cursor: true, dpad: 'cursor', B: 'esc', BACK: 'm' },
    hustlers: {
      // D-pad ←→ nudge aim, ↑↓ power; X = hold to charge the shot; LB/RB = fine aim (Shift)
      cursor: true, dpad: 'keys', X: 'space', LB: 'shift', RB: 'shift', Y: 'c', B: 'esc', BACK: 'm'
    },
    links: {
      // D-pad ↑↓ = club; X = shot; LB/RB = club −/+; Y = target cam; B = pause
      cursor: true, dpad: 'keys', X: 'space', LB: 'q', RB: 'e', Y: 't', B: 'esc', BACK: 'v'
    },
    beaverz: {
      // D-pad = move / aim; X = hold to charge; RB = jump, LB = backflip; Y = weapons; B = pause
      cursor: true, dpad: 'keys', X: 'space', RB: 'enter', LB: 'shift', Y: 'tab', B: 'esc', BACK: 'm'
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
  function repeatKey(name) {   // an OS-style auto-repeat keydown (e.repeat = true)
    var k = KEY[name]; if (!k || !held[name]) return;
    var ev = new KeyboardEvent('keydown', { key: k[1], code: k[0], bubbles: true, cancelable: true, repeat: true });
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
    cur.on = true; cur.shownAt = performance.now();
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
    var st = R.manifest.stations && R.manifest.stations[R.station];
    var nm = (st && st.name) || 'DSDA Radio', fq = st && st.frequency ? String(st.frequency) : '';
    toast('📻 ' + nm + (fq && nm.indexOf(fq) < 0 ? ' · ' + fq : ''));
    setTimeout(function () { if (!R.playing) toast('🔇 Tap the screen once to let the radio play'); }, 1200);
    return true;
  }

  function onButton(name, down) {
    if (typing()) return;
    if (name === 'BACK') {
      if (down && radioNext()) { prev._radio = true; return; }
      if (!down && prev._radio) { delete prev._radio; return; }
    }
    if (cab.cursor && name === 'A') { cursorButton(down); return; }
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
      toast(cab.cursor ? '🎮 Controller connected · stick = cursor · hold A = click / drag · Select = radio'
                       : '🎮 Controller connected · A = action · Start = play / pause · Select = radio');
      // the reveal press is swallowed: mark everything currently down as seen
      Object.keys(BTN).forEach(function (n) { prev[n] = pressed(gp, BTN[n]); });
    }

    // buttons (D-pad handled with the stick below)
    ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'BACK', 'START'].forEach(function (n) {
      var p = pressed(gp, BTN[n]);
      if (p !== !!prev[n]) { prev[n] = p; onButton(n, p); }
    });

    var now = performance.now();
    var dt = Math.min(0.05, (now - (frame.last || now)) / 1000); frame.last = now;
    if (cab.cursor) {
      // left stick: fast cursor (squared response), right stick: fine aim
      var sz = Math.min(innerWidth, innerHeight);
      var dz = function (v) { return Math.abs(v) < 0.15 ? 0 : (v - Math.sign(v) * 0.15) / 0.85; };
      var lx = dz(gp.axes[0]), ly = dz(gp.axes[1]), rx = dz(gp.axes[2]), ry = dz(gp.axes[3]);
      var fast = 1.5 * sz, fine = 0.22 * sz;
      var mx = (lx * Math.abs(lx)) * fast + rx * fine, my = (ly * Math.abs(ly)) * fast + ry * fine;
      if (cab.dpad === 'cursor') {
        var nudge = 0.12 * sz;
        if (pressed(gp, BTN.LEFT)) mx -= nudge; if (pressed(gp, BTN.RIGHT)) mx += nudge;
        if (pressed(gp, BTN.UP)) my -= nudge; if (pressed(gp, BTN.DOWN)) my += nudge;
      }
      if (mx || my) cursorMove(mx * dt, my * dt);
      if (cur.on && !cur.down && now - cur.shownAt > 6000) { cur.on = false; drawCursor(); }
      if (cab.dpad === 'cursor') { requestAnimationFrame(frame); return; }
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
        prev['dir_' + d] = p; send(p ? 'keydown' : 'keyup', d);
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
  window.addEventListener('gamepaddisconnected', function () { releaseAll(); });
  requestAnimationFrame(frame);

  window.DSDAGamepad = { cabinet: m[1], layout: cab, releaseAll: releaseAll, cursor: function () { return { x: cur.x, y: cur.y, on: cur.on, down: !!cur.down }; },
    cursorTo: function (x, y) { if (cab.cursor) cursorMove(x - cur.x, y - cur.y); } };
})();
