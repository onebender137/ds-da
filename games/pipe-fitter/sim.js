/* PIPE FITTER: the rules as a pure, seeded sim (games/pipe-fitter/sim.js)
 * No DOM, no Date, no Math.random, no timers. The page and the replay checker
 * both run these exact functions, so a run's log replays to the score the player saw.
 *
 *   const s = PFSim.create(mode, seed)      // mode: 'daily' | 'challenge' | 'endless'; seed: string
 *   PFSim.place(s, slot, r, c)              // -> result (null if the spool can't go there)
 *   PFSim.roll(s, slot)                     // -> {ok} | {denied} | null
 *   PFSim.replay(mode, seed, log)           // -> final state; log = s.log = [['p',slot,r,c] | ['r',slot], ...]
 *
 * Daily seed is the arcade day as 'YYYY-MM-DD'. Overtime (endless) seed is any string.
 */
(function (root) {
'use strict';
const N = 8;                       // deck size
const SHIFT_SPOOLS = 60;           // daily shift length
const ROLLS_START = 3, ROLLS_MAX = 6;        // Overtime only: rolling a spool costs a wrench turn
const DIRS = [ // dr, dc, bit, opposite bit
  [-1,0,1,4], [0,1,2,8], [1,0,4,1], [0,-1,8,2]
];
// name, cells, weight early, weight late
const SHAPES = [
  ['1',  [[0,0]], 7, 3],
  ['I2', [[0,0],[0,1]], 10, 5],
  ['I3', [[0,0],[0,1],[0,2]], 11, 8],
  ['I4', [[0,0],[0,1],[0,2],[0,3]], 9, 8],
  ['I5', [[0,0],[0,1],[0,2],[0,3],[0,4]], 5, 7],
  ['O',  [[0,0],[0,1],[1,0],[1,1]], 6, 7],
  ['L3', [[0,0],[1,0],[1,1]], 8, 6],
  ['L4', [[0,0],[1,0],[2,0],[2,1]], 6, 7],
  ['J4', [[0,1],[1,1],[2,1],[2,0]], 6, 7],
  ['T',  [[0,0],[0,1],[0,2],[1,1]], 5, 6],
  ['S',  [[0,1],[0,2],[1,0],[1,1]], 4, 6],
  ['Z',  [[0,0],[0,1],[1,1],[1,2]], 4, 6],
  ['V5', [[0,0],[1,0],[2,0],[2,1],[2,2]], 3, 6],
  ['R6', [[0,0],[0,1],[0,2],[1,0],[1,1],[1,2]], 1, 4],
  ['O9', [[0,0],[0,1],[0,2],[1,0],[1,1],[1,2],[2,0],[2,1],[2,2]], 0, 2],
];


// ---------------------------------------------------------------- seeded rng
// ---------------------------------------------------------------- seeded rng
function seedFrom(str){
  let h = 1779033703 ^ str.length;
  for (let i=0;i<str.length;i++){ h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = h<<13 | h>>>19; }
  h = Math.imul(h ^ h>>>16, 2246822507); h = Math.imul(h ^ h>>>13, 3266489909);
  return (h ^= h>>>16) >>> 0;
}
function mulberry32(a){
  return function(){ a|=0; a=a+0x6D2B79F5|0; let t=Math.imul(a^a>>>15,1|a);
    t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; };
}


// ---------------------------------------------------------------- piece logic
// ---------------------------------------------------------------- piece logic
const rotMask = m => ((m<<1) | (m>>3)) & 15;          // clockwise
const bits = m => (m&1)+(m>>1&1)+(m>>2&1)+(m>>3&1);
function normalize(cells){
  let mr=99, mc=99; for (const [r,c] of cells){ if(r<mr)mr=r; if(c<mc)mc=c; }
  return cells.map(([r,c])=>[r-mr,c-mc]);
}
function dims(p){ let h=0,w=0; for(const [r,c] of p.cells){ if(r+1>h)h=r+1; if(c+1>w)w=c+1; } p.h=h; p.w=w; return p; }
function rotatePiece(p){
  const cells = normalize(p.cells.map(([r,c])=>[c,-r]));
  return dims({cells, masks:p.masks.map(rotMask), mat:p.mat, id:p.id, shape:p.shape});
}
function genPiece(rng, idx, mode){
  const t = mode==='endless' ? Math.min(1, idx/120) : Math.min(1, idx/SHIFT_SPOOLS)*0.55;
  let tot=0; const w = SHAPES.map(s=>{ const v = (s[0]==='O9' && idx<30) ? 0 : s[2]+(s[3]-s[2])*t; tot+=v; return v; });
  let pick = rng()*tot, si=0; while (pick > w[si]) { pick -= w[si]; si++; }
  const shape = SHAPES[si];
  let cells = shape[1].map(x=>x.slice());
  const n = cells.length, masks = new Array(n).fill(0);
  if (n === 1){
    const r = rng();
    masks[0] = r < .45 ? 5 : r < .70 ? 3 : r < .88 ? 7 : 15;   // straight, elbow, tee, cross
  } else {
    const at = new Map(cells.map((p,i)=>[p[0]*16+p[1], i]));
    const seen = new Array(n).fill(false);
    const dfs = (i, inDir) => {
      const order = [0,1,2,3];
      for (let k=3;k>0;k--){ const j=Math.floor(rng()*(k+1)); [order[k],order[j]]=[order[j],order[k]]; }
      if (inDir>=0 && rng()<.8){ order.splice(order.indexOf(inDir),1); order.unshift(inDir); }
      for (const d of order){
        const [dr,dc,b,o] = DIRS[d];
        const j = at.get((cells[i][0]+dr)*16 + cells[i][1]+dc);
        if (j===undefined || seen[j]) continue;
        seen[j]=true; masks[i]|=b; masks[j]|=o; dfs(j,d);
      }
    };
    const start = Math.floor(rng()*n); seen[start]=true; dfs(start,-1);
    for (let i=0;i<n;i++){                     // open the free ends outward: flanged spool ends
      if (bits(masks[i]) !== 1) continue;
      const cand = [];
      for (let d=0; d<4; d++){
        const [dr,dc] = DIRS[d];
        if (!at.has((cells[i][0]+dr)*16 + cells[i][1]+dc)) cand.push(d);
      }
      if (!cand.length){                      // boxed in by its own spool: branch into a neighbour instead (a tee)
        for (let d=0; d<4; d++){
          const [dr,dc,b,o] = DIRS[d], j = at.get((cells[i][0]+dr)*16 + cells[i][1]+dc);
          if (j!==undefined && !(masks[i]&b)){ masks[i]|=b; masks[j]|=o; break; }
        }
        continue;
      }
      const inD = DIRS.findIndex(D=>D[2]===masks[i]);
      const straight = (inD+2)%4;
      const d = (cand.includes(straight) && rng()<.8) ? straight : cand[Math.floor(rng()*cand.length)];
      masks[i] |= DIRS[d][2];
    }
  }
  let p = dims({cells, masks, mat:Math.floor(rng()*3), id:idx, shape:shape[0]});
  const k = Math.floor(rng()*4); for (let i=0;i<k;i++) p = rotatePiece(p);
  return p;
}



// ---------------------------------------------------------------- run state
function emptyGrid(){ return Array.from({length:N},()=>new Array(N).fill(null)); }
// init puts the run fields on any object (the page keeps its own display fields on the same object)
function init(s, mode, seed){
  seed = String(seed);
  s.mode = mode; s.seed = seed;
  s.rng = mulberry32(seedFrom('PIPEFITTER|'+mode+'|'+seed));
  s.qIdx = 0; s.grid = emptyGrid(); s.tray = [null,null,null];
  s.score = 0; s.streak = 0; s.grace = 0; s.rolls = mode==='endless' ? ROLLS_START : Infinity;
  s.stats = {lines:0, passes:0, welds:0, maxStreak:0, placed:0};
  s.over = false; s.overReason = ''; s.log = [];
  refill(s);
  return s;
}
function create(mode, seed){ return init({}, mode, seed); }
function refill(s){
  for (let i=0;i<3;i++){
    if (s.mode!=='endless' && s.qIdx >= SHIFT_SPOOLS) break;
    s.tray[i] = genPiece(s.rng, s.qIdx++, s.mode);
  }
}
function spoolsLeft(s){ return s.mode==='endless' ? Infinity : SHIFT_SPOOLS - s.qIdx + s.tray.filter(Boolean).length; }
function fits(p, r0, c0, grid){
  for (const [r,c] of p.cells){
    const rr=r0+r, cc=c0+c;
    if (rr<0||cc<0||rr>=N||cc>=N||grid[rr][cc]) return false;
  }
  return true;
}
function canFitAnywhere(s, p){
  let q = p; const turns = Math.min(3, s.rolls);
  for (let k=0;k<=turns;k++){
    for (let r=0;r<=N-q.h;r++) for (let c=0;c<=N-q.w;c++) if (fits(q,r,c,s.grid)) return true;
    q = rotatePiece(q);
  }
  return false;
}
// the full lines on a grid: joints welded along each, hydro pass?
function evalLines(grid){
  const out=[];
  for (let r=0;r<N;r++){
    if (!grid[r].every(Boolean)) continue;
    let j=0; for (let c=0;c<N-1;c++) if ((grid[r][c].m&2) && (grid[r][c+1].m&8)) j++;
    out.push({type:'row', i:r, joints:j, pass: j===N-1});
  }
  for (let c=0;c<N;c++){
    let full=true; for (let r=0;r<N;r++) if(!grid[r][c]){full=false;break;}
    if (!full) continue;
    let j=0; for (let r=0;r<N-1;r++) if ((grid[r][c].m&4) && (grid[r+1][c].m&1)) j++;
    out.push({type:'col', i:c, joints:j, pass: j===N-1});
  }
  return out;
}
function lineScore(L){ return 80 + L.joints*15 + (L.pass?300:0); }
function checkOver(s){
  if (s.over) return true;
  const left = s.tray.filter(Boolean);
  if (!left.length){ s.over = true; s.overReason = 'Shift complete'; }
  else if (!left.some(p=>canFitAnywhere(s,p))){ s.over = true; s.overReason = 'No fit. Shift over'; }
  return s.over;
}
// place the spool in tray slot `slot` with its top-left on (r0,c0). Returns what happened, for the page's effects.
function place(s, slot, r0, c0){
  const p = s.tray[slot];
  if (s.over || !p || !fits(p, r0, c0, s.grid)) return null;
  const g = s.grid, mine = new Set();
  p.cells.forEach(([r,c],i)=>{ g[r0+r][c0+c] = {m:p.masks[i], mat:p.mat, pid:p.id}; mine.add((r0+r)*N+c0+c); });
  // tie-ins with pipe already on the deck
  const ties = [];
  p.cells.forEach(([r,c])=>{
    const rr=r0+r, cc=c0+c, cell=g[rr][cc];
    for (const [dr,dc,b,o] of DIRS){
      if (!(cell.m&b)) continue;
      const nr=rr+dr, nc=cc+dc;
      if (nr<0||nc<0||nr>=N||nc>=N || mine.has(nr*N+nc)) continue;
      const nb = g[nr][nc];
      if (nb && (nb.m&o)) ties.push({r:rr, c:cc, dr, dc});
    }
  });
  const tie = ties.length;
  s.tray[slot] = null; s.stats.placed++;
  let gained = p.cells.length + tie*5;
  if (tie) s.stats.welds += tie;
  const lines = evalLines(g);
  const res = {piece:p, slot, r0, c0, ties, tie, lines, passes:0, clr:0, clean:false, rollGain:0, pre:null, refilled:false, gained:0};
  if (lines.length){
    s.streak++; s.grace = 3; s.stats.maxStreak = Math.max(s.stats.maxStreak, s.streak);
    let sum = 0, passes = 0, joints = 0;
    for (const ln of lines){ sum += lineScore(ln); if (ln.pass) passes++; joints += ln.joints; }
    const mult = lines.length * (1 + 0.25*(s.streak-1));
    if (s.mode==='endless'){ const before = s.rolls; s.rolls = Math.min(ROLLS_MAX, s.rolls + 1 + passes); res.rollGain = s.rolls - before; }
    const clr = Math.round(sum*mult);
    gained += clr;
    s.stats.lines += lines.length; s.stats.passes += passes; s.stats.welds += joints;
    res.pre = g.map(row=>row.slice());            // the deck as it stood before the clear (the page animates from it)
    for (const ln of lines) for (let k=0;k<N;k++){
      const r = ln.type==='row'?ln.i:k, c = ln.type==='row'?k:ln.i; g[r][c] = null;
    }
    if (g.every(row=>row.every(x=>!x))){ gained += 1000; res.clean = true; }
    res.passes = passes; res.clr = clr;
  } else {
    if (--s.grace <= 0) s.streak = 0;
  }
  s.score += gained; res.gained = gained;
  if (!s.tray.some(Boolean)){ refill(s); res.refilled = true; }
  s.log.push(['p', slot, r0, c0]);
  res.over = checkOver(s);
  return res;
}
// roll (rotate 90 degrees clockwise) the spool in a tray slot. Overtime: costs a roll, and can end the shift.
function roll(s, slot){
  if (s.over || !s.tray[slot]) return null;
  if (s.rolls <= 0) return {denied:true};
  s.tray[slot] = rotatePiece(s.tray[slot]);
  s.log.push(['r', slot]);
  let over = false;
  if (s.rolls !== Infinity){ s.rolls--; over = checkOver(s); }
  return {ok:true, over};
}
function replay(mode, seed, log){
  const s = create(mode, seed);
  for (const e of (log||[])){
    if (s.over) break;
    const r = e[0]==='p' ? place(s, e[1], e[2], e[3]) : e[0]==='r' ? roll(s, e[1]) : null;
    if (!r || r.denied) { s.bad = true; break; }       // a step the rules don't allow: the log was edited
  }
  s.log = (log||[]).slice(0, s.log.length);
  return s;
}
const api = {N, SHIFT_SPOOLS, ROLLS_START, ROLLS_MAX, DIRS, SHAPES, seedFrom, mulberry32, rotMask, bits, normalize, dims, rotatePiece, genPiece,
  emptyGrid, init, create, refill, spoolsLeft, fits, canFitAnywhere, evalLines, lineScore, checkOver, place, roll, replay,
  // the same aliases the other replay-gated cabinets use
  score: s => s.score, done: s => !!s.over};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.PFSim = api;
})(typeof window !== 'undefined' ? window : globalThis);
