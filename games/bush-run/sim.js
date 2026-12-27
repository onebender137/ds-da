// BUSH RUN sim, copied verbatim from the SIM block of games/bush-run/index.html (between its SIM START and SIM END markers).
// Pure and deterministic: no DOM, no Math.random, no Date. SIM.replay(seed, [[tick, mask]]) -> {score, dist, berries, fids, cause, ticks}.
// Use it in the Worker or a test to re-check a posted score. Do not edit by hand; re-copy from index.html if the sim ever changes.
// ==SIM START==
// Pure, deterministic simulation. Same seed + same input log = same run, on any device.
var SIM = (function(){
  var DT = 1/120, LANE_W = 1.7;
  function hashStr(s){ var h = 1779033703 ^ s.length; for (var i=0;i<s.length;i++){ h = Math.imul(h ^ s.charCodeAt(i), 3432918353); h = (h<<13)|(h>>>19); } h = Math.imul(h ^ (h>>>16), 2246822507); h = Math.imul(h ^ (h>>>13), 3266489909); return (h ^= h>>>16)>>>0; }
  function rnd(st){ var t = (st.rs = (st.rs + 0x6D2B79F5)|0); t = Math.imul(t ^ (t>>>15), t|1); t ^= t + Math.imul(t ^ (t>>>7), t|61); return ((t ^ (t>>>14))>>>0)/4294967296; }
  function ri(st,n){ return Math.floor(rnd(st)*n); }
  function speedAt(d){ return Math.min(12 + d/75, 27); }
  function laneX(l){ return (l-1)*LANE_W; }

  function create(seed){
    var st = { seed:String(seed), rs:hashStr(String(seed))|0, tick:0, d:0, lane:1, x:0, y:0, vy:0, slide:0, jumpBuf:0, slideQueued:false,
      alive:true, cause:null, berries:0, fids:0, hat:0, dope:0, swarm:0, slow:0, inv:0, objs:[], genZ:72, rowN:0, lastTruckZ:-999, events:[] };
    // warm-up: a sign and a few berries on the empty stretch
    st.objs.push({t:'sign', k:'deadend', z:14, side:1});
    for (var i=0;i<5;i++) st.objs.push({t:'berry', z:30+i*2.4, lanes:[1], y:0.5});
    gen(st);
    return st;
  }

  function berryLine(st, lane, z0, n, sp){ for (var i=0;i<n;i++) st.objs.push({t:'berry', z:z0+i*sp, lanes:[lane], y:0.5}); }
  function berryArc(st, lane, zc, v){ // follows a jump arc centred on zc
    var air = 0.64, span = v*air;
    for (var i=0;i<5;i++){ var f=i/4, t=f*air; st.objs.push({t:'berry', z:zc-span/2+f*span, lanes:[lane], y:0.45+9.6*t-15*t*t}); }
  }
  function others(l){ return [0,1,2].filter(function(x){return x!==l;}); }

  function genRow(st){
    var z = st.genZ, v = speedAt(z), diff = Math.min(1, z/2500), n = st.rowN++;
    var r = rnd(st), free = ri(st,3), pick;
    // pattern weights shift with distance
    var w = [ ['rock1', 3-diff*1.5], ['rock2', 1+diff*2], ['log', 2], ['logRock', diff*2], ['moose', 1.2+diff], ['puddle', 1.4], ['truck', z>700 ? 0.6+diff : 0], ['mooseRock', z>1200 ? diff*1.5 : 0] ];
    var tot = 0; w.forEach(function(p){tot+=p[1];}); var acc = 0, roll = r*tot;
    for (var i=0;i<w.length;i++){ acc+=w[i][1]; if (roll<=acc){ pick=w[i][0]; break; } }
    if (!pick) pick = 'rock1';
    var extra = 0;
    switch(pick){
      case 'rock1': {
        var bl = ri(st,3); st.objs.push({t: rnd(st)<0.5?'rock':'pile', z:z, lanes:[bl]});
        var bf = others(bl)[ri(st,2)]; berryLine(st, bf, z-6, 5, 2.4); break; }
      case 'rock2': {
        others(free).forEach(function(l){ st.objs.push({t: rnd(st)<0.6?'rock':'pile', z:z, lanes:[l]}); });
        berryLine(st, free, z-5, 4, 2.4); break; }
      case 'log': {
        st.objs.push({t:'spruce', z:z, lanes:[0,1,2]}); berryArc(st, ri(st,3), z, v); break; }
      case 'logRock': {
        var two = others(free); st.objs.push({t:'spruce', z:z, lanes:two});
        st.objs.push({t:'rock', z:z, lanes:[free]});
        berryArc(st, two[ri(st,2)], z, v); break; }
      case 'moose': {
        var left = ri(st,2); var ml = left ? [0,1] : [1,2];
        st.objs.push({t:'sign', k:'moose', z:z-38, side: left?1:-1});
        st.objs.push({t:'moose', z:z, lanes:ml, face: rnd(st)<0.5?-1:1});
        berryLine(st, left?2:0, z-4, 3, 2.4); break; }
      case 'mooseRock': {
        var left2 = ri(st,2); var ml2 = left2 ? [0,1] : [1,2];
        st.objs.push({t:'sign', k:'moose', z:z-38, side: left2?1:-1});
        st.objs.push({t:'moose', z:z, lanes:ml2, face: rnd(st)<0.5?-1:1});
        st.objs.push({t:'pile', z:z, lanes:[left2?2:0]});
        berryLine(st, ml2[ri(st,2)], z-0.5, 2, 1.2); break; }
      case 'puddle': {
        var pl = ri(st,3); st.objs.push({t:'puddle', z:z, lanes:[pl]});
        if (rnd(st)<0.5){ var p2 = others(pl)[ri(st,2)]; st.objs.push({t:'puddle', z:z+(rnd(st)<.5?3:-3), lanes:[p2]}); }
        berryLine(st, pl, z-1.2, 3, 1.2); break; }
      case 'truck': {
        var tl = ri(st,3); st.objs.push({t:'truck', z:z, lanes:[tl], vz:0, armed:false});
        berryLine(st, others(tl)[ri(st,2)], z-10, 5, 2.4);
        extra = 18; break; }
    }
    // rare pickups between rows
    var pr = rnd(st);
    if (pr < 0.035) st.objs.push({t:'hat', z:z+v*0.55, lanes:[ri(st,3)], y:0.6});
    else if (pr < 0.07) st.objs.push({t:'dope', z:z+v*0.55, lanes:[ri(st,3)], y:0.6});
    else if (pr < 0.12) st.objs.push({t:'fid', z:z+v*0.55, lanes:[ri(st,3)], y:0.5});
    // reaction gap scales with speed: ~1.25s early, ~0.95s late
    var gap = v*(1.25 - diff*0.3) + rnd(st)*v*0.35 + extra;
    st.genZ = z + gap;
  }

  function gen(st){
    while (st.genZ < st.d + 190) {
      // look ahead: if this row will be a truck we cannot know yet, so trucks reserve their own room (see genRow extra + pre-gap below)
      genRow(st);
      var last = st.objs[st.objs.length-1];
      for (var i=st.objs.length-1;i>=0 && i>st.objs.length-8;i--){ if (st.objs[i].t==='truck' && !st.objs[i].spaced){ st.objs[i].spaced=true;
        // push the truck (and its berries) forward so the stretch before it is clear for its approach
        var tz = st.objs[i].z, shift = 45;
        for (var j=i;j<st.objs.length;j++) if (st.objs[j].z>=tz-12) st.objs[j].z += shift;
        st.genZ += shift; } }
    }
    // drop things well behind the player
    if (st.objs.length > 120) st.objs = st.objs.filter(function(o){ return o.z > st.d - 12; });
  }

  // input: bitmask 1=left 2=right 4=jump 8=slide (edges this tick)
  function step(st, inp){
    if (!st.alive) return;
    st.events.length = 0;
    st.tick++;
    var dt = DT;
    if (inp & 1) st.lane = Math.max(0, st.lane-1);
    if (inp & 2) st.lane = Math.min(2, st.lane+1);
    var onGround = st.y <= 0 && st.vy <= 0;
    if (inp & 4) st.jumpBuf = 18;
    if (inp & 8){
      if (onGround){ st.slide = 0.62; st.jumpBuf = 0; st.events.push('slide'); }
      else { st.vy = Math.min(st.vy, -16); st.slideQueued = true; st.jumpBuf = 0; }
    }
    if (st.jumpBuf > 0){ st.jumpBuf--; if (onGround){ st.vy = 9.6; st.slide = 0; st.jumpBuf = 0; onGround=false; st.events.push('jump'); } }
    // vertical
    if (st.y > 0 || st.vy > 0){ st.vy -= 30*dt; st.y += st.vy*dt; if (st.y <= 0){ st.y = 0; st.vy = 0; st.events.push('land'); if (st.slideQueued){ st.slideQueued=false; st.slide=0.62; st.events.push('slide'); } } }
    if (st.slide > 0) st.slide = Math.max(0, st.slide - dt);
    // lateral
    var tx = laneX(st.lane), dx = tx - st.x, mv = 13*dt;
    st.x = Math.abs(dx) <= mv ? tx : st.x + Math.sign(dx)*mv;
    // forward
    var v = speedAt(st.d) * (st.slow > 0 ? 0.72 : 1);
    st.d += v*dt;
    if (st.slow > 0) st.slow = Math.max(0, st.slow - dt);
    if (st.swarm > 0) st.swarm = Math.max(0, st.swarm - dt);
    if (st.dope > 0) st.dope = Math.max(0, st.dope - dt);
    if (st.inv > 0) st.inv = Math.max(0, st.inv - dt);
    // collisions
    var objs = st.objs;
    for (var i=0;i<objs.length;i++){
      var o = objs[i];
      if (o.t === 'truck'){
        if (!o.armed && o.z - st.d < 75){ o.armed = true; st.events.push('truck'); }
        if (o.armed && !o.dead) o.z -= 8*dt;
      }
      if (o.done || !o.lanes) continue;
      var dz = o.z - st.d;
      if (dz > 3 || dz < -3) continue;
      var lat = false;
      for (var k=0;k<o.lanes.length;k++) if (Math.abs(st.x - laneX(o.lanes[k])) < 0.78) { lat = true; break; }
      if (!lat) continue;
      var depth = o.t==='truck' ? 1.7 : o.t==='pile' ? 0.8 : o.t==='puddle' ? 0.8 : o.t==='spruce' ? 0.35 : 0.55;
      if (Math.abs(dz) > depth + 0.3) continue;
      switch(o.t){
        case 'berry': case 'fid': case 'hat': case 'dope':
          if (Math.abs((o.y||0.5) - (st.y + 0.6)) < 1.0){
            o.done = true;
            if (o.t==='berry'){ st.berries++; st.events.push('berry'); }
            else if (o.t==='fid'){ st.fids++; st.events.push('fid'); }
            else if (o.t==='hat'){ st.hat = 1; st.events.push('hat'); }
            else { st.dope = 20; st.swarm = 0; st.events.push('dope'); }
          }
          break;
        case 'puddle':
          if (st.y < 0.25){ o.done = true; st.events.push('splash');
            if (st.dope > 0) break;
            if (st.swarm > 0){ kill(st, 'flies'); return; }
            st.slow = 0.9; st.swarm = 6; st.events.push('swarm'); }
          break;
        case 'spruce':
          if (st.y < 0.4) hard(st, o);
          break;
        case 'moose':
          if (!(st.slide > 0 && st.y < 0.2)) hard(st, o);
          break;
        default: // rock, pile, truck
          hard(st, o);
      }
      if (!st.alive) return;
    }
    if ((st.tick & 63) === 0) gen(st);
  }
  function hard(st, o){
    if (st.inv > 0) return;
    if (st.hat){ st.hat = 0; st.inv = 0.8; o.done = true; o.dead = true; st.events.push('bonk'); return; }
    kill(st, o.t);
  }
  function kill(st, cause){ st.alive = false; st.cause = cause; st.events.push('dead'); }
  function score(st){ return Math.floor(st.d) + st.berries*5 + st.fids*50; }

  // headless replay: log is [[tick, mask], ...]
  function replay(seed, log, maxTicks){
    var st = create(seed), li = 0; maxTicks = maxTicks || 120*60*30;
    while (st.alive && st.tick < maxTicks){
      var m = 0; while (li < log.length && log[li][0] === st.tick+1){ m |= log[li][1]; li++; }
      step(st, m);
    }
    return { score: score(st), dist: Math.floor(st.d), berries: st.berries, fids: st.fids, cause: st.cause, ticks: st.tick };
  }
  return { DT:DT, LANE_W:LANE_W, create:create, step:step, score:score, replay:replay, speedAt:speedAt, laneX:laneX, hashStr:hashStr };
})();
// ==SIM END==
if (typeof module !== 'undefined' && module.exports) module.exports = SIM;
