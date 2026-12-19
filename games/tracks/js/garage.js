// TRACK MX garage: credits, cosmetic unlocks (plastics, riding gear, helmets, race number). Cosmetic only: nothing changes the racing.
import * as THREE from 'three';

const KEY = 'tracks:prog:v1';

// price 0 = starter; unlock:'<id>' = earned by an achievement instead of bought
export const CATALOG = {
  bike: [
    { id:'factory', name:'FACTORY YELLOW', price:0,    color:'#ffd23f', color2:'#0a1628', plate:'#0a1628', plateNum:'#ffd23f' },
    { id:'blaze',   name:'BLAZE ORANGE',   price:600,  color:'#ff7a1a', color2:'#1b1d22', plate:'#1b1d22', plateNum:'#ff7a1a', spring:0xff7a1a },
    { id:'lime',    name:'ACID LIME',      price:600,  color:'#9be22d', color2:'#111418', plate:'#111418', plateNum:'#9be22d', spring:0x9be22d },
    { id:'arctic',  name:'ARCTIC WHITE',   price:800,  color:'#f2f4f7', color2:'#1f6fe0', plate:'#1f6fe0', plateNum:'#ffffff' },
    { id:'grape',   name:'GRAPE SODA',     price:800,  color:'#8a3ffc', color2:'#f2f2f2', plate:'#f2f2f2', plateNum:'#8a3ffc' },
    { id:'stealth', name:'STEALTH',        price:1200, color:'#22252c', color2:'#ffd23f', plate:'#ffd23f', plateNum:'#22252c', spring:0xffd23f },
    { id:'bubble',  name:'BUBBLEGUM',      price:1200, color:'#ff5cb0', color2:'#ffffff', plate:'#ffffff', plateNum:'#ff5cb0' },
    { id:'hale',    name:'HALE FACTORY',   unlock:'beatHale', color:'#1f6fe0', color2:'#ffffff', plate:'#ffffff', plateNum:'#1f6fe0', spring:0xffffff },
    { id:'champ',   name:'CHAMPION GOLD',  unlock:'champLegend', color:'#e8b400', color2:'#111111', plate:'#111111', plateNum:'#e8b400', spring:0x111111 },
  ],
  gear: [
    { id:'starter', name:'STARTER KIT',    price:0,    jersey:'#ffd23f', jersey2:'#0a1628', pants:'#0a1628', numColor:'#0a1628' },
    { id:'redline', name:'REDLINE',        price:500,  jersey:'#d7263d', jersey2:'#ffffff', pants:'#ffffff', numColor:'#ffffff' },
    { id:'ice',     name:'ICE',            price:500,  jersey:'#46c8ff', jersey2:'#0a1628', pants:'#0a1628', numColor:'#0a1628' },
    { id:'retro',   name:'RETRO 85',       price:900,  jersey:'#ff7a1a', jersey2:'#ffd23f', pants:'#1b1d22', numColor:'#1b1d22' },
    { id:'mono',    name:'MONO',           price:900,  jersey:'#16181d', jersey2:'#ffffff', pants:'#16181d', numColor:'#ffffff', boot:0x16181d },
    { id:'toxic',   name:'TOXIC',          price:1500, jersey:'#39ff14', jersey2:'#111111', pants:'#111111', numColor:'#111111', boot:0x39ff14 },
    { id:'hale',    name:'HALE TEAM KIT',  unlock:'beatHale', jersey:'#1f6fe0', jersey2:'#ffffff', pants:'#1f3a8a', numColor:'#ffffff', boot:0x1f6fe0 },
    { id:'podium',  name:'PODIUM WHITE',   unlock:'champPro', jersey:'#ffffff', jersey2:'#e8b400', pants:'#ffffff', numColor:'#e8b400', boot:0xffffff },
  ],
  helmet: [
    { id:'gold',    name:'GOLD',           price:0,    helmet:'#ffd23f', helmet2:'#0a1628' },
    { id:'white',   name:'CLEAN WHITE',    price:300,  helmet:'#ffffff', helmet2:'#d7263d' },
    { id:'black',   name:'MATTE BLACK',    price:300,  helmet:'#16181d', helmet2:'#ffd23f' },
    { id:'flame',   name:'FLAME',          price:700,  helmet:'#ff7a1a', helmet2:'#ffd23f' },
    { id:'ocean',   name:'OCEAN',          price:700,  helmet:'#1f6fe0', helmet2:'#ffffff' },
    { id:'legend',  name:'LEGEND',         unlock:'winLegend', helmet:'#e8b400', helmet2:'#111111' },
  ],
};
export const UNLOCKS = {
  beatHale:    'BEAT HALE IN CAREER',
  winLegend:   'WIN A RACE ON LEGEND',
  champPro:    'WIN THE PRO CHAMPIONSHIP',
  champLegend: 'WIN THE LEGEND CHAMPIONSHIP',
};
const DIFF_MUL = { ROOKIE:1, AMATEUR:1.2, PRO:1.5, LEGEND:2.2 };

