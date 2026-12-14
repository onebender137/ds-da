/* Served from /games/ (not /challenge/): the /challenge* Worker route (link previews) must not sit in front of this script. Same file as challenge/challenge.js. */
/* DSDA Challenges — shared UI helpers for the standalone /challenge pages
   (create + landing). This is NOT the in-cabinet module
   (games/arcade-challenge.js); that one boots inside a game on ?c=.
   These helpers talk to the same /api/challenge surface with the same
   dsda-token session as arcade-account.js. */
(function () {
  'use strict';
  var BASE = (window.DSDA_API_BASE || '') + '/api/challenge';
  function tok() { try { return localStorage.getItem('dsda-token') || ''; } catch (e) { return ''; } }
  function acc() { try { return JSON.parse(localStorage.getItem('dsda-account') || 'null'); } catch (e) { return null; } }

  function api(path, method, body) {
    return fetch(BASE + path, {
      method: method || 'GET',
      headers: Object.assign({ 'Content-Type': 'application/json' }, tok() ? { 'dsda-token': tok() } : {}),
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        return { ok: r.status >= 200 && r.status < 300, status: r.status, j: j };
      });
    }).catch(function (e) { return { ok: false, status: 0, j: { error: String(e) } }; });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function status(s) {
    return { open: 'OPEN', invited: 'INVITED', live: 'LIVE', settled: 'SETTLED', expired: 'EXPIRED' }[s] || (s || '').toUpperCase();
  }
  // Challenge-eligible cabinets (each has a deterministic sim.js + replay driver).
  // path = the cabinet page that boots arcade-challenge.js on ?c=.
  var CABS = {
    tappycat:  { label: '🐱 TappyCat',      path: '/games/tappycat/' },
    dropblock: { label: '🧱 DropBlock',     path: '/games/dropblock/' },
    popper:    { label: '🍄 Machine Elves', path: '/games/popper/machine-elves.html' },
    pipebombs: { label: '💣 Pipebombs',     path: '/games/pipebombs/' },
    slipstream:{ label: '🏎️ Slipstream',    path: '/games/slipstream/' },
    bioblocks: { label: '🧪 Bioblocks',     path: '/games/bioblocks/' },
    'myco-merge':{ label: '🍄 MYCO MERGE',  path: '/games/myco-merge/' }
  };
  function gameLabel(g) { return CABS[g] ? CABS[g].label : g; }
  function gamesLabel(gs) { return (gs || []).map(gameLabel).join('  ·  '); }
  // Cabinet URL for playing a challenge game (?c= boots the challenge module in-cabinet).
  // No id (the Guide overlay's JOIN) = the bare cabinet path, so non-challenge
  // games (popper's machine-elves.html, etc.) land on the right page.
  function playUrl(game, id) {
    var p = CABS[game] ? CABS[game].path : '/games/' + encodeURIComponent(game) + '/';
    return id ? p + '?c=' + id : p;
  }
  function timeLeft(d) {
    if (!d || !d.closes_at) return '';
    var ms = d.closes_at - Date.now();
    if (ms < 0) return 'closed';
    var s = Math.floor(ms / 1000);
    var days = Math.floor(s / 86400); s -= days * 86400;
    var h = Math.floor(s / 3600); s -= h * 3600;
    var m = Math.floor(s / 60); s -= m * 60;
    if (days > 0) return days + 'd ' + h + 'h left';
    if (h > 0) return h + 'h ' + m + 'm left';
    return m + 'm ' + s + 's left';
  }
  function challengeUrl(id) { return location.origin + '/challenge/?c=' + id; }

  // Logged-out users land on the login page (same hardened next= check as
  // challenge-login.html). Returns true when a session token is present.
  function requireLogin(next) {
    if (tok()) return true;
    var u = new URL(location.href);
    var n = next || (u.pathname + u.search);
    if (n.charAt(0) !== '/' || n.indexOf('//') >= 0 || n.indexOf('/challenge-login') >= 0) n = '/challenge/';
    location.href = '/games/challenge-login.html?next=' + encodeURIComponent(n);
    return false;
  }

  // Gate 0 accept proof: sign `dsda-accept|<id>|<nonce>` with the LOGIN key
  // (the same BRC-42 derivation as the account's address — see
  // ~/dsda-wallet-spike/spike/accept-proof/PROOF.md) and POST it with the
  // accept. Without a wallet (CWI) the accept is session-only.
  var PROTO = { protocolID: [0, 'dsda ca login'], keyID: 'login', counterparty: 'anyone' };
  function b64toHex(bytes) {
    return Array.from(bytes).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  function acceptSigned(id) {
    return api('/' + id + '/accept-nonce', 'GET').then(function (nr) {
      var nonce = nr.ok && nr.j ? nr.j.nonce : '';
      var proof = Promise.resolve({});
      if (nonce && window.CWI && typeof window.CWI.getPublicKey === 'function' && typeof window.CWI.createSignature === 'function') {
        proof = window.CWI.getPublicKey({ protocolID: PROTO.protocolID, keyID: PROTO.keyID, counterparty: PROTO.counterparty, forSelf: true })
          .then(function (pk) {
            var msg = 'dsda-accept|' + id + '|' + nonce;
            return window.CWI.createSignature({ data: Array.from(new TextEncoder().encode(msg)), protocolID: PROTO.protocolID, keyID: PROTO.keyID, counterparty: PROTO.counterparty, forSelf: true })
              .then(function (sg) { return { nonce: nonce, pubkey: pk.publicKey, accept_sig: b64toHex(sg.signature) }; });
          })
          .catch(function () { return {}; }); // wallet declined → session-only accept
      }
      return proof.then(function (p) { return api('/' + id + '/accept', 'POST', p); });
    });
  }

  window.DSDA = window.DSDA || {};
  window.DSDA.challenge = {
    api: api, esc: esc, status: status, gameLabel: gameLabel, gamesLabel: gamesLabel,
    playUrl: playUrl, timeLeft: timeLeft, challengeUrl: challengeUrl, requireLogin: requireLogin,
    acceptSigned: acceptSigned,
    token: tok, account: acc, BASE: BASE
  };
})();
