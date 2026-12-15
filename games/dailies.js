/* DSDA Arcade — today's dailies (games/dailies.js)
   The hall's 📅 pill opens one checklist of every cabinet's Daily: a ✓ when
   you've done it today, your score, today's #1 on its board, time to the next
   reset, and one tap (or A on a pad) straight into it.

   DATA-DRIVEN: a new cabinet's Daily is ONE entry in LIST below. An entry only
   shows once its cabinet id is in DSDA.CABINETS (arcade-social.js), so a
   cabinet that isn't live yet (137) can sit here ahead of its release.

   "Done today" comes from the passport (DSDA.daily.finish writes
   passport.daily.days[<arcade day>][<cabinet>]); signed-in players get it
   from every device because arcade-account.js merges the synced days on load
   and fires DSDA:passport-synced. An entry can add its own local check
   (Links keeps its one-shot pin in localStorage). The arcade day is the one
   DSDA.daily.key() uses (America/Moncton).

   No Worker change: today's #1 is read from the public board endpoint
   (GET /api/board/leaderboard?game=<cabinet>-dYYYYMMDD), once per open,
   cached for a minute, and the sheet works without it.

   Exposes window.DSDADailies = { open, close, isOpen, pad(btn), list, status }.
   The hall's controller loop hands the pad to pad() while the sheet is open. */
