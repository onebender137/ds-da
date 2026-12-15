// 137 sim — pure, seeded, deterministic. No DOM, no audio, no window, no Math.random,
// no Date.now. Everything that decides a run lives here; index.html only draws it.
//
// The puzzle maker (hashStr, mulberry32, solve, strip, makeNumbers, makePuzzle) and the
// fuse rule (compute) are copied VERBATIM from the prototype (prototypes/137/src/137.src.html,
// round 3), so every daily is the same puzzle the prototype made for that date.
//
// A run = a puzzle (daily key or uint32 seed) + a log of timed actions:
//   [t, 'f', i, op, j]   fuse slot i with slot j using op ('+','-','*','/')
//   [t, 'u']             undo
//   [t, 'r']             reset (undo-able, like the prototype)
//   [t, 'L']             lock in (ends the run with the closest number)
// t = whole milliseconds since the player pressed Start (the clock keeps running
// through pauses, as in the prototype). A fuse that hits the target ends the run at its t.
// N137.replay(puzzle, log).score === the score the player saw.
var N137 = (function(){
  'use strict';

  /* ---- verbatim from the prototype: seeded rng, solver, generator ---- */
  function hashStr(s){let h=1779033703^s.length;for(let i=0;i<s.length;i++){h=Math.imul(h^s.charCodeAt(i),3432918353);h=h<<13|h>>>19}
    h=Math.imul(h^h>>>16,2246822507);h=Math.imul(h^h>>>13,3266489909);return(h^=h>>>16)>>>0}
  function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
  const rngFor=seed=>mulberry32(hashStr(seed));
  function solve(nums){
    const best=new Map(),seen=new Set();
    (function rec(items){
      for(const it of items){const b=best.get(it.v);if(!b||it.n-1<b.ops)best.set(it.v,{ops:it.n-1,expr:it.e})}
      if(items.length<2)return;
      const key=items.map(i=>i.v+':'+i.n).sort().join(',');
      if(seen.has(key))return;seen.add(key);
      for(let i=0;i<items.length;i++)for(let j=i+1;j<items.length;j++){
        let a=items[i],b=items[j];if(a.v<b.v){const t=a;a=b;b=t}
        const rest=items.filter((_,k)=>k!==i&&k!==j),n=a.n+b.n,push=(v,e)=>rec(rest.concat([{v,n,e}]));
        push(a.v+b.v,'('+a.e+' + '+b.e+')');
        if(a.v!==b.v)push(a.v-b.v,'('+a.e+' − '+b.e+')');
        if(b.v!==1)push(a.v*b.v,'('+a.e+' × '+b.e+')');
        if(b.v!==1&&a.v%b.v===0)push(a.v/b.v,'('+a.e+' ÷ '+b.e+')');
      }
    })(nums.map(v=>({v,n:1,e:String(v)})));
    return best;
  }
  const strip=e=>e.startsWith('(')&&e.endsWith(')')?e.slice(1,-1):e;
  function makeNumbers(r){
    const bp=[25,50,75,100],out=[],k=r()<.25?1:(r()<.85?2:3);
    for(let i=0;i<k;i++)out.push(bp.splice(Math.floor(r()*bp.length),1)[0]);
    const sp=[1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10];
    while(out.length<6)out.push(sp.splice(Math.floor(r()*sp.length),1)[0]);
    for(let i=out.length-1;i>0;i--){const j=Math.floor(r()*(i+1));[out[i],out[j]]=[out[j],out[i]]}
    return out;
  }
  function makePuzzle(seed,tier){
    const r=rngFor(seed);
    for(let t=0;t<300;t++){
      const nums=makeNumbers(r),sol=solve(nums);
      if(tier==='alpha'){const s=sol.get(137);if(s&&s.ops>=3&&s.ops<=4)return{nums,target:137,ops:s.ops,expr:strip(s.expr)};continue}
      const hi=tier==='easy'?500:999,maxOps=tier==='easy'?3:4,c=[];
      for(const[v,s]of sol)if(v>=101&&v<=hi&&s.ops>=3&&s.ops<=maxOps&&v!==137)c.push(v);
      if(c.length<8)continue;
      c.sort((a,b)=>a-b);const v=c[Math.floor(r()*c.length)],s=sol.get(v);
      return{nums,target:v,ops:s.ops,expr:strip(s.expr)};
    }
    return{nums:[100,25,6,2,7,4],target:137,ops:3,expr:'(100 + 25) + (6 × 2)'};
  }
  const wrap=t=>t.made?'('+t.e+')':t.e;
  function compute(A,B,o){
    const[H,L]=A.v>=B.v?[A,B]:[B,A];
    if(o==='+')return{v:A.v+B.v,txt:A.v+' + '+B.v,e:wrap(A)+' + '+wrap(B)};
    if(o==='*')return{v:A.v*B.v,txt:A.v+' × '+B.v,e:wrap(A)+' × '+wrap(B)};
    if(o==='-'){if(H.v===L.v)return{err:'That makes zero'};return{v:H.v-L.v,txt:H.v+' − '+L.v,e:wrap(H)+' − '+wrap(L)}}
    if(H.v%L.v!==0)return{err:H.v+' ÷ '+L.v+" isn't whole"};return{v:H.v/L.v,txt:H.v+' ÷ '+L.v,e:wrap(H)+' ÷ '+wrap(L)};
  }
  /* ---- end verbatim ---- */

  // Daily puzzles are keyed by the arcade day (DSDA.daily.key(), 'YYYYMMDD', America/Moncton).
  // The seed string is the prototype's ('dsda-137|YYYY-MM-DD'), so the puzzles match it.
  // Weekday comes from the key itself (UTC arithmetic), never from the device clock.
  function keyParts(k){ k=String(k); return [+k.slice(0,4), +k.slice(4,6), +k.slice(6,8)]; }
  function weekday(k){ const p=keyParts(k); return new Date(Date.UTC(p[0],p[1]-1,p[2])).getUTCDay(); }
  function tierForKey(k){ const w=weekday(k); return w===5?'alpha':(w>=1&&w<=3?'easy':'hard'); }
  function dashed(k){ k=String(k); return k.slice(0,4)+'-'+k.slice(4,6)+'-'+k.slice(6,8); }
  function dailyPuzzle(k){
    k=String(k); const tier=tierForKey(k);
    return Object.assign(makePuzzle('dsda-137|'+dashed(k),tier),{kind:'daily',key:k,seed:null,tier,alpha:tier==='alpha'});
  }
  // Free play / challenge puzzles come from a uint32 seed (challenge seeds arrive this way).
  function seedPuzzle(seed){
    seed=seed>>>0; const r=mulberry32(seed)(), tier=r<.15?'alpha':(r<.55?'easy':'hard');
    return Object.assign(makePuzzle('prac|'+seed,tier),{kind:'seed',key:null,seed,tier,alpha:tier==='alpha'});
  }
  function puzzleOf(ref){ return (typeof ref==='string' && /^\d{8}$/.test(ref)) ? dailyPuzzle(ref) : seedPuzzle(+ref); }

  // Board score (proposal, see the release note): a hit beats any miss.
  //   hit:  1000 + (370 − seconds/2), floor 1000  → 1370 at 0:00, 1340 at 1:00, 1000 from 12:20 on
  //   miss: 600 − 30 per number off, floor 10    → 570 at 1 off, 300 at 10 off
  function points(off, secs){ return off===0 ? 1000+Math.max(0,370-Math.floor(secs/2)) : Math.max(10,600-30*off); }

  const orig=v=>({v,n:1,made:false,ops:[],e:String(v)});
  const copyT=t=>t&&{v:t.v,n:t.n,made:t.made,ops:t.ops.slice(),e:t.e};
  const snap=s=>s.tiles.map(copyT);
  const OPS={'+':1,'-':1,'*':1,'/':1};

  function create(puzzle){
    const p=typeof puzzle==='object'?puzzle:puzzleOf(puzzle);
    return {p, tiles:p.nums.map(orig), hist:[], log:[], t:0, done:false, bad:false, result:null, fuses:0};
  }
  function stamp(s,t){ t=Math.max(0,Math.round(+t||0)); if(t<s.t) t=s.t; s.t=t; return t; } // time never runs backwards
  function atStart(s){ return s.tiles.every(t=>t&&!t.made); }
  function closest(s){ let b=null; s.tiles.forEach((t,k)=>{if(!t)return;const o=Math.abs(t.v-s.p.target);if(!b||o<b.off||(o===b.off&&t.n<b.n))b={v:t.v,off:o,n:t.n,t,slot:k}});
    return b||{v:0,off:s.p.target,n:0,t:null,slot:-1}; }
  // Fuse tile i into tile j (j keeps the result, i empties), exactly as the prototype did.
  function fuse(s,i,op,j,t){
    if(s.done||!OPS[op]||i===j||!s.tiles[i]||!s.tiles[j]) return {err:'bad move'};
    const A=s.tiles[i],B=s.tiles[j],r=compute(A,B,op);
    if(r.err) return {err:r.err};               // a refused fuse changes nothing and is not logged
    t=stamp(s,t);
    s.hist.push({snap:snap(s),chip:r.txt+' = '+r.v,op});
    s.tiles[i]=null;
    s.tiles[j]={v:r.v,n:A.n+B.n,made:true,ops:A.ops.concat(B.ops,[op]),e:r.e};
    s.log.push([t,'f',i,op,j]); s.fuses++;
    const win=r.v===s.p.target;
    if(win) end(s,t);
    return {v:r.v,txt:r.txt,win,a:A,b:B};
  }
  function undo(s,t){
    if(s.done||!s.hist.length) return false;
    t=stamp(s,t); const h=s.hist.pop(); s.tiles=h.snap.map(copyT); s.log.push([t,'u']); return true;
  }
  function reset(s,t){
    if(s.done||atStart(s)) return false;
    t=stamp(s,t); s.hist.push({snap:snap(s),chip:null,op:null,reset:true}); s.tiles=s.p.nums.map(orig); s.log.push([t,'r']); return true;
  }
  function lock(s,t){ if(s.done) return null; t=stamp(s,t); s.log.push([t,'L']); return end(s,t); }
  function end(s,t){
    const c=closest(s),secs=Math.round(t/1000),tt=c.t||{ops:[],e:'',made:false};
    s.done=true;
    s.result={target:s.p.target,best:c.v,off:c.off,n:c.n,secs,ms:t,ops:tt.ops.slice(),path:tt.made?tt.e:'',slot:c.slot,
      alpha:!!s.p.alpha,score:points(c.off,secs)};
    return s.result;
  }
  // Apply one logged action. Returns false (and marks the run bad) if it isn't a legal move.
  function apply(s,a){
    if(!Array.isArray(a)||s.done){ s.bad=true; return false; }
    const t=a[0]; if(!(t>=0)||t<s.t){ s.bad=true; return false; }
    let ok;
    if(a[1]==='f') ok=!fuse(s,a[2],a[3],a[4],t).err;
    else if(a[1]==='u') ok=undo(s,t);
    else if(a[1]==='r') ok=reset(s,t);
    else if(a[1]==='L') ok=!!lock(s,t);
    if(!ok) s.bad=true;
    return !!ok;
  }
  // Replay a recorded run: same puzzle + same log = same result and score.
  function replay(puzzle,log){
    const s=create(puzzle);
    for(let k=0;k<(log||[]).length;k++){ if(!apply(s,log[k])) break; }
    return s;
  }

  return {
    // puzzles
    makePuzzle, solve, compute, hashStr, mulberry32, dailyPuzzle, seedPuzzle, puzzleOf, tierForKey, weekday, points,
    // runs
    create, fuse, undo, reset, lock, apply, replay, closest, atStart,
    // house API aliases (same shape as MYCO): init / score / done
    init:create, score:function(s){ return s.result ? s.result.score : 0; }, done:function(s){ return s.done ? 'over' : null; }
  };
})();
if(typeof module!=='undefined') module.exports = N137;
