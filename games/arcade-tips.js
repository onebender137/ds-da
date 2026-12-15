/* DSDA Arcade — player-to-player tips (BRC-29, wallet to wallet).
 *
 *   <script src="/games/arcade-tips.js?v=1"></script>
 *
 * DSDA never holds the sats. The flow is the proven dev/tip-test pipe:
 *   1. POST /api/tips/intent {to_player_id, sats, challenge_id?}
 *        → {tip_id, recipient_identity_pubkey, derivation_prefix, derivation_suffix}
 *   2. Tipper's wallet: getPublicKey(BRC-29 [2,'3241645161d8'], keyID "prefix suffix",
 *      counterparty = recipient identity) → P2PKH → createAction (output 0, not randomized).
 *   3. POST /api/tips/:id/sent {txid, beef (AtomicBEEF hex, as createAction returned it),
 *      output_index, sender_identity_key}. If that fails AFTER the wallet paid, the record
 *      is queued in localStorage (dsda-tips-unsent) and retried on every page load until
 *      the Worker has it, so a paid tip is never lost to a flaky request.
 *   4. Recipient: GET /api/tips/pending → COLLECT → internalizeAction ('wallet payment' with
 *      the remittance) → POST /api/tips/:id/collected.
 *
 * Safety rails on this side:
 *   - Our own confirm sheet before any wallet call ("Tip 1,000 sats to angel137?"), because a
 *     wallet may auto-approve small spends without a prompt.
 *   - The wallet open in this browser must BE the logged-in account's wallet (identity key =
 *     account.identity_pubkey, and login key = account.login_pubkey when known). Otherwise
 *     nothing is paid: a switched wallet never tips under someone else's name.
 *   - 1..100,000 sats (the Worker enforces the same cap; it is the authority).
 *
 * Exposes window.DSDA.tips: open(opts), renderPending(el), renderSats(el, playerId),
 *   renderTrophyCase(el, playerId), renderPublic(el, {challenge_id}), flushUnsent().
 */
