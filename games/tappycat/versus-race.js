/*
 * TappyCat VERSUS — race kind (client lib).
 *
 * A "race" is a same-seed run: the DO seeds both seats with one u32, each seat
 * runs its own deterministic TappySim from that seed, scores tick across the
 * WS, and the DO applies the result rule (best score / time cap). This lib is
 * the client half; the DO half (GAME_RULES.tappycat + the score/over _handle
 * cases + finish rule) lives in dsda-board/src/versus.js and is NOT deployed
 * yet — see plans/2026-12-13_tappycat-race-kind.md.
 *
 * Protocol (race):
 *   client -> DO : {t:'ready'} · {t:'score',score} · {t:'over',score}
 *                  · {t:'pause'} · {t:'chat',...}
 *   DO   -> client: {t:'room'} · {t:'start',seed} · {t:'opp'} · {t:'lobby'}
 *                  · {t:'score',seat,score} · {t:'opp_over',seat,score}
 *                  · {t:'opp_join'} · {t:'paused'}/{t:'resumed'}
 *                  · {t:'opp_away'}/{t:'opp_back'} · {t:'result',winner,reason}
 *                  · {t:'rematch_offer'} · {t:'chat'} · {t:'pong'}
 *
 * Exposes window.__tcVs (the interface index.html hooks call):
 *   openLobby(), startMatch(seed), endMatch(), onSimOver(), onFrame(), onKey(e)
 *   active (bool), mySeat ('A'|'B')
 *
 * The client NEVER generates its own seed in a match — it waits for the DO's
 * {t:'start',seed}. index.html reads window.__tcVsOn / window.__tcVsSeed to
 * init the sim from the DO seed.
 */
