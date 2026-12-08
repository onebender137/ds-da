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

  // Iterative-deepening budget state (set per bestMove).
  // The NODE budget is the replay-deterministic axis: same fen + same seed +
  // same node budget -> identical node sequence -> same cutoff -> same move.
  // The ms budget is a phone safety valve (wall-clock, device-dependent) —
  // pass ms: 0 for offline replay verification.
  let gT0 = 0, gNodeCap = 0, gMsCap = 0, gIncomplete = false;

  function nowMs() { return (typeof performance !== 'undefined') ? performance.now() : Date.now(); }
  function budgetHit() {
    if (nodes >= gNodeCap) return true;
    return gMsCap > 0 && (nowMs() - gT0 > gMsCap);
  }

  // Per-difficulty budgets. Node caps are sized so the ms caps bind on a
  // desktop (matching the spec's ~150/400/900 ms); on mid phones the node caps
  // (or the 10%-of-clock ms cap the UI computes) bind first.
  const BUDGETS = {
    1: { nodes: 2000, ms: 150 },    // ROOKIE
    2: { nodes: 8000, ms: 400 },    // CLUB
    3: { nodes: 18000, ms: 900 },   // MASTER
    4: { nodes: 45000, ms: 1500 },  // MASTER deep (S5+ — only enabled on fast machines)
  };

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
    if (budgetHit()) { gIncomplete = true; return evalBoard(s); }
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
    nodes++;
    if (budgetHit()) { gIncomplete = true; return evalBoard(s); }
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

  // bestMove(fen, depth, seed, budget) -> { move, ms, score, nodes, depth }
  // depth = max depth for the iterative deepening; budget = { nodes, ms }.
  // depth 1 = Rookie (top-3 wobble, seeded). depth>=2 = best move only.
  function bestMove(fen, depth, seed, budget) {
    const s = Chess.fromFEN(fen);
    const b = budget || BUDGETS[depth] || BUDGETS[3];
    nodes = 0; gT0 = nowMs(); gNodeCap = b.nodes; gMsCap = (b.ms == null) ? 0 : b.ms;
    const ms = Chess.legalMoves(s);
    if (!ms.length) return { move: null, ms: 0, score: 0, nodes: 0, depth: 0 };
    const maxing = s.turn === 'w';
    // Iterative deepening d1..depth: keep the last FULLY COMPLETED iteration.
    // A budget cut mid-iteration discards that iteration (partial root scores
    // aren't comparable), so the move always comes from a finished search.
    let completed = null;
    let lastMove = null;
    for (let d = 1; d <= depth; d++) {
      gIncomplete = false;
      const order = ms.slice().sort((a, b2) => {
        // previous iteration's best move first (hint), then MVV-LVA
        const aPrev = lastMove && a.f === lastMove.f && a.t === lastMove.t && a.p === lastMove.p;
        const bPrev = lastMove && b2.f === lastMove.f && b2.t === lastMove.t && b2.p === lastMove.p;
        if (aPrev !== bPrev) return aPrev ? -100000 : 100000;
        return orderScore(b2, s) - orderScore(a, s);
      });
      const scored = [];
      for (const m of order) {
        if (budgetHit()) { gIncomplete = true; break; }
        const u = Chess.makeMove(s, m);
        const v = search(s, d - 1, -Infinity, Infinity, 4);
        Chess.unmakeMove(s, u);
        scored.push({ m, v });
        if (gIncomplete) break;
      }
      if (gIncomplete || scored.length < ms.length) {
        if (!completed && scored.length) completed = { scored, depth: d }; // salvage a partial d1 over nothing
        break;
      }
      completed = { scored, depth: d };
      const sgn = maxing ? 1 : -1;
      const bestEntry = scored.slice().sort((a, b2) => sgn * (b2.v - a.v))[0];
      lastMove = bestEntry.m;
      if (Math.abs(bestEntry.v) >= MATE - 1000) break; // mate found — deeper can't change it
    }
    if (!completed) {
      // budget cut before even one root move finished: 1-ply eval fallback
      const scored = [];
      for (const m of ms) {
        const u = Chess.makeMove(s, m);
        const v = evalBoard(s);
        Chess.unmakeMove(s, u);
        scored.push({ m, v: maxing ? v : -v });
      }
      completed = { scored, depth: 0 };
    }
    const sgn = maxing ? 1 : -1;
    completed.scored.sort((a, b2) => sgn * (b2.v - a.v));
    const rng = mulberry32(seed || 1);
    const pool = (completed.depth <= 1 && completed.scored.length > 1)
      ? completed.scored.slice(0, Math.min(3, completed.scored.length))
      : completed.scored.slice(0, 1);
    const pick = pool[Math.floor(rng() * pool.length)];
    return { move: pick.m, ms: nowMs() - gT0, score: pick.v, nodes: nodes, depth: completed.depth };
  }

  return { bestMove, evalBoard, search, mulberry32, PST, MATE };
});
