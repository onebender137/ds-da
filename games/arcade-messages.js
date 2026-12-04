/* arcade-messages.js — profile console MESSAGES tab (Phase 3)
 * Thread list + thread sheet + quick-chat chips + free text (via osk.js).
 *
 * API (board Worker, /api/messages*):
 *   GET    /api/messages                          -> {threads:[{id,handle,avatar,unread,last:{kind,body,created_at,mine}|null}]}
 *   GET    /api/messages/:id?before=              -> {messages:[{id,from_id,kind,body,created_at}]} (newest last)
 *   POST   /api/messages/:id   {kind:'text',body} | {kind:'quick',body:'gg'}
 *   POST   /api/messages/:id/read                 -> mark incoming read
 *   DELETE /api/messages/:id                      -> delete conversation (both sides)
 *   GET    /api/inbox/count                       -> {unread_messages, friend_requests}
 *
 * Safety: bodies rendered with textContent ONLY (XSS line). The innerHTML=''
 * calls below are CLEARS (empty string), never untrusted content — children
 * are appended via createElement/textContent. ds-da.ca links auto-link; other
 * URLs stay plain text. Quick keys: server whitelist.
 *
 * Pads: D-pad up = quick-chat chips, A = send, Y = on-screen keyboard,
 * B = close. Touch/physical keyboard keep native input. Polls the open
 * thread every 10 s; the inbox badge rides the 90 s notifier tick.
 */
