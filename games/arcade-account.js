/* DSDA Arcade Account — opt-in login + account sync (Phase 1).
 *
 * Loads alongside arcade-social.js (which injects it). NON-BREAKING: if the
 * player has no token, this module is a no-op and the cabinet runs exactly as
 * it does today (localStorage-only passport).
 *
 * When logged in (token in localStorage `dsda-token`):
 *   - On load:  PULL  GET  /api/account/sync -> merge persistent state into the
 *     localStorage passport (union badges, max daily scores/plays/streak,
 *     per-board bests from the account score history).
 *   - On save:  PUSH  POST /api/account/sync (debounced) on every
 *     DSDA:passport-saved event (badge earned, daily finished, score submitted).
 *
 * Board posts (v8, 2026-11-20): the fetch wrapper that attaches the session to
 * /api/board/score now ALSO filters member posts — a round only reaches the
 * cabinet board when it beats the member's personal best FOR THAT BOARD
 * (casuals already qualify-check the same way). The per-board best lives in
 * localStorage `dsda-board-bests`, seeded from the account-synced best
 * (passport.scores) when the sync covers that board id. The board id comes
 * straight from the POST body, so variant boards (dailies, skies,
 * difficulties, dragon-slalom_journey) need no per-game wiring. The
 * game_over gtag path (DSDA.account.submitScore) is untouched — the card's
 * recent-games history keeps every run; only the board post is filtered.
 * v17: a board post that fails with 429, 403, 5xx or a network error/timeout
 * is NOT dropped, and the member PB only lifts on a real 200. Before v17 only
 * 429s were kept: it is stashed in localStorage
 * (`dsda-board-pending`) and retried when a cabinet next loads or after the
 * rate window resets, then cleared on success.
 *
 * Login: BRC-100 (window.CWI, preferred) or email/password. The token is a
 * stateless signed session from the board Worker.
 *
 * v21: sessions renew themselves (/me hands back a fresh token), an expired one
 * says so instead of silently turning the player into a guest, and Dailies
 * played as a guest move onto the account at the next log in.
 *
 * Exposes window.DSDA.account:
 *   loginBrc100(), loginEmail(email, pw), register(email, handle, pw),
 *   logout(), pull(), push(), getToken(), getAccount(),
 *   setHandle(handle), needsName(account), refreshAccount()  // v11
 *   walletGuard(force), walletState()  // v16: wallet-switch guard
 */
