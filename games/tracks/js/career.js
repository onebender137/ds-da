// TRACK MX career: circuits of events, 3 stars each, a rival showdown at the end. Stars also open tracks in free play.
import { TRACKS, trackById, ord, fmt } from './core.js?v=3';
import { loadProg, saveProg } from './garage.js?v=5';

/* goals: kind + numbers. A goal is judged at the flag; counts (and a broken "no crashes") also show live while you ride. */
const finish = (txt = 'FINISH THE EVENT') => ({ k:'finish', txt });
const top = n => ({ k:'top', n, txt:n === 1 ? 'WIN THE RACE' : 'FINISH TOP ' + n });
const time = n => ({ k:'time', n, txt:'BEAT ' + fmt(n) });
const count = (of, n, txt) => ({ k:'count', of, n, txt });
const clean = (win, txt) => ({ k:'clean', win, txt:txt || (win ? 'WIN WITHOUT CRASHING' : 'NO CRASHES') });

export const CIRCUITS = [
  { id:'backwoods', name:'BACKWOODS', tag:'PINE VALLEY · MUDDY HOLLOW', boss:3, bossAt:10, events:[
    { id:'b1', name:'FIRST GATE',     mode:'race', track:'pine',   weather:'clear', laps:2, diff:'ROOKIE', skill:'POP',
      tip:'Hold POP on the run-up and let go in the gold zone at the lip. Higher, faster, and it fills your boost.',
      goals:[finish('FINISH THE RACE'), top(3), count('perfect', 3, '3 PERFECT POPS')] },
    { id:'b2', name:'RAIL IT',        mode:'tt',   track:'pine',   diff:'ROOKIE', skill:'SLIDE',
      tip:'Hold SLIDE as you turn in and let go on the way out. Every good slide fires you out of the corner.',
      goals:[finish('FINISH THE RUN'), count('drifts', 5, '5 POWER SLIDES'), time(118)] },
    { id:'b3', name:'AIR SCHOOL',     mode:'fs',   track:'pine',   diff:'ROOKIE', skill:'TRICKS',
      tip:'In the air, hold POP again with a direction. Let go before you land. Mixing tricks pays more than repeating one.',
      goals:[finish('RIDE THE SESSION'), count('kindN', 3, '3 DIFFERENT TRICKS'), count('fsScore', 7000, 'SCORE 7,000')] },
    { id:'b4', name:'MUD BATH',       mode:'race', track:'hollow', weather:'rain', laps:2, diff:'ROOKIE', skill:'WET GRIP',
      tip:'Rain means less grip: turn in earlier, be patient on the exits, and save your boost for the straights.',
      goals:[finish('FINISH THE RACE'), top(2), clean(false)] },
    { id:'b5', name:'UPSIDE DOWN',    mode:'fs',   track:'pine',   diff:'ROOKIE', skill:'BACKFLIP',
      tip:'On a big jump, tap SLIDE right after take-off. The bike has to come all the way round, so go early.',
      goals:[finish('RIDE THE SESSION'), count('flips', 1, 'LAND A BACKFLIP'), count('flips', 5, 'LAND 5 BACKFLIPS')] },
    { id:'b6', name:'HOLLOW POINT',   mode:'tt',   track:'hollow', diff:'ROOKIE', skill:'LANDINGS',
      tip:'Match the bike to the downslope as you land. The gauge turns green when it is right: free speed and boost.',
      goals:[finish('FINISH THE RUN'), count('perfectLand', 4, '4 PERFECT LANDINGS'), time(124)] },
    { id:'b7', name:'HALE SHOWDOWN',  mode:'race', track:'pine',   weather:'rain', laps:3, diff:'AMATEUR', rivals:[3], boss:true, skill:'ONE ON ONE',
      tip:'“I don’t do flashy. I just don’t miss.” HALE is smooth and rarely errs. Win the jumps and spend your boost well.',
      goals:[finish('FINISH THE RACE'), { ...top(1), txt:'BEAT HALE' }, clean(true, 'BEAT HALE, NO CRASHES')] },
  ] },
  { id:'sun',     name:'SUN & SAND',     tag:'RED CANYON · SURF SANDS', soon:true, events:[] },
  { id:'lights',  name:'STADIUM LIGHTS', tag:'NIGHT STADIUM',           soon:true, events:[] },
  { id:'protour', name:'PRO TOUR',       tag:'ALL FIVE TRACKS',         soon:true, events:[] },
];
export const BOSS_UNLOCK = { b7:'beatHale' };   // garage unlock key won by beating that showdown