(function () {
  'use strict';

  // ---- quick-chat presets (server whitelist; label is client-rendered) ----
  var QUICK = [
    { key: 'gg',      label: 'GG 🤝' },
    { key: 'rematch', label: 'Rematch?' },
    { key: 'beat',    label: 'Beat that 😤' },
    { key: 'nice',    label: 'Nice run!' },
    { key: 'lol',     label: 'LOL' },
    { key: 'brb',     label: 'BRB' },
    { key: 'on',      label: 'Hop on?' },
    { key: 'ty',      label: 'Thanks for the tip 💸' }
  ];

  var POLL_THREAD_MS = 10000;   // open-thread poll
  var POLL_INBOX_MS  = 90000;   // inbox badge (notifier tick)
  var MAX_BODY = 280;

  var S = {
    account: null, isOwner: false,
    openId: null, openName: '', openPfp: '',
    lastTs: 0,               // newest message ts in the open thread (dedupe poll)
    chipIndex: -1,           // -1 = input, >=0 = quick-chip index
    pollThread: null, pollInbox: null,
    threadEl: null
  };

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt != null) e.textContent = txt;
    return e;
  }

  // ---- API ----
  function msApi(path, method, body) {
    var base = (window.DSDA_API_BASE || '') + '/api';
    // the Worker authenticates with the Bearer session token (same as friends/tips) — not cookies.
    // (credentials:'include' would also make every response fail CORS: the Worker doesn't allow credentials)
    var tok = ''; try { tok = (window.DSDA && DSDA.account && DSDA.account.getToken && DSDA.account.getToken()) || localStorage.getItem('dsda-token') || ''; } catch (e) {}
    var opts = { method: method || 'GET', cache: 'no-store', headers: { 'Accept': 'application/json' } };
    if (tok) opts.headers['Authorization'] = 'Bearer ' + tok;
    if (body != null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(base + path, opts).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, j: j }; },
        function () { return { status: r.status, j: {} }; });
    });
  }

  // ---- text rendering (textContent only; ds-da.ca links auto-link) ----
  function renderBody(body) {
    var frag = document.createDocumentFragment();
    // split on ds-da.ca URLs only
    var re = /(https?:\/\/ds-da\.ca\/[^\s]+)/g;
    var last = 0, m;
    while ((m = re.exec(body)) !== null) {
      if (m.index > last) frag.appendChild(document.createTextNode(body.slice(last, m.index)));
      var a = el('a', 'ms-link');
      a.href = m[1]; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = m[1].replace(/^https?:\/\//, '');
      frag.appendChild(a);
      last = m.index + m[1].length;
    }
    if (last < body.length) frag.appendChild(document.createTextNode(body.slice(last)));
    return frag;
  }

  function fmtTime(ts) {
    var d = new Date(Number(ts));   // the Worker sends epoch ms
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // ---- avatars: same sources as the rest of the arcade (no third-party image services) ----
  function msAvatarSrc(id, avatar) {
    var av = typeof avatar === 'string' ? avatar : '';
    if (av.indexOf('img:') === 0 && id) return (window.DSDA_API_BASE || '') + '/api/account/avatar/' + encodeURIComponent(id) + '?v=' + encodeURIComponent(av.slice(4));
    return '';
  }
  function msInitials(name) { return (String(name || '??').replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase()) || '??'; }
  function msPreview(last) {
    if (!last) return 'Say hi 👋';
    var txt = last.kind === 'quick' ? quickLabel(last.body) : last.kind === 'system' ? msSystemText(last.body) : String(last.body || '');
    return (last.mine ? 'You: ' : '') + txt;
  }

  // ---- thread list ----
  function msLoadThreads() {
    return msApi('/messages', 'GET').then(function (res) {
      var list = $('ms-threadlist');
      if (!list) return;
      list.innerHTML = '';
      var threads = (res.j && res.j.threads) || [];
      $('ms-empty').hidden = threads.length > 0;
      threads.forEach(function (t) {
        var row = el('button', 'ms-row');
        row.type = 'button';
        row.setAttribute('data-pad-x', '💬 MESSAGE');
        row.setAttribute('data-ms-id', t.id);
        var src = msAvatarSrc(t.id, t.avatar), pfp;
        if (src) { pfp = el('img', 'ms-row-pfp'); pfp.src = src; pfp.alt = ''; }
        else pfp = el('span', 'ms-row-pfp ms-ini', msInitials(t.handle));
        row.appendChild(pfp);
        var mid = el('div', 'ms-row-mid');
        mid.appendChild(el('b', 'ms-row-name', t.handle || '??'));
        mid.appendChild(el('span', 'ms-row-prev', msPreview(t.last)));
        row.appendChild(mid);
        if (t.unread > 0) row.appendChild(el('span', 'ms-row-unread', String(t.unread)));
        row.onclick = function () { msOpenThread(t.id, t.handle, src); };
        list.appendChild(row);
      });
    }).catch(function () {});
  }

  // ---- thread sheet ----
  function msOpenThread(playerId, name, pfp) {
    S.openId = playerId; S.openName = name || playerId; S.openPfp = pfp || '';
    S.chipIndex = -1; S.lastTs = 0;
    var sheet = $('ms-sheet');
    if (!sheet) return;
    var box0 = $('ms-msgs'); if (box0) box0.innerHTML = '';   // never show the previous chat while this one loads
    sheet.classList.add('on');
    $('ms-sheet-name').textContent = S.openName;
    var pfpImg = $('ms-sheet-pfp');
    if (S.openPfp) { pfpImg.src = S.openPfp; pfpImg.style.visibility = ''; }
    else { pfpImg.removeAttribute('src'); pfpImg.style.visibility = 'hidden'; }
    // render quick chips
    var chips = $('ms-chips');
    chips.innerHTML = '';
    QUICK.forEach(function (q, i) {
      var c = el('button', 'ms-chip', q.label);
      c.type = 'button';
      c.setAttribute('data-chip', String(i));
      c.onclick = function () { msQuick(q.key); };
      chips.appendChild(c);
    });
    msLoadMessages(null);
    // mark read
    msApi('/messages/' + playerId + '/read', 'POST').then(function () {
      msUpdateBadge();
    }).catch(function () {});
    startThreadPoll();
    if (window.DSDAGamepad && DSDAGamepad.setMode) DSDAGamepad.setMode('messages-thread');
  }

  function msCloseThread() {
    S.openId = null; S.chipIndex = -1;
    var sheet = $('ms-sheet');
    if (sheet) sheet.classList.remove('on');
    stopThreadPoll();
    msLoadThreads();   // refresh previews/unread
    if (window.DSDAGamepad && DSDAGamepad.setMode) DSDAGamepad.setMode('tab');
  }

  function msLoadMessages(before) {
    var forId = S.openId;                 // the conversation this request belongs to
    if (!forId) return;
    var qs = before ? '?before=' + encodeURIComponent(before) : '';
    msApi('/messages/' + forId + qs, 'GET').then(function (res) {
      if (S.openId !== forId) return;     // you switched chats while this was loading — drop it
      var box = $('ms-msgs');
      if (!box) return;
      var msgs = (res.j && res.j.messages) || [];
      if (!before) {
        // a fresh load ALWAYS replaces what's on screen, even when this chat is empty
        // (it used to clear only if there were messages, so the last chat's bubbles stayed up)
        box.innerHTML = '';
        if (!msgs.length) box.appendChild(el('div', 'ms-empty-thread', 'No messages yet — say hi 👋'));
      }
      msgs.forEach(function (m) {
        if (m.created_at > S.lastTs) S.lastTs = m.created_at;
        box.appendChild(msBubble(m));
      });
      box.scrollTop = box.scrollHeight;
    }).catch(function () {});
  }

  function msBubble(m) {
    var mine = m.from_id === S.account;
    var b = el('div', 'ms-bubble' + (mine ? ' ms-mine' : ' ms-theirs'));
    if (m.kind === 'system') {
      b = el('div', 'ms-syscard');
      b.textContent = msSystemText(m.body);
      return b;
    }
    // quick-chats are stored as their key (gg, rematch…) — show the label on BOTH sides
    b.appendChild(m.kind === 'quick' ? document.createTextNode(quickLabel(m.body)) : renderBody(m.body));
    b.appendChild(el('span', 'ms-bubble-t', fmtTime(m.created_at)));
    return b;
  }

  function msSystemText(body) {
    try {
      var o = JSON.parse(body);
      if (o.type === 'tip') return '💸 ' + (o.from_name || 'A friend') + ' tipped you ' + (o.amount || 0) + ' sats';
      if (o.type === 'challenge') return '🎮 ' + (o.from_name || 'A friend') + ' invited you to ' + (o.game || 'a challenge');
      if (o.type === 'bounty') return '🏆 ' + (o.from_name || 'A friend') + ' won a bounty';
      return body;
    } catch (e) { return body; }
  }

  // ---- send ----
  function msSend(kind, body) {
    if (!S.openId) return;
    body = (body || '').trim().slice(0, MAX_BODY);
    if (!body) return;
    var sentTo = S.openId;
    msApi('/messages/' + sentTo, 'POST', { kind: kind, body: body }).then(function (res) {
      if (res.j && res.j.ok && S.openId !== sentTo) { msLoadThreads(); return; }   // switched chats mid-send
      if (res.j && res.j.ok) {
        var emp = $('ms-msgs') && $('ms-msgs').querySelector('.ms-empty-thread'); if (emp) emp.remove();
        // echo from local state (the API returns message:null when blocked,
        // so we render the bubble from the typed text — no missing echo)
        var box = $('ms-msgs');
        var m = { from_id: S.account, kind: kind, body: kind === 'quick' ? quickLabel(body) : body, created_at: Date.now() };
        box.appendChild(msBubble(m));
        S.lastTs = m.created_at;
        box.scrollTop = box.scrollHeight;
        $('ms-input').value = '';
        msLoadThreads();
      } else if (res.status === 429) {
        msToast('⏳', 'Slow down', 'Rate limit — try again in a minute');
      } else {
        msToast('⚠️', 'Not sent', (res.j && res.j.error) || 'Try again');
      }
    }).catch(function () { msToast('⚠️', 'Not sent', 'Network error'); });
  }

  function quickLabel(key) {
    var q = QUICK.filter(function (x) { return x.key === key; })[0];
    return q ? q.label : key;
  }

  function msQuick(key) { msSend('quick', key); }

  function msTextSend() {
    var inp = $('ms-input');
    if (inp && inp.value.trim()) msSend('text', inp.value);
  }

  function msDeleteThread() {
    if (!S.openId) return;
    if (!confirm('Delete this conversation for both of you?')) return;
    msApi('/messages/' + S.openId, 'DELETE').then(function () {
      msCloseThread();
    }).catch(function () {});
  }

  // ---- polling ----
  function startThreadPoll() {
    stopThreadPoll();
    S.pollThread = setInterval(function () {
      if (S.openId) msLoadMessages(null);
    }, POLL_THREAD_MS);
  }
  function stopThreadPoll() { if (S.pollThread) { clearInterval(S.pollThread); S.pollThread = null; } }

  function msPollInbox() {
    msApi('/inbox/count', 'GET').then(function (res) {
      var n = (res.j && res.j.unread_messages) || 0;
      msUpdateBadge(n);
      // toast for new unread (not while in that thread)
      if (n > 0 && S._lastInbox != null && n > S._lastInbox) {
        msLoadThreads().then(function () {
          // find the newest unread thread not currently open
        });
      }
      S._lastInbox = n;
    }).catch(function () {});
  }
  function msStartInboxPoll() {
    stopInboxPoll();
    msPollInbox();
    S.pollInbox = setInterval(msPollInbox, POLL_INBOX_MS);
  }
  function stopInboxPoll() { if (S.pollInbox) { clearInterval(S.pollInbox); S.pollInbox = null; } }

  // ---- badge ----
  function msUpdateBadge(n) {
    if (n == null) {
      // recompute from the thread list
      msApi('/inbox/count', 'GET').then(function (res) {
        setBadge((res.j && res.j.unread_messages) || 0);
      }).catch(function () {});
      return;
    }
    setBadge(n);
  }
  function setBadge(n) {
    var tab = $('tab-messages');
    if (!tab) return;
    var existing = tab.querySelector('.ms-badge');
    if (n > 0) {
      if (existing) { existing.textContent = n > 99 ? '99+' : String(n); }
      else {
        var b = el('span', 'ms-badge', n > 99 ? '99+' : String(n));
        tab.appendChild(b);
      }
      tab.classList.add('has-badge');
    } else {
      if (existing) existing.remove();
      tab.classList.remove('has-badge');
    }
  }

  // ---- toast (reuses the console toast if present, else a local one) ----
  function msToast(icon, title, sub) {
    if (window.DSDA && DSDA.toast) { DSDA.toast(icon, title, sub); return; }
    var t = el('div', 'ms-toast' + (sub ? ' ms-toast-sub' : ''));
    t.appendChild(el('span', 'ms-toast-e', icon));
    t.appendChild(el('b', 'ms-toast-t', title));
    if (sub) t.appendChild(el('span', 'ms-toast-s', sub));
    document.body.appendChild(t);
    void t.offsetWidth;
    setTimeout(function () { t.classList.add('on'); }, 20);
    setTimeout(function () { t.classList.remove('on'); setTimeout(function () { t.remove(); }, 400); }, 3800);
  }

  // ---- gamepad: D-pad up = chips, A = send, Y = keyboard, B = close ----
  function msHandlePad(btn) {
    if (!S.openId) return false;
    if (btn === 'up') {
      S.chipIndex = (S.chipIndex + 1) % (QUICK.length + 1);   // -1->0 ... -> input
      msHighlightChip(S.chipIndex >= 0 ? S.chipIndex : null);
      return true;
    }
    if (btn === 'down') {
      S.chipIndex = (S.chipIndex - 1 + (QUICK.length + 1)) % (QUICK.length + 1);
      msHighlightChip(S.chipIndex >= 0 ? S.chipIndex : null);
      return true;
    }
    if (btn === 'a') {
      if (S.chipIndex >= 0) msQuick(QUICK[S.chipIndex].key);
      else msTextSend();
      return true;
    }
    if (btn === 'y') {
      var inp = $('ms-input');
      if (inp) { if (window.OSK) OSK.open(inp); else inp.focus(); }
      return true;
    }
    if (btn === 'b') { msCloseThread(); return true; }
    return false;
  }
  function msHighlightChip(idx) {
    var chips = $('ms-chips');
    if (!chips) return;
    Array.prototype.forEach.call(chips.children, function (c, i) {
      c.classList.toggle('on', i === idx);
    });
    if (idx == null) $('ms-input').classList.add('on');
    else $('ms-input').classList.remove('on');
  }

  // ---- init ----
  function msInit(account, isOwner) {
    S.account = account; S.isOwner = isOwner;
    // the conversation sheet must sit at the top level: inside the dashboard it inherits that
    // container's stacking layer and slides UNDER the fixed system bar whatever its z-index
    var sh = $('ms-sheet'); if (sh && sh.parentNode !== document.body) document.body.appendChild(sh);
    // bind input
    var inp = $('ms-input');
    if (inp) {
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); msTextSend(); }
        if (e.key === 'Escape') msCloseThread();
      });
      inp.addEventListener('focus', function () {
        if (window.DSDAGamepad && DSDAGamepad.padActive && window.OSK) OSK.open(inp);
      });
    }
    if ($('ms-send')) $('ms-send').onclick = msTextSend;
    if ($('ms-close')) $('ms-close').onclick = msCloseThread;
    if ($('ms-del')) $('ms-del').onclick = msDeleteThread;
    if ($('ms-sheet')) $('ms-sheet').addEventListener('click', function (e) {
      if (e.target === this) msCloseThread();
    });
    msLoadThreads();
    msStartInboxPoll();
  }

  // boot: the console calls DSDAMessages.init(accountId, isOwner) once the
  // account is loaded (after frInit). msInit is idempotent-safe (re-binds on a
  // second call only if the pane is present).
  function msBoot() {
    // no-op: init is driven by the console (see account/index.html).
  }
  // exported at load time — account/index.html checks for window.DSDAMessages BEFORE calling init()
  // (it used to be assigned inside init, so init could never be reached)
  window.DSDAMessages = {
    handlePad: msHandlePad,
    threadOpen: function () { return !!S.openId; },
    openThread: function (id, name) { if (id) msOpenThread(id, name || '', ''); },
    init: msInit,
    loadThreads: msLoadThreads,
    updateBadge: msUpdateBadge
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', msBoot);
  } else { msBoot(); }
})();