(function () {
  'use strict';
  if (window.DSDA && window.DSDA.account && window.DSDA.account.__account) return;

  var API = (window.DSDA_API_BASE || '') + '/api/account';
  var TOKEN_KEY = 'dsda-token';
  var ACC_KEY = 'dsda-account';
  var PASS_KEY = 'dsda-passport';

  function tok() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setTok(t) { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) {} }
  function getAcc() { try { return JSON.parse(localStorage.getItem(ACC_KEY) || 'null'); } catch (e) { return null; } }
  function setAcc(a) { try { a ? localStorage.setItem(ACC_KEY, JSON.stringify(a)) : localStorage.removeItem(ACC_KEY); } catch (e) {} }
  function getPass() { try { return JSON.parse(localStorage.getItem(PASS_KEY) || 'null'); } catch (e) { return null; } }
  function setPass(p) { try { localStorage.setItem(PASS_KEY, JSON.stringify(p)); } catch (e) {} }

  function api(path, method, body) {
    method = method || 'GET';
    var headers = { 'Content-Type': 'application/json' };
    var t = tok();
    if (t) headers['Authorization'] = 'Bearer ' + t;
    return fetch(API + path, {
      method: method, headers: headers,
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        // Dead/expired session: clear it so we stop syncing into the void and
        // the card page falls back to the login screen.
        if (r.status === 401 && t) expired(t);
        return { ok: r.status >= 200 && r.status < 300, status: r.status, j: j };
      });
    }).catch(function (e) { return { ok: false, status: 0, j: { error: String(e) } }; });
  }

  /* ---------------- login ---------------- */
  function emitLogin(account) {
    setAcc(account); mark(EXP_KEY, ''); mark(LAST_KEY, account && account.id);
    window.dispatchEvent(new CustomEvent('DSDA:account-login', { detail: account }));
  }
  function loginBrc100() {
    if (!window.CWI || typeof window.CWI.getPublicKey !== 'function') {
      return Promise.resolve({ ok: false, error: 'no wallet (open in Fundy Wallet or BSV Browser)' });
    }
    return api('/nonce').then(function (n) {
      var nonce = n.j.nonce;
      var proto = { protocolID: [0, 'dsda ca login'], keyID: 'login', counterparty: 'anyone' };
      // Fetch the login key AND the identity key (for identity_pubkey backfill).
      // The identity key is the wallet's ROOT pubkey — same invariant as link-wallet.
      var idP = (window.CWI.getPublicKey && typeof window.CWI.getPublicKey === 'function')
        ? window.CWI.getPublicKey({ identityKey: true })
        : Promise.resolve({ publicKey: '' });
      return window.CWI.getPublicKey({ protocolID: proto.protocolID, keyID: proto.keyID, counterparty: proto.counterparty, forSelf: true })
        .then(function (pk) {
          var data = Array.from(new TextEncoder().encode(nonce));
          return window.CWI.createSignature({ data: data, protocolID: proto.protocolID, keyID: proto.keyID, counterparty: proto.counterparty, forSelf: true })
            .then(function (sg) {
              var hex = Array.from(sg.signature).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
              return idP.then(function (ik) {
                var payload = { nonce: nonce, publicKey: pk.publicKey, signature: hex };
                if (ik && ik.publicKey) payload.identityPub = ik.publicKey;
                return api('/login-brc100', 'POST', payload);
              });
            });
        });
    }).then(function (r) {
      if (r.ok) { setTok(r.j.token); emitLogin(r.j.account); return { ok: true, account: r.j.account }; }
      return { ok: false, error: r.j.error || 'login failed' };
    });
  }
  function loginEmail(email, password) {
    return api('/login', 'POST', { email: email, password: password }).then(function (r) {
      if (r.ok) { setTok(r.j.token); emitLogin(r.j.account); return { ok: true, account: r.j.account }; }
      return { ok: false, error: r.j.error || 'login failed' };
    });
  }
  function register(email, handle, password) {
    return api('/register', 'POST', { email: email, handle: handle, password: password }).then(function (r) {
      if (r.ok) { setTok(r.j.token); emitLogin(r.j.account); return { ok: true, account: r.j.account }; }
      return { ok: false, error: r.j.error || 'register failed' };
    });
  }
  // QR desktop login (v15): the desktop page receives a normal session token from
  // /api/account/qr/status after the phone's wallet approves; adopt it like a login.
  function loginWithToken(token, account) {
    if (!token || !account) return { ok: false, error: 'missing token' };
    setTok(token); emitLogin(account); return { ok: true, account: account };
  }
  function logout() {
    setTok(''); setAcc(null);
    window.dispatchEvent(new CustomEvent('DSDA:account-logout'));
  }
  /* ---------------- v21: expired session + guest dailies ---------------- */
  var EXP_KEY = 'dsda-session-expired', LAST_KEY = 'dsda-last-account', CLAIM_KEY = 'dsda-daily-claims';
  function mark(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} }
  function peek(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  // The server refused this session. Another tab may already have a newer one: then keep it.
  function expired(t) {
    if (tok() !== t) return;
    var a = getAcc(); if (a && a.id) mark(LAST_KEY, a.id);
    logout(); mark(EXP_KEY, (a && a.handle) || 'player'); askLogin();
  }
  // Say so before a Daily gets spent as a guest. The account page has its own message.
  var asking = null;
  function askLogin() {
    if (asking || tok() || !peek(EXP_KEY) || /^\/account(\/|$)/.test(location.pathname)) return;
    if (!document.body) { document.addEventListener('DOMContentLoaded', askLogin, { once: true }); return; }
    var o = asking = document.createElement('div'), btn = 'display:block;width:100%;margin-top:10px;padding:13px;border-radius:10px;font:700 .9rem Inter,system-ui,sans-serif;cursor:pointer;';
    o.id = 'dsda-expired'; o.className = 'on'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-label', 'You’ve been logged out');
    o.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(4,10,20,.8)';
    o.innerHTML = '<div style="width:min(380px,100%);background:#0d1a2e;border:1px solid rgba(201,162,39,.55);border-radius:14px;padding:20px;color:#fafaf8;font:400 .9rem/1.5 Inter,system-ui,sans-serif;text-align:center">' +
      '<b style="display:block;font-size:1.15rem;margin-bottom:6px">You’ve been logged out</b><span></span>' +
      '<button type="button" data-go style="' + btn + 'border:0;background:#ffd54a;color:#1d1200">Log in</button>' +
      '<button type="button" data-guest style="' + btn + 'border:1px solid rgba(255,255,255,.3);background:transparent;color:#fafaf8">Play as guest</button></div>';
    o.querySelector('span').textContent = 'Your login ran out, ' + peek(EXP_KEY) + '. Guest scores don’t count for Daily Champ until you log in.';
    function shut() { mark(EXP_KEY, ''); window.removeEventListener('keydown', keys, true); o.remove(); asking = null; }
    // the game underneath must not hear these
    function keys(e) {
      if (!o.isConnected) return;
      e.stopImmediatePropagation();
      if (e.key === 'Escape') { e.preventDefault(); shut(); }
      else if (e.key === 'Tab' || /^Arrow/.test(e.key)) { e.preventDefault(); o.querySelector(document.activeElement && document.activeElement.hasAttribute('data-go') ? '[data-guest]' : '[data-go]').focus(); }
    }
    window.addEventListener('keydown', keys, true);
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'wheel', 'click'].forEach(function (n) { o.addEventListener(n, function (e) { e.stopPropagation(); }, { passive: true }); });
    o.querySelector('[data-go]').onclick = function () { location.href = '/account/?next=' + encodeURIComponent(location.pathname + location.search + location.hash); };
    o.querySelector('[data-guest]').onclick = shut;
    document.body.appendChild(o); o.querySelector('[data-go]').focus();
  }
  function claims() { try { var c = JSON.parse(localStorage.getItem(CLAIM_KEY) || '[]'); return Array.isArray(c) ? c : []; } catch (e) { return []; } }
  // receipt for a Daily posted as a guest; `a` = whose device it was, so a friend's log in doesn't take it
  function keepClaim(r) {
    try {
      r.clone().json().then(function (j) {
        if (!j || !j.claim) return;
        var c = claims(); c.push({ c: j.claim, a: peek(LAST_KEY), t: Date.now() }); mark(CLAIM_KEY, JSON.stringify(c.slice(-20)));
      }).catch(function () {});
    } catch (e) {}
  }
  function claimGuest() {
    var now = Date.now(), all = claims().filter(function (x) { return x && x.c && now - x.t < 26 * 3600e3; }), acc = getAcc(), id = (acc && acc.id) || '', t = tok();
    var mine = all.filter(function (x) { return !x.a || x.a === id; });
    if (!t || !id || !mine.length) return Promise.resolve();
    return fetch((window.DSDA_API_BASE || '') + '/api/board/claim', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: JSON.stringify({ claims: mine.map(function (x) { return x.c; }) })
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j || !j.ok) return;                                   // not answered: try again next load
      var sent = mine.map(function (x) { return x.c; }), left = claims().filter(function (x) { return sent.indexOf(x.c) < 0; });
      mark(CLAIM_KEY, left.length ? JSON.stringify(left) : '');
      var n = (j.claimed || []).length;
      if (n && window.DSDA && typeof DSDA.toast === 'function') DSDA.toast('👑', n + (n === 1 ? ' DAILY' : ' DAILIES') + ' ADDED', 'Your guest score' + (n === 1 ? '' : 's') + ' now count for Daily Champ', false, 5200);
    }).catch(function () {});
  }

  // Sign out of every device: POST /sign-out-everywhere bumps the session epoch
  // so ALL outstanding pre-bump tokens are rejected (epoch mismatch). The bump
  // kills this tab's session too, so clear it client-side on success.
  function signOutEverywhere() {
    if (!tok()) return Promise.resolve({ ok: false, error: 'not logged in' });
    return api('/sign-out-everywhere', 'POST', {}).then(function (r) {
      if (r.ok) { setTok(''); setAcc(null); window.dispatchEvent(new CustomEvent('DSDA:account-logout')); return { ok: true }; }
      return { ok: false, error: r.j.error || 'sign out everywhere failed' };
    });
  }
  // Request a password-reset email. In dev (no mail provider) the response
  // includes resetUrl so the flow is testable; in prod it's a generic message.
  function forgotPassword(email) {
    return api('/forgot-password', 'POST', { email: email });
  }
  // v11: pick/change the public handle (POST /api/account/handle). The server
  // enforces the same rules as register (cleaning, 2–16, blocked words,
  // player- ban, 30-day released-name hold) plus the rename cooldown (free
  // from a player- name, else once every 30 days). On success the fresh
  // account is written to localStorage so member()/isMe() see the new
  // handle immediately (no stale champ alerts / initials).
  function setHandle(handle) {
    if (!tok()) return Promise.resolve({ ok: false, error: 'not logged in' });
    return api('/handle', 'POST', { handle: handle }).then(function (r) {
      if (r.ok) {
        setAcc(r.j.account);
        window.dispatchEvent(new CustomEvent('DSDA:account-updated', { detail: r.j.account }));
        return { ok: true, account: r.j.account };
      }
      return { ok: false, status: r.status, error: r.j.error || 'rename failed' };
    });
  }
  // v11: true when the account still carries an auto-assigned player- name.
  function needsName(account) {
    account = account || getAcc();
    return !!(account && account.handle && /^player-/.test(account.handle));
  }
  function resetPassword(token, password) {
    return api('/reset-password', 'POST', { token: token, password: password });
  }

  // Detect the CWI lazily at click time: Fundy injects it a moment AFTER the
  // webview loads, so a single page-load check says "no wallet" and players
  // (who won't know to refresh) are stuck. Poll ~250ms x 20 (5s). Returns
  // Promise<true|false>.
  function waitForCwi() {
    return new Promise(function (resolve) {
      var tries = 0;
      (function tick() {
        if (window.CWI && typeof window.CWI.getPublicKey === 'function') return resolve(true);
        if (++tries >= 20) return resolve(false);
        setTimeout(tick, 250);
      })();
    });
  }

  // Link a BRC-100 wallet to the current account (requires session token).
  // Sends the login key (forSelf) AND the BRC-42 root (identityKey): the root
  // binds the payout, and the invariant publicDeriveAny(root, invoice) == login
  // key is checked server-side. Detects the CWI lazily (click-time retry).
  function linkWallet() {
    if (!tok()) return Promise.resolve({ ok: false, error: 'not logged in' });
    return waitForCwi().then(function (haveCwi) {
      if (!haveCwi) return { ok: false, error: 'no wallet (open in Fundy Wallet or BSV Browser)' };
      return api('/nonce?purpose=link').then(function (n) {
        var nonce = n.j.nonce;
        var proto = { protocolID: [0, 'dsda ca login'], keyID: 'login', counterparty: 'anyone' };
        return window.CWI.getPublicKey({ protocolID: proto.protocolID, keyID: proto.keyID, counterparty: proto.counterparty, forSelf: true })
          .then(function (pk) {
            var idP = window.CWI.getPublicKey({ identityKey: true }) || Promise.resolve({ publicKey: '' });
            return idP.then(function (ik) {
              var data = Array.from(new TextEncoder().encode(nonce));
              return window.CWI.createSignature({ data: data, protocolID: proto.protocolID, keyID: proto.keyID, counterparty: proto.counterparty, forSelf: true })
                .then(function (sg) {
                  var hex = Array.from(sg.signature).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
                  return api('/link-wallet', 'POST', { nonce: nonce, publicKey: pk.publicKey, signature: hex, identityPub: ik.publicKey });
                });
            });
          });
      });
    }).then(function (r) {
      if (r && r.ok) { setAcc(r.j.account); return { ok: true, account: r.j.account }; }
      return { ok: false, error: (r && r.error) || 'link failed' };
    });
  }

  /* ---------------- sync ---------------- */
  // Pull persistent state and merge into the localStorage passport.
  function pull() {
    if (!tok()) return Promise.resolve(null);
    return claimGuest().then(function () { return api('/sync'); }).then(function (r) {
      if (!r.ok) return null;
      r.j.daily = r.j.daily || {};
      var p = getPass() || { games: {}, badges: {}, daily: { days: {}, streak: 0, last: '' }, plays: 0 };
      p.games = p.games || {}; p.badges = p.badges || {};
      p.daily = p.daily || { days: {}, streak: 0, last: '' };
      p.daily.days = p.daily.days || {};
      // badges: union (keep earliest earned)
      Object.keys(r.j.badges || {}).forEach(function (id) {
        var ts = r.j.badges[id];
        p.badges[id] = Math.min(p.badges[id] || Infinity, ts);
      });
      // daily: merge per-day per-game max
      Object.keys(r.j.daily.days || {}).forEach(function (day) {
        p.daily.days[day] = p.daily.days[day] || {};
        Object.keys(r.j.daily.days[day]).forEach(function (game) {
          p.daily.days[day][game] = Math.max(p.daily.days[day][game] || 0, r.j.daily.days[day][game]);
        });
      });
      p.daily.streak = Math.max(p.daily.streak || 0, r.j.daily.streak || 0);
      p.daily.last = (r.j.daily.last && r.j.daily.last > (p.daily.last || '')) ? r.j.daily.last : (p.daily.last || '');
      p.plays = Math.max(p.plays || 0, r.j.plays || 0);
      // `scores` (player_scores, keyed by GAME id) feeds the account card +
      // points — it includes daily runs + pre-reset runs, so it's the
      // max-of-history, NOT the PB gate's source. Leave it as-is.
      p.scores = p.scores || {};
      Object.keys(r.j.scores || {}).forEach(function (g) {
        p.scores[g] = Math.trunc(+r.j.scores[g] || 0);
      });
      // `boards` (scores JOIN score_handles, keyed by BOARD id) is the PB
      // gate's source of truth: it reflects the LIVE boards, so daily/split
      // boards stay separate and board resets/deletes are picked up
      // automatically. This is what un-locks a member after a reset.
      p.boards = (r.j.boards && typeof r.j.boards === 'object') ? r.j.boards : {};
      // Re-seed the local board-best store from the synced BOARDS (overwrite).
      // Covered boards get the synced best (a reset lowers/clears it); boards
      // the sync does NOT cover get their stale local best cleared (a wiped
      // board has no rows for the member -> their best there is 0 again).
      try {
        var bb = boardBests();
        var touched = false;
        var synced = p.boards || {};
        Object.keys(synced).forEach(function (g) {
          var v = Math.trunc(+synced[g] || 0);
          if (bb[g] !== v) { bb[g] = v; touched = true; }
        });
        Object.keys(bb).forEach(function (g) {
          if (!(g in synced) && bb[g]) { bb[g] = 0; touched = true; }
        });
        if (touched) localStorage.setItem(BESTS_KEY, JSON.stringify(bb));
      } catch (e) {}
      setPass(p);
      window.dispatchEvent(new CustomEvent('DSDA:passport-synced', { detail: p }));
      return p;
    });
  }
  // Push the current passport to the account (debounced).
  var pushTimer = null;
  function push() {
    if (!tok() || pushTimer) return;
    pushTimer = setTimeout(function () {
      pushTimer = null;
      var p = getPass();
      if (!p) return;
      api('/sync', 'POST', { badges: p.badges, daily: p.daily, plays: p.plays });
    }, 800);
  }
  window.addEventListener('DSDA:passport-saved', function () { push(); });

  // Pull on load if there's a token.
  if (tok()) pull(); else askLogin();

  // v11: refresh the cached account once per page load — the server is the
  // source of truth for the handle (it may have been renamed on another
  // device), so a stale localStorage copy never outlives a page load.
  function refreshAccount() {
    if (!tok()) return Promise.resolve(null);
    var t0 = tok();
    return api('/me').then(function (r) {
      if (r.ok && r.j.token && tok() === t0) setTok(r.j.token);   // v21: sliding session
      if (r.ok && r.j.account) {
        // v16: login_pubkey may sit on the account or next to it
        if (r.j.login_pubkey && !r.j.account.login_pubkey) r.j.account.login_pubkey = r.j.login_pubkey;
        setAcc(r.j.account); return r.j.account;
      }
      return getAcc();
    });
  }
  // v16: wallet-switch guard (ds-da side of Fundy 1.8.8 #4). A session belongs
  // to one wallet. If the wallet open in this browser isn't that wallet (the
  // player switched wallets in Fundy without logging out), sign out so no
  // score, challenge or tip goes out under the previous wallet's account.
  // Compares the login key (/me login_pubkey) with the wallet's own login key.
  // Inconclusive = no action: no CWI (desktop / QR-login session), wallet
  // locked, a declined or slow prompt, or an account with no login_pubkey
  // (email-only accounts, or a Worker that doesn't send it yet).
  var guardAt = 0, guardBusy = false, walletState = 'unknown';
  function walletGuard(force) {
    if (guardBusy || !tok()) return Promise.resolve(walletState);
    var acc = getAcc();
    var want = acc && (acc.login_pubkey || acc.loginPubkey);
    if (!want || !/^0[23][0-9a-fA-F]{64}$/.test(want)) return Promise.resolve(walletState = 'unknown');
    var cwi = window.CWI;
    if (!cwi || typeof cwi.getPublicKey !== 'function') return Promise.resolve(walletState = 'none');
    if (!force && Date.now() - guardAt < 10000) return Promise.resolve(walletState);
    guardAt = Date.now(); guardBusy = true;
    var timeout = new Promise(function (res) { setTimeout(function () { res(null); }, 8000); });
    var ask = Promise.resolve(cwi.getPublicKey({ protocolID: [0, 'dsda ca login'], keyID: 'login', counterparty: 'anyone', forSelf: true }))
      .catch(function () { return null; });
    return Promise.race([ask, timeout]).then(function (r) {
      var have = r && r.publicKey;
      if (!have) return walletState;                          // inconclusive: never sign out
      if (have.toLowerCase() === want.toLowerCase()) return (walletState = 'ok');
      var was = acc.handle || '';
      logout();
      walletState = 'switched';
      window.dispatchEvent(new CustomEvent('DSDA:wallet-switched', { detail: { handle: was } }));
      switchNotice(was);
      return walletState;
    }).then(function (st) { guardBusy = false; return st; }, function () { guardBusy = false; return walletState; });
  }
  function switchNotice(was) {
    try {
      if (document.getElementById('dsda-wswitch')) return;
      var n = document.createElement('div'); n.id = 'dsda-wswitch';
      n.setAttribute('role', 'alert');
      n.style.cssText = 'position:fixed;left:50%;top:calc(10px + env(safe-area-inset-top));transform:translateX(-50%);z-index:2147482000;width:min(94vw,440px);' +
        'box-sizing:border-box;padding:12px 40px 12px 14px;border-radius:12px;background:#1d1405;border:1px solid #ffd54a;color:#fff3c4;' +
        'font:600 13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.5)';
      var b = document.createElement('b'); b.textContent = '🔐 You switched wallets'; b.style.cssText = 'display:block;color:#ffd54a;margin-bottom:2px';
      var t = document.createElement('span');
      t.textContent = 'Signed out' + (was ? ' of ' + was : '') + ', because that account belongs to a different wallet. ';
      var a = document.createElement('a'); a.href = '/account/'; a.textContent = 'Sign in as this wallet →'; a.style.cssText = 'color:#ffd54a;font-weight:800';
      var x = document.createElement('button'); x.type = 'button'; x.textContent = '✕'; x.setAttribute('aria-label', 'Dismiss');
      x.style.cssText = 'position:absolute;right:8px;top:8px;background:none;border:0;color:#fff3c4;font-size:16px;cursor:pointer';
      x.onclick = function () { n.remove(); };
      n.appendChild(b); n.appendChild(t); n.appendChild(a); n.appendChild(x);
      (document.body || document.documentElement).appendChild(n);
    } catch (e) {}
  }
  if (tok()) {
    refreshAccount().then(function () {
      walletGuard(true);
      // Fundy injects the CWI a moment after load: try again shortly.
      setTimeout(function () { walletGuard(true); }, 1500);
      setTimeout(function () { walletGuard(true); }, 4500);
    });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') walletGuard(false); });
  window.addEventListener('focus', function () { walletGuard(false); });

  // Submit a score to the account. Wallet-signed (CWI) when the account has a
  // linked wallet, else session (token). The server keeps the max; every score
  // is fine to send (rate-limited per IP).
  function submitScore(game, score) {
    if (!tok()) return Promise.resolve(null);
    var s = Math.round(score);
    if (!(s > 0)) return Promise.resolve(null);
    var acc = getAcc();
    var hasWallet = acc && acc.address && window.CWI && typeof window.CWI.createSignature === 'function';
    if (hasWallet) {
      var ts = Date.now();
      var payload = 'dsda-score|' + game + '|' + s + '|' + ts;
      var proto = { protocolID: [0, 'dsda ca login'], keyID: 'login', counterparty: 'anyone' };
      return window.CWI.getPublicKey({ protocolID: proto.protocolID, keyID: proto.keyID, counterparty: proto.counterparty, forSelf: true })
        .then(function (pk) {
          return window.CWI.createSignature({ data: Array.from(new TextEncoder().encode(payload)), protocolID: proto.protocolID, keyID: proto.keyID, counterparty: proto.counterparty, forSelf: true })
            .then(function (sg) {
              var hex = Array.from(sg.signature).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
              return api('/scores', 'POST', { game: game, score: s, ts: ts, publicKey: pk.publicKey, signature: hex });
            });
        }).catch(function () { return api('/scores', 'POST', { game: game, score: s }); });
    }
    return api('/scores', 'POST', { game: game, score: s });
  }

  /* ---------------- board posts carry the session (v8: + member gate + 429 queue)
     Every cabinet posts its score to <api>/api/board/score itself (it knows the
     right board id + score). When logged in, attach the session token so the
     Worker writes the row under the account handle. Expired/invalid session
     (401) -> log out and retry once as a casual so the score isn't lost.
     Member gate: a round only reaches the board when it beats the member's
     personal best FOR THAT BOARD (the board id is read from the POST body, so
     variant boards are keyed correctly). Non-PB rounds return a synthetic 200
     before hitting the network — no rate spend, no board churn. The per-board
     best lives in localStorage `dsda-board-bests`, seeded from the
     account-synced best (passport.scores) for members.
     Rate-limited (429) -> toast how long to wait (Retry-After, seconds per
     the HTTP spec) AND stash the post in localStorage `dsda-board-pending` —
     it is retried when a cabinet next loads or after the window resets, and
     cleared on success. A 429'd score is never dropped. */
  var BESTS_KEY = 'dsda-board-bests';
  var PEND_KEY = 'dsda-board-pending';
  function boardBests() { try { return JSON.parse(localStorage.getItem(BESTS_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function boardBest(boardId) {
    var b = +boardBests()[boardId] || 0;
    try {
      var p = JSON.parse(localStorage.getItem(PASS_KEY) || 'null');
      var acc = p && p.boards;
      // OVERWRITE (not max): the account-synced board best is authoritative for
      // boards it covers, so a stale local best (pre-reset / daily-run) drops
      // to the live board value. Boards the sync doesn't cover keep the local.
      if (acc && typeof acc === 'object' && acc[boardId] != null) b = +acc[boardId] || 0;
    } catch (e) {}
    return b;
  }
  function liftBoardBest(boardId, s) {
    try {
      var b = boardBests();
      if (s > (b[boardId] || 0)) { b[boardId] = s; localStorage.setItem(BESTS_KEY, JSON.stringify(b)); }
    } catch (e) {}
  }
  /* v17 (2026-12-02, after the BOARD_SECRET outage): pending posts are a small
     map keyed by board id — one slot per board, the higher score wins — so a
     failure on one cabinet can't overwrite another's. Retryable failures are
     429, 403, any 5xx and network errors/timeouts (the cabinets' own 5 s
     fetchTimeout abort lands here too). Entries expire after 7 days. The old
     single-slot shape ({url, body, until}) is migrated on read. */
  function pendKeyOf(body) { try { var j = JSON.parse(body); return (j && typeof j.game === 'string' && j.game) || '_'; } catch (e) { return '_'; } }
  function pendScoreOf(body) { try { return Math.trunc(+JSON.parse(body).score || 0); } catch (e) { return 0; } }
  function loadPendMap() {
    try {
      var v = JSON.parse(localStorage.getItem(PEND_KEY) || 'null');
      if (!v || typeof v !== 'object') return {};
      if (v.url && v.body) { var m = {}; m[pendKeyOf(v.body)] = v; return m; }   // v8 single-slot shape
      return v;
    } catch (e) { return {}; }
  }
  function savePendMap(m) {
    try { Object.keys(m).length ? localStorage.setItem(PEND_KEY, JSON.stringify(m)) : localStorage.removeItem(PEND_KEY); } catch (e) {}
  }
  // compat: DSDA.account.pending() returns one pending post (or null)
  function loadPend() { var m = loadPendMap(), k = Object.keys(m); return k.length ? m[k[0]] : null; }
  function addPend(p) {
    var m = loadPendMap(), k = pendKeyOf(p.body), cur = m[k];
    if (!cur || pendScoreOf(p.body) >= pendScoreOf(cur.body)) m[k] = p;
    else cur.until = Math.max(cur.until || 0, p.until || 0);   // keep the better score, honour the later window
    savePendMap(m);
  }
  function dropPend(k) { var m = loadPendMap(); delete m[k]; savePendMap(m); }

  var retryTimer = null, retryAt = 0;
  function scheduleRetry(ms) {
    ms = Math.max(5000, Math.min(ms, 65 * 60000));
    if (retryTimer && retryAt <= Date.now() + ms) return;   // an earlier retry is already queued
    if (retryTimer) clearTimeout(retryTimer);
    retryAt = Date.now() + ms;
    retryTimer = setTimeout(function () { retryTimer = null; retryAt = 0; retryPending(); }, ms);
  }
  // r = the 429 response (Retry-After) or null for 403/5xx/network (backoff by tries)
  function stashPending(url, body, r, tries) {
    try {
      if (!url || typeof body !== 'string') return;
      var secs;
      if (r) {
        var ra = r.headers && r.headers.get ? r.headers.get('Retry-After') : null;
        secs = ra && /^\d+$/.test(ra) ? +ra : 300;
      } else {
        secs = 60 * Math.pow(2, Math.min(tries || 0, 6));   // 1, 2, 4 … 60 min
      }
      secs = Math.max(60, Math.min(secs, 3600));
      var prev = loadPendMap()[pendKeyOf(body)];
      addPend({ url: url, body: body, until: Date.now() + secs * 1000, ts: (prev && prev.body === body && prev.ts) || Date.now(), tries: tries || 0, rate: !!r });
      scheduleRetry(secs * 1000 + 1500);
    } catch (e) {}
  }
  // onLoad: a fresh page load retries failed (5xx/403/network) posts right away —
  // the doubling backoff is only to stop hammering within one session. 429'd
  // posts still wait out their rate window.
  function retryPending(onLoad) {
    var m = loadPendMap(), now = Date.now(), soonest = Infinity;
    Object.keys(m).forEach(function (k) {
      var p = m[k];
      if (!p || !p.url || typeof p.body !== 'string' || (p.ts && now - p.ts > 7 * 864e5)) { dropPend(k); return; }
      var wait = (p.until || 0) - now;
      if (onLoad && !p.rate) wait = 0;
      if (wait > 1500) { soonest = Math.min(soonest, wait); return; }
      dropPend(k);
      // window.fetch is the wrapper: it re-attaches the session (or, after a
      // 401, falls back to casual) and re-stashes on another retryable failure.
      fetch(p.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: p.body, __dsdaRetry: p.tries || 0 })
        .catch(function () {});
    });
    if (soonest < Infinity) scheduleRetry(soonest + 1500);
  }
  var offlineToasted = false;
  function offlineToast() {
    if (offlineToasted) return;
    offlineToasted = true;
    try {
      if (window.DSDA && typeof window.DSDA.toast === 'function')
        window.DSDA.toast('\ud83d\udce1', 'BOARD HICCUP', 'Score saved on this device \u2014 it will post itself when the board is back', true, 5200);
    } catch (e) {}
  }
  function rateToast(r) {
    try {
      var ra = r.headers && r.headers.get && r.headers.get('Retry-After');
      var secs = ra && /^\d+$/.test(ra) ? +ra : ra ? Math.max(0, (Date.parse(ra) - Date.now()) / 1000) : 0;
      var mins = Math.max(1, Math.ceil((secs || 60) / 60));
      if (window.DSDA && typeof window.DSDA.toast === 'function')
        window.DSDA.toast('\u23f3', 'BOARD LIMIT HIT', 'Too many posts this hour \u2014 try again in ~' + mins + ' min', true, 5200);
    } catch (e) {}
  }
  var INFLIGHT = {};   // board id -> score currently being posted (v20)
  (function () {
    var orig = window.fetch;
    if (typeof orig !== 'function' || orig.__dsdaBoard) return;
    var wrapped = function (input, init) {
      try {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        var method = ((init && init.method) || 'GET').toUpperCase();
        if (method === 'POST' && /\/api\/board\/score(\?|$)/.test(url)) {
          var body = init && init.body;
          var tries = init && typeof init.__dsdaRetry === 'number' ? init.__dsdaRetry + 1 : 0;
          var gateBoard = '', gateScore = 0;
          var settle = function () { if (gateBoard && INFLIGHT[gateBoard] === gateScore) delete INFLIGHT[gateBoard]; };
          var watch = function (r) {
            settle();
            if (r && r.status === 429) { rateToast(r); stashPending(url, body, r, tries); }
            else if (r && (r.status >= 500 || r.status === 403)) { offlineToast(); stashPending(url, body, null, tries); }
            // v17: the PB only moves once the board has really taken the round
            else if (r && r.ok && gateBoard) liftBoardBest(gateBoard, gateScore);
            return r;
          };
          var fail = function (e) { settle(); offlineToast(); stashPending(url, body, null, tries); throw e; };
          var t = tok();
          if (t) {
            // Member board gate: a round that doesn't beat the personal best
            // for this board id never hits the network.
            try {
              var j = typeof init.body === 'string' ? JSON.parse(init.body) : null;
              var s = j ? Math.trunc(+j.score || 0) : 0;
              var g = j && typeof j.game === 'string' ? j.game : '';
              if (g && s > 0) {
                if (s <= boardBest(g) || s <= (INFLIGHT[g] || 0)) {
                  // Honest dedupe: the round is NOT posted, but the cabinet must
                  // say so — read `deduped` from the body (or the X-DSDA-Dedup
                  // header) and show "Personal best stands", not "on the board ✓".
                  return Promise.resolve(new Response(
                    JSON.stringify({ ok: true, deduped: true }),
                    { status: 200, headers: { 'Content-Type': 'application/json', 'X-DSDA-Dedup': '1' } }
                  ));
                }
                gateBoard = g; gateScore = s;   // lifted in watch() on a real 200 (v17)
                INFLIGHT[g] = Math.max(INFLIGHT[g] || 0, s);   // v20: same round twice in flight -> one post
              }
            } catch (e) {}
          }
          var guest = function (r) { if (r && r.ok) keepClaim(r); return watch(r); };
          if (!t) return orig.call(window, input, init).then(guest, fail);
          var h = {};
          var src = init.headers;
          if (src && typeof src.forEach === 'function' && !Array.isArray(src)) src.forEach(function (v, k) { h[k] = v; });
          else if (src) for (var k in src) h[k] = src[k];
          h['Authorization'] = 'Bearer ' + t;
          var authed = Object.assign({}, init, { headers: h });
          return orig.call(window, input, authed).then(function (r) {
            if (r.status !== 401) return watch(r);
            expired(t);
            return orig.call(window, input, init).then(guest, fail);
          }, fail);
        }
      } catch (e) {}
      return orig.apply(window, arguments);
    };
    wrapped.__dsdaBoard = true;
    window.fetch = wrapped;
  })();

  // Flush a 429-stashed board post from a previous session — any cabinet page
  // (or the hub) that loads this module can deliver it once the window resets.
  if (loadPend()) retryPending(true);

  window.DSDA = window.DSDA || {};
  window.DSDA.account = {
    __account: true,
    loginBrc100: loginBrc100, loginEmail: loginEmail, register: register,
    forgotPassword: forgotPassword, resetPassword: resetPassword,
    logout: logout, signOutEverywhere: signOutEverywhere, pull: pull, push: push, submitScore: submitScore, linkWallet: linkWallet,
    getToken: tok, getAccount: getAcc, loginWithToken: loginWithToken,
    setHandle: setHandle, needsName: needsName, refreshAccount: refreshAccount, // v11: handle rename
    walletGuard: walletGuard, walletState: function () { return walletState; }, // v16: wallet-switch guard
    boardBest: boardBest, pending: loadPend // v9: board gate reads passport.boards (live-board bests), not passport.scores (test hooks)
  };
})();
