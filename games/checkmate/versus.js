/* Checkmate Versus — online 1v1 chess (turn-based, DO-authoritative).
 *
 * A socket / protocol / UI forwarder over the authoritative VersusRoom DO.
 * The DO (dsda-board src/versus.js) is the source of truth: it validates every
 * move, owns both clocks, and decides the result. The client is a thin
 * renderer + input forwarder:
 *   - both seats send {t:'ready'} -> DO assigns colors -> {t:'start', colors, fen, clocks, ...}
 *   - the board renders from the DO's FEN (state.fen); the client never applies a move locally
 *   - a legal move is sent as {t:'move', f, to, p}; the DO validates + broadcasts {t:'state'}
 *   - clocks render from state.clocks + state.clockStartedAt (server is the source of truth;
 *     the client only ticks the active color locally between updates for smooth display)
 *   - chat text is allowed ANYTIME in chess (the DO: chatTextAnytime)
 *
 * Exposes window.__cmVs (the interface the index.html module hooks call):
 *   active, onKey(e), openLobby(), joinByCode(code), endMatch(),
 *   sendMove(f,to,p), sendPause(), sendResume(), sendResign(), sendRematch(),
 *   sendChat(quick,text), onFrame()
 *
 * The index.html module exposes (window.* because versus.js is a plain script
 * and can't reach the module's `let`/`function` bindings):
 *   window.__cmStartMatch(frame, seat)  — render the DO's start frame
 *   window.__cmRenderState(frame)       — render the DO's state frame
 *   window.__cmVsOver()                 — freeze the board on result
 *   window.__cmVsPause(paused)          — set the module's paused flag
 *
 * Load as a plain script AFTER engine.js, BEFORE the main ES module.
 */
