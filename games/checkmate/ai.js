/* ================= CHECKMATE AI — worker-friendly search =================
 * PST eval + alpha-beta (root window) + move ordering (MVV-LVA) + quiescence
 * on captures + seeded RNG (reproducible Rookie wobble).
 * Pure — no DOM. UMD: loads in a Worker (self.Chess) or main thread (window.Chess).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ChessAI = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const Chess = (typeof self !== 'undefined' && self.Chess) ||
                (typeof window !== 'undefined' && window.Chess) ||
                (typeof global !== 'undefined' && global.Chess);
  if (!Chess) throw new Error('Chess engine not loaded (load engine.js first)');

  const VAL = Chess.VAL; // { P:100, N:320, B:330, R:500, Q:900, K:20000 }
  const MATE = 1000000;

  // Piece-square tables (Tomasz Michniewski simplified). From WHITE's
  // perspective, row 0 = rank 8 (top). White piece at idx i -> PST[type][i];
  // Black piece -> -PST[type][vertically flipped] = -PST[type][(7-r)*8+c].
  const PST = {
    P: [ 0,  0,  0,  0,  0,  0,  0,  0,
        50, 50, 50, 50, 50, 50, 50, 50,
        10, 10, 20, 30, 30, 20, 10, 10,
         5,  5, 10, 25, 25, 10,  5,  5,
         0,  0,  0, 20, 20,  0,  0,  0,
         5, -5,-10,  0,  0,-10, -5,  5,
         5, 10, 10,-20,-20, 10, 10,  5,
         0,  0,  0,  0,  0,  0,  0,  0 ],
    N: [-50,-40,-30,-30,-30,-30,-40,-50,
       -40,-20,  0,  0,  0,  0,-20,-40,
       -30,  0, 10, 15, 15, 10,  0,-30,
       -30,  5, 15, 20, 20, 15,  5,-30,
       -30,  0, 15, 20, 20, 15,  0,-30,
       -30,  5, 10, 15, 15, 10,  5,-30,
       -40,-20,  0,  5,  5,  0,-20,-40,
       -50,-40,-30,-30,-30,-30,-40,-50 ],
    B: [-20,-10,-10,-10,-10,-10,-10,-20,
       -10,  0,  0,  0,  0,  0,  0,-10,
       -10,  0,  5, 10, 10,  5,  0,-10,
       -10,  5,  5, 10, 10,  5,  5,-10,
       -10,  0, 10, 10, 10, 10,  0,-10,
       -10, 10, 10, 10, 10, 10, 10,-10,
       -10,  5,  0,  0,  0,  0,  5,-10,
       -20,-10,-10,-10,-10,-10,-10,-20 ],
    R: [ 0,  0,  0,  0,  0,  0,  0,  0,
         5, 10, 10, 10, 10, 10, 10,  5,
        -5,  0,  0,  0,  0,  0,  0, -5,
        -5,  0,  0,  0,  0,  0,  0, -5,
        -5,  0,  0,  0,  0,  0,  0, -5,
        -5,  0,  0,  0,  0,  0,  0, -5,
        -5,  0,  0,  0,  0,  0,  0, -5,
         0,  0,  0,  5,  5,  0,  0,  0 ],
    Q: [-20,-10,-10, -5, -5,-10,-10,-20,
       -10,  0,  0,  0,  0,  0,  0,-10,
       -10,  0,  5,  5,  5,  5,  0,-10,
        -5,  0,  5,  5,  5,  5,  0, -5,
         0,  0,  5,  5,  5,  5,  0, -5,
       -10,  5,  5,  5,  5,  5,  0,-10,
       -10,  0,  5,  0,  0,  0,  0,-10,
       -20,-10,-10, -5, -5,-10,-10,-20 ],
    K: [-30,-40,-40,-50,-50,-40,-40,-30,
       -30,-40,-40,-50,-50,-40,-40,-30,
       -30,-40,-40,-50,-50,-40,-40,-30,
       -30,-40,-40,-50,-50,-40,-40,-30,
       -20,-30,-30,-40,-40,-30,-30,-20,
       -10,-20,-20,-20,-20,-20,-20,-10,
        20, 20,  0,  0,  0,  0, 20, 20,
        20, 30, 10,  0,  0, 10, 30, 20 ],
  };

  let nodes = 0;

  function evalBoard(s) {
    let sc = 0;
    const b = s.board;
    for (let i = 0; i < 64; i++) {
      const p = b[i]; if (!p) continue;
      const v = VAL[p[1]];
      const pst = PST[p[1]];
      if (p[0] === 'w') sc += v + pst[i];
      else sc -= v + pst[((7 - (i >> 3)) << 3) + (i & 7)];
    }
    return sc;
  }

  // Move ordering: captures first (MVV-LVA), then promotions, then quiet.
  function orderScore(m, s) {
    let sc = 0;
    if (m.cap) {
      const victim = VAL[m.cap[1]];
      const att = s.board[m.f];
      const attacker = att ? VAL[att[1]] : VAL.P;
      sc = victim * 10 - attacker + 1000;
    }
    if (m.p) sc += 800;
    return sc;
  }

  // Quiescence: only captures, to avoid the horizon effect at the leaves.
  function quiescence(s, alpha, beta, qd) {
    nodes++;
    const standPat = evalBoard(s);
    const maxing = s.turn === 'w';
    if (maxing) { if (standPat >= beta) return standPat; if (standPat > alpha) alpha = standPat; }
    else { if (standPat <= alpha) return standPat; if (standPat < beta) beta = standPat; }
    if (qd <= 0) return standPat;
    const ms = Chess.legalMoves(s).filter(m => m.cap);
    if (!ms.length) return standPat;
    ms.sort((a, b) => orderScore(b, s) - orderScore(a, s));
    let best = maxing ? -Infinity : Infinity;
    for (const m of ms) {
      const u = Chess.makeMove(s, m);
      const v = quiescence(s, alpha, beta, qd - 1);
      Chess.unmakeMove(s, u);
      if (maxing) { if (v > best) best = v; if (best > alpha) alpha = best; }
      else { if (v < best) best = v; if (best < beta) beta = best; }
      if (beta <= alpha) break;
    }
    return best;
  }

  function inCheckSide(s) { return Chess.inCheck(s, s.turn); }

  function search(s, depth, alpha, beta, qd) {
    if (depth <= 0) return quiescence(s, alpha, beta, qd);
    const ms = Chess.legalMoves(s);
    if (!ms.length) return inCheckSide(s) ? (s.turn === 'w' ? -MATE : MATE) : 0;
    const maxing = s.turn === 'w';
    ms.sort((a, b) => orderScore(b, s) - orderScore(a, s));
    let best = maxing ? -Infinity : Infinity;
    for (const m of ms) {
      const u = Chess.makeMove(s, m);
      const v = search(s, depth - 1, alpha, beta, qd);
      Chess.unmakeMove(s, u);
      if (maxing) { if (v > best) best = v; if (best > alpha) alpha = best; }
      else { if (v < best) best = v; if (best < beta) beta = best; }
      if (beta <= alpha) break;
    }
    return best;
  }

  // Seeded PRNG (mulberry32) — deterministic Rookie wobble for replay.
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // bestMove(fen, depth, seed) -> { move, ms, score, nodes }
  // depth 1 = Rookie (top-3 wobble, seeded). depth>=2 = best move only.
  function bestMove(fen, depth, seed) {
    const s = Chess.fromFEN(fen);
    nodes = 0;
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const ms = Chess.legalMoves(s);
    if (!ms.length) return { move: null, ms: 0, score: 0, nodes: 0 };
    const maxing = s.turn === 'w';
    ms.sort((a, b) => orderScore(b, s) - orderScore(a, s));
    const scored = [];
    for (const m of ms) {
      const u = Chess.makeMove(s, m);
      const v = search(s, depth - 1, -Infinity, Infinity, 4);
      Chess.unmakeMove(s, u);
      scored.push({ m, v });
    }
    const t1 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const sgn = maxing ? 1 : -1;
    scored.sort((a, b) => sgn * (b.v - a.v));
    const rng = mulberry32(seed || 1);
    const pool = (depth <= 1 && scored.length > 1)
      ? scored.slice(0, Math.min(3, scored.length))
      : scored.slice(0, 1);
    const pick = pool[Math.floor(rng() * pool.length)];
    return { move: pick.m, ms: t1 - t0, score: pick.v, nodes: nodes };
  }

  return { bestMove, evalBoard, search, mulberry32, PST, MATE };
});