export function loadProg(){
  let p = null; try { p = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e){}
  p = Object.assign({ cr:0, earned:0, owned:['factory', 'starter', 'gold'], equip:{ bike:'factory', gear:'starter', helmet:'gold' }, num:1, ach:{}, medals:{} }, p || {});
  return p;
}
export const saveProg = p => { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch (e){} };
export const item = (cat, id) => CATALOG[cat].find(x => x.id === id) || CATALOG[cat][0];
export const fmtCr = n => n.toLocaleString('en-US') + ' CR';

// the player's look from the equipped items (base = RIDER_CFG[0])
export function playerCfg(base, p, sel = {}){
  const b = item('bike', sel.bike || p.equip.bike), g = item('gear', sel.gear || p.equip.gear), h = item('helmet', sel.helmet || p.equip.helmet);
  const strip = o => { const { id, name, price, unlock, ...rest } = o; return rest; };
  return { ...base, spring:undefined, boot:undefined, ...strip(b), ...strip(g), ...strip(h), num:sel.num || p.num };
}

// credits for a finished run. s = player state; o = { mode, pos, diff, medal, firstMedal, champWin }
export function payout(s, o){
  const m = o.mode === 'tt' ? 1 : DIFF_MUL[o.diff] || 1, lines = [];
  const add = (label, v) => { v = Math.round(v); if (v > 0) lines.push([label, v]); };
  if (o.mode === 'fs'){
    add('FREESTYLE SESSION', 60); add('SCORE ' + o.fsScore.toLocaleString('en-US'), o.fsScore / 70);
  } else if (o.mode === 'tt'){
    add('TIME TRIAL RUN', 60);
    if (o.firstMedal) add('FIRST ' + o.firstMedal.toUpperCase() + ' MEDAL', { bronze:200, silver:350, gold:600 }[o.firstMedal]);
  } else {
    add(['1ST', '2ND', '3RD', '4TH'][o.pos - 1] + ' PLACE' + (m > 1 ? ' · ' + o.diff + ' ×' + m : ''), [300, 200, 140, 100][o.pos - 1] * m);
    if (o.champWin) add('CHAMPIONSHIP WIN', 1000 * m);
    if (s.passes) add('PASSES ×' + s.passes, s.passes * 15);
  }
  if (o.mode !== 'fs' && s.tricks) add('TRICKS ×' + s.tricks, s.tricks * 12);
  if (s.flips) add('BACKFLIPS ×' + s.flips, s.flips * 40);
  if (s.perfect) add('PERFECT POPS ×' + s.perfect, s.perfect * 8);
  if (s.drifts) add('SLIDES ×' + s.drifts, s.drifts * 10);
  if (s.holeshot) add('HOLESHOT', 40);
  if (o.stars) add('NEW STARS ×' + o.stars, o.stars * 100);
  return { total:lines.reduce((a, l) => a + l[1], 0), lines };
}

