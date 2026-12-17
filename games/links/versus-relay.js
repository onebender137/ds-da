/*
 * Links VERSUS — RELAY kind (client lib). `window.__lkNet`.
 *
 * A "relay" (type C) is a turn-based golf match: the DO owns the scorecard,
 * hole/turn state, and relays the striker's shot input VERBATIM; both seats
 * run the same deterministic 120 Hz sim in the cabinet (the DO never
 * simulates the ball). This lib is the client half; the DO half
 * (GAME_RULES.links + the shot/shot_end _handle cases) lives in
 * dsda-board/src/versus.js (branch links-versus).
 *
 * Protocol (relay):
 *   client -> DO : {t:'ready',course} · {t:'shot',shot} ·
 *                  {t:'shot_end',pos,dist,inHole} · {t:'pause'} ·
 *                  {t:'resume'} · {t:'rematch'} · {t:'leave'} ·
 *                  {t:'chat',...} · {t:'ping'}
 *   DO   -> client: {t:'room'} (welcome, links state when started) ·
 *                  {t:'start',seed,course,hole,turn,strokes,holeStrokes,
 *                   holeDone,holesWon,shotSeq,lastShot} ·
 *                  {t:'opp_shot',seat,shot} · {t:'state',...links,
 *                   holeResult?} · {t:'reject',...links} ·
 *                  {t:'lobby',ready} · {t:'opp_join'} · {t:'paused'} ·
 *                  {t:'resumed'} · {t:'opp_away',grace} · {t:'opp_back'} ·
 *                  {t:'opp_left'} · {t:'result',winner,reason,you,opp} ·
 *                  {t:'rematch_offer'} · {t:'chat'} · {t:'pong'} ·
 *                  {t:'pause_reject'} · {t:'resume_reject'}
 *
 * Exposes window.__lkNet (the interface index.html hooks call):
 *   openLobby(), onKey(e), onFrame(), onStrike(input), onShotEnd(inHole),
 *   togglePause(), endMatch(), active, mySeat, enabled
 *
 * Cabinet hooks (games/links/index.html):
 *   strike()      -> __lkNet.onStrike(__lkVs.input())
 *   onRest settle -> __lkNet.onShotEnd(false)   (my ball, before phase AIM)
 *   finishHole()  -> __lkNet.onShotEnd(true)
 *   shotAction()  -> gated on G.vs.myTurn
 *   togglePause() -> routed through __lkNet.togglePause()
 *   loop()        -> __lkNet.onFrame()
 *   __lkVs.beginId(courseId, seed) / __lkVs.replayShot(shot, mine)
 *   window.__lkNetToTitle() -> back to the solo lobby
 *
 * Course mapping: the DO's course keys are the arcade board keys
 * (links / links_hollow / links_ridge / links_maple / links_canyon /
 * links_glacier); the cabinet's COURSES ids are dunes/hollow/ridge/maple/
 * canyon/glacier. A match plays the first 9 holes of the chosen course
 * (ridge + glacier are 18-hole courses).
 */
