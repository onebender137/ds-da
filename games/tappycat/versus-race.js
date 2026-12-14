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
    mySeat: null, opp: null, active: false, started: false, readySent: false,
    overSent: false, lastTickSent: 0, lastSentScore: -1, lastPing: 0, _reconT: null,
    oppScore: 0, oppOver: false, paused: false, resultShown: false };
  window.__tcVs = V;
  window.__tcVsOn = false;    // index.html startGame reads this to use the DO seed
  window.__tcVsSeed = null;   // the DO-generated seed

  // The race kind is NOT live on the Worker yet — the VERSUS button stays hidden
  // until the dsda-board half (GAME_RULES.tappycat + score/over _handle + finish
  // rule) deploys. Flip RACE_LIVE to true (or load with ?vs=1) for staging.
  var RACE_LIVE = false;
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
          _apiHost === 'dsda-board-staging.cory-ruller.workers.dev';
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
      case 'opp_away': toast('OPPONENT AWAY'); break;
      // item 11: after a real away the room stays paused — the opponent needs
      // to tap resume.
      case 'opp_back': toast('OPPONENT BACK · TAP RESUME'); break;
      // item 6: opponent left (SOLO/Esc) — toast + disable REMATCH (the DO
      // won't restart the room).
      case 'opp_left':
        toast('OPPONENT LEFT');
        { var rb = el('tcvs-result-race'); if (rb) { rb.textContent = 'OPPONENT LEFT'; rb.disabled = true; } }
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
    // seat comes from the DO's `you.id` (NOT m.seat) — the joiner gets 'B'.
    if (m.you && m.you.id) V.mySeat = m.you.id;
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
  function onLobby(m) { V.opp = m.opp || V.opp; renderLobby(); }
  function onOpp(m) { V.opp = m.opp || V.opp; }

  // start = match start OR rematch (new seed). DO-generated; client never seeds.
  function onStart(m) { startMatch(m.seed, false); }
  function startMatch(seed, resync) {
    V.active = true; V.started = true; V.overSent = false; V.resultShown = false;
    V.oppScore = 0; V.oppOver = false; V.lastSentScore = -1;
    V.paused = false; // item 5: reset pause state (a match can start while paused)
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
    // winner.id is a seat id ('A'/'B') — compare against our own seat.
    var iWon = m.winner && m.winner.id && V.mySeat && (m.winner.id === V.mySeat);
    var theyWon = m.winner && m.winner.id && V.mySeat && (m.winner.id !== V.mySeat);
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
    setLobbyStatus('CREATE A ROOM OR JOIN WITH A CODE');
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
    V.readySent = true; send({ t: 'ready' }); setLobbyStatus('READY · WAITING FOR OPPONENT');
  }

  // ---- HUD / DOM ----
  function ensureLobbyDom() {
    if (el('tcvs-lobby')) return;
    var d = document.createElement('div');
    d.id = 'tcvs-lobby';
    d.style.cssText = 'position:fixed;inset:0;z-index:9000;display:none;align-items:center;justify-content:center;background:rgba(3,4,8,.82);backdrop-filter:blur(4px);font-family:inherit;';
    d.innerHTML =
      '<div style="width:min(92vw,420px);background:#0b0e16;border:1px solid #2a3346;border-radius:14px;padding:22px;color:#e8edf5;box-shadow:0 20px 60px rgba(0,0,0,.6);">' +
      '  <div style="font-size:13px;letter-spacing:.28em;color:#5ad1ff;font-weight:700;margin-bottom:4px;">TAPPYCAT · RACE</div>' +
      '  <div style="font-size:12px;color:#8b96a8;margin-bottom:16px;">Same seed. Best score wins.</div>' +
      '  <button id="tcvs-create" class="tcvs-btn" style="width:100%;margin-bottom:10px;">CREATE ROOM</button>' +
      '  <div style="display:flex;gap:8px;margin-bottom:14px;">' +
      '    <input id="tcvs-code" maxlength="4" placeholder="CODE" style="flex:1;background:#05070c;border:1px solid #2a3346;border-radius:8px;padding:10px;color:#e8edf5;letter-spacing:.2em;text-transform:uppercase;">' +
      '    <button id="tcvs-join" class="tcvs-btn">JOIN</button>' +
      '  </div>' +
      '  <button id="tcvs-ready" class="tcvs-btn" style="width:100%;background:#1f9d55;">READY</button>' +
      '  <div id="tcvs-status" style="margin-top:14px;font-size:12px;color:#8b96a8;letter-spacing:.08em;text-align:center;min-height:16px;"></div>' +
      '</div>';
    document.body.appendChild(d);
    el('tcvs-create').onclick = createRoom;
    el('tcvs-join').onclick = joinRoom;
    el('tcvs-ready').onclick = sendReady;
  }
  function showLobby() { ensureLobbyDom(); el('tcvs-lobby').style.display = 'flex'; }
  function hideLobby() { var l = el('tcvs-lobby'); if (l) l.style.display = 'none'; }
  function setLobbyStatus(t) { var s = el('tcvs-status'); if (s) s.textContent = t; }
  function renderLobby() {
    var s = el('tcvs-status'); if (!s) return;
    if (V.code) s.textContent = 'ROOM ' + V.code + (V.opp ? ' · OPPONENT IN · HIT READY' : ' · SHARE THE CODE');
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
      send({ t: 'rematch' });
      race.textContent = 'WAITING…';
      race.disabled = true;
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
    V.active = false; V.started = false; V.paused = false;
    V.oppScore = 0; V.oppOver = false; V.readySent = false;
    V.lastSentScore = -1; V.lastTickSent = 0;
    V.resultShown = false; // clear the race-result flag so a solo PLAY after
                           // the match shows the normal over panel + posts to
                           // TOP CATS (it was only reset in startMatch, so a
                           // stale true leaked into the next solo game).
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
})();