/* ---------------- garage overlay with a spinning 3D preview ---------------- */
export function createGarage({ $, base, buildRacerModel, poseModel, env, onEquip, sfx }){
  let p = loadProg(), cat = 'bike', sel = null, r3 = null, sc = null, cam = null, model = null, raf = 0, ang = 0.6;
  const view = () => ({ ...p.equip, num:p.num, ...(sel || {}) });
  function mount(){
    if (r3) return;
    try { r3 = new THREE.WebGLRenderer({ antialias:true, alpha:true }); } catch (e){ r3 = null; return; }
    r3.setPixelRatio(Math.min(2, devicePixelRatio || 1)); r3.outputColorSpace = THREE.SRGBColorSpace; r3.toneMapping = THREE.ACESFilmicToneMapping;
    $('garView').appendChild(r3.domElement);
    sc = new THREE.Scene(); sc.environment = env();
    sc.add(new THREE.HemisphereLight(0xdfe8ff, 0x334455, 0.6)); const dl = new THREE.DirectionalLight(0xfff4e0, 1.5); dl.position.set(3, 6, 4); sc.add(dl);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(2.2, 40), new THREE.MeshStandardMaterial({ color:0x1a2740, roughness:0.6, metalness:0.2 })); floor.rotation.x = -Math.PI / 2; sc.add(floor);
    cam = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
    resize(); rebuild(); loop();
  }
  function resize(){ if (!r3) return; const el = $('garView'), w = el.clientWidth || 300, h = el.clientHeight || 220; r3.setSize(w, h, false); r3.domElement.style.width = '100%'; r3.domElement.style.height = '100%'; cam.aspect = w / h; cam.updateProjectionMatrix(); }
  function rebuild(){
    if (!sc) return;
    if (model) sc.remove(model);
    model = buildRacerModel(playerCfg(base, p, view()), false);
    poseModel(model, { trick:null, ext:0, stand:0.2, wheel:0 });
    sc.add(model);
  }
  function loop(){
    raf = requestAnimationFrame(loop);
    ang += 0.006; cam.position.set(Math.sin(ang) * 4.6, 1.8, Math.cos(ang) * 4.6); cam.lookAt(0, 0.85, 0);
    r3.render(sc, cam);
  }
  function unmount(){ cancelAnimationFrame(raf); if (r3){ r3.dispose(); r3.forceContextLoss(); r3.domElement.remove(); } r3 = sc = cam = model = null; }

  function render(){
    $('garCr').textContent = fmtCr(p.cr);
    for (const b of document.querySelectorAll('#garTabs button')) b.classList.toggle('sel', b.dataset.cat === cat);
    const grid = $('garItems');
    if (cat === 'num'){
      grid.innerHTML = `<div class="numPick"><button class="btn chip" data-n="-10">−10</button><button class="btn chip" data-n="-1">−</button><b id="garNum">#${view().num}</b><button class="btn chip" data-n="1">+</button><button class="btn chip" data-n="10">+10</button></div><div class="gnote">YOUR RACE NUMBER IS FREE TO CHANGE</div>`;
      for (const b of grid.querySelectorAll('button')) b.addEventListener('click', () => { p.num = ((p.num - 1 + +b.dataset.n) % 99 + 99) % 99 + 1; saveProg(p); render(); rebuild(); onEquip(p); });
      $('garAct').classList.add('hidden'); return;
    }
    const v = view();
    grid.innerHTML = CATALOG[cat].map(it => {
      const owned = p.owned.includes(it.id), on = p.equip[cat] === it.id, picked = v[cat] === it.id;
      const sw = cat === 'bike' ? [it.color, it.color2] : cat === 'gear' ? [it.jersey, it.pants] : [it.helmet, it.helmet2];
      const tag = on ? 'EQUIPPED' : owned ? 'OWNED' : it.unlock ? '🔒 ' + UNLOCKS[it.unlock] : fmtCr(it.price);
      return `<button class="gitem ${picked ? 'sel' : ''} ${on ? 'on' : ''} ${!owned ? 'locked' : ''}" data-id="${it.id}"><span class="gsw" style="background:linear-gradient(135deg,${sw[0]} 50%,${sw[1]} 50%)"></span><span class="gname">${it.name}</span><span class="gtag">${tag}</span></button>`;
    }).join('');
    for (const b of grid.querySelectorAll('.gitem')) b.addEventListener('click', () => pick(b.dataset.id));
    // action button for the picked item
    const it = item(cat, v[cat]), owned = p.owned.includes(it.id), act = $('garAct');
    act.classList.remove('hidden'); act.disabled = false;
    if (p.equip[cat] === it.id){ act.textContent = 'EQUIPPED ✓'; act.disabled = true; }
    else if (owned) act.textContent = 'EQUIP ' + it.name;
    else if (it.unlock){ act.textContent = '🔒 ' + UNLOCKS[it.unlock]; act.disabled = true; }
    else if (p.cr >= it.price) act.textContent = 'BUY ' + it.name + ' · ' + fmtCr(it.price);
    else { act.textContent = 'NEED ' + fmtCr(it.price - p.cr) + ' MORE'; act.disabled = true; }
  }
  function pick(id){ sel = { ...(sel || {}), [cat]:id }; render(); rebuild(); }
  function act(){
    const id = view()[cat], it = item(cat, id);
    if (!p.owned.includes(id)){
      if (it.unlock || p.cr < it.price) return;
      p.cr -= it.price; p.owned.push(id); sfx && sfx('chime');
    }
    p.equip[cat] = id; if (sel) delete sel[cat];
    saveProg(p); render(); rebuild(); onEquip(p);
  }
  $('garAct').addEventListener('click', act);
  for (const b of document.querySelectorAll('#garTabs button')) b.addEventListener('click', () => { cat = b.dataset.cat; render(); });
  addEventListener('resize', () => { if (r3) resize(); });

  return {
    open(){ p = loadProg(); sel = null; cat = 'bike'; $('garage').classList.remove('hidden'); render(); requestAnimationFrame(mount); },
    close(){ $('garage').classList.add('hidden'); sel = null; unmount(); },
    get prog(){ return p; },
  };
}
