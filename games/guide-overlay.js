/* DSDA Arcade — 🏠 Guide overlay (Phase 4.1).
 *
 * Lazy-loaded by gamepad.js on the FIRST Guide/R3-in-run press (NOT on page
 * load). Opens a 360px slide-in panel on the right, over the (paused) game:
 *   you (handle + avatar) · friends online (+ JOIN) · unread + latest thread
 *   (+ quick-chat chips) · Profile / Arcade hall / Resume.
 *
 * Contract (consumed by gamepad.js):
 *   window.DSDAGuide.open({ wePaused, resume, goProfile })
 *   window.DSDAGuide.isOpen()          -> bool
 *   window.DSDAGuide.pad(name, down)   -> true if the overlay handled it
 *   window.DSDAGuide.close()
 *
 * While open, the panel EATS the pad (page-mode style spatial focus); the
 * game gets nothing. Close = B or Resume -> resumes ONLY if wePaused.
 *
 * Data (fetched on open, cached 30 s): /api/friends + /api/inbox/count +
 * /api/messages. Logged out = "Sign in on your profile" + hall/resume only.
 * Any endpoint 404/fail = that section hides, no errors thrown.
 *
 * XSS line: message bodies + every user string go through textContent only.
 * Handles are [a-z0-9_-] but are escaped anyway.
 */