(function () {
  'use strict';
  var V = { ws: null, base: '', apiBase: '', room: null, code: null, ticket: null,
    mySeat: null, myId: null, opp: null, active: false, started: false, readySent: false,
    oppReady: false, overSent: false, lastTickSent: 0, lastSentScore: -1, lastPing: 0, _reconT: null,
    oppScore: 0, oppOver: false, paused: false, resultShown: false, oppAwayUntil: null, _awayCdT: null };
  window.__tcVs = V;
  window.__tcVsOn = false;    // index.html startGame reads this to use the DO seed
  window.__tcVsSeed = null;   // the DO-generated seed

  // The race kind is LIVE on the Worker (GAME_RULES.tappycat + score/over
  // _handle + finish rule deployed). RACE_LIVE true shows the VERSUS button
  // without ?vs=1. (?vs=1 still works for dev/staging.)
  var RACE_LIVE = true;
  V.enabled = RACE_LIVE || /[?&]vs=1/.test(location.search);

  var q = new URLSearchParams(location.search);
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
          /^dsda-board-staging\.[a-z0-9-]+\.workers\.dev$/.test(_apiHost) /* staging Worker; account subdomain kept out of public code */;
      } catch (e) { _apiOk = false; }
    }
    if (!_apiOk) V.apiBase = '';
  }
  V.base = V.apiBase + '/api/versus';

  function tok() {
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
  function simScore() {
    try { return (window.__tl && window.__tl.sim) ? (window.__tl.sim().score | 0) : 0; }
    catch (e) { return 0; }
  }
  function send(o) { if (V.ws && V.ws.readyState === 1) V.ws.send(JSON.stringify(o)); }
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
      var a = (window.DSDA && window.DSDA.account && window.DSDA.account.getAccount)
        ? window.DSDA.account.getAccount() : null;
      return (a && (a.handle || a.name)) || '';
    } catch (e) { return ''; }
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
    ws.onopen = function () { if (V.ws !== ws) return; V.lastPing = Date.now(); V._reconT = null; };
    ws.onmessage = function (ev) { if (V.ws !== ws) return; var m; try { m = JSON.parse(ev.data); } catch (e) { return; } onMsg(m); };
    ws.onclose = function (ev) { if (V.ws !== ws) return; onSocketClose(ev); };
    ws.onerror = function () {
      // CAN'T CONNECT: the socket failed to open (proxy down, wrong URL,
      // network error). Show a toast instead of failing silently in the lobby.
      if (V.ws !== ws) return;
      toast("CAN'T CONNECT TO VERSUS", 3000);
    };
  }
  function onSocketClose(ev) {
    if (!V.active) return;
    // Live match: attempt one reconnect (the DO keeps room state + seed).
    V._reconT = setTimeout(function () { if (V.active) connect(); }, 1200);
  }

  function onMsg(m) {
    switch (m.t) {
      case 'room': onRoom(m); break;
      case 'start': onStart(m); break;
      case 'opp': onOpp(m); break;
      case 'score': onScore(m); break;
      case 'opp_over': onOppOver(m); break;
      case 'paused': onPaused(m); break;
      case 'resumed': onResumed(m); break;
      // item 10: toast the silent rejects (no pauses left; non-pauser < 2 min).
      case 'pause_reject':
        toast(m.reason === 'no_pauses' ? 'NO PAUSES LEFT' : 'CAN\'T PAUSE');
        break;
      case 'resume_reject':
        toast(m.reason === 'away' ? 'WAITING FOR OPPONENT' :
              m.reason === 'too_soon' ? 'TOO SOON · WAIT FOR 2 MIN' : 'CAN\'T RESUME');
        break;
      // Drop without a clean leave (tab killed / signal lost): the DO keeps
      // the grace rule, but the stayer sees it at once — the chip counts down
      // "DISCONNECTED · M:SS" and returns to the score on reconnect.
      case 'opp_away':
        V.oppAwayUntil = Date.now() + (m.grace || 120) * 1000;
        _startAwayCd();
        renderOppHud();
        break;
      // item 11: after a real away the room stays paused — the opponent needs
      // to tap resume.
      case 'opp_back':
        V.oppAwayUntil = null;
        _stopAwayCd();
        renderOppHud();
        toast('OPPONENT BACK · TAP RESUME');
        break;
      // item 6: opponent left (SOLO/Esc/tab close) — tell the other seat.
      // Result card: disable REMATCH (the DO won't restart a one-seat room).
      // Lobby: turn the opp seat back to EMPTY SEAT / WAITING… + reset READY.
      case 'opp_left':
        V.opp = null; V.oppReady = false;
        if (V.resultShown) {
          toast('OPPONENT LEFT');
          { var rb = el('tcvs-result-race'); if (rb) { rb.textContent = 'OPPONENT LEFT'; rb.disabled = true; } }
        } else if (V.code && !V.started) {
          // In the lobby: the opp left.
          if (V.mySeat === 'B') {
            // I'm the guest — the HOST left, which CLOSES the room (the DO
            // deleteAll's it). READY does nothing now; go back to create/join.
            toast('HOST CLOSED THE ROOM');
            if (V._reconT) { clearTimeout(V._reconT); V._reconT = null; }
            if (V.ws) { try { V.ws.onclose = null; V.ws.close(); } catch (e) {} V.ws = null; }
            V.room = null; V.code = null; V.ticket = null; V.mySeat = null;
            V.readySent = false;
            renderLobby(); // back to create/join
          } else {
            // I'm the host — the guest left, the seat is freed (a new guest can
            // join). Reset my READY.
            V.readySent = false;
            renderLobby();
            toast('OPPONENT LEFT');
          }
        } else {
          toast('OPPONENT LEFT');
        }
        break;
      case 'opp_join': onOppJoin(m); break;
      case 'lobby': onLobby(m); break;
      case 'result': onResult(m); break;
      case 'rematch_offer': onRematchOffer(m); break;
      case 'chat': onChat(m); break;
      case 'pong': V.lastPing = Date.now(); break;
    }
  }

  function onRoom(m) {
    V.room = V.room || m.room; V.code = m.code || V.code;
    // item 2: V.mySeat comes from the welcome's m.seat — the DO's authoritative
    // letter (a host who reloads + rejoins by code is seat A, not B). V.myId is
    // the account id (m.you.id) — used to compare the live result's winner.id.
    if (m.seat) V.mySeat = m.seat;
    if (m.you && m.you.id) V.myId = m.you.id;
    V.opp = m.opp || V.opp;
    // A finished room on reconnect: show the result and stop.
    if (m.over) { V.active = false; V.started = false; onResult({ winner: m.over.winner, reason: m.over.reason }); return; }
    // item 2: this seat was marked over by grace (we were away too long). Stop
    // ticking + show "DROPPED · WAITING FOR RESULT" (the DO will send the
    // result when the match finishes).
    if (m.youOver) {
      V.overSent = true; // stop sending score ticks
      toast('DROPPED · WAITING FOR RESULT', 4000);
    }
    // Mid-match reconnect (phase playing/paused): the DO keeps the room + seed.
    if (m.phase === 'playing' || m.phase === 'paused') {
      V.active = true;
      if (m.phase === 'paused') { V.paused = true; onPaused({}); }
      // item 5: if we're paused locally but the DO is playing (we missed the
      // resume during a socket drop), clear the pause.
      if (m.phase === 'playing' && V.paused) { V.paused = false; onResumed({}); }
      // Keep the live sim; resync the opponent HUD. (No snap in a race — the
      // opponent score is re-sent as a tick.)
      return;
    }
    // Lobby phase: seated, waiting for both ready. Resend ready only here (the
    // DO may have lost it during a socket drop) — never mid-match.
    renderLobby();
    if (V.readySent && !V.started) send({ t: 'ready' });
  }
  function onOppJoin(m) { V.opp = m.opp || V.opp; renderLobby(); toast('OPPONENT JOINED · READY?'); }
  function onLobby(m) {
    V.opp = m.opp || V.opp;
    if (m.ready) { V.readySent = !!m.ready.you; V.oppReady = !!m.ready.opp; }
    renderLobby();
  }
  function onOpp(m) { V.opp = m.opp || V.opp; }

  // start = match start OR rematch (new seed). DO-generated; client never seeds.
  function onStart(m) {
    // item 6: 3-2-1-GO countdown over the playfield (with tick sounds) before
    // the sim starts. On a rematch the lobby is already hidden.
    showCountdown(function () { startMatch(m.seed, false); });
  }
  var _cdT = null;
  function cancelCountdown() {
    // item 5: stop a running 3-2-1-GO (clear the timer + remove the overlay)
    // so a leave/result during the countdown doesn't start a sim in a
    // finished room.
    if (_cdT) { clearTimeout(_cdT); _cdT = null; }
    var cd = el('tcvs-cd'); if (cd) cd.remove();
  }
  function showCountdown(cb) {
    // Remove any existing countdown
    cancelCountdown();
    var cd = document.createElement('div');
    cd.id = 'tcvs-cd';
    cd.className = 'tcvs-cd';
    cd.innerHTML = '<div class="tcvs-cd-num" id="tcvs-cd-num">3</div>';
    document.body.appendChild(cd);
    var num = el('tcvs-cd-num');
    var seq = ['3', '2', '1', 'GO'];
    var i = 0;
    function step() {
      if (i >= seq.length) {
        // GO has shown — remove the overlay + start the sim.
        if (cd.parentNode) cd.remove();
        _cdT = null;
        cb();
        return;
      }
      num.textContent = seq[i];
      num.className = 'tcvs-cd-num' + (seq[i] === 'GO' ? ' go' : '');
      if (seq[i] === 'GO') goSound(); else tickSound();
      i++;
      _cdT = setTimeout(step, seq[i - 1] === 'GO' ? 700 : 800);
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
  function tickSound() { _beep(660, 0.12, 0.18); }
  function goSound() { _beep(990, 0.28, 0.22); }
  // item 8: create/resume the AudioContext on a USER TAP (CREATE/JOIN/READY) —
  // a context made on a socket message (no tap) stays suspended on phones and
  // the countdown beeps are silent.
  function warmAudio() { _ac(); }
  function startMatch(seed, resync) {
    ggOff();
    V.active = true; V.started = true; V.overSent = false; V.resultShown = false;
    V.oppScore = 0; V.oppOver = false; V.lastSentScore = -1;
    V.paused = false; // item 5: reset pause state (a match can start while paused)
    V.oppAwayUntil = null; _stopAwayCd(); // fresh match: no disconnect chip
    window.__tcVsOn = true; window.__tcVsSeed = seed >>> 0;
    hideLobby(); showOppHud();
    // Remove the result card (rematch: the DO sent a fresh {t:'start'} — the
    // card is covering the screen and needs to go).
    var rc = el('tcvs-result');
    if (rc) rc.remove();
    // Start the run recorder so onSimOver() has a non-empty log to send with
    // `over` — a race has NO challenge provider, so __dsdaStartRunLog never
    // fired on its own and the game-over log was always empty. Stop any stale
    // recording first (rematch) so TappySim.step isn't double-wrapped.
    try { if (window.__dsdaGetRunLog) window.__dsdaGetRunLog(); } catch (e) {}
    try { if (window.__dsdaStartRunLog) window.__dsdaStartRunLog(); } catch (e) {}
    // Re-init the sim with the DO seed via the index.html hook.
    if (window.__tcVsStart) window.__tcVsStart();
    if (!resync) toast('MATCH START · SEED ' + String(seed >>> 0).slice(0, 8), 2200);
  }

  // ---- race: score tick + game over ----
  function onFrame() {
    var now = Date.now();
    // keepalive ping ~ every 20 s — whenever the socket is open (lobby AND
    // mid-match), so an idle lobby seat doesn't get reaped.
    if (V.ws && V.ws.readyState === 1 && now - V.lastPing > 20000) { V.lastPing = now; send({ t: 'ping' }); }
    if (!V.started || V.overSent) return;
    var sc = simScore();
    // item 9: client tick throttle = 100 ms (was 150, matching the DO's
    // throttle — jitter dropped ticks, so the chip lagged + the clinch waited
    // for the next point). 100 ms keeps the chip live.
    if (sc !== V.lastSentScore && now - V.lastTickSent >= 100) {
      send({ t: 'score', score: sc });
      V.lastSentScore = sc; V.lastTickSent = now;
      renderOppHud(); // update the chip color (green ahead / red behind)
    }
  }
  function onSimOver() {
    if (!V.active || V.overSent) return;
    V.overSent = true;
    // Send the run log alongside the final score: the recorder already exists,
    // so the DO can store the log beside the result. V1 results stay friendly
    // (client-trusted); replayd verification turns on before anything rides on
    // a race result.
    var log = null;
    try { if (window.__dsdaGetRunLog) log = window.__dsdaGetRunLog(); } catch (e) {}
    send({ t: 'over', score: simScore(), log: log });
    // DO drives the result screen — do NOT show a local "you win/lose" here.
  }

  function onScore(m) {
    // The DO relays only the opponent's ticks; ignore any of our own (by seat).
    if (m.seat && V.mySeat && m.seat === V.mySeat) return;
    V.oppScore = (m.score | 0);
    renderOppHud();
  }
  function onOppOver(m) { V.oppOver = true; V.oppScore = (m.score | 0); renderOppHud(); }

  function onPaused(m) { V.paused = true; if (window.__tcVsPause) window.__tcVsPause(); }
  function onResumed(m) { V.paused = false; if (window.__tcVsResume) window.__tcVsResume(); }

  function onResult(m) {
    V.active = false; V.started = false; V.resultShown = true;
    V.paused = false; // item 5: reset pause state (a match can end while paused)
    cancelCountdown(); // item 5: a result during the 3-2-1-GO cancels it
    // Clear the match seed so a solo PLAY after the match uses a fresh random
    // seed (not the known match seed posting to TOP CATS). resultShown also
    // tells gameOver() to skip the local over panel + the TOP CATS post for a
    // clinch/time result (the winner's sim is still finishing — its death
    // must not post the race-seed run as a solo run).
    window.__tcVsOn = false; window.__tcVsSeed = null;
    // item 8: stop the run recorder. Clinch/time results never ran
    // onSimOver, so the recorder would keep wrapping TappySim.step into
    // later solo games.
    try { if (window.__dsdaGetRunLog) window.__dsdaGetRunLog(); } catch (e) {}
    hideOppHud();
    // item 1: the live result's winner is a seat object {id, handle, avatar}
    // (compare the account id to V.myId); the finished-room reconnect passes
    // st.over.winner, a seat LETTER (compare to V.mySeat). null = a draw.
    var iWon = false, theyWon = false;
    if (m.winner && typeof m.winner === 'object' && m.winner.id) {
      iWon = m.winner.id === V.myId; theyWon = !iWon;
    } else if (typeof m.winner === 'string' && m.winner) {
      iWon = m.winner === V.mySeat; theyWon = !iWon;
    }
    // item 4: final scores from the DO's result frame (authoritative — the
    // client's lastSentScore can lag the final by a point, 150 ms throttle).
    var myScore = (typeof m.you === 'number') ? m.you : V.lastSentScore;
    var oppScore = (typeof m.opp === 'number') ? m.opp : V.oppScore;
    showResultCard(iWon, theyWon, m.winner, m.reason, myScore, oppScore,
      V.opp && V.opp.handle ? V.opp.handle : 'OPP');
    if (window.__tcVsOnResult) window.__tcVsOnResult(m);
  }
  function onRematchOffer(m) {
    // The opponent tapped REMATCH first — the DO sent us a rematch_offer.
    // The REMATCH button is already on the result card; tap it to confirm.
    toast('OPPONENT WANTS A REMATCH · TAP REMATCH', 3000);
    var btn = el('tcvs-result-race');
    if (btn && btn.disabled) { btn.textContent = 'REMATCH'; btn.disabled = false; }
  }
  function onChat(m) { if (window.__tcVsOnChat) window.__tcVsOnChat(m); }

  // ---- lobby (create / join / ready) ----
  V.openLobby = function () {
    if (!V.enabled) { toast('VERSUS RACE COMING SOON'); return; }
    if (!tok()) { toast('SIGN IN FIRST (DSDA ACCOUNT)'); if (window.DSDA && window.DSDA.account && window.DSDA.account.login) window.DSDA.account.login(); return; }
    ensureLobbyDom();
    showLobby();
    setLobbyStatus('CREATE A ROOM OR JOIN');
    // item 3: share link (?vs=1&room=MXY8) auto-fills the code + joins.
    // Accept ONLY 4 letters/digits (uppercase); reject anything else before
    // it touches the DOM or the join call.
    var q = new URLSearchParams(location.search);
    var room = (q.get('room') || '').toUpperCase().trim();
    if (/^[A-Z0-9]{4}$/.test(room) && !V.code) {
      var ci = el('tcvs-code');
      if (ci) { ci.value = room; el('tcvs-join').disabled = false; }
      setLobbyStatus('JOINING ' + room + '…');
      setTimeout(function () { if (!V.code) joinRoom(); }, 400);
    }
  };
  async function createRoom() {
    setLobbyStatus('CREATING…');
    try {
      var j = await rest('/room', { game: 'tappycat' });
      V.room = j.room; V.code = j.code; V.ticket = j.ticket; V.mySeat = 'A';
      connect();
      setLobbyStatus('ROOM ' + j.code + ' · SHARE THE CODE');
    } catch (e) { setLobbyStatus('CREATE FAILED: ' + e.message); }
  }
  async function joinRoom() {
    var code = (el('tcvs-code') && el('tcvs-code').value || '').trim().toUpperCase();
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
    // item 1b: only ready up if the socket is open + the welcome landed —
    // otherwise send() drops the frame and the UI shows a READY the DO didn't
    // take (the two-tap flicker).
    if (!V.mySeat || !V.ws || V.ws.readyState !== 1) { setLobbyStatus('CONNECTING…'); return; }
    V.readySent = true; send({ t: 'ready' }); setLobbyStatus('READY · WAITING FOR OPPONENT');
  }

  // ---- HUD / DOM ----
  function ensureLobbyDom() {
    if (el('tcvs-lobby')) return;
    var d = document.createElement('div');
    d.id = 'tcvs-lobby';
    d.style.cssText = 'position:fixed;inset:0;z-index:9000;display:none;align-items:center;justify-content:center;background:rgba(3,4,8,.82);backdrop-filter:blur(4px);font-family:inherit;padding:16px;box-sizing:border-box;';
    // Cat sprite SVG (tabby face, neon cyan glow — same as the title screen)
    var catSvg = '<svg width="44" height="44" viewBox="0 0 100 100" style="filter:drop-shadow(0 0 7px #5ad1ff);flex-shrink:0;" aria-hidden="true">' +
      '<polygon points="22,42 30,12 46,36" fill="#d98a34"/><polygon points="78,42 70,12 54,36" fill="#d98a34"/>' +
      '<polygon points="27,37 33,20 43,34" fill="#e2808c"/><polygon points="73,37 67,20 57,34" fill="#e2808c"/>' +
      '<circle cx="50" cy="58" r="34" fill="#d98a34"/>' +
      '<circle cx="38" cy="52" r="8" fill="#070707"/><circle cx="62" cy="52" r="8" fill="#070707"/>' +
      '<circle cx="38" cy="52" r="5" fill="#b6c22a"/><circle cx="62" cy="52" r="5" fill="#b6c22a"/>' +
      '<ellipse cx="38" cy="52" rx="2" ry="4.5" fill="#070707"/><ellipse cx="62" cy="52" rx="2" ry="4.5" fill="#070707"/>' +
      '<polygon points="50,60 45,67 55,67" fill="#e2808c"/>' +
      '<path d="M50,67 Q46,74 41,70 M50,67 Q54,74 59,70" stroke="#8a4513" stroke-width="1.5" fill="none"/>' +
      '<line x1="32" y1="66" x2="12" y2="62" stroke="#f6f6f6" stroke-width="1"/>' +
      '<line x1="32" y1="70" x2="12" y2="72" stroke="#f6f6f6" stroke-width="1"/>' +
      '<line x1="68" y1="66" x2="88" y2="62" stroke="#f6f6f6" stroke-width="1"/>' +
      '<line x1="68" y1="70" x2="88" y2="72" stroke="#f6f6f6" stroke-width="1"/>' +
      '</svg>';
    d.innerHTML =
      '<div style="width:min(94vw,440px);max-height:calc(100vh - 24px);overflow-y:auto;background:#0b0e16;border:1px solid #2a3346;border-radius:16px;padding:18px 16px;color:#e8edf5;box-shadow:0 20px 60px rgba(0,0,0,.6);box-sizing:border-box;">' +
      // Header: cat sprite + title (neon cyan glow)
      '  <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px;">' +
      '    ' + catSvg +
      '    <div style="font-size:14px;letter-spacing:.2em;color:#5ad1ff;font-weight:700;text-shadow:0 0 12px rgba(90,209,255,.7);white-space:nowrap;">TAPPYCAT · RACE</div>' +
      '  </div>' +
      '  <div style="font-size:11px;color:#8b96a8;margin-bottom:14px;">Same seed. Best score wins.</div>' +
      // Two seat cards (YOU + OPP)
      '  <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">' +
      '    <div id="tcvs-seat-a" class="tcvs-seat"></div>' +
      '    <div id="tcvs-seat-b" class="tcvs-seat"></div>' +
      '  </div>' +
      // Room code box (hidden until a room exists)
      '  <div id="tcvs-roombox" style="display:none;margin-bottom:14px;background:#05070c;border:1px solid #2a3346;border-radius:12px;padding:14px 12px;text-align:center;">' +
      '    <div style="font-size:9px;color:#8b96a8;letter-spacing:.2em;margin-bottom:8px;font-family:\'Press Start 2P\',monospace;">ROOM CODE</div>' +
      '    <div id="tcvs-roomcode" style="font-family:\'Press Start 2P\',monospace;font-size:42px;letter-spacing:.3em;color:#5ad1ff;text-shadow:0 0 16px rgba(90,209,255,.6);margin-bottom:14px;line-height:1;padding-left:.3em;"></div>' +
      '    <div style="display:flex;gap:10px;justify-content:center;">' +
      '      <button id="tcvs-copy" class="btn secondary" style="margin:0;padding:11px 18px;font-size:11px;min-height:44px;">COPY</button>' +
      '      <button id="tcvs-share" class="btn secondary" style="margin:0;padding:11px 18px;font-size:11px;min-height:44px;">SHARE</button>' +
      '    </div>' +
      '  </div>' +
      // Create/Join (hidden once a room exists)
      '  <div id="tcvs-createjoin">' +
      '    <button id="tcvs-create" class="btn" style="width:100%;margin:0 0 12px 0;min-height:48px;">CREATE ROOM</button>' +
      '    <div style="display:flex;gap:10px;">' +
      '      <input id="tcvs-code" maxlength="4" placeholder="CODE" style="flex:1;min-width:0;background:#05070c;border:1px solid #2a3346;border-radius:10px;padding:12px 14px;color:#e8edf5;font-family:\'Press Start 2P\',monospace;font-size:14px;letter-spacing:.25em;text-transform:uppercase;outline:none;box-sizing:border-box;min-height:48px;">' +
      '      <button id="tcvs-join" class="btn" style="margin:0;padding:12px 22px;font-size:13px;min-width:92px;min-height:48px;" disabled>JOIN</button>' +
      '    </div>' +
      '  </div>' +
      // READY (pulses until pressed, then "READY ✓" + dims)
      '  <button id="tcvs-ready" class="btn pulse" style="width:100%;margin:14px 0 0 0;min-height:48px;" disabled>READY</button>' +
      // Status line
      '  <div id="tcvs-status" style="margin-top:12px;font-size:10px;color:#8b96a8;letter-spacing:.08em;text-align:center;min-height:16px;font-family:\'Press Start 2P\',monospace;line-height:1.6;"></div>' +
      '</div>';
    document.body.appendChild(d);
    // CSS for the seat cards + animations (scoped to #tcvs-lobby)
    var style = document.createElement('style');
    style.textContent =
      '#tcvs-lobby .tcvs-seat{display:flex;align-items:center;gap:12px;background:#05070c;border:1px solid #2a3346;border-radius:12px;padding:10px 14px;min-height:56px;box-sizing:border-box;}' +
      '#tcvs-lobby .tcvs-seat.ready{border-color:#39e07a;box-shadow:0 0 12px rgba(57,224,122,.35);}' +
      '#tcvs-lobby .tcvs-seat-avatar{width:38px;height:38px;border-radius:50%;background:#1a2233;display:flex;align-items:center;justify-content:center;font-size:19px;flex-shrink:0;overflow:hidden;}' +
      // Themed scrollbar (no stock light-grey bar)
      '#tcvs-lobby ::-webkit-scrollbar{width:6px;}' +
      '#tcvs-lobby ::-webkit-scrollbar-track{background:#05070c;border-radius:3px;}' +
      '#tcvs-lobby ::-webkit-scrollbar-thumb{background:#2a3346;border-radius:3px;}' +
      '#tcvs-lobby ::-webkit-scrollbar-thumb:hover{background:#3a4560;}' +
      '#tcvs-lobby .tcvs-seat-info{flex:1;min-width:0;}' +
      '#tcvs-lobby .tcvs-seat-handle{font-size:12px;font-weight:700;color:#e8edf5;letter-spacing:.05em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '#tcvs-lobby .tcvs-seat-status{font-size:9px;color:#8b96a8;letter-spacing:.08em;margin-top:5px;font-family:\'Press Start 2P\',monospace;}' +
      '#tcvs-lobby .tcvs-seat.ready .tcvs-seat-status{color:#39e07a;}' +
      '#tcvs-lobby .tcvs-seat.waiting .tcvs-seat-status{animation:tcvsSeatPulse 1.6s ease-in-out infinite;}' +
      '@keyframes tcvsSeatPulse{0%,100%{opacity:.45}50%{opacity:1}}' +
      '#tcvs-lobby #tcvs-code:focus{border-color:#5ad1ff;box-shadow:0 0 12px rgba(90,209,255,.4);}' +
      '#tcvs-lobby #tcvs-ready:disabled{opacity:.55;cursor:default;animation:none;}' +
      // item 5: the countdown overlay is appended to BODY (not #tcvs-lobby),
      // so these rules must be UNSCOPED (a #tcvs-lobby prefix would not match).
      '.tcvs-cd{position:fixed;inset:0;z-index:9500;display:flex;flex-direction:column;align-items:center;justify-content:center;background:rgba(3,4,8,.5);font-family:\'Press Start 2P\',monospace;pointer-events:none;}' +
      '.tcvs-cd-num{font-size:92px;color:#5ad1ff;text-shadow:0 0 34px rgba(90,209,255,.85);line-height:1;}' +
      '.tcvs-cd-num.go{color:#39e07a;text-shadow:0 0 34px rgba(57,224,122,.9);}' +
      // Landscape (Claw): keep the panel compact + no wrap
      '@media (orientation:landscape) and (max-height:520px){' +
      '  #tcvs-lobby .tcvs-seat{min-height:52px;padding:8px 12px;}' +
      '  #tcvs-lobby .tcvs-seat-avatar{width:34px;height:34px;font-size:17px;}' +
      '  #tcvs-lobby #tcvs-roomcode{font-size:34px;}' +
      '}';
    document.head.appendChild(style);
    // Wire up the buttons + the code input. item 8: warmAudio() on each tap so
    // the AudioContext is created/resumed on a user gesture (the countdown
    // beeps fire later, on a socket message, with no tap).
    el('tcvs-create').onclick = function () { warmAudio(); createRoom(); };
    el('tcvs-join').onclick = function () { warmAudio(); joinRoom(); };
    el('tcvs-ready').onclick = function () { warmAudio(); sendReady(); };
    el('tcvs-copy').onclick = copyCode;
    el('tcvs-share').onclick = shareCode;
    el('tcvs-code').addEventListener('input', function () {
      this.value = this.value.toUpperCase(); // auto-uppercase
      el('tcvs-join').disabled = this.value.trim().length !== 4; // enable at 4 chars
    });
    renderLobby();
  }
  function showLobby() { ensureLobbyDom(); el('tcvs-lobby').style.display = 'flex'; }
  function hideLobby() { var l = el('tcvs-lobby'); if (l) l.style.display = 'none'; }
  function setLobbyStatus(t) { var s = el('tcvs-status'); if (s) s.textContent = t; }
  function renderLobby() {
    var l = el('tcvs-lobby'); if (!l) return;
    // Seat cards (YOU + OPP)
    var myHandle = 'YOU';
    try { myHandle = (window.DSDA && window.DSDA.member && window.DSDA.member()) || 'YOU'; } catch (e) {}
    var myAvatar = null;
    try { var acc = (window.DSDA && window.DSDA.account && window.DSDA.account.getAccount) ? (window.DSDA.account.getAccount() || {}) : {}; myAvatar = acc.avatar || null; } catch (e) {}
    var seatA = el('tcvs-seat-a'), seatB = el('tcvs-seat-b');
    // Seat A = the room creator. If I'm A, my card is A; else A is the opp.
    var iAmA = V.mySeat === 'A';
    var oppHandle = V.opp && V.opp.handle ? V.opp.handle : 'WAITING…';
    var oppAvatar = V.opp && V.opp.avatar;
    var oppId = V.opp && V.opp.id;
    if (seatA) seatA.innerHTML = iAmA
      ? seatCard(myHandle, myAvatar, V.myId, true, V.readySent)
      : seatCard(oppHandle, oppAvatar, oppId, false, V.oppReady);
    if (seatB) seatB.innerHTML = iAmA
      ? seatCard(oppHandle, oppAvatar, oppId, false, V.oppReady)
      : seatCard(myHandle, myAvatar, V.myId, true, V.readySent);
    // Room code box vs create/join
    var roombox = el('tcvs-roombox'), createjoin = el('tcvs-createjoin');
    if (V.code) {
      roombox.style.display = 'block';
      createjoin.style.display = 'none';
      var rc = el('tcvs-roomcode'); if (rc) rc.textContent = V.code;
    } else {
      roombox.style.display = 'none';
      createjoin.style.display = 'block';
    }
    // READY button (pulses until pressed, then "READY ✓" + dims).
    // item 1b: disabled until the socket is open (readyState 1) AND the welcome
    // has landed (V.mySeat set) — send() drops silently while readyState !== 1,
    // so an early tap would set readySent with no frame reaching the DO.
    var ready = el('tcvs-ready');
    if (ready) {
      ready.disabled = !(V.code && V.mySeat && V.ws && V.ws.readyState === 1);
      if (V.readySent) {
        ready.textContent = 'READY ✓';
        ready.classList.remove('pulse');
        ready.style.opacity = '0.6';
      } else {
        ready.textContent = 'READY';
        ready.classList.add('pulse');
        ready.style.opacity = '';
      }
    }
    // Status line (in words)
    if (!V.code) setLobbyStatus('CREATE A ROOM OR JOIN');
    else if (V.readySent && V.oppReady) setLobbyStatus('BOTH READY');
    else if (V.readySent) setLobbyStatus('WAITING FOR ' + (V.opp && V.opp.handle ? V.opp.handle : 'OPPONENT'));
    else if (V.opp && V.opp.handle) setLobbyStatus('OPPONENT IN · HIT READY');
    else setLobbyStatus('SHARE THE CODE');
  }
  // item 6: account avatars are 'p:<preset>' (emoji) or 'img:<version>' (a URL
  // under /api/account/avatar/<id>?v=<v>) — NOT a bare URL. Map them; else emoji.
  var TC_PRESETS = { frog: '🐸', dragon: '🐉', cat: '🐱', beaver: '🦫', elf: '🧝', bomb: '💣', ghost: '👻', robot: '🤖',
    fox: '🦊', alien: '👽', wrench: '🔧', star: '🌟', coin: '🪙', map: '🗺️', joystick: '🕹️', crown: '👑', runner: '🏃',
    hundred: '💯', diver: '🤿', fire: '🔥', comet: '☄️' };
  function avatarHtml(avatar, pid, isMe, waiting) {
    var a = (avatar && typeof avatar === 'string') ? avatar : '';
    if (a.indexOf('p:') === 0 && TC_PRESETS[a.slice(2)]) return TC_PRESETS[a.slice(2)];
    if (a.indexOf('img:') === 0 && pid) {
      var src = V.apiBase + '/api/account/avatar/' + encodeURIComponent(pid) + '?v=' + encodeURIComponent(a.slice(4));
      return '<img src="' + src.replace(/"/g, '&quot;') + '" style="width:100%;height:100%;object-fit:cover;" alt="">';
    }
    return isMe ? '🐱' : (waiting ? '·' : '👤');
  }
  function seatCard(handle, avatar, pid, isMe, isReady) {
    var waiting = !handle || handle === 'WAITING…';
    var av = avatarHtml(avatar, pid, isMe, waiting);
    var nameLine = waiting ? 'EMPTY SEAT' : (handle || '???');
    var status = isReady ? 'READY ✓' : (waiting ? 'WAITING…' : 'NOT READY');
    var cls = isReady ? 'tcvs-seat ready' : (waiting ? 'tcvs-seat waiting' : 'tcvs-seat');
    return '<div class="' + cls + '">' +
      '<div class="tcvs-seat-avatar">' + av + '</div>' +
      '<div class="tcvs-seat-info">' +
      '  <div class="tcvs-seat-handle">' + nameLine + (isMe ? ' (YOU)' : '') + '</div>' +
      '  <div class="tcvs-seat-status">' + status + '</div>' +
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
    var link = location.origin + location.pathname + '?vs=1&room=' + V.code;
    if (navigator.share) {
      navigator.share({ title: 'TappyCat RACE', text: 'Join my TappyCat race: ' + V.code, url: link }).catch(function () {});
    } else {
      copyCode(); toast('LINK: ' + link);
    }
  }

  function showOppHud() {
    if (el('tcvs-hud')) return;
    var h = document.createElement('div');
    h.id = 'tcvs-hud';
    // Bottom-right chip: clear of the pause button (which is at
    // bottom: calc(20px + safe-area); right: 16px). Safe-area aware.
    h.style.cssText = 'position:fixed;bottom:calc(72px + env(safe-area-inset-bottom));right:16px;z-index:8000;display:none;background:rgba(8,10,16,.78);border:1px solid #2a3346;border-radius:10px;padding:7px 12px;color:#e8edf5;font-size:11px;letter-spacing:.05em;pointer-events:none;font-family:\'Press Start 2P\',monospace;max-width:180px;';
    h.innerHTML =
      '<div id="tcvs-opp-handle" style="color:#5ad1ff;font-size:9px;margin-bottom:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></div>' +
      '<div id="tcvs-opp-score" style="font-size:13px;font-weight:800;">0</div>';
    document.body.appendChild(h);
    renderOppHud();
  }
  function hideOppHud() { var h = el('tcvs-hud'); if (h) h.style.display = 'none'; }
  function renderOppHud() {
    var h = el('tcvs-hud'); if (!h) return;
    h.style.display = 'block';
    var hd = el('tcvs-opp-handle');
    if (hd) hd.textContent = V.opp && V.opp.handle ? V.opp.handle : 'OPP';
    var s = el('tcvs-opp-score'); if (!s) return;
    // Disconnect chip: while the opp is away (no clean leave), count down the
    // grace "DISCONNECTED · M:SS" (amber); back to the live score on reconnect.
    if (V.oppAwayUntil) {
      var remain = Math.max(0, V.oppAwayUntil - Date.now());
      var mm = Math.floor(remain / 60000), ss = Math.floor((remain % 60000) / 1000);
      s.textContent = 'DISCONNECTED · ' + mm + ':' + (ss < 10 ? '0' : '') + ss;
      s.style.color = '#ffb020'; // amber (a live problem, not a crash)
      return;
    }
    // Green when ahead, red when behind, neutral when tied.
    var myScore = Math.max(0, V.lastSentScore | 0);
    var oppScore = V.oppScore | 0;
    var col = myScore > oppScore ? '#39e07a' : (myScore < oppScore ? '#ff3d9a' : '#8b96a8');
    s.style.color = col;
    if (V.oppOver) {
      s.textContent = 'CRASHED · ' + oppScore;
      s.style.color = '#8b96a8'; // muted (the match is decided)
    } else {
      s.textContent = String(oppScore);
    }
  }
  function _startAwayCd() {
    _stopAwayCd();
    V._awayCdT = setInterval(function () {
      if (!V.oppAwayUntil) { _stopAwayCd(); return; }
      renderOppHud();
    }, 250);
  }
  function _stopAwayCd() {
    if (V._awayCdT) { clearInterval(V._awayCdT); V._awayCdT = null; }
  }

  function toast(msg, ms) {
    var t = el('tcvs-toast');
    if (!t) {
      t = document.createElement('div'); t.id = 'tcvs-toast';
      t.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:9500;background:rgba(8,10,16,.85);border:1px solid #2a3346;border-radius:999px;padding:8px 16px;color:#e8edf5;font-size:12px;letter-spacing:.1em;opacity:0;transition:opacity .2s;pointer-events:none;';
      document.body.appendChild(t);
    }
    t.textContent = msg; t.style.opacity = '1';
    clearTimeout(t._t);
    t._t = setTimeout(function () { t.style.opacity = '0'; }, ms || 1800);
  }

  function reasonToText(reason, winner) {
    if (!winner) return 'TIED'; // item 3: draw (winner null)
    if (reason === 'time') return "TIME'S UP";
    if (reason === 'left') return 'OPPONENT LEFT';
    if (reason === 'draw') return 'DRAW';
    if (reason === 'score') {
      // item 3: CLINCHED only if the opponent crashed first AND I didn't send
      // my own over (both crashed = HIGHER SCORE). Both clients get opp_over
      // before the result in a both-crashed case, so V.overSent distinguishes.
      if (V.oppOver && !V.overSent) return 'CLINCHED';
      return 'HIGHER SCORE';
    }
    return reason ? reason.toUpperCase() : '';
  }

  function showResultCard(iWon, theyWon, winner, reason, myScore, oppScore, oppHandle) {
    hideLobby();
    // GG tips: capture the opponent NOW. opp_left nulls V.opp, and a tip must
    // still reach them after they tap SOLO or close the tab (they collect it
    // from their player card later).
    var oppSeat = (V.opp && V.opp.id) ? { id: String(V.opp.id), handle: V.opp.handle || '' } : null;
    var c = el('tcvs-result');
    if (!c) {
      c = document.createElement('div'); c.id = 'tcvs-result';
      c.style.cssText = 'position:fixed;inset:0;z-index:9200;display:flex;align-items:center;justify-content:center;background:rgba(3,4,8,.86);backdrop-filter:blur(4px);';
      document.body.appendChild(c);
    }
    var title = iWon ? 'YOU WIN' : (theyWon ? 'YOU LOSE' : 'DRAW');
    var col = iWon ? '#39e07a' : (theyWon ? '#ff3d9a' : '#e8c15a');
    var reasonText = reasonToText(reason, winner);
    // Winner highlighted (green/pink), loser muted, draw both gold.
    var myCol = iWon ? '#39e07a' : (theyWon ? '#5a6578' : '#e8c15a');
    var oppCol = theyWon ? '#ff3d9a' : (iWon ? '#5a6578' : '#e8c15a');
    c.innerHTML =
      '<div style="text-align:center;color:#e8edf5;font-family:\'Press Start 2P\',monospace;">' +
      '  <div style="font-size:28px;font-weight:800;letter-spacing:.06em;color:' + col + ';">' + title + '</div>' +
      '  <div style="margin-top:10px;font-size:10px;color:#8b96a8;letter-spacing:.14em;">' + reasonText + '</div>' +
      '  <div style="margin-top:28px;display:flex;gap:24px;justify-content:center;align-items:center;">' +
      '    <div style="text-align:center;">' +
      '      <div style="font-size:10px;color:' + myCol + ';margin-bottom:10px;">YOU</div>' +
      '      <div style="font-size:22px;font-weight:800;color:' + myCol + ';">' + (myScore || 0) + '</div>' +
      '    </div>' +
      '    <div style="font-size:14px;color:#3a4558;font-weight:800;">VS</div>' +
      '    <div style="text-align:center;">' +
      '      <div style="font-size:10px;color:' + oppCol + ';margin-bottom:10px;">' + (oppHandle || 'OPP') + '</div>' +
      '      <div style="font-size:22px;font-weight:800;color:' + oppCol + ';">' + (oppScore || 0) + '</div>' +
      '    </div>' +
      '  </div>' +
      '  <div id="tcvs-result-gg"></div>' +
      '  <div style="margin-top:32px;display:flex;gap:14px;justify-content:center;flex-wrap:wrap;">' +
      '    <button id="tcvs-result-race" class="btn" style="margin:0;">REMATCH</button>' +
      '    <button id="tcvs-result-solo" class="btn secondary" style="margin:0;">SOLO</button>' +
      '  </div>' +
      '</div>';
    // SOLO: dismiss the result card + close the room (fresh solo PLAY).
    var solo = el('tcvs-result-solo');
    if (solo) solo.addEventListener('click', function () { V.endMatch(); });
    // REMATCH: send {t:'rematch'} to the DO (both players must tap — the DO
    // resets the match with a fresh seed + cap when both have sent it).
    var race = el('tcvs-result-race');
    if (race) race.addEventListener('click', function () {
      // GG tips go away once REMATCH is tapped, so no tip sheet can be open
      // when the DO's {t:'start'} lands and startMatch tears the card down.
      ggRemove();
      send({ t: 'rematch' });
      race.textContent = 'WAITING…';
      race.disabled = true;
    });
    renderGgTips(oppSeat);
  }

  // ---- GG tips on the result card ----
  // Three pills that open the arcade's existing tip sheet (games/arcade-tips.js)
  // with that amount picked. A pill never pays: the sheet's SEND TIP + the
  // wallet do. The row is simply absent when either player can't tip (no
  // explanation text on a fun screen): the opponent has no wallet on file
  // (profile.address, the same rule as the player card's TIP link) or I have
  // no wallet linked (identity_pubkey). No guests: the race needs sign-in.
  var GG_AMOUNTS = [100, 1000, 10000];
  var _ggGen = 0, _ggListener = null;
  function ggOff() {
    _ggGen++; // any profile GET still in flight is now stale
    if (_ggListener) { window.removeEventListener('DSDA:tip-sent', _ggListener); _ggListener = null; }
  }
  function ggRemove() { ggOff(); var b = el('tcvs-result-gg'); if (b) b.innerHTML = ''; }
  function ggFmt(n) { try { return Number(n).toLocaleString('en-US'); } catch (e) { return String(n); } }
  function ggEsc(x) {
    return String(x == null ? '' : x).replace(/[<>&"']/g, function (c) {
      return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ggMe() {
    var a = null;
    try {
      if (window.DSDA && window.DSDA.account && window.DSDA.account.getAccount) a = window.DSDA.account.getAccount();
    } catch (e) { a = null; }
    if (!a) { try { a = JSON.parse(localStorage.getItem('dsda-account') || 'null'); } catch (e) { a = null; } }
    return a;
  }
  function ggIsKey(k) { return typeof k === 'string' && /^0[23][0-9a-fA-F]{64}$/.test(k); }
  function renderGgTips(oppSeat) {
    ggOff();
    var gen = _ggGen;
    var box = el('tcvs-result-gg'); if (!box) return;
    box.innerHTML = '';
    var T = window.DSDA && window.DSDA.tips;
    if (!T || typeof T.open !== 'function' || !oppSeat || !oppSeat.id) return;
    var me = ggMe();
    if (!me || !ggIsKey(me.identity_pubkey)) return;           // I can't tip
    if (me.id != null && String(me.id) === oppSeat.id) return;  // never self
    fetch(V.apiBase + '/api/account/profile/' + encodeURIComponent(oppSeat.id))
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (j) {
        var p = j && j.profile;
        if (gen !== _ggGen || !V.resultShown) return;            // card moved on
        var b = el('tcvs-result-gg');
        if (!b || b !== box || !document.body.contains(b)) return;
        if (!p || String(p.id) !== oppSeat.id || !p.address) return; // they can't receive
        var who = oppSeat.handle || p.handle || 'them';
        b.style.cssText = 'margin-top:26px;';
        b.innerHTML =
          '<div style="font-size:8px;letter-spacing:.16em;color:#8b96a8;margin-bottom:10px;">SAY GG WITH SATS</div>' +
          '<div class="tcvs-gg-row" style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">' +
          GG_AMOUNTS.map(function (n) {
            return '<button type="button" class="tcvs-gg" data-s="' + n + '" style="margin:0;padding:10px;border-radius:999px;' +
              'border:1px solid rgba(255,213,74,.55);background:rgba(255,213,74,.10);color:#ffd54a;' +
              'font:inherit;font-size:10px;line-height:1.2;white-space:nowrap;cursor:pointer;">💸 ' + ggFmt(n) + '</button>';
          }).join('') +
          '</div>';
        Array.prototype.forEach.call(b.querySelectorAll('.tcvs-gg'), function (btn) {
          btn.addEventListener('click', function () {
            T.open({ to_player_id: oppSeat.id, to_handle: who, sats: +btn.getAttribute('data-s'), label: '💸 GG' });
          });
        });
        // arcade-tips fires DSDA:tip-sent once the Worker has the record.
        _ggListener = function (e) {
          var d = (e && e.detail) || {};
          if (d.to !== who || gen !== _ggGen) return;
          var bb = el('tcvs-result-gg'); if (!bb) return;
          bb.innerHTML = '<div style="font-size:9px;letter-spacing:.08em;color:#6cffb2;">💸 YOU TIPPED ' +
            ggEsc(String(who).toUpperCase()) + ' ' + ggFmt(d.sats) + ' SATS</div>';
        };
        window.addEventListener('DSDA:tip-sent', _ggListener);
      });
  }

  // ---- keyboard: route P/Esc/R/Enter through the DO (mirrors bioblocks) ----
  function onKey(e) {
    var lobby = el('tcvs-lobby');
    // In the lobby (not active): P/Esc = cancel.
    if (!V.active && lobby && lobby.style.display !== 'none') {
      if (e.code === 'Escape' || e.code === 'KeyP') { e.preventDefault(); V.endMatch(); return true; }
      return false;
    }
    if (!V.active) return false;
    if (e.code === 'KeyP' || e.code === 'Escape') {
      // Route pause through the DO — never the local toggle mid-race.
      e.preventDefault();
      if (V.paused) send({ t: 'resume' }); else send({ t: 'pause' });
      return true;
    }
    // The tip sheet (arcade-tips .dtp-ov) is open over the result card:
    // Enter belongs to it (custom-amount box), never REMATCH underneath.
    if (e.code === 'Enter' && V.resultShown && document.querySelector('.dtp-ov')) return false;
    if (e.code === 'Enter' && V.resultShown) {
      // item 7: Enter on the result card = REMATCH (the dead R/Enter
      // {t:'ready'} mid-match is dropped — the DO ignores 'ready' in 'over').
      e.preventDefault();
      var rb = el('tcvs-result-race');
      if (rb && !rb.disabled) rb.click();
      return true;
    }
    return false;
  }

  // expose a few internals for index.html / dev
  V.startMatch = startMatch; V.onFrame = onFrame;
  V.onSimOver = onSimOver; V.onKey = onKey;
  // On-screen pause/resume button: route through the DO (like P/Esc), never the
  // local toggle mid-race. Returns true when it handled the event so the
  // cabinet's button handler skips the local togglePause/resumeGame.
  V.togglePause = function () {
    if (!V.active) return false;
    if (V.paused) send({ t: 'resume' }); else send({ t: 'pause' });
    return true;
  };
  V.endMatch = function () {
    ggOff();
    V.active = false; V.started = false; V.paused = false;
    V.oppScore = 0; V.oppOver = false; V.readySent = false;
    V.lastSentScore = -1; V.lastTickSent = 0;
    V.resultShown = false; // clear the race-result flag so a solo PLAY after
                           // the match shows the normal over panel + posts to
                           // TOP CATS (it was only reset in startMatch, so a
                           // stale true leaked into the next solo game).
    // Clear the disconnect-chip countdown (no leak into the next game).
    V.oppAwayUntil = null; _stopAwayCd();
    cancelCountdown(); // item 5: a leave during the 3-2-1-GO cancels it
    // Clear the match seed so a solo PLAY after the match uses a fresh seed.
    window.__tcVsOn = false; window.__tcVsSeed = null;
    // item 8: stop the run recorder (a clinch/time result never ran
    // onSimOver, so the recorder would keep wrapping TappySim.step into
    // later solo games).
    try { if (window.__dsdaGetRunLog) window.__dsdaGetRunLog(); } catch (e) {}
    // Guard the Esc lobby-close: cancel the pending reconnect and close the
    // socket so the room doesn't stay open on the DO. A live socket that keeps
    // receiving `room`/`lobby` frames after the lobby is dismissed is what
    // crashed the close (onRoom re-ready'd a room the player just left). Reset
    // the room state so a fresh openLobby() starts clean.
    if (V._reconT) { clearTimeout(V._reconT); V._reconT = null; }
    // Explicit leave BEFORE the socket closes (the DO sends opp_left to the
    // other seat immediately — a bare close is racy / phase-dependent).
    sendLeave();
    if (V.ws) { try { V.ws.onclose = null; V.ws.close(); } catch (e) {} V.ws = null; }
    V.room = null; V.code = null; V.ticket = null; V.mySeat = null; V.opp = null;
    // Remove the full-screen result card (it's fixed, z 9200 — hiding the
    // lobby/HUD leaves it covering the page) + return to the title/PLAY
    // screen (the over panel was skipped, so the page sits in GAMEOVER with
    // nothing to tap).
    var rc = el('tcvs-result');
    if (rc) rc.remove();
    if (window.__tcVsToTitle) window.__tcVsToTitle();
    hideLobby(); hideOppHud();
  };
  V.sendChat = function (key, text) { send(text ? { t: 'chat', key: key, text: text } : { t: 'chat', key: key }); };
  // pagehide fires on tab close / mobile navigate-away: send an explicit
  // {t:'leave'} so the DO tells the other seat immediately. item 3: only when
  // !e.persisted — a persisted pagehide (bfcache / app backgrounded / screen
  // lock / a notification / the SHARE sheet) must NOT end the match, or it
  // forfeits (stayer wins) / marks the host away. No visibilitychange leave.
  window.addEventListener('pagehide', function (e) {
    if (V.room && !e.persisted) sendLeave();
  });
})();
