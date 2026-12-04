/* osk.js — shared on-screen keyboard (Phase 3)
 * Opens when a text input gets focus FROM A PAD (touch + physical keyboards
 * keep native behaviour). Used for MESSAGES free text, ADD BY NAME, rename —
 * makes the whole profile pad-complete.
 *
 * Layout: QWERTY grid + emoji row. Symbols page (RT) for !@# etc.
 * Gamepad: D-pad moves the highlight, A = key, X = backspace, Y = space,
 * LT = shift, RT = symbols, START = send/done, B = close.
 * Touch/click: tap a key to type it.
 *
 * API:
 *   OSK.open(input, opts)  — opts: { onDone: fn } (START fires this)
 *   OSK.close()
 *   window.OSK.pad(btn)    — gamepad hook (DSDAGamepad routes here)
 */
(function () {
  'use strict';

  var LETTERS = [
    ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
    ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
    ['z', 'x', 'c', 'v', 'b', 'n', 'm']
  ];
  var SYMBOLS = [
    ['!', '@', '#', '$', '%', '^', '&', '*', '(', ')'],
    ['_', '+', '-', '=', '[', ']', '{', '}', ';', ':'],
    ['<', '>', '/', '\\', ',', '.', '?', '"', "'"]
  ];
  var EMOJI = ['😀', '😄', '😂', '🥲', '😍', '😎', '🤔', '😅', '😤', '🤝', '👊', '🔥', '💸', '🏆', '🎮', '👋'];

  var S = { input: null, onDone: null, page: 'letters', shift: false, emoji: false, r: 0, c: 0, root: null };

  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }

  function currentGrid() { return S.emoji ? [EMOJI] : (S.page === 'symbols' ? SYMBOLS : LETTERS); }

  function build() {
    var root = el('div', 'osk');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'On-screen keyboard');
    var grid = el('div', 'osk-grid');
    var emojiRow = el('div', 'osk-emoji');
    var bar = el('div', 'osk-bar');
    var space = el('button', 'osk-key osk-space', 'SPACE');
    space.type = 'button'; space.dataset.k = 'space';
    var done = el('button', 'osk-key osk-done', '✓ SEND');
    done.type = 'button'; done.dataset.k = 'done';
    bar.appendChild(space); bar.appendChild(done);
    root.appendChild(grid); root.appendChild(emojiRow); root.appendChild(bar);
    document.body.appendChild(root);
    S.root = root;
    // emoji row buttons
    EMOJI.forEach(function (e) {
      var b = el('button', 'osk-emoji-k', e);
      b.type = 'button'; b.dataset.k = 'emoji:' + e;
      b.onclick = function () { type(e); };
      emojiRow.appendChild(b);
    });
    // grid key buttons (touch/click)
    grid.addEventListener('click', function (ev) {
      var k = ev.target && ev.target.dataset ? ev.target.dataset.k : null;
      if (!k) return;
      if (k === 'space') type(' ');
      else if (k === 'back') backspace();
      else if (k === 'shift') S.shift = !S.shift;
      else if (k === 'sym') { S.page = S.page === 'symbols' ? 'letters' : 'symbols'; S.emoji = false; }
      else if (k === 'emoji') { S.emoji = !S.emoji; }
      else if (k === 'done') done();
      else if (k === 'close') close();
      else type(k.charAt(0));
      render();
    });
    render();
    requestAnimationFrame(function () { root.classList.add('on'); });
  }

  function render() {
    var grid = S.root.querySelector('.osk-grid');
    grid.innerHTML = '';   // clear (children are safe single-char keys)
    var gridData = currentGrid();
    gridData.forEach(function (row, ri) {
      var rowEl = el('div', 'osk-row');
      row.forEach(function (key, ci) {
        var label = S.page === 'letters' && S.shift ? key.toUpperCase() : key;
        var b = el('button', 'osk-key', label);
        b.type = 'button';
        b.dataset.k = S.emoji ? 'emoji:' + key : (S.page === 'symbols' ? key : key.toLowerCase());
        if (ri === S.r && ci === S.c) b.classList.add('hl');
        rowEl.appendChild(b);
      });
      grid.appendChild(rowEl);
    });
    // action row (back, shift, sym, emoji, close)
    var act = el('div', 'osk-row osk-act');
    [['back', '⌫'], ['shift', S.shift ? '⇧' : 'shift'], ['sym', S.page === 'symbols' ? 'ABC' : '#+='], ['emoji', '😀'], ['close', '✕']].forEach(function (a) {
      var b = el('button', 'osk-key' + (S.emoji && a[0] === 'emoji' ? ' hl' : ''), a[1]);
      b.type = 'button'; b.dataset.k = a[0];
      act.appendChild(b);
    });
    grid.appendChild(act);
  }

  function type(ch) {
    var inp = S.input;
    if (!inp) return;
    var start = inp.selectionStart != null ? inp.selectionStart : inp.value.length;
    var end = inp.selectionEnd != null ? inp.selectionEnd : inp.value.length;
    inp.value = inp.value.slice(0, start) + ch + inp.value.slice(end);
    var pos = start + 1;
    try { inp.setSelectionRange(pos, pos); } catch (e) {}
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    S.shift = false;
    moveFocus(0, 1);
  }
  function backspace() {
    var inp = S.input;
    if (!inp) return;
    var start = inp.selectionStart != null ? inp.selectionStart : inp.value.length;
    var end = inp.selectionEnd != null ? inp.selectionEnd : inp.value.length;
    if (start === end && start > 0) { inp.value = inp.value.slice(0, start - 1) + inp.value.slice(end); try { inp.setSelectionRange(start - 1, start - 1); } catch (e) {} }
    else { inp.value = inp.value.slice(0, start) + inp.value.slice(end); try { inp.setSelectionRange(start, start); } catch (e) {} }
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function moveFocus(dr, dc) {
    var gridData = currentGrid();
    var rows = gridData.length;
    var cols = gridData[0] ? gridData[0].length : 10;
    S.r = Math.max(0, Math.min(rows - 1, S.r + dr));
    S.c = Math.max(0, Math.min(cols - 1, S.c + dc));
    render();
  }
  function done() { if (S.onDone) S.onDone(); close(); }
  function close() {
    if (S.root) { S.root.classList.remove('on'); var r = S.root; S.root = null; setTimeout(function () { r.remove(); }, 300); }
    if (window.DSDAGamepad && DSDAGamepad.setMode) DSDAGamepad.setMode('tab');
  }

  // gamepad hook (DSDAGamepad routes pad presses here while the OSK is open)
  function pad(btn) {
    if (!S.root) return false;
    if (btn === 'up') { moveFocus(-1, 0); return true; }
    if (btn === 'down') { moveFocus(1, 0); return true; }
    if (btn === 'left') { moveFocus(0, -1); return true; }
    if (btn === 'right') { moveFocus(0, 1); return true; }
    if (btn === 'a') {
      var gridData = currentGrid();
      var row = gridData[S.r];
      if (row && row[S.c]) { var k = row[S.c]; type(S.emoji ? k : (S.page === 'symbols' ? k : (S.shift ? k.toUpperCase() : k))); }
      return true;
    }
    if (btn === 'x') { backspace(); return true; }
    if (btn === 'y') { type(' '); return true; }
    if (btn === 'lt' || btn === 'l1') { S.shift = !S.shift; render(); return true; }
    if (btn === 'rt' || btn === 'r1') { S.page = S.page === 'symbols' ? 'letters' : 'symbols'; S.emoji = false; render(); return true; }
    if (btn === 'start') { done(); return true; }
    if (btn === 'b') { close(); return true; }
    return false;
  }

  window.OSK = {
    open: function (input, opts) {
      S.input = input;
      S.onDone = (opts && opts.onDone) || null;
      S.page = 'letters'; S.shift = false; S.emoji = false; S.r = 0; S.c = 0;
      if (!S.root) build();
      else { S.root.classList.add('on'); }
      render();
      if (window.DSDAGamepad && DSDAGamepad.setMode) DSDAGamepad.setMode('osk');
      return true;
    },
    close: close,
    pad: pad,
    isOpen: function () { return !!S.root; }
  };
})();