(function () {
  'use strict';
  if (window.DSDAGuide) return;

  var API = (window.DSDA_API_BASE || '') + '/api';
  var TOKEN_KEY = 'dsda-token';
  var ACC_KEY = 'dsda-account';
  var CACHE_MS = 30000;
  var QUICK = { gg: 'GG 🤝', rematch: 'Rematch?', beat: 'Beat that 😤', nice: 'Nice run!',
    lol: 'LOL', brb: 'BRB', on: 'Hop on?', ty: 'Thanks for the tip 💸' };
  // System-message preview text (same shapes as arcade-messages.js msSystemText):
  // the body is a JSON string {type, from_name, amount, game, ...}. textContent-safe.
  function sysText(body) {
    try {
      var o = JSON.parse(body);
      if (o && o.type === 'tip') return '💸 ' + (o.from_name || 'A friend') + ' tipped you ' + (o.amount || 0) + ' sats';
      if (o && o.type === 'challenge') return '🎮 ' + (o.from_name || 'A friend') + ' invited you to ' + (o.game || 'a challenge');
      if (o && o.type === 'bounty') return '🏆 ' + (o.from_name || 'A friend') + ' won a bounty';
      return String(body || '');
    } catch (e) { return String(body || ''); }
  }
  var PRESETS = { frog: '🐸', dragon: '🐉', cat: '🐱', beaver: '🦫', elf: '🧝', bomb: '💣', ghost: '👻', robot: '🤖',
    fox: '🦊', alien: '👽', wrench: '🔧', star: '🌟', coin: '🪙', map: '🗺️', joystick: '🕹️', crown: '👑', runner: '🏃',
    hundred: '💯', diver: '🤿', fire: '🔥', comet: '☄️' };

  function tok() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function acc() { try { return JSON.parse(localStorage.getItem(ACC_KEY) || 'null'); } catch (e) { return null; } }
  function initials(h) { h = String(h || '?'); return h.slice(0, 2).toUpperCase(); }
  function hue(h) { var n = 0; h = String(h || ''); for (var i = 0; i < h.length; i++) n = (n * 31 + h.charCodeAt(i)) >>> 0; return n % 360; }
  function api(path, method, body) {
    var headers = { 'Content-Type': 'application/json' };
    var t = tok(); if (t) headers['Authorization'] = 'Bearer ' + t;
    return fetch(API + path, { method: method || 'GET', headers: headers, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.status >= 200 && r.status < 300, status: r.status, j: j }; }); })
      .catch(function (e) { return { ok: false, status: 0, j: { error: String(e) } }; });
  }

  // avatar disc: p:<preset> -> emoji, img:<v> -> <img>, else initials. textContent-safe.
  function avatarEl(p, size) {
    var pid = p.id || p.pid || '', av = p.avatar != null ? String(p.avatar) : '';
    var el = document.createElement('span');
    el.className = 'gd-av' + (size ? ' gd-av-' + size : '');
    el.style.setProperty('--hue', hue(p.handle));
    el.setAttribute('title', p.handle || '');
    if (av.indexOf('p:') === 0 && PRESETS[av.slice(2)]) {
      el.textContent = PRESETS[av.slice(2)];
    } else if (av.indexOf('img:') === 0 && pid) {
      var img = document.createElement('img');
      img.alt = '';
      img.src = API + '/account/avatar/' + encodeURIComponent(pid) + '?v=' + encodeURIComponent(av.slice(4));
      img.onerror = function () { el.textContent = initials(p.handle); };
      el.appendChild(img);
    } else {
      el.textContent = initials(p.handle);
    }
    return el;
  }

  var state = { open: false, ctx: null, panel: null, focusEl: null, leave: null, data: { t: 0, friends: null, inbox: null, threads: null } };

  // ---- CSS (injected once) ----
  function injectCSS() {
    if (document.getElementById('gd-css')) return;
    var css = '' +
      '.gd-panel{position:fixed;top:0;right:0;height:100%;width:360px;max-width:92vw;z-index:2147482000;' +
      'background:rgba(8,14,22,.97);border-left:1px solid rgba(108,255,178,.35);box-shadow:-12px 0 40px rgba(0,0,0,.55);' +
      'font:500 14px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#eaf6ff;' +
      'display:flex;flex-direction:column;transform:translateX(100%);transition:transform .22s ease;backdrop-filter:blur(6px)}' +
      '.gd-panel.open{transform:translateX(0)}' +
      '.gd-head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid rgba(108,255,178,.2)}' +
      '.gd-head .t{font-weight:800;letter-spacing:.08em;color:#ffd54a;font-size:13px}' +
      '.gd-head .h{font-size:11px;color:#9fb3ad;display:none;margin-left:auto}' +
      'html.dsda-pad .gd-head .h{display:inline}html.dsda-pad .gd-head .gd-x{display:none}' +
      '.gd-head .gd-x{margin-left:auto;width:34px;height:34px;border-radius:50%;border:1px solid rgba(108,255,178,.35);background:rgba(255,255,255,.04);color:#cfe;font-size:16px;line-height:1;cursor:pointer}' +
      '.gd-head .gd-x:hover{border-color:#35e0ff;color:#fff}' +
      '.gd-body{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:14px}' +
      '.gd-sec{display:flex;flex-direction:column;gap:8px}' +
      '.gd-sec .lbl{font-weight:800;font-size:10px;letter-spacing:.1em;color:#6cffb2;text-transform:uppercase}' +
      '.gd-you{display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid rgba(108,255,178,.25);border-radius:12px;background:rgba(108,255,178,.05)}' +
      '.gd-you .nm{font-weight:700;font-size:15px}' +
      '.gd-friend{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:10px}' +
      '.gd-friend .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}' +
      '.gd-friend .pl{font-size:11px;color:#9fb3ad;white-space:nowrap}' +
      '.gd-btn{font:600 12px/1 ui-monospace,monospace;letter-spacing:.04em;color:#0d2b3d;background:#6cffb2;border:none;border-radius:8px;padding:8px 12px;cursor:pointer}' +
      '.gd-btn.sec{background:rgba(108,255,178,.12);color:#6cffb2;border:1px solid rgba(108,255,178,.4)}' +
      '.gd-btn.join{padding:6px 10px;font-size:11px}' +
      '.gd-thread{padding:8px 10px;border:1px solid rgba(108,255,178,.2);border-radius:10px;background:rgba(255,255,255,.02)}' +
      '.gd-thread .top{display:flex;align-items:center;gap:8px;margin-bottom:6px}' +
      '.gd-thread .top .nm{flex:1;font-weight:700;font-size:13px}' +
      '.gd-thread .top .un{font-size:10px;font-weight:800;color:#0d2b3d;background:#ffd54a;border-radius:999px;padding:2px 7px}' +
      '.gd-thread .msg{font-size:12px;color:#cfd8dc;white-space:pre-wrap;word-break:break-word}' +
      '.gd-chips{display:flex;flex-wrap:wrap;gap:6px}' +
      '.gd-chip{font:600 11px/1 ui-monospace,monospace;color:#eaf6ff;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.16);border-radius:999px;padding:7px 11px;cursor:pointer}' +
      '.gd-actions{display:flex;flex-direction:column;gap:8px;margin-top:auto;padding-top:10px;border-top:1px solid rgba(108,255,178,.2)}' +
      '.gd-actions .gd-btn{padding:12px;font-size:13px}' +
      '.gd-sigin{width:100%;padding:12px;font:600 12px/1.3 ui-monospace,monospace;letter-spacing:.03em;color:#6cffb2;background:rgba(108,255,178,.06);border:1px dashed rgba(108,255,178,.45);border-radius:10px;text-align:center;cursor:pointer}' +
      '.gd-empty{font-size:12px;color:#5a6b6e;font-style:italic}' +
      '.gd-confirm{position:absolute;inset:0;z-index:5;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:14px;background:rgba(8,14,22,.9);padding:24px;text-align:center}' +
      '.gd-confirm .q{font-weight:800;font-size:15px;color:#ffd54a;letter-spacing:.04em}' +
      '.gd-confirm .sub{font-size:12px;color:#9fb3ad}' +
      '.gd-confirm .row{display:flex;gap:10px}' +
      '.gd-av{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:50%;flex:none;' +
      'background:hsl(var(--hue,200) 45% 22%);border:1px solid hsl(var(--hue,200) 60% 40%);font-weight:800;font-size:12px;color:#fff;overflow:hidden}' +
      '.gd-av img{width:100%;height:100%;object-fit:cover}' +
      '.gd-av-sm{width:26px;height:26px;font-size:10px}' +
      '.gd-panel [data-gd].dsda-pad-focus{outline:3px solid #35e0ff;outline-offset:2px;transform:scale(1.03);border-radius:10px}';
    var st = document.createElement('style'); st.id = 'gd-css'; st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }

  // ---- panel build ----
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

  function buildPanel() {
    injectCSS();
    var p = document.createElement('div');
    p.className = 'gd-panel';
    p.id = 'gd-panel';
    p.setAttribute('role', 'dialog');
    p.setAttribute('aria-label', 'Guide');

    var head = el('div', 'gd-head');
    head.appendChild(el('span', 't', '🏠 GUIDE'));
    head.appendChild(el('span', 'h', 'B = close'));
    // touch / mouse: a real close button (the "B = close" hint only shows with a controller)
    var bx = el('button', 'gd-x', '✕');
    bx.setAttribute('aria-label', 'Close guide');
    bx.addEventListener('click', function () { close(); });
    head.appendChild(bx);
    p.appendChild(head);

    var body = el('div', 'gd-body');
    p.appendChild(body);

    // YOU
    var me = acc();
    var you = el('div', 'gd-you');
    if (me && me.handle) {
      you.appendChild(avatarEl({ id: me.id, handle: me.handle, avatar: me.avatar }));
      var yn = el('div'); yn.appendChild(el('div', 'nm', me.handle)); you.appendChild(yn);
    } else {
      var si = el('button', 'gd-sigin', 'Sign in on your profile');
      si.setAttribute('data-gd', 'profile');
      si.addEventListener('click', function () { askLeave('profile'); });
      you.appendChild(si);
    }
    body.appendChild(you);

    // FRIENDS ONLINE
    var fsec = el('div', 'gd-sec'); fsec.id = 'gd-friends';
    fsec.appendChild(el('div', 'lbl', 'Friends online'));
    fsec.appendChild(el('div', 'gd-empty', 'Loading…'));
    body.appendChild(fsec);

    // MESSAGES
    var msec = el('div', 'gd-sec'); msec.id = 'gd-msgs';
    msec.appendChild(el('div', 'lbl', 'Messages'));
    msec.appendChild(el('div', 'gd-empty', 'Loading…'));
    body.appendChild(msec);

    // ACTIONS
    var act = el('div', 'gd-actions');
    var bProfile = el('button', 'gd-btn sec', '👤 Profile');
    bProfile.setAttribute('data-gd', 'profile');
    var bBoards = el('button', 'gd-btn sec', '🏆 Leaderboards');
    bBoards.setAttribute('data-gd', 'boards');
    var bHall = el('button', 'gd-btn sec', '🕹️ Arcade hall');
    bHall.setAttribute('data-gd', 'hall');
    var bResume = el('button', 'gd-btn', '▶ Resume');
    bResume.setAttribute('data-gd', 'resume');
    act.appendChild(bBoards); act.appendChild(bProfile); act.appendChild(bHall); act.appendChild(bResume);
    body.appendChild(act);

    // click wiring (mouse/touch parity) — leave actions confirm first, like the pad
    bBoards.addEventListener('click', function () { openBoards(); });
    bProfile.addEventListener('click', function () { askLeave('profile'); });
    bHall.addEventListener('click', function () { askLeave('hall'); });
    bResume.addEventListener('click', function () { close(); });

    state.panel = p;
    document.body.appendChild(p);
    return p;
  }

  // ---- data ----
  function fresh() { return state.data.t && (Date.now() - state.data.t) < CACHE_MS; }
  function loadData() {
    if (fresh()) { renderData(); return; }
    var me = acc();
    if (!me || !tok()) { state.data = { t: Date.now(), friends: null, inbox: null, threads: null, anon: true }; renderData(); return; }
    var f = api('/friends', 'GET').then(function (r) { state.data.friends = r.ok ? r.j : null; });
    var i = api('/inbox/count', 'GET').then(function (r) { state.data.inbox = r.ok ? r.j : null; });
    var m = api('/messages', 'GET').then(function (r) { state.data.threads = r.ok ? (r.j && r.j.threads) || [] : null; });
    Promise.all([f, i, m]).then(function () { state.data.t = Date.now(); renderData(); }).catch(function () { state.data.t = Date.now(); renderData(); });
  }

  function renderData() {
    var d = state.data;
    var fsec = state.panel.querySelector('#gd-friends');
    var msec = state.panel.querySelector('#gd-msgs');
    // FRIENDS
    fsec.innerHTML = '';
    fsec.appendChild(el('div', 'lbl', 'Friends online'));
    if (d.anon) { fsec.appendChild(el('div', 'gd-empty', 'Sign in to see your friends')); }
    else if (!d.friends) { fsec.appendChild(el('div', 'gd-empty', 'Friends unavailable')); }
    else {
      var online = (d.friends.accepted || []).filter(function (f) { return f.presence && f.presence.online; });
      if (!online.length) fsec.appendChild(el('div', 'gd-empty', 'No friends online'));
      online.forEach(function (f) {
        var row = el('div', 'gd-friend');
        row.appendChild(avatarEl({ id: f.id, handle: f.handle, avatar: f.avatar }, 'sm'));
        row.appendChild(el('span', 'nm', f.handle));
        var game = f.presence.game;
        // Shared label (🧱 DropBlock) so the panel shows the game name, not the key.
        var label = (window.DSDA && window.DSDA.gameLabel) ? window.DSDA.gameLabel(game) : game;
        row.appendChild(el('span', 'pl', game ? '▶ ' + label : 'in menus'));
        var jb = el('button', 'gd-btn join', 'JOIN');
        jb.setAttribute('data-gd', 'join');
        jb.setAttribute('data-game', game || '');
        jb.addEventListener('click', function () { askLeave('join', game); });
        row.appendChild(jb);
        fsec.appendChild(row);
      });
    }
    // MESSAGES
    msec.innerHTML = '';
    msec.appendChild(el('div', 'lbl', 'Messages'));
    if (d.anon) { msec.appendChild(el('div', 'gd-empty', 'Sign in to see your messages')); }
    else if (!d.threads) { msec.appendChild(el('div', 'gd-empty', 'Messages unavailable')); }
    else if (!d.threads.length) { msec.appendChild(el('div', 'gd-empty', 'No conversations yet')); }
    else {
      var latest = d.threads[0]; // sorted most-recent first
      var un = (d.inbox && d.inbox.unread_messages) || 0;
      var th = el('div', 'gd-thread');
      var top = el('div', 'top');
      top.appendChild(avatarEl({ id: latest.id, handle: latest.handle, avatar: latest.avatar }, 'sm'));
      top.appendChild(el('span', 'nm', latest.handle));
      if (un > 0) top.appendChild(el('span', 'un', String(un) + ' new'));
      th.appendChild(top);
      if (latest.last && latest.last.body != null) {
        var L = latest.last;
        // kind 'quick' → the chip label; 'system' → the 💸/🎮/🏆 summary; else the text.
        // Prefix "You: " when it's our own last message. textContent only (XSS-safe).
        var ptxt = L.kind === 'quick' ? (QUICK[L.body] || L.body) : (L.kind === 'system' ? sysText(L.body) : String(L.body));
        if (L.mine) ptxt = 'You: ' + ptxt;
        th.appendChild(el('div', 'msg', ptxt));
      }
      msec.appendChild(th);
      // quick-chat chips -> reply to the latest thread
      var chips = el('div', 'gd-chips');
      Object.keys(QUICK).forEach(function (k) {
        var c = el('button', 'gd-chip', QUICK[k]);
        c.setAttribute('data-gd', 'quick');
        c.setAttribute('data-key', k);
        c.setAttribute('data-to', latest.id);
        c.addEventListener('click', function () { sendQuick(k, latest.id); });
        chips.appendChild(c);
      });
      msec.appendChild(chips);
    }
  }

  function sendQuick(key, toId) {
    function t(emoji, title, msg, dur) { try { if (window.DSDA && window.DSDA.toast) window.DSDA.toast(emoji, title, msg, true, dur); } catch (e) {} }
    api('/messages/' + encodeURIComponent(toId), 'POST', { kind: 'quick', body: key })
      .then(function (r) {
        if (r.ok) t('💬', 'SENT', QUICK[key], 2600);
        else if (r.status === 429) t('💬', 'Slow down', 'Rate limited — try again in a sec', 3000);
        else t('💬', "Couldn't send", (r.j && r.j.error) || 'Message failed', 3000);
      }).catch(function () { t('💬', "Couldn't send", 'Network error', 3000); });
  }
  function doLeave() {
    var lv = state.leave; state.leave = null;
    var c = state.panel.querySelector('.gd-confirm'); if (c) c.remove();
    close(function () {
      if (!lv) return;
      if (lv.kind === 'profile') { state.ctx && state.ctx.goProfile && state.ctx.goProfile(); }
      else if (lv.kind === 'hall') { location.href = '/games/'; }
      else if (lv.kind === 'join') {
        // Shared helper so non-standard cabinet paths (popper → machine-elves.html)
        // and mode-suffixed ids (checkmate_gauntlet → checkmate) land correctly.
        // Falls back to the base /games/<key>/ if arcade-social.js isn't loaded yet.
        var url = (window.DSDA && window.DSDA.playUrl && lv.game)
          ? window.DSDA.playUrl(lv.game)
          : (lv.game ? '/games/' + encodeURIComponent(String(lv.game).split('_')[0]) + '/' : '/games/');
        location.href = url;
      }
    }, false); // leaving the run — do not resume the paused game
  }
  // ---- leave confirmation (JOIN / Profile / hall all leave the run) ----
  function askLeave(kind, game) {
    if (state.leave) return; // already confirming
    state.leave = { kind: kind, game: game || '' };
    var c = el('div', 'gd-confirm');
    c.appendChild(el('div', 'q', 'Leave this run?'));
    c.appendChild(el('div', 'sub', 'Your current game will close'));
    var row = el('div', 'row');
    var yes = el('button', 'gd-btn', 'Leave (A)');
    var no = el('button', 'gd-btn sec', 'Stay (B)');
    yes.setAttribute('data-gd', 'leave-yes');
    no.setAttribute('data-gd', 'leave-no');
    yes.addEventListener('click', function () { doLeave(); });
    no.addEventListener('click', function () { cancelLeave(); });
    row.appendChild(yes); row.appendChild(no);
    c.appendChild(row);
    state.panel.appendChild(c);
    state.focusEl = yes;
    markFocus();
  }
  function cancelLeave() {
    if (!state.leave) return;
    state.leave = null;
    var c = state.panel.querySelector('.gd-confirm');
    if (c) c.remove();
    var r = state.panel.querySelector('[data-gd="resume"]');
    if (r) { state.focusEl = r; markFocus(); }
  }

  // ---- focus (page-mode style, scoped to the panel) ----
  var FOCUSABLE = 'button:not([disabled]), a[href], [data-gd]';
  function focusables() {
    if (!state.panel) return [];
    return Array.prototype.filter.call(state.panel.querySelectorAll(FOCUSABLE), function (el) {
      if (el.closest('.gd-confirm')) return false; // confirm owns focus while up
      var r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && el.offsetParent !== null;
    });
  }
  function markFocus() {
    // clear every highlight in the panel first, then light up the new focus
    // (prevents stale outlines when focus jumps, e.g. into the confirm dialog)
    if (state.panel) {
      var prev = state.panel.querySelectorAll('.dsda-pad-focus');
      for (var i = 0; i < prev.length; i++) prev[i].classList.remove('dsda-pad-focus');
    }
    state.focusEl = state.focusEl || null;
    if (state.focusEl) {
      state.focusEl.classList.add('dsda-pad-focus');
      try { state.focusEl.focus({ preventScroll: true }); } catch (e) {}
      try { state.focusEl.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
    }
  }
  function ensureFocus() {
    var items = focusables();
    if (!items.length) return null;
    if (!state.focusEl || items.indexOf(state.focusEl) < 0) {
      // prefer Resume, else first
      state.focusEl = items.filter(function (x) { return x.getAttribute('data-gd') === 'resume'; })[0] || items[0];
    }
    markFocus();
    return items;
  }
  function moveFocus(dir) {
    var items = ensureFocus(); if (!items || !state.focusEl) return;
    var a = state.focusEl.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    var best = null, bs = 1e9;
    items.forEach(function (el) {
      if (el === state.focusEl) return;
      var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      var dx = x - ax, dy = y - ay, main, off;
      if (dir === 'left') { main = -dx; off = Math.abs(dy); }
      else if (dir === 'right') { main = dx; off = Math.abs(dy); }
      else if (dir === 'up') { main = -dy; off = Math.abs(dx); }
      else { main = dy; off = Math.abs(dx); }
      if (main <= 4) return;
      var score = main + off * 2.2;
      if (score < bs) { bs = score; best = el; }
    });
    if (best) { state.focusEl = best; markFocus(); }
  }
  function activate() {
    var f = state.focusEl; if (!f) return;
    var gd = f.getAttribute('data-gd');
    if (gd === 'resume') { close(); return; }
    if (gd === 'boards') { openBoards(); return; }
    if (gd === 'profile') { askLeave('profile'); return; }
    if (gd === 'hall') { askLeave('hall'); return; }
    if (gd === 'join') { askLeave('join', f.getAttribute('data-game')); return; }
    if (gd === 'quick') { sendQuick(f.getAttribute('data-key'), f.getAttribute('data-to')); return; }
    if (gd === 'leave-yes') { doLeave(); return; }
    if (gd === 'leave-no') { cancelLeave(); return; }
    // fallback: click
    try { f.click(); } catch (e) {}
  }

  // ---- pad routing ----
  function pad(name, down) {
    if (!state.open) return false;
    if (!down) return true; // swallow releases while open
    // confirm dialog owns A/B
    if (state.leave) {
      if (name === 'A') { activate(); return true; }
      if (name === 'B') { cancelLeave(); return true; }
      return true;
    }
    if (name === 'A') { activate(); return true; }
    if (name === 'B' || name === 'GUIDE') { close(); return true; }
    if (name === 'UP') { moveFocus('up'); return true; }
    if (name === 'DOWN') { moveFocus('down'); return true; }
    if (name === 'LEFT') { moveFocus('left'); return true; }
    if (name === 'RIGHT') { moveFocus('right'); return true; }
    if (name === 'LT') { scrollBody(-1); return true; }
    if (name === 'RT') { scrollBody(1); return true; }
    return true; // eat everything else
  }
  function scrollBody(dir) {
    var b = state.panel && state.panel.querySelector('.gd-body');
    if (b) b.scrollBy({ top: dir * 220, behavior: 'smooth' });
  }

  // ---- open / close ----
  function open(ctx) {
    if (state.open) return;
    state.ctx = ctx || {};
    if (!state.panel) buildPanel();
    state.open = true;
    state.panel.classList.add('open');
    ensureFocus();
    loadData();
  }
  // 🏆 the live leaderboards (gamepad.js's board): the panel steps aside WITHOUT
  // resuming, so the game stays paused behind the board; closing the board
  // (B / START / Y, or a click) lands back on the game's pause screen.
  function openBoards() {
    var ob = state.ctx && state.ctx.openBoard;
    if (!ob) return;
    close(function () { try { ob(); } catch (e) {} }, false);
  }
  function close(after, doResume) {
    if (doResume === undefined) doResume = true;
    if (!state.open) { if (after) after(); return; }
    state.open = false;
    state.leave = null;
    var c = state.panel && state.panel.querySelector('.gd-confirm'); if (c) c.remove();
    state.panel.classList.remove('open');
    if (state.focusEl) { state.focusEl.classList.remove('dsda-pad-focus'); state.focusEl = null; }
    // drop DOM focus off the hidden panel, so keys go back to the game (a real Space on
    // a still-focused hidden button would click it)
    try { var ae = document.activeElement; if (ae && state.panel.contains(ae)) ae.blur(); } catch (e) {}
    // resume ONLY if we paused it AND this is a plain close (B/GUIDE/Resume), not a leave
    if (doResume && state.ctx && state.ctx.wePaused && state.ctx.resume) {
      try { state.ctx.resume(); } catch (e) {}
    }
    if (after) setTimeout(after, 60);
  }

  // ---- keyboard: while the panel is open it owns the keys (same as the pad) ----
  // arrows = move, Enter/Space = select, Esc/Backspace = back/close, ` = close.
  // Capture phase + stopImmediatePropagation so the paused game never sees them
  // (an Esc reaching the cabinet would unpause it behind the panel).
  var KEYMAP = { ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', Enter: 'A', Space: 'A',
    NumpadEnter: 'A', Escape: 'B', Backspace: 'B', Backquote: 'GUIDE', PageUp: 'LT', PageDown: 'RT' };
  function onKey(e) {
    if (!state.open || !e.isTrusted) return;
    var n = KEYMAP[e.code];
    if (!n) { e.stopImmediatePropagation(); return; }   // eat the rest too: the game is paused
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.type === 'keydown' && !e.repeat) pad(n, true);
  }
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', function (e) { if (state.open && e.isTrusted) e.stopImmediatePropagation(); }, true);

  window.DSDAGuide = { open: open, close: close, isOpen: function () { return state.open; }, pad: pad, _state: state };
})();
