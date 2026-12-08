/* ================= CHECKMATE AI WORKER =================
 * Runs the search off the main thread so the 3D board never freezes on phones.
 * Messages in:  { fen, depth, seed, budget: { nodes, ms } }
 * Messages out: { move, ms, score, nodes, depth, seed }
 */
importScripts('engine.js', 'ai.js');

onmessage = function (e) {
  const d = e.data || {};
  try {
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const r = self.ChessAI.bestMove(d.fen, d.depth, d.seed, d.budget);
    const ms = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    postMessage({ move: r.move, ms: ms, score: r.score, nodes: r.nodes, depth: r.depth, seed: d.seed });
  } catch (err) {
    postMessage({ move: null, ms: 0, score: 0, nodes: 0, depth: 0, seed: d.seed, error: String(err && err.message || err) });
  }
};