(function () {
  'use strict';

  // ---- config ----
  var q = new URLSearchParams(location.search);
  var VS_CODE = (q.get('vs') || '').trim().toUpperCase();
  // same-origin default (''); ?api= / DSDA_API_BASE override for local dev.
  var API = (q.get('api') || window.DSDA_API_BASE || '');
  // SECURITY: only honour ?api= on dev (tailnet/localhost), and only to a
  // trusted origin — one of the dev hosts (localhost/127.0.0.1/bigboy/
  // *.ts.net/100.x) or the staging workers.dev. On any other host (ds-da.ca),
  // ?api= is ignored (same-origin default) — a token leak otherwise.
  function _apiTrusted(h) {
    return h === 'localhost' || h === '127.0.0.1' || h === 'bigboy' ||
      /\.ts\.net$/.test(h) || /^100\./.test(h);
  }
  if (API) {
    var _apiOk = _apiTrusted(location.hostname);
    if (_apiOk) {
      try {
        var _apiHost = new URL(API).hostname;
        _apiOk = _apiTrusted(_apiHost) ||
          /^dsda-board-staging\.[a-z0-9-]+\.workers\.dev$/.test(_apiHost) /* staging Worker; account subdomain kept out of public code */;
      } catch (e) { _apiOk = false; }
    }
    if (!_apiOk) API = '';
  }

  // quick-chat chips (VS_QUICK_KEYS in the DO). quick = any phase; text = any
  // phase in chess (chatTextAnytime). Kept chess-appropriate.
  var QUICK = {
    gg: 'GG', rematch: 'REMATCH', beat: 'BEAT THAT', nice: 'NICE', lol: 'LOL',
    brb: 'BRB', on: "I'M ON", ty: 'TY',
    pause_phone: '📱 PHONE', pause_dog: '🐕 DOG', pause_brb: '☕ BRB',
    pause_1min: '⏱ 1 MIN'
  };

  // ---- state ----
  var V = {
    active: false, base: API,
    room: null, code: '', ticket: '', seat: null,
    myId: null,        // the local player's account id (result winner.id comparison)
    ws: null, opp: null, oppName: '—',
    paused: false, over: false, away: false,
    lastPing: 0,
    wantRematchMe: false, wantRematchOpp: false,
    chatOpen: false, readySent: false, chatUnread: 0,
    myColor: null,   // 'w' | 'b' — the local player's color (start.colors[seat])
    clockOffset: 0,  // SHOULD 6: serverNow - Date.now() at last frame receipt
    drawOfferFrom: null  // MUST 4: whose draw offer is pending (seat name)
  };
  window.__cmVs = V;

  // ---- helpers ----
  function tok() {
    try {
      return (window.DSDA && window.DSDA.account && window.DSDA.account.getToken)
        ? (window.DSDA.account.getToken() || '')
        : (localStorage.getItem('dsda-token') || '');
    } catch (e) { return ''; }
  }
  function wsBase() {
    // same-origin: V.base is '' -> derive from location.origin (https→wss).
    var b = V.base || location.origin;
    return b.replace(/^http/, 'ws');
  }
  function el(id) { return document.getElementById(id); }
  function send(o) { if (V.ws && V.ws.readyState === 1) V.ws.send(JSON.stringify(o)); }
  async function rest(path, body) {
    var r = await fetch(V.base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok() },
      body: JSON.stringify(body || {})
    });
    var j = null; try { j = await r.json(); } catch (e) { }
    if (!r.ok || !j || j.err) throw new Error((j && (j.err || j.error)) || ('HTTP ' + r.status));
    return j;
  }
  function myHandle() {
    try {
      var a = (window.DSDA && window.DSDA.account && window.DSDA.account.getAccount) ? window.DSDA.account.getAccount() : null;
      return (a && (a.handle || a.name)) || (localStorage.getItem('dsda-initials') || 'YOU');
    } catch (e) { return 'YOU'; }
  }

  // ---- socket ----
  function connect() {
    if (V.ws) { try { V.ws.close(); } catch (e) { } V.ws = null; }
    var url = wsBase() + '/api/versus/ws?room=' + encodeURIComponent(V.room) + '&ticket=' + encodeURIComponent(V.ticket);
    var ws;
    try { ws = new WebSocket(url); } catch (e) { return; }
    V.ws = ws;
    // stale-socket guard — if V.ws changed (a newer socket replaced this one),
    // ignore messages/closes from the old socket. Code 4000 ("replaced") never
    // triggers a reconnect.
    ws.onopen = function () { if (V.ws !== ws) return; V.lastPing = Date.now(); V._reconT = null; };
    ws.onmessage = function (ev) { if (V.ws !== ws) return; var m; try { m = JSON.parse(ev.data); } catch (e) { return; } onMsg(m); };
    ws.onclose = function (ev) { if (V.ws !== ws) return; onSocketClose(ev); };
    ws.onerror = function () { };
  }
  function onSocketClose(ev) {
    V.ws = null;
    if (V.over) return;
    if (!V.active && !V.room) return;
    // code 4000 = "replaced" — a new socket took over. Don't reconnect.
    if (ev && ev.code === 4000) return;
    // reconnect counter: >3 in 10s = log loudly (the flapping signature).
    var now = Date.now();
    if (!V._reconWindow || now - V._reconWindow > 10000) { V._reconWindow = now; V._reconCount = 0; }
    V._reconCount++;
    if (V._reconCount > 3) console.warn('[versus] >3 reconnects in 10s — possible socket flapping', { count: V._reconCount, room: V.room, code: V.code });
    if (V._reconT) return;
    V._reconT = setTimeout(async function () {
      V._reconT = null;
      try {
        var j = await rest('/api/versus/join', { code: V.code });
        V.ticket = j.ticket; V.room = j.room || V.room;
        connect();
      } catch (e) { onSocketClose(); }
    }, 1500);
  }

  // ---- protocol: DO->client ----
  function onMsg(m) {
    if (V._msgLog === undefined) V._msgLog = [];
    V._msgLog.push(m.t); if (V._msgLog.length > 60) V._msgLog.shift();
    switch (m.t) {
      case 'room': onRoom(m); break;
      case 'start': onStart(m); break;
      case 'state': onState(m); break;
      case 'opp_join': onOppJoin(m); break;
      case 'lobby': onLobby(m); break;
      case 'paused': onPaused(m); break;
      case 'resumed': onResumed(m); break;
      case 'opp_away': onOppAway(m); break;
      case 'opp_back': onOppBack(m); break;
      case 'result': onResult(m); break;
      case 'rematch_offer': onRematchOffer(m); break;
      case 'chat': onChat(m); break;
      case 'reject': onReject(m); break;          // MUST 3: a dropped move — resync + clear pending
      case 'draw_offered': onDrawOffered(m); break;  // opponent offered a draw
      case 'draw_declined': onDrawDeclined(m); break; // my offer was declined (offerer)
      case 'draw_declined_self': onDrawDeclinedSelf(m); break; // I declined (plain toast)
      case 'draw_lapsed': onDrawLapsed(m); break;   // my offer lapsed (receiver moved)
      case 'draw_lapsed_self': onDrawLapsedSelf(m); break; // overlay hides on the mover
      case 'snap_req': /* no-op: the board is FEN-deterministic, no snap to resend */ break;
      case 'pong': break;
      default: break;
    }
  }

  // room = WELCOME on connect/reconnect. Full match state -> resync everything.
  function onRoom(m) {
    // V.room stays 'vs-CODE' (the DO name); m.code is the 4-char code.
    // V.seat comes from the welcome's authoritative `seat` (the DO knows the
    // real seat). A host that reloads re-joins via joinByCode, which used to
    // pin V.seat='B' — the welcome corrects it back to 'A'.
    V.code = m.code || V.code;
    if (m.seat === 'A' || m.seat === 'B') V.seat = m.seat;
    V.myId = m.you ? m.you.id : null;
    V.opp = m.opp || null;
    V.oppName = (m.opp && (m.opp.handle || m.opp.name)) || '—';
    V.wantRematchOpp = !!(m.wantRematch && m.wantRematch.opp);
    V.wantRematchMe = !!(m.wantRematch && m.wantRematch.you);
    setHud();
    if (m.over) { V.over = true; V.active = false; showResult(m.over); return; }
    if (m.phase === 'playing' || m.phase === 'paused') {
      // Reconnect with a live match: resync from the full state in the welcome
      // (checkmate carries colors + fen + clocks — no snap round-trip needed).
      V.active = true; V.over = false;
      V.myColor = m.colors ? m.colors[V.seat] : null;
      if (m.serverNow) V.clockOffset = m.serverNow - Date.now(); // SHOULD 6
      hide('vsDrawOffer');
      if (window.__cmStartMatch) window.__cmStartMatch(m, V.seat);
      if (m.phase === 'paused') onPaused({ by: m.pausedBy, pausesLeft: m.pausesLeft, since: m.pausedSince });
      toast('RECONNECTED · BOARD KEPT', 2000);
      return;
    }
    // lobby: show the lobby overlay (we're seated, waiting for both ready).
    showLobby();
    // if we already sent ready, resend it (the DO's ready is per-socket).
    if (V.readySent) send({ t: 'ready' });
  }

  // opp_join = the other seat just connected (first time). Update identity + lobby.
  function onOppJoin(m) {
    V.opp = m.opp || null;
    V.oppName = (m.opp && (m.opp.handle || m.opp.name)) || '—';
    setHud();
    toast((V.oppName || 'OPPONENT') + ' JOINED', 2500);
    var lobby = el('vsLobby');
    if (lobby && !lobby.classList.contains('hidden')) showLobby();
    // Re-send ready if we'd already readied up: the DO ignores {t:'ready'} while
    // phase is 'waiting' (before the other seat joins), so a host who readied
    // first loses that intent. Now that the phase is 'lobby', resend it.
    if (V.readySent) sendReady();
  }

  // lobby = who's ready. Update the READY button + lobby display.
  function onLobby(m) {
    var youReady = !!(m.ready && m.ready.you);
    var oppReady = !!(m.ready && m.ready.opp);
    V.readySent = youReady;
    var ready = el('vsReady');
    if (ready) {
      if (youReady) {
        ready.textContent = 'READY ✓ · WAITING FOR ' + (V.oppName || 'OPP');
        ready.disabled = true;
      } else {
        ready.textContent = 'READY';
        ready.disabled = false;
        ready.onclick = function () { if (tok()) sendReady(); };
      }
    }
    var on = el('vsOppName');
    if (on) on.textContent = (V.oppName && V.oppName !== '—') ? V.oppName + (oppReady ? ' ✓' : '') : 'AWAITING…';
  }

  // start = match start OR rematch (new seed, swapped colors). DO-generated.
  function onStart(m) {
    V.over = false; V.paused = false; V.active = true;
    V.myColor = m.colors ? m.colors[V.seat] : null;
    V.wantRematchMe = false; V.wantRematchOpp = false;
    V.chatUnread = 0;
    if (m.serverNow) V.clockOffset = m.serverNow - Date.now(); // SHOULD 6
    hide('vsLobby'); hide('vsPause'); hide('vsResult'); hide('vsChat'); hide('vsDrawOffer');
    el('vsHud').classList.remove('hidden');
    if (window.__cmStartMatch) window.__cmStartMatch(m, V.seat);
    setHud();
    toast('MATCH START · YOU ARE ' + (V.myColor === 'b' ? 'BLACK' : 'WHITE'), 2400);
  }

  // state = after every valid move. The DO is authoritative: render the new
  // board + clocks + turn. (The board is FEN-deterministic.)
  function onState(m) {
    if (m.serverNow) V.clockOffset = m.serverNow - Date.now(); // SHOULD 6: skew-free clocks
    if (window.__cmRenderState) window.__cmRenderState(m);
  }

  function onPaused(m) {
    V.paused = true;
    if (window.__cmVsPause) window.__cmVsPause(true);
    showPause(m);
  }
  function onResumed(m) {
    V.paused = false;
    if (window.__cmVsPause) window.__cmVsPause(false);
    hide('vsPause');
  }

  function onOppAway(m) {
    V.away = true; V.awayGrace = m.grace || 30;
    var a = el('vsHudAway'); if (a) a.classList.remove('hidden');
    toast('OPPONENT AWAY · ' + (m.grace || 30) + 's', 3000);
  }
  function onOppBack() {
    V.away = false;
    var a = el('vsHudAway'); if (a) a.classList.add('hidden');
    toast('OPPONENT BACK', 2000);
  }

  function onResult(m) {
    V.over = true; V.active = false;
    if (window.__cmVsOver) window.__cmVsOver(m);
    showResult(m);
  }

  function onRematchOffer() {
    V.wantRematchOpp = true;
    toast('OPPONENT WANTS A REMATCH', 2500);
    // auto-accept: send our rematch (both -> new seed + swapped colors + start).
    send({ t: 'rematch' });
  }

  function onChat(m) {
    var from = (m.from && (m.from.handle || m.from.name)) || 'OPP';
    var text = m.text || (QUICK[m.quick] || m.quick || '');
    addChatLog(from, text, m.quick ? 'chip' : 'text');
    if (m.quick) toast('💬 ' + from + ': ' + (QUICK[m.quick] || m.quick), 2400);
    // unread badge on the chat button
    if (!V.chatOpen) {
      V.chatUnread++;
      var badge = el('vsChatBadge');
      if (badge) { badge.textContent = V.chatUnread; badge.classList.remove('hidden'); }
    }
  }

  // MUST 3: the DO dropped one of my moves (paused / not my turn / illegal /
  // over). Resync from the reject frame (current state) — this clears the
  // pending flag + snaps the animated piece back, so input is never locked.
  function onReject(m) {
    if (window.__cmRenderState) window.__cmRenderState(m);
  }

  // MUST 4: the opponent offered a draw. Show accept/decline. One pending offer
  // at a time (the DO enforces this); V.drawOfferFrom tracks whose offer it is.
  function onDrawOffered(m) {
    V.drawOfferFrom = m.from || null;
    show('vsDrawOffer');
    var sub = el('vsDrawSub');
    if (sub) sub.textContent = (V.oppName && V.oppName !== '—' ? V.oppName : 'OPPONENT') + ' offers a draw';
  }
  // SHOULD FIX 6: only the OFFERER is told "your offer was declined"; the
  // DECLINER gets a plain "DECLINED". (The DO sends draw_declined to the
  // offerer and draw_declined_self to the decliner.)
  function onDrawDeclined(m) {
    V.drawOfferFrom = null;
    hide('vsDrawOffer');
    toast('YOUR OFFER WAS DECLINED', 2200);
  }
  function onDrawDeclinedSelf() {
    V.drawOfferFrom = null;
    hide('vsDrawOffer');
    toast('DECLINED', 1600);
  }
  // SHOULD FIX 5: the offer lapsed because the receiver moved.
  function onDrawLapsed() {
    V.drawOfferFrom = null;
    hide('vsDrawOffer');
    toast('DRAW OFFER LAPSED', 2200);
  }
  function onDrawLapsedSelf() {
    V.drawOfferFrom = null;
    hide('vsDrawOffer');
  }

  // ---- client -> DO ----
  function sendReady() { V.readySent = true; send({ t: 'ready' }); }
  function sendPause() { send({ t: 'pause' }); }
  function sendResume() { send({ t: 'resume' }); }
  function sendResign() { send({ t: 'resign' }); }
  function sendRematch() { V.wantRematchMe = true; send({ t: 'rematch' }); }
  function sendDrawOffer() { V.drawOfferFrom = V.seat; send({ t: 'draw_offer' }); }
  function sendDrawReply(accept) { send({ t: 'draw_reply', accept: !!accept }); hide('vsDrawOffer'); V.drawOfferFrom = null; }
  function sendChat(quick, text) {
    var o = { t: 'chat' };
    if (quick) o.quick = quick; else o.text = text;
    send(o);
  }
  function sendMove(f, to, p) { send({ t: 'move', f: f, to: to, p: p || null }); }

  // ---- UI ----
  function show(id) { var e = el(id); if (e) e.classList.remove('hidden'); }
  function hide(id) { var e = el(id); if (e) e.classList.add('hidden'); }
  function toast(msg, ms) {
    var t = el('toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show');
    clearTimeout(t._tt); t._tt = setTimeout(function () { t.classList.remove('show'); }, ms || 2200);
  }
  function setHud() {
    var o = el('vsHudOpp');
    if (o) o.textContent = 'OPP: ' + (V.oppName || '—');
    var on = el('vsOppName'); if (on) on.textContent = (V.oppName && V.oppName !== '—') ? V.oppName : 'AWAITING…';
  }

  function showLobby() {
    show('vsLobby');
    el('vsRoomId').textContent = V.room || '—';
    el('vsCode').textContent = V.code || '—';
    var ready = el('vsReady');
    if (ready) {
      if (!tok()) {
        ready.textContent = 'SIGN IN';
        ready.disabled = false;
        ready.onclick = signInNext;
        el('vsLobbyHint').textContent = 'SIGN IN TO HOST · P / ESC CANCEL';
      } else if (V.readySent) {
        ready.textContent = 'READY ✓ · WAITING FOR ' + (V.oppName || 'OPP');
        ready.disabled = true;
        el('vsLobbyHint').textContent = 'WAITING FOR OPPONENT · P / ESC CANCEL';
      } else {
        ready.textContent = 'READY';
        ready.disabled = false;
        ready.onclick = function () { if (tok()) sendReady(); };
        el('vsLobbyHint').textContent = 'P / ESC CANCEL · SHARE THE CODE';
      }
    }
    var on = el('vsOppName');
    if (on) on.textContent = (V.oppName && V.oppName !== '—') ? V.oppName : 'AWAITING…';
  }
  function showPause(m) {
    show('vsPause');
    var by = m.by || null;
    var isAway = by === 'away' || String(by).indexOf('away:') === 0;
    var me = (by === V.seat) || (by === 'A' && V.seat === 'A') || (by === 'B' && V.seat === 'B');
    var pl = m.pausesLeft || null;
    el('vsPauseTitle').textContent = isAway ? 'OPPONENT AWAY' : 'PAUSED';
    el('vsPauseSub').textContent = isAway
      ? 'AUTO-PAUSED · OPPONENT DISCONNECTED'
      : (me ? 'YOU PAUSED THE MATCH' : 'OPPONENT PAUSED') + (pl && pl.you != null ? ' · ' + pl.you + ' PAUSES LEFT' : '');
    el('vsResume').disabled = isAway && V.away;  // nobody resumes while the away seat is away
    buildChips(el('vsPauseChips'));
  }
  function showResult(m) {
    show('vsResult');
    var winner = m.winner || null;
    var won = winner && winner.id && V.myId && (winner.id === V.myId);
    var reason = m.reason || 'draw';
    var name = winner ? (winner.handle || winner.name) : '';
    // Checkmate badge: win an ONLINE match by mate (not resign/time/left).
    // Fires once — DSDA.badge no-ops if the passport already has it.
    try { if (won && reason === 'checkmate' && window.DSDA && window.DSDA.badge) window.DSDA.badge('checkmate-mate'); } catch (e) {}
    var isDraw = (reason === 'draw' || reason === 'stalemate' ||
      reason === 'draw-agreement' || reason === 'draw-fifty' ||
      reason === 'draw-repetition' || reason === 'draw-material');
    var title, sub;
    if (isDraw) {
      title = 'DRAW';
      sub = reasonLabel(reason) + ' · GAME OVER';
    } else if (won) {
      title = 'YOU WIN';
      sub = reasonLabel(reason) + ' · ' + (name || 'OPPONENT');
    } else {
      title = 'YOU LOSE';
      sub = reasonLabel(reason) + ' · ' + (name || 'OPPONENT');
    }
    el('vsResultTitle').textContent = title;
    el('vsResultSub').textContent = sub;
  }
  function reasonLabel(r) {
    return {
      checkmate: 'CHECKMATE', time: 'ON TIME', resign: 'RESIGNATION', left: 'OPPONENT LEFT', claim: 'CLAIMED',
      // SHOULD 7: specific draw reasons
      'draw-agreement': 'BY AGREEMENT', 'draw-fifty': 'FIFTY-MOVE RULE',
      'draw-repetition': 'THREEFOLD REPEAT', 'draw-material': 'INSUFFICIENT MATERIAL',
      draw: 'DRAW', stalemate: 'STALEMATE'
    }[r] || (r || 'GAME OVER').toUpperCase();
  }

  // chat chips (quick keys). Shown in the pause overlay + the chat drawer.
  function buildChips(container) {
    if (!container) return;
    container.innerHTML = '';
    Object.keys(QUICK).forEach(function (k) {
      var b = document.createElement('button');
      b.className = 'btn ghost sm'; b.textContent = QUICK[k];
      b.onclick = function () { sendChat(k, null); };
      container.appendChild(b);
    });
  }
  function addChatLog(from, text, kind) {
    var log = el('vsChatLog'); if (!log) return;
    var d = document.createElement('div');
    d.className = 'recRow';
    // textContent (not innerHTML): chat text is user-provided.
    var who = document.createElement('span'); who.style.color = 'var(--gold)'; who.textContent = from + ': ';
    var body = document.createElement('span'); body.style.color = '#eaf'; body.textContent = text;
    d.appendChild(who); d.appendChild(body);
    log.appendChild(d); log.scrollTop = log.scrollHeight;
    // surface the last message in the HUD chat bar.
    var bar = el('vsChatBar');
    if (bar) {
      bar.innerHTML = '';
      var chip = document.createElement('span');
      chip.style.cssText = 'font:700 10px/1.4 ui-monospace,monospace;color:#eaf;background:rgba(201,162,39,.14);border:1px solid rgba(201,162,39,.35);border-radius:6px;padding:2px 6px';
      chip.textContent = from + ': ' + text;
      bar.appendChild(chip);
    }
  }

  // ---- boot / lifecycle ----
  function signInNext() {
    // redirect to the login page with a same-origin `next` so we land back
    // after auth. Preserve ALL query params (?vs=CODE) so the page re-bootstraps.
    var next = location.pathname + location.search;
    location.replace('/games/challenge-login.html?next=' + encodeURIComponent(next));
  }
  function openLobby() {
    if (!tok()) {
      // show the lobby with a SIGN IN button instead of a bare toast.
      showLobby();
      var ready = el('vsReady');
      if (ready) { ready.textContent = 'SIGN IN'; ready.disabled = false; ready.onclick = signInNext; }
      var hint = el('vsLobbyHint'); if (hint) hint.textContent = 'SIGN IN TO HOST · P / ESC CANCEL';
      return;
    }
    // host: create the checkmate room.
    rest('/api/versus/room', { game: 'checkmate' }).then(function (j) {
      V.room = j.room; V.code = j.code; V.ticket = j.ticket;
      V.seat = 'A'; V.opp = null; V.oppName = '—'; V.readySent = false;
      // MUST 1: put ?vs=CODE in the URL so a host RELOAD rejoins the same room
      // (reload = resync, not loss). replaceState (no history entry).
      try {
        var u = new URL(location.href);
        u.searchParams.set('vs', V.code);
        history.replaceState(null, '', u.toString());
      } catch (e) { }
      showLobby();
      connect();
    }).catch(function (e) { toast('HOST FAILED: ' + e.message, 3000); });
  }
  function joinByCode(code) {
    if (!tok()) { signInNext(); return; }
    rest('/api/versus/join', { code: code }).then(function (j) {
      V.room = j.room; V.code = j.code || code; V.ticket = j.ticket;
      V.seat = 'B'; V.readySent = false;
      showLobby();
      connect();
    }).catch(function (e) { toast('JOIN FAILED: ' + e.message, 3000); });
  }
  function endMatch() {
    V.active = false; V.over = false; V.paused = false; V.away = false;
    V.chatUnread = 0; V.myColor = null;
    hide('vsLobby'); hide('vsPause'); hide('vsResult'); hide('vsChat'); hide('vsHud');
    if (V.ws) { try { V.ws.close(); } catch (e) { } V.ws = null; }
  }

  // ---- the interface the index.html module hooks call ----
  // onKey(e): return true if we handled it (P/Esc/R/Enter route through the DO).
  // Arrows / C / Q/R/B/N fall through to the module (board cursor + camera + promo).
  V.onKey = function (e) {
    var lobby = el('vsLobby');
    // In the lobby (not active): P/Esc = cancel.
    if (!V.active && lobby && !lobby.classList.contains('hidden')) {
      if (e.code === 'Escape' || e.code === 'KeyP') { e.preventDefault(); endMatch(); return true; }
      return false;
    }
    if (!V.active) return false;
    if (e.code === 'KeyP' || e.code === 'Escape') {
      e.preventDefault();
      if (V.paused) sendResume(); else sendPause();
      return true;
    }
    if (e.code === 'KeyR') {
      // R = rematch: in versus, request a rematch (the DO re-seeds + swaps colors).
      e.preventDefault();
      if (V.over) sendRematch();
      return true;
    }
    if (e.code === 'Enter' && V.over) {
      e.preventDefault(); sendRematch(); return true;
    }
    return false;
  };
  V.openLobby = openLobby;
  V.joinByCode = joinByCode;
  V.endMatch = endMatch;
  V.sendMove = sendMove;
  V.sendChat = sendChat;
  V.sendReady = sendReady;
  V.sendPause = sendPause;
  V.sendResume = sendResume;
  V.sendResign = sendResign;
  V.sendRematch = sendRematch;
  V.sendDrawOffer = sendDrawOffer;
  V.sendDrawReply = sendDrawReply;

  // ---- per-frame tick (called by the module's render loop) ----
  V.onFrame = function () {
    try {
      if (!V.active || !V.ws || V.ws.readyState !== 1) return;
      var now = Date.now();
      if (now - V.lastPing > 5000) { V.lastPing = now; send({ t: 'ping', ts: now }); }
    } catch (e) { V._frameErr = (e && e.message) || String(e); }
  };

  // ---- UI bindings ----
  function openChat() {
    V.chatOpen = true; V.chatUnread = 0;
    var badge = el('vsChatBadge'); if (badge) badge.classList.add('hidden');
    show('vsChat'); buildChips(el('vsChatChips'));
    var ti = el('vsChatText'); if (ti) ti.disabled = false;  // checkmate: text chat ANYTIME
  }
  function bind() {
    var r = el('vsReady'); if (r) r.onclick = function () { if (tok()) sendReady(); };
    var c = el('vsCancel'); if (c) c.onclick = function () { endMatch(); };
    // JOIN WITH CODE: 4-char input + button.
    var jb = el('vsJoinBtn'); var jc = el('vsJoinCode');
    if (jb && jc) {
      jb.onclick = function () {
        var code = (jc.value || '').trim().toUpperCase();
        if (code.length < 4) { toast('ENTER 4-CODE', 1800); return; }
        joinByCode(code);
      };
      jc.onkeydown = function (e) { if (e.key === 'Enter') jb.onclick(); };
    }
    var cl = el('vsCopyLink'); if (cl) cl.onclick = function () {
      var link = location.origin + location.pathname + '?vs=' + V.code;
      if (navigator.clipboard) navigator.clipboard.writeText(link).then(function () { toast('LINK COPIED', 1800); }, function () { toast(link, 3000); });
      else toast(link, 3000);
    };
    var qr = el('vsQr'); if (qr) qr.onclick = function () {
      var wrap = el('vsQrWrap');
      var link = location.origin + location.pathname + '?vs=' + V.code;
      wrap.classList.toggle('hidden');
      var img = wrap.querySelector('img');
      if (!img) { img = document.createElement('img'); img.style.cssText = 'width:160px;height:160px;border-radius:8px;background:#fff;padding:6px'; wrap.appendChild(img); }
      img.src = 'https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=' + encodeURIComponent(link);
    };
    var rs = el('vsResume'); if (rs) rs.onclick = function () { sendResume(); };
    var rm = el('vsRematch'); if (rm) rm.onclick = function () { sendRematch(); };
    var gg = el('vsGG'); if (gg) gg.onclick = function () { sendChat('gg', null); };
    var bk = el('vsBack'); if (bk) bk.onclick = function () { endMatch(); location.reload(); };
    var cb = el('vsChatBtn'); if (cb) cb.onclick = openChat;
    // MUST 4: RESIGN (two-tap confirm) + OFFER DRAW, in the chat drawer (no
    // pause cost). Android WebViews (Fundy) can auto-return false from
    // window.confirm, so use an in-page two-tap confirm instead.
    var rg = el('vsResign');
    if (rg) {
      var resignArmed = false, resignTimer = null;
      rg.onclick = function () {
        if (!resignArmed) {
          resignArmed = true;
          if (!rg.dataset.orig) rg.dataset.orig = rg.textContent;
          rg.textContent = 'TAP AGAIN TO RESIGN';
          resignTimer = setTimeout(function () {
            resignArmed = false;
            rg.textContent = rg.dataset.orig || 'RESIGN';
            resignTimer = null;
          }, 3000);
        } else {
          if (resignTimer) { clearTimeout(resignTimer); resignTimer = null; }
          resignArmed = false;
          rg.textContent = rg.dataset.orig || 'RESIGN';
          sendResign();
        }
      };
    }
    var db = el('vsDrawBtn'); if (db) db.onclick = function () { sendDrawOffer(); };
    var da = el('vsDrawAccept'); if (da) da.onclick = function () { sendDrawReply(true); };
    var dd = el('vsDrawDecline'); if (dd) dd.onclick = function () { sendDrawReply(false); };
    var cc = el('vsChatClose'); if (cc) cc.onclick = function () { V.chatOpen = false; hide('vsChat'); };
    var cs = el('vsChatSend'); if (cs) cs.onclick = function () {
      var ti = el('vsChatText'); if (!ti) return;
      var txt = (ti.value || '').trim(); if (!txt) return;
      sendChat(null, txt); ti.value = '';
    };
    var ti = el('vsChatText'); if (ti) ti.onkeydown = function (e) { if (e.code === 'Enter') cs.onclick(); };
    buildChips(el('vsPauseChips'));
  }

  // ---- init ----
  function init() {
    bind();
    // ?vs=CODE auto-join on load.
    if (VS_CODE) setTimeout(function () { joinByCode(VS_CODE); }, 300);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
