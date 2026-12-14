// MYCO MERGE sim — pure deterministic 60 Hz fixed-step circle physics.
// Extracted VERBATIM from games/myco-merge/index.html @ main (0fd62b7), the
// ==SIM START== / ==SIM END== block — no line of the physics changed. House
// rules (Phase 0): no DOM/audio/window, one rng32 (mulberry32) for all state
// randomness, tick-only time, sqrt only (no trig). A run = seed + log of
// [step, x] drops and [step, -1] shakes (sim.log), replayed exactly by
// MYCO.replay(seed, log): replay.score === the score the player saw.
//
// The three house-API aliases at the bottom of the export (init/score/done)
// are pure aliases to the existing create/score-property/over-flag for the
// Phase-2 replay driver — they add no behavior.
// Deterministic fixed-step circle physics. No DOM, no Math.random, no trig.
// A run = seed + log of [step, x] drops and [step, -1] shakes (sim.log), so it can be replayed exactly:
//   MYCO.replay(seed, log, extraSteps).score === the score the player saw.
// Daily seed = local date as YYYYMMDD. Everything below this block is presentation only.
var MYCO = (function(){
  var W = 380, H = 560, DROP_Y = 38, LINE_Y = 88;
  var TIERS = [
    {n:'Spore',          r:13},
    {n:'Puffball',       r:18},
    {n:'Ink Cap',        r:24},
    {n:'Glow Bell',      r:31},
    {n:'Chanterelle',    r:38},
    {n:'Pink Morel',     r:46},
    {n:'Fly Agaric',     r:55},
    {n:"Lion's Mane",    r:64},
    {n:'Elf Cap',        r:74},
    {n:'Nebula Cap',     r:85},
    {n:'Great Toadstool',r:97}
  ];
  var MAXT = TIERS.length - 1;
  var PTS = [0, 2, 4, 8, 14, 22, 32, 44, 58, 74, 92];
  var BLOOM = 300;              // two Great Toadstools meet
  var DROP_W = [34, 28, 20, 11, 7]; // drop odds for tiers 0..4
  var G = 2300, SUB = 8, DT = 1/60, H_ = DT/SUB;
  var REST = 0.12, MU = 0.2, COOL = 28, GROW = 7;
  var DANGER_AGE = 75, DANGER_STEPS = 150, CHAIN_WIN = 75;
  var SHAKE_START = 1, SHAKE_MAX = 2, SHAKE_EARN = 8; // a shake charge; earn one more per Elf Cap or bigger

  function rng32(a){ return function(){ a|=0; a=a+0x6D2B79F5|0; var t=Math.imul(a^a>>>15,1|a);
    t=t+Math.imul(t^t>>>7,61|t)^t; return ((t^t>>>14)>>>0)/4294967296; }; }

  function roll(s){
    var tot=0,i; for(i=0;i<DROP_W.length;i++) tot+=DROP_W[i];
    var r=s.rng()*tot; for(i=0;i<DROP_W.length;i++){ r-=DROP_W[i]; if(r<0) return i; }
    return 0;
  }

  function create(seed){
    var s = {seed:seed>>>0, rng:rng32(seed>>>0), bodies:[], id:1, step:0, score:0,
      chain:0, bestChain:0, lastMerge:-9999, over:false, overT:0, cool:0, top:0, merges:0, drops:0, shakes:SHAKE_START,
      log:[], events:[]};
    s.cur = roll(s); s.next = roll(s);
    return s;
  }

  function addBody(s, t, x, y, vx, vy, r0){
    var b = {id:s.id++, t:t, x:x, y:y, vx:vx, vy:vy, w:0, a:0, r:r0||TIERS[t].r, rt:TIERS[t].r, age:0, dead:false};
    s.bodies.push(b); if(t>s.top) s.top=t; return b;
  }

  function clampX(t, x){ var r=TIERS[t].r; return x<r?r:(x>W-r?W-r:x); }

  function drop(s, x){
    if(s.over || s.cool>0) return false;
    x = Math.round(clampX(s.cur, x)*16)/16;
    addBody(s, s.cur, x, DROP_Y, 0, 0);
    s.log.push([s.step, x]); s.drops++;
    s.events.push({k:'drop', t:s.cur, x:x});
    s.cur = s.next; s.next = roll(s); s.cool = COOL;
    return true;
  }

  // Jar shake: every piece hops up with a small fixed sideways nudge. Logged as [step, -1].
  function shake(s){
    if(s.over || s.shakes<=0) return false;
    s.shakes--;
    for(var i=0;i<s.bodies.length;i++){ var b=s.bodies[i];
      b.vy -= 380 + 2400/b.r;
      b.vx += ((b.id*7)%5 - 2) * 55;
    }
    s.log.push([s.step, -1]);
    s.events.push({k:'shake', n:s.shakes});
    return true;
  }

  function wall(b, nx, ny){ // n points out of the wall into the body; wall is static
    var vn = b.vx*nx + b.vy*ny;
    if(vn >= 0) return;
    var tx=-ny, ty=nx;
    var vt = b.vx*tx + b.vy*ty;
    var dn = -(1+REST)*vn;
    var dt = -vt, lim = MU*dn; if(dt>lim) dt=lim; else if(dt<-lim) dt=-lim;
    b.vx += dn*nx + dt*tx; b.vy += dn*ny + dt*ty;
  }

  function mergePair(s, a, b){
    a.dead = b.dead = true;
    var x=(a.x+b.x)/2, y=(a.y+b.y)/2;
    var cm = (s.step - s.lastMerge <= CHAIN_WIN) ? s.chain+1 : 1;
    s.chain = cm; s.lastMerge = s.step; s.merges++; if(cm>s.bestChain) s.bestChain=cm;
    var mult = 1 + Math.min(cm-1, 8)*0.25, pts;
    if(a.t === MAXT){
      pts = Math.floor(BLOOM*mult);
      s.events.push({k:'bloom', x:x, y:y, pts:pts, chain:cm, ax:a.x, ay:a.y, bx:b.x, by:b.y, ot:a.t});
    } else {
      var nt = a.t+1;
      var nb = addBody(s, nt, x, y, (a.vx+b.vx)/2, (a.vy+b.vy)/2, Math.max(a.r,b.r));
      nb.age = DANGER_AGE; // merged pieces count for danger straight away
      pts = Math.floor(PTS[nt]*mult);
      s.events.push({k:'merge', t:nt, x:x, y:y, pts:pts, chain:cm, ax:a.x, ay:a.y, bx:b.x, by:b.y, ot:a.t, id:nb.id});
      if(nt>=SHAKE_EARN && s.shakes<SHAKE_MAX){ s.shakes++; s.events.push({k:'charge', n:s.shakes}); }
    }
    s.score += pts;
  }

  function step(s){
    if(s.over) return;
    var B = s.bodies, n, i, j, k;
    if(s.cool>0) s.cool--;
    for(i=0;i<B.length;i++){ var bb=B[i]; bb.age++; bb.px=bb.x; if(bb.r<bb.rt){ bb.r+= (bb.rt-bb.r)/GROW + 0.2; if(bb.r>bb.rt) bb.r=bb.rt; } }
    for(k=0;k<SUB;k++){
      n = B.length;
      for(i=0;i<n;i++){ var b=B[i]; if(b.dead) continue;
        b.vy += G*H_; b.vx *= 0.9995; b.vy *= 0.9995; b.w *= 0.998;
        b.x += b.vx*H_; b.y += b.vy*H_;
      }
      for(i=0;i<n;i++){ var p=B[i]; if(p.dead) continue;
        for(j=i+1;j<n;j++){ var q=B[j]; if(q.dead) continue;
          var dx=q.x-p.x, dy=q.y-p.y, rr=p.r+q.r, d2=dx*dx+dy*dy;
          if(d2 >= rr*rr) continue;
          if(p.t===q.t){ mergePair(s,p,q); break; }
          var d=Math.sqrt(d2), nx, ny;
          if(d<1e-9){ nx=0; ny=-1; d=0; } else { nx=dx/d; ny=dy/d; }
          var pen=rr-d, wp=1/(p.r*p.r), wq=1/(q.r*q.r), ws=wp+wq;
          var c=pen*0.85/ws;
          p.x-=nx*c*wp; p.y-=ny*c*wp; q.x+=nx*c*wq; q.y+=ny*c*wq;
          var rvx=q.vx-p.vx, rvy=q.vy-p.vy, vn=rvx*nx+rvy*ny;
          if(vn<0){
            var jn=-(1+REST)*vn/ws;
            p.vx-=jn*nx*wp; p.vy-=jn*ny*wp; q.vx+=jn*nx*wq; q.vy+=jn*ny*wq;
            var tx=-ny, ty=nx;
            var vt=(q.vx-p.vx)*tx+(q.vy-p.vy)*ty;
            var jt=-vt/ws, lim=MU*jn; if(jt>lim) jt=lim; else if(jt<-lim) jt=-lim;
            p.vx-=jt*tx*wp; p.vy-=jt*ty*wp; q.vx+=jt*tx*wq; q.vy+=jt*ty*wq;
          }
        }
      }
      for(i=0;i<B.length;i++){ var e=B[i]; if(e.dead) continue;
        if(e.x-e.r<0){ e.x=e.r; wall(e,1,0); }
        else if(e.x+e.r>W){ e.x=W-e.r; wall(e,-1,0); }
        if(e.y+e.r>H){ e.y=H-e.r; wall(e,0,-1); }
      }
      if(s.bodies.length !== n || hasDead(B)) { s.bodies = B = B.filter(alive); }
    }
    for(i=0;i<B.length;i++){ var rb=B[i]; if(rb.px!==undefined){ var mvx=rb.x-rb.px; if(mvx>0.05||mvx<-0.05) rb.a += mvx/rb.r*0.8; } } // visual roll from real motion
    // danger: anything settled poking above the line for too long ends the run
    var danger=false;
    for(i=0;i<B.length;i++){ var o=B[i]; if(o.age>DANGER_AGE && o.y-o.r<LINE_Y){ danger=true; break; } }
    s.overT = danger ? s.overT+1 : 0;
    if(s.overT>=DANGER_STEPS){ s.over=true; s.events.push({k:'over'}); }
    s.step++;
  }
  function alive(b){ return !b.dead; }
  function hasDead(B){ for(var i=0;i<B.length;i++) if(B[i].dead) return true; return false; }

  // Replay a recorded run: same seed + same drops = same score.
  function replay(seed, log, extraSteps){
    var s=create(seed), li=0, guard=0;
    while(li<log.length && guard<2e6){
      while(li<log.length && log[li][0]===s.step){ if(log[li][1]===-1) shake(s); else drop(s, log[li][1]); li++; }
      step(s); guard++; s.events.length=0;
      if(s.over) break;
    }
    for(var e=0;e<(extraSteps||0) && !s.over;e++){ step(s); s.events.length=0; }
    return s;
  }

  return {W:W,H:H,DROP_Y:DROP_Y,LINE_Y:LINE_Y,TIERS:TIERS,MAXT:MAXT,COOL:COOL,DANGER_STEPS:DANGER_STEPS,
    SHAKE_MAX:SHAKE_MAX,
    create:create, step:step, drop:drop, shake:shake, clampX:clampX, replay:replay, rng32:rng32,
    init:create, score:function(s){ return s.score; }, done:function(s){ return s.over ? 'over' : null; }};
})();
if(typeof module!=='undefined') module.exports = MYCO;