/* ---------------- progress (lives in the garage save) ---------------- */
const car = p => (p.career = p.career || { got:{} });
export const evStars = (p, id) => { const g = car(p).got[id]; return g ? g.filter(Boolean).length : 0; };
export const totalStars = p => Object.keys(car(p).got).reduce((a, id) => a + evStars(p, id), 0);
export const circuitStars = (p, c) => c.events.reduce((a, e) => a + evStars(p, e.id), 0);
export const beat = (p, id) => !!(car(p).got[id] || [])[1];   // showdowns: goal 2 = you won
export function evLock(p, c, i){                               // null = open, else why not
  const ev = c.events[i];
  if (ev.boss){ const n = circuitStars(p, c) - evStars(p, ev.id); return n >= c.bossAt ? null : `OPENS AT ${c.bossAt} ★ (YOU HAVE ${n})`; }
  return i === 0 || evStars(p, c.events[i - 1].id) ? null : 'FINISH ' + c.events[i - 1].name + ' FIRST';
}
export function nextEvent(p){
  for (const c of CIRCUITS) for (let i = 0; i < c.events.length; i++) if (!evStars(p, c.events[i].id) && !evLock(p, c, i)) return { c, i };
  for (const c of CIRCUITS) for (let i = 0; i < c.events.length; i++) if (evStars(p, c.events[i].id) < 3 && !evLock(p, c, i)) return { c, i };
  return { c:CIRCUITS[0], i:0, all:true };
}

/* ---------------- free-play tracks ---------------- */
const TRACK_RULE = {
  hollow:  { ok:p => evStars(p, 'b3') > 0, txt:'FINISH AIR SCHOOL' },
  canyon:  { ok:p => totalStars(p) >= 8,   txt:'8 CAREER ★' },
  coast:   { ok:p => totalStars(p) >= 12,  txt:'12 CAREER ★' },
  stadium: { ok:p => beat(p, 'b7'),        txt:'BEAT HALE' },
};
// anyone who was already playing before Career existed keeps every track (decided once, then remembered)
export function grandfather(){
  const p = loadProg(), c = car(p);
  if (c.veteran === undefined){
    let old = p.earned > 0;
    try { old = old || +localStorage.getItem('tracks:wins:v4') > 0 || TRACKS.some(t => localStorage.getItem('tracks:best:v4:' + t.id) || localStorage.getItem('tracks:fs:v1:' + t.id)); } catch (e){}
    c.veteran = old ? 1 : 0; saveProg(p);
  }
}
export const trackLock = (p, id) => { const r = TRACK_RULE[id]; return !r || car(p).veteran || r.ok(p) ? null : r.txt; };

/* ---------------- judging ---------------- */
// c = { s, pos, t, done }; returns { met, fail, prog }
export function judge(g, c){
  const s = c.s;
  if (g.k === 'finish') return { met:c.done };
  if (g.k === 'top') return { met:c.done && c.pos <= g.n };
  if (g.k === 'time') return { met:c.done && c.t <= g.n, fail:c.t > g.n };
  if (g.k === 'clean') return { met:c.done && !s.crashes && (!g.win || c.pos === 1), fail:s.crashes > 0 };
  const v = s[g.of] || 0;
  return { met:v >= g.n, prog:Math.min(v, g.n).toLocaleString('en-US') + '/' + g.n.toLocaleString('en-US') };
}
// record a finished event: stars are kept per goal, across attempts
export function record(p, ev, c){
  const before = totalStars(p), locked = TRACKS.filter(t => trackLock(p, t.id)), had = beat(p, ev.id), got = (car(p).got[ev.id] || [0, 0, 0]).slice();
  const now = ev.goals.map(g => judge(g, c).met), fresh = now.map((m, i) => m && !got[i]);
  now.forEach((m, i) => { if (m) got[i] = 1; });
  car(p).got[ev.id] = got;
  return { now, fresh, got, gained:totalStars(p) - before, opened:locked.filter(t => !trackLock(p, t.id)), bossWin:!!ev.boss && !had && !!got[1] };
}
export const starRow = got => [0, 1, 2].map(i => `<i class="st ${got && got[i] ? 'on' : ''}">★</i>`).join('');