(function () {
  'use strict';
  var D = window.DSDA;
  if (!D || !D.daily || window.DSDADailies) return;

  function ls(k) { try { var v = localStorage.getItem(k); return v == null ? null : JSON.parse(v); } catch (e) { return null; } }
  function fmt(n) { return Number(n || 0).toLocaleString('en-US'); }
  // Links posts PIN POINTS = 10000 − centimetres from the cup, so show metres
  function pinFmt(s) { s = +s || 0; if (s >= 10000) return 'hole in one'; return ((10000 - s) / 100).toFixed(2) + ' m'; }

  /* ---- the dailies ------------------------------------------------------
     id     cabinet id (DSDA.CABINETS key; also the passport key and the board
            prefix: board = <id>-dYYYYMMDD)
     title  the Daily's own name in its cabinet
     goal   one line: what counts
     play   link from /games/ that lands on the Daily
     board  true when the Daily has a public board (today's #1)
     fmt    optional score formatter
     local  optional extra "done" check: function (dayKey) -> {score} | null
     clock  'utc' when the cabinet's Daily flips at UTC midnight instead of
            the arcade day                                                  */
  var LIST = [
    { id: 'cookie-frog', title: 'Daily Pond', goal: 'Same pond for everyone · best run counts', play: 'cookie-frog/?daily=1', board: true },
    { id: 'chicken', title: 'Daily Road', goal: 'Same road for everyone · best run counts', play: 'chicken/?daily=1', board: true },
    { id: 'myco-merge', title: 'Daily Jar', goal: 'Same jar for everyone · best run counts', play: 'myco-merge/?daily=1', board: true },
    { id: 'links', title: 'Daily Pin', goal: 'One shot · closest to the cup', play: 'links/?daily=1', board: true, fmt: pinFmt,
      local: function (k) { var v = ls('links_pin_' + k); return v ? { score: +v.s || 0 } : null; } },
    { id: 'angry-nerds', title: 'Daily Challenge', goal: 'Clear today’s lab · same level for everyone', play: 'angry-nerds/?daily=1', clock: 'utc' },
    { id: '137', title: 'Daily 137', goal: 'Same numbers for everyone · first go counts', play: '137/?daily=1', board: true }
  ];

  function live() { var C = D.CABINETS || {}; return LIST.filter(function (e) { return !!C[e.id]; }); }

  function status() {
    var k = D.daily.key(), p = D.passport ? D.passport() : { daily: { days: {} } };
    var day = (p.daily && p.daily.days && p.daily.days[k]) || {};
    var rows = live().map(function (e) {
      var done = Object.prototype.hasOwnProperty.call(day, e.id), score = done ? +day[e.id] || 0 : 0;
      var loc = e.local ? e.local(k) : null;
      if (loc) { done = true; score = Math.max(score, loc.score || 0); }
      return { e: e, done: done, score: score };
    });
    return { key: k, number: D.daily.number(k), streak: D.daily.streak(), rows: rows,
      done: rows.filter(function (r) { return r.done; }).length, total: rows.length };
  }

  function msToUtcMidnight() { var n = new Date(); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1) - n.getTime(); }
  function left(ms) { var m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm'; }
  function esc(t) { return String(t).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function signedIn() { try { return !!localStorage.getItem('dsda-token'); } catch (e) { return false; } }

  /* ---- today's #1 per board (one read per open, cached a minute) ---- */
  var leaders = {}, leadersAt = {};
  function loadLeader(e, k, done) {
    var id = D.daily.board(e.id, k);
    if (leaders[id] && Date.now() - leadersAt[id] < 60e3) { done(leaders[id]); return; }
    var ctl = window.AbortController ? new AbortController() : null, kill = setTimeout(function () { if (ctl) ctl.abort(); }, 6000);
    fetch('/api/board/leaderboard?game=' + encodeURIComponent(id), { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
      .then(function (r) { clearTimeout(kill); return r.ok ? r.json() : null; })
      .then(function (b) {
        if (!b || !Array.isArray(b.top)) return;
        var t = b.top[0], v = { n: t ? (t.h || t.n || '???') : null, s: t ? t.s : 0, players: (b.stats && b.stats.players) || 0 };
        leaders[id] = v; leadersAt[id] = Date.now(); done(v);
      })
      .catch(function () { clearTimeout(kill); });
  }

  /* ---- sheet ---- */
  var css = '' +
    '#dlyOv{position:fixed;inset:0;z-index:2000;display:none;align-items:center;justify-content:center;padding:16px;background:rgba(4,10,20,.72);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px)}' +
    '#dlyOv.on{display:flex}' +
    '#dlyOv .dly{width:min(520px,100%);max-height:88vh;overflow:auto;background:#0d1a2e;border:1px solid rgba(201,162,39,.4);border-radius:14px;padding:18px 16px 16px;font-family:Inter,system-ui,sans-serif;color:#fafaf8;box-shadow:0 20px 60px rgba(0,0,0,.6)}' +
    '#dlyOv h2{font-family:"Playfair Display",serif;margin:0 0 4px;font-size:1.45rem}' +
    '#dlyOv .sub{color:#94a3b8;font-size:.8rem;margin-bottom:12px;line-height:1.4}' +
    '#dlyOv .sub b{color:#c9a227;font-weight:700}' +
    '.dly-bar{height:6px;border-radius:99px;background:rgba(255,255,255,.07);overflow:hidden;margin:0 0 12px}' +
    '.dly-bar i{display:block;height:100%;background:linear-gradient(90deg,#c9a227,#ffd54a);border-radius:99px;transition:width .4s}' +
    '.dly-row{display:flex;align-items:center;gap:12px;padding:11px 12px;margin-bottom:8px;border-radius:12px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);color:inherit;text-decoration:none;outline:none;transition:border-color .15s,background .15s}' +
    '.dly-row:hover,.dly-row:focus-visible,.dly-row.padsel{border-color:rgba(255,213,74,.85);background:rgba(201,162,39,.12)}' +
    '.dly-row .i{font-size:1.6rem;flex:none;width:34px;text-align:center}' +
    '.dly-row .t{flex:1;min-width:0}' +
    '.dly-row .t b{display:block;font-size:.9rem;letter-spacing:.02em}' +
    '.dly-row .t b span{color:#94a3b8;font-weight:500}' +
    '.dly-row .t small{display:block;color:#94a3b8;font-size:.72rem;line-height:1.35;margin-top:2px}' +
    '.dly-row .t .ld{color:#cbd5e1}' +
    '.dly-row .g{flex:none;font:800 .7rem/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em;padding:8px 10px;border-radius:999px;white-space:nowrap}' +
    '.dly-row .g.go{color:#1d1200;background:linear-gradient(90deg,#ffd54a,#ffb02e)}' +
    '.dly-row .g.ok{color:#04201a;background:#2fd6a0}' +
    '.dly-row.done{background:rgba(47,214,160,.06);border-color:rgba(47,214,160,.3)}' +
    '.dly-row.done .t b{color:#d1fae5}' +
    '#dlyOv .foot{color:#94a3b8;font-size:.72rem;margin-top:6px;line-height:1.45}' +
    '#dlyOv .foot a{color:#ffd54a}' +
    '#dlyOv .cl{margin-top:12px;width:100%;padding:11px;border-radius:10px;border:1px solid rgba(201,162,39,.45);background:transparent;color:#fafaf8;font:600 .8rem Inter,sans-serif;letter-spacing:2px;cursor:pointer}' +
    '#dlyOv .cl:focus-visible,#dlyOv .cl.padsel{border-color:#ffd54a;background:rgba(201,162,39,.15);outline:none}';

  var ov = null, panel = null, tick = null, lastFocus = null;
  function build() {
    if (ov) return;
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    ov = document.createElement('div'); ov.id = 'dlyOv';
    ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', 'Today’s dailies');
    panel = document.createElement('div'); panel.className = 'dly'; ov.appendChild(panel);
    document.body.appendChild(ov);
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    // the 3D hall listens on window for drag/wheel: keep the sheet's touches to itself
    ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'touchstart'].forEach(function (t) { ov.addEventListener(t, function (e) { e.stopPropagation(); }, { passive: true }); });
    document.addEventListener('keydown', function (e) {
      if (!isOpen()) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    });
  }

  function render() {
    var s = status(), k = s.key;
    var h = '<h2>Today’s Dailies</h2><div class="sub">Daily #' + s.number + ' · <b>' + s.done + '/' + s.total + '</b> done' +
      (s.streak ? ' · 🔥 ' + s.streak + '-day streak' : '') + ' · new dailies in ' + left(D.daily.msToNext()) + '</div>' +
      '<div class="dly-bar"><i style="width:' + (s.total ? Math.round(100 * s.done / s.total) : 0) + '%"></i></div>';
    // what's left first, then what's done (same order inside each)
    var rows = s.rows.filter(function (r) { return !r.done; }).concat(s.rows.filter(function (r) { return r.done; }));
    rows.forEach(function (r) {
      var e = r.e, name = (D.CABINETS || {})[e.id] || e.id, em = (D.EMOJI || {})[e.id] || '📅', f = e.fmt || fmt;
      var line = r.done ? (r.score > 0 ? 'Your score today: ' + esc(f(r.score)) : 'Played today') : esc(e.goal);
      if (e.clock === 'utc') line += ' · new level in ' + left(msToUtcMidnight());
      h += '<a class="dly-row' + (r.done ? ' done' : '') + '" href="' + esc(e.play) + '" data-id="' + esc(e.id) + '">' +
        '<span class="i">' + em + '</span><span class="t"><b>' + esc(name) + ' <span>· ' + esc(e.title) + '</span></b>' +
        '<small>' + line + '</small>' + (e.board ? '<small class="ld" data-lb="' + esc(e.id) + '"></small>' : '') + '</span>' +
        '<span class="g ' + (r.done ? 'ok' : 'go') + '">' + (r.done ? '✓ DONE' : 'PLAY ▶') + '</span></a>';
    });
    h += '<div class="foot">' + (signedIn()
      ? 'Synced to your card, so every device sees the same checks. The streak grows on any day you finish a Daily.'
      : 'Saved on this device. <a href="../account/">Log in</a> to keep your checks and streak on every device.') + '</div>' +
      '<button class="cl" id="dlyClose">Close</button>';
    panel.innerHTML = h;
    panel.querySelector('#dlyClose').onclick = close;
    // today's #1 per board, filled in as each read lands
    rows.forEach(function (r) {
      var e = r.e; if (!e.board) return;
      loadLeader(e, k, function (v) {
        var el = panel.querySelector('[data-lb="' + e.id + '"]'); if (!el) return;
        var f = e.fmt || fmt;
        el.textContent = v.n ? '👑 ' + v.n + ' leads with ' + f(v.s) + ' · ' + v.players + ' player' + (v.players === 1 ? '' : 's') + ' today'
          : 'Nobody on today’s board yet';
      });
    });
  }

  function items() { return panel ? Array.prototype.slice.call(panel.querySelectorAll('.dly-row, .cl')) : []; }
  function move(dir) {
    var list = items(); if (!list.length) return;
    var i = list.indexOf(document.activeElement);
    i = i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + dir));
    list.forEach(function (el, j) { el.classList.toggle('padsel', j === i); });
    list[i].focus({ preventScroll: true });
    if (list[i].scrollIntoView) list[i].scrollIntoView({ block: 'nearest' });
  }

  function isOpen() { return !!(ov && ov.classList.contains('on')); }
  function open() {
    build(); lastFocus = document.activeElement; render(); ov.classList.add('on');
    clearInterval(tick); tick = setInterval(function () { if (isOpen()) render(); }, 60e3);
    var first = items()[0]; if (first) first.focus({ preventScroll: true });
    try { if (typeof gtag === 'function') gtag('event', 'dailies_open', { done: status().done }); } catch (e) {}
  }
  function close() {
    if (!ov) return; ov.classList.remove('on'); clearInterval(tick);
    if (location.hash === '#dailies') try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    if (lastFocus && lastFocus.focus) try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
  }
  // pad (from the hall's controller loop): UP/DOWN move, A opens, B closes
  function pad(btn) {
    if (btn === 'UP' || btn === 'LEFT') move(-1);
    else if (btn === 'DOWN' || btn === 'RIGHT') move(1);
    else if (btn === 'A' || btn === 'START') { var a = document.activeElement; if (a && panel.contains(a)) a.click(); else move(0); }
    else if (btn === 'B') close();
  }

  // live refresh: a daily finished in another tab, or the account sync landed
  function refreshOpen() { if (isOpen()) render(); }
  window.addEventListener('DSDA:passport-synced', refreshOpen);
  window.addEventListener('storage', function (e) { if (e.key === 'dsda-passport') refreshOpen(); });

  window.DSDADailies = { open: open, close: close, isOpen: isOpen, pad: pad, list: LIST, status: status };
})();
