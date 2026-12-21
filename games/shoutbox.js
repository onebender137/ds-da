/* shoutbox.js — Hall Shoutbox (one shared room in the arcade hall).
 *
 * Worker: GET/POST /api/shoutbox, POST /api/shoutbox/:id/report,
 *         POST /api/shoutbox/:id/react { emoji, on },
 *         /api/shoutbox/admin/* (session + ADMIN_ACCOUNT_IDS; never a secret in the browser).
 * Rules:  everyone reads; any signed-in account reacts; wallet-linked + 1 game played to post
 *         (server enforces).
 *         Text only: every player string goes in with textContent. Only ds-da.ca links
 *         are made clickable; the Worker rejects outside links outright.
 * Polls:  6 s while the room is open, 45 s while closed (unread dot), paused when hidden.
 * Pad:    the hall's own controller code routes to DSDAShout.pad(name) while the room is open
 *         (X opens it). Up/Down scroll, Left/Right move between chips/input/POST,
 *         A = press (the input opens the on-screen keyboard), B = close.
 *         Y = react: Up/Down pick a post, Left/Right pick an emoji, A = on/off, B or Y = done.
 */
(function () {
  'use strict';
  if (window.DSDAShout) return;
  var API = function () { return window.DSDA_API_BASE || ''; };
  var SEEN_KEY = 'dsda-shout-seen';
  var QUICK = ['GG 🤝', 'Nice run! 🔥', 'Rematch? ⚔', 'LOL 😂', 'Who’s on? 🎮'];
  // Reactions: the Worker takes only these keys (src/shoutbox.js REACTIONS).
  var RX = [['fire', '🔥'], ['crown', '👑'], ['lol', '😂'], ['skull', '💀'], ['shroom', '🍄'], ['heart', '❤️']];
  var S = { padRx: false, padE: 0, rxFor: null, rxWant: {}, open: false, posts: [], me: null, meAt: 0, timer: null, busy: false, focus: -1, menuFor: null, lastTop: 0 };

  function tok() { try { return localStorage.getItem('dsda-token') || ''; } catch (e) { return ''; } }
  function seen() { try { return +localStorage.getItem(SEEN_KEY) || 0; } catch (e) { return 0; } }
  function setSeen(id) { try { localStorage.setItem(SEEN_KEY, String(id)); } catch (e) {} }
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  function ago(ts) {
    var m = Math.floor((Date.now() - Number(ts || 0)) / 6e4);
    if (!(m >= 1)) return 'now'; if (m < 60) return m + 'm';
    var h = Math.floor(m / 60); return h < 24 ? h + 'h' : Math.floor(h / 24) + 'd';
  }
  function lbl(g) { try { return DSDA.gameLabel(g); } catch (e) { return g; } }
  function req(method, path, body) {
    var h = { 'Content-Type': 'application/json' }, t = tok();
    if (t) h.Authorization = 'Bearer ' + t;
    return fetch(API() + path, { method: method, headers: h, cache: 'no-store', body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j.__status = r.status; return j; }); })
      .catch(function () { return { __status: 0, error: 'network error' }; });
  }

  // ---------- styles ----------
  function css() {
    if (document.getElementById('dsda-shout-css')) return;
    var st = document.createElement('style'); st.id = 'dsda-shout-css';
    st.textContent =
      '#shoutBtn{position:relative}#shoutBtn .sd{position:absolute;top:2px;right:3px;width:9px;height:9px;border-radius:50%;background:#ff3df2;box-shadow:0 0 8px #ff3df2;display:none}' +
      '#shoutBtn.unread .sd{display:block}' +
      '#dsda-shout{position:fixed;inset:0;z-index:2147482600;visibility:hidden}#dsda-shout.on{visibility:visible}' +
      '#dsda-shout .bg{position:absolute;inset:0;background:rgba(0,0,0,.45);opacity:0;transition:opacity .2s}#dsda-shout.on .bg{opacity:1}' +
      '#dsda-shout .pn{position:absolute;top:0;right:0;bottom:0;width:min(420px,100%);display:flex;flex-direction:column;background:linear-gradient(170deg,#101a2b,#070b14 70%);' +
      'border-left:1px solid rgba(0,229,255,.25);box-shadow:-20px 0 60px rgba(0,0,0,.5);transform:translateX(100%);transition:transform .22s ease;color:#e6edf2;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}' +
      '#dsda-shout.on .pn{transform:none}' +
      '@media (max-width:640px){#dsda-shout .pn{top:auto;left:0;width:100%;height:78vh;border-left:0;border-top:1px solid rgba(0,229,255,.25);border-radius:18px 18px 0 0;transform:translateY(100%)}}' +
      '#dsda-shout .hd{display:flex;align-items:center;gap:10px;padding:14px 16px 10px;border-bottom:1px solid rgba(255,255,255,.07)}' +
      '#dsda-shout .tt{font-weight:800;letter-spacing:.12em;font-size:14px;background:linear-gradient(90deg,#ffd23f,#ff3df2,#00e5ff);-webkit-background-clip:text;background-clip:text;color:transparent}' +
      '#dsda-shout .sub{font-size:11px;color:#7f93ad;letter-spacing:.06em}' +
      '#dsda-shout .x{margin-left:auto;width:34px;height:34px;border-radius:50%;border:1px solid rgba(255,255,255,.15);background:rgba(255,255,255,.04);color:#cfe;font-size:15px;cursor:pointer}' +
      '#dsda-shout .ls{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:8px 10px;display:flex;flex-direction:column;gap:2px;scrollbar-width:thin}' +
      '#dsda-shout .po{position:relative;padding:7px 34px 7px 10px;border-radius:10px;font-size:14px;line-height:1.35;overflow-wrap:anywhere}' +
      '#dsda-shout .po:hover{background:rgba(255,255,255,.03)}' +
      '#dsda-shout .po .nm{font-weight:800;color:#9fe9ff;text-decoration:none;margin-right:6px}#dsda-shout .po .nm:hover{text-decoration:underline}' +
      '#dsda-shout .po .tm{font-size:11px;color:#62748c;margin-left:6px}' +
      '#dsda-shout .po .beat{display:inline-block;margin-left:8px;padding:2px 8px;border-radius:999px;border:1px solid rgba(255,210,63,.6);color:#ffd23f;font:800 10px/1.5 ui-monospace,monospace;letter-spacing:1px;text-decoration:none;white-space:nowrap;vertical-align:1px}' +
      '#dsda-shout .po .beat:hover,#dsda-shout .po .beat:focus-visible{background:#ffd23f;color:#1a1200;outline:none}' +
      'html:not(.dark) #dsda-shout .po .beat{color:#7a5a00;border-color:rgba(122,90,0,.5)}' +
      '#dsda-shout .po.sys{background:linear-gradient(90deg,rgba(255,210,63,.10),rgba(255,61,242,.06));border:1px solid rgba(255,210,63,.22);color:#ffe9a8;font-weight:600;margin:3px 0}' +
      '#dsda-shout .po.mine .nm{color:#ff9ef8}' +
      '#dsda-shout .po a.ln{color:#35e0ff}' +
      '#dsda-shout .mb{position:absolute;top:5px;right:6px;width:24px;height:24px;border-radius:6px;border:0;background:transparent;color:#62748c;cursor:pointer;font-size:15px;line-height:1}' +
      '#dsda-shout .mb:hover,#dsda-shout .mb:focus-visible{background:rgba(255,255,255,.08);color:#fff}' +
      '#dsda-shout .mn{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}' +
      '#dsda-shout .mn button{all:unset;cursor:pointer;font-size:11.5px;font-weight:700;padding:4px 9px;border-radius:999px;border:1px solid rgba(255,255,255,.18);color:#cfe}' +
      '#dsda-shout .mn button.dg{border-color:rgba(255,90,90,.5);color:#ff9a9a}#dsda-shout .mn button:hover,#dsda-shout .mn button:focus-visible{background:rgba(255,255,255,.08)}' +
      // reactions: chips under a post, ☺+ opens the tray
      '#dsda-shout .rx{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px}' +
      '#dsda-shout .rc,#dsda-shout .ra{all:unset;box-sizing:border-box;font-size:12.5px;font-weight:600;line-height:20px;min-height:28px;padding:3px 9px;border-radius:999px;border:1px solid rgba(255,255,255,.16);color:#cfe}' +
      '#dsda-shout button.rc,#dsda-shout button.ra{cursor:pointer;touch-action:manipulation}' +
      '#dsda-shout .ra{color:#7f93ad;border-color:rgba(255,255,255,.1)}#dsda-shout .ra.solo{margin-left:6px;vertical-align:middle}' +
      '#dsda-shout button.rc:hover,#dsda-shout button.ra:hover{background:rgba(255,255,255,.08)}#dsda-shout button.rc:focus-visible,#dsda-shout button.ra:focus-visible{outline:2px solid #ffd23f;outline-offset:1px}' +
      '#dsda-shout .rc.me{border-color:#ffd23f;color:#ffd23f;background:rgba(255,210,63,.12)}' +
      '#dsda-shout .rt .rc{font-size:20px;line-height:28px;min-height:38px;padding:4px 9px}' +
      '#dsda-shout .rw2{font-size:12px;font-weight:400;color:#8fa2ba;margin-top:5px}' +
      'html:not(.dark) #dsda-shout .rc{color:#2a2a2a;border-color:rgba(0,0,0,.2)}html:not(.dark) #dsda-shout .ra,html:not(.dark) #dsda-shout .rw2{color:#6b6455;border-color:rgba(0,0,0,.15)}' +
      'html:not(.dark) #dsda-shout .rc.me{color:#6b4e00;border-color:#a37a00;background:rgba(201,162,39,.18)}' +
      '#dsda-shout .em{margin:auto;color:#7f93ad;text-align:center;font-size:14px;padding:30px 20px}' +
      '#dsda-shout .ft{border-top:1px solid rgba(255,255,255,.07);padding:10px 12px calc(12px + env(safe-area-inset-bottom,0px))}' +
      '#dsda-shout .ch{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding-bottom:8px}' +
      '#dsda-shout .ch button{all:unset;flex:none;cursor:pointer;font-size:12.5px;padding:6px 11px;border-radius:999px;border:1px solid rgba(0,229,255,.3);color:#bdf4ff;background:rgba(0,229,255,.05)}' +
      // quick replies: side panel wraps so every one shows; phone sheet stays one swipe row, faded where there's more
      '@media (min-width:641px){#dsda-shout .ch{flex-wrap:wrap;overflow:visible}}' +
      '@media (max-width:640px){#dsda-shout .ch.more{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 44px),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 44px),transparent)}}' +
      '#dsda-shout .rw{display:flex;gap:8px}' +
      '#dsda-shout .in{flex:1;min-width:0;padding:11px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);color:#fff;font-size:15px}' +
      '#dsda-shout .go{padding:0 16px;border-radius:12px;border:0;font-weight:800;letter-spacing:.06em;cursor:pointer;color:#05111c;background:linear-gradient(90deg,#00e5ff,#9dff20)}' +
      '#dsda-shout .go:disabled{opacity:.5;cursor:default}' +
      '#dsda-shout .nt{font-size:12.5px;color:#7f93ad;padding:4px 2px 0;min-height:16px}#dsda-shout .nt.err{color:#ff8a8a}' +
      '#dsda-shout .gate{font-size:13.5px;color:#a9b8cc;text-align:center;padding:6px}#dsda-shout .gate a{color:#35e0ff}' +
      '#dsda-shout .po.padrow{background:rgba(255,210,63,.08);box-shadow:inset 3px 0 0 #ffd23f}' +
      '#dsda-shout .ph{display:none;font-size:12px;color:#8fa2ba;text-align:center;padding-top:6px}body.pad-on #dsda-shout .ph{display:block}html:not(.dark) #dsda-shout .ph{color:#6b6455}' +
      '#dsda-shout .padsel{outline:2px solid #ffd23f !important;outline-offset:2px}' +
      'html:not(.dark) #dsda-shout .pn{background:#fbfaf6;color:#1f1a10;border-color:rgba(154,123,26,.3)}' +
      'html:not(.dark) #dsda-shout .po .nm{color:#0b6b86}html:not(.dark) #dsda-shout .po.sys{color:#6b4e00;background:rgba(201,162,39,.12)}' +
      'html:not(.dark) #dsda-shout .in{background:#fff;color:#1f1a10;border-color:rgba(0,0,0,.15)}html:not(.dark) #dsda-shout .ch button{color:#0b6b86;border-color:rgba(0,120,150,.3)}' +
      'html:not(.dark) #dsda-shout .mn button{color:#2a2a2a;border-color:rgba(0,0,0,.2)}html:not(.dark) #dsda-shout .mn button.dg{color:#b3261e;border-color:rgba(179,38,30,.4)}' +
      'html:not(.dark) #dsda-shout .x{color:#333;border-color:rgba(0,0,0,.2)}html:not(.dark) #dsda-shout .sub,html:not(.dark) #dsda-shout .tm{color:#7a7363}' +
      'html:not(.dark) #dsda-shout .mb{color:#7a7363}html:not(.dark) #dsda-shout .hd,html:not(.dark) #dsda-shout .ft{border-color:rgba(0,0,0,.08)}' +
      // on-screen keyboard (osk.js ships without CSS; same look as the profile page's), ABOVE the room
      '.osk{position:fixed;left:0;right:0;bottom:0;z-index:2147482700;background:rgba(10,14,20,.98);border-top:1px solid rgba(201,162,39,.3);padding:12px 12px 14px;transform:translateY(100%);transition:transform .2s ease}' +
      '.osk.on{transform:translateY(0)}.osk-grid{display:flex;flex-direction:column;gap:6px}.osk-row{display:flex;gap:6px;justify-content:center}' +
      '.osk-key{flex:1;max-width:52px;min-height:44px;border-radius:8px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.06);color:#f5f2e9;font:600 15px system-ui,sans-serif;cursor:pointer}' +
      '.osk-key.hl{background:linear-gradient(120deg,#c9a227,#ffd54a);color:#0a0e14;border-color:transparent}.osk-key.osk-space{flex:4;max-width:none}' +
      '.osk-key.osk-done{flex:1.5;max-width:none;background:linear-gradient(120deg,#c9a227,#ffd54a);color:#0a0e14}' +
      '.osk-emoji{display:flex;gap:4px;padding:6px 0;overflow-x:auto;scrollbar-width:none}.osk-emoji-k{flex:none;width:38px;height:38px;border-radius:8px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.05);font-size:18px;cursor:pointer}' +
      '.osk-emoji-k.hl{border-color:#c9a227}.osk-bar{display:flex;gap:6px;margin-top:8px}.osk-bar .osk-key{flex:1}';
    document.head.appendChild(st);
  }

  // ---------- account (is_admin, wallet) — refreshed at most every 5 min ----------
  function loadMe() {
    if (!tok()) { S.me = null; return Promise.resolve(null); }
    if (S.me && Date.now() - S.meAt < 300000) return Promise.resolve(S.me);
    return req('GET', '/api/account/me').then(function (j) { S.me = (j && j.account) || null; S.meAt = Date.now(); return S.me; });
  }

  // ---------- text: plain text, only ds-da.ca links become clickable ----------
  // ds-da.ca links, with or without https:// (not a sub-part of another host like evil-ds-da.ca)
  var LINK = /(?<![\w.-])(?:https?:\/\/)?(?:www\.)?ds-da\.ca(?:\/[^\s]*)?/gi;
  function fillText(node, text) {
    var last = 0, m; LINK.lastIndex = 0;
    while ((m = LINK.exec(text))) {
      if (m.index > last) node.appendChild(document.createTextNode(text.slice(last, m.index)));
      var a = el('a', 'ln', m[0]); a.href = /^https?:\/\//i.test(m[0]) ? m[0] : 'https://' + m[0]; node.appendChild(a);
      last = m.index + m[0].length;
    }
    if (last < text.length) node.appendChild(document.createTextNode(text.slice(last)));
  }

  // ---------- UI ----------
  var R = {};
  function build() {
    if (R.root) return;
    css();
    var root = el('div'); root.id = 'dsda-shout'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Hall shoutbox');
    var bg = el('div', 'bg'); bg.onclick = close;
    var pn = el('div', 'pn');
    var hd = el('div', 'hd');
    var ttl = el('div'); ttl.appendChild(el('div', 'tt', '📣 THE HALL')); R.sub = el('div', 'sub', 'one room for the whole arcade'); ttl.appendChild(R.sub);
    var x = el('button', 'x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.onclick = close;
    hd.appendChild(ttl); hd.appendChild(x);
    R.ls = el('div', 'ls'); R.ls.setAttribute('aria-live', 'polite');
    R.ls.addEventListener('scroll', function () { if (R.ls.scrollTop < 40) older(); });
    R.ft = el('div', 'ft');
    pn.appendChild(hd); pn.appendChild(R.ls); pn.appendChild(R.ft);
    root.appendChild(bg); root.appendChild(pn);
    document.body.appendChild(root);
    // the 3D hall listens on window for drag + wheel (and preventDefaults the wheel): keep the room's to itself
    ['pointerdown', 'pointermove', 'pointerup'].forEach(function (t) { root.addEventListener(t, function (e) { e.stopPropagation(); }, { passive: true }); });
    root.addEventListener('wheel', function (e) {
      e.stopPropagation();
      var over = R.ls.contains(e.target) && R.ls.scrollHeight > R.ls.clientHeight, chips = e.target.closest && e.target.closest('.ch');
      if (chips && chips.scrollWidth > chips.clientWidth) chips.scrollLeft += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;   // wheel = sideways
      if (!over && !e.ctrlKey) e.preventDefault();   // nothing to scroll here: don't move the page behind (grid view)
    }, { passive: false });
    R.root = root;
    document.addEventListener('keydown', function (e) { if (S.open && e.key === 'Escape' && !(window.OSK && OSK.isOpen && OSK.isOpen())) { e.preventDefault(); close(); } });
  }

  function hint() {
    if (!R.ph) return;
    R.ph.textContent = S.padRx ? '↕ post  ·  ↔ emoji  ·  Ⓐ react  ·  Ⓑ done' : (S.me ? 'Ⓨ react  ·  ' : '') + '↕ scroll  ·  Ⓑ close';
  }
  function footer() { footerBody(); R.ph = el('div', 'ph'); R.ft.appendChild(R.ph); hint(); }
  function footerBody() {
    var ft = R.ft; ft.innerHTML = '';
    var me = S.me;
    if (!tok() || !me) {
      var g = el('div', 'gate'); g.appendChild(document.createTextNode('Reading is free. '));
      var a = el('a', null, 'Sign in'); a.href = '/account/'; g.appendChild(a); g.appendChild(document.createTextNode(' to shout and react.'));
      ft.appendChild(g); R.in = null; R.nt = null; return;
    }
    if (!me.wallet_linked) {
      var g2 = el('div', 'gate'); g2.appendChild(document.createTextNode('React away! Posting needs a linked wallet. '));
      var a2 = el('a', null, 'Link one on your card →'); a2.href = '/account/'; g2.appendChild(a2);
      ft.appendChild(g2); R.nt = el('div', 'nt'); ft.appendChild(R.nt); R.in = null; return;
    }
    var ch = el('div', 'ch');
    QUICK.forEach(function (q) { var b = el('button', 'qk', q); b.type = 'button'; b.onclick = function () { send(q); }; ch.appendChild(b); });
    var rw = el('div', 'rw');
    R.in = el('input', 'in'); R.in.type = 'text'; R.in.maxLength = 280; R.in.placeholder = 'Say something to the hall…'; R.in.autocomplete = 'off'; R.in.enterKeyHint = 'send';
    R.in.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); send(R.in.value); } });
    R.go = el('button', 'go', 'POST'); R.go.type = 'button'; R.go.onclick = function () { send(R.in.value); };
    rw.appendChild(R.in); rw.appendChild(R.go);
    R.nt = el('div', 'nt');
    var fade = function () { ch.classList.toggle('more', ch.scrollLeft + ch.clientWidth < ch.scrollWidth - 4); };
    ch.addEventListener('scroll', fade, { passive: true });
    if (window.ResizeObserver) new ResizeObserver(fade).observe(ch);
    ft.appendChild(ch); fade(); ft.appendChild(rw); ft.appendChild(R.nt);
  }
  function note(t, err) { if (R.nt) { R.nt.textContent = t || ''; R.nt.classList.toggle('err', !!err); } }

  // ---------- reactions ----------
  // The feed is one shared cached copy, so a poll can be a few seconds behind your tap. S.rxWant
  // remembers what you just tapped ("post:key" -> on/off) and wins over the feed for 12 s.
  function reactors(p, key) {
    var me = S.me, list = ((p.rx || {})[key] || []);
    var w = me && S.rxWant[p.id + ':' + key];
    if (w && Date.now() < w.until) {
      list = list.filter(function (r) { return r[0] !== me.id; });
      if (w.on) list = list.concat([[me.id, me.handle]]);
    }
    return list;
  }
  function iReacted(p, key) { return !!S.me && reactors(p, key).some(function (r) { return r[0] === S.me.id; }); }
  function names(list) {
    var n = list.slice(0, 12).map(function (r) { return S.me && r[0] === S.me.id ? 'you' : (r[1] || 'player'); }).join(', ');
    return list.length > 12 ? n + ' +' + (list.length - 12) : n;
  }
  function react(p, key) {
    if (!S.me) return;
    var k = p.id + ':' + key, w = { on: !iReacted(p, key), until: Date.now() + 12000 };
    S.rxWant[k] = w; note(''); render(false);
    req('POST', '/api/shoutbox/' + p.id + '/react', { emoji: key, on: w.on }).then(function (j) {
      if (j.__status !== 200 || !j.ok) {
        if (S.rxWant[k] === w) delete S.rxWant[k];   // put it back the way it was
        note(j.error || 'Couldn’t react — try again', true);
      } else {
        S.posts.forEach(function (q) { if (q.id === p.id) q.rx = j.rx; });
        if (S.rxWant[k] === w) w.until = Date.now() + 12000;
      }
      render(false);
    });
  }
  function rxButton(p, r, tray) {
    var list = reactors(p, r[0]), mine = iReacted(p, r[0]), live = !!S.me;
    var b = el(live ? 'button' : 'span', 'rc' + (mine ? ' me' : ''), tray ? r[1] : r[1] + ' ' + list.length);
    if (list.length) b.title = names(list);
    if (live) {
      b.type = 'button'; b.dataset.rk = p.id + (tray ? ':t:' : ':c:') + r[0];
      b.setAttribute('aria-pressed', String(mine)); b.setAttribute('aria-label', r[0] + (tray ? '' : ', ' + list.length));
      b.onclick = function () { if (tray) { S.rxFor = null; S.padRx = false; } react(p, r[0]); };
    }
    return b;
  }
  function addReactions(row, p) {
    var used = RX.filter(function (r) { return reactors(p, r[0]).length; }), add = null;
    if (S.me) {
      add = el('button', 'ra' + (used.length ? '' : ' solo'), '☺+'); add.type = 'button'; add.dataset.rk = p.id + ':add';
      add.setAttribute('aria-label', 'Add a reaction'); add.setAttribute('aria-expanded', String(S.rxFor === p.id));
      add.onclick = function () {
        S.rxFor = S.rxFor === p.id ? null : p.id; S.menuFor = null; S.padRx = false; render(false);
        var t = S.rxFor && R.ls.querySelector('.rt'); if (t) try { t.parentNode.scrollIntoView({ block: 'nearest' }); } catch (e) {}
      };
    }
    if (used.length) {
      var x = el('div', 'rx'); used.forEach(function (r) { x.appendChild(rxButton(p, r, false)); });
      if (add) x.appendChild(add); row.appendChild(x);
    } else if (add) row.appendChild(add);
    if (S.me && S.rxFor === p.id) {
      var t = el('div', 'rx rt'); RX.forEach(function (r) { t.appendChild(rxButton(p, r, true)); }); row.appendChild(t);
      if (used.length) row.appendChild(el('div', 'rw2', used.map(function (r) { return r[1] + ' ' + names(reactors(p, r[0])); }).join('  ·  ')));
    }
  }

  function postRow(p) {
    var me = S.me, mine = me && p.account_id && p.account_id === me.id;
    var row = el('div', 'po' + (p.is_system ? ' sys' : '') + (mine ? ' mine' : ''));
    row.dataset.id = p.id;
    if (!p.is_system) {
      var nm = el('a', 'nm', p.handle || 'player'); nm.href = '/account/?player=' + encodeURIComponent(p.account_id || '');
      row.appendChild(nm);
    }
    var txt = String(p.text || '');
    if (p.is_system) try { txt = DSDA.champs.prettyShout(txt); } catch (e) {}   // raw board id + score -> board name + time
    var tx = el('span'); fillText(tx, txt); row.appendChild(tx);
    var bl = null; if (p.is_system) try { bl = DSDA.champs.beatLink(p); } catch (e) {}
    if (bl) { var bt = el('a', 'beat', '⚔ BEAT IT'); bt.href = bl; bt.title = 'Take them on — same game, same board'; row.appendChild(bt); }
    row.appendChild(el('span', 'tm', ago(p.created_at)));
    addReactions(row, p);
    // ⋯ menu: report (signed in, not your own, not system) + admin tools
    var canReport = !!(me && !mine && !p.is_system), admin = !!(me && me.is_admin);
    if (canReport || admin) {
      var mb = el('button', 'mb', '⋯'); mb.type = 'button'; mb.setAttribute('aria-label', 'Post options');
      mb.onclick = function () { S.menuFor = S.menuFor === p.id ? null : p.id; S.rxFor = null; S.padRx = false; render(false); };
      row.appendChild(mb);
      if (S.menuFor === p.id) {
        var mn = el('div', 'mn');
        if (canReport) ['spam', 'rude', 'cheating', 'other'].forEach(function (r) {
          var b = el('button', null, '🚩 ' + r); b.onclick = function () { report(p.id, r); }; mn.appendChild(b);
        });
        if (admin) {
          var d = el('button', 'dg', '🗑 Delete'); d.onclick = function () { adminDo('/api/shoutbox/admin/delete', { post_id: p.id }, 'Deleted'); }; mn.appendChild(d);
          if (p.account_id && !mine) {
            [['🔇 1h', 3600e3], ['🔇 24h', 864e5], ['🔇 forever', 0]].forEach(function (mu) {
              var b2 = el('button', 'dg', mu[0]);
              b2.onclick = function () { adminDo('/api/shoutbox/admin/mute', mu[1] ? { account_id: p.account_id, until_at: Date.now() + mu[1] } : { account_id: p.account_id }, 'Muted'); };
              mn.appendChild(b2);
            });
          }
        }
        row.appendChild(mn);
      }
    }
    return row;
  }

  function render(stick) {
    if (!R.ls) return;
    var atBottom = R.ls.scrollHeight - R.ls.scrollTop - R.ls.clientHeight < 60;
    var fk = document.activeElement && R.ls.contains(document.activeElement) && document.activeElement.dataset.rk;
    R.ls.innerHTML = '';
    var list = S.posts.slice().sort(function (a, b) { return a.id - b.id; });   // oldest at top, chat-style
    if (!list.length) R.ls.appendChild(el('div', 'em', 'Nobody’s shouted yet. Be the first 📣'));
    list.forEach(function (p) { R.ls.appendChild(postRow(p)); });
    if (stick || atBottom) R.ls.scrollTop = R.ls.scrollHeight;
    if (S.padRx) {
      var pr = R.ls.querySelector('.po[data-id="' + S.rxFor + '"]');
      if (!pr) { S.padRx = false; S.rxFor = null; }   // that post was removed
      else {
        pr.classList.add('padrow');
        var pb = pr.querySelectorAll('.rt .rc')[S.padE]; if (pb) pb.classList.add('padsel');
        pr.scrollIntoView({ block: 'nearest' });
      }
    }
    hint();
    if (fk) {   // the rebuild dropped keyboard focus: put it back (a used tray button hands over to ☺+)
      var f = R.ls.querySelector('[data-rk="' + fk + '"]') || R.ls.querySelector('[data-rk="' + fk.split(':')[0] + ':add"]');
      if (f) f.focus({ preventScroll: true });
    }
  }

  function merge(posts) {
    var byId = {}; S.posts.forEach(function (p) { byId[p.id] = p; });
    (posts || []).forEach(function (p) { byId[p.id] = p; });
    var all = Object.keys(byId).map(function (k) { return byId[k]; });
    all.sort(function (a, b) { return b.id - a.id; });
    S.posts = all.slice(0, 300);
  }
  // The latest page is the truth for everything at or above its oldest id. If it's a short page
  // (fewer than the server's 50), it IS the whole room — drop anything else we're holding
  // (that's how a mod-deleted oldest post disappears).
  function applyLatest(latest) {
    latest = latest || [];
    if (latest.length < 50) S.posts = [];
    else { var minId = latest[latest.length - 1].id; S.posts = S.posts.filter(function (p) { return p.id < minId; }); }
    merge(latest);
  }
  function topId() { return S.posts.reduce(function (m, p) { return Math.max(m, p.id); }, 0); }

  function poll() {
    if (document.hidden) return;
    req('GET', '/api/shoutbox').then(function (j) {
      if (!j || !j.posts) return;
      applyLatest(j.posts);
      var top = topId();
      if (S.open) { render(top > S.lastTop); setSeen(top); }
      S.lastTop = top;
      dot();
    });
  }
  function older() {
    if (S.busy || !S.posts.length) return;
    var oldest = S.posts[S.posts.length - 1].id; if (oldest <= 1) return;
    S.busy = true;
    req('GET', '/api/shoutbox?before=' + oldest + '&limit=50').then(function (j) {
      S.busy = false;
      if (!j || !j.posts || !j.posts.length) return;
      var h = R.ls.scrollHeight; merge(j.posts); render(false);
      R.ls.scrollTop = R.ls.scrollHeight - h;   // keep the reader's place
    });
  }
  function dot() {
    var b = document.getElementById('shoutBtn'); if (!b) return;
    var mineTop = 0, me = S.me;
    var unread = S.posts.some(function (p) { return p.id > seen() && !(me && p.account_id === me.id); });
    b.classList.toggle('unread', !S.open && unread);
  }

  function send(text) {
    text = String(text || '').trim();
    if (!text || S.sending) return;
    S.sending = true; if (R.go) R.go.disabled = true; note('Posting…');
    req('POST', '/api/shoutbox', { text: text }).then(function (j) {
      S.sending = false; if (R.go) R.go.disabled = false;
      if (j.__status !== 200 || !j.ok) { note(j.error || 'Couldn’t post — try again', true); return; }
      if (R.in) R.in.value = '';
      note('');
      if (j.posts) applyLatest(j.posts);
      S.lastTop = topId(); setSeen(S.lastTop); render(true);
    });
  }
  function report(id, reason) {
    S.menuFor = null; render(false);
    req('POST', '/api/shoutbox/' + id + '/report', { reason: reason }).then(function (j) {
      note(j.__status === 200 ? 'Reported — thanks. A mod will look at it.' : (j.__status === 409 ? 'You already reported that one.' : (j.error || 'Report failed')), j.__status !== 200 && j.__status !== 409);
    });
  }
  function adminDo(path, body, ok) {
    S.menuFor = null;
    req('POST', path, body).then(function (j) {
      note(j.__status === 200 ? ok + ' ✓' : (j.error || 'Failed'), j.__status !== 200);
      poll();
    });
  }

  function schedule() {
    clearInterval(S.timer);
    S.timer = setInterval(poll, S.open ? 6000 : 45000);
  }
  function open() {
    build();
    S.open = true; S.focus = -1;
    R.root.classList.add('on');
    loadMe().then(function () { footer(); render(true); });
    render(true); poll(); schedule();
    setSeen(topId()); dot();
  }
  function close() {
    if (!R.root) return;
    if (window.OSK && OSK.isOpen && OSK.isOpen()) { try { OSK.close(); } catch (e) {} }
    S.open = false; S.menuFor = null; S.rxFor = null; S.padRx = false;
    R.root.classList.remove('on');
    padClear(); schedule(); dot();
  }

  // ---------- controller (the hall's pad loop calls this while the room is open) ----------
  function targets() {
    if (!R.ft) return [];
    return Array.prototype.slice.call(R.ft.querySelectorAll('.qk, .in, .go, .gate a'));
  }
  function padClear() { targets().forEach(function (t) { t.classList.remove('padsel'); }); }
  function padFocus(i) {
    var t = targets(); if (!t.length) return;
    S.focus = Math.max(0, Math.min(t.length - 1, i));
    padClear(); t[S.focus].classList.add('padsel');
    try { t[S.focus].scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
  }
  // react mode: the post is held by id (S.rxFor), so new shouts arriving can't move the cursor
  function padReact(on) {
    S.menuFor = null; S.padRx = false; S.rxFor = null;
    if (on && S.me && S.posts.length) {
      var box = R.ls.getBoundingClientRect(), pick = null;   // start on the newest post in view
      Array.prototype.forEach.call(R.ls.querySelectorAll('.po'), function (r) { if (!pick || r.getBoundingClientRect().bottom <= box.bottom + 2) pick = r; });
      if (pick) { S.padRx = true; S.padE = 0; S.rxFor = +pick.dataset.id; padClear(); S.focus = -1; }
    }
    render(false);
  }
  function padReactKey(name) {
    var ids = S.posts.map(function (p) { return p.id; }).sort(function (a, b) { return a - b; }), i = ids.indexOf(S.rxFor);
    if (name === 'B' || name === 'Y') { padReact(false); return; }
    if (name === 'UP' || name === 'DOWN') {
      var n = Math.max(0, Math.min(ids.length - 1, i + (name === 'UP' ? -1 : 1)));
      S.rxFor = ids[n]; render(false); if (n === 0) older(); return;
    }
    if (name === 'LEFT' || name === 'RIGHT') { S.padE = (S.padE + (name === 'RIGHT' ? 1 : RX.length - 1)) % RX.length; render(false); return; }
    if (name === 'A' || name === 'START') { var p = S.posts.filter(function (q) { return q.id === S.rxFor; })[0]; if (p) react(p, RX[S.padE][0]); }
  }
  function pad(name) {
    if (!S.open) return false;
    if (window.OSK && OSK.isOpen && OSK.isOpen()) { return OSK.pad(String(name).toLowerCase()); }
    if (S.padRx) { padReactKey(name); return true; }
    if (name === 'Y') { padReact(true); return true; }
    var t = targets();
    if (name === 'B') { close(); return true; }
    if (name === 'UP') { R.ls.scrollBy({ top: -120, behavior: 'smooth' }); return true; }
    if (name === 'DOWN') { R.ls.scrollBy({ top: 120, behavior: 'smooth' }); return true; }
    if (name === 'LEFT' || name === 'RIGHT') { padFocus(S.focus < 0 ? (t.length - 2) : S.focus + (name === 'RIGHT' ? 1 : -1)); return true; }
    if (name === 'A' || name === 'START') {
      if (S.focus < 0) { padFocus(Math.max(0, t.length - 2)); return true; }   // first press: land on the input
      var cur = t[S.focus]; if (!cur) return true;
      if (cur.classList.contains('in')) {
        if (window.OSK && OSK.open) OSK.open(cur, { onDone: function () { send(cur.value); } });
        else cur.focus();
      } else cur.click();
      return true;
    }
    return false;
  }

  // ---------- the hall pill ----------
  function mountPill() {
    var host = document.getElementById('arcadePass');
    if (!host || document.getElementById('shoutBtn')) return;
    css();
    var b = el('button'); b.id = 'shoutBtn'; b.type = 'button'; b.title = 'The hall shoutbox';
    // icon + label spans: the phone dock stacks them; X keycap shows while a pad is in use
    var ic = el('span', 'dki'); ic.textContent = '📣'; var lb = el('span', 'dkl'); lb.textContent = 'Shout';
    var gl = el('span', 'dk-gl'); gl.textContent = 'X'; gl.setAttribute('aria-hidden', 'true');
    b.appendChild(ic); b.appendChild(document.createTextNode(' ')); b.appendChild(lb); b.appendChild(el('i', 'sd')); b.appendChild(gl);
    b.onclick = open;
    var after = document.getElementById('lbLink');
    if (after && after.nextSibling) host.insertBefore(b, after.nextSibling); else host.appendChild(b);
  }

  window.DSDAShout = { open: open, close: close, isOpen: function () { return S.open; }, pad: pad, refresh: poll };
  function boot() {
    mountPill(); poll(); schedule();
    loadMe();
    document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
    if (/[?&]shout=1\b/.test(location.search)) open();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