(function () {
  'use strict';
  window.DSDA = window.DSDA || {};
  if (window.DSDA.tips && window.DSDA.tips.__tips) return;

  var API = (window.DSDA_API_BASE || '');
  var PROTO = [2, '3241645161d8'];
  var LOGIN = { protocolID: [0, 'dsda ca login'], keyID: 'login', counterparty: 'anyone', forSelf: true };
  var CAP = 100000;
  var PRESETS = [100, 1000, 5000];
  var UNSENT_KEY = 'dsda-tips-unsent';

  /* ---------------- small helpers ---------------- */
  function tok() { try { return localStorage.getItem('dsda-token') || ''; } catch (e) { return ''; } }
  function acc() { try { return JSON.parse(localStorage.getItem('dsda-account') || 'null'); } catch (e) { return null; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[<>&"']/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n) { try { return Math.round(+n || 0).toLocaleString('en-US'); } catch (e) { return String(n); } }
  function isKey(k) { return typeof k === 'string' && /^0[23][0-9a-fA-F]{64}$/.test(k); }
  function toHex(arr) { return Array.prototype.map.call(arr, function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }
  function fromHex(h) { var a = []; for (var i = 0; i < h.length; i += 2) a.push(parseInt(h.substr(i, 2), 16)); return a; }
  function errText(e) { return (e && e.message) || String(e || 'something went wrong'); }

  function api(path, method, body, auth) {
    var h = { 'Content-Type': 'application/json' };
    if (auth !== false && tok()) h.Authorization = 'Bearer ' + tok();
    return fetch(API + path, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, status: r.status, j: j || {} }; });
      }, function (e) { return { ok: false, status: 0, j: { error: 'network: ' + errText(e) } }; });
  }

  // Fundy injects window.CWI a moment after the page loads: wait up to ~5 s.
  function waitWallet() {
    return new Promise(function (res) {
      var n = 0;
      (function poll() {
        if (window.CWI && typeof window.CWI.getPublicKey === 'function') return res(window.CWI);
        if (++n > 20) return res(null);
        setTimeout(poll, 250);
      })();
    });
  }

  // bsv 1.5.6 (already on the site for /proof): address + P2PKH script from a pubkey.
  var bsvP = null;
  function loadBsv() {
    if (window.bsv && window.bsv.PublicKey) return Promise.resolve(window.bsv);
    if (bsvP) return bsvP;
    bsvP = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = '/proof/vendor/bsv.min.js'; s.async = true;
      s.onload = function () { window.bsv && window.bsv.PublicKey ? res(window.bsv) : rej(new Error('wallet library failed to load')); };
      s.onerror = function () { bsvP = null; rej(new Error('wallet library failed to load')); };
      document.head.appendChild(s);
    });
    return bsvP;
  }
  function p2pkhHex(bsv, pubHex) {
    var addr = bsv.PublicKey.fromString(pubHex).toAddress();
    return bsv.Script.buildPublicKeyHashOut(addr).toHex();
  }

  // The wallet in this browser must be the logged-in account's wallet.
  function checkOwnWallet(cwi, a) {
    if (!isKey(a && a.identity_pubkey)) return Promise.reject(new Error('Link your wallet on your player card first. Tips go wallet to wallet.'));
    return Promise.resolve(cwi.getPublicKey({ identityKey: true })).then(function (r) {
      var me = r && r.publicKey;
      if (!isKey(me)) throw new Error('The wallet did not share its identity key.');
      if (me.toLowerCase() !== a.identity_pubkey.toLowerCase())
        throw new Error('The wallet open here isn\'t ' + (a.handle || 'your account') + '\'s wallet. Switch wallets or sign in again.');
      if (!isKey(a.login_pubkey)) return me;
      return Promise.resolve(cwi.getPublicKey(LOGIN)).then(function (l) {
        if (!l || !l.publicKey || l.publicKey.toLowerCase() !== a.login_pubkey.toLowerCase())
          throw new Error('The wallet open here doesn\'t match this login. Sign in again.');
        return me;
      });
    });
  }

  /* ---------------- ka-ching (played on a successful claim) ----------------
     Unlocked on the COLLECT tap (phones block audio that a tap didn't start,
     and the wallet approval can outlast that window), played the moment the
     wallet accepts. Web Audio, so a late play() isn't blocked. */
  var sfx = { ctx: null, buf: null, p: null };
  function sfxPrime() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      if (!sfx.ctx) sfx.ctx = new AC();
      if (sfx.ctx.state === 'suspended') sfx.ctx.resume();
      if (!sfx.p) sfx.p = fetch('/games/sfx/cash-register.mp3').then(function (r) { return r.arrayBuffer(); })
        .then(function (b) { return new Promise(function (res, rej) { sfx.ctx.decodeAudioData(b, res, rej); }); })
        .then(function (buf) { sfx.buf = buf; }).catch(function () { sfx.p = null; });
    } catch (e) {}
  }
  function sfxPlay() {
    try {
      if (!sfx.ctx) return;
      var go = function () {
        if (!sfx.buf || sfx.played) return; sfx.played = true;
        var src = sfx.ctx.createBufferSource(), g = sfx.ctx.createGain();
        g.gain.value = 0.9; src.buffer = sfx.buf; src.connect(g); g.connect(sfx.ctx.destination); src.start();
        setTimeout(function () { sfx.played = false; }, 300);
      };
      if (sfx.ctx.state === 'suspended') sfx.ctx.resume().then(go, go); else go();
      if (!sfx.buf && sfx.p) sfx.p.then(go);
    } catch (e) {}
  }

  /* ---------------- CSS ---------------- */
  function css() {
    if (document.getElementById('dsda-tips-css')) return;
    var c = '' +
      // Centred, not a bottom sheet: in-app browsers (Fundy's URL pill) sit
      // over the bottom edge. Extra bottom padding keeps it clear of that bar,
      // and the card scrolls inside itself on short screens.
      '.dtp-ov{position:fixed;inset:0;z-index:2147482500;background:rgba(3,6,12,.72);display:flex;align-items:center;justify-content:center;' +
      'padding:calc(12px + env(safe-area-inset-top)) 12px calc(84px + env(safe-area-inset-bottom));box-sizing:border-box}' +
      '.dtp{max-height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;' +
      'width:min(100%,400px);box-sizing:border-box;background:#0b111c;border:1px solid rgba(255,213,74,.45);border-radius:18px;padding:18px 16px 14px;color:#eaf2ff;' +
      'font:500 14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 20px 60px rgba(0,0,0,.6)}' +
      '.dtp h3{margin:0 0 2px;font-size:18px;font-weight:800;color:#ffd54a;letter-spacing:.02em}' +
      '.dtp .sub{margin:0 0 14px;color:#9fb0c6;font-size:12.5px}' +
      '.dtp .amts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:8px}' +
      '.dtp .amt{padding:11px 4px;border-radius:11px;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.04);color:#eaf2ff;font:800 15px/1 system-ui,sans-serif;cursor:pointer}' +
      '.dtp .amt small{display:block;font-size:9.5px;font-weight:700;letter-spacing:.08em;color:#9fb0c6;margin-top:4px}' +
      '.dtp .amt.on{border-color:#ffd54a;background:rgba(255,213,74,.14);color:#ffd54a}' +
      '.dtp .cust{display:flex;align-items:center;gap:8px;margin:6px 0 4px}' +
      '.dtp .cust input{flex:1;min-width:0;padding:10px 11px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:#060a12;color:#fff;font:700 15px system-ui,sans-serif}' +
      '.dtp .cust span{color:#9fb0c6;font-size:12px;font-weight:700}' +
      '.dtp .q{margin:12px 0 4px;padding:11px 12px;border-radius:12px;background:rgba(255,213,74,.08);border:1px dashed rgba(255,213,74,.4);text-align:center;font-weight:800;color:#fff}' +
      '.dtp .q b{color:#ffd54a}' +
      '.dtp .fine{margin:6px 0 0;color:#7f8ea3;font-size:11.5px;text-align:center}' +
      '.dtp .row{display:flex;gap:8px;margin-top:12px}' +
      '.dtp .btn{flex:1;padding:12px;border-radius:12px;border:0;font:800 14px system-ui,sans-serif;letter-spacing:.04em;cursor:pointer}' +
      '.dtp .go{background:linear-gradient(135deg,#ffd54a,#ff9f2e);color:#1a1100}.dtp .go:disabled{opacity:.45;cursor:default}' +
      '.dtp .no{background:rgba(255,255,255,.07);color:#cfd8e6}' +
      '.dtp .st{margin-top:10px;font-size:13px;text-align:center;min-height:1.2em;word-break:break-word}' +
      '.dtp .st.bad{color:#ff8a8a}.dtp .st.ok{color:#6cffb2}' +
      '.dtp .ho{text-align:center}.dtp .ho .dtp-qr{display:inline-block;width:auto;height:auto;flex-shrink:0;background:#fff;padding:10px;border-radius:10px;margin:10px 0 4px}.dtp .ho .dtp-qr img,.dtp .ho .dtp-qr canvas{width:200px;height:200px;max-width:none}' +
      '.dtp .ho p{margin:8px 0;color:#c9d2e0;font-size:13px;line-height:1.45}' +
      '.dtp-hand{margin-top:8px;text-align:center}.dtp-hand p{margin:6px 0;color:#c9d2e0;font-size:12.5px;line-height:1.45}' +
      '.dtp-hand .dtp-qr{display:inline-block;width:auto;height:auto;background:#fff;padding:8px;border-radius:10px;margin:6px 0}' +
      '.dtp-hand .dtp-qr img,.dtp-hand .dtp-qr canvas{width:160px;height:160px;max-width:none}' +
      '.dtp-hand button{padding:10px 14px;border-radius:10px;border:1px solid #ffd54a;background:rgba(255,213,74,.12);color:#ffd54a;font:inherit;font-weight:700;cursor:pointer}' +
      '.dtp .warnlink{margin:0 0 10px;padding:9px 10px;border-radius:10px;border:1px solid rgba(255,213,74,.35);background:rgba(255,213,74,.08);color:#ffe08a;font-size:12px;text-align:center}' +
      'html[data-theme="light"] .dtp{background:#fff;color:#14202e;border-color:#e0b100}' +
      'html[data-theme="light"] .dtp .amt{background:#f6f7fa;color:#14202e;border-color:rgba(0,0,0,.12)}' +
      'html[data-theme="light"] .dtp .cust input{background:#f6f7fa;color:#14202e;border-color:rgba(0,0,0,.15)}' +
      'html[data-theme="light"] .dtp .q{color:#14202e}html[data-theme="light"] .dtp .no{background:#eef0f4;color:#14202e}' +
      /* card sections */
      '.dtp-sats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}' +
      '.dtp-sat{padding:10px 8px;border-radius:12px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);text-align:center;min-width:0}' +
      '.dtp-sat .v{font-weight:800;font-size:clamp(14px,4.2vw,17px);color:#ffd54a;white-space:nowrap}' +
      '.dtp-sat .v small{display:block;font-size:9.5px;color:#9fb0c6;font-weight:700;letter-spacing:.08em;margin-top:1px}' +
      '.dtp-sat .k{font-size:9.5px;font-weight:800;letter-spacing:.1em;color:#9fb0c6;margin-top:3px}' +
      '.dtp-sat .n{font-size:10.5px;color:#7f8ea3;margin-top:1px}' +
      '.dtp-wins{margin-top:8px;display:flex;flex-direction:column;gap:4px;font-size:12px}' +
      '.dtp-wins a{color:#9fd8ff;text-decoration:none}.dtp-wins a:hover{text-decoration:underline}' +
      '.dtp-wins-nft{width:22px;height:22px;object-fit:cover;border-radius:5px;border:1px solid rgba(201,162,39,.5);vertical-align:middle;margin-right:3px}' +
      '.dtp-unit{font:800 10px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.12em;color:#ffd54a;background:rgba(255,213,74,.08);border:1px solid rgba(255,213,74,.45);border-radius:999px;padding:5px 10px;cursor:pointer}' +
      '.dtp-rate{margin-top:6px;font-size:10.5px;color:#7f8ea3;text-align:right}' +
      'html[data-theme="light"] .dtp-unit{color:#8a6500;border-color:rgba(176,125,0,.45);background:rgba(176,125,0,.06)}' +
      'html[data-theme="light"] .dtp-sat{background:#f6f7fa;border-color:rgba(0,0,0,.08)}html[data-theme="light"] .dtp-sat .v{color:#b07d00}' +
      '.dtp-pend{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:12px;background:rgba(108,255,178,.07);border:1px solid rgba(108,255,178,.35);margin-top:8px}' +
      '.dtp-pend .t{flex:1;min-width:150px;font-weight:700}.dtp-pend .t b{color:#6cffb2}' +
      '.dtp-pend button{padding:8px 12px;border-radius:10px;border:0;background:#6cffb2;color:#05210f;font:800 12.5px system-ui,sans-serif;cursor:pointer}' +
      '.dtp-pend button:disabled{opacity:.5;cursor:default}.dtp-pend .m{width:100%;font-size:12px}.dtp-pend .m.bad{color:#ff8a8a}.dtp-pend .m.ok{color:#6cffb2}' +
      '.dtp-pub{display:flex;flex-direction:column;gap:5px;font-size:13px}.dtp-pub div b{color:#ffd54a}.dtp-pub small{color:#7f8ea3}';
    var st = document.createElement('style'); st.id = 'dsda-tips-css'; st.textContent = c;
    (document.head || document.documentElement).appendChild(st);
  }

  /* ---------------- unsent queue (paid on-chain, not yet recorded) ---------------- */
  function loadUnsent() { try { return JSON.parse(localStorage.getItem(UNSENT_KEY) || '[]') || []; } catch (e) { return []; } }
  function saveUnsent(a) { try { a.length ? localStorage.setItem(UNSENT_KEY, JSON.stringify(a)) : localStorage.removeItem(UNSENT_KEY); } catch (e) {} }
  function queueUnsent(rec) { var a = loadUnsent().filter(function (x) { return x.tip_id !== rec.tip_id; }); a.push(rec); saveUnsent(a); }
  function postSent(rec) {
    return api('/api/tips/' + encodeURIComponent(rec.tip_id) + '/sent', 'POST',
      { txid: rec.txid, beef: rec.beef, output_index: rec.output_index, sender_identity_key: rec.sender_identity_key });
  }
  // Retry with backoff; a 4xx other than 408/409/429 is final (the Worker refused it).
  function sendWithRetry(rec, tries) {
    tries = tries || [0, 2000, 6000];
    var i = 0;
    return new Promise(function (res) {
      (function attempt() {
        postSent(rec).then(function (r) {
          if (r.ok) return res(r);
          var final = r.status >= 400 && r.status < 500 && [408, 409, 429].indexOf(r.status) < 0;
          if (final || ++i >= tries.length) return res(r);
          setTimeout(attempt, tries[i]);
        });
      })();
    });
  }
  function flushUnsent() {
    var a = loadUnsent(); if (!a.length || !tok()) return Promise.resolve(0);
    return Promise.all(a.map(function (rec) {
      return postSent(rec).then(function (r) {
        // These tips are already PAID on-chain: drop the record only once the
        // Worker has it (its /sent is idempotent), or after 7 days. A refusal is
        // kept and retried on the next page load (one request each), never dropped.
        var gone = r.ok || (Date.now() - (rec.at || 0) > 7 * 864e5);
        return gone ? null : rec;
      });
    })).then(function (left) { left = left.filter(Boolean); saveUnsent(left); return a.length - left.length; });
  }

  /* ---------------- phone handoff (desktop has no wallet) ---------------- */
  // A desktop signed in by QR has a session but no wallet. Instead of a dead
  // end, the sheet hands the tip to the phone: a link back to this same page
  // with the tip in the query (tip_to/tip_h/tip_sats/tip_ch). On the phone it
  // auto-opens the sheet pre-filled; the phone's wallet signs and pays through
  // the normal path below. The link moves no money by itself: the phone still
  // shows this sheet and needs SEND TIP, and the wallet must be the account's.
  var HO_KEYS = ['tip_to', 'tip_h', 'tip_sats', 'tip_ch'];
  var isAndroid = /Android/i.test(navigator.userAgent);
  var isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  // Already inside Fundy's own browser (any version: react-native-webview
  // injects ReactNativeWebView; 1.8.8+ also says Fundy/ in the UA). There an
  // "OPEN IN FUNDY" intent: link can't load — the WebView hands it to Android,
  // which opens CHROME, and the saved tab re-fires it every time the browser
  // screen opens (Angel137, Dec 3 2026). Inside Fundy "no wallet" only ever
  // means "locked", so say that and never build an intent link.
  var inFundy = !!window.ReactNativeWebView || /\bFundy\//.test(navigator.userAgent);
  var UNLOCK_MSG = 'You\'re in Fundy — unlock your wallet, then tap again.';
  function handoffUrl(opts, sats) {
    var u = new URL(location.href);
    u.hash = '';
    HO_KEYS.forEach(function (k) { u.searchParams.delete(k); });
    // Page state that must not ride to the phone: a race room (?vs=1&room=ABCD
    // would make the phone try to join a finished room) and a dev ?api= base.
    ['vs', 'room', 'api'].forEach(function (k) { u.searchParams.delete(k); });
    u.searchParams.set('tip_to', String(opts.to_player_id));
    u.searchParams.set('tip_sats', String(sats));
    if (opts.challenge_id) u.searchParams.set('tip_ch', String(opts.challenge_id));
    return u.toString();
  }
  function fundyIntent(url) {
    var u = new URL(url);
    return 'intent://' + u.host + u.pathname + u.search + '#Intent;scheme=https;package=ca.dsda.wallet;S.browser_fallback_url=' +
      encodeURIComponent('https://ds-da.ca/fundy/') + ';end';
  }
  function qrLib() {
    if (window.QRCode) return Promise.resolve();
    return new Promise(function (ok, bad) {
      var sc = document.createElement('script'); sc.src = '/account/vendor/qrcode.min.js';
      sc.onload = ok; sc.onerror = function () { bad(new Error('could not load the QR library')); }; document.head.appendChild(sc);
    });
  }

  // Collect needs the wallet too. The prizes live on the player's OWN card,
  // so the handoff is just a link to it: Fundy opens the card (signed in) and
  // the normal COLLECT runs there. el gets: desktop → QR, Android → OPEN IN
  // FUNDY, iOS → COPY LINK.
  function collectUrl() { return location.origin + '/account/?collect=1'; }
  function phoneHandoff(el, what) {
    css();
    var url = collectUrl();
    var box = document.createElement('div'); box.className = 'dtp-hand';
    if (inFundy) {
      box.innerHTML = '<p>' + esc(UNLOCK_MSG) + '</p><button type="button">RELOAD</button>';
      box.querySelector('button').onclick = function () { location.reload(); };
    } else if (isAndroid) {
      box.innerHTML = '<p>No wallet in this browser. Collect ' + esc(what) + ' in Fundy.</p><button type="button">📱 OPEN IN FUNDY</button>';
      box.querySelector('button').onclick = function () { location.href = fundyIntent(url); };
    } else if (isIOS) {
      box.innerHTML = '<p>No wallet in this browser. Open your card in <b>Fundy</b> (or any BRC-100 wallet) to collect ' + esc(what) + '.</p><button type="button">COPY LINK</button>';
      box.querySelector('button').onclick = function () {
        var b = this; (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { b.textContent = 'COPIED ✓'; }, function () { b.textContent = url; });
      };
    } else {
      box.innerHTML = '<p>No wallet in this browser. Scan with your phone to collect ' + esc(what) + ' in Fundy. If it opens in your regular browser, tap <b>OPEN IN FUNDY</b>.</p><div class="dtp-qr"></div>';
      qrLib().then(function () {
        new window.QRCode(box.querySelector('.dtp-qr'), { text: url, width: 160, height: 160, correctLevel: window.QRCode.CorrectLevel.M });
      }).catch(function () { box.querySelector('p').textContent = 'Open ' + url + ' in Fundy to collect.'; });
    }
    el.innerHTML = ''; el.appendChild(box);
    return box;
  }

  /* ---------------- the tip sheet ---------------- */
  // opts: {to_player_id, to_handle, challenge_id?, label?, sats? (preselect), fromLink? (handoff)}
  function open(opts) {
    opts = opts || {};
    css();
    var a = acc();
    var ov = document.createElement('div'); ov.className = 'dtp-ov';
    var who = esc(opts.to_handle || 'this player');
    ov.innerHTML =
      '<div class="dtp" role="dialog" aria-modal="true" aria-label="Tip ' + who + '">' +
        '<h3>' + (opts.label || '💸 TIP') + ' ' + who + '</h3>' +
        (opts.fromLink ? '<div class="warnlink">Opened from a link. Only send it if <b>you</b> just started this tip on your own computer.</div>' : '') +
        '<p class="sub">Sats go straight from your wallet to theirs. DSDA never holds them.</p>' +
        '<div class="amts">' + PRESETS.map(function (n, i) {
          return '<button type="button" class="amt' + (i === 1 ? ' on' : '') + '" data-n="' + n + '">' + fmt(n) + '<small>SATS</small></button>';
        }).join('') + '</div>' +
        '<div class="cust"><input type="number" inputmode="numeric" min="1" max="' + CAP + '" step="1" placeholder="Custom amount"><span>max ' + fmt(CAP) + '</span></div>' +
        '<div class="q"></div>' +
        '<p class="fine">Paid from the wallet open in this browser. Tips can\'t be undone.</p>' +
        '<div class="row"><button type="button" class="btn no">CANCEL</button><button type="button" class="btn go">SEND TIP</button></div>' +
        '<div class="st" aria-live="polite"></div>' +
      '</div>';
    document.body.appendChild(ov);
    var $ = function (s) { return ov.querySelector(s); };
    var sats = PRESETS[1], busy = false, done = false;
    function setStatus(t, cls) { var s = $('.st'); s.textContent = t || ''; s.className = 'st' + (cls ? ' ' + cls : ''); }
    function refresh() {
      var ok = sats >= 1 && sats <= CAP && Math.floor(sats) === sats;
      $('.q').innerHTML = ok ? 'Tip <b>' + fmt(sats) + ' sats</b> to ' + who + '?' : 'Pick an amount (1 – ' + fmt(CAP) + ' sats)';
      $('.go').disabled = !ok || busy || done;
    }
    function close() { if (busy) return; ov.remove(); }
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    $('.no').onclick = close;
    Array.prototype.forEach.call(ov.querySelectorAll('.amt'), function (b) {
      b.onclick = function () {
        if (busy || done) return;
        Array.prototype.forEach.call(ov.querySelectorAll('.amt'), function (x) { x.classList.toggle('on', x === b); });
        $('.cust input').value = ''; sats = +b.getAttribute('data-n'); refresh();
      };
    });
    $('.cust input').oninput = function () {
      if (busy || done) return;
      Array.prototype.forEach.call(ov.querySelectorAll('.amt'), function (x) { x.classList.remove('on'); });
      sats = Math.floor(Number(this.value)); refresh();
    };
    // Pre-selected amount (handoff link): a preset button if it matches, else the custom box.
    var pre = Math.floor(Number(opts.sats));
    if (pre >= 1 && pre <= CAP) {
      sats = pre;
      var hit = false;
      Array.prototype.forEach.call(ov.querySelectorAll('.amt'), function (x) {
        var on = +x.getAttribute('data-n') === pre; x.classList.toggle('on', on); if (on) hit = true;
      });
      if (!hit) $('.cust input').value = String(pre);
    }
    refresh();

    if (!tok() || !a) {
      // A phone's plain browser (Brave/Chrome) is usually NOT signed in: the
      // player's session and wallet live in Fundy. Don't dead-end there, hand
      // straight to Fundy, where the same link opens signed in.
      if (opts.fromLink && (isAndroid || isIOS)) {
        $('.go').textContent = '📱 OPEN IN FUNDY';
        $('.fine').textContent = 'Not signed in here. Your wallet app sends it.';
        $('.go').onclick = function () { if (!busy && !done) handoff(sats); };
        return;
      }
      setStatus(opts.fromLink ? 'Log in on this device (with your wallet) to send this tip, then scan the code again.' : 'Log in to send tips.', 'bad');
      $('.go').disabled = true; return;
    }
    if (opts.to_player_id && a.id && String(opts.to_player_id) === String(a.id)) { setStatus('You can\'t tip yourself.', 'bad'); $('.go').disabled = true; return; }

    // No wallet in this browser (desktop signed in by QR, or a phone in a plain
    // browser): find out while they pick an amount, and turn SEND TIP into the
    // phone handoff instead of making them wait 5 s for an error.
    var hasWallet = null;
    waitWallet().then(function (w) {
      hasWallet = !!w;
      if (!hasWallet && !busy && !done && document.body.contains(ov)) {
        if (inFundy) { $('.fine').textContent = UNLOCK_MSG; return; }
        $('.go').textContent = (isAndroid || isIOS) ? '📱 OPEN IN FUNDY' : '📱 SEND FROM PHONE';
        $('.fine').textContent = 'No wallet in this browser. Your phone\'s wallet pays instead.';
      }
    });

    function handoff(amount) {
      var url = handoffUrl(opts, amount);
      if (inFundy) { setStatus(UNLOCK_MSG); return; }
      if (isAndroid) { location.href = fundyIntent(url); setStatus('Opening Fundy… Already in Fundy? Unlock your wallet, then tap SEND TIP again.'); return; }
      done = true; refresh();
      $('.amts').style.display = 'none'; $('.cust').style.display = 'none'; $('.go').style.display = 'none';
      $('.no').textContent = 'DONE';
      var box = document.createElement('div'); box.className = 'ho';
      if (isIOS) {
        box.innerHTML = '<p>Open this link in <b>Fundy</b> (or any BRC-100 wallet) to send <b>' + fmt(amount) + ' sats</b> to ' + who + '.</p>' +
          '<button type="button" class="btn go" style="width:100%">COPY LINK</button>';
        box.querySelector('button').onclick = function () {
          var b = this;
          (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject()).then(function () { b.textContent = 'COPIED ✓'; }, function () { setStatus(url); });
        };
      } else {
        box.innerHTML = '<p>Scan with your phone to send <b>' + fmt(amount) + ' sats</b> to ' + who + ' from your phone\'s wallet.</p>' +
          '<div class="dtp-qr"></div><p style="font-size:12px;color:#9aa8bd">If it opens in your regular browser, tap <b>OPEN IN FUNDY</b>, then <b>SEND TIP</b>.</p>';
        qrLib().then(function () {
          new window.QRCode(box.querySelector('.dtp-qr'), { text: url, width: 200, height: 200, correctLevel: window.QRCode.CorrectLevel.M });
        }).catch(function (e) { setStatus(errText(e) + ' Link: ' + url, 'bad'); });
      }
      $('.q').parentNode.insertBefore(box, $('.q').nextSibling);
      $('.q').innerHTML = 'Tip <b>' + fmt(amount) + ' sats</b> to ' + who;
      $('.fine').textContent = 'Nothing is paid until you confirm on your phone. Close this when you\'re done.';
      setStatus('');
    }

    $('.go').onclick = function () {
      if (busy || done) return;
      if (hasWallet === false) { handoff(sats); return; }
      busy = true; refresh(); $('.no').disabled = true;
      var amount = sats, cwi, me, intent, rec;
      setStatus('Looking for your wallet…');
      waitWallet().then(function (w) {
        if (!w) { var e = new Error('no-wallet'); e.noWallet = true; throw e; }
        cwi = w;
        if (typeof cwi.createAction !== 'function') throw new Error('This wallet can\'t send payments (no createAction).');
        return checkOwnWallet(cwi, a);
      }).then(function (k) {
        me = k;
        setStatus('Setting up the tip…');
        return api('/api/tips/intent', 'POST', { to_player_id: opts.to_player_id, sats: amount, challenge_id: opts.challenge_id || undefined });
      }).then(function (r) {
        if (!r.ok) throw new Error(r.j.error || ('The tip couldn\'t be set up (HTTP ' + r.status + ').'));
        intent = r.j;
        if (!intent.tip_id || !isKey(intent.recipient_identity_pubkey) || !intent.derivation_prefix || !intent.derivation_suffix)
          throw new Error('The server sent an incomplete tip. Nothing was paid.');
        if (intent.recipient_identity_pubkey.toLowerCase() === me.toLowerCase()) throw new Error('That\'s your own wallet. Nothing was paid.');
        return Promise.all([loadBsv(), cwi.getPublicKey({ protocolID: PROTO, keyID: intent.derivation_prefix + ' ' + intent.derivation_suffix,
                                                           counterparty: intent.recipient_identity_pubkey })]);
      }).then(function (x) {
        var pub = x[1] && x[1].publicKey;
        if (!isKey(pub)) throw new Error('The wallet couldn\'t derive the tip address. Nothing was paid.');
        setStatus('Approve the payment in your wallet…');
        return cwi.createAction({
          description: 'DSDA tip to ' + String(opts.to_handle || '').slice(0, 24),
          outputs: [{ lockingScript: p2pkhHex(x[0], pub), satoshis: amount, outputDescription: 'DSDA tip',
                      customInstructions: JSON.stringify({ derivationPrefix: intent.derivation_prefix, derivationSuffix: intent.derivation_suffix,
                                                           payee: intent.recipient_identity_pubkey }) }],
          labels: ['dsda-tip'],
          // Broadcast BEFORE returning. With the default delayed broadcast the
          // wallet hands back the signed tx and sends it in the background, so
          // closing the app right after left a tip "paid" here but never on the
          // network (seen on staging: WoC 404, tipper's change stuck "sending").
          options: { randomizeOutputs: false, acceptDelayedBroadcast: false }
        });
      }).then(function (res) {
        if (!res || !res.txid) throw new Error('The wallet didn\'t send the payment.');
        // A non-delayed send reports per-tx results; anything but success means the
        // network didn't take it, so nothing is recorded (the wallet releases its coins).
        var swr = (res.sendWithResults || []).filter(function (x) { return x && x.txid === res.txid; })[0];
        if (swr && swr.status && swr.status !== 'unproven' && swr.status !== 'sending')
          throw new Error('The network didn\'t accept the payment (' + swr.status + '). Nothing was recorded; check your wallet balance.');
        // From here the sats have LEFT the wallet: never report "nothing was paid".
        if (!res.tx) {
          done = true;
          setStatus('Paid (tx ' + res.txid.slice(0, 10) + '…), but the wallet didn\'t hand back the transaction, so ' + (opts.to_handle || 'they') + ' can\'t collect it yet. Screenshot this and tell Bender.', 'bad');
          return;
        }
        rec = { tip_id: intent.tip_id, txid: res.txid, beef: toHex(res.tx), output_index: 0, sender_identity_key: me,
                sats: amount, to_handle: opts.to_handle || '', at: Date.now() };
        queueUnsent(rec);                                  // safe until the Worker confirms
        setStatus('Paid. Recording the tip…');
        return sendWithRetry(rec).then(function (r) {
          done = true;
          if (r.ok) {
            saveUnsent(loadUnsent().filter(function (z) { return z.tip_id !== rec.tip_id; }));
            setStatus('✓ Tipped ' + fmt(amount) + ' sats to ' + (opts.to_handle || 'them') + '. They collect it from their player card.', 'ok');
            window.dispatchEvent(new CustomEvent('DSDA:tip-sent', { detail: { tip_id: rec.tip_id, sats: amount, to: opts.to_handle } }));
          } else {
            setStatus('Paid on-chain (tx ' + rec.txid.slice(0, 10) + '…). The record didn\'t save yet (' + (r.j.error || 'HTTP ' + r.status) +
                      '). It retries automatically next time you open the arcade.', 'bad');
          }
        });
      }).catch(function (e) {
        if (e && e.noWallet) { hasWallet = false; busy = false; $('.no').disabled = false; handoff(amount); return; }
        setStatus(errText(e), 'bad');
      }).then(function () {
        busy = false; $('.no').disabled = false;
        if ($('.no').textContent !== 'DONE') $('.no').textContent = done ? 'CLOSE' : 'CANCEL';
        refresh();
      });
    };
  }

  // Arrived from a handoff link: open the sheet pre-filled, then strip the
  // params so a reload or a shared screenshot of the URL doesn't re-open it.
  function openFromLink() {
    var q; try { q = new URL(location.href).searchParams; } catch (e) { return; }
    var to = q.get('tip_to');
    if (!to || !/^[A-Za-z0-9_-]{1,80}$/.test(to)) return;
    var o = { to_player_id: to, sats: q.get('tip_sats'), challenge_id: q.get('tip_ch') || undefined, fromLink: true };
    if (o.challenge_id) o.label = '💸 GG';
    try {
      var u = new URL(location.href); HO_KEYS.forEach(function (k) { u.searchParams.delete(k); });
      history.replaceState(history.state, '', u.toString());
    } catch (e) {}
    // The recipient's name comes from the server, never from the link, so a
    // crafted link can't show one player's name over another player's id.
    api('/api/account/profile/' + encodeURIComponent(to), 'GET', null, false).then(function (r) {
      var p = r.ok && r.j && r.j.profile;
      if (!p || String(p.id) !== String(to)) return;
      o.to_handle = p.handle || undefined;
      open(o);
    });
  }

  /* ---------------- recipient: tips to collect ---------------- */
  // el: container on the OWNER's card. Renders one row per sent-but-uncollected tip.
  function renderPending(el) {
    if (!el || !tok()) return Promise.resolve(0);
    css();
    return api('/api/tips/pending').then(function (r) {
      el.innerHTML = '';
      var list = (r.ok && (r.j.tips || r.j.pending)) || [];
      if (!list.length) { el.style.display = 'none'; return 0; }
      el.style.display = '';
      var left = list.slice();
      var h = document.createElement('div'); h.className = 'k';
      var head = function () {
        var total = left.reduce(function (s, t) { return s + (+t.sats || 0); }, 0);
        h.innerHTML = left.length ? '<span>💸 TIPS TO COLLECT</span><span>' + fmt(total) + ' sats · ' + left.length + '</span>'
                                  : '<span>💸 TIPS COLLECTED</span><span>all in your wallet ✓</span>';
      };
      head();
      el.appendChild(h);
      list.forEach(function (t) {
        el.appendChild(pendingRow(t, function () { left = left.filter(function (x) { return x !== t; }); head(); }));
      });
      return list.length;
    });
  }
  function pendingRow(t, onCollected) {
    var row = document.createElement('div'); row.className = 'dtp-pend';
    row.innerHTML = '<div class="t">💸 <b>' + esc(t.from_handle || 'someone') + '</b> tipped you ' + fmt(t.sats) + ' sats</div>' +
      '<button type="button">COLLECT</button><div class="m"></div>';
    var btn = row.querySelector('button'), m = row.querySelector('.m');
    function say(s, cls) { m.textContent = s || ''; m.className = 'm' + (cls ? ' ' + cls : ''); }
    var noWallet = false;
    waitWallet().then(function (w) { if (!w && !btn.disabled) { noWallet = true; btn.textContent = '📱 COLLECT ON PHONE'; } });
    btn.onclick = function () {
      if (noWallet) { m.className = 'm'; phoneHandoff(m, 'your tips'); return; }
      var a = acc(), cwi;
      sfxPrime();
      btn.disabled = true; btn.textContent = 'Checking wallet…'; say('');
      waitWallet().then(function (w) {
        if (!w) { var ne = new Error('no-wallet'); ne.noWallet = true; throw ne; }
        cwi = w;
        if (typeof cwi.internalizeAction !== 'function') throw new Error('This wallet can\'t collect payments (no internalizeAction).');
        return checkOwnWallet(cwi, a);
      }).then(function () {
        if (!t.beef || typeof t.output_index !== 'number' || !isKey(t.sender_identity_key))
          throw new Error('This tip is missing payment data. Ask Bender to check tip ' + String(t.tip_id || '').slice(0, 8) + '.');
        btn.textContent = 'Approve in wallet…';
        var args = function (txBytes) {
          return { tx: txBytes,
                   outputs: [{ outputIndex: t.output_index, protocol: 'wallet payment',
                               paymentRemittance: { derivationPrefix: t.derivation_prefix, derivationSuffix: t.derivation_suffix, senderIdentityKey: t.sender_identity_key } }],
                   description: 'DSDA tip from ' + String(t.from_handle || '').slice(0, 24),
                   labels: ['dsda-tip'] };
        };
        return Promise.resolve(cwi.internalizeAction(args(fromHex(String(t.beef).trim())))).catch(function (e) {
          // The wallet only takes a BEEF whose every ancestor ends in a merkle
          // proof. If the stored one doesn't (an unconfirmed parent the tipper's
          // tool left out), fetch the tx's BEEF from WhatsOnChain, which carries
          // the proofs, wrap it as AtomicBEEF and try once more (same as the
          // bounty Collect).
          if (!/atomic beef|exactly framed|dependency|beef/i.test(errText(e)) || !/^[0-9a-f]{64}$/i.test(t.txid || '')) throw e;
          btn.textContent = 'Fetching proof…';
          return fetch('https://api.whatsonchain.com/v1/bsv/main/tx/' + t.txid + '/beef').then(function (r) {
            if (!r.ok) throw new Error('This tip\'s payment isn\'t collectable yet (no proof from WhatsOnChain, ' + r.status + '). Try again after the next block.');
            return r.text();
          }).then(function (beefHex) {
            beefHex = String(beefHex).trim().replace(/^"|"$/g, '');
            var atomic = [1, 1, 1, 1].concat(fromHex(t.txid).reverse(), fromHex(beefHex));
            btn.textContent = 'Approve in wallet…';
            return cwi.internalizeAction(args(atomic));
          });
        });
      }).then(function (res) {
        if (!res || res.accepted === false) throw new Error('The wallet didn\'t accept the payment.');
        sfxPlay();
        btn.textContent = '✓ COLLECTED'; say('In your wallet now. Saving…', 'ok');
        if (onCollected) try { onCollected(); } catch (e) {}
        return api('/api/tips/' + encodeURIComponent(t.tip_id) + '/collected', 'POST', { txid: t.txid || undefined }).then(function (r) {
          say(r.ok ? '✓ ' + fmt(t.sats) + ' sats collected.' : '✓ In your wallet. (The arcade will catch up: ' + (r.j.error || 'HTTP ' + r.status) + ')', 'ok');
          window.dispatchEvent(new CustomEvent('DSDA:tip-collected', { detail: { tip_id: t.tip_id, sats: t.sats } }));
        });
      }).catch(function (e) {
        if (e && e.noWallet) { noWallet = true; btn.disabled = false; btn.textContent = '📱 COLLECT ON PHONE'; m.className = 'm'; phoneHandoff(m, 'your tips'); return; }
        btn.disabled = false; btn.textContent = 'COLLECT';
        say('Collect failed: ' + errText(e) + ' (' + new Date().toLocaleTimeString() + ')', 'bad');
      });
    };
    return row;
  }

  /* ---------------- public: sats won / tips (any card) ---------------- */
  /* ---------------- units: SATS / BSV / local fiat ----------------
     Toggle on the SATS ON-CHAIN header, remembered per browser. Fiat currency
     follows the browser's region (CAD in Canada, EUR in the euro area, …,
     USD otherwise). Price: CoinGecko, cached 10 min; with no price the toggle
     simply skips the fiat step. Display only — every amount stays in sats. */
  var UNIT_KEY = 'dsda-sats-unit', PRICE_KEY = 'dsda-bsv-price';
  var EUR = 'AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK';
  function fiatCode() {
    var langs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en-US']);
    for (var i = 0; i < langs.length; i++) {
      var m = /[-_]([A-Za-z]{2})$/.exec(langs[i] || ''); if (!m) continue;
      var c = m[1].toUpperCase();
      if (c === 'CA') return 'CAD'; if (c === 'GB') return 'GBP'; if (c === 'AU') return 'AUD'; if (c === 'NZ') return 'NZD';
      if (c === 'JP') return 'JPY'; if (c === 'CH') return 'CHF'; if (c === 'IN') return 'INR'; if (c === 'BR') return 'BRL';
      if (c === 'MX') return 'MXN'; if (c === 'ZA') return 'ZAR'; if (EUR.indexOf(c) >= 0) return 'EUR';
      if (c === 'US') return 'USD';
    }
    return 'USD';
  }
  var priceP = null;
  function bsvPrice(code) {
    var lc = code.toLowerCase();
    try {
      var c = JSON.parse(localStorage.getItem(PRICE_KEY) || 'null');
      if (c && c.code === code && c.v > 0 && Date.now() - c.at < 600000) return Promise.resolve(c.v);
    } catch (e) {}
    if (priceP) return priceP;
    priceP = fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin-cash-sv&vs_currencies=' + lc)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var v = j && j['bitcoin-cash-sv'] && +j['bitcoin-cash-sv'][lc];
        priceP = null;
        if (!(v > 0)) return null;
        try { localStorage.setItem(PRICE_KEY, JSON.stringify({ code: code, v: v, at: Date.now() })); } catch (e) {}
        return v;
      }, function () { priceP = null; return null; });
    return priceP;
  }
  function getUnit() { try { var u = localStorage.getItem(UNIT_KEY); return u === 'bsv' || u === 'fiat' ? u : 'sats'; } catch (e) { return 'sats'; } }
  function setUnit(u) { try { localStorage.setItem(UNIT_KEY, u); } catch (e) {} }
  // [value, unit label] for an amount in sats
  function money(sats, unit, price, code) {
    sats = +sats || 0;
    if (unit === 'bsv') {
      var b = sats / 1e8;
      return [b === 0 ? '0' : b.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''), 'BSV'];
    }
    if (unit === 'fiat' && price > 0) {
      var f = sats / 1e8 * price, txt;
      try {
        var nf = new Intl.NumberFormat(undefined, { style: 'currency', currency: code,
          minimumFractionDigits: f > 0 && f < 1 ? 2 : 0, maximumFractionDigits: f >= 100 ? 0 : (f > 0 && f < 0.01 ? 4 : 2) });
        txt = (f > 0 && f < 0.0001) ? '<' + nf.format(0.0001) : nf.format(f);
      } catch (e) { txt = f.toFixed(2); }
      return [txt, code];
    }
    return [fmt(sats), 'SATS'];
  }

  function renderSats(el, playerId, fresh) {
    if (!el || !playerId) return Promise.resolve(null);
    css();
    return api('/api/player/' + encodeURIComponent(playerId) + '/sats' + (fresh ? '?t=' + Date.now() : ''), 'GET', null, false).then(function (r) {
      if (!r.ok) { el.style.display = 'none'; return null; }
      var j = r.j || {}, won = j.won || {}, tips = j.tips || {};
      var any = (+won.sats || 0) + (+tips.received_sats || 0) + (+tips.sent_sats || 0);
      // Always shown: zeros are a nudge (tip them, win a bounty), not something to hide.
      el.style.display = '';
      var code = fiatCode(), unit = getUnit(), price = null;
      function draw() {
        var u = (unit === 'fiat' && !(price > 0)) ? 'sats' : unit;
        function cell(icon, k, v, n) {
          var m = money(v, u, price, code);
          return '<div class="dtp-sat"><div class="v">' + esc(m[0]) + '<small>' + esc(m[1]) + '</small></div><div class="k">' + icon + ' ' + k + '</div><div class="n">' + n + '</div></div>';
        }
        var wc = +won.count || 0, rc = +tips.received_count || 0, sc = +tips.sent_count || 0;
        var label = u === 'bsv' ? 'BSV' : u === 'fiat' ? code : 'SATS';
        var html = '<div class="k"><span>SATS ON-CHAIN</span><button type="button" class="dtp-unit" title="Show in sats, BSV or ' + code + '">' + label + ' ⇄</button></div><div class="dtp-sats">' +
          cell('🏆', 'SATS WON', won.sats, wc + (wc === 1 ? ' bounty' : ' bounties')) +
          cell('💸', 'TIPS RECEIVED', tips.received_sats, rc + (rc === 1 ? ' tip' : ' tips')) +
          cell('🤝', 'TIPPED OTHERS', tips.sent_sats, sc + (sc === 1 ? ' tip' : ' tips')) + '</div>';
        var items = (won.items || []).filter(function (w) { return w && /^[0-9a-f]{64}$/i.test(w.payout_txid || ''); });
        if (items.length) {
          html += '<div class="dtp-wins">' + items.slice(0, 6).map(function (w) {
            var d = w.paid_at ? new Date(+w.paid_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
            var m = money(w.sats, u, price, code);
            var nft = w.nft_image ? '<a href="' + esc(w.nft_image) + '" target="_blank" rel="noopener" title="Trophy NFT — click to view"><img class="dtp-wins-nft" src="' + esc(w.nft_image) + '" alt="trophy NFT" loading="lazy"></a>' : '';
            return '<div>🏆 ' + esc(w.game || 'Bounty') + ' · ' + esc(m[0]) + ' ' + esc(m[1] === 'SATS' ? 'sats' : m[1]) + (d ? ' · ' + esc(d) : '') +
              ' · ' + nft + '<a href="https://whatsonchain.com/tx/' + esc(w.payout_txid) + '" target="_blank" rel="noopener">payout tx ↗</a></div>';
          }).join('') + '</div>';
        }
        if (!any) html += '<div class="dtp-rate" style="text-align:center">No sats yet. Win a bounty or send the first tip 💸</div>';
        if (u === 'fiat') html += '<div class="dtp-rate">1 BSV ≈ ' + esc(money(1e8, 'fiat', price, code)[0]) + ' · CoinGecko</div>';
        el.innerHTML = html;
        el.querySelector('.dtp-unit').onclick = function () {
          var next = unit === 'sats' ? 'bsv' : unit === 'bsv' ? 'fiat' : 'sats';
          unit = next; setUnit(next);
          if (next === 'fiat' && !(price > 0)) {
            this.textContent = '… ⇄';
            bsvPrice(code).then(function (v) { price = v; if (!(v > 0)) { unit = 'sats'; setUnit('sats'); } draw(); });
          } else draw();
        };
      }
      if (unit === 'fiat') bsvPrice(code).then(function (v) { price = v; draw(); }); else draw();
      return j;
    });
  }

  /* ---------------- Trophy case (bounty wins) ----------------
     One card per paid/collected bounty on the profile's TROPHIES tab:
     bounty name, prize, payout date, clickable payout txid, and the trophy
     NFT (1Sat ordinal) as a little icon beside the txid — when minted.
     Data: the same public /api/player/:id/sats as renderSats (owner +
     public views), so no auth is needed. */
  function trophyName(w) {
    if (w.note) return w.note;
    var g = String(w.game || 'bounty').replace(/[-_]/g, ' ');
    return g.charAt(0).toUpperCase() + g.slice(1) + ' Bounty';
  }
  function renderTrophyCase(el, playerId) {
    if (!el || !playerId) return Promise.resolve(null);
    return api('/api/player/' + encodeURIComponent(playerId) + '/sats', 'GET', null, false).then(function (r) {
      var items = (((r.ok && r.j) || {}).won || {}).items || [];
      items = items.filter(function (w) { return w && /^[0-9a-f]{64}$/i.test(w.payout_txid || ''); });
      var box = el.querySelector('.tc-list');
      if (!box) { box = document.createElement('div'); box.className = 'tc-list'; el.appendChild(box); }
      box.innerHTML = items.map(function (w) {
        var d = w.paid_at ? new Date(+w.paid_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
        var art = '', nft = '';
        if (w.nft_image) {
          // Left-side card art: the trophy NFT, spanning the text block's height.
          art = '<a class="tc-art" href="' + esc(w.nft_image) + '" target="_blank" rel="noopener" title="Trophy NFT — click to view">' +
                '<img class="tc-nft" src="' + esc(w.nft_image) + '" alt="trophy NFT" loading="lazy"></a>';
        } else if (w.nft_txid) {
          nft = '<a href="https://whatsonchain.com/tx/' + esc(w.nft_txid) + '" target="_blank" rel="noopener" title="Trophy NFT on-chain">🖼</a>';
        } else if (/trophy nft/i.test(w.note || '')) {
          nft = '<span class="tc-pending" title="The trophy NFT mints after the payout lands">🏅 trophy NFT — minting</span>';
        }
        return '<div class="tc-card">' + art +
          '<div class="tc-body">' +
          '<div class="tc-name">🏆 ' + esc(trophyName(w)) + '</div>' +
          '<div class="tc-amt"><b>' + fmt(w.sats) + ' sats</b>' + (d ? ' · ' + esc(d) : '') + '</div>' +
          '<div class="tc-txid"><a href="https://whatsonchain.com/tx/' + esc(w.payout_txid) + '" target="_blank" rel="noopener">' + esc(w.payout_txid) + '</a>' + nft + '</div>' +
          '</div></div>';
      }).join('');
      var slot = el.querySelector('.tc-slot');
      if (slot) slot.style.display = items.length ? 'none' : '';
      return items;
    }, function () { return []; });
  }

  // Public collected tips (e.g. GG tips on a settled challenge).
  function renderPublic(el, q) {
    if (!el) return Promise.resolve([]);
    css();
    q = q || {};
    var qs = q.challenge_id ? '?challenge_id=' + encodeURIComponent(q.challenge_id) : '';
    return api('/api/tips/public' + qs, 'GET', null, false).then(function (r) {
      var list = ((r.ok && r.j.tips) || []).filter(function (t) { return !q.challenge_id || t.challenge_id === q.challenge_id; });
      if (!list.length) { el.style.display = 'none'; return list; }
      el.style.display = '';
      el.innerHTML = '<div class="dtp-pub">' + list.slice(0, 12).map(function (t) {
        return '<div>💸 <b>' + esc(t.from_handle) + '</b> tipped <b>' + esc(t.to_handle) + '</b> ' + fmt(t.sats) + ' sats' +
          (q.challenge_id ? ' · GG' : '') + '</div>';
      }).join('') + '</div>';
      return list;
    });
  }

  window.DSDA.tips = { __tips: true, open: open, renderPending: renderPending, renderSats: renderSats,
                       renderTrophyCase: renderTrophyCase,
                       renderPublic: renderPublic, flushUnsent: flushUnsent, CAP: CAP,
                       sfxPrime: sfxPrime, sfxPlay: sfxPlay, waitWallet: waitWallet, phoneHandoff: phoneHandoff };

  // A tip that was paid but not recorded last time: deliver it now.
  if (tok() && loadUnsent().length) setTimeout(flushUnsent, 1200);

  function scrollToCollect() {
    var q; try { q = new URL(location.href); } catch (e) { return; }
    if (q.searchParams.get('collect') !== '1') return;
    try { q.searchParams.delete('collect'); history.replaceState(history.state, '', q.toString()); } catch (e) {}
    var n = 0;
    (function look() {
      var el = document.querySelector('.bounty-clone, .dtp-pend');
      if (el) return el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (++n < 40) setTimeout(look, 250);
    })();
  }
  function onReady() { setTimeout(openFromLink, 300); scrollToCollect(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady);
  else onReady();
})();
