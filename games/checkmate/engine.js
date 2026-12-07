/* ================= CHECKMATE — chess engine (pure, no DOM) =================
 * Board: 64-element array, idx = r*8+c. r=0 is rank 8 (black back rank), r=7 rank 1.
 * Pieces: 'wP'..'bK' (color + type) or null.
 * In-place make/unmake for fast AI search.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Chess = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FILES = 'abcdefgh';
  const VAL = { P: 100, N: 320, B: 330, R: 500, Q: 900, K: 20000 };

  function sq(r, c) { return r * 8 + c; }
  function rc(i) { return [i >> 3, i & 7]; }
  function inB(r, c) { return r >= 0 && r < 8 && c >= 0 && c < 8; }
  function sqName(i) { return FILES[i & 7] + (8 - (i >> 3)); }

  function newGame() {
    const board = new Array(64).fill(null);
    const back = ['R','N','B','Q','K','B','N','R'];
    for (let c = 0; c < 8; c++) {
      board[sq(0, c)] = 'b' + back[c];
      board[sq(1, c)] = 'bP';
      board[sq(6, c)] = 'wP';
      board[sq(7, c)] = 'w' + back[c];
    }
    const s = {
      board, turn: 'w',
      castle: { wK: 1, wQ: 1, bK: 1, bQ: 1 },
      ep: -1, half: 0, full: 1,
      hist: [],      // SAN strings
      moves: 0,      // total ply count
      reps: {},      // position key -> count
    };
    s._k = posKey(s);
    s.reps[s._k] = 1;   // count the start position so 3-fold repetition from the initial setup draws
    return s;
  }

  function posKey(s) {
    let k = s.turn;
    for (let i = 0; i < 64; i++) k += (s.board[i] || '.');
    k += '#' + (s.castle.wK ? 1 : 0) + (s.castle.wQ ? 1 : 0) + (s.castle.bK ? 1 : 0) + (s.castle.bQ ? 1 : 0) + ',' + s.ep;
    return k;
  }

  // ---- attack detection ----
  const KN = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
  const KG = [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
  const BD = [[-1,-1],[-1,1],[1,-1],[1,1]];
  const RD = [[-1,0],[1,0],[0,-1],[0,1]];

  function attacked(s, r, c, byColor) {
    const b = s.board;
    // pawns
    const pr = byColor === 'w' ? r + 1 : r - 1;
    for (const dc of [-1, 1]) {
      if (inB(pr, c + dc) && b[sq(pr, c + dc)] === byColor + 'P') return true;
    }
    for (const [dr, dc] of KN) {
      const rr = r + dr, cc = c + dc;
      if (inB(rr, cc) && b[sq(rr, cc)] === byColor + 'N') return true;
    }
    for (const [dr, dc] of KG) {
      const rr = r + dr, cc = c + dc;
      if (inB(rr, cc) && b[sq(rr, cc)] === byColor + 'K') return true;
    }
    for (const [dr, dc] of BD) {
      let rr = r + dr, cc = c + dc;
      while (inB(rr, cc)) {
        const p = b[sq(rr, cc)];
        if (p) { if (p[0] === byColor && (p[1] === 'B' || p[1] === 'Q')) return true; break; }
        rr += dr; cc += dc;
      }
    }
    for (const [dr, dc] of RD) {
      let rr = r + dr, cc = c + dc;
      while (inB(rr, cc)) {
        const p = b[sq(rr, cc)];
        if (p) { if (p[0] === byColor && (p[1] === 'R' || p[1] === 'Q')) return true; break; }
        rr += dr; cc += dc;
      }
    }
    return false;
  }

  function findKing(s, color) {
    const t = color + 'K';
    for (let i = 0; i < 64; i++) if (s.board[i] === t) return i;
    return -1;
  }

  function inCheck(s, color) {
    const k = findKing(s, color);
    return k >= 0 && attacked(s, k >> 3, k & 7, color === 'w' ? 'b' : 'w');
  }

  // ---- move generation ----
  // m = { f, t, p (promo type), cap (captured piece), ep, castle }
  function genPseudo(s, color) {
    const ms = [];
    const b = s.board;
    const push = (f, t, extra) => ms.push(Object.assign({ f, t }, extra || {}));
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      const p = b[sq(r, c)];
      if (!p || p[0] !== color) continue;
      const f = sq(r, c), t = p[1];
      if (t === 'P') {
        const dir = color === 'w' ? -1 : 1;
        const startR = color === 'w' ? 6 : 1;
        const promoR = color === 'w' ? 0 : 7;
        // forward
        if (inB(r + dir, c) && !b[sq(r + dir, c)]) {
          if (r + dir === promoR) for (const q of ['Q','R','B','N']) push(f, sq(r + dir, c), { p: q });
          else {
            push(f, sq(r + dir, c));
            if (r === startR && !b[sq(r + 2 * dir, c)]) push(f, sq(r + 2 * dir, c), { dbl: 1 });
          }
        }
        // captures
        for (const dc of [-1, 1]) {
          const rr = r + dir, cc = c + dc;
          if (!inB(rr, cc)) continue;
          const tp = b[sq(rr, cc)];
          if (tp && tp[0] !== color) {
            if (rr === promoR) for (const q of ['Q','R','B','N']) push(f, sq(rr, cc), { p: q, cap: tp });
            else push(f, sq(rr, cc), { cap: tp });
          } else if (sq(rr, cc) === s.ep) {
            // ep: capturing pawn lands ON the ep square; captured pawn is one rank "behind" it
            push(f, sq(rr, cc), { ep: 1, cap: color === 'w' ? 'bP' : 'wP' });
          }
        }
      } else if (t === 'N' || t === 'K') {
        const dirs = t === 'N' ? KN : KG;
        for (const [dr, dc] of dirs) {
          const rr = r + dr, cc = c + dc;
          if (!inB(rr, cc)) continue;
          const tp = b[sq(rr, cc)];
          if (!tp) push(f, sq(rr, cc));
          else if (tp[0] !== color) push(f, sq(rr, cc), { cap: tp });
        }
        if (t === 'K') {
          // castling: king e-file, rook on corner, squares between empty + not attacked
          const home = color === 'w' ? 7 : 0;
          const enemy = color === 'w' ? 'b' : 'w';
          if (r === home && c === 4 && !attacked(s, r, c, enemy)) {
            if (s.castle[color === 'w' ? 'wK' : 'bK'] && !b[sq(home,5)] && !b[sq(home,6)]
                && !attacked(s, home, 5, enemy) && !attacked(s, home, 6, enemy)
                && b[sq(home,7)] === color + 'R') push(f, sq(home,6), { castle: 'K' });
            if (s.castle[color === 'w' ? 'wQ' : 'bQ'] && !b[sq(home,3)] && !b[sq(home,2)] && !b[sq(home,1)]
                && !attacked(s, home, 3, enemy) && !attacked(s, home, 2, enemy)
                && b[sq(home,0)] === color + 'R') push(f, sq(home,2), { castle: 'Q' });
          }
        }
      } else {
        const dirs = t === 'B' ? BD : t === 'R' ? RD : BD.concat(RD);
        for (const [dr, dc] of dirs) {
          let rr = r + dr, cc = c + dc;
          while (inB(rr, cc)) {
            const tp = b[sq(rr, cc)];
            if (!tp) push(f, sq(rr, cc));
            else { if (tp[0] !== color) push(f, sq(rr, cc), { cap: tp }); break; }
            rr += dr; cc += dc;
          }
        }
      }
    }
    return ms;
  }

  function makeMove(s, m) {
    const b = s.board;
    const color = s.turn;
    const undo = {
      m, cap: m.cap || null, ep: s.ep, half: s.half, hist: s._hist,
      castle: { wK: s.castle.wK, wQ: s.castle.wQ, bK: s.castle.bK, bQ: s.castle.bQ },
    };
    const p = b[m.f];
    b[m.t] = m.p ? color + m.p : p;
    b[m.f] = null;
    if (m.ep) b[m.t + (color === 'w' ? 8 : -8)] = null; // captured pawn is one rank "behind" the destination
    if (m.castle) {
      const home = color === 'w' ? 7 : 0;
      if (m.castle === 'K') { b[sq(home,5)] = color + 'R'; b[sq(home,7)] = null; }
      else { b[sq(home,3)] = color + 'R'; b[sq(home,0)] = null; }
    }
    // castling rights
    if (p === 'wK') { s.castle.wK = 0; s.castle.wQ = 0; }
    if (p === 'bK') { s.castle.bK = 0; s.castle.bQ = 0; }
    if (m.f === sq(7,0) || m.t === sq(7,0)) s.castle.wQ = 0;
    if (m.f === sq(7,7) || m.t === sq(7,7)) s.castle.wK = 0;
    if (m.f === sq(0,0) || m.t === sq(0,0)) s.castle.bQ = 0;
    if (m.f === sq(0,7) || m.t === sq(0,7)) s.castle.bK = 0;
    s.ep = m.dbl ? sq(((m.f >> 3) + (m.t >> 3)) >> 1, m.f & 7) : -1;
    s.half = (p[1] === 'P' || m.cap) ? 0 : s.half + 1;
    if (color === 'b') s.full++;
    s.turn = color === 'w' ? 'b' : 'w';
    s.moves++;
    // repetition tracking
    s._k = posKey(s);
    s.reps[s._k] = (s.reps[s._k] || 0) + 1;
    s._hist = undo;
    return undo;
  }

  function unmakeMove(s, undo) {
    const m = undo.m;
    const b = s.board;
    const childK = s._k;   // the position we're leaving (set by the makeMove that created it)
    const color = s.turn === 'w' ? 'b' : 'w'; // the side that just moved
    if (m.ep) {
      b[m.f] = color + 'P';
      b[m.t] = null;
      b[m.t + (color === 'w' ? 8 : -8)] = color === 'w' ? 'bP' : 'wP';
    } else if (m.p) {
      b[m.f] = color + 'P';
      b[m.t] = m.cap || null;
    } else {
      const t = b[m.t][1]; // mover type (non-promo move)
      b[m.f] = color + t;
      b[m.t] = m.cap || null;
    }
    if (m.castle) {
      const home = color === 'w' ? 7 : 0;
      if (m.castle === 'K') { b[sq(home,7)] = color + 'R'; b[sq(home,5)] = null; }
      else { b[sq(home,0)] = color + 'R'; b[sq(home,3)] = null; }
    }
    s.castle = { wK: undo.castle.wK, wQ: undo.castle.wQ, bK: undo.castle.bK, bQ: undo.castle.bQ };
    s.ep = undo.ep;
    s.half = undo.half;
    s._hist = undo.hist;
    s.turn = color;
    s.moves--;
    s.full = color === 'b' ? s.full - 1 : s.full;
    s._k = posKey(s);   // the restored (parent) position
    s.reps[childK] = (s.reps[childK] || 0) - 1;   // decrement the child's count (position we're leaving)
    if (s.reps[childK] <= 0) delete s.reps[childK];
  }

  function legalMoves(s, color) {
    color = color || s.turn;
    const out = [];
    const pseudo = genPseudo(s, color);
    for (const m of pseudo) {
      makeMove(s, m);
      if (!inCheck(s, color)) out.push(m);
      unmakeMove(s, s._hist);
    }
    return out;
  }

  function isDraw(s) {
    if (s.half >= 100) return 'fifty';
    if ((s.reps[s._k] || 0) >= 3) return 'repetition';
    // insufficient material
    const cells = [];
    for (let i = 0; i < 64; i++) if (s.board[i]) cells.push({ i, p: s.board[i] });
    const nonK = cells.filter(c => c.p[1] !== 'K');
    if (nonK.length === 0) return 'material';
    if (nonK.length === 1 && (nonK[0].p[1] === 'B' || nonK[0].p[1] === 'N')) return 'material';
    if (nonK.length === 2 && nonK[0].p[1] === 'B' && nonK[1].p[1] === 'B' && nonK[0].p[0] !== nonK[1].p[0]
        && (((nonK[0].i >> 3) + (nonK[0].i & 7)) & 1) === (((nonK[1].i >> 3) + (nonK[1].i & 7)) & 1)) return 'material';
    return false;
  }

  function status(s) {
    const has = legalMoves(s).length > 0;
    const chk = inCheck(s, s.turn);
    if (!has && chk) return 'mate';
    if (!has) return 'stalemate';
    const d = isDraw(s);
    if (d) return 'draw-' + d;
    return 'play';
  }

  // ---- SAN ----
  function toSAN(s, m, legal) {
    if (m.castle) return m.castle === 'K' ? 'O-O' : 'O-O-O';
    const p = s.board[m.f];
    const t = p[1];
    let san = '';
    if (t !== 'P') {
      san += t;
      // disambiguation
      const others = legal.filter(o => o.t === m.t && o.f !== m.f && s.board[o.f] && s.board[o.f][1] === t);
      if (others.length) {
        const sameFile = others.some(o => (o.f & 7) === (m.f & 7));
        const sameRank = others.some(o => (o.f >> 3) === (m.f >> 3));
        if (!sameFile) san += FILES[m.f & 7];
        else if (!sameRank) san += String(8 - (m.f >> 3));
        else san += FILES[m.f & 7] + String(8 - (m.f >> 3));
      }
    } else if (m.cap) san += FILES[m.f & 7];
    if (m.cap) san += 'x';
    san += sqName(m.t);
    if (m.p) san += '=' + m.p;   // standard SAN promotion: e8=Q
    // check/mate suffix on resulting position
    const undo = makeMove(s, m);
    const st = status(s);
    const chkNow = inCheck(s, s.turn); // s.turn is now the opponent
    unmakeMove(s, undo);
    if (st === 'mate') san += '#';
    else if (chkNow) san += '+';
    return san;
  }

  // ---- FEN ----
  function toFEN(s) {
    let rows = [];
    for (let r = 0; r < 8; r++) {
      let row = '', empty = 0;
      for (let c = 0; c < 8; c++) {
        const p = s.board[sq(r, c)];
        if (!p) empty++;
        else { if (empty) { row += empty; empty = 0; } row += p[1].toUpperCase() === p[1] ? (p[0] === 'w' ? p[1] : p[1].toLowerCase()) : p[1]; }
      }
      if (empty) row += empty;
      rows.push(row);
    }
    let castle = '';
    if (s.castle.wK) castle += 'K';
    if (s.castle.wQ) castle += 'Q';
    if (s.castle.bK) castle += 'k';
    if (s.castle.bQ) castle += 'q';
    return rows.join('/') + ' ' + s.turn + ' ' + (castle || '-') + ' ' + (s.ep >= 0 ? sqName(s.ep) : '-') + ' ' + s.half + ' ' + s.full;
  }

  function fromFEN(fen) {
    const s = newGame();
    s.board.fill(null);
    s.reps = {};
    const parts = fen.trim().split(/\s+/);
    const rows = parts[0].split('/');
    for (let r = 0; r < 8; r++) {
      let c = 0;
      for (const ch of rows[r]) {
        if (ch >= '1' && ch <= '8') c += +ch;
        else {
          const t = ch.toUpperCase();
          s.board[sq(r, c)] = (ch === ch.toLowerCase() ? 'b' : 'w') + t;
          c++;
        }
      }
    }
    s.turn = parts[1] === 'b' ? 'b' : 'w';
    s.castle = { wK: parts[2].includes('K') ? 1 : 0, wQ: parts[2].includes('Q') ? 1 : 0, bK: parts[2].includes('k') ? 1 : 0, bQ: parts[2].includes('q') ? 1 : 0 };
    if (parts[3] && parts[3] !== '-') {
      const f = parts[3];
      s.ep = sq(8 - +f[1], FILES.indexOf(f[0]));
    } else s.ep = -1;
    s.half = +(parts[4] || 0);
    s.full = +(parts[5] || 1);
    s._k = posKey(s);
    s.reps[s._k] = 1;
    return s;
  }

  return { newGame, legalMoves, makeMove, unmakeMove, inCheck, attacked, status, toSAN, toFEN, fromFEN, sq, sqName, VAL, FILES };
});