(function () {
  'use strict';
  var V = { ws: null, base: '', apiBase: '', room: null, code: null, ticket: null,
    mySeat: null, myId: null, opp: null, active: false, started: false, readySent: false,
    oppReady: false, paused: false, resultShown: false, lastPing: 0, _reconT: null,
    oppAwayUntil: null, _awayCdT: null, state: null, courseKey: 'links',
    stale: false, holdStrikes: false, rejectStreak: 0, stateStamp: 0, syncedSeq: undefined,
    resyncing: false, wdFires: 0, wdSends: 0 };
  window.__lkNet = V;

  // LINKS_LIVE: the VERSUS button shows without ?vs=1 once the Worker has the
  // links relay kind deployed + the board row is live. Off for now (staging
  // via ?vs=1).
  var LINKS_LIVE = false;

  var COURSE_KEYS = { links: 'dunes', links_hollow: 'hollow', links_ridge: 'ridge',
    links_maple: 'maple', links_canyon: 'canyon', links_glacier: 'glacier' };
  function keyToId(k) { return COURSE_KEYS[k] || 'dunes'; }
  function idToKey(id) { return id === 'dunes' ? 'links' : ('links_' + id); }

  var q = new URLSearchParams(location.search);
  // Enabled when LINKS_LIVE is set, or the ?vs= param is present at all —
  // ?vs=1 (staging flag) or ?vs=CODE (a share link auto-joins the room).
  V.enabled = LINKS_LIVE || q.has('vs');
  // Headless E2E seam, extended for real devices: a pre-minted session
  // token via ?tok= (trusted dev hosts only — same gate as ?api=). The
  // cabinet's DSDA account flow can't run cross-origin on the dev server,
  // so Pixel/Claw links carry their own token.
  var _qtok = q.get('tok');
  if (_qtok && _apiTrusted(location.hostname)) window.__lkNetTestTok = _qtok;
  V.apiBase = (q.get('api') || window.DSDA_API_BASE || '');
  // SECURITY: only honour ?api= on dev (tailnet/localhost), and only to a
  // trusted origin — one of the dev hosts (localhost/127.0.0.1/bigboy/
  // *.ts.net/100.x) or the staging workers.dev. On any other host (ds-da.ca),
  // ?api= is ignored (same-origin default) — a token leak otherwise.
  function _apiTrusted(h) {
    return h === 'localhost' || h === '127.0.0.1' || h === 'bigboy' ||
      /\.ts\.net$/.test(h) || /^100\./.test(h);
  }
  if (V.apiBase) {
    var _apiOk = _apiTrusted(location.hostname);
    if (_apiOk) {
      try {
        var _apiHost = new URL(V.apiBase).hostname;
        _apiOk = _apiTrusted(_apiHost) ||
          _apiHost === 'dsda-board-staging.cory-ruller.workers.dev';
      } catch (e) { _apiOk = false; }
    }
    if (!_apiOk) V.apiBase = '';
  }
  V.base = V.apiBase + '/api/versus';

  function tok() {
    // Headless E2E seam: a fresh browser has no DSDA login, so tests set
    // window.__lkNetTestTok (a minted session token) before load.
    if (window.__lkNetTestTok) return window.__lkNetTestTok;
    try {
      return (window.DSDA && window.DSDA.account && window.DSDA.account.getToken)
        ? (window.DSDA.account.getToken() || '') : '';
    } catch (e) { return ''; }
  }
  function wsBase() {
    var a = V.apiBase; if (!a) return '';
    var u = new URL(a, location.href);
    return (u.protocol === 'https:' ? 'wss://' : 'ws://') + u.host;
  }
  function el(id) { return document.getElementById(id); }
  function cabinet() { return window.__lk || null; }
  function lkVs() { return window.__lkVs || null; }
  function send(o) { if (V.ws && V.ws.readyState === 1) V.ws.send(JSON.stringify(o)); }
  /** Periodic client→DO ping on setTimeout (NOT rAF) — survives a slow /
   *  backgrounded tab. Keeps the WebSocket alive so the DO doesn't mark
   *  the seat away. 5 s period is well within the 20 s AWAY_GRACE_MS. */
  var _pingT = null;
  function startPingTimer() {
    if (_pingT) clearInterval(_pingT);
    _pingT = setInterval(function () {
      if (V.ws && V.ws.readyState === 1 && V.active) {
        send({ t: 'ping' });
        V.lastPing = Date.now();
      }
    }, 5000);
  }
  // Client-side telemetry for the DO's post-mortem log (net_event frame,
  // logged and ignored by the DO). Events fired while the socket is dead
  // are queued and flushed on the next open, so a reconnect is visible
  // even though it can't announce itself on the dead socket.
  function netEvent(e, x) {
    var p = { t: 'net_event', e: e, x: x || '' };
    if (V.ws && V.ws.readyState === 1) {
      try { V.ws.send(JSON.stringify(p)); return; } catch (err) { /* queue below */ }
    }
    (V._netQ = V._netQ || []).push(p);
    if (V._netQ.length > 8) V._netQ.shift();
  }
  async function rest(path, body) {
    var r = await fetch(V.base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + tok() }, body: JSON.stringify(body || {})
    });
    var j; try { j = await r.json(); } catch (e) { j = {}; }
    if (!r.ok) throw new Error((j && j.error) || ('http-' + r.status));
    return j;
  }
  function myHandle() {
    try {
      return (window.DSDA && window.DSDA.member && window.DSDA.member()) || 'YOU';
    } catch (e) { return 'YOU'; }
  }
  function myAvatar() {
    try {
      var a = (window.DSDA && window.DSDA.account && window.DSDA.account.getAccount)
        ? (window.DSDA.account.getAccount() || {}) : {};
      return a.avatar || null;
    } catch (e) { return null; }
  }

  // ---- socket ----
  function sendLeave() {
    // Explicit leave (SOLO/Esc/tab close): tell the DO BEFORE the socket
    // closes, so the other seat hears opp_left immediately (not via the racy
    // close handler). No-op if there's no live socket / room.
    if (V.ws && V.room) {
      try { V.ws.send(JSON.stringify({ t: 'leave' })); } catch (e) {}
    }
  }
  function connect() {
    if (V.ws) { try { V.ws.close(); } catch (e) {} V.ws = null; }
    var url = wsBase() + '/api/versus/ws?room=' + encodeURIComponent(V.room) +
      '&ticket=' + encodeURIComponent(V.ticket);
    var ws;
    try { ws = new WebSocket(url); } catch (e) { return; }
    V.ws = ws;
    ws.onopen = function () { if (V.ws !== ws) return; V.lastPing = Date.now(); V._reconT = null; if (V._netQ) { V._netQ.forEach(function (p) { try { ws.send(JSON.stringify(p)); } catch (e) {} }); V._netQ = []; } startPingTimer(); };
    ws.onmessage = function (ev) { if (V.ws !== ws) return; var m; try { m = JSON.parse(ev.data); } catch (e) { return; } onMsg(m); };
    ws.onclose = function (ev) { if (V.ws !== ws) return; onSocketClose(ev); };
    ws.onerror = function () {
      if (V.ws !== ws) return;
      toast("CAN'T CONNECT TO VERSUS", 3000);
    };
  }
  function onSocketClose(ev) {
    if (!V.active && !V.code) return;
    // Live match OR seated lobby: attempt one reconnect (the DO keeps room
    // state + scorecard; tickets are single-use, so the reconnect needs a
    // fresh ticket via /join with the room code).
    if (V._reconT) return;
    V._reconT = setTimeout(function () {
      V._reconT = null;
      if (!V.active && !V.code) return;
      var code = V.code;
      netEvent('reconnect', 'code=' + (code || 'lobby'));
      if (!code) { connect(); return; }
      rest('/join', { code: code }).then(function (j) {
        V.room = j.room; V.ticket = j.ticket;
        connect();
      }).catch(function () { connect(); });
    }, 1200);
  }

  function onMsg(m) {
    switch (m.t) {
      case 'room': onRoom(m); break;
      case 'start': onStart(m); break;
      case 'opp': onOpp(m); break;
      case 'opp_shot': onOppShot(m); break;
      case 'shot_result': onShotResult(m); break;
      case 'state': onState(m); break;
      case 'reject': onReject(m); break;
      case 'snap_req': {
        // DO tells us to snap to its authoritative positions (post-reconnect).
        if (V.state && m.lastPos) snapToState(Object.assign({}, V.state, { lastPos: m.lastPos }), 'snap_req');
        break;
      }
      case 'paused': onPaused(m); break;
      case 'resumed': onResumed(m); break;
      case 'pause_reject':
        toast(m.reason === 'no_pauses' ? 'NO PAUSES LEFT' : "CAN'T PAUSE");
        break;
      case 'resume_reject':
        toast(m.reason === 'away' ? 'WAITING FOR OPPONENT' :
              m.reason === 'too_soon' ? 'TOO SOON · WAIT FOR 2 MIN' : "CAN'T RESUME");
        break;
      case 'opp_away':
        V.oppAwayUntil = Date.now() + (m.grace || 120) * 1000;
        _startAwayCd();
        renderVsHud();
        break;
      case 'opp_back':
        V.oppAwayUntil = null;
        _stopAwayCd();
        renderVsHud();
        toast('OPPONENT BACK · TAP RESUME');
        break;
      case 'opp_left': onOppLeft(m); break;
      case 'opp_join': onOppJoin(m); break;
      case 'lobby': onLobby(m); break;
      case 'result': onResult(m); break;
      case 'rematch_offer': onRematchOffer(m); break;
      case 'chat': if (window.__lkNetOnChat) window.__lkNetOnChat(m); break;
      case 'pong': V.lastPing = Date.now(); break;
      default: console.error('[onMsg] UNKNOWN message type: ' + m.t + ' — ' + JSON.stringify(m).slice(0, 200)); break;
    }
  }

  function onRoom(m) {
    V.room = V.room || m.room; V.code = m.code || V.code;
    if (m.seat) V.mySeat = m.seat;
    if (m.you && m.you.id) V.myId = m.you.id;
    V.me = m.you || V.me;
    V.opp = m.opp || V.opp;
    // A finished room on reconnect: show the result and stop.
    if (m.over) { V.active = false; V.started = false; onResult({ winner: m.over.winner, reason: m.over.reason }); return; }
    if (m.youOver) toast('DROPPED · WAITING FOR RESULT', 4000);
    // Mid-match reconnect (phase playing/paused): the DO keeps the room +
    // scorecard. Resync the sim from the links state (course/seed/hole/
    // scorecard/lastShot) — the welcome carries it for the relay kind.
    if (m.phase === 'playing' || m.phase === 'paused') {
      V.active = true; V.started = true;
      if (m.phase === 'paused') { V.paused = true; onPaused({}); }
      if (m.phase === 'playing' && V.paused) { V.paused = false; onResumed({}); }
      applyHole(m, false);
      applyState(m);
      showVsHud();
      return;
    }
    // Lobby phase: seated, waiting for both ready.
    renderLobby();
    if (V.readySent && !V.started) send({ t: 'ready', course: V.courseKey });
  }
  function onOppJoin(m) { V.opp = m.opp || V.opp; renderLobby(); toast('OPPONENT JOINED · READY?'); }
  function onLobby(m) {
    V.opp = m.opp || V.opp;
    if (m.ready) { V.readySent = !!m.ready.you; V.oppReady = !!m.ready.opp; }
    renderLobby();
  }
  function onOpp(m) { V.opp = m.opp || V.opp; }
  function onOppLeft() {
    V.opp = null; V.oppReady = false;
    if (V.resultShown) {
      toast('OPPONENT LEFT');
      var rb = el('lknet-result-rematch');
      if (rb) { rb.textContent = 'OPPONENT LEFT'; rb.disabled = true; }
    } else if (V.code && !V.started) {
      if (V.mySeat === 'B') {
        // I'm the guest — the HOST left, which CLOSES the room.
        toast('HOST CLOSED THE ROOM');
        if (V._reconT) { clearTimeout(V._reconT); V._reconT = null; }
        if (V.ws) { try { V.ws.onclose = null; V.ws.close(); } catch (e) {} V.ws = null; }
        V.room = null; V.code = null; V.ticket = null; V.mySeat = null;
        V.readySent = false;
        renderLobby();
      } else {
        V.readySent = false;
        renderLobby();
        toast('OPPONENT LEFT');
      }
    } else {
      toast('OPPONENT LEFT');
    }
  }

  // start = match start OR rematch (new seed). DO-generated; client never
  // seeds. m.course = the DO's course key (validated on the DO side).
  function onStart(m) {
    V.resultShown = false;
    showCountdown(function () { startMatch(m.seed, m.course, m); });
  }
  var _cdT = null;
  function cancelCountdown() {
    if (_cdT) { clearTimeout(_cdT); _cdT = null; }
    var cd = el('lknet-cd'); if (cd) cd.remove();
  }
  function showCountdown(cb) {
    cancelCountdown();
    var cd = document.createElement('div');
    cd.id = 'lknet-cd';
    cd.className = 'lknet-cd';
    cd.innerHTML = '<div class="lknet-cd-num" id="lknet-cd-num">3</div>';
    document.body.appendChild(cd);
    var num = el('lknet-cd-num');
    var seq = ['3', '2', '1', 'TEE OFF'];
    var i = 0;
    function step() {
      if (i >= seq.length) {
        if (cd.parentNode) cd.remove();
        _cdT = null;
        cb();
        return;
      }
      num.textContent = seq[i];
      num.className = 'lknet-cd-num' + (i === seq.length - 1 ? ' go' : '');
      _beep(i === seq.length - 1 ? 990 : 660, i === seq.length - 1 ? 0.28 : 0.12, i === seq.length - 1 ? 0.22 : 0.18);
      i++;
      _cdT = setTimeout(step, i === seq.length ? 800 : 800);
    }
    step();
  }
  var _audioCtx = null;
  function _ac() {
    if (!_audioCtx) {
      try { _audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { _audioCtx = null; }
    }
    if (_audioCtx && _audioCtx.state === 'suspended') _audioCtx.resume().catch(function () {});
    return _audioCtx;
  }
  function _beep(freq, dur, vol) {
    var ctx = _ac(); if (!ctx) return;
    try {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'square'; o.frequency.value = freq;
      g.gain.value = vol || 0.18;
      o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + (dur || 0.12));
    } catch (e) {}
  }
  function warmAudio() { _ac(); }

  function startMatch(seed, courseKey, stateFields) {
    var lkv = lkVs(), lk = cabinet();
    if (!lkv || !lk) return;
    V.active = true; V.started = true; V.resultShown = false;
    V.paused = false; V.oppAwayUntil = null; _stopAwayCd();
    V.state = null;
    // The match starts at the DO's shotSeq (0): nothing to resync.
    V.syncedSeq = (stateFields && Number.isInteger(stateFields.shotSeq)) ? stateFields.shotSeq : 0;
    V.pendingShot = null;
    // Unpause locally (a match can start while the pause modal is up).
    var G = lk.G;
    if (G.paused) { G.paused = false; if (el('pauseModal')) el('pauseModal').classList.add('hidden'); }
    var cid = keyToId(courseKey);
    lkv.beginId(cid, seed);
    // startRound -> fadeSwap (300 ms) -> loadHole(0) -> intro screen. Skip the
    // intro once the fade lands.
    setTimeout(function () { try { lkv.skip(); } catch (e) {} }, 380);
    hideLobby();
    showVsHud();
    var rc = el('lknet-result'); if (rc) rc.remove();
    applyState(stateFields);
    toast('MATCH START · ' + (V.opp && V.opp.handle ? V.opp.handle.toUpperCase() : 'OPPONENT'), 2400);
  }

  // ---- relay: shot + shot_end + state ----
  // The striker's cabinet calls this from strike() with __lkVs.input() — the
  // exact relayable input {club,aim,power,acc,shotN,wind}.
  V.onStrike = function (input) {
    if (!V.active || !V.started || !input) return;
    // The ball is already flying locally (precomputed to rest). Track the
    // outstanding shot so a lost/refused one can be undone (onReject, or the
    // watchdog's state check if no answer ever comes).
    V.pendingShot = { n: input.shotN, at: Date.now() };
    send({ t: 'shot', shot: input });
    armStateWatchdog();
  };
  // Legacy hook (the cabinet still calls it from onRest/finishHole): restPos
  // now rides the shot record, so there is nothing to send.
  V.onShotEnd = function () {};

  function other(seat) { return seat === 'A' ? 'B' : 'A'; }
  function validPos(p) { return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z); }
  /** Put a ball (who = 'me' | 'opp') at rest on a DO-authoritative spot.
   *  The cabinet owns the mechanics (__lkVs.settle: position, rest, lie,
   *  marker, playback, aim reset); this is the one call site wrapper. */
  function settleBall(who, pos, o) {
    var lkv = lkVs();
    if (!lkv || !lkv.settle) { console.error('[settle] no __lkVs.settle'); return false; }
    try { return lkv.settle(who, pos, o); }
    catch (e) { console.error('[settle] ' + who + ' threw: ' + ((e && e.stack) || e)); return false; }
  }
  /** Snap both balls + counters to a DO state frame (reconnect, missed
   *  shot_result, refused/lost shot). No replay: the DO's positions ARE the
   *  game state. */
  function snapToState(m, why) {
    var cab = cabinet(), lkv = lkVs();
    if (!cab || !cab.G || !lkv || !m || m.hole === undefined) return false;
    var G = cab.G;
    if (!G.vs || !G.vs.on) return false;
    if (G.holeIdx !== (m.hole | 0) - 1) applyHole(m, false);
    if (G.screen === 'intro') { try { lkv.skip(); } catch (e) {} }
    if (G.screen !== 'play') return false;
    var lp = m.lastPos || {}, hs = m.holeStrokes || {}, done = m.holeDone || {};
    var me = V.mySeat, op = other(V.mySeat);
    var inMe = !!(done[me] && lp[me] && lp[me].dist < 0.12);
    var inOp = !!(done[op] && lp[op] && lp[op].dist < 0.12);
    settleBall('me', lp[me] || null, { strokes: hs[me] | 0, inHole: inMe, phase: 'AIM' });
    settleBall('opp', lp[op] || null, { strokes: hs[op] | 0, inHole: inOp });
    V.pendingShot = null;
    V.syncedSeq = m.shotSeq;
    if (G.vs) G.vs.shotN = m.shotSeq;
    console.error('[snapToState] ' + (why || '') + ' hole=' + m.hole + ' seq=' + m.shotSeq + ' me=' + JSON.stringify(lp[me] || 'tee') + ' opp=' + JSON.stringify(lp[op] || 'tee'));
    netEvent('resync', (why || '') + ' seq=' + m.shotSeq);
    return true;
  }

  function onShotResult(m) {
    // DO-authoritative shot result. Game state moves the instant it lands;
    // the path playback is cosmetic and nothing waits on it.
    var cab = cabinet(), lkv = lkVs();
    console.error('[onShotResult] seat=' + m.seat + ' shotSeq=' + m.shotSeq + ' synced=' + V.syncedSeq + ' turn=' + m.turn + ' hole=' + m.hole + ' inHole=' + !!m.inHole + ' holeResult=' + JSON.stringify(m.holeResult || null) + ' restPos=' + JSON.stringify(m.restPos));
    if (!cab || !cab.G || !lkv || !m.shot || !validPos(m.restPos)) {
      console.error('[onShotResult] unusable (cab=' + !!cab + ' shot=' + !!m.shot + ') — asking for state');
      send({ t: 'request_state' });
      return;
    }
    if (V.syncedSeq !== undefined && m.shotSeq <= V.syncedSeq) {
      console.error('[onShotResult] DUP/OLD shotSeq=' + m.shotSeq + ' <= synced ' + V.syncedSeq + ' — ignored');
      return;
    }
    var G = cab.G, mine = m.seat === V.mySeat;
    // m.hole is the DO's hole AFTER the shot (a hole-ending shot already
    // advanced it, except on the match-ending one).
    var shotHole = (m.holeResult && !m.matchOver) ? m.hole - 1 : m.hole;
    if (G.holeIdx !== shotHole - 1 || (V.syncedSeq !== undefined && m.shotSeq !== V.syncedSeq + 1)) {
      // Missed a frame or on the wrong hole: take the DO's state wholesale.
      console.error('[onShotResult] OUT OF STEP holeIdx=' + G.holeIdx + ' shotHole=' + shotHole + ' synced=' + V.syncedSeq + ' — snapping');
      applyHole(m, false);
      V.state = m; V.stateStamp = Date.now();
      snapToState(m, 'out-of-step');
      applyState(m);
      return;
    }
    V.syncedSeq = m.shotSeq;
    if (G.vs) G.vs.shotN = m.shotSeq;   // next strike sends shotSeq+1
    if (mine) V.pendingShot = null;
    var hr = m.holeResult;
    var strokes = hr ? (m.seat === 'A' ? hr.a : hr.b) : (m.holeStrokes ? m.holeStrokes[m.seat] : null);
    var phase = hr ? 'DONE' : 'AIM';
    if (mine) {
      settleBall('me', m.restPos, { shot: true, keepPlayback: true, inHole: !!m.inHole, strokes: strokes, phase: phase });
    } else {
      if (m.shot.path && m.shot.path.length > 1) { try { lkv.playOpp(m.shot, m.shot.path); } catch (e) { console.error('[onShotResult] playOpp threw ' + e); } }
      settleBall('opp', m.restPos, { shot: true, keepPlayback: true, inHole: !!m.inHole, strokes: strokes, phase: phase });
    }
    applyState(m);   // turn / scorecard / myTurn (seq already matches → no resync)
    if (hr) {
      var w = hr.winner;
      toast((!w ? 'HOLE HALVED' : (w === V.mySeat ? 'HOLE WON' : 'HOLE LOST')) + ' · ' + (V.mySeat === 'A' ? hr.a + '-' + hr.b : hr.b + '-' + hr.a), 2400);
      if (!m.matchOver) scheduleHoleAdvance(m.hole);
    }
  }
  /** After a hole ends, move to the next one once both flights have played
   *  out (min 1.5 s for the hole toast, max 15 s). */
  function scheduleHoleAdvance(holeNum) {
    var t0 = Date.now();
    (function tick() {
      var cab = cabinet(), lkv = lkVs();
      if (!cab || !cab.G || !lkv || !V.started) return;
      var G = cab.G;
      if (G.holeIdx >= holeNum - 1) return;   // already there (a snap got us there)
      var pl = lkv.playing ? lkv.playing() : { me: false, opp: false };
      var age = Date.now() - t0;
      if (age < 1500 || ((pl.me || pl.opp) && age < 15000)) { setTimeout(tick, 100); return; }
      try { lkv.hole(holeNum - 1); lkv.skip(); } catch (e) { console.error('[holeAdvance] ' + e); }
      console.error('[holeAdvance] -> hole ' + holeNum + ' after ' + age + 'ms');
      // A shot on the new hole may already be in (the other seat advanced
      // first): pick up the DO's positions.
      if (V.state && V.state.hole === holeNum && V.state.shotLog && V.state.shotLog.length) snapToState(V.state, 'hole-advance');
      renderVsHud();
    })();
  }

  function onOppShot(m) {
    // Legacy relay frame (pre shot_result). The DO no longer sends it.
    console.error('[onOppShot] ignored legacy opp_shot seq=' + m.shotSeq);
  }

  function onState(m) {
    // Advance the cabinet to the DO's hole BEFORE the resync: resyncHole
    // re-tees G.holeIdx and replays the log on whatever hole is current.
    // With the old order (applyState first) a hole-transition state frame
    // replayed the NEW hole's log on the OLD hole's terrain, then
    // applyHole re-tee'd and dropped the replay — the source of the
    // persistent meters-scale desync at hole boundaries.
    applyHole(m, false);
    applyState(m);
    if (m.holeResult) {
      var w = m.holeResult.winner;
      var text = !w ? 'HOLE HALVED' : (w === V.mySeat ? 'HOLE WON' : 'HOLE LOST');
      toast(text + ' · ' + m.holeResult.a + '-' + m.holeResult.b, 2200);
    }
  }
  function onReject(m) {
    // A shot the DO didn't take. Broadcast to both seats with the DO's full
    // links state — which is itself a fresh, authoritative state frame.
    var isMine = !!m && m.seat === V.mySeat;
    console.error('[onReject] why=' + m.why + ' seat=' + m.seat + ' mine=' + isMine + ' pending=' + JSON.stringify(V.pendingShot) + ' shotSeq=' + m.shotSeq + ' turn=' + m.turn);
    V.rejectStreak = (V.rejectStreak || 0) + 1;
    if (isMine) toast('SHOT NOT TAKEN');
    var cab = cabinet(), G = cab && cab.G;
    // My shot already launched locally: undo it (cancels its playback too).
    if (isMine && V.pendingShot && G && m.hole !== undefined && G.holeIdx === (m.hole | 0) - 1) {
      V.pendingShot = null;
      settleBall('me', m.lastPos ? m.lastPos[V.mySeat] : null, {
        strokes: m.holeStrokes ? (m.holeStrokes[V.mySeat] | 0) : null,
        phase: G.phase === 'DONE' ? null : 'AIM' });
    }
    if (G && G.vs && Number.isInteger(m.shotSeq)) G.vs.shotN = m.shotSeq;
    applyState(m);
  }
  /** Watchdog for an outstanding shot: if the DO hasn't answered it (no
   *  shot_result / reject) within ~4 s, ask for state; the state frame then
   *  either carries it (resync) or proves it was lost (undo). If even that
   *  goes unanswered for ~12 s, rebuild the socket. Idle otherwise — no
   *  state polling while nothing is outstanding. */
  var _stateWdT = null;
  function armStateWatchdog() {
    if (_stateWdT) return;
    _stateWdT = setTimeout(function () {
      _stateWdT = null;
      V.wdFires = (V.wdFires || 0) + 1;
      if (!V.active || !V.started || !V.pendingShot) return;
      var age = Date.now() - V.pendingShot.at;
      if (age > 4000 && Date.now() - (V._wdLastReq || 0) > 3000) {
        V._wdLastReq = Date.now();
        console.error('[watchdog] shot n=' + V.pendingShot.n + ' unanswered ' + age + 'ms — request_state');
        send({ t: 'request_state' });
        V.wdSends = (V.wdSends || 0) + 1;
      }
      if (age > 12000 && !V._forceRecon) {
        V._forceRecon = true;
        netEvent('force_recon', 'pendingShot=' + V.pendingShot.n + ' age=' + age);
        var code = V.code;
        try { if (V.ws) V.ws.close(); } catch (e) {}
        if (code) rest('/join', { code: code }).then(function (j) {
          V.room = j.room; V.ticket = j.ticket; V._forceRecon = false; connect();
        }).catch(function () { V._forceRecon = false; connect(); });
      }
      armStateWatchdog();
    }, 2000);
  }

  function clearStateWatchdog() {
    if (_stateWdT) { clearTimeout(_stateWdT); _stateWdT = null; }
  }
  /** 'Reconnecting…' hold — shown after 3 rejects in a row; cleared by the
   *  next fresh state frame (which also re-allows striking). */
  function showReconnectHold() {
    var d = el('lknet-hold');
    if (!d) {
      d = document.createElement('div');
      d.id = 'lknet-hold';
      d.className = 'lknet-toast';
      d.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:9999;';
      document.body.appendChild(d);
    }
    d.textContent = 'RECONNECTING…';
    d.style.opacity = '1';
  }
  function hideReconnectHold() {
    var d = el('lknet-hold');
    if (d) d.style.opacity = '0';
  }
  /** Put a ball at rest at a DO-authoritative position (null = the tee).
   *  Single source of truth for "shot finished": position, rest, landed,
   *  velocity, AND phase. Called from onShotResult AND snapBallTo so the
   *  phase can never be left in FLIGHT by one path and not the other. */
  // (finishShot/snapBallTo were replaced by settleBall → __lkVs.settle.)

  // Apply the DO's links state to the sim (turn) + HUD (scorecard).
  /** Position self-check against the DO's authoritative rest positions.
   *  The seq-based resync cannot catch POSITION-ONLY desync — both seats
   *  can have processed the exact same shot sequence while an rAF stall
   *  dropped fixed physics steps (the dt cap loses steps), leaving
   *  resting balls meters apart. Called from applyState AND the watchdog
   *  tick (every ~2 s) so a drift is caught within one tick, not only on
   *  the next state frame. */
  /* checkPosDrift removed — the DO's restPos is now authoritative; the
     watcher blends to it during path playback. No mid-game position snaps. */

  function applyState(m) {
    if (!m || m.hole === undefined) {
      console.error('[applyState] BAIL: hole=' + (m ? m.hole : '?'));
      return;
    }
    V.state = m;
    V.stateStamp = Date.now();
    V.stale = false;
    V.rejectStreak = 0;
    if (V.holdStrikes) { V.holdStrikes = false; hideReconnectHold(); }
    var lk = cabinet();
    if (lk && lk.G && lk.G.vs) lk.G.vs.myTurn = (m.turn === V.mySeat);
    resyncHole(m);
    // A shot of mine the DO never saw (lost on a dead socket): the state is
    // no newer than what we have, yet our ball is still out — undo it.
    if (V.pendingShot && Date.now() - V.pendingShot.at > 4000 && m.shotSeq === V.syncedSeq) {
      console.error('[applyState] pending shot n=' + V.pendingShot.n + ' never reached the DO — undoing');
      snapToState(m, 'lost-shot');
    }
    renderVsHud();
  }
  /** The DO is ahead of us (missed shot_result, reconnect): snap to it. */
  function resyncHole(m, force) {
    if (!m || m.shotSeq === undefined) return;
    if (!force && V.syncedSeq !== undefined && m.shotSeq <= V.syncedSeq) return;
    snapToState(m, force ? 'forced' : 'behind');
  }

  // Advance the cabinet to the DO's current hole. resync=true is the
  // reconnect path (also replay the in-flight lastShot, if any).
  function applyHole(m, resync) {
    if (!m || m.hole === undefined) return;
    var lkv = lkVs(), lk = cabinet();
    if (!lkv || !lk) return;
    var want = (m.hole | 0) - 1;
    var G = lk.G;
    if (G.holeIdx === want) {
      // Same hole — nothing to do. The in-flight lastShot is NOT replayed
      // here: resyncHole (always run by applyState after applyHole) replays
      // the FULL hole log, which includes the lastShot. Replaying it here
      // too would launch the ball twice with the same shotN (same RNG
      // stream from a moved start = a different trajectory).
      return;
    }
    try {
      lkv.hole(want);
      lkv.skip();
      // Fresh hole: the last relayed shot (if any) is stale (previous hole).
    } catch (e) {}
  }

  function onPaused(m) {
    V.paused = true;
    if (window.__lkNetPause) window.__lkNetPause();
    renderVsHud();
  }
  function onResumed(m) {
    V.paused = false;
    if (window.__lkNetResume) window.__lkNetResume();
    renderVsHud();
  }

  V.onPlaybackEnd = function () { renderVsHud(); };
  /** Result frame: let the final flight finish on screen first (max 12 s). */
  function onResult(m) {
    var lkv = lkVs(), t0 = Date.now();
    V.active = false;
    (function wait() {
      var pl = lkv && lkv.playing ? lkv.playing() : { me: false, opp: false };
      if ((pl.me || pl.opp) && Date.now() - t0 < 12000) { setTimeout(wait, 150); return; }
      showResult(m);
    })();
  }
  function showResult(m) {
    V.active = false; V.started = false; V.resultShown = true;
    V.paused = false;
    cancelCountdown();
    // Clear the local versus sim flags (a solo PLAY after the match uses the
    // normal random-seed path).
    var lk = cabinet();
    if (lk && lk.G) { lk.G.vs.on = false; lk.G.opp = null; lk.G.vs.myTurn = undefined; }
    hideVsHud();
    var iWon = false, theyWon = false;
    if (m.winner && typeof m.winner === 'object' && m.winner.id) {
      iWon = m.winner.id === V.myId; theyWon = !iWon;
    } else if (typeof m.winner === 'string' && m.winner) {
      iWon = m.winner === V.mySeat; theyWon = !iWon;
    }
    // Final scores from the DO's result frame (authoritative): you/opp =
    // holes won; total strokes ride the state's `strokes` (V1 friendly).
    var myHoles = (typeof m.you === 'number') ? m.you : (V.state ? V.state.holesWon[V.mySeat] : 0);
    var oppHoles = (typeof m.opp === 'number') ? m.opp : (V.state ? V.state.holesWon[V.mySeat === 'A' ? 'B' : 'A'] : 0);
    var myStrokes = V.state ? V.state.strokes[V.mySeat] : 0;
    var oppStrokes = V.state ? V.state.strokes[V.mySeat === 'A' ? 'B' : 'A'] : 0;
    showResultCard(iWon, theyWon, m.winner, m.reason, myHoles, oppHoles, myStrokes, oppStrokes,
      V.opp && V.opp.handle ? V.opp.handle : 'OPP');
    if (window.__lkNetOnResult) window.__lkNetOnResult(m);
  }
  function onRematchOffer(m) {
    toast('OPPONENT WANTS A REMATCH · TAP REMATCH', 3000);
    var btn = el('lknet-result-rematch');
    if (btn && btn.disabled) { btn.textContent = 'REMATCH'; btn.disabled = false; }
  }

  // ---- lobby (create / join / course / ready) ----
  V.openLobby = function () {
    if (!V.enabled) { toast('VERSUS COMING SOON'); return; }
    if (!tok()) { toast('SIGN IN FIRST (DSDA ACCOUNT)'); if (window.DSDA && window.DSDA.account && window.DSDA.account.login) window.DSDA.account.login(); return; }
    ensureLobbyDom();
    showLobby();
    setLobbyStatus('CREATE A ROOM OR JOIN');
    // Share link (?vs=ABCD) auto-fills the code + joins.
    var code = (q.get('vs') || '').toUpperCase().trim();
    if (/^[A-Z0-9]{4}$/.test(code) && !V.code) {
      var ci = el('lknet-code');
      if (ci) { ci.value = code; el('lknet-join').disabled = false; }
      setLobbyStatus('JOINING ' + code + '…');
      setTimeout(function () { if (!V.code) joinRoom(); }, 400);
    }
  };
  async function createRoom() {
    setLobbyStatus('CREATING…');
    try {
      var j = await rest('/room', { game: 'links' });
      V.room = j.room; V.code = j.code; V.ticket = j.ticket; V.mySeat = 'A';
      connect();
      setLobbyStatus('ROOM ' + j.code + ' · SHARE THE CODE');
    } catch (e) { setLobbyStatus('CREATE FAILED: ' + e.message); }
  }
  async function joinRoom() {
    var code = (el('lknet-code') && el('lknet-code').value || '').trim().toUpperCase();
    if (code.length !== 4) { setLobbyStatus('ENTER A 4-CHAR CODE'); return; }
    setLobbyStatus('JOINING…');
    try {
      var j = await rest('/join', { code: code });
      V.room = j.room; V.code = j.code; V.ticket = j.ticket; V.mySeat = 'B';
      connect();
      setLobbyStatus('JOINED ' + j.code);
    } catch (e) { setLobbyStatus('JOIN FAILED: ' + e.message); }
  }
  function sendReady() {
    if (!tok()) { setLobbyStatus('SIGN IN FIRST (DSDA ACCOUNT)'); return; }
    // Only ready up if the socket is open + the welcome landed — otherwise
    // send() drops the frame and the UI shows a READY the DO didn't take.
    if (!V.mySeat || !V.ws || V.ws.readyState !== 1) { setLobbyStatus('CONNECTING…'); return; }
    // The host's course choice rides the ready frame (the DO validates it).
    if (V.mySeat === 'A') {
      var sel = el('lknet-course');
      if (sel && sel.value) V.courseKey = sel.value;
    }
    V.readySent = true;
    send({ t: 'ready', course: V.mySeat === 'A' ? V.courseKey : undefined });
    setLobbyStatus('READY · WAITING FOR OPPONENT');
  }

  // ---- HUD / DOM ----
  function ensureLobbyDom() {
    if (el('lknet-lobby')) return;
    var d = document.createElement('div');
    d.id = 'lknet-lobby';
    d.style.cssText = 'position:fixed;inset:0;z-index:9000;display:none;align-items:center;justify-content:center;background:rgba(3,10,6,.82);backdrop-filter:blur(4px);font-family:inherit;padding:16px;box-sizing:border-box;';
    // Links flag SVG (from the lobby brand chip)
    var flagSvg = '<svg width="40" height="40" viewBox="0 0 74 74" style="filter:drop-shadow(0 0 8px rgba(47,163,99,.6));flex-shrink:0;" aria-hidden="true">' +
      '<circle cx="37" cy="37" r="35" fill="#0B3B2A" stroke="#2FA363" stroke-width="2"/>' +
      '<ellipse cx="37" cy="56" rx="17" ry="5" fill="#11543A"/>' +
      '<rect x="21" y="12" width="3" height="44" rx="1.5" fill="#F4EFE3"/>' +
      '<path d="M24 13 L52 20 L24 28 Z" fill="#E8452C"/>' +
      '<circle cx="37" cy="56" r="2.6" fill="#041A12"/></svg>';
    d.innerHTML =
      '<div style="width:min(94vw,440px);max-height:calc(100vh - 24px);overflow-y:auto;background:#08120c;border:1px solid #1f4d33;border-radius:16px;padding:18px 16px;color:#e8f3ec;box-shadow:0 20px 60px rgba(0,0,0,.6);box-sizing:border-box;">' +
      '  <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px;">' +
      '    ' + flagSvg +
      '    <div style="font-size:14px;letter-spacing:.2em;color:#57C785;font-weight:700;text-shadow:0 0 12px rgba(87,199,133,.5);white-space:nowrap;">LINKS · MATCH</div>' +
      '  </div>' +
      '  <div style="font-size:11px;color:#8ba897;margin-bottom:14px;">9 holes · match play · most holes wins</div>' +
      '  <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">' +
      '    <div id="lknet-seat-a" class="lknet-seat"></div>' +
      '    <div id="lknet-seat-b" class="lknet-seat"></div>' +
      '  </div>' +
      '  <div id="lknet-roombox" style="display:none;margin-bottom:14px;background:#040a06;border:1px solid #1f4d33;border-radius:12px;padding:14px 12px;text-align:center;">' +
      '    <div style="font-size:9px;color:#8ba897;letter-spacing:.2em;margin-bottom:8px;font-family:monospace;">ROOM CODE</div>' +
      '    <div id="lknet-roomcode" style="font-family:monospace;font-size:40px;letter-spacing:.3em;color:#57C785;text-shadow:0 0 16px rgba(87,199,133,.5);margin-bottom:14px;line-height:1;padding-left:.3em;"></div>' +
      '    <div style="display:flex;gap:10px;justify-content:center;">' +
      '      <button id="lknet-copy" style="margin:0;padding:11px 18px;min-height:44px;border-radius:10px;border:1px solid #1f4d33;background:#0b1a11;color:#e8f3ec;font:inherit;font-size:11px;letter-spacing:.1em;cursor:pointer;">COPY</button>' +
      '      <button id="lknet-share" style="margin:0;padding:11px 18px;min-height:44px;border-radius:10px;border:1px solid #1f4d33;background:#0b1a11;color:#e8f3ec;font:inherit;font-size:11px;letter-spacing:.1em;cursor:pointer;">SHARE</button>' +
      '    </div>' +
      '  </div>' +
      '  <div id="lknet-createjoin">' +
      '    <button id="lknet-create" style="width:100%;margin:0 0 12px 0;min-height:48px;border-radius:12px;border:1px solid #2FA363;background:#0B3B2A;color:#e8f3ec;font:inherit;font-size:13px;font-weight:700;letter-spacing:.14em;cursor:pointer;">CREATE ROOM</button>' +
      '    <div style="display:flex;gap:10px;">' +
      '      <input id="lknet-code" maxlength="4" placeholder="CODE" style="flex:1;min-width:0;background:#040a06;border:1px solid #1f4d33;border-radius:10px;padding:12px 14px;color:#e8f3ec;font-family:monospace;font-size:14px;letter-spacing:.25em;text-transform:uppercase;outline:none;box-sizing:border-box;min-height:48px;">' +
      '      <button id="lknet-join" style="margin:0;padding:12px 22px;font-size:13px;min-width:92px;min-height:48px;border-radius:10px;border:1px solid #2FA363;background:#0B3B2A;color:#e8f3ec;font:inherit;font-weight:700;letter-spacing:.14em;cursor:pointer;" disabled>JOIN</button>' +
      '    </div>' +
      // Course pick (host only — the host's course rides the ready frame)
      '    <div id="lknet-coursebox" style="display:none;margin-top:12px;">' +
      '      <div style="font-size:9px;color:#8ba897;letter-spacing:.2em;margin-bottom:8px;font-family:monospace;">COURSE (FIRST 9 HOLES)</div>' +
      '      <select id="lknet-course" style="width:100%;background:#040a06;border:1px solid #1f4d33;border-radius:10px;padding:12px 14px;color:#e8f3ec;font:inherit;font-size:13px;outline:none;box-sizing:border-box;min-height:48px;cursor:pointer;"></select>' +
      '    </div>' +
      '  </div>' +
      '  <button id="lknet-ready" style="width:100%;margin:14px 0 0 0;min-height:48px;border-radius:12px;border:1px solid #2FA363;background:#0B3B2A;color:#e8f3ec;font:inherit;font-size:13px;font-weight:700;letter-spacing:.14em;cursor:pointer;" disabled>READY</button>' +
      '  <div id="lknet-status" style="margin-top:12px;font-size:10px;color:#8ba897;letter-spacing:.08em;text-align:center;min-height:16px;font-family:monospace;line-height:1.6;"></div>' +
      '</div>';
    document.body.appendChild(d);
    var style = document.createElement('style');
    style.textContent =
      '#lknet-lobby .lknet-seat{display:flex;align-items:center;gap:12px;background:#040a06;border:1px solid #1f4d33;border-radius:12px;padding:10px 14px;min-height:56px;box-sizing:border-box;}' +
      '#lknet-lobby .lknet-seat.ready{border-color:#39e07a;box-shadow:0 0 12px rgba(57,224,122,.35);}' +
      '#lknet-lobby .lknet-seat-avatar{width:38px;height:38px;border-radius:50%;background:#0b1a11;display:flex;align-items:center;justify-content:center;font-size:19px;flex-shrink:0;overflow:hidden;}' +
      '#lknet-lobby .lknet-seat-info{flex:1;min-width:0;}' +
      '#lknet-lobby .lknet-seat-handle{font-size:12px;font-weight:700;color:#e8f3ec;letter-spacing:.05em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '#lknet-lobby .lknet-seat-status{font-size:9px;color:#8ba897;letter-spacing:.08em;margin-top:5px;font-family:monospace;}' +
      '#lknet-lobby .lknet-seat.ready .lknet-seat-status{color:#39e07a;}' +
      '#lknet-lobby .lknet-seat.waiting .lknet-seat-status{animation:lknetSeatPulse 1.6s ease-in-out infinite;}' +
      '@keyframes lknetSeatPulse{0%,100%{opacity:.45}50%{opacity:1}}' +
      '#lknet-lobby #lknet-code:focus{border-color:#57C785;box-shadow:0 0 12px rgba(87,199,133,.4);}' +
      '#lknet-lobby #lknet-ready:disabled{opacity:.55;cursor:default;}' +
      '#lknet-lobby #lknet-ready.lknet-pulse{animation:lknetReadyPulse 1.4s ease-in-out infinite;}' +
      '@keyframes lknetReadyPulse{0%,100%{box-shadow:0 0 0 rgba(87,199,133,0)}50%{box-shadow:0 0 18px rgba(87,199,133,.55)}}' +
      '.lknet-cd{position:fixed;inset:0;z-index:9500;display:flex;flex-direction:column;align-items:center;justify-content:center;background:rgba(3,10,6,.5);font-family:monospace;pointer-events:none;}' +
      '.lknet-cd-num{font-size:56px;font-weight:800;letter-spacing:.1em;color:#57C785;text-shadow:0 0 34px rgba(87,199,133,.85);line-height:1;}' +
      '.lknet-cd-num.go{color:#F2B23E;text-shadow:0 0 34px rgba(242,178,62,.9);}' +
      '.lknet-hud{position:fixed;top:calc(64px + env(safe-area-inset-top));left:50%;transform:translateX(-50%);z-index:8000;display:none;flex-direction:column;align-items:center;gap:6px;pointer-events:none;}' +
      '.lknet-turn{background:rgba(4,10,6,.88);border:1px solid #1f4d33;border-radius:14px;padding:9px 22px;color:#e8f3ec;font-size:13px;font-weight:800;letter-spacing:.14em;font-family:monospace;max-width:92vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.lknet-turn.mine{border-color:#39e07a;color:#39e07a;box-shadow:0 0 18px rgba(57,224,122,.45);animation:lknetTurnPulse 1.6s ease-in-out infinite;}' +
      '.lknet-turn.viewing{border-color:#F2B23E;color:#F2B23E;box-shadow:0 0 18px rgba(242,178,62,.3);}' +
      '@keyframes lknetTurnPulse{0%,100%{box-shadow:0 0 14px rgba(57,224,122,.35)}50%{box-shadow:0 0 26px rgba(57,224,122,.65)}}' +
      '#hud.lknet-watch .hud-bottom{pointer-events:none;opacity:.5;transition:opacity .25s;}' +
      '.lknet-card{background:rgba(4,10,6,.72);border:1px solid #1f4d33;border-radius:10px;padding:5px 14px;color:#8ba897;font-size:10px;letter-spacing:.1em;font-family:monospace;}' +
      '.lknet-card b{color:#e8f3ec;font-size:12px;}' +
      '#lknet-toast{position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:9500;background:rgba(4,10,6,.88);border:1px solid #1f4d33;border-radius:999px;padding:8px 16px;color:#e8f3ec;font-size:12px;letter-spacing:.1em;opacity:0;transition:opacity .2s;pointer-events:none;font-family:monospace;max-width:92vw;text-align:center;}' +
      '@media (orientation:landscape) and (max-height:520px){' +
      '  #lknet-lobby .lknet-seat{min-height:52px;padding:8px 12px;}' +
      '  #lknet-lobby #lknet-roomcode{font-size:34px;}' +
      '  .lknet-hud{top:calc(56px + env(safe-area-inset-top));}' +
      '}';
    document.head.appendChild(style);
    // Course options (the DO's board keys)
    var sel = el('lknet-course');
    var COURSE_OPTS = [
      ['links', 'Emerald Dunes · par 36'],
      ['links_hollow', 'Cypress Hollow · par 36'],
      ['links_ridge', 'Aurora Ridge · par 36 (front 9)'],
      ['links_maple', 'Maple Glen · par 36'],
      ['links_canyon', 'Sandstone Canyon · par 36'],
      ['links_glacier', 'Glacier Peaks · par 36 (front 9)']
    ];
    for (var i = 0; i < COURSE_OPTS.length; i++) {
      var o = document.createElement('option');
      o.value = COURSE_OPTS[i][0];
      o.textContent = COURSE_OPTS[i][1];
      sel.appendChild(o);
    }
    el('lknet-create').onclick = function () { warmAudio(); createRoom(); };
    el('lknet-join').onclick = function () { warmAudio(); joinRoom(); };
    el('lknet-ready').onclick = function () { warmAudio(); sendReady(); };
    el('lknet-copy').onclick = copyCode;
    el('lknet-share').onclick = shareCode;
    el('lknet-code').addEventListener('input', function () {
      this.value = this.value.toUpperCase();
      el('lknet-join').disabled = this.value.trim().length !== 4;
    });
    renderLobby();
  }
  function showLobby() { ensureLobbyDom(); el('lknet-lobby').style.display = 'flex'; }
  function hideLobby() { var l = el('lknet-lobby'); if (l) l.style.display = 'none'; }
  function setLobbyStatus(t) { var s = el('lknet-status'); if (s) s.textContent = t; }
  function renderLobby() {
    var l = el('lknet-lobby'); if (!l) return;
    var seatA = el('lknet-seat-a'), seatB = el('lknet-seat-b');
    var iAmA = V.mySeat === 'A';
    var oppHandle = V.opp && V.opp.handle ? V.opp.handle : 'WAITING…';
    if (seatA) seatA.innerHTML = iAmA
      ? seatCard(myHandle(), myAvatar(), true, V.readySent)
      : seatCard(oppHandle, V.opp && V.opp.avatar, false, V.oppReady);
    if (seatB) seatB.innerHTML = iAmA
      ? seatCard(oppHandle, V.opp && V.opp.avatar, false, V.oppReady)
      : seatCard(myHandle(), myAvatar(), true, V.readySent);
    var roombox = el('lknet-roombox'), createjoin = el('lknet-createjoin');
    if (V.code) {
      roombox.style.display = 'block';
      createjoin.style.display = 'none';
      var rc = el('lknet-roomcode'); if (rc) rc.textContent = V.code;
    } else {
      roombox.style.display = 'none';
      createjoin.style.display = 'block';
    }
    // Course pick: the HOST chooses (the guest's course is the host's).
    var cb = el('lknet-coursebox');
    if (cb) cb.style.display = (V.mySeat === 'A' && V.code) ? 'block' : 'none';
    var ready = el('lknet-ready');
    if (ready) {
      ready.disabled = !(V.code && V.mySeat && V.ws && V.ws.readyState === 1);
      if (V.readySent) {
        ready.textContent = 'READY ✓';
        ready.classList.remove('lknet-pulse');
        ready.style.opacity = '0.6';
      } else {
        ready.textContent = 'READY';
        ready.classList.add('lknet-pulse');
        ready.style.opacity = '';
      }
    }
    if (!V.code) setLobbyStatus('CREATE A ROOM OR JOIN');
    else if (V.readySent && V.oppReady) setLobbyStatus('BOTH READY');
    else if (V.readySent) setLobbyStatus('WAITING FOR ' + (V.opp && V.opp.handle ? V.opp.handle : 'OPPONENT'));
    else if (V.opp && V.opp.handle) setLobbyStatus('OPPONENT IN · HIT READY');
    else setLobbyStatus('SHARE THE CODE');
  }
  function seatCard(handle, avatar, isMe, isReady) {
    var waiting = !handle || handle === 'WAITING…';
    var av = (avatar && typeof avatar === 'string' && avatar.indexOf('p:') === 0) ? avatar.slice(2) : (isMe ? '⛳' : (waiting ? '·' : '👤'));
    var nameLine = waiting ? 'EMPTY SEAT' : (handle || '???');
    var status = isReady ? 'READY ✓' : (waiting ? 'WAITING…' : 'NOT READY');
    var cls = isReady ? 'lknet-seat ready' : (waiting ? 'lknet-seat waiting' : 'lknet-seat');
    return '<div class="' + cls + '">' +
      '<div class="lknet-seat-avatar">' + av + '</div>' +
      '<div class="lknet-seat-info">' +
      '  <div class="lknet-seat-handle">' + nameLine + (isMe ? ' (YOU)' : '') + '</div>' +
      '  <div class="lknet-seat-status">' + status + '</div>' +
      '</div></div>';
  }
  function copyCode() {
    if (!V.code) return;
    var done = function () { toast('CODE COPIED'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(V.code).then(done).catch(function () { fallbackCopy(V.code); done(); });
    } else { fallbackCopy(V.code); done(); }
  }
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.cssText = 'position:fixed;opacity:0;';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    ta.remove();
  }
  function shareCode() {
    if (!V.code) return;
    var link = location.origin + location.pathname + '?vs=' + V.code;
    if (navigator.share) {
      navigator.share({ title: 'Links MATCH', text: 'Join my Links match: ' + V.code, url: link }).catch(function () {});
    } else {
      copyCode(); toast('LINK: ' + link);
    }
  }

  // ---- in-match HUD: turn banner + scorecard chip ----
  function showVsHud() {
    if (el('lknet-hud')) return;
    var h = document.createElement('div');
    h.id = 'lknet-hud';
    h.className = 'lknet-hud';
    h.innerHTML =
      '<div class="lknet-turn" id="lknet-turn">…</div>' +
      '<div class="lknet-card" id="lknet-card"></div>';
    document.body.appendChild(h);
    renderVsHud();
  }
  function hideVsHud() { var h = el('lknet-hud'); if (h) h.style.display = 'none'; }
  function renderVsHud() {
    var h = el('lknet-hud'); if (!h) return;
    var G = cabinet() && cabinet().G;
    if (!V.started || !G || !G.vs.on) { h.style.display = 'none'; return; }
    h.style.display = 'flex';
    var turn = el('lknet-turn');
    var lkvH = lkVs();
    var watching = lkvH && lkvH.watching ? lkvH.watching() : !(V.state ? V.state.turn === V.mySeat : G.vs.myTurn);
    var mine = !watching;
    // "Your shot" cue: the moment watch mode ends on my turn.
    if (V._wasWatching && mine && !V.paused && G.vs.myTurn) { toast('YOUR SHOT', 1600); _beep(880, 0.12, 0.14); }
    V._wasWatching = watching;
    if (turn) {
      if (V.paused) {
        turn.textContent = 'PAUSED';
        turn.className = 'lknet-turn';
      } else if (mine) {
        turn.textContent = '⛳ YOUR SHOT';
        turn.className = 'lknet-turn mine';
      } else {
        var nm = (V.opp && V.opp.handle) || 'THE OTHER';
        turn.textContent = 'VIEWING ' + nm.toUpperCase() + "'S SHOT";
        turn.className = 'lknet-turn viewing';
      }
    }
    // Watch mode: the shot controls belong to the shooter — dim + disable
    // the local controls so nobody thinks it's their turn.
    var hud = document.getElementById('hud');
    if (hud) hud.classList.toggle('lknet-watch', !V.paused && watching);
    var card = el('lknet-card');
    if (card) {
      if (!V.state) { card.innerHTML = 'H' + (G.holeIdx + 1); return; }
      var m = V.state;
      var my = m.holeStrokes[V.mySeat] | 0;
      var op = m.holeStrokes[V.mySeat === 'A' ? 'B' : 'A'] | 0;
      var wA = m.holesWon.A | 0, wB = m.holesWon.B | 0;
      // Holes won shown from MY perspective (me first).
      var wMe = V.mySeat === 'A' ? wA : wB, wThem = V.mySeat === 'A' ? wB : wA;
      // Disconnect chip: while the opp is away, count down the grace.
      if (V.oppAwayUntil) {
        var remain = Math.max(0, V.oppAwayUntil - Date.now());
        var mm = Math.floor(remain / 60000), ss = Math.floor((remain % 60000) / 1000);
        card.innerHTML = 'DISCONNECTED · <b style="color:#ffb020">' + mm + ':' + (ss < 10 ? '0' : '') + ss + '</b>';
        return;
      }
      card.innerHTML = 'H<b>' + m.hole + '</b>/9 · YOU <b>' + my + '</b> · OPP <b>' + op + '</b> · HOLES <b>' + wMe + '-' + wThem + '</b>';
    }
    // Dim the shot button when it's not my turn.
    var btn = el('btnShot');
    if (btn) btn.style.opacity = (mine && !V.paused) ? '' : '.45';
  }
  function _startAwayCd() {
    _stopAwayCd();
    V._awayCdT = setInterval(function () {
      if (!V.oppAwayUntil) { _stopAwayCd(); return; }
      renderVsHud();
    }, 250);
  }
  function _stopAwayCd() {
    if (V._awayCdT) { clearInterval(V._awayCdT); V._awayCdT = null; }
  }

  function toast(msg, ms) {
    var t = el('lknet-toast');
    if (!t) {
      t = document.createElement('div'); t.id = 'lknet-toast';
      document.body.appendChild(t);
    }
    t.textContent = msg; t.style.opacity = '1';
    clearTimeout(t._t);
    t._t = setTimeout(function () { t.style.opacity = '0'; }, ms || 1800);
  }

  function showResultCard(iWon, theyWon, winner, reason, myHoles, oppHoles, myStrokes, oppStrokes, oppHandle) {
    hideLobby();
    var c = el('lknet-result');
    if (!c) {
      c = document.createElement('div'); c.id = 'lknet-result';
      c.style.cssText = 'position:fixed;inset:0;z-index:9200;display:flex;align-items:center;justify-content:center;background:rgba(3,10,6,.86);backdrop-filter:blur(4px);';
      document.body.appendChild(c);
    }
    var title = iWon ? 'YOU WIN' : (theyWon ? 'YOU LOSE' : 'DRAW');
    var col = iWon ? '#39e07a' : (theyWon ? '#ff3d9a' : '#F2B23E');
    var reasonText = !winner ? 'TIED ON HOLES' :
      (reason === 'left' ? 'OPPONENT LEFT' :
      (reason === 'score' ? 'MOST HOLES WON' : (reason ? reason.toUpperCase() : '')));
    var myCol = iWon ? '#39e07a' : (theyWon ? '#5a6578' : '#F2B23E');
    var oppCol = theyWon ? '#ff3d9a' : (iWon ? '#5a6578' : '#F2B23E');
    c.innerHTML =
      '<div style="text-align:center;color:#e8f3ec;font-family:monospace;max-width:92vw;">' +
      '  <div style="font-size:26px;font-weight:800;letter-spacing:.08em;color:' + col + ';text-shadow:0 0 18px ' + (iWon ? 'rgba(57,224,122,.5)' : theyWon ? 'rgba(255,61,154,.4)' : 'rgba(242,178,62,.4)') + ';">' + title + '</div>' +
      '  <div style="margin-top:10px;font-size:10px;color:#8ba897;letter-spacing:.14em;">' + reasonText + '</div>' +
      '  <div style="margin-top:26px;display:flex;gap:28px;justify-content:center;align-items:center;">' +
      '    <div style="text-align:center;">' +
      '      <div style="font-size:10px;color:' + myCol + ';margin-bottom:10px;letter-spacing:.14em;">YOU</div>' +
      '      <div style="font-size:24px;font-weight:800;color:' + myCol + ';">' + (myHoles | 0) + ' <span style="font-size:11px;color:#8ba897;">holes</span></div>' +
      '      <div style="font-size:10px;color:#8ba897;margin-top:6px;">' + (myStrokes | 0) + ' strokes</div>' +
      '    </div>' +
      '    <div style="font-size:14px;color:#1f4d33;font-weight:800;">VS</div>' +
      '    <div style="text-align:center;">' +
      '      <div style="font-size:10px;color:' + oppCol + ';margin-bottom:10px;letter-spacing:.14em;">' + (oppHandle || 'OPP') + '</div>' +
      '      <div style="font-size:24px;font-weight:800;color:' + oppCol + ';">' + (oppHoles | 0) + ' <span style="font-size:11px;color:#8ba897;">holes</span></div>' +
      '      <div style="font-size:10px;color:#8ba897;margin-top:6px;">' + (oppStrokes | 0) + ' strokes</div>' +
      '    </div>' +
      '  </div>' +
      '  <div style="margin-top:30px;display:flex;gap:14px;justify-content:center;flex-wrap:wrap;">' +
      '    <button id="lknet-result-rematch" style="padding:13px 26px;border-radius:12px;border:1px solid #2FA363;background:#0B3B2A;color:#e8f3ec;font:inherit;font-size:13px;font-weight:700;letter-spacing:.14em;cursor:pointer;">REMATCH</button>' +
      '    <button id="lknet-result-solo" style="padding:13px 26px;border-radius:12px;border:1px solid #1f4d33;background:#040a06;color:#8ba897;font:inherit;font-size:13px;font-weight:700;letter-spacing:.14em;cursor:pointer;">SOLO</button>' +
      '  </div>' +
      '</div>';
    var solo = el('lknet-result-solo');
    if (solo) solo.addEventListener('click', function () { V.endMatch(); });
    var rematch = el('lknet-result-rematch');
    if (rematch) rematch.addEventListener('click', function () {
      send({ t: 'rematch' });
      rematch.textContent = 'WAITING…';
      rematch.disabled = true;
    });
  }

  // ---- keyboard: P/Esc route through the DO (lobby = cancel, over = Enter rematch) ----
  function onKey(e) {
    var lobby = el('lknet-lobby');
    if (!V.active && lobby && lobby.style.display !== 'none') {
      if (e.code === 'Escape' || e.code === 'KeyP') { e.preventDefault(); V.endMatch(); return true; }
      return false;
    }
    if (V.resultShown) {
      if (e.code === 'Enter') {
        e.preventDefault();
        var rb = el('lknet-result-rematch');
        if (rb && !rb.disabled) rb.click();
        return true;
      }
      return false;
    }
    if (!V.active) return false;
    if (e.code === 'KeyP' || e.code === 'Escape') {
      e.preventDefault();
      if (V.paused) send({ t: 'resume' }); else send({ t: 'pause' });
      return true;
    }
    return false;
  }

  // ---- per-frame: keepalive + HUD render (throttled) ----
  var _lastHud = 0;
  function onFrame() {
    var now = Date.now();
    if (V.ws && V.ws.readyState === 1 && now - V.lastPing > 20000) { V.lastPing = now; send({ t: 'ping' }); }
    if (V.started && now - _lastHud > 250) { _lastHud = now; renderVsHud(); }
  }

  // On-screen pause button: route through the DO, never the local toggle.
  V.togglePause = function () {
    if (!V.active) return false;
    if (V.paused) send({ t: 'resume' }); else send({ t: 'pause' });
    return true;
  };
  V.endMatch = function () {
    V.active = false; V.started = false; V.paused = false;
    V.readySent = false; V.resultShown = false; V.opp = null; V.state = null;
    V.oppAwayUntil = null; _stopAwayCd();
    cancelCountdown();
    if (V._reconT) { clearTimeout(V._reconT); V._reconT = null; }
    sendLeave();
    if (V.ws) { try { V.ws.onclose = null; V.ws.close(); } catch (e) {} V.ws = null; }
    V.room = null; V.code = null; V.ticket = null; V.mySeat = null;
    var rc = el('lknet-result');
    if (rc) rc.remove();
    hideLobby(); hideVsHud();
    // Return to the solo lobby (the cabinet clears G.vs + the opp ball).
    if (window.__lkNetToTitle) window.__lkNetToTitle();
  };
  V.sendChat = function (key, text) { send(text ? { t: 'chat', key: key, text: text } : { t: 'chat', key: key }); };
  // Player names for the cabinet (ball markers, banners): from the DO's
  // welcome (you/opp identity), with the DSDA account as fallback.
  V.names = function () {
    var me = (V.me && V.me.handle) || myHandle();
    var opp = (V.opp && V.opp.handle) || '';
    return { me: me, opp: opp };
  };
  window.addEventListener('pagehide', function (e) {
    // Only on a real close (not bfcache / backgrounded): a persisted pagehide
    // must NOT end the match.
    if (V.room && !e.persisted) sendLeave();
  });

  // Auto-join from ?vs=CODE (a bare ?vs=1 just enables the button).
  (function () {
    var code = (q.get('vs') || '').toUpperCase().trim();
    if (/^[A-Z0-9]{4}$/.test(code) && V.enabled) {
      // Defer until the cabinet + DSDA are up.
      setTimeout(function () { V.openLobby(); }, 600);
    }
  })();
})();