/* ---------------- the map screen ---------------- */
const MODE_TXT = { race:'RACE', tt:'BEAT THE CLOCK', fs:'FREESTYLE' };
export function createCareer({ $, onRide, thumb }){
  let ci = 0, ei = 0;
  function render(){
    const p = loadProg(), c = CIRCUITS[ci], ev = c.events[ei];
    $('carStars').textContent = '★ ' + totalStars(p);
    $('carTabs').innerHTML = CIRCUITS.map((x, i) => `<button class="btn chip ${i === ci ? 'sel' : ''}" data-c="${i}">${i + 1}. ${x.name}${x.soon ? '' : ` <b>${circuitStars(p, x)}/${x.events.length * 3}</b>`}</button>`).join('');
    for (const b of $('carTabs').children) b.addEventListener('click', () => { ci = +b.dataset.c; ei = 0; render(); });
    if (c.soon){
      $('carMap').innerHTML = `<div class="carSoon"><b>${c.name}</b><span>${c.tag}</span><em>UNDER CONSTRUCTION</em></div>`;
      $('carInfo').innerHTML = `<p class="carTip">This circuit is still being built. Until then, stars you earn in BACKWOODS open its tracks in free play.</p>`;
      $('carGo').classList.add('hidden'); return;
    }
    $('carMap').innerHTML = c.events.map((e, i) => {
      const lk = evLock(p, c, i), n = evStars(p, e.id);
      return `<button class="node ${i === ei ? 'sel' : ''} ${lk ? 'locked' : n ? 'done' : 'open'} ${e.boss ? 'boss' : ''}" data-e="${i}" aria-label="${e.name}${lk ? ' (locked)' : ''}"><span class="num">${lk ? '🔒' : e.boss ? '🏆' : i + 1}</span><span class="nn">${e.name}</span><span class="ns">${starRow(car(p).got[e.id])}</span></button>`;
    }).join('');
    for (const b of $('carMap').children) b.addEventListener('click', () => { ei = +b.dataset.e; render(); $('carMap').children[ei].focus({ preventScroll:true }); });
    const lk = evLock(p, c, ei), t = trackById(ev.track), got = car(p).got[ev.id] || [];
    $('carInfo').innerHTML = `<div class="ciTop"><canvas id="carThumb" width="200" height="120"></canvas><div><b class="ciName">${ev.name}</b><span class="ciMeta">${MODE_TXT[ev.mode]} · ${t.name}${ev.mode === 'fs' ? ' · 2 MIN' : ' · ' + (ev.laps || t.laps) + ' LAPS'}${(ev.weather || t.weather) === 'rain' ? ' · 🌧 RAIN' : ''}</span><span class="ciSkill">${ev.skill}</span></div></div>
      <p class="carTip">${ev.tip}</p>` + ev.goals.map((g, i) => `<div class="goal ${got[i] ? 'on' : ''}"><i>★</i>${g.txt}</div>`).join('');
    thumb(t, $('carThumb'));
    const go = $('carGo'); go.classList.remove('hidden'); go.disabled = !!lk; go.textContent = lk ? '🔒 ' + lk : evStars(p, ev.id) ? '▶ RIDE AGAIN' : '▶ RIDE';
  }
  $('carGo').addEventListener('click', () => { const c = CIRCUITS[ci], ev = c.events[ei]; if (!ev || evLock(loadProg(), c, ei)) return; $('career').classList.add('hidden'); onRide(ev); });
  return {
    open(){ const n = nextEvent(loadProg()); ci = CIRCUITS.indexOf(n.c); ei = n.i; $('career').classList.remove('hidden'); render(); const el = $('carMap').children[ei]; if (el) el.scrollIntoView({ block:'nearest', inline:'center' }); },
    close(){ $('career').classList.add('hidden'); },
    label(){
      const p = loadProg(), n = nextEvent(p), ev = n.c.events[n.i], max = CIRCUITS.reduce((a, c) => a + c.events.length * 3, 0), tot = totalStars(p);
      return { big:tot ? 'CONTINUE CAREER' : 'START CAREER', small:tot >= max ? 'ALL STARS EARNED' : `${n.c.name} · NEXT: ${ev.name}`, stars:`★ ${tot}/${max}` };
    },
  };
}
