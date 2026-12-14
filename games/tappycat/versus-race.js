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
    oppScore: 0, oppOver: false };
  window.__tcVs = V;
  window.__tcVsOn = false;    // index.html startGame reads this to use the DO seed
  window.__tcVsSeed = null;   // the DO-generated seed

  var q = new URLSearchParams(location.search);
  V.apiBase = (q.get('api') || window.DSDA_API_BASE || '');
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
    ws.onerror = function () {};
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
      case 'opp_away': toast('OPPONENT AWAY'); break;
      case 'opp_back': toast('OPPONENT BACK'); break;
      case 'opp_join': onOppJoin(m); break;
      case 'lobby': onLobby(m); break;
      case 'result': onResult(m); break;
      case 'rematch_offer': onRematchOffer(m); break;
      case 'chat': onChat(m); break;
      case 'pong': V.lastPing = Date.now(); break;
    }
  }

  function onRoom(m) {
    V.room = m.room || V.room; V.code = m.code || V.code;
    V.mySeat = m.seat || V.mySeat;
    renderLobby();
    if (V.readySent) send({ t: 'ready' });
  }
  function onOppJoin(m) { V.opp = m.opp || V.opp; renderLobby(); toast('OPPONENT JOINED · READY?'); }
  function onLobby(m) { V.opp = m.opp || V.opp; renderLobby(); }
  function onOpp(m) { V.opp = m.opp || V.opp; }

  // start = match start OR rematch (new seed). DO-generated; client never seeds.
  function onStart(m) { startMatch(m.seed, false); }
  function startMatch(seed, resync) {
    V.active = true; V.started = true; V.overSent = false;
    V.oppScore = 0; V.oppOver = false; V.lastSentScore = -1;
    window.__tcVsOn = true; window.__tcVsSeed = seed >>> 0;
    hideLobby(); showOppHud();
    // Re-init the sim with the DO seed via the index.html hook.
    if (window.__tcVsStart) window.__tcVsStart();
    if (!resync) toast('MATCH START · SEED ' + String(seed >>> 0).slice(0, 8), 2200);
  }

  // ---- race: score tick + game over ----
  function onFrame() {
    if (!V.active || !V.started || V.overSent) return;
    var now = Date.now();
    var sc = simScore();
    // batch: send at most every 150 ms, and only when the score changed
    if (sc !== V.lastSentScore && now - V.lastTickSent >= 150) {
      send({ t: 'score', score: sc });
      V.lastSentScore = sc; V.lastTickSent = now;
    }
    // keepalive ping ~ every 20 s
    if (now - V.lastPing > 20000) { V.lastPing = now; send({ t: 'ping' }); }
  }
  function onSimOver() {
    if (!V.active || V.overSent) return;
    V.overSent = true;
    send({ t: 'over', score: simScore() });
    // DO drives the result screen — do NOT show a local "you win/lose" here.
  }

  function onScore(m) {
    if (m.seat && m.seat !== 'B') return; // only the opponent's tick (seat A is me when I'm B)
    V.oppScore = (m.score | 0);
    renderOppHud();
  }
  function onOppOver(m) { V.oppOver = true; V.oppScore = (m.score | 0); renderOppHud(); }

  function onPaused(m) { if (window.__tcVsPaused) window.__tcVsPaused(true); }
  function onResumed(m) { if (window.__tcVsPaused) window.__tcVsPaused(false); }

  function onResult(m) {
    V.active = false; V.started = false;
    hideOppHud();
    var iWon = m.winner && m.winner.seat === V.mySeat;
    var theyWon = m.winner && m.winner.seat !== V.mySeat;
    showResultCard(iWon, theyWon, m.winner, m.reason);
    if (window.__tcVsOnResult) window.__tcVsOnResult(m);
  }
  function onRematchOffer(m) {
    // accept by sending ready again (the DO starts a fresh seed)
    toast('REMATCH OFFERED');
    var card = el('tcvs-result');
    if (card) {
      var btn = document.createElement('button');
      btn.className = 'tcvs-btn'; btn.textContent = 'REMATCH';
      btn.onclick = function () { btn.remove(); send({ t: 'ready' }); };
      card.appendChild(btn);
    }
  }
  function onChat(m) { if (window.__tcVsOnChat) window.__tcVsOnChat(m); }

  // ---- lobby (create / join / ready) ----
  function openLobby() {
    ensureLobbyDom();
    showLobby();
    setLobbyStatus('CREATE A ROOM OR JOIN WITH A CODE');
  }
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
      V.room = j.room; V.code = j.code; V.ticket = j.ticket;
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
    h.style.cssText = 'position:fixed;top:10px;right:10px;z-index:8000;display:none;background:rgba(8,10,16,.72);border:1px solid #2a3346;border-radius:10px;padding:8px 12px;color:#e8edf5;font-size:12px;letter-spacing:.06em;pointer-events:none;';
    h.innerHTML = '<div style="color:#5ad1ff;font-weight:700;">OPP <span id="tcvs-opp-score">0</span></div>';
    document.body.appendChild(h);
    renderOppHud();
  }
  function hideOppHud() { var h = el('tcvs-hud'); if (h) h.style.display = 'none'; }
  function renderOppHud() {
    var h = el('tcvs-hud'); if (!h) return;
    h.style.display = 'block';
    var s = el('tcvs-opp-score'); if (s) s.textContent = String(V.oppScore | 0) + (V.oppOver ? ' · DONE' : '');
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

  function showResultCard(iWon, theyWon, winner, reason) {
    hideLobby();
    // `title` is a static enum; `reason` is DO-derived (a short server-controlled
    // string like 'score'/'left'/'time'), not user input — safe to interpolate.
    var c = el('tcvs-result');
    if (!c) {
      c = document.createElement('div'); c.id = 'tcvs-result';
      c.style.cssText = 'position:fixed;inset:0;z-index:9200;display:flex;align-items:center;justify-content:center;background:rgba(3,4,8,.86);backdrop-filter:blur(4px);';
      document.body.appendChild(c);
    }
    var title = iWon ? 'YOU WIN' : (theyWon ? 'YOU LOSE' : 'DRAW');
    var col = iWon ? '#39e07a' : (theyWon ? '#ff3d9a' : '#e8c15a');
    c.innerHTML =
      '<div style="text-align:center;color:#e8edf5;">' +
      '  <div style="font-size:40px;font-weight:800;letter-spacing:.06em;color:' + col + ';">' + title + '</div>' +
      '  <div style="margin-top:8px;font-size:13px;color:#8b96a8;letter-spacing:.14em;">' +
      (reason ? ('REASON · ' + reason.toUpperCase()) : '') + '</div>' +
      '</div>';
  }

  // ---- keyboard: route P/Esc/R/Enter through the DO while active ----
  function onKey(e) {
    if (!V.active) return false;
    var k = (e.key || '').toLowerCase();
    if (k === 'p' || k === 'escape') { send({ t: 'pause' }); return true; }
    if (k === 'r' && V.overSent) { send({ t: 'ready' }); return true; }
    return false;
  }

  // expose a few internals for index.html / dev
  V.openLobby = openLobby; V.startMatch = startMatch; V.onFrame = onFrame;
  V.onSimOver = onSimOver; V.onKey = onKey;
  V.endMatch = function () { V.active = false; V.started = false; hideLobby(); hideOppHud(); };
  V.sendChat = function (key, text) { send(text ? { t: 'chat', key: key, text: text } : { t: 'chat', key: key }); };
})();
