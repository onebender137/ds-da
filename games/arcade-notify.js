/* DSDA challenge notifications (phase 1: in-site).
 *
 * Polls /api/challenge/mine while a page is visible and tells you about:
 *   - new challenges you're in that you didn't create (invites + joins), until you open them
 *   - fresh results (settled in the last 7 days) you haven't seen
 * Arcade hall: toasts + a count dot on the "Your Card" pill.
 * Challenge page: marks the open challenge seen; toasts for others.
 * Account page: marks everything seen (you're looking at the list).
 *
 * "Seen" lives in localStorage per account, so it's per device. Nothing here
 * changes server state. If the Worker adds my_status to /mine items, a pending
 * invite (my_status === 'invited') is preferred over the not-creator heuristic.
 */
(function () {
  'use strict';
  if (window.__dsdaNotify) return; window.__dsdaNotify = true;

  var API = (window.DSDA_API_BASE || '');
  var POLL_MS = 90e3, RESULT_DAYS = 7, KEEP_DAYS = 45;
  var GAMES = { tappycat: ['TappyCat', '🐱'], dropblock: ['DropBlock', '🧱'], popper: ['Machine Elves', '🍄'], pipebombs: ['Pipebombs', '💣'], slipstream: ['Slipstream', '🏎️'], bioblocks: ['Bioblocks', '🧪'] };
  var path = location.pathname;
  var MODE = /^\/challenge\/(index\.html)?$/.test(path) ? 'challenge' : /^\/account\//.test(path) ? 'account' : 'hall';

  function tok() { try { return localStorage.getItem('dsda-token') || ''; } catch (e) { return ''; } }
  function esc(t) { var d = document.createElement('div'); d.textContent = t == null ? '' : String(t); return d.innerHTML; }
  function gName(g) { return (GAMES[g] || [g])[0]; }
  function gEm(g) { return (GAMES[g] || [0, '🕹️'])[1]; }

  // ---- seen store (per account, per device) ----
  function key(a) { return 'dsda-notify:' + (a.id || a.handle || 'me'); }
  function load(a) {
    try { var s = JSON.parse(localStorage.getItem(key(a)) || 'null'); if (s && s.v === 1) { s.open = s.open || {}; s.freq = s.freq || {}; return s; } } catch (e) {}
    return { v: 1, inv: {}, res: {}, open: {}, freq: {}, init: 0 };
  }
  function save(a, s) {
    var cut = Date.now() - KEEP_DAYS * 864e5;
    ['inv', 'res', 'open', 'freq'].forEach(function (k) { for (var id in (s[k] || {})) if (s[k][id] < cut) delete s[k][id]; });
    try { localStorage.setItem(key(a), JSON.stringify(s)); } catch (e) {}
  }

  // ---- who am I: ask the server, never trust the cached dsda-account ----
  // The /mine list follows the token; the cached account can be stale (another login
  // on this browser), which made your own challenges look like invites to you.
  var who = null, whoTok = '';
  function whoAmI(t) {
    if (who && whoTok === t) return Promise.resolve(who);
    return fetch(API + '/api/account/me', { headers: { 'Authorization': 'Bearer ' + t }, cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var a = j && j.account;
        if (!a || !a.handle) return null;
        who = { id: a.id, handle: String(a.handle) }; whoTok = t;
        return who;
      });
  }
  function same(x, y) { return !!x && !!y && String(x).toLowerCase() === String(y).toLowerCase(); }

  // ---- classify ----
  var ACTIVE = { open: 1, live: 1, settling: 1 };
  function isInvite(c, me) {
    if (!ACTIVE[c.status || 'open']) return false;
    // never my own challenge, whatever my_status says (the creator is auto-'accepted')
    if (!c.creator || same(c.creator, me)) return false;
    // someone else's challenge that I'm in: invited (still to accept) or accepted (joined via link)
    if (c.my_status) return c.my_status === 'invited' || c.my_status === 'accepted';
    return true;
  }
  function isFreshResult(c) {
    if (c.status !== 'settled') return false;
    var at = Number(c.settled_at || c.closes_at || 0);
    return !at || at > Date.now() - RESULT_DAYS * 864e5;
  }

  // ---- UI ----
  var css = '' +
    '.dn-wrap{position:fixed;top:12px;right:12px;z-index:2147483000;display:flex;flex-direction:column;gap:10px;width:min(360px,calc(100vw - 24px));pointer-events:none;font-family:Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    '.dn{pointer-events:auto;position:relative;display:flex;gap:12px;align-items:center;padding:12px 14px;border-radius:14px;color:#e6edf2;text-decoration:none;' +
      'background:linear-gradient(120deg,rgba(53,230,255,.14),rgba(10,15,24,.96) 45%,rgba(255,61,154,.12));border:1px solid rgba(232,198,90,.45);' +
      'box-shadow:0 12px 34px rgba(0,0,0,.55),0 0 0 1px rgba(0,0,0,.4);animation:dnIn .45s cubic-bezier(.2,.9,.2,1) both;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}' +
    '.dn.res{border-color:rgba(108,255,178,.45)}' +
    '.dn.open .ic{border-color:#35e6ff;box-shadow:0 0 12px rgba(53,230,255,.5)}.dn.open{border-color:rgba(53,230,255,.45)}' +
    '.dn.out{animation:dnOut .3s ease-in both}' +
    '@keyframes dnIn{from{opacity:0;transform:translateY(-14px) scale(.97)}}@keyframes dnOut{to{opacity:0;transform:translateX(30px)}}' +
    '.dn .ic{flex:none;width:42px;height:42px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:22px;border:2px solid #ff3d9a;box-shadow:0 0 12px rgba(255,61,154,.45);background:rgba(0,0,0,.35)}' +
    '.dn.res .ic{border-color:#e8c65a;box-shadow:0 0 12px rgba(232,198,90,.5)}' +
    '.dn .tx{min-width:0;flex:1}' +
    '.dn .k{font:700 9.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.24em;color:#e8c65a}' +
    '.dn .m{font-size:14px;font-weight:600;margin-top:3px;line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.dn .m b{color:#fff}' +
    '.dn .s{font-size:12px;color:#8a9aa8;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.dn .go{flex:none;font:700 11px ui-monospace,monospace;letter-spacing:.12em;color:#04140c;background:linear-gradient(180deg,#8dffc6,#6cffb2);padding:7px 10px;border-radius:9px}' +
    '.dn .x{position:absolute;top:4px;right:6px;width:22px;height:22px;border:0;background:transparent;color:#8a9aa8;font-size:15px;line-height:1;cursor:pointer;border-radius:6px}' +
    '.dn .x:hover{color:#fff;background:rgba(255,255,255,.08)}' +
    '.dn-more{pointer-events:auto;align-self:flex-end;font:700 11px ui-monospace,monospace;letter-spacing:.14em;color:#e8c65a;background:rgba(10,15,24,.92);border:1px solid rgba(232,198,90,.4);border-radius:999px;padding:6px 12px;text-decoration:none}' +
    '.dn-dot{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;margin-left:-10px;transform:translateY(-9px);border-radius:999px;background:#ff3d9a;color:#fff;font:800 10.5px Inter,system-ui,sans-serif;box-shadow:0 0 0 2px #070b12,0 0 10px rgba(255,61,154,.6);pointer-events:none;vertical-align:top;position:relative;z-index:2}' +
    '.dn-wrap.dn-light .dn{color:#1a2430;background:linear-gradient(120deg,rgba(8,145,178,.10),rgba(255,255,255,0) 45%,rgba(219,39,119,.08)),#fff;border-color:rgba(154,123,26,.45);box-shadow:0 10px 28px rgba(0,0,0,.14)}' +
    '.dn-wrap.dn-light .dn .m b{color:#1a2430}.dn-wrap.dn-light .dn .k{color:#7a5c14}.dn-wrap.dn-light .dn .s{color:#5f6d78}' +
    '.dn-wrap.dn-light .dn .ic{background:#fff}.dn-wrap.dn-light .dn-more{background:#fff;color:#7a5c14}' +
    '@media (max-width:640px){.dn-wrap{top:auto;bottom:calc(14px + env(safe-area-inset-bottom));right:12px;left:12px;width:auto}}' +
    '@media (prefers-reduced-motion:reduce){.dn,.dn.out{animation:none}}';
  var wrap = null;
  function ui() {
    if (wrap) return wrap;
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    wrap = document.createElement('div'); wrap.className = 'dn-wrap'; wrap.setAttribute('aria-live', 'polite');
    document.body.appendChild(wrap);
    // light/dark: challenge + account pages set data-theme; the hall uses theme.js (html.dark = dark)
    var root = document.documentElement;
    function th() {
      var dt = root.getAttribute('data-theme');
      wrap.classList.toggle('dn-light', dt ? dt === 'light' : (MODE === 'hall' && !root.classList.contains('dark')));
    }
    th();
    try { new MutationObserver(th).observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] }); } catch (e) {}
    return wrap;
  }
  var shown = {};
  function toast(n, onDismiss) {
    if (shown[n.id]) return; shown[n.id] = 1;
    var w = ui();
    var a = document.createElement('a');
    a.className = 'dn' + (n.kind === 'res' ? ' res' : n.kind === 'open' ? ' open' : '');
    a.href = '/challenge/?c=' + encodeURIComponent(n.cid);
    a.innerHTML = '<span class="ic">' + n.icon + '</span><span class="tx"><span class="k">' + n.k + '</span>' +
      '<div class="m">' + n.m + '</div><div class="s">' + n.s + '</div></span><span class="go">' + n.go + '</span>' +
      '<button class="x" type="button" aria-label="Dismiss">×</button>';
    a.querySelector('.x').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation(); onDismiss();
      a.classList.add('out'); setTimeout(function () { a.remove(); }, 300);
    });
    w.appendChild(a);
    // fade after a while without marking it seen (the dot on Your Card keeps the count)
    setTimeout(function () { if (a.isConnected) { a.classList.add('out'); setTimeout(function () { a.remove(); }, 300); } }, 14000);
  }
  function more(nLeft) {
    var w = ui(), m = w.querySelector('.dn-more');
    if (!nLeft) { if (m) m.remove(); return; }
    if (!m) { m = document.createElement('a'); m.className = 'dn-more'; m.href = '/account/'; w.appendChild(m); }
    m.textContent = '+' + nLeft + ' MORE ON YOUR CARD →';
  }
  function dot(n) {
    var link = document.getElementById('cardLink'); if (!link) return;
    var d = document.getElementById('dnDot');
    if (!n) { if (d) d.remove(); return; }
    if (!d) { d = document.createElement('span'); d.id = 'dnDot'; d.className = 'dn-dot'; link.parentNode.insertBefore(d, link.nextSibling); }
    d.textContent = n > 9 ? '9+' : String(n);
    d.title = n + ' new challenge update' + (n > 1 ? 's' : '');
  }

  function left(c) {
    var ms = Number(c.closes_at || 0) - Date.now();
    if (!(ms > 0)) return '';
    return ms > 36e5 ? Math.round(ms / 36e5) + 'h left' : Math.max(1, Math.round(ms / 6e4)) + 'm left';
  }

  // ---- presence + friends (phase 2, v5) ----
  function currentGame() {
    var m = path.match(/^\/games\/([^/]+)\/?/);
    return m ? m[1] : null;
  }
  function presenceBeat(game) {
    var t = tok(); if (!t) return;
    fetch(API + '/api/presence', { method: 'POST', cache: 'no-store',
      headers: { 'Authorization': '***' + t, 'Content-Type': 'application/json' },
      body: JSON.stringify({ game: game || null }) }).catch(function () {});
  }
  var playedThisSession = {}; // "playing X" toasts: once per friend per session (resets on reload)
  function friendToast(kind, f) {
    var w = ui();
    var g = (f.presence && f.presence.game) || '';
    var a = document.createElement('a');
    a.className = 'dn' + (kind === 'play' ? ' open' : ' res');
    a.href = kind === 'req' ? '/account/' : '/games/' + encodeURIComponent(g) + '/';
    a.innerHTML = '<span class="ic">' + (kind === 'req' ? '👋' : '🟢') + '</span><span class="tx"><span class="k">' +
      (kind === 'req' ? 'FRIEND REQUEST' : 'FRIEND ONLINE') + '</span>' +
      '<div class="m"><b>' + esc(f.handle) + '</b>' + (kind === 'play' ? ' is playing ' + esc(gName(g)) : '') + '</div></span>' +
      '<span class="go">' + (kind === 'req' ? 'VIEW' : 'JOIN') + '</span>' +
      '<button class="x" type="button" aria-label="Dismiss">×</button>';
    a.querySelector('.x').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation(); a.classList.add('out'); setTimeout(function () { a.remove(); }, 300);
    });
    w.appendChild(a);
    setTimeout(function () { if (a.isConnected) { a.classList.add('out'); setTimeout(function () { a.remove(); }, 300); } }, 14000);
  }
  function friendsToasts(j, a) {
    if (!j || !j.ok) return;
    var s = load(a), changed = false;
    (j.pending_in || []).forEach(function (f) {
      if (!s.freq[f.id]) { s.freq[f.id] = Date.now(); changed = true; if (MODE !== 'account') friendToast('req', f); }
    });
    // "playing X" toasts: off by default, once per friend per session
    try {
      if (localStorage.getItem('dsda-friend-presence-toasts') === 'on' && MODE !== 'account') {
        (j.accepted || []).forEach(function (f) {
          var p = f.presence || {};
          if (p.online && p.game && !playedThisSession[f.id]) { playedThisSession[f.id] = 1; friendToast('play', f); }
        });
      }
    } catch (e) {}
    if (changed) save(a, s);
  }

  function describe(c, me, kind) {
    var games = (c.games || []);
    var gtxt = games.map(function (g) { return gEm(g) + ' ' + gName(g); }).join(' + ') || 'a challenge';
    if (kind === 'inv') {
      var tries = c.attempts ? c.attempts + (c.attempts > 1 ? ' tries' : ' try') : '';
      return { kind: 'inv', icon: '⚔️', k: 'NEW CHALLENGE', go: 'VIEW',
        m: '<b>' + esc(c.creator || 'Someone') + '</b> challenged you',
        s: esc([gtxt, tries, left(c)].filter(Boolean).join(' · ')) };
    }
    if (kind === 'open') {
      var bits = [gtxt];
      if (c.attempts) bits.push(c.attempts + (c.attempts > 1 ? ' tries' : ' try'));
      if (c.players_n) bits.push(c.players_n + ' in');
      if (left(c)) bits.push(left(c));
      return { kind: 'open', icon: c.bounty ? '🏆' : '🔓', k: c.bounty ? 'OPEN BOUNTY' : 'OPEN CHALLENGE', go: 'JOIN',
        m: '<b>' + esc(c.creator || 'Someone') + '</b> opened a challenge', s: esc(bits.join(' · ')) };
    }
    var won = c.rank === 1, other = same(c.creator, me) ? (c.opponent || '') : (c.creator || '');
    return { kind: 'res', icon: won ? '🏆' : '⚔️', k: 'RESULTS ARE IN', go: 'SEE',
      m: won ? (other ? 'You beat <b>' + esc(other) + '</b>' : '<b>You won!</b>')
             : (c.rank ? 'You placed <b>#' + c.rank + '</b>' + (other ? ' vs ' + esc(other) : '') : (other ? '<b>' + esc(other) + '</b> took it' : 'Challenge settled')),
      s: esc(gtxt + (c.title ? ' · ' + c.title : '')) };
  }

  // ---- the loop ----
  var busy = false, timer = null;
  function poll() {
    var t = tok();
    if (!t) { dot(0); return; }
    if (busy || document.hidden) return; busy = true;
    var a = null;
    whoAmI(t).then(function (w) {
      if (!w) throw new Error('no identity');                 // can't confirm who we are: stay quiet
      a = w;
      return Promise.all([
        fetch(API + '/api/challenge/mine', { headers: { 'dsda-token': t }, cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }),
        // public list of live open-link challenges; absent (404) until the Worker serves it
        fetch(API + '/api/challenge/open', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
        // friends (phase 2): presence + request/playing toasts; absent (404) until the Worker serves it
        fetch(API + '/api/friends', { headers: { 'Authorization': '***' + t }, cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
      ]);
    })
      .then(function (rs) {
        busy = false;
        presenceBeat(currentGame());   // phase 2: heartbeat (game from the path, null in menus)
        friendsToasts(rs[2], a);       // phase 2: 👋 request + 🟢 playing toasts
        var j = rs[0], openList = (rs[1] && rs[1].challenges) || [];
        if (!j) return;
        var list = (j && j.challenges) || [];
        var me = a.handle, s = load(a), now = Date.now();
        var firstRun = !s.init;
        var here = MODE === 'challenge' ? new URLSearchParams(location.search).get('c') : null;
        var news = [];
        list.forEach(function (c) {
          if (!c || !c.id) return;
          if (MODE === 'account' || c.id === here) { s.inv[c.id] = s.inv[c.id] || now; if (c.status === 'settled') s.res[c.id] = s.res[c.id] || now; return; }
          if (isInvite(c, me) && !s.inv[c.id]) news.push({ c: c, kind: 'inv' });
          else if (isFreshResult(c) && !s.res[c.id]) {
            // first run on this device: don't replay a week of old results
            if (firstRun) s.res[c.id] = now; else news.push({ c: c, kind: 'res' });
          }
        });
        // open challenges I'm not in and didn't make: once each. First run on a device: only the last 12h.
        var inIt = {}; list.forEach(function (c) { if (c && c.id) inIt[c.id] = 1; });
        openList.forEach(function (c) {
          if (!c || !c.id || inIt[c.id] || same(c.creator, me) || s.open[c.id]) return;
          if (c.closes_at && c.closes_at <= now) return;
          if (c.status && c.status !== 'open' && c.status !== 'live') return;
          if (MODE === 'account' || c.id === here) { s.open[c.id] = now; return; }
          if (firstRun && Number(c.created_at || 0) < now - 12 * 36e5) { s.open[c.id] = now; return; }
          news.push({ c: c, kind: 'open' });
        });
        if (firstRun) s.init = now;
        save(a, s);
        if (MODE === 'account') { dot(0); return; }
        dot(news.length);
        if (MODE !== 'hall' && MODE !== 'challenge') return;
        news.sort(function (x, y) { var r = { inv: 0, open: 1, res: 2 }; return (r[x.kind] - r[y.kind]) || (Number(y.c.created_at || 0) - Number(x.c.created_at || 0)); });
        var max = (window.matchMedia && matchMedia('(max-width: 640px)').matches) ? 1 : 3;   // one toast on a phone, the rest behind +N
        news.slice(0, max).forEach(function (n) {
          var d = describe(n.c, me, n.kind); d.id = n.kind + ':' + n.c.id; d.cid = n.c.id;
          toast(d, function () {
            var s2 = load(a); s2[n.kind][n.c.id] = Date.now(); save(a, s2);
            var d0 = document.getElementById('dnDot'); var left0 = d0 ? (parseInt(d0.textContent, 10) || 1) - 1 : 0; dot(left0);
          });
        });
        more(Math.max(0, news.length - max));
      })
      .catch(function () { busy = false; });
  }
  function start() {
    poll();
    clearInterval(timer); timer = setInterval(poll, POLL_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
    window.addEventListener('DSDA:account-login', poll);
    window.addEventListener('DSDA:account-logout', function () { who = null; dot(0); if (wrap) wrap.innerHTML = ''; shown = {}; });
    // phase 2: send {game} immediately on game_start (arcade-social dispatches it)
    window.addEventListener('DSDA:game-start', function (e) { presenceBeat((e.detail && e.detail.game) || currentGame()); });
  }
  // test hook: window.__dsdaNotify.poll()
  window.__dsdaNotifyPoll = poll;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
