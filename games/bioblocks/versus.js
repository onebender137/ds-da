/* Bioblocks Versus — 1v1 mirror match mode (V2).
 *
 * A socket / protocol / UI forwarder over the deterministic BioSim. The SIM
 * owns garbage: versus.js forwards the sim's {t:'attack'} events to the DO
 * (lines>0 only) and calls BioSim.queueGarbage(rows,hole) on {t:'garbage'}.
 * 'G' cells render as cheap grey dead-tissue geometry (see index.html hooks).
 *
 * The DO (dsda-board versus-room, 84629a2) is the source of truth for match
 * state. The client is a thin renderer + input forwarder:
 *   - both seats send {t:'ready'} -> DO generates the seed -> {t:'start',seed}
 *   - client NEVER generates its own seed; it waits for the DO's start.
 *   - identity in WS messages comes from the DO (ws.deserializeAttachment),
 *     never from client state.
 *
 * Exposes window.__bbVs (the interface the index.html hooks call):
 *   active, onKey(e), sendAttack(ev), onGarbageApplied(ev), onSimOver(),
 *   openLobby(), startMatch(seed), endMatch()
 *
 * Load after sim.js, before the main module. Plain script (no imports).
 */
(function () {
  'use strict';

  // ---- config ----
  var q = new URLSearchParams(location.search);
  var VS_CODE = (q.get('vs') || '').trim().toUpperCase();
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

  // quick-chat chips (VS_QUICK_KEYS in the DO). quick = any phase; text = paused/over.
  var QUICK = {
    gg: 'GG', rematch: 'REMATCH', beat: 'BEAT THAT', nice: 'NICE', lol: 'LOL',
    brb: 'BRB', on: "I'M ON", ty: 'TY',
    pause_phone: '📱 PHONE', pause_dog: '🐕 DOG', pause_brb: '☕ BRB',
    pause_1min: '⏱ 1 MIN', vs_nice: '✨ NICE', vs_garbage: '🧪 GARBAGE',
    vs_close: '🔥 CLOSE'
  };
  // piece colors for the mirror (match the sim's IOTSZJL palette).
  var PCOL = { I: '#00e5ff', O: '#ffd23f', T: '#ff3df2', S: '#9dff20',
    Z: '#ff5a5a', J: '#4d7cff', L: '#ff9d3d', G: '#5a6a72' };
  // tetromino shapes for the mirror's active piece (4 rotations each).
  var SHAPES = {
    I: [[0, 1, 1, 1, 1], [1, 0, 0, 0], [1, 1, 1, 1], [1, 0, 0, 0]],
    O: [[1, 1], [1, 1], [1, 1], [1, 1]],
    T: [[0, 1, 0, 1, 1, 1], [1, 0, 1, 1, 0, 0], [1, 1, 1, 0, 1, 0], [0, 1, 1, 1, 0, 0]],
    S: [[0, 1, 1, 1, 1, 0, 0], [1, 0, 1, 0, 0, 1, 1], [0, 1, 1, 1, 1, 0, 0], [1, 0, 1, 0, 0, 1, 1]],
    Z: [[1, 1, 0, 0, 1, 1, 0], [0, 0, 1, 1, 0, 1, 1], [1, 1, 0, 0, 1, 1, 0], [0, 0, 1, 1, 0, 1, 1]],
    J: [[1, 0, 0, 1, 1, 1, 0], [1, 1, 0, 0, 1, 0, 0], [0, 0, 1, 1, 1, 1, 0], [0, 1, 0, 0, 1, 1, 1]],
    L: [[0, 0, 1, 1, 1, 1, 0], [0, 1, 0, 0, 1, 1, 1], [0, 1, 1, 1, 0, 0, 1], [1, 1, 1, 0, 0, 1, 0]]
  };

  // ---- state ----
  var V = {
    active: false, base: API,
    room: null, code: '', ticket: '', seat: null,
    ws: null, opp: null, oppName: '—',
    paused: false, over: false, away: false,
    seq: 0, lastSnap: 0, lastPing: 0,
    wantRematchMe: false, wantRematchOpp: false,
    myScore: 0, myLines: 0, oppScore: 0, oppLines: 0,
    sent: 0, recv: 0, maxCombo: 0,
    chatOpen: false, readySent: false, chatUnread: 0
  };
  window.__bbVs = V;
  window.__bbVsOn = false;   // startGame reads this to pass versus:true
  window.__bbVsSeed = null;  // the DO-generated seed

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
  function simState() { return (window.__bbSim && window.__bbSim.state) ? window.__bbSim.state : null; }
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
    // FIX 3: stale-socket guard — if V.ws changed (a newer socket replaced
    // this one), ignore messages/closes from the old socket. Code 4000
    // ("replaced") never triggers a reconnect.
    ws.onopen = function () { if (V.ws !== ws) return; V.lastPing = Date.now(); V._reconT = null; };
    ws.onmessage = function (ev) { if (V.ws !== ws) return; var m; try { m = JSON.parse(ev.data); } catch (e) { return; } onMsg(m); };
    ws.onclose = function (ev) { if (V.ws !== ws) return; onSocketClose(ev); };
    ws.onerror = function () { };
  }
  function onSocketClose(ev) {
    V.ws = null;
    if (V.over) return;
    if (!V.active && !V.room) return;
    // FIX 3: code 4000 = "replaced" — a new socket took over. Don't reconnect.
    if (ev && ev.code === 4000) return;
    // Reconnect counter: >3 in 10s = log loudly (the gap that let this ship).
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

  // ---- protocol: 13 DO->client t ----
  function onMsg(m) {
    if (V._msgLog === undefined) V._msgLog = [];
    V._msgLog.push(m.t); if (V._msgLog.length > 60) V._msgLog.shift();
    switch (m.t) {
      case 'room': onRoom(m); break;
      case 'start': onStart(m); break;
      case 'opp': onOpp(m); break;
      case 'garbage': onGarbage(m); break;
      case 'paused': onPaused(m); break;
      case 'resumed': onResumed(m); break;
      case 'opp_away': onOppAway(m); break;
      case 'opp_back': onOppBack(m); break;
      case 'opp_join': onOppJoin(m); break;
      case 'lobby': onLobby(m); break;
      case 'snap_req': onSnapReq(m); break;
      case 'result': onResult(m); break;
      case 'rematch_offer': onRematchOffer(m); break;
      case 'chat': onChat(m); break;
      case 'pong': onPong(m); break;
    }
  }

  // room = WELCOME on connect/reconnect. Full match state -> resync everything.
  function onRoom(m) {
    // FIX 4: V.room is 'vs-CODE' (the DO name). m.code is the 4-char code.
    // Do NOT overwrite V.room with m.code — that breaks the WS URL on reconnect.
    V.code = m.code || V.code;
    V.seat = m.you ? m.you.id : null;
    V.opp = m.opp || null;
    V.oppName = (m.opp && (m.opp.handle || m.opp.name)) || '—';
    V.wantRematchOpp = !!(m.wantRematch && m.wantRematch.opp);
    V.wantRematchMe = !!(m.wantRematch && m.wantRematch.you);
    V.pausedBy = m.pausedBy || null;
    setHud();
    if (m.over) { V.over = true; V.active = false; showResult(m.over); return; }
    if (m.phase === 'playing' || m.phase === 'paused') {
      var live = simState();
      if (live && live.mode !== 'over') {
        // Socket drop with a LIVE sim: keep the board. Do NOT re-init from seed
        // (that's the reload-to-clear-your-board exploit). Just resync opponent
        // state + resend a full snap so the mirror is current.
        V.active = true; V.over = false;
        if (m.phase === 'paused') onPaused({ by: m.pausedBy, pausesLeft: m.pausesLeft });
        forceSnap();
        toast('RECONNECTED · BOARD KEPT', 2000);
        return;
      }
      // Page reloaded mid-match (no live sim): that's a LOSS. Send topout, show
      // "match lost (left)". Never restart from seed.
      V.active = false; V.over = true;
      sendTopout();
      showResult({ winner: m.opp || { handle: 'OPPONENT' }, reason: 'left' });
      return;
    }
    // lobby: show the lobby overlay (we're seated, waiting for both ready).
    showLobby();
    // FIX 5: if we already sent ready, resend it (the DO may have lost it
    // during the socket drop). This is idempotent — the DO just re-sets
    // readyA/readyB to true.
    if (V.readySent) send({ t: 'ready' });
  }

  // FIX 5: opp_join = the other seat just connected (first time, not a
  // reconnect). Update our opponent identity + lobby UI live.
  function onOppJoin(m) {
    V.opp = m.opp || null;
    V.oppName = (m.opp && (m.opp.handle || m.opp.name)) || '—';
    setHud();
    toast((V.oppName || 'OPPONENT') + ' JOINED', 2500);
    // If we're in the lobby, refresh the lobby display.
    var lobby = el('vsLobby');
    if (lobby && !lobby.classList.contains('hidden')) showLobby();
  }

  // FIX 5: lobby = who's ready. Update the READY button + lobby display.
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
    // Update the lobby opponent slot with ready status.
    var on = el('vsOppName');
    if (on) on.textContent = (V.oppName && V.oppName !== '—') ? V.oppName + (oppReady ? ' ✓' : '') : 'AWAITING…';
  }

  // start = match start OR rematch (new seed). DO-generated; client never seeds.
  function onStart(m) { startMatch(m.seed, false); }

  function startMatch(seed, resync) {
    V.over = false; V.paused = false; V.active = true;
    V.myScore = 0; V.myLines = 0; V.oppScore = 0; V.oppLines = 0;
    V.sent = 0; V.recv = 0; V.maxCombo = 0; V.seq = 0;
    V.chatUnread = 0;
    window.__bbVsOn = true; window.__bbVsSeed = seed;
    hide('vsLobby'); hide('vsPause'); hide('vsResult');
    el('vsHud').classList.remove('hidden');
    // header chat button: visible in versus on narrow screens.
    var hc = el('hdrChat');
    if (hc) {
      hc.classList.remove('hidden');
      var badge = el('hdrChatBadge'); if (badge) badge.classList.add('hidden');
    }
    setHud();
    // Re-init the sim with the DO seed + versus:true (the index.html hook).
    if (window.__bbStartGame) window.__bbStartGame();
    if (!resync) toast('MATCH START · SEED ' + String(seed).slice(0, 8), 2200);
  }

  // opp = mirror snap (~10Hz). Render the opponent's board + active piece.
  function onOpp(m) {
    V.oppScore = m.score || 0; V.oppLines = m.lines || 0;
    drawMirror(m.board, m.piece);
    setHud();
  }

  // garbage = incoming rows. The sim applies them on the next non-clearing lock.
  function onGarbage(m) {
    V.recv += (m.rows || 0);
    var s = simState();
    if (s && window.BioSim && window.BioSim.queueGarbage) {
      window.BioSim.queueGarbage(s, m.rows, m.hole);
    }
    setHud();
  }

  function onPaused(m) {
    V.paused = true; V.pausedBy = m.by || null;
    V.pausesLeft = m.pausesLeft || null;
    showPause(m.by);
  }
  function onResumed(m) { V.paused = false; V.pausedBy = null; hide('vsPause'); }

  function onOppAway(m) {
    V.away = true; V.awayGrace = m.grace || 20;
    var a = el('vsHudAway'); if (a) a.classList.remove('hidden');
    toast('OPPONENT AWAY · ' + (m.grace || 20) + 's', 3000);
  }
  function onOppBack() {
    V.away = false;
    var a = el('vsHudAway'); if (a) a.classList.add('hidden');
    toast('OPPONENT BACK', 2000);
  }

  // snap_req = the DO asks the OTHER seat to resend a full snap. We respond by
  // forcing an immediate snap (the onFrame loop also snaps periodically).
  function onSnapReq() { forceSnap(); }

  function onResult(m) {
    V.over = true; V.active = false;
    window.__bbVsOn = false;
    showResult(m);
  }

  function onRematchOffer() {
    V.wantRematchOpp = true;
    toast('OPPONENT WANTS A REMATCH', 2500);
    // auto-accept: send our rematch (both -> new seed + start).
    send({ t: 'rematch' });
  }

  function onChat(m) {
    var from = (m.from && (m.from.handle || m.from.name)) || 'OPP';
    var text = m.text || (QUICK[m.quick] || m.quick || '');
    addChatLog(from, text, m.quick ? 'chip' : 'text');
    if (m.quick) toast('💬 ' + from + ': ' + (QUICK[m.quick] || m.quick), 2400);
    // unread badge on the header chat button
    if (!V.chatOpen) {
      V.chatUnread++;
      var badge = el('hdrChatBadge');
      if (badge) { badge.textContent = V.chatUnread; badge.classList.remove('hidden'); }
    }
  }

  function onPong(m) { /* latency echo; no UI needed */ }

  // ---- client -> DO (10 cases) ----
  function sendReady() { V.readySent = true; send({ t: 'ready' }); }
  function sendPause() { send({ t: 'pause' }); }
  function sendResume() { send({ t: 'resume' }); }
  function sendClaim() { send({ t: 'claim' }); }
  function sendRematch() { V.wantRematchMe = true; send({ t: 'rematch' }); }
  function sendChat(quick, text) {
    var o = { t: 'chat' };
    if (quick) o.quick = quick; else o.text = text;
    send(o);
  }
  function sendTopout() {
    var s = simState();
    send({ t: 'topout', score: s ? s.score : 0, lines: s ? s.lines : 0 });
  }
  // attack = the sim's {t:'attack'} event (lines>0 only; sim pushes even when
  // fully cancelled, so we filter). seq is a per-match monotonic counter.
  function sendAttack(ev) {
    if (!ev || !(ev.lines > 0)) return;
    V.seq += 1; V.sent += ev.lines;
    send({ t: 'attack', seq: V.seq, lines: ev.lines });
  }
  // snap = our board state for the opponent's mirror (~10Hz + on lock).
  function buildSnap() {
    var s = simState(); if (!s) return null;
    var board = '';
    for (var r = 0; r < BioSim.ROWS; r++) {
      for (var c = 0; c < BioSim.COLS; c++) {
        var cell = s.grid[r] && s.grid[r][c];
        board += cell ? cell.type : '.';
      }
    }
    var piece = null;
    if (s.piece) {
      piece = { x: s.piece.x, y: s.piece.y, r: s.piece.r, type: s.piece.type };
    }
    return {
      t: 'snap', tick: s.tick, board: board, piece: piece,
      score: s.score, lines: s.lines, lv: s.level, pend: (s.vs ? s.vs.pendingIn.length : 0)
    };
  }
  function forceSnap() { var sn = buildSnap(); if (sn) send(sn); V.lastSnap = Date.now(); }

  // ---- UI ----
  function show(id) { var e = el(id); if (e) e.classList.remove('hidden'); }
  function hide(id) { var e = el(id); if (e) e.classList.add('hidden'); }
  function toast(msg, ms) {
    var t = el('toast'); if (!t) return;
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(t._tt); t._tt = setTimeout(function () { t.classList.add('hidden'); }, ms || 2000);
  }
  function setHud() {
    var o = el('vsHudOpp'), sc = el('vsHudScore'), gb = el('vsHudGarbage');
    var narrow = window.innerWidth <= 900;
    if (o) o.textContent = narrow ? (V.oppName || '—') : 'OPP: ' + (V.oppName || '—');
    if (sc) {
      var s = simState();
      sc.textContent = narrow
        ? (s ? s.score : V.myScore) + '·' + V.oppScore
        : 'YOU ' + (s ? s.score : V.myScore) + ' · OPP ' + V.oppScore;
    }
    if (gb) {
      var s2 = simState();
      var pend = (s2 && s2.vs) ? s2.vs.pendingIn.reduce(function (a, b) { return a + b.rows; }, 0) : 0;
      gb.textContent = narrow ? 'IN ' + pend : 'GARBAGE IN ' + pend;
    }
    // lobby opponent slot
    var on = el('vsOppName'); if (on) on.textContent = (V.oppName && V.oppName !== '—') ? V.oppName : 'AWAITING…';
  }

  function showLobby() {
    show('vsLobby');
    el('vsRoomId').textContent = V.room || '—';
    el('vsCode').textContent = V.code || '—';
    // signed out: the READY button becomes a SIGN IN button (pad: A).
    var ready = el('vsReady');
    if (ready) {
      if (!tok()) {
        ready.textContent = 'SIGN IN';
        ready.disabled = false;
        ready.onclick = signInNext;
        el('vsLobbyHint').textContent = 'SIGN IN TO HOST · P / ESC CANCEL';
      } else if (V.readySent) {
        // FIX 5: already ready — show waiting state.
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
    // Update the lobby opponent slot.
    var on = el('vsOppName');
    if (on) on.textContent = (V.oppName && V.oppName !== '—') ? V.oppName : 'AWAITING…';
  }
  function showPause(by) {
    show('vsPause');
    var me = (by === 'you' || by === V.seat || (by === 'A' && V.seat === 'A') || (by === 'B' && V.seat === 'B'));
    el('vsPauseTitle').textContent = 'PAUSED';
    el('vsPauseSub').textContent = (me ? 'YOU PAUSED THE CHAMBER' : 'OPPONENT PAUSED') + (by ? ' · ' + by : '');
    // CLAIM WIN is enabled for the non-pauser after 5 min (the DO enforces it).
    el('vsClaimWin').disabled = me;
    buildChips(el('vsPauseChips'));
  }
  function showResult(m) {
    show('vsResult');
    var won = m.winner && m.winner.id && V.seat && (m.winner.id === V.seat);
    var reason = m.reason || 'topout';
    var sub;
    if (reason === 'left') sub = 'MATCH LOST (LEFT) · ' + ((m.winner && (m.winner.handle || m.winner.name)) || '?');
    else if (reason === 'claim') sub = 'CLAIMED · ' + ((m.winner && (m.winner.handle || m.winner.name)) || '?');
    else sub = 'TOP-OUT · ' + ((m.winner && (m.winner.handle || m.winner.name)) || '?');
    el('vsResultTitle').textContent = won ? 'YOU WIN' : 'YOU LOSE';
    el('vsResultSub').textContent = sub;
    var s = simState();
    el('vsResScore').textContent = s ? s.score : V.myScore;
    el('vsResOppScore').textContent = V.oppScore;
    el('vsResLines').textContent = s ? s.lines : V.myLines;
    el('vsResOppLines').textContent = V.oppLines;
    el('vsResSent').textContent = V.sent;
    el('vsResRecv').textContent = V.recv;
    el('vsResCombo').textContent = V.maxCombo;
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
    d.className = 'recRow'; d.style.cssText = 'padding:4px 8px;border-bottom:1px solid rgba(0,229,255,.1);font:600 12px/1.4 ui-monospace,monospace';
    // textContent (not innerHTML): chat text is user-provided.
    var who = document.createElement('span'); who.style.color = '#9fe8ff'; who.textContent = from + ': ';
    var body = document.createElement('span'); body.style.color = '#dff'; body.textContent = text;
    d.appendChild(who); d.appendChild(body);
    log.appendChild(d); log.scrollTop = log.scrollHeight;
    // also surface it in the HUD chat bar (last message).
    var bar = el('vsChatBar');
    if (bar) {
      bar.innerHTML = '';
      var chip = document.createElement('span');
      chip.style.cssText = 'font:600 10px/1.4 ui-monospace,monospace;color:#dff;background:rgba(0,229,255,.1);border-radius:6px;padding:2px 6px';
      chip.textContent = from + ': ' + text;
      bar.appendChild(chip);
    }
  }

  // mirror: render the opponent's board (200-char grid) + active piece.
  var mctx = null;
  function drawMirror(board, piece) {
    var cv = el('vsMirror'); if (!cv) return;
    if (!mctx) mctx = cv.getContext('2d');
    var W = cv.width, H = cv.height, cw = W / BioSim.COLS, ch = H / BioSim.ROWS;
    mctx.clearRect(0, 0, W, H);
    if (board) {
      for (var r = 0; r < BioSim.ROWS; r++) {
        for (var c = 0; c < BioSim.COLS; c++) {
          var ch2 = board[r * BioSim.COLS + c];
          if (ch2 && ch2 !== '.') {
            mctx.fillStyle = PCOL[ch2] || '#5a6a72';
            mctx.globalAlpha = ch2 === 'G' ? 0.55 : 0.85;
            mctx.fillRect(c * cw + 1, r * ch + 1, cw - 2, ch - 2);
          }
        }
      }
    }
    mctx.globalAlpha = 1;
    // active piece
    if (piece && piece.type && SHAPES[piece.type]) {
      var rot = SHAPES[piece.type][piece.r % SHAPES[piece.type].length];
      mctx.fillStyle = PCOL[piece.type] || '#fff';
      mctx.globalAlpha = 0.95;
      for (var ry = 0; ry < rot.length; ry++) {
        for (var rx = 0; rx < rot[ry].length; rx++) {
          if (rot[ry][rx]) {
            mctx.fillRect((piece.x + rx) * cw + 1, (piece.y + ry) * ch + 1, cw - 2, ch - 2);
          }
        }
      }
      mctx.globalAlpha = 1;
    }
  }

  // ---- boot / lifecycle ----
  function signInNext() {
    // same pattern as challenge pages: redirect to the login page with a
    // same-origin `next` so we land back after auth. Preserve ALL query
    // params (not just ?vs=) so the page re-bootstraps fully.
    var next = location.pathname + location.search;
    location.replace('/games/challenge-login.html?next=' + encodeURIComponent(next));
  }
  function openLobby() {
    if (!tok()) {
      // show the lobby with a SIGN IN button (pad: A) instead of a bare toast.
      showLobby();
      var ready = el('vsReady');
      if (ready) { ready.textContent = 'SIGN IN'; ready.disabled = false; ready.onclick = signInNext; }
      el('vsLobbyHint').textContent = 'SIGN IN TO HOST · P / ESC CANCEL';
      return;
    }
    // host: create the room.
    rest('/api/versus/room', {}).then(function (j) {
      V.room = j.room; V.code = j.code; V.ticket = j.ticket;
      V.seat = 'A'; V.opp = null; V.oppName = '—'; V.readySent = false;
      showLobby();
      connect();
    }).catch(function (e) { toast('HOST FAILED: ' + e.message, 3000); });
  }
  function joinByCode(code) {
    if (!tok()) {
      // prompt sign-in, then auto-join this room after login (the `next`
      // carries ?vs=CODE so the page re-bootstraps into the room).
      signInNext();
      return;
    }
    rest('/api/versus/join', { code: code }).then(function (j) {
      V.room = j.room; V.code = j.code || code; V.ticket = j.ticket;
      V.seat = 'B'; V.readySent = false;
      showLobby();
      connect();
    }).catch(function (e) { toast('JOIN FAILED: ' + e.message, 3000); });
  }
  function endMatch() {
    V.active = false; V.over = false; V.paused = false;
    V.chatUnread = 0;
    window.__bbVsOn = false; window.__bbVsSeed = null;
    hide('vsLobby'); hide('vsPause'); hide('vsResult');
    el('vsHud').classList.add('hidden');
    var hc = el('hdrChat'); if (hc) hc.classList.add('hidden');
    if (V.ws) { try { V.ws.close(); } catch (e) { } V.ws = null; }
  }

  // ---- the interface the index.html hooks call ----
  // onKey(e): return true if we handled it (P/Esc/R/Enter route through the DO).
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
      // R = restart: in versus, request a rematch (the DO re-seeds).
      e.preventDefault();
      if (V.over) sendRematch();
      return true;
    }
    if (e.code === 'Enter' && V.over) {
      e.preventDefault(); sendRematch(); return true;
    }
    return false;
  };
  V.sendAttack = sendAttack;
  V.onGarbageApplied = function (ev) { /* sim already applied; HUD updates via setHud */ setHud(); };
  V.onSimOver = function () {
    // the sim topped out. The DO drives the result; we send topout (score+lines).
    if (V.active) { V.active = false; window.__bbVsOn = false; sendTopout(); }
  };
  V.openLobby = openLobby;
  V.joinByCode = joinByCode;
  V.startMatch = startMatch;
  V.endMatch = endMatch;
  V.sendChat = sendChat;
  V.sendReady = sendReady;

  // ---- UI bindings ----
  function openChat() {
    V.chatOpen = true; V.chatUnread = 0;
    var badge = el('hdrChatBadge'); if (badge) badge.classList.add('hidden');
    show('vsChat'); buildChips(el('vsChatChips'));
    var ti = el('vsChatText'); if (ti) ti.disabled = !V.paused && !V.over;
  }
  function bind() {
    var r = el('vsReady'); if (r) r.onclick = function () { if (tok()) sendReady(); };
    var c = el('vsCancel'); if (c) c.onclick = function () { endMatch(); };
    // JOIN WITH CODE: 4-char input + button (osk.js on pad).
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
      // simple QR via api.qrserver.com (no dependency).
      wrap.classList.toggle('hidden');
      var img = wrap.querySelector('img');
      if (!img) { img = document.createElement('img'); img.style.cssText = 'width:180px;height:180px;border-radius:8px'; wrap.appendChild(img); }
      img.src = 'https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=' + encodeURIComponent(link);
    };
    var rs = el('vsResume'); if (rs) rs.onclick = function () { sendResume(); };
    var cw = el('vsClaimWin'); if (cw) cw.onclick = function () { sendClaim(); };
    var rm = el('vsRematch'); if (rm) rm.onclick = function () { sendRematch(); };
    var gg = el('vsGG'); if (gg) gg.onclick = function () { sendChat('gg', null); };
    var bk = el('vsBack'); if (bk) bk.onclick = function () { endMatch(); location.reload(); };
    var cb = el('vsChatBtn'); if (cb) cb.onclick = openChat;
    // header chat button (narrow screens): same action as vsChatBtn.
    var hc = el('hdrChat'); if (hc) hc.onclick = openChat;
    var cc = el('vsChatClose'); if (cc) cc.onclick = function () { V.chatOpen = false; hide('vsChat'); };
    var cs = el('vsChatSend'); if (cs) cs.onclick = function () {
      var ti = el('vsChatText'); if (!ti) return;
      var txt = (ti.value || '').trim(); if (!txt) return;
      sendChat(null, txt); ti.value = '';
    };
    var ti = el('vsChatText'); if (ti) ti.onkeydown = function (e) { if (e.code === 'Enter') cs.onclick(); };
    // lobby chips
    buildChips(el('vsPauseChips'));
  }

  // ---- per-frame tick (called by index.html's render loop, or self-driven) ----
  V.onFrame = function () {
    try {
      if (!V.active || !V.ws || V.ws.readyState !== 1) return;
      var now = Date.now();
      // ping every 5s
      if (now - V.lastPing > 5000) { V.lastPing = now; send({ t: 'ping', ts: now }); }
      // snap every 100ms (10Hz) for the opponent's mirror
      if (now - V.lastSnap > 100) { forceSnap(); }
      setHud();
    } catch (e) { V._frameErr = (e && e.message) || String(e); }
  };

  // ---- init ----
  function init() {
    bind();
    // ?vs=CODE auto-join on load.
    if (VS_CODE) {
      setTimeout(function () { joinByCode(VS_CODE); }, 300);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
