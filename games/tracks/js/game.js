/* TRACK MX — game: physics, AI, race flow, HUD, coach, audio, camera */
import * as THREE from 'three';
import { clamp, lerp, smooth, fmt, ord, G, TRACKS, trackById, buildTrack } from './core.js?v=3';
import { buildWorld, THEMES } from './world.js?v=3';
import { buildRacerModel, poseModel, crashPose, resetCrashPose, TRICKS } from './models.js?v=5';
import { createAudio } from './audio.js?v=4';
import { createGarage, loadProg, saveProg, playerCfg, payout, fmtCr, CATALOG, UNLOCKS } from './garage.js?v=5';
import { createCareer, judge, record, starRow, trackLock, grandfather, nextEvent, CIRCUITS, BOSS_UNLOCK } from './career.js?v=2';
import { createFinale, headline, quote } from './finale.js?v=1';
import { fetchBoard, postTime, postScore, fromPoints, getInits, setInits, cleanInits } from './board.js?v=2';

const $ = id => document.getElementById(id);
const CRUISE = 20.5, VMAX = 27, VBOOST = 32, CHARGE_T = 0.45, MU = 15, MU_GRASS = 10, BOOST_MAX = 5, ASSIST_FF = 0.55;
const FIX = 1 / 120;
const DRIFT_GRIP = 1.45;   // a committed power slide holds a tighter line than rolling through
const LANDLOG = [];

/* ---------------- settings ---------------- */
const settings = Object.assign({ hints:true, assist:true, cam:0, shake:true }, (() => { try { return JSON.parse(localStorage.getItem('tracks:settings') || '{}'); } catch (e){ return {}; } })());
const saveSettings = () => localStorage.setItem('tracks:settings', JSON.stringify(settings));

/* ---------------- renderer ---------------- */
const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
// phone vibration (Android; iPhones ignore it). Only for the player, only in a real run.
function buzz(pattern){ if (!isTouch || settings.haptics === false || botFn || R.demo || !navigator.vibrate) return; try { navigator.vibrate(pattern); } catch (e){} }
// tilt steering: hold the phone like a wheel; recentred at every start
const tilt = { live:false, raw:0, zero:0, steer:0, asked:false };
function tiltAngle(e){
  const a = (screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0;
  if (a === 90) return e.beta; if (a === -90 || a === 270) return -e.beta;
  return e.gamma;   // portrait fallback
}
addEventListener('deviceorientation', e => {
  if (e.beta == null) return;
  tilt.raw = tiltAngle(e); if (!tilt.live){ tilt.live = true; tilt.zero = tilt.raw; }
  const full = [30, 22, 15][settings.steerSens ?? 1], d = tilt.raw - tilt.zero, dz = 2;
  tilt.steer = clamp(Math.sign(d) * Math.max(0, Math.abs(d) - dz) / (full - dz), -1, 1);
});
const tiltRecentre = () => { tilt.zero = tilt.raw; };
async function askTilt(){
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission){ const r = await DeviceOrientationEvent.requestPermission(); if (r !== 'granted'){ toast('TILT NEEDS MOTION ACCESS'); return false; } }
  } catch (e){ toast('TILT NOT AVAILABLE'); return false; }
  setTimeout(() => { if (!tilt.live) toast('NO TILT SENSOR FOUND'); }, 900);
  return true;
}
if (isTouch) document.body.classList.add('touch');
const GP = window.DSDAGfx ? DSDAGfx.profile('tracks') : { antialias:true, pixelRatio:Math.min(devicePixelRatio, 2), shadows:'soft' };
const LOWFX = GP.shadows === 'off';
let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias:GP.antialias, powerPreference:'high-performance' }); }
catch (e){ $('bootErr').style.display = 'block'; $('bootErr').textContent = 'WebGL is unavailable on this device/browser: ' + e.message; throw e; }
renderer.setPixelRatio(GP.pixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = GP.shadows !== 'off';
renderer.shadowMap.type = GP.shadows === 'soft' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
$('scene').appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.08, 1600);
if (window.DSDAGfx){
  const applyGfx = P => { renderer.setPixelRatio(P.pixelRatio); renderer.setSize(innerWidth, innerHeight); renderer.shadowMap.enabled = P.shadows !== 'off'; if (W) W.sun.castShadow = P.shadows !== 'off'; };
  DSDAGfx.watch({ game:'tracks', onLow:applyGfx });
  DSDAGfx.onChange(applyGfx);
  if (DSDAGfx.button) DSDAGfx.button($('setGfx'), 'tracks');
}

/* ---------------- particles ---------------- */
function makeParticles(N, additive){
  const pos = new Float32Array(N * 3), alpha = new Float32Array(N), size = new Float32Array(N), col = new Float32Array(N * 3);
  const vel = new Float32Array(N * 3), life = new Float32Array(N), maxLife = new Float32Array(N), grow = new Float32Array(N), grav = new Float32Array(N), drag = new Float32Array(N);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1)); geo.setAttribute('aCol', new THREE.BufferAttribute(col, 3));
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.5, 'rgba(255,255,255,.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const mat = new THREE.ShaderMaterial({
    uniforms:{ map:{ value:new THREE.CanvasTexture(c) }, scale:{ value:innerHeight * 0.5 } },
    vertexShader:`attribute float aAlpha; attribute float aSize; attribute vec3 aCol; varying float vA; varying vec3 vC; uniform float scale;
      void main(){ vA = aAlpha; vC = aCol; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = aSize * scale / max(0.5, -mv.z); gl_Position = projectionMatrix * mv; }`,
    fragmentShader:`uniform sampler2D map; varying float vA; varying vec3 vC; void main(){ vec4 t = texture2D(map, gl_PointCoord); gl_FragColor = vec4(vC, t.a * vA); }`,
    transparent:true, depthWrite:false, blending:additive ? THREE.AdditiveBlending : THREE.NormalBlending
  });
  const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; scene.add(pts);
  let head = 0;
  return {
    mat,
    emit(x, y, z, vx, vy, vz, sz, lf, r = 0.62, gg = 0.5, b = 0.36, gv = 2.2, dr = 2.2, gw = 1.6){
      const i = head; head = (head + 1) % N;
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z; vel[i * 3] = vx; vel[i * 3 + 1] = vy; vel[i * 3 + 2] = vz;
      size[i] = sz; grow[i] = sz * gw; life[i] = maxLife[i] = lf; col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; grav[i] = gv; drag[i] = dr;
    },
    update(dt){
      for (let i = 0; i < N; i++){
        if (life[i] <= 0){ alpha[i] = 0; continue; }
        life[i] -= dt;
        const k = 1 - Math.min(1, drag[i] * dt);
        vel[i * 3] *= k; vel[i * 3 + 2] *= k; vel[i * 3 + 1] = vel[i * 3 + 1] * k - grav[i] * dt;
        pos[i * 3] += vel[i * 3] * dt; pos[i * 3 + 1] += vel[i * 3 + 1] * dt; pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        size[i] += grow[i] * dt;
        const f = life[i] / maxLife[i];
        alpha[i] = additive ? f : Math.min(1, (1 - f) * 6) * f * 0.55;
      }
      geo.attributes.position.needsUpdate = geo.attributes.aAlpha.needsUpdate = geo.attributes.aSize.needsUpdate = geo.attributes.aCol.needsUpdate = true;
    }
  };
}
/* mud clods: little lumps of dirt flung off the rear tyre, they arc, bounce once and sit in the dirt for a bit */
function makeMud(N){
  const geo = new THREE.IcosahedronGeometry(1, 0), P = geo.attributes.position;
  for (let i = 0; i < P.count; i++){ const x = P.getX(i), y = P.getY(i), z = P.getZ(i); const h = Math.abs(Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453) % 1; const k = 0.7 + h * 0.55; P.setXYZ(i, x * k, y * k * 0.75, z * k); }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color:0x4a3220, roughness:0.92, metalness:0, flatShading:true });
  const mesh = new THREE.InstancedMesh(geo, mat, N); mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mesh.frustumCulled = false; mesh.castShadow = false; scene.add(mesh);
  const pos = new Float32Array(N * 3), vel = new Float32Array(N * 3), rot = new Float32Array(N * 3), spin = new Float32Array(N * 3), sc = new Float32Array(N), life = new Float32Array(N), gnd = new Float32Array(N), state = new Uint8Array(N);
  const o = new THREE.Object3D(); o.scale.set(0, 0, 0); o.updateMatrix(); const zero = o.matrix.clone();
  for (let i = 0; i < N; i++) mesh.setMatrixAt(i, zero);
  let head = 0, dirty = true;
  return {
    mesh,
    get alive(){ let n = 0; for (let i = 0; i < N; i++) if (state[i]) n++; return n; },
    color(c){ mat.color.set(c); },
    emit(x, y, z, vx, vy, vz, size, ground){
      const i = head; head = (head + 1) % N;
      pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z; vel[i * 3] = vx; vel[i * 3 + 1] = vy; vel[i * 3 + 2] = vz;
      for (let k = 0; k < 3; k++){ rot[i * 3 + k] = Math.random() * 6; spin[i * 3 + k] = (Math.random() - 0.5) * 24; }
      sc[i] = size; life[i] = 2.2 + Math.random() * 1.8; gnd[i] = ground; state[i] = 1;
    },
    update(dt){
      if (dt <= 0 && !dirty) return;
      dirty = false;
      for (let i = 0; i < N; i++){
        if (!state[i]) continue;
        life[i] -= dt;
        if (life[i] <= 0){ state[i] = 0; mesh.setMatrixAt(i, zero); dirty = true; continue; }
        const j = i * 3;
        if (state[i] === 1){
          vel[j + 1] -= G * dt; const dr = 1 - Math.min(1, 0.6 * dt); vel[j] *= dr; vel[j + 2] *= dr;
          pos[j] += vel[j] * dt; pos[j + 1] += vel[j + 1] * dt; pos[j + 2] += vel[j + 2] * dt;
          rot[j] += spin[j] * dt; rot[j + 1] += spin[j + 1] * dt; rot[j + 2] += spin[j + 2] * dt;
          if (pos[j + 1] <= gnd[i] + sc[i] * 0.3){
            pos[j + 1] = gnd[i] + sc[i] * 0.3;
            if (vel[j + 1] < -3 && Math.random() < 0.4){ vel[j + 1] *= -0.25; vel[j] *= 0.4; vel[j + 2] *= 0.4; spin[j] *= 0.5; spin[j + 2] *= 0.5; }
            else { state[i] = 2; life[i] = Math.min(life[i], 1.6 + Math.random() * 1.6); }
          }
        }
        const f = Math.min(1, life[i] / 0.5), sq = state[i] === 2 ? 0.45 : 1;
        o.position.set(pos[j], pos[j + 1], pos[j + 2]); o.rotation.set(rot[j], rot[j + 1], rot[j + 2]);
        o.scale.set(sc[i] * f, sc[i] * f * sq, sc[i] * f); o.updateMatrix(); mesh.setMatrixAt(i, o.matrix); dirty = true;
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  };
}
const mud = makeMud(LOWFX ? 260 : 700);
function mudBurst(r, n, power = 1){
  if (botFn || !r.mesh) return;
  const p = r.mesh.position; if (p.distanceTo(camera.position) > 80) return;
  const g = r.st ? T.groundY(r.st.sTot, r.st.d) : p.y;
  for (let k = 0; k < (LOWFX ? n / 2 : n); k++){
    const a = Math.random() * Math.PI * 2, sp = (1.5 + Math.random() * 4) * power;
    mud.emit(p.x + (Math.random() - 0.5) * 0.8, g + 0.15, p.z + (Math.random() - 0.5) * 0.8, Math.cos(a) * sp, (2 + Math.random() * 4) * power, Math.sin(a) * sp, 0.05 + Math.random() * 0.11, g);
  }
}

/* goggle mud: riding in someone's roost splatters the lens */
const lens = { el:$('mud'), ctx:$('mud').getContext('2d'), list:[], w:0, h:0 };
function lensResize(){ const k = Math.min(1, 900 / Math.max(innerWidth, innerHeight)); lens.w = lens.el.width = Math.round(innerWidth * k); lens.h = lens.el.height = Math.round(innerHeight * k); }
lensResize(); addEventListener('resize', lensResize);
function lensSplat(power = 1){
  if (settings.lensMud === false || lens.list.length > 14) return;
  const R0 = (14 + Math.random() * 26) * power * (lens.w / 900), S = Math.ceil(R0 * 5);
  const c = document.createElement('canvas'); c.width = S; c.height = S; const g = c.getContext('2d'), cx = S / 2, cy = S / 2;
  const dir = Math.random() * Math.PI * 2;   // the clod's travel direction: droplets streak along it
  if ('filter' in g) g.filter = `blur(${Math.max(1, R0 * 0.06).toFixed(1)}px)`;   // mud on goggles is out of focus
  const body = (a) => { const gr = g.createRadialGradient(cx, cy, R0 * 0.1, cx, cy, R0 * 1.2); gr.addColorStop(0, `rgba(52,34,20,${a})`); gr.addColorStop(0.75, `rgba(74,50,30,${a * 0.9})`); gr.addColorStop(1, `rgba(96,70,44,${a * 0.35})`); return gr; };
  // main blob: smooth irregular outline
  const pts = []; for (let k = 0; k < 14; k++){ const a = k / 14 * Math.PI * 2, stretch = 1 + 0.35 * Math.cos(a - dir); pts.push([cx + Math.cos(a) * R0 * stretch * (0.8 + Math.random() * 0.35), cy + Math.sin(a) * R0 * stretch * (0.8 + Math.random() * 0.35)]); }
  g.fillStyle = body(0.9); g.beginPath();
  for (let k = 0; k < pts.length; k++){ const p0 = pts[k], p1 = pts[(k + 1) % pts.length]; const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2; if (!k) g.moveTo(mx, my); else g.quadraticCurveTo(p0[0], p0[1], mx, my); }
  g.quadraticCurveTo(pts[0][0], pts[0][1], (pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2); g.fill();
  // spray droplets fanned along the travel direction, shrinking with distance
  g.fillStyle = 'rgba(60,40,24,0.85)';
  for (let k = 0; k < 14; k++){ const a = dir + (Math.random() - 0.5) * 1.6, d = R0 * (1.05 + Math.random() * 1.2), rr = R0 * (0.05 + Math.random() * 0.13) * (1.6 - d / (R0 * 2.4)); g.beginPath(); g.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, Math.max(0.6, rr), 0, Math.PI * 2); g.fill(); }
  // one or two short tapered runs downward
  for (let k = 0, n = Math.random() < 0.5 ? 1 : 2; k < n; k++){
    const x = cx + (Math.random() - 0.5) * R0 * 0.9, y0 = cy + R0 * 0.5, len = R0 * (0.35 + Math.random() * 0.55), w = R0 * (0.14 + Math.random() * 0.08);
    g.beginPath(); g.moveTo(x - w, y0); g.quadraticCurveTo(x - w * 0.5, y0 + len * 0.7, x, y0 + len); g.quadraticCurveTo(x + w * 0.5, y0 + len * 0.7, x + w, y0); g.fill();
  }
  // wet highlight
  g.filter = 'none'; g.fillStyle = 'rgba(255,240,220,0.16)'; g.beginPath(); g.ellipse(cx - R0 * 0.3, cy - R0 * 0.32, R0 * 0.25, R0 * 0.1, -0.5, 0, Math.PI * 2); g.fill();
  const x = lens.w * (0.1 + Math.random() * 0.8), y = lens.h * (0.06 + Math.random() * 0.66);
  lens.list.push({ c, x:x - cx, y:y - cy, life:2.6 + Math.random() * 2.2, slide:2 + Math.random() * 6 });
  sfx.splat && sfx.splat(power);
}
function drawLens(dt){
  const L = lens; if (!L.list.length && !L.drawn) return;
  L.ctx.clearRect(0, 0, L.w, L.h); L.drawn = L.list.length > 0;
  for (let i = L.list.length - 1; i >= 0; i--){
    const m = L.list[i]; m.life -= dt; m.y += m.slide * dt;
    if (m.life <= 0){ L.list.splice(i, 1); continue; }
    L.ctx.globalAlpha = Math.min(1, m.life / 1.1) * 0.9; L.ctx.drawImage(m.c, m.x, m.y);
  }
  L.ctx.globalAlpha = 1;
}
function lensClear(){ lens.list.length = 0; drawLens(0); }

const dust = makeParticles(LOWFX ? 600 : 1400, false);
const glow = makeParticles(LOWFX ? 400 : 900, true);

/* ---------------- racers ---------------- */
const RIDER_CFG = [
  { name:'YOU',      short:'YOU',   num:1,  color:'#ffd23f', color2:'#0a1628', helmet:'#ffd23f', helmet2:'#0a1628', numColor:'#0a1628', pants:'#0a1628', plate:'#0a1628', plateNum:'#ffd23f' },
  { name:'R. KANE',  short:'KANE',  num:27, color:'#d7263d', color2:'#1b1d22', helmet:'#ffffff', helmet2:'#d7263d', pants:'#1b1d22', spring:0xd7263d },
  { name:'J. ORTIZ', short:'ORTIZ', num:44, color:'#2ca34a', color2:'#0f2a18', helmet:'#111111', helmet2:'#2ca34a', pants:'#f2f2f2', plate:'#111', plateNum:'#fff' },
  { name:'M. HALE',  short:'HALE',  num:8,  color:'#1f6fe0', color2:'#ffffff', helmet:'#1f6fe0', helmet2:'#ffffff', pants:'#1f3a8a', boot:0x1f6fe0 }
];
const DIFFS = {
  ROOKIE: { drift:0.15, band:0.15, cruise:0.86, pop:0.5,  trick:0.25, line:0.55, risk:0.35, boost:0.4, brake:0.92, mistake:0.16, agg:0.35, flip:0 },
  AMATEUR:{ drift:0.35, band:0.11, cruise:0.90, pop:0.65, trick:0.4, line:0.7, risk:0.28, boost:0.6, brake:0.945, mistake:0.12, agg:0.55, flip:0 },   // career only: the step between ROOKIE and PRO
  PRO:    { drift:0.55, band:0.08, cruise:0.94, pop:0.78, trick:0.55, line:0.85, risk:0.2,  boost:0.75, brake:0.97, mistake:0.08, agg:0.75, flip:0.08 },
  LEGEND: { drift:0.9, band:0.035, cruise:0.985, pop:0.94, trick:0.8,  line:1.0,  risk:0.1,  boost:1.0, brake:1.0, mistake:0.03, agg:1.0, flip:0.25 }
};
// rival personalities (by rider index): KANE blocks and leans on you, ORTIZ throws tricks and takes risks, HALE is smooth and rarely errs
const PERS = {
  1: { agg:1.0,  trick:0.8, risk:1.0, mistake:1.1, line:1.0,  pass:1.0 },
  2: { agg:0.45, trick:1.6, risk:1.35, mistake:1.2, line:0.95, pass:0.8 },
  3: { agg:0.25, trick:0.7, risk:0.6, mistake:0.5, line:1.05, pass:0.9 },
};
const PERS0 = { agg:1, trick:1, risk:1, mistake:1, line:1, pass:1 };   // the player / test bot
const DIFF_ORDER = ['ROOKIE', 'PRO', 'LEGEND'];
const savedDiff = () => { const d = localStorage.getItem('tracks:diff'); return DIFF_ORDER.includes(d) ? d : 'ROOKIE'; };
let diff = savedDiff();
function nameTag(cfg){
  const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d');
  g.fillStyle = 'rgba(6,12,24,.78)'; g.beginPath(); g.roundRect(4, 8, 248, 48, 12); g.fill();
  g.fillStyle = cfg.color; g.beginPath(); g.roundRect(4, 8, 14, 48, [12, 0, 0, 12]); g.fill();
  g.fillStyle = '#fff'; g.font = '900 30px "Chakra Petch", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('#' + cfg.num + ' ' + cfg.short, 134, 33);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map:t, transparent:true, depthWrite:false, fog:false, sizeAttenuation:false })); sp.scale.set(0.085, 0.021, 1); sp.renderOrder = 5; scene.add(sp); return sp;
}
const racers = RIDER_CFG.map((cfg, i) => { const mesh = buildRacerModel(cfg, false); scene.add(mesh); return { cfg, i, isPlayer:i === 0, mesh, ai:{}, st:null, tag:i ? nameTag(cfg) : null }; });
const ghostMesh = buildRacerModel(RIDER_CFG[0], true); ghostMesh.visible = false; scene.add(ghostMesh);
// your look from the garage (cosmetic only)
function applyLook(p = loadProg()){
  const r = racers[0], old = r.mesh;
  r.cfg = playerCfg(RIDER_CFG[0], p);
  r.mesh = buildRacerModel(r.cfg, false); r.mesh.position.copy(old.position); r.mesh.rotation.copy(old.rotation); r.mesh.visible = old.visible;
  scene.remove(old); scene.add(r.mesh);
  if (r.st && r.st.phase === 'crash') crashPose(r.mesh, r.st.crashT, r.st.crashSide);
  howFilled = false;   // trick thumbnails re-render in the new colours
}
const player = racers[0];

/* ---------------- track / world ---------------- */
let T = null, W = null, trackDef = null;
let selTrack = localStorage.getItem('tracks:track') || 'pine'; if (!TRACKS.some(t => t.id === selTrack)) selTrack = 'pine';
grandfather(); if (trackLock(loadProg(), selTrack)) selTrack = 'pine';
// ⚔ BEAT IT (Dec 20 2026): ?vs=ANG-439992&trk=pine&lt=1 from a hall champ post = beat that
// player's Time Trial time on that track. Board points are 600000 - ms, so the target is
// fromPoints(s). arcade-social leaves lt=1 challenges to the cabinet (no score card/verdict).
const BEAT = (() => {
  try {
    const C = window.DSDA && DSDA.challenge;
    if (!C || !C.q || !C.q.lt || !TRACKS.some(t => t.id === C.q.trk)) return null;
    const t = fromPoints(C.s); return t > 1 && t < 600 ? { n:C.n, track:C.q.trk, t } : null;
  } catch (e){ return null; }
})();
if (BEAT){ if (trackLock(loadProg(), BEAT.track)) BEAT.locked = true; else selTrack = BEAT.track; }
const keyFor = (k) => `tracks:${k}:v4:${trackDef.id}`;
let bestTT = 0, bestSplits = [], ghostRec = null;
const bestFS = (id = trackDef.id) => parseInt(localStorage.getItem('tracks:fs:v1:' + id) || '0', 10) || 0;
// weather: AUTO uses the track's own (MUDDY HOLLOW rains); Time Trial always runs the track's own weather so board times stay comparable; the stadium is indoors
const WX = ['auto', 'clear', 'rain'];
function effWeather(mode = R.mode, def = trackDef){
  if (THEMES[def.theme].indoor) return 'clear';
  if (mode === 'tt' || mode === 'fs') return def.weather || 'clear';
  if (career && !R.demo) return career.weather || def.weather || 'clear';
  const w = settings.weather || 'auto';
  return w === 'auto' ? (def.weather || 'clear') : w;
}
let builtWeather = null;
const wetGrip = () => (W && W.wet ? 0.8 : 1);
function loadTrack(id, weather){
  if (W) W.dispose();
  trackDef = trackById(id); T = buildTrack(trackDef);
  builtWeather = weather || effWeather('race', trackDef);
  W = buildWorld(renderer, scene, T, trackDef.theme, { lowfx:LOWFX, weather:builtWeather });
  AU.setVenue(trackDef.theme); AU.setAmb({ rain:W.wet, sea:!!THEMES[trackDef.theme].sea });
  mud.color(new THREE.Color(THEMES[trackDef.theme].dirt[0]).multiplyScalar(W.wet ? 0.42 : 0.62));
  W.sun.castShadow = renderer.shadowMap.enabled;
  bestTT = parseFloat(localStorage.getItem(keyFor('best')) || '0') || 0;
  try { bestSplits = JSON.parse(localStorage.getItem(keyFor('splits')) || '[]'); } catch (e){ bestSplits = []; }
  try { const g = localStorage.getItem(keyFor('ghost')); ghostRec = g ? JSON.parse(g) : null; } catch (e){ ghostRec = null; }
  buildMapPath();
  camSnap = true;
}

/* ---------------- state ---------------- */
const R = { mode:'race', phase:'menu', countT:0, time:0, paused:false, shake:0, rec:[], gateT:-1, demo:true };
let career = null; // the career event being ridden (career.js), or null
let champ = null; // { round, points:{i:pts}, results:[] }
let wins = parseInt(localStorage.getItem('tracks:wins:v4') || '0', 10) || 0;
const solo = () => R.mode === 'tt' || R.mode === 'fs';   // time trial + freestyle: just you on track
const FS_TIME = 120;
const riding = r => r.isPlayer || R.demo || (!solo() && (!career || !career.rivals || career.rivals.includes(r.i)));
const active = () => racers.filter(riding);
const laps = () => R.mode === 'fs' ? 999 : (career && !R.demo && career.laps) || trackDef.laps;

function newState(lane){
  const s0 = 0.6;
  return { sTot:s0, d:lane, psi:0, omega:0, steerS:0, v:0, y:T.groundY(s0, lane), vy:0, air:false, airT:0, pitch:0, pitchV:0,
    charge:0, chargeHeld:false, lastLip:null, holeWin:0, trick:null, ext:0, trickPts:0, trickFull:false, jumpTricks:[],
    boost:0, boosting:false, boostUses:0, slide:0, susp:0, suspV:0, wheel:0, standS:1, cornerS:0, rutAcc:0, dustAcc:0,
    lap:1, lapStart:0, laps:[], finished:false, finishT:0, phase:'ride', crashT:0, crashSide:1, blinkT:0, wallHit:false, offT:0,
    perfect:0, perfectLand:0, clean:0, cased:0, tricks:0, bestTrick:0, crashes:0, holeshot:false, maxAir:0, accel:0, hops:0, fenceHits:0, bumps:0, drifting:false, driftSide:0, driftT:0, driftVis:0, drifts:0, driftKick:0, steerHeld:0, wobT:0, wobA:0, draftT:0, passes:0 };
}

/* ---------------- input ---------------- */
const keys = { left:false, right:false, up:false, down:false, charge:false, boost:false, drift:false };
let touchSteer = 0, touchActive = false;
let padDir = 'n', botFn = null, autopilot = false, simHuman = false;
let gamepadSeen = false;
addEventListener('gamepadconnected', () => { gamepadSeen = true; refreshKeyLabels(); });
function lbl(which){
  if (isTouch && !gamepadSeen) return { pop:'POP', boost:'BOOST', drift:'SLIDE', brake:'BRAKE', lean:'(AUTO)', up:'SWIPE ↑', down:'SWIPE ↓', left:'SWIPE ←', right:'SWIPE →' }[which];
  if (gamepadSeen) return { pop:'Ⓐ', boost:'Ⓧ', drift:'Ⓑ', brake:'LT', lean:'STICK ↑/↓', up:'↑', down:'↓', left:'←', right:'→' }[which];
  return { pop:'SPACE', boost:'E', drift:'SHIFT', brake:'S', lean:'W / S', up:'↑', down:'↓', left:'←', right:'→' }[which];
}
function refreshKeyLabels(){ $('boostKey').textContent = lbl('boost'); }

function assistAllowed(s, gm = 1){
  let vlim = 99;
  for (let x = 4; x <= 30; x += 4){ const lim = T.cornerLimit(T.wrap(s.sTot + x), MU * gm * wetGrip()) * 0.97; vlim = Math.min(vlim, Math.sqrt(lim * lim + 2 * 13 * Math.max(0, x - 3))); }
  return vlim;
}
function playerInput(){
  if (botFn) return botFn(player.st, player);
  const s = player.st;
  if (autopilot){ R.cheated = true; return bot(s, player); }   // test autopilot: never posts online
  let st = 0; if (keys.left) st -= 1; if (keys.right) st += 1;
  if (touchActive) st = touchSteer;
  else if (isTouch && settings.steerMode === 'tilt' && tilt.live) st = tilt.steer;   // the stick still overrides while held
  const tdir = padDir !== 'n' ? padDir : touchActive ? 'n' : keys.up ? 'u' : keys.down ? 'd' : keys.left ? 'l' : keys.right ? 'r' : 'n';
  const inp = { steer:st, charge:keys.charge, brake:false, tdir, boost:keys.boost, lean:0, drift:keys.drift };
  // touch: holding a hard turn at speed slides automatically
  s.steerHeld = Math.abs(st) > 0.75 && Math.sign(st) === Math.sign(s.steerS || st) ? s.steerHeld + FIX : 0;
  if (isTouch && !gamepadSeen && settings.autoDrift === true && s.steerHeld > 0.45 && s.v > 11) inp.drift = true;
  if (s.air){ if (!keys.charge && !s.trick) inp.lean = (keys.down ? 1 : 0) - (keys.up ? 1 : 0); }
  else {
    inp.brake = keys.down;
    if (settings.assist && s.v > assistAllowed(s, s.drifting ? DRIFT_GRIP : 1) + 0.6) inp.brake = true;
  }
  return inp;
}

/* ---------------- callouts / helpers ---------------- */
function callout(big, small, color){
  const el = $('callout'); $('callBig').textContent = big; $('callSmall').textContent = small || '';
  $('callBig').style.color = color || '#fff';
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
}
const live = (r) => r.isPlayer && !botFn && !R.demo;
const say = (r, ...a) => { if (live(r)) callout(...a); };
const play = (r, fn, ...a) => { if (live(r)) sfx[fn](...a); };
const shake = (v) => { if (settings.shake) R.shake = Math.max(R.shake, v); };
let crowdExcite = 0;

function timeToLand(s){
  let y = s.y, vy = s.vy, t = 0; const dt = 1 / 40, vs = s.v * Math.cos(s.psi);
  for (let k = 0; k < 120; k++){ t += dt; vy -= G * dt; y += vy * dt; if (y <= T.groundY(s.sTot + vs * t, s.d + s.v * Math.sin(s.psi) * t)) return t; }
  return 3;
}
const landAngle = (s, tl) => Math.atan(T.surfSlope(T.wrap(s.sTot + s.v * Math.cos(s.psi) * tl)));

/* ---------------- physics ---------------- */
function pop(r){
  const s = r.st, ch = s.charge; s.charge = 0; endDrift(r, true);
  const lip = T.lipAhead(s.sTot), lipDs = lip ? lip.ds : 99;
  const coyote = s.air && s.airT < 0.14 && s.lastLip && (R.time - s.lastLip.t) < 0.14;
  if (s.air && !coyote) return;
  const slope = T.surfSlope(T.wrap(s.sTot)), vs = s.v * Math.cos(s.psi);
  if (ch < 0.12){ if (!s.air){ s.vy = Math.max(s.vy, slope * vs) + 1.5; s.air = true; s.airT = 0; } return; }
  let power = 0.8 + 1.9 * ch;
  const perfect = ch > 0.7 && ((lipDs >= -0.4 && lipDs <= 2.8) || coyote);
  if (perfect){ power += 0.6; s.perfect++; s.boost = Math.min(BOOST_MAX, s.boost + 0.25); say(r, 'PERFECT POP', '+BOOST', '#ffd23f'); play(r, 'chime'); }
  if (s.air) s.vy += power; else { s.vy = Math.max(s.vy, slope * vs) + power; s.air = true; s.airT = 0; }
  s.susp = -0.6;
  play(r, 'pop', ch);
}
function crash(r, why){
  const s = r.st;
  endDrift(r, false); mudBurst(r, 26, 1.6);
  s.phase = 'crash'; s.crashT = 0; s.crashSide = Math.random() < 0.5 ? 1 : -1; s.crashes++; s.trick = null; s.ext = 0; s.jumpTricks = []; s.charge = 0; s.boosting = false;
  s.air = false; s.y = T.groundY(s.sTot, s.d); s.vy = 0;
  say(r, 'CRASH!', why, '#ff6b4a'); play(r, 'crash'); if (live(r)) buzz([70, 50, 110]);
  if (live(r)) shake(1);
  burst(r, 34);
}
function land(r, gy){
  const s = r.st, sp = T.wrap(s.sTot);
  const gs = T.surfSlope(sp), vs = Math.max(1, s.v * Math.cos(s.psi)), pathDiff = s.vy / vs - gs, perr = s.pitch - Math.atan(gs);
  const big = s.airT > 0.45, onTrack = Math.abs(s.d) < T.HW;
  if (botFn && r.isPlayer && s.airT > 0.3) LANDLOG.push([+sp.toFixed(0), +s.airT.toFixed(2), +pathDiff.toFixed(2), +perr.toFixed(2), +s.v.toFixed(1)]);
  s.maxAir = Math.max(s.maxAir, s.airT);
  s.air = false; s.y = gy;
  s.susp = clamp(0.35 + Math.max(0, -pathDiff) * 0.6, 0, 1); s.suspV = 0;
  if (big){ burst(r, 10 + Math.min(20, -s.vy * 1.5)); mudBurst(r, 6 + Math.min(16, -s.vy), 0.8); if (live(r) && -s.vy > 9 && Math.random() < 0.25) lensSplat(0.7); }
  if (s.flip){ s.flip = null; crash(r, 'UNDER-ROTATED — FLIP EARLIER OR ON A BIGGER JUMP'); return; }
  if (s.trick && s.ext > 0.3){ crash(r, 'STILL IN THE TRICK — LET GO SOONER'); return; }
  if (s.airT > 0.35 && pathDiff < -2.2 && onTrack){ s.cased++; crash(r, 'CASED THE FACE'); return; }
  if (big && Math.abs(perr) > 0.9){ crash(r, perr > 0 ? 'LOOPED OUT — LEAN FORWARD' : 'NOSE DIVE — LEAN BACK'); return; }
  let quality = 'clean', msg = null;
  if (s.trick){ s.v *= 0.85; quality = 'sketchy'; s.trick = null; s.ext = 0; }
  if (big && T.onDeck(sp)){
    s.v *= 0.86; s.cased++; quality = 'cased'; msg = ['CASED', 'POP AT THE LIP TO CLEAR IT', '#ff9b6a']; play(r, 'land', 0.9); if (live(r)) shake(0.5);
  } else if (pathDiff >= -0.65){
    if (big){
      s.clean++;
      if (Math.abs(perr) < 0.12){ s.perfectLand++; s.v = Math.min(VMAX, s.v + 2.2); s.boost = Math.min(BOOST_MAX, s.boost + 0.35); msg = ['PERFECT LANDING', '+SPEED +BOOST', '#5cf08a']; play(r, 'perfect'); if (live(r)) buzz([14, 40, 14]); if (R.mode === 'fs') s.fsScore = (s.fsScore || 0) + 100; }
      else if (Math.abs(perr) < 0.38){ if (gs < -0.1){ s.v = Math.min(VMAX, s.v + 1.2); msg = ['CLEAN', '+SPEED', '#ffffff']; } else msg = ['CLEAN', '', '#fff']; }
      else { s.v *= 0.88; quality = 'sketchy'; msg = ['SKETCHY', perr > 0 ? 'LEAN FORWARD TO LAND IT' : 'LEAN BACK TO LAND IT', '#ffb07a']; if (live(r)) shake(0.4); }
    }
    play(r, 'land', big ? 0.7 : 0.3); if (live(r) && big) buzz(18);
  } else if (pathDiff >= -1.05){
    s.v *= 0.9; if (live(r)){ shake(0.45); buzz(38); } if (big){ s.clean++; msg = ['HARD LANDING', '', '#ffb07a']; } play(r, 'land', 0.9);
  } else {
    s.v *= 0.64; s.cased++; quality = 'cased'; msg = ['CASED IT', '-SPEED', '#ff6b4a']; play(r, 'land', 1.2); if (live(r)){ shake(1); buzz(65); }
  }
  if (s.jumpTricks.length){
    if (quality === 'clean'){
      const n = s.jumpTricks.length, base = s.jumpTricks.reduce((a, t) => a + t.pts, 0);
      const kinds = [...new Set(s.jumpTricks.map(t => t.name))];
      let mult = 1 + 0.5 * (n - 1) + 0.25 * (kinds.length - 1);   // chain more tricks, and mix them up
      const tags = [];
      if (Math.abs(perr) < 0.12){ mult *= 1.5; tags.push('PERFECT ×1.5'); }
      if (s.airT - (s.lastRel ?? -9) < 0.3){ mult *= 1.25; tags.push('CLUTCH ×1.25'); }   // let go right before touchdown
      const sig = s.jumpTricks.map(t => t.name).sort().join('+');
      if (sig === s.lastSig && !s.jumpTricks.some(t => t.flip)){ mult *= 0.6; tags.push('REPEAT ×0.6'); }
      s.lastSig = sig;
      const total = Math.round(base * mult);
      (s.kinds ||= new Set()); for (const k of kinds) s.kinds.add(k); s.kindN = s.kinds.size;
      s.tricks += n; s.bestTrick = Math.max(s.bestTrick, total);
      if (s.jumpTricks.some(t => t.flip)) s.flips = (s.flips || 0) + 1;
      if (R.mode === 'fs') s.fsScore = (s.fsScore || 0) + total;
      s.boost = Math.min(BOOST_MAX, s.boost + 0.6 + total / 420);
      const names = kinds.join(' + ');
      say(r, (n > 1 ? n + 'x ' : '') + names, '+' + total + (tags.length ? ' · ' + tags.join(' · ') : ' · BOOST!'), '#46c8ff'); play(r, 'boost');
      if (live(r)){ crowdExcite = 1; sfx.cheer(0.4 + Math.min(0.8, total / 900)); if (total >= 900) sfx.voice('phenomenal', true); else if (total >= 600) sfx.voice(n > 1 ? 'dope' : 'slick'); else if (n > 1) sfx.voice('nice'); }
      msg = null;
    } else msg = ['SKETCHY', 'NO BOOST FOR THAT ONE', '#ffb07a'];
    s.jumpTricks = [];
  }
  if (msg) say(r, ...msg);
  s.stickT = 0.12;
  if (quality === 'cased' && gs > 0.25){ s.stickT = 0.5; s.v *= 0.8; }
  s.vy = gs * vs;
  s.pitch = Math.atan(gs); s.pitchV = 0;
}
function burst(r, n){
  if (botFn) return;
  const p = r.mesh.position;
  for (let k = 0; k < n; k++){
    const a = Math.random() * Math.PI * 2, sp = 2 + Math.random() * 4;
    dust.emit(p.x + (Math.random() - 0.5) * 1.2, p.y + 0.2, p.z + (Math.random() - 0.5) * 1.2, Math.cos(a) * sp, 1 + Math.random() * 2.5, Math.sin(a) * sp, 0.7 + Math.random() * 0.6, 0.9 + Math.random() * 0.8);
  }
}

const SLIDE_TIERS = [null, { t:0.4, kick:2.2, boost:0.3, name:'SLIDE', col:'#ffb347' }, { t:0.9, kick:3.4, boost:0.6, name:'POWER SLIDE', col:'#ff8a3d' }, { t:1.6, kick:4.6, boost:1.0, name:'MEGA SLIDE', col:'#ff4fd8' }];
function slideTier(t){ return t >= SLIDE_TIERS[3].t ? 3 : t >= SLIDE_TIERS[2].t ? 2 : t >= SLIDE_TIERS[1].t ? 1 : 0; }
function endDrift(r, pay){
  const s = r.st; if (!s.drifting) return;
  s.drifting = false;
  const lvl = pay ? slideTier(s.driftT) : 0; s.driftT = 0;
  if (!lvl) return;
  const T1 = SLIDE_TIERS[lvl];
  s.v = Math.min(VBOOST, s.v + T1.kick); s.boost = Math.min(BOOST_MAX, s.boost + T1.boost); s.drifts++; s.driftKick = 0.45;
  if (R.mode === 'fs') s.fsScore = (s.fsScore || 0) + lvl * 150;
  say(r, T1.name + '!', '+' + Math.round(T1.kick * 3.6) + ' KM/H · +BOOST', T1.col);
  if (live(r)){ sfx.slide(lvl); buzz(10 + lvl * 8); if (lvl >= 2) crowdExcite = Math.max(crowdExcite, 0.6); }
  mudBurst(r, 8 + lvl * 8, 1.3);
}
// slipstream: right behind someone (2.5–11 m, nearly in line) = less drag
function draftOf(r){
  if (solo()) return 0;
  const s = r.st; let best = 0;
  for (const o of active()){
    if (o === r || !o.st || o.st.phase !== 'ride' || o.st.air) continue;
    const ds = o.st.sTot - s.sTot, dd = Math.abs(o.st.d - s.d);
    if (ds > 2.5 && ds < 11 && dd < 1.3) best = Math.max(best, (1 - (ds - 2.5) / 8.5) * (1 - dd / 1.3));
  }
  return best;
}
function stepRacer(r, inp, dt){
  const s = r.st, HW = T.HW;
  if (s.finished && !r.isPlayer){ s.v = Math.max(6, s.v - 4 * dt); s.sTot += s.v * dt; s.y = T.groundY(s.sTot, s.d); s.air = false; s.trick = null; s.boosting = false; s.psi *= 0.95; return; }
  if (s.phase === 'crash'){
    s.crashT += dt; s.v = Math.max(0, s.v - 11 * dt); s.sTot += s.v * dt * 0.8; s.y = T.groundY(s.sTot, s.d);
    if (s.crashT > 1.75){
      s.phase = 'ride'; s.d = clamp(s.d, -HW * 0.55, HW * 0.55); s.psi = 0; s.steerS = 0; s.v = 8; s.blinkT = 1.3; s.air = false; s.y = T.groundY(s.sTot, s.d); s.vy = 0;
      s.charge = 0; s.chargeHeld = inp.charge; s.pitch = Math.atan(T.surfSlope(T.wrap(s.sTot))); s.pitchV = 0; s.stickT = 0.2;
      s.vy = T.surfSlope(T.wrap(s.sTot)) * s.v;
      resetCrashPose(r.mesh);
    }
    return;
  }
  s.blinkT = Math.max(0, s.blinkT - dt);
  // holeshot: let go of POP right as the gate drops
  if (s.holeWin > 0){
    s.holeWin -= dt;
    if (!inp.charge && s.chargeHeld){ s.holeWin = 0; s.chargeHeld = false; s.charge = 0; s.v = Math.max(s.v, 12.5); s.boost = Math.min(BOOST_MAX, s.boost + 0.5); s.holeshot = true; say(r, 'HOLESHOT!', 'PERFECT START', '#ffd23f'); play(r, 'chime'); }
    else if (inp.charge){ s.chargeHeld = true; }
    if (s.holeWin > 0 || !inp.charge) { /* no pop charge during the window */ }
  }
  const fresh = inp.charge && !s.chargeHeld;
  if ((!s.air || s.airT < 0.14) && s.holeWin <= 0){
    if (inp.charge && !s.trick && !(s.air && fresh)) s.charge = Math.min(1, s.charge + dt / CHARGE_T);
    if (!inp.charge && s.chargeHeld && s.charge > 0) pop(r);
  }
  if (s.air && s.airT >= 0.1){
    s.charge = 0;
    if (!s.trick && fresh){ s.trick = inp.tdir || 'n'; s.ext = 0; s.trickPts = 0; s.trickFull = false; }
    if (s.trick){
      if (inp.charge){
        s.ext = Math.min(1, s.ext + dt / 0.2);
        if (s.ext >= 1){ if (!s.trickFull){ s.trickFull = true; s.trickPts = 100; } s.trickPts += TRICKS[s.trick].pts * dt; }
      } else {
        s.ext = Math.max(0, s.ext - dt / 0.18);
        if (s.ext <= 0){ if (s.trickFull){ s.jumpTricks.push({ name:TRICKS[s.trick].name, pts:Math.round(s.trickPts) }); s.lastRel = s.airT; } s.trick = null; }
      }
    }
  }
  s.chargeHeld = inp.charge;
  const wasBoost = s.boosting;
  s.boosting = !!inp.boost && s.boost > 0.02;
  if (s.boosting){ s.boost = Math.max(0, s.boost - dt); if (!wasBoost){ s.boostUses++; play(r, 'boost'); } }
  const sp = T.wrap(s.sTot), k = T.samp(T.K, sp), onTrack = Math.abs(s.d) <= HW;
  const denom = clamp(1 - k * s.d, 0.6, 1.6), kEff = k / denom;
  const cruiseMul = r.isPlayer ? 1 : r.ai.cruise;
  if (!s.air){
    const slope = T.surfSlope(sp); let cruise = (onTrack ? CRUISE : 13) * cruiseMul;
    let a = 0;
    const dr = onTrack ? draftOf(r) : 0;
    s.draftT = dr > 0 ? s.draftT + dt : 0;
    if (dr > 0 && s.draftT > 0.35){ cruise += 1.6 * dr; a += 0.6 * dr; if (s.draftT - dt <= 0.8 && s.draftT > 0.8 && R.time > 10 && R.time - (s.draftSaid ?? -99) > 15){ s.draftSaid = R.time; say(r, 'DRAFTING', 'TUCK IN · PULL OUT TO PASS', '#9be7ff'); } }
    if (s.v < cruise && !inp.brake) a += Math.min(9, (cruise - s.v) * 0.8 + 1.5);
    if (s.boosting && onTrack) a += 10;
    a -= G * slope * 0.85 * Math.cos(s.psi);
    a -= 0.006 * s.v * s.v;
    if (!onTrack && s.v > 13) a -= (s.v - 13) * 1.2;
    if (inp.brake) a -= 15;
    s.accel = a;
    s.v = clamp(s.v + a * dt, 0, s.boosting ? VBOOST : VMAX);
    let steerIn = inp.steer;
    if (s.wobT > 0){ s.wobT -= dt; steerIn = clamp(steerIn + Math.sin(R.time * 19 + r.i * 2) * s.wobA * (s.wobT / 0.5) * 1.6, -1, 1); if (s.wobT <= 0) s.wobA = 0; }
    s.steerS += (steerIn - s.steerS) * Math.min(1, 9 * dt);
    const turnMax = lerp(2.5, 1.35, clamp(s.v / 30, 0, 1));
    const ff = (r.isPlayer && (!botFn || simHuman) && settings.assist) ? ASSIST_FF * kEff * s.v : 0;
    // power slide: commit to the turn, kick the rear out, carve tighter; release for a speed + boost payout
    const wantDrift = !!inp.drift && onTrack && s.v > 9 && s.phase === 'ride';
    if (!s.drifting && wantDrift && Math.abs(s.steerS) > 0.25){ s.drifting = true; s.driftSide = Math.sign(s.steerS); s.driftT = 0; s.driftIn = 0; if (live(r)) sfx.whoosh(0.6); }
    if (s.drifting && (!wantDrift || s.steerS * s.driftSide < -0.85)) endDrift(r, true);
    let omega;
    if (s.drifting){
      const sd = s.driftSide, amt = clamp(0.5 + 0.55 * s.steerS * sd, 0.05, 1);
      s.driftIn = Math.min(1, (s.driftIn || 0) + dt / 0.25);              // ease into the slide
      let dOm = sd * turnMax * 1.2 * amt;
      const need = kEff * s.v;
      if (ff && need * sd > 0.25) dOm = sd * Math.abs(need) * clamp(1.1 + 0.5 * s.steerS * sd, 0.6, 1.7);   // assist: slide hugs the corner, steer tightens/opens it
      omega = lerp(s.steerS * turnMax + ff, dOm, s.driftIn);
      s.v -= (0.4 + 0.5 * amt) * dt;                                   // tyre scrub
      s.driftT += dt * clamp(Math.abs(omega) * s.v / 9, 0.25, 1.3) * clamp(Math.abs(k) / 0.03, 0.15, 1);   // only real corners charge it (no straight-line zigzag farming)
    } else omega = s.steerS * turnMax + ff;
    if (ff && !s.drifting){ // riding assist: gentle lane-keeping when drifting toward the edge (weaker if you steer out on purpose)
      const edge = Math.abs(s.d) - HW * 0.72, sd = Math.sign(s.d);
      if (edge > 0 && s.psi * sd > -0.05) omega -= sd * Math.min(1.3, edge * 1.1 + Math.max(0, s.psi * sd) * 2) * (s.steerS * sd > 0.5 ? 0.35 : 1);
    }
    const tb = onTrack ? T.samp(T.BANK, sp) : 0;
    const grip = ((onTrack ? MU : MU_GRASS) * wetGrip() + (Math.sign(omega) === Math.sign(tb) ? G * Math.abs(tb) * 1.5 : -G * Math.abs(tb) * 0.3)) * (s.drifting ? DRIFT_GRIP : 1);
    const need = Math.abs(omega) * s.v;
    s.slide = 0;
    if (need > grip && s.v > 2){ omega = Math.sign(omega) * grip / s.v; s.slide = clamp((need - grip) / grip, 0, 1); s.v -= s.slide * 3 * dt; }
    s.omega = omega;
    s.psi = clamp(s.psi + (omega - kEff * s.v * Math.cos(s.psi)) * dt, -1.1, 1.1);
  } else {
    s.accel = 0;
    s.v = Math.max(0, s.v - 0.004 * s.v * s.v * dt);
    if (s.boosting) s.v = Math.min(VBOOST, s.v + 2 * dt);
    s.steerS += (inp.steer - s.steerS) * Math.min(1, 5 * dt);
    s.omega = s.trick ? 0 : s.steerS * 0.6;
    s.psi = clamp(s.psi + (s.omega - kEff * s.v * Math.cos(s.psi)) * dt, -1.1, 1.1);
    // pitch: assisted toward the landing, rider leans with W/S
    const tl = timeToLand(s);
    const flipPress = !!inp.drift && !s.driftPrevAir; s.driftPrevAir = !!inp.drift;
    if (flipPress && !s.flip && !s.trick && !s.jumpTricks.some(t => t.flip) && s.airT > 0.08){
      if (tl > 0.6){ s.flip = { t:0, D:clamp(tl - 0.28, 0.72, 1.25), base:s.pitch }; play(r, 'whoosh', 0.9); }   // too late = under-rotated crash
      else say(r, 'NEED MORE AIR', 'BACKFLIPS NEED A BIG JUMP', '#ffb07a');
    }
    if (s.flip){
      const f = s.flip; f.t += dt;
      const u = clamp(f.t / f.D, 0, 1), e = u * u * (3 - 2 * u);
      const autoF = Math.atan(lerp(T.surfSlope(T.wrap(s.sTot + s.v * tl)), s.vy / Math.max(2, s.v), clamp(tl / 0.6, 0, 1) * 0.7));
      const endP = lerp(f.base, autoF, e);   // come round lined up with the landing
      s.pitch = endP + Math.PI * 2 * e; s.pitchV = 0;
      if (u >= 1){ s.pitch = endP; r.mesh.rotation.x += Math.PI * 2; s.flip = null; s.jumpTricks.push({ name:'BACKFLIP', pts:1200, flip:true }); s.lastRel = s.airT; say(r, 'BACKFLIP!', 'NOW STICK IT', '#ff5cb0'); if (live(r)) buzz(16); }
    } else {
    const auto = Math.atan(lerp(T.surfSlope(T.wrap(s.sTot + s.v * tl)), s.vy / Math.max(2, s.v), clamp(tl / 0.6, 0, 1) * 0.7));
    const kA = r.isPlayer && !botFn ? (isTouch && !gamepadSeen ? 16 : settings.assist ? 9 : 5) : 11;
    s.pitchV += ((inp.lean || 0) * 8 + (auto - s.pitch) * kA - s.pitchV * 5) * dt;
    s.pitch += s.pitchV * dt;
    }
  }
  if (!s.air) s.driftPrevAir = !!inp.drift;   // a slide held through take-off isn't a flip press
  s.d += s.v * Math.sin(s.psi) * dt;
  // soft tape-fence: a cushion that turns you back along the track, small speed cost scaled by impact angle
  const cush = T.FENCE - 1.2;
  if (Math.abs(s.d) > cush){
    const sd = Math.sign(s.d), into = Math.max(0, Math.sin(s.psi) * sd);   // how hard we head into the fence
    const depth = (Math.abs(s.d) - cush) / 1.2;
    s.psi -= sd * Math.min(depth * 3.5 * dt, Math.max(0, s.psi * sd) + 0.02);
    if (Math.abs(s.d) > T.FENCE){
      s.d = sd * T.FENCE; if (s.psi * sd > 0) s.psi *= 0.2;
      if (!s.wallHit){ s.fenceHits++; s.v *= 1 - clamp(into * 0.5, 0.03, 0.18); if (live(r) && into > 0.25) { shake(0.25); play(r, 'land', 0.4); } }
      s.wallHit = true;
    }
  }
  if (Math.abs(s.d) < T.FENCE - 1.5) s.wallHit = false;
  s.sTot += s.v * Math.cos(s.psi) * dt / denom;
  const ns = T.wrap(s.sTot);
  if (!s.air){
    const gy = T.groundY(ns, s.d);
    s.stickT = Math.max(0, (s.stickT || 0) - dt);
    // Ballistic check against the real ground motion (vy is the ground's actual vertical speed last step).
    // Near a lip the bike leaves at the slightest drop; elsewhere the suspension soaks up small kinks.
    const nearLip = T.LIPS.some(l => { const ds = ns - l.s; return ds > -1.5 && ds < 2.5; });
    const by = s.y + s.vy * dt - 0.5 * G * dt * dt;
    const tol = nearLip || T.inFeature(ns) ? 0.015 : 0.05;
    if (by > gy + tol && s.v > 3 && s.stickT <= 0){
      s.air = true; s.airT = 0; s.y = by; s.vy -= G * dt; s.pitchV = 0; endDrift(r, true);
      const lip = T.LIPS.find(l => { const ds = ns - l.s; return ds > -0.5 && ds < 2; });
      s.lastLip = lip ? { ...lip, t:R.time } : null;
      if (!lip && !T.inFeature(ns)) s.hops++;
    } else {
      // true vertical speed of the ground under the wheels (includes bank and edge changes), lightly smoothed
      const vyG = clamp((gy - s.y) / dt, -30, 30);
      s.vy = lerp(s.vy, vyG, 0.6);
      s.y = gy;
      s.pitch = lerp(s.pitch, Math.atan(T.surfSlope(ns)), Math.min(1, dt * 20)); s.pitchV = 0;
    }
  } else {
    s.airT += dt; s.vy -= G * dt; s.y += s.vy * dt;
    const gy = T.groundY(ns, s.d);
    if (s.y <= gy) land(r, gy);
  }
  s.driftVis += ((s.drifting ? s.driftSide * (0.32 + 0.22 * clamp(Math.abs(s.steerS), 0, 1)) : 0) - s.driftVis) * Math.min(1, dt * (s.drifting ? 6 : 4));
  s.driftKick = Math.max(0, s.driftKick - dt);
  if (!onTrack && !s.air) s.offT += dt;
  s.suspV += (-s.susp * 140 - s.suspV * 14) * dt; s.susp += s.suspV * dt;
  const lapNow = Math.floor(s.sTot / T.L) + 1;
  if (lapNow > s.lap && !s.finished && !R.demo){
    const lt = R.time - s.lapStart; s.laps.push(lt); s.lapStart = R.time; s.lap = lapNow;
    if (s.lap > laps()){ s.finished = true; s.finishT = R.time; if (r.isPlayer) finishRun(); return; }
    if (R.mode === 'fs' && r.isPlayer){ s.lap = lapNow; }
    if (r.isPlayer && live(r)){
      if (R.mode === 'tt'){ const ref = bestSplits[s.laps.length - 1]; if (ref){ const dl = R.time - ref; $('deltaVal').textContent = (dl < 0 ? '−' : '+') + Math.abs(dl).toFixed(2); $('deltaVal').className = dl < 0 ? 'good' : 'bad'; } }
      callout(s.lap === laps() ? 'FINAL LAP' : 'LAP ' + s.lap, fmt(lt), '#ffd23f'); sfx.chime();
    }
  }
}

function collide(){
  const list = active(); if (list.length < 2) return;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++){
    const a = list[i].st, b = list[j].st;
    if (a.air || b.air || a.phase !== 'ride' || b.phase !== 'ride' || a.blinkT > 0 || b.blinkT > 0) continue;
    const ds = b.sTot - a.sTot, dd = b.d - a.d;
    if (Math.abs(ds) < 1.9 && Math.abs(dd) < 0.95){
      const push = (0.95 - Math.abs(dd)) * 0.5 * (dd >= 0 ? 1 : -1);
      a.d -= push; b.d += push; a.psi -= push * 0.25; b.psi += push * 0.25;
      const back = ds > 0 ? a : b, front = ds > 0 ? b : a, rb = ds > 0 ? list[i] : list[j], rf = ds > 0 ? list[j] : list[i];
      const closing = back.v - front.v;
      back.v *= 0.995;
      if (Math.abs(dd) < 0.55 && closing > 0.6 && Math.abs(ds) > 1.1){
        // rear-ended: the one behind checks up, the one in front gets knocked sideways
        back.v = Math.max(front.v - 0.4, back.v - closing * 0.6);
        wobble(front, 0.35 + closing * 0.08); if (rf.isPlayer && !botFn && !R.demo){ shake(0.45); sfx.bump(); }
      }
      const hit = Math.abs(push);
      if (hit > 0.05){
        a.bumps++; b.bumps++;
        wobble(a, hit * 1.4); wobble(b, hit * 1.4);
        if ((list[i].isPlayer || list[j].isPlayer) && !botFn && !R.demo){ shake(0.25 + hit); sfx.bump(); buzz(12); }
        // a hard tangle can put a rival down (never the player): rarer on higher difficulties
        for (const rr of [list[i], list[j]]) if (!rr.isPlayer && hit > 0.16 && rr.st.v > 12 && Math.random() < 0.05 * ((DIFFS[diff].mistake || 0) / 0.08)) crash(rr, 'TANGLED');
      }
    }
  }
}

function wobble(s, amt){ s.wobA = Math.min(0.55, Math.max(s.wobA * (s.wobT > 0 ? 1 : 0), amt)); s.wobT = 0.5; }

/* ---------------- AI ---------------- */
function aiInput(r, D = DIFFS[diff]){
  const s = r.st, a = r.ai, HW = T.HW;
  const lip = T.lipAhead(s.sTot);
  const kA = T.samp(T.K, T.wrap(s.sTot) + 10);
  const P = PERS[r.i] || PERS0, agg = (D.agg || 0) * P.agg;
  let target = clamp(kA * 58 * D.line * P.line, -HW * 0.72, HW * 0.72) + (a.bias || 0);
  // corner mistakes: now and then a rival arrives too hot, runs wide and loses time
  let kNear = 0; for (let x = 0; x <= 16; x += 4) kNear = Math.max(kNear, Math.abs(T.samp(T.K, T.wrap(s.sTot + x))));
  if (kNear > 0.04 && !a.cornerRolled && !R.demo){ a.cornerRolled = true; if (Math.random() < (D.mistake || 0) * P.mistake) a.wideUntil = s.sTot + 34; }
  else if (kNear < 0.015) a.cornerRolled = false;
  const wide = a.wideUntil && s.sTot < a.wideUntil;
  if (wide) target = -Math.sign(kA || 1) * HW * 0.95;
  let attacking = false;
  for (const o of active()){
    if (o === r || !o.st || o.st.phase !== 'ride') continue;
    const ds = o.st.sTot - s.sTot, dd = o.st.d - s.d;
    if (ds > 0 && ds < 9 && Math.abs(dd) < 1.8){
      // pass: take the inside of the next corner when there's room, else go round the side we're already on
      attacking = true;
      const inside = Math.sign(kA) || (s.d >= o.st.d ? 1 : -1);
      let side = Math.abs(kA) > 0.008 ? inside : (s.d >= o.st.d ? 1 : -1);
      if (Math.abs(o.st.d + side * 1.9) > HW * 0.85) side = -side;
      target = o.st.d + side * 1.9 * P.pass;
    } else if (!attacking && ds < -1.6 && ds > -6 && agg > 0.2 && o.st.v > s.v - 1 && !wide){
      // defend: drift toward the line of whoever is right behind (aggressive riders cover harder)
      target = lerp(target, o.st.d, clamp(agg * 0.45, 0, 0.45));
    }
  }
  target = clamp(target, -HW * (wide ? 1.05 : 0.85), HW * (wide ? 1.05 : 0.85));
  const look = Math.max(7, s.v * 0.55);
  const k = T.samp(T.K, T.wrap(s.sTot)), kEff = k / clamp(1 - k * s.d, 0.6, 1.6);
  const psiT = Math.atan2(target - s.d, look);
  const turnMax = lerp(2.5, 1.35, clamp(s.v / 30, 0, 1));
  const steer = clamp((kEff * s.v * Math.cos(s.psi) + (psiT - s.psi) * 3.2) / turnMax, -1, 1);
  let charge = false, tdir = 'n', brake = false, boost = false, lean = 0, drift = false;
  if (!s.air){
    // power slides through the bigger corners (not with a jump coming up)
    let kMax = 0; for (let x = 0; x <= 10; x += 2.5) kMax = Math.max(kMax, Math.abs(T.samp(T.K, T.wrap(s.sTot + x))));
    if (kMax > 0.045 && s.v > 11 && !(lip && lip.ds < 22)){
      if (a.driftRoll === undefined) a.driftRoll = Math.random();
      drift = a.driftRoll < (D.drift || 0) && (s.drifting || Math.abs(steer) > 0.3);
    } else if (kMax < 0.02) a.driftRoll = undefined;
    else drift = s.drifting && kMax > 0.03;
    const vlim = assistAllowed(s, s.drifting ? DRIFT_GRIP : 1) * D.brake * (wide ? 1.13 : 1);
    brake = s.v > vlim + 0.4;
    if (lip){
      if (a.lipFor !== lip.s){ a.lipFor = lip.s; a.err = (Math.random() * 2 - 1) * (1 - D.pop) * 3.2; }
      charge = lip.ds < 13 && lip.ds > 0.9 + a.err;
    }
    a.tricked = false;
    if (s.boost > 1.0 && !(lip && lip.ds < 30)){
      let maxK = 0; for (let x = 0; x < 45; x += 5) maxK = Math.max(maxK, Math.abs(T.samp(T.K, T.wrap(s.sTot + x))));
      if (maxK < 0.02 && (a.boostRoll ??= Math.random()) < D.boost) boost = true;
    } else a.boostRoll = undefined;
    if (s.boosting && s.boost > 0.05){ let maxK = 0; for (let x = 0; x < 30; x += 5) maxK = Math.max(maxK, Math.abs(T.samp(T.K, T.wrap(s.sTot + x)))); boost = maxK < 0.03 && !(lip && lip.ds < 20); }
  } else {
    const tl = timeToLand(s);
    if (s.trick){ charge = tl > a.releaseAt; tdir = s.trick; }
    else if (!a.tricked && s.airT > 0.1 && s.airT < 0.35){
      a.tricked = true;
      if (tl > 1.05 && Math.random() < (D.flip || 0) * P.risk){ a.flipNow = true; a.wantTrick = null; }
      else if (tl > 0.62 && Math.random() < Math.min(0.97, D.trick * P.trick)){ a.wantTrick = 'nuudlr'[Math.floor(Math.random() * 6)]; a.releaseAt = 0.26 + (Math.random() < Math.min(0.6, D.risk * P.risk) ? -0.22 : Math.random() * 0.08); }
      else a.wantTrick = null;
    }
    if (!s.trick && a.wantTrick && s.airT > 0.12 && !s.jumpTricks.length){ charge = !a.chargePrev; tdir = a.wantTrick; if (charge) a.wantTrick = null; }
    if (!s.trick && !charge) lean = clamp((landAngle(s, tl) - s.pitch) * 4 * D.pop, -1, 1);
  }
  if (s.air && a.flipNow){ drift = true; a.flipNow = false; }
  a.chargePrev = charge;
  let st = steer;
  if (s.drifting && !s.air){ const sd = s.driftSide; st = clamp(((steer * sd) / 1.2 - 0.5) / 0.55, -0.8, 1) * sd; }
  return { steer:st, charge, brake, tdir, boost, lean, drift };
}
// reference rider for tests + the menu demo: perfect pops, tricks every big jump, boosts on straights, lands clean
function bot(s, r){
  const o = aiInput(r || player, { cruise:1, pop:1, trick:bot.tricks ? 1 : 0, line:1, risk:0, boost:bot.boost ? 1 : 0, brake:1, drift:bot.drift ? 1 : 0 });
  if (r && r.ai) r.ai.bias = 0;
  if (s.air && !s.trick && !s.jumpTricks.length && bot.tricks && s.airT > 0.1 && timeToLand(s) > 0.6 && !s.chargeHeld){ o.charge = true; o.tdir = bot.trick || 'u'; }
  if (s.trick){ o.charge = timeToLand(s) > 0.3; o.tdir = s.trick; }
  if (!s.air){ const lip = T.lipAhead(s.sTot); o.charge = !!(lip && lip.ds < 13 && lip.ds > 0.9); }
  return o;
}
bot.tricks = true; bot.boost = true; bot.drift = true;

/* ---------------- race flow ---------------- */
function step(dt){
  if (R.phase === 'count'){
    R.countT -= dt;
    const pinp = playerInput();
    for (const r of active()){ const s = r.st; s.charge = 0; s.chargeHeld = r.isPlayer ? pinp.charge : (R.countT < 1.2 && r.ai.hole); }
    if (R.countT <= 0){
      R.phase = 'race'; R.time = 0; R.gateT = 0;
      for (const r of active()){ const s = r.st; s.v = 3; s.holeWin = s.chargeHeld ? (r.isPlayer ? 0.3 : 0.06 + Math.random() * 0.2) : 0; }
      if (W.fireworksAt.length && !botFn) fireworks(2);
    }
    return;
  }
  if (R.phase !== 'race') return;
  R.time += dt; R.gateT += dt;
  if (R.mode === 'fs' && !R.demo && R.time >= FS_TIME){ const s = player.st; if (!s.finished && !s.air && s.phase === 'ride'){ s.finished = true; s.finishT = FS_TIME; finishRun(); return; } }
  for (const r of active()){
    let inp;
    if (r.isPlayer){ inp = R.demo ? bot(r.st, r) : playerInput(); lastPInp = inp; }
    else {
      inp = aiInput(r);
      if (!R.demo){ const lead = player.st.sTot - r.st.sTot; const b = DIFFS[diff].band; r.ai.cruise = r.ai.baseCruise * (1 + clamp(lead / 140, -b, b * 0.5)); }
    }
    stepRacer(r, inp, dt);
    if (R.phase !== 'race') return;
  }
  collide();
  if (R.mode === 'tt' && !R.demo && R.rec.length < R.time * 30){
    const t = player.mesh; R.rec.push([+t.position.x.toFixed(2), +t.position.y.toFixed(2), +t.position.z.toFixed(2), +t.rotation.y.toFixed(3), +t.rotation.x.toFixed(3), +t.rotation.z.toFixed(3)]);
  }
}
function standings(){
  return active().map(r => { const s = r.st; return { r, s, prog:s.finished ? 1e9 - s.finishT : s.sTot }; }).sort((a, b) => b.prog - a.prog);
}
const demo = { reset:false, cam:null, target:1, camT:0 };
function startDemo(){
  { const ew = effWeather('race'); if (ew !== builtWeather) loadTrack(trackDef.id, ew); }
  R.demo = true; R.mode = 'race'; R.phase = 'race'; R.time = 0; R.paused = false;
  const lanes = [-0.95, -2.85, 0.95, 2.85];
  racers.forEach((r, i) => {
    r.mesh.visible = true; r.st = newState(lanes[i]); r.st.sTot = 260 + i * 9; r.st.y = T.groundY(r.st.sTot, r.st.d); r.st.v = 15;
    r.ai = { bias:(i - 1.5) * 0.4, baseCruise:0.97, cruise:0.97 };
  });
  W.clearRuts(); demo.reset = false; demo.cam = null; camSnap = true;
}
function resetRun(mode){
  finale.clear(); fin = null;
  if (mode) R.mode = mode;
  tiltRecentre(); goFull(); R.demo = false;
  { const ew = effWeather(R.mode); if (ew !== builtWeather) loadTrack(trackDef.id, ew); }
  R.demo = false;
  Object.assign(R, { phase:'count', countT:3.4, time:0, paused:false, shake:0, rec:[], gateT:-1, cheated:false });
  lensClear();
  const lanes = solo() ? [0] : [-0.95, -2.85, 0.95, 2.85];
  const D = DIFFS[diff];
  racers.forEach((r, i) => {
    const on = riding(r);
    r.mesh.visible = on; if (r.tag) r.tag.visible = false;
    resetCrashPose(r.mesh);
    if (!on){ r.st = null; return; }
    r.st = newState(lanes[i]);
    r.ai = { bias:(i - 2) * 0.35, baseCruise:D.cruise * (1 + (i - 2) * 0.012), cruise:D.cruise, hole:Math.random() < D.pop * 0.7, lipFor:null, err:0, tricked:false, releaseAt:0.3, wantTrick:null, chargePrev:false };
  });
  W.clearRuts();
  ['summary', 'pause', 'menu', 'howto', 'settings'].forEach(id => $(id).classList.add('hidden'));
  for (const id of ['hudL', 'hudR']) $(id).classList.remove('hidden');
  $('posBox').classList.toggle('hidden', solo()); $('board').classList.toggle('hidden', solo());
  $('posOf').textContent = 'OF ' + active().length;
  goalsStart();
  $('touch').classList.add('on'); $('pad').classList.add('on'); $('boostBtn').classList.add('on'); $('slideBtn').classList.add('on');
  document.body.classList.add('riding');
  ghostMesh.visible = R.mode === 'tt' && !!ghostRec;
  lastCount = 4; lastPos = 0; lastOrder = null; $('deltaVal').textContent = '';
  for (const g of W.startGates) g.rotation.x = 0;
  camSnap = true;
}
const POINTS = [25, 18, 15, 12];
let fin = null;   // the finish-line moment being played { t (real seconds), tier, shown }
function finishRun(){
  R.phase = 'done';
  if (botFn) return;
  const s = player.st, t = s.finishT;
  const st = standings(), pos = st.findIndex(x => x.r.isPlayer) + 1;
  const H = { mode:R.mode, pos, boss:!!(career && career.boss), flips:s.flips || 0 };   // what the headline is built from
  const cum = []; let acc = 0; for (const l of s.laps){ acc += l; cum.push(+acc.toFixed(3)); }
  $('sumTime').textContent = fmt(t);
  $('stLap').textContent = s.laps.length ? fmt(Math.min(...s.laps)) : '—';
  $('stTricks').textContent = s.tricks + (s.bestTrick ? ' · ' + s.bestTrick : '');
  $('stPerfect').textContent = s.perfect + ' / ' + s.perfectLand;
  $('stAir').textContent = s.maxAir.toFixed(1) + 's';
  $('sumNext').classList.add('hidden'); $('sumRetry').classList.remove('hidden'); $('sumRetry').textContent = 'RETRY';
  $('champTable').innerHTML = '';
  $('sumSave').classList.add('hidden'); postRun = null;
  const rowHTML = (x, i, fin) => `<tr class="${x.r.isPlayer ? 'me' : ''}"><td>${ord(i + 1)}</td><td><span class="sw" style="background:${x.r.cfg.color}"></span>#${x.r.cfg.num} ${x.r.cfg.name}</td><td>${fin}</td></tr>`;
  const pace = Math.max(8, T.L * laps() / Math.max(1, R.time));  // average race pace: a fair way to project riders still on track
  let lastG = 0;
  const gap = (x) => { if (x.s.finished) return fmt(x.s.finishT); const g = Math.max(lastG + 0.1, (T.L * laps() - x.s.sTot) / pace); lastG = g; return '+' + g.toFixed(1) + 's'; };
  if (R.mode === 'fs'){
    const sc = s.fsScore || 0, prev = bestFS(), isBest = sc > prev;
    Object.assign(H, { score:sc, best:isBest, first:!prev });
    if (isBest) try { localStorage.setItem('tracks:fs:v1:' + trackDef.id, String(sc)); } catch (e){}
    $('sumKicker').textContent = (isBest && sc ? 'NEW FREESTYLE BEST · ' : 'FREESTYLE · ') + trackDef.name;
    $('sumTime').textContent = sc.toLocaleString('en-US') + ' PTS';
    $('sumMedal').innerHTML = `<span style="color:#cbd5e1">${s.tricks} TRICKS · ${s.flips || 0} BACKFLIPS · BEST COMBO ${s.bestTrick}</span>`;
    $('standings').innerHTML = '';
    $('sumBest').textContent = isBest ? (prev ? 'BEAT YOUR BEST BY ' + (sc - prev).toLocaleString('en-US') : 'FIRST SESSION LOGGED') : 'BEST ' + prev.toLocaleString('en-US') + ' PTS';
    if (isBest && sc > 0 && !R.cheated){
      postRun = { kind:'fs', track:trackDef.id, score:sc, assist:!!settings.assist };
      showSave('POST SCORE');
    } else if (!R.cheated && prev > 0 && !wasPosted('fs', trackDef.id, prev)){   // best set while the boards were closed
      postRun = { kind:'fs', track:trackDef.id, score:prev, assist:!!settings.assist };
      showSave('POST YOUR BEST (' + prev.toLocaleString('en-US') + ')');
    }
  } else if (R.mode === 'tt'){
    const isBest = !bestTT || t < bestTT;
    Object.assign(H, { best:isBest, first:!bestTT, gain:bestTT ? bestTT - t : 0, behind:bestTT ? t - bestTT : 0, medal:medalFor(t) });
    if (isBest){ bestTT = t; try { localStorage.setItem(keyFor('best'), String(t)); localStorage.setItem(keyFor('splits'), JSON.stringify(cum)); localStorage.setItem(keyFor('ghost'), JSON.stringify(R.rec)); } catch (e){} bestSplits = cum; ghostRec = R.rec; }
    const medal = medalFor(t);
    $('sumKicker').textContent = (isBest ? 'NEW PERSONAL BEST · ' : 'TIME TRIAL · ') + trackDef.name;
    $('sumMedal').innerHTML = medal ? `<span class="medal got m-${medal}" style="display:inline-flex"><i></i>${medal.toUpperCase()}</span>` : `<span style="color:#cbd5e1">BRONZE IS ${fmt(trackDef.medals.bronze)} — GO AGAIN</span>`;
    $('standings').innerHTML = '';
    $('sumBest').textContent = isBest ? 'GHOST SAVED — RACE IT NEXT RUN' : ('BEST ' + fmt(bestTT) + '  (+' + (t - bestTT).toFixed(2) + ')');
    if (isBest && !R.cheated){
      postRun = { kind:'tt', track:trackDef.id, t, assist:!!settings.assist };
      showSave('POST TIME');
    } else if (!R.cheated && bestTT && !wasPosted('tt', trackDef.id, bestTT)){
      postRun = { kind:'tt', track:trackDef.id, t:bestTT, assist:!!settings.assist };
      showSave('POST YOUR BEST (' + fmt(bestTT) + ')');
    }
  } else {
    if (pos === 1){ wins++; localStorage.setItem('tracks:wins:v4', String(wins)); }
    $('standings').innerHTML = st.map((x, i) => rowHTML(x, i, gap(x))).join('');
    $('sumMedal').innerHTML = '';
    const near = pos === 1 ? st[1] : st[pos - 2];   // the rider you beat, or the one just ahead of you
    H.rival = near.r.cfg.short; H.margin = H.behind = near.s.finished ? Math.abs(t - near.s.finishT) : (T.L * laps() - near.s.sTot) / pace;
    $('sumBest').textContent = 'RACE WINS: ' + wins;
    if (R.mode === 'champ'){
      st.forEach((x, i) => champ.points[x.r.i] = (champ.points[x.r.i] || 0) + POINTS[i]);
      champ.results.push(pos);
      const order = racers.map(r => ({ r, p:champ.points[r.i] || 0 })).sort((a, b) => b.p - a.p);
      const last = champ.round >= TRACKS.length - 1;
      $('sumKicker').textContent = `ROUND ${champ.round + 1}/${TRACKS.length} · ${ord(pos)} PLACE · ${trackDef.name}`;
      $('champTable').innerHTML = `<tr><th colspan="3">${last ? 'FINAL CHAMPIONSHIP' : 'CHAMPIONSHIP'} STANDINGS</th></tr>` + order.map((x, i) => `<tr class="${x.r.isPlayer ? 'me' : ''}"><td>${ord(i + 1)}</td><td><span class="sw" style="background:${x.r.cfg.color}"></span>#${x.r.cfg.num} ${x.r.cfg.name}</td><td>${x.p} PTS</td></tr>`).join('');
      if (last){
        const champPos = H.champPos = order.findIndex(x => x.r.isPlayer) + 1;
        $('sumMedal').innerHTML = champPos === 1 ? '<span class="medal got m-gold" style="display:inline-flex"><i></i>CHAMPION!</span>' : `<span style="color:#cbd5e1">${ord(champPos)} IN THE CHAMPIONSHIP</span>`;
        if (champPos === 1) localStorage.setItem('tracks:champ:v4:' + diff, '1');
        $('sumRetry').textContent = 'NEW CHAMPIONSHIP';
      } else { $('sumNext').classList.remove('hidden'); $('sumRetry').classList.add('hidden'); }
    } else $('sumKicker').textContent = (pos === 1 ? 'WINNER! · ' : ord(pos) + ' PLACE · ') + trackDef.name + ' · ' + diff + (W.wet ? ' · RAIN' : '');
  }
  if (career) $('sumKicker').textContent = career.name + ' · ' + $('sumKicker').textContent;
  const pay = awardRun(s, pos), h = headline(H), cols = [racers[0].cfg.color, '#ffd23f', '#ffffff', '#ff8a2e', '#46c8ff'];
  // what was said, or how close the next medal was
  const tk = $('sumTalk'); tk.innerHTML = '';
  if (!solo()){
    const o = (pos === 1 ? st[1] : st[0]).r;
    tk.innerHTML = `<span class="sw" style="background:${o.cfg.color}"></span><b>${o.cfg.short}</b> “${quote(o.i, pos === 1)}”`;
  } else if (R.mode === 'tt' && !career){
    const M = trackDef.medals, nx = t > M.bronze ? 'bronze' : t > M.silver ? 'silver' : t > M.gold ? 'gold' : null;
    if (nx) tk.innerHTML = `<b>${(t - M[nx]).toFixed(2)}s</b> OFF ${nx.toUpperCase()}`;
    if (BEAT && !R.cheated && trackDef.id === BEAT.track){
      const won = t < BEAT.t - 0.0005;
      tk.innerHTML = won ? `🎯 <b>YOU BEAT ${BEAT.n}!</b> ${fmt(t)} vs ${fmt(BEAT.t)}` : `🎯 <b>${BEAT.n}</b> STILL HOLDS IT · ${fmt(BEAT.t)} — <b>${(t - BEAT.t).toFixed(2)}s</b> SHORT`;
      if (won) try { DSDA.badge('giant-slayer'); } catch (e){}
    }
  }
  $('sumHead').textContent = h.big;
  fin = { t:0, tier:h.tier, shown:false };
  finale.banner(h); hideRideUI(); camSnap = true;
  const run = fin;
  setTimeout(() => {
    if (R.phase !== 'done' || fin !== run) return;   // left, or already riding again
    fin.shown = true;
    finale.show({ tier:h.tier, colors:cols, time:R.mode === 'fs' ? [s.fsScore || 0, v => Math.round(v).toLocaleString('en-US') + ' PTS'] : [t, fmt], credits:[pay, v => '+' + fmtCr(Math.round(v))] });
  }, h.tier ? 2600 : 1900);
  crowdExcite = 1; buzz(h.tier === 2 ? [40, 60, 40, 60, 120] : 40);
  if (h.tier){ sfx.finish(); sfx.cheer(h.tier === 2 ? 1.4 : 0.8); finale.confetti(h.tier === 2 ? 170 : 60, cols); } else { sfx.sigh(); sfx.cheer(0.4); }
  if (h.tier === 2){ fireworks(5); sfx.voice('phenomenal', true); }
}
function awardRun(s, pos){
  $('sumCr').innerHTML = $('sumStars').innerHTML = '';
  $('sumMenu').textContent = career ? 'CAREER MAP' : 'MENU'; $('sumNext').textContent = 'NEXT ROUND ▶'; $('sumRetry').classList.add('primary');
  $('summary').classList.toggle('inCareer', !!career);
  if (R.cheated) return 0;
  const p = loadProg(), unlocked = [], rank = { bronze:1, silver:2, gold:3 };
  let firstMedal = null, champWin = false;
  if (R.mode === 'fs'){ /* freestyle pays on score */ }
  else if (R.mode === 'tt'){
    const m = medalFor(s.finishT), had = p.medals[trackDef.id];
    if (m && (!had || rank[m] > rank[had])){ firstMedal = m; p.medals[trackDef.id] = m; }
  } else {
    if (pos === 1 && diff === 'LEGEND' && !p.ach.winLegend){ p.ach.winLegend = 1; unlocked.push('winLegend'); }
    if (R.mode === 'champ' && champ && champ.round >= TRACKS.length - 1){
      const order = racers.map(r => ({ r, pts:champ.points[r.i] || 0 })).sort((a, b) => b.pts - a.pts);
      if (order[0].r.isPlayer){
        champWin = true;
        const k = diff === 'LEGEND' ? 'champLegend' : diff === 'PRO' ? 'champPro' : null;
        for (const a of diff === 'LEGEND' ? ['champPro', 'champLegend'] : k ? [k] : []) if (!p.ach[a]){ p.ach[a] = 1; unlocked.push(a); }
      }
    }
  }
  let cr = null;
  if (career){
    cr = record(p, career, { s, pos, t:s.finishT, done:true });
    const key = BOSS_UNLOCK[career.id];
    if (cr.bossWin && key && !p.ach[key]){ p.ach[key] = 1; unlocked.push(key); }
  }
  for (const a of unlocked) for (const cat of Object.keys(CATALOG)) for (const it of CATALOG[cat]) if (it.unlock === a && !p.owned.includes(it.id)) p.owned.push(it.id);
  const pay = payout(s, { mode:R.mode, pos, diff, firstMedal, champWin, fsScore:s.fsScore || 0, stars:cr ? cr.gained : 0 });
  p.cr += pay.total; p.earned += pay.total; saveProg(p);
  const unl = unlocked.map(a => { const its = Object.keys(CATALOG).flatMap(c => CATALOG[c].filter(it => it.unlock === a)); return `<div class="unl">🔓 UNLOCKED: ${its.map(i => i.name).join(', ')} <span>(${UNLOCKS[a]})</span></div>`; }).join('');
  $('sumCr').innerHTML = `<div class="crTot">+${fmtCr(pay.total)}<span>  ·  BANK ${fmtCr(p.cr)}</span></div><div class="crLines">${pay.lines.map(([l, v]) => `<span>${l} <b>+${v}</b></span>`).join('')}</div>${unl}`;
  if (cr){
    $('sumStars').innerHTML = `<div class="bigStars">${starRow(cr.got)}</div>` + career.goals.map((g, i) => `<div class="goal ${cr.got[i] ? 'on' : ''}"><i>★</i>${g.txt}${cr.fresh[i] ? ' <b>NEW!</b>' : cr.got[i] ? '' : shortBy(g, s, pos)}</div>`).join('') +
      cr.opened.map(t => `<div class="unl">🔓 ${t.name} IS OPEN IN FREE PLAY</div>`).join('') + (cr.bossWin ? '<div class="unl">🏆 CIRCUIT COMPLETE — YOU WON HALE’S BIKE AND KIT</div>' : '');
    const nx = nextEvent(p), more = !nx.all && nx.c.events[nx.i].id !== career.id;
    $('sumNext').textContent = 'NEXT: ' + nx.c.events[nx.i].name + ' ▶'; $('sumNext').classList.toggle('hidden', !more); $('sumRetry').classList.toggle('primary', !more);
  }
  return pay.total;
}
function shortBy(g, s, pos){   // how far off a missed star was
  const v = s[g.of] || 0;
  return ' <em>' + (g.k === 'time' ? (s.finishT - g.n).toFixed(2) + 's OFF' : g.k === 'count' ? (g.n - v).toLocaleString('en-US') + ' SHORT' : g.k === 'top' ? 'YOU WERE ' + ord(pos) : s.crashes ? s.crashes + (s.crashes > 1 ? ' CRASHES' : ' CRASH') : 'YOU WERE ' + ord(pos)) + '</em>';
}
/* career goals while riding: a short checklist under the clock */
let goalsT = 0, goalsMet = [];
function goalsStart(){ goalsMet = []; goalsT = 0; $('goals').classList.toggle('hidden', !career); $('goals').innerHTML = ''; goalsHUD(1); }
function goalsHUD(dt){
  if (!career || R.demo || !player.st || (goalsT -= dt) > 0) return;
  goalsT = 0.2;
  const s = player.st, c = { s, t:s.finished ? s.finishT : R.time, done:false, pos:9 };
  const html = career.goals.map((g, i) => {
    const j = judge(g, c);
    if (j.met && !goalsMet[i]){ goalsMet[i] = 1; toast('★ ' + g.txt); if (!botFn) sfx.chime(); }
    return g.k === 'finish' ? '' : `<div class="goal ${j.met ? 'on' : j.fail ? 'fail' : ''}"><i>${j.fail ? '✕' : '★'}</i>${g.txt}${j.prog && !j.met ? ' <b>' + j.prog + '</b>' : ''}</div>`;
  }).join('');
  if (html !== goalsHUD.last || !$('goals').innerHTML){ goalsHUD.last = html; $('goals').innerHTML = html; }
}
function rideEvent(ev){
  audioInit(); champ = null; career = ev; diff = ev.diff;
  const go = () => resetRun(ev.mode);
  if (trackDef.id === ev.track) return go();
  showLoading(true); setTimeout(() => { loadTrack(ev.track, ev.weather || trackById(ev.track).weather || 'clear'); showLoading(false); go(); }, 30);
}
function quit(){ const back = !!career; toMenu(); if (back) careerUI.open(); }   // career runs go back to the map
function hideRideUI(){
  ['touch', 'pad', 'boostBtn', 'slideBtn'].forEach(id => $(id).classList.remove('on'));
  ['jump', 'trickLive', 'coach', 'gauge', 'slideMeter'].forEach(id => $(id).classList.remove('show'));
  document.body.classList.remove('riding');
  for (const r of racers) if (r.tag) r.tag.visible = false;
}
const medalFor = t => { const m = trackDef.medals; return t <= m.gold ? 'gold' : t <= m.silver ? 'silver' : t <= m.bronze ? 'bronze' : null; };
function toMenu(){
  finale.clear(); fin = null;
  R.phase = 'menu'; R.paused = false; lensClear();
  for (const id of ['hudL', 'hudR']) $(id).classList.add('hidden');
  ['summary', 'pause', 'howto', 'settings'].forEach(id => $(id).classList.add('hidden'));
  $('menu').classList.remove('hidden');
  hideRideUI(); ghostMesh.visible = false;
  champ = null; career = null; diff = savedDiff();
  R.demo = true; R.mode = 'race';
  if (trackDef.id !== selTrack) loadTrack(selTrack);   // a championship or career event can end on another track
  startDemo(); refreshMenu();
}
function setPaused(p){
  if (!(R.phase === 'race' || R.phase === 'count') || R.demo) p = false;
  R.paused = p; $('pause').classList.toggle('hidden', !p);
  if (!p){ $('howto').classList.add('hidden'); $('settings').classList.add('hidden'); tiltRecentre(); }
  if (p){ keys.left = keys.right = keys.up = keys.down = keys.charge = keys.boost = keys.drift = false; padDir = 'n'; touchActive = false; touchSteer = 0; }
}
function fireworks(n){
  if (!W || !W.fireworksAt.length) return;
  for (let k = 0; k < n; k++) setTimeout(() => {
    for (const [x, y, z] of W.fireworksAt){
      const hue = Math.random(), c = new THREE.Color().setHSL(hue, 0.9, 0.6), hy = y + 18 + Math.random() * 10;
      for (let i = 0; i < 60; i++){ const a = Math.random() * Math.PI * 2, b = Math.acos(2 * Math.random() - 1), sp = 7 + Math.random() * 4; glow.emit(x, hy, z, Math.sin(b) * Math.cos(a) * sp, Math.cos(b) * sp, Math.sin(b) * Math.sin(a) * sp, 1.0, 1.4 + Math.random() * 0.6, c.r, c.g, c.b, 4, 1.2, -0.4); }
    }
    sfx.boom();
  }, k * 450);
}

/* ---------------- menu ---------------- */
const trackThumbs = {};
function drawThumb(def, canvas){
  const t = trackThumbs[def.id] || (trackThumbs[def.id] = buildTrack(def));
  const g = canvas.getContext('2d'), w = canvas.width, h = canvas.height, pad = 14, sc = Math.min((w - pad * 2) / t.BOUNDS.w, (h - pad * 2) / t.BOUNDS.h);
  g.clearRect(0, 0, w, h);
  const P = (x, z) => [w / 2 + (x - t.BOUNDS.cx) * sc, h / 2 + (z - t.BOUNDS.cz) * sc];
  g.lineJoin = g.lineCap = 'round';
  g.beginPath(); for (let i = 0; i <= t.NS; i += 4){ const [x, y] = P(t.SX[i % t.NS], t.SZ[i % t.NS]); i ? g.lineTo(x, y) : g.moveTo(x, y); } g.closePath();
  g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 9; g.stroke(); g.strokeStyle = { pine:'#c9a272', canyon:'#e08a5a', stadium:'#9a7a5a', hollow:'#8a6a4a', coast:'#ecd9a8' }[def.theme]; g.lineWidth = 5; g.stroke();
  for (const f of t.FEATURES){ const i = Math.floor((f.lip || f.s0) / t.DS) % t.NS; const [x, y] = P(t.SX[i], t.SZ[i]); g.fillStyle = f.lip ? '#ffd23f' : '#f2e2c0'; g.beginPath(); g.arc(x, y, f.lip ? 3.5 : 2.5, 0, 7); g.fill(); }
  const [sx, sy] = P(t.SX[0], t.SZ[0]); g.fillStyle = '#fff'; g.fillRect(sx - 1.5, sy - 6, 3, 12);
}
function buildMenu(){
  const wrap = $('trackCards'); wrap.innerHTML = '';
  TRACKS.forEach((def, i) => {
    const b = document.createElement('button'); b.className = 'tcard'; b.id = 'tc' + i; b.dataset.id = def.id;
    b.innerHTML = `<canvas width="200" height="120"></canvas><div class="tname">${def.name}</div><div class="ttag">${def.tag}</div><div class="tmeta"></div>`;
    b.addEventListener('click', () => selectTrack(def.id));
    wrap.appendChild(b);
    drawThumb(def, b.querySelector('canvas'));
  });
}
function selectTrack(id){
  const lk = trackLock(loadProg(), id); if (lk){ toast('🔒 CAREER UNLOCK: ' + lk); return; }
  if (id === selTrack && trackDef && trackDef.id === id) return;
  selTrack = id; localStorage.setItem('tracks:track', id);
  showLoading(true);
  setTimeout(() => { loadTrack(id); startDemo(); refreshMenu(); showLoading(false); }, 30);
}
function showLoading(on){ $('loading').classList.toggle('hidden', !on); }
function refreshMenu(){
  const pr = loadProg(), cl = careerUI.label();
  $('careerBtn').innerHTML = `<span class="cbIco">🏁</span><span class="cbTxt"><b>${cl.big}</b><small>${cl.small}</small></span><span class="cbStars">${cl.stars}</span>`;
  $('champBtn').classList.toggle('locked', TRACKS.some(t => trackLock(pr, t.id)));
  $('diffBtn').textContent = 'RIVALS: ' + diff;
  { const on = BEAT && !BEAT.locked && selTrack === BEAT.track; $('ttBtn').textContent = on ? '🎯 BEAT ' + BEAT.n + ' · ' + fmt(BEAT.t) : '⏱ TIME TRIAL'; $('ttBtn').classList.toggle('primary', !!on); }
  $('garBtn').textContent = '🏍 GARAGE · ' + fmtCr(loadProg().cr);
  { const w = settings.weather || 'auto', ew = effWeather('race'); $('wxBtn').textContent = (ew === 'rain' ? '🌧 ' : '☀ ') + 'WEATHER: ' + w.toUpperCase() + (THEMES[trackDef.theme].indoor ? ' (INDOOR)' : w === 'auto' ? ' (' + ew.toUpperCase() + ')' : ''); }
  document.querySelectorAll('.tcard').forEach(b => {
    const def = trackById(b.dataset.id); b.classList.toggle('sel', b.dataset.id === selTrack);
    const lk = trackLock(pr, def.id); b.classList.toggle('locked', !!lk);
    if (lk){ b.querySelector('.tmeta').textContent = '🔒 ' + lk; return; }
    const best = parseFloat(localStorage.getItem(`tracks:best:v4:${def.id}`) || '0') || 0;
    const m = def.medals, med = best ? (best <= m.gold ? 'gold' : best <= m.silver ? 'silver' : best <= m.bronze ? 'bronze' : null) : null;
    b.querySelector('.tmeta').innerHTML = `${def.laps} LAPS · ${Math.round(trackThumbs[def.id].L)} M` + (best ? ` · <b>${fmt(best)}</b>` : '') + (med ? ` <i class="dot m-${med}"></i>` : '');
  });
  const m = trackDef.medals, got = bestTT ? medalFor(bestTT) : null, rank = { gold:3, silver:2, bronze:1 };
  $('menuMedals').innerHTML = `<span class="mlabel">TIME TRIAL</span>` + ['gold', 'silver', 'bronze'].map(k => `<span class="medal m-${k} ${got && rank[got] >= rank[k] ? 'got' : ''}"><i></i>${fmt(m[k])}</span>`).join('');
  const cw = DIFF_ORDER.filter(d => localStorage.getItem('tracks:champ:v4:' + d)).join(' · ');
  $('menuBest').textContent = 'RACE WINS ' + wins + (cw ? '  ·  CHAMPION: ' + cw : '');
}

/* ---------------- input wiring ---------------- */
function onKey(e, down){
  if (e.target && e.target.tagName === 'INPUT') return;   // typing initials
  const c = e.code;
  if (c === 'KeyA' || c === 'ArrowLeft') keys.left = down;
  else if (c === 'KeyD' || c === 'ArrowRight') keys.right = down;
  else if (c === 'KeyW' || c === 'ArrowUp') keys.up = down;
  else if (c === 'KeyS' || c === 'ArrowDown') keys.down = down;
  else if (c === 'Space' || c === 'KeyJ' || c === 'KeyK') keys.charge = down;
  else if (c === 'KeyE' || c === 'KeyL') keys.boost = down;
  else if (c === 'ShiftLeft' || c === 'ShiftRight' || c === 'KeyQ') keys.drift = down;
  if (!down) return;
  audioInit();
  const inRun = R.phase !== 'menu' && !R.demo;
  if (c === 'KeyR' && inRun && !R.paused) resetRun();
  if (c === 'Escape'){
    if (!$('garage').classList.contains('hidden')){ garage.close(); refreshMenu(); }
    else if (!$('career').classList.contains('hidden') && $('settings').classList.contains('hidden')) careerUI.close();
    else if (!$('topTimes').classList.contains('hidden')) $('topTimes').classList.add('hidden');
    else if (!$('howto').classList.contains('hidden')) closeHow();
    else if (!$('settings').classList.contains('hidden')) closeSettings();
    else if (R.paused) setPaused(false);
    else if (inRun) setPaused(true);
  }
  if (c === 'KeyP') setPaused(!R.paused);
  if (c === 'KeyM') toggleMute();
  if (c === 'KeyC' && inRun){ settings.cam = (settings.cam + 1) % 3; saveSettings(); camSnap = true; toast(['CHASE CAM', 'FAR CAM', 'HELMET CAM'][settings.cam]); }
  if ((c === 'Enter') && !e.repeat && document.activeElement === document.body){
    if (!$('career').classList.contains('hidden')) $('carGo').click();
    else if (R.demo && !$('menu').classList.contains('hidden')) $('careerBtn').click();
    else if (R.phase === 'done' && !$('summary').classList.contains('hidden')) ($('sumNext').classList.contains('hidden') ? $('sumRetry') : $('sumNext')).click();
  }
}
addEventListener('keydown', e => { if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code) && (e.target === document.body || e.target.tagName === 'BUTTON')) e.preventDefault(); onKey(e, true); });
addEventListener('keyup', e => onKey(e, false));
addEventListener('blur', () => { Object.keys(keys).forEach(k => keys[k] = false); if (R.phase === 'race' && !R.demo) setPaused(true); });
document.addEventListener('visibilitychange', () => { if (document.hidden && R.phase === 'race' && !R.demo) setPaused(true); });
addEventListener('resize', () => { if (isTouch && innerHeight > innerWidth * 1.15 && R.phase === 'race' && !R.demo && !R.paused) setPaused(true); });   // rotated to portrait mid-race
function holdZone(el, on, off, move){
  const ids = new Set();
  el.addEventListener('pointerdown', e => { e.preventDefault(); audioInit(); ids.add(e.pointerId); el.setPointerCapture?.(e.pointerId); on(e); el.classList.add('held'); }, { passive:false });
  if (move) el.addEventListener('pointermove', e => { if (ids.has(e.pointerId)) move(e); });
  const up = e => { if (!ids.has(e.pointerId)) return; ids.delete(e.pointerId); if (!ids.size){ off(); el.classList.remove('held'); } };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('lostpointercapture', up);
  el.addEventListener('contextmenu', e => e.preventDefault());
}
// floating analog stick: put your left thumb down anywhere on the left side and slide it sideways
const STEER_R = [80, 58, 42];   // drag radius for full lock, by sensitivity (low / medium / high)
const stick = { origin:null, base:$('stickBase'), knob:$('stickKnob'), zone:$('tzL') };
function stickR(){ return STEER_R[settings.steerSens ?? 1]; }
function applyStickR(){ stick.zone.style.setProperty('--r', stickR() + 'px'); }
applyStickR();
function stickMove(x, y){
  const R0 = stickR(), o = stick.origin, zr = stick.zone.getBoundingClientRect();
  let dx = x - o[0];
  if (Math.abs(dx) > R0 * 1.3){ o[0] = x - Math.sign(dx) * R0 * 1.3; dx = x - o[0]; }      // origin follows a thumb that wanders
  const raw = clamp(dx / R0, -1, 1), dz = 0.07;
  const m = Math.max(0, (Math.abs(raw) - dz) / (1 - dz));
  touchSteer = Math.sign(raw) * Math.pow(m, 1.25);                                       // fine control near centre, full lock at the edge
  stick.base.style.left = (o[0] - zr.left) + 'px'; stick.base.style.top = (o[1] - zr.top) + 'px';
  stick.knob.style.left = (o[0] - zr.left + clamp(dx, -R0, R0)) + 'px'; stick.knob.style.top = (o[1] - zr.top) + 'px';
}
holdZone(stick.zone, e => { stick.origin = [e.clientX, e.clientY]; touchActive = true; stickMove(e.clientX, e.clientY); },
  () => { touchActive = false; touchSteer = 0; stick.origin = null; for (const el of [stick.base, stick.knob]){ el.style.left = ''; el.style.top = ''; } },
  e => { if (stick.origin) stickMove(e.clientX, e.clientY); });
holdZone($('slideBtn'), () => keys.drift = true, () => keys.drift = false);
holdZone($('boostBtn'), () => keys.boost = true, () => keys.boost = false);
let padStart = null;
holdZone($('pad'), e => { keys.charge = true; padStart = [e.clientX, e.clientY]; padDir = 'n'; }, () => { keys.charge = false; padDir = 'n'; padStart = null; }, e => {
  if (!padStart) return; const dx = e.clientX - padStart[0], dy = e.clientY - padStart[1];
  if (Math.hypot(dx, dy) > 18) padDir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'r' : 'l') : (dy > 0 ? 'd' : 'u');
});
const on = (id, fn) => $(id).addEventListener('click', fn);
const careerUI = createCareer({ $, onRide:rideEvent, thumb:drawThumb });
on('careerBtn', () => { audioInit(); careerUI.open(); });
on('carClose', () => careerUI.close());
on('startBtn', () => { audioInit(); champ = null; resetRun('race'); });
on('champBtn', () => { audioInit(); if (TRACKS.some(t => trackLock(loadProg(), t.id))) return toast('🔒 OPEN ALL 5 TRACKS IN CAREER FIRST'); startChamp(); });
on('ttBtn', () => { audioInit(); champ = null; resetRun('tt'); });
on('fsBtn', () => { audioInit(); champ = null; resetRun('fs'); });
on('wxBtn', () => { settings.weather = WX[(WX.indexOf(settings.weather || 'auto') + 1) % 3]; saveSettings(); const ew = effWeather('race'); if (ew !== builtWeather){ showLoading(true); setTimeout(() => { loadTrack(trackDef.id, ew); startDemo(); refreshMenu(); showLoading(false); }, 30); } else refreshMenu(); });
on('diffBtn', () => { diff = DIFF_ORDER[(DIFF_ORDER.indexOf(diff) + 1) % 3]; localStorage.setItem('tracks:diff', diff); refreshMenu(); });
on('howBtn', () => openHow());
on('boardBtn', () => openTopTimes(selTrack));
const garage = createGarage({ $, base:RIDER_CFG[0], buildRacerModel, poseModel, env:() => scene.environment, onEquip:p => applyLook(p), sfx:n => sfx[n] && sfx[n]() });
on('garBtn', () => { audioInit(); garage.open(); });
on('garClose', () => { garage.close(); refreshMenu(); });
on('boardClose', () => $('topTimes').classList.add('hidden'));
on('sumPost', submitRun);
$('sumInits').addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); submitRun(); } });
$('sumInits').addEventListener('input', e => { e.target.value = cleanInits(e.target.value); });
on('setBtn', () => openSettings());
on('sumRetry', () => { audioInit(); if (R.mode === 'champ' && champ && champ.round >= TRACKS.length - 1) startChamp(); else resetRun(); });
on('sumNext', () => { audioInit(); if (career) return quit(); champ.round++; showLoading(true); setTimeout(() => { loadTrack(TRACKS[champ.round].id); showLoading(false); resetRun('champ'); }, 30); });
on('sumMenu', quit);
on('resumeBtn', () => setPaused(false));
on('pauseRestart', () => resetRun());
on('pauseHow', () => openHow());
on('pauseSet', () => openSettings());
on('pauseMenu', quit);
on('pauseBtn', () => setPaused(true));
on('muteBtn', toggleMute);
on('camBtn', () => { settings.cam = (settings.cam + 1) % 3; saveSettings(); camSnap = true; toast(['CHASE CAM', 'FAR CAM', 'HELMET CAM'][settings.cam]); });
on('howClose', closeHow);
on('setClose', closeSettings);
on('sumShare', async () => {
  const t = player.st ? player.st.finishT : 0, pos = R.mode !== 'tt' ? standings().findIndex(x => x.r.isPlayer) + 1 : 0;
  const text = R.mode === 'fs' ? `I scored ${((player.st && player.st.fsScore) || 0).toLocaleString('en-US')} points in a TRACK MX freestyle session at ${trackDef.name} on DSDA Arcade 🤸` : R.mode !== 'tt' ? `I finished ${ord(pos)} vs ${diff} rivals at ${trackDef.name} in TRACK MX (${fmt(t)}) on DSDA Arcade 🏁` : `I ran ${trackDef.name} in ${fmt(t)}${medalFor(t) ? ' (' + medalFor(t) + ')' : ''} in TRACK MX on DSDA Arcade — beat that 🏍️`;
  try { if (navigator.share) await navigator.share({ title:'TRACK MX — DSDA Arcade', text, url:location.href }); else { await navigator.clipboard.writeText(text + ' ' + location.href); toast('Copied ✓'); } }
  catch (e){ if (e && e.name !== 'AbortError') toast(text); }
});
/* online top times (Time Trial) */
let postRun = null, ttReq = 0, ttKind = 'tt';
// logged-in arcade member: the shared arcade-account.js attaches the session to board posts,
// so the Worker files the score under the account handle — no initials needed.
// what we've already got onto the online board, per board (so an old local best can still be posted once)
const postedKey = (kind, id) => 'tracks:posted:v1:' + kind + ':' + id;
const wasPosted = (kind, id, v) => { const p = parseFloat(localStorage.getItem(postedKey(kind, id)) || '0'); return p && (kind === 'fs' ? p >= v : p <= v + 0.005); };
const markPosted = (kind, id, v) => { try { localStorage.setItem(postedKey(kind, id), String(v)); } catch (e){} };
const memberHandle = () => { try { return (window.DSDA && DSDA.member && DSDA.member()) || ''; } catch (e){ return ''; } };
const isMe = (x, inits) => { const h = memberHandle(); return h ? !!x.h && x.h.toLowerCase() === h.toLowerCase() : x.n === inits; };
function showSave(label){
  const h = memberHandle();
  $('sumSaveMsg').textContent = ''; $('sumPost').disabled = false; $('sumPost').textContent = label;
  $('sumInits').style.display = $('sumPost').style.display = h ? 'none' : '';
  $('sumSave').querySelector('.slbl').textContent = h ? 'ONLINE BOARD · ' + h + ' ◆' : 'POST TO THE ONLINE BOARD';
  if (!h) $('sumInits').value = getInits();
  $('sumSave').classList.remove('hidden');
  if (h) submitRun();   // members post automatically
}
async function submitRun(){
  if (!postRun || $('sumPost').disabled) return;
  const h = memberHandle();
  const inits = h ? DSDA.memberInits() : cleanInits($('sumInits').value);
  if (!inits){ $('sumSaveMsg').textContent = 'ENTER YOUR INITIALS (UP TO 3)'; $('sumInits').focus(); return; }
  if (!h) setInits(inits);
  $('sumPost').disabled = true; $('sumSaveMsg').textContent = h ? 'POSTING AS ' + h + ' ◆…' : 'POSTING…';
  const run = postRun, meta = run.assist ? { as:1 } : {};
  const res = run.kind === 'fs' ? await postScore(run.track, 'fs', inits, run.score, meta) : await postTime(run.track, inits, run.t, meta);
  if (res === 'ok' || res === 'deduped'){
    markPosted(run.kind, run.track, run.kind === 'fs' ? run.score : run.t);
    const top = await fetchBoard(run.track, run.kind), mine = run.kind === 'fs' ? (top ? top.findIndex(x => isMe(x, inits) && x.s === run.score) + 1 : 0) : toRank(top, inits, run.t);
    $('sumSaveMsg').textContent = res === 'deduped' ? 'YOUR BEST ONLINE ' + (run.kind === 'fs' ? 'SCORE' : 'TIME') + ' STILL STANDS' : (h ? 'POSTED AS ' + h + ' ◆' : 'POSTED ✓') + (mine ? '  ·  #' + mine + ' ONLINE' : '');
    postRun = null;
  } else {
    $('sumSaveMsg').textContent = { closed:'ONLINE BOARDS OPEN SOON — YOUR BEST IS SAVED ON THIS DEVICE', rate:'TOO MANY POSTS — TRY AGAIN LATER', offline:'BOARD UNREACHABLE — TRY AGAIN' }[res] || ('BOARD ERROR (' + res + ')');
    $('sumPost').disabled = res === 'closed';
    if (h && res !== 'closed') $('sumPost').style.display = '';   // let a member retry by hand
  }
}
function toRank(top, inits, t){
  if (!top) return 0;
  const i = top.findIndex(x => isMe(x, inits) && Math.abs(fromPoints(x.s) - t) < 0.005);
  return i >= 0 ? i + 1 : 0;
}
async function openTopTimes(id, kind = ttKind){
  ttKind = kind;
  $('topTimes').classList.remove('hidden');
  $('ttKicker').textContent = kind === 'fs' ? 'TOP SCORES · FREESTYLE' : 'TOP TIMES · TIME TRIAL';
  $('boardTabs').innerHTML = ['tt', 'fs'].map(k => `<button class="btn chip kind ${k === kind ? 'sel' : ''}" data-k="${k}">${k === 'fs' ? '🤸 FREESTYLE' : '⏱ TIME TRIAL'}</button>`).join('') + '<br>' + TRACKS.map(d => `<button class="btn chip ${d.id === id ? 'sel' : ''}" data-id="${d.id}">${d.name}</button>`).join('');
  for (const b of $('boardTabs').querySelectorAll('button')) b.addEventListener('click', () => b.dataset.k ? openTopTimes(id, b.dataset.k) : openTopTimes(b.dataset.id, kind));
  const def = trackById(id), mineLocal = parseFloat(localStorage.getItem(`tracks:best:v4:${id}`) || '0') || 0;
  $('boardTable').innerHTML = '<tr><td colspan="3" style="text-align:center;color:#9fb4d0">LOADING…</td></tr>';
  $('boardNote').textContent = '';
  const req = ++ttReq, top = await fetchBoard(id, kind);
  if (req !== ttReq) return;
  const me = getInits(), medal = t => { const m = def.medals; return t <= m.gold ? 'gold' : t <= m.silver ? 'silver' : t <= m.bronze ? 'bronze' : ''; };
  if (!top) $('boardTable').innerHTML = '<tr><td colspan="3" style="text-align:center;color:#9fb4d0">ONLINE BOARD UNREACHABLE</td></tr>';
  else if (!top.length) $('boardTable').innerHTML = `<tr><td colspan="3" style="text-align:center;color:#9fb4d0">NO ${kind === 'fs' ? 'SCORES' : 'TIMES'} YET — SET THE FIRST ONE IN ${kind === 'fs' ? 'FREESTYLE' : 'TIME TRIAL'}</td></tr>`;
  else $('boardTable').innerHTML = top.slice(0, 10).map((x, i) => {
    if (kind === 'fs') return `<tr class="${isMe(x, me) ? 'me' : ''}"><td>${ord(i + 1)}</td><td>${x.h ? x.h.replace(/[<>&"]/g, '') + ' ◆' : x.n.replace(/[^A-Z0-9?]/g, '')}</td><td>${/"as":1/.test(x.meta || '') ? '<span class="as">ASSIST · </span>' : ''}${(+x.s).toLocaleString('en-US')} PTS</td></tr>`;
    const t = fromPoints(x.s), m = medal(t), as = /"as":1/.test(x.meta || '');
    return `<tr class="${isMe(x, me) ? 'me' : ''}"><td>${ord(i + 1)}</td><td>${x.h ? x.h.replace(/[<>&"]/g, '') + ' ◆' : x.n.replace(/[^A-Z0-9?]/g, '')}${m ? ` <i class="dot m-${m}"></i>` : ''}</td><td>${as ? '<span class="as" title="riding assist on">ASSIST · </span>' : ''}${fmt(t)}</td></tr>`;
  }).join('');
  $('boardNote').textContent = kind === 'fs' ? (bestFS(id) ? 'YOUR BEST ON THIS DEVICE: ' + bestFS(id).toLocaleString('en-US') + ' PTS  ·  ' : '') + 'BEAT YOUR BEST IN A 2-MINUTE FREESTYLE SESSION TO POST IT'
    : (mineLocal ? 'YOUR BEST ON THIS DEVICE: ' + fmt(mineLocal) + '  ·  ' : '') + 'SET A PERSONAL BEST IN TIME TRIAL TO POST IT';
}
function goFull(){
  if (!isTouch || settings.fullscreen === false || document.fullscreenElement) return;
  const el = document.documentElement, req = el.requestFullscreen || el.webkitRequestFullscreen;
  if (!req) return;
  try { const p = req.call(el, { navigationUI:'hide' }); if (p && p.then) p.then(() => { try { screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape').catch(() => {}); } catch (e){} }).catch(() => {}); } catch (e){}
}
function startChamp(){
  champ = { round:0, points:{}, results:[] };
  showLoading(true);
  setTimeout(() => { loadTrack(TRACKS[0].id); showLoading(false); resetRun('champ'); }, 30);
}
function toast(msg){ const el = $('toast'); el.textContent = msg; el.style.opacity = '1'; clearTimeout(toast._t); toast._t = setTimeout(() => el.style.opacity = '0', 1800); }

/* how to play + settings */
let howFrom = null;
function openHow(){
  howFrom = !$('pause').classList.contains('hidden') ? 'pause' : 'menu';
  $('howto').classList.remove('hidden');
  fillHow();
}
function closeHow(){ $('howto').classList.add('hidden'); }
let howFilled = false;
function fillHow(){
  const K = (k) => `<kbd>${lbl(k)}</kbd>`;
  $('howControls').innerHTML = (isTouch && !gamepadSeen) ? `
    <li><b>Steer:</b> put your left thumb down anywhere on the left side and <b>slide it left/right</b>: a little = a gentle turn, further = full lock. Sensitivity is in Settings.</li>
    <li><b>Pop:</b> hold the yellow <b>POP</b> pad on the run-up, let go at the lip.</li>
    <li><b>Tricks:</b> in the air, hold the pad again and <b>swipe</b> ↑ ↓ ← → (or don't swipe for a no-hander). Let go before you land.</li>
    <li><b>Boost:</b> hold the blue <b>BOOST</b> button. Landing lean is automatic on touch.</li>
    <li><b>Power slide:</b> hold the orange <b>SLIDE</b> button while you steer into a corner; let go on the exit for speed + boost. (Auto-slide is in Settings.)</li>
    <li><b>Career:</b> ride events, earn up to 3 stars in each, and beat the rival at the end of the circuit. Stars also open tracks in free play.</li>
    <li><b>Racing:</b> tuck in right behind a rider to <b>draft</b> (less wind = more speed), then pull out and take the inside of the corner to pass. Rivals block, bump and make mistakes: KANE races dirty, ORTIZ goes big on tricks, HALE is smooth.</li>
    <li><b>Phone extras:</b> Settings → <b>STEER WITH: TILT</b> to steer by tilting the phone like a wheel (it recentres every start; the thumb stick still overrides). Vibration, fullscreen and a 30 fps battery saver live there too.</li>
    <li><b>Backflip:</b> on a big jump, tap the orange <b>SLIDE</b> button in the air and the bike rotates; it has to come all the way round before you land.</li>
    <li><b>Style:</b> chain different tricks in one jump, let go right before touchdown (<b>CLUTCH ×1.25</b>) and stick a <b>PERFECT</b> landing (×1.5). Repeating your last trick pays less. <b>FREESTYLE</b> mode = 2 minutes, score as much as you can.</li>` : `
    <li><b>Steer:</b> ${gamepadSeen ? 'left stick' : 'A / D or ← / →'} &nbsp; <b>Brake:</b> ${K('brake')} &nbsp; <b>Boost:</b> hold ${K('boost')}</li>
    <li><b>Pop:</b> hold ${K('pop')} on the run-up, <b>let go at the lip</b> (watch the bar at the bottom).</li>
    <li><b>Tricks:</b> in the air press ${K('pop')} again and hold it with a direction. <b>Let go before you land.</b></li>
    <li><b>Lean:</b> in the air (without ${K('pop')}) ${gamepadSeen ? 'stick ↑ / ↓' : 'W/↑ leans forward, S/↓ leans back'}: match the slope you land on.</li>
    <li><b>Power slide:</b> hold ${K('drift')} while turning: the rear steps out and you carve tighter. Let go out of the turn for a speed kick + boost (longer slide = bigger kick).</li>
    <li><b>Career:</b> ride events, earn up to 3 stars in each, and beat the rival at the end of the circuit. Stars also open tracks in free play.</li>
    <li><b>Racing:</b> tuck in right behind a rider to <b>draft</b> (less wind = more speed), then pull out and take the inside of the corner to pass. Rivals block, bump and make mistakes: KANE races dirty, ORTIZ goes big on tricks, HALE is smooth.</li>
    <li><b>Backflip:</b> on a big jump, tap ${K('drift')} in the air and the bike rotates; it has to come all the way round before you land.</li>
    <li><b>Style:</b> chain different tricks in one jump, let go right before touchdown (<b>CLUTCH ×1.25</b>) and stick a <b>PERFECT</b> landing (×1.5). Repeating your last trick pays less. <b>FREESTYLE</b> mode = 2 minutes, score as much as you can.</li>
    <li><b>Camera:</b> ${gamepadSeen ? 'Ⓨ' : 'C'} &nbsp; <b>Pause:</b> ${gamepadSeen ? 'START' : 'P / Esc'} &nbsp; <b>Restart:</b> R &nbsp; <b>Sound:</b> M</li>`;
  if (howFilled) return; howFilled = true;
  const list = [['n', 'NO DIRECTION'], ['u', 'UP'], ['d', 'DOWN'], ['l', 'LEFT / RIGHT']];
  $('trickCards').innerHTML = list.map(([k, dir]) => `<div class="trick"><img id="ti_${k}" alt=""><div class="tn">${TRICKS[k].name}</div><div class="td">${dir}</div><div class="tp">${TRICKS[k].pts}+ PTS/S</div></div>`).join('');
  setTimeout(renderTrickThumbs, 20);
}
function renderTrickThumbs(){
  let r2;
  try { r2 = new THREE.WebGLRenderer({ antialias:true, alpha:true, preserveDrawingBuffer:true }); } catch (e){ return; }
  r2.setSize(240, 180); r2.setPixelRatio(1); r2.outputColorSpace = THREE.SRGBColorSpace; r2.toneMapping = THREE.ACESFilmicToneMapping;
  const sc = new THREE.Scene(); sc.environment = scene.environment;
  sc.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.2)); const dl = new THREE.DirectionalLight(0xffffff, 2.2); dl.position.set(3, 5, 4); sc.add(dl);
  const m = buildRacerModel(racers[0].cfg, false); sc.add(m);
  const cam = new THREE.PerspectiveCamera(34, 240 / 180, 0.1, 50);
  for (const k of ['n', 'u', 'd', 'l']){
    poseModel(m, { trick:k, ext:1, stand:1, wheel:0.4 });
    m.rotation.set(-0.12, 0, 0);
    cam.position.set(k === 'l' ? 3.2 : 3.6, 1.9, k === 'u' ? -1.6 : 1.4); cam.lookAt(0, 1.05, -0.1);
    r2.render(sc, cam);
    const img = $('ti_' + k); if (img) img.src = r2.domElement.toDataURL('image/png');
  }
  r2.dispose(); r2.forceContextLoss();
}
function openSettings(){ $('settings').classList.remove('hidden'); syncSettings(); }
function closeSettings(){ $('settings').classList.add('hidden'); }
function syncSettings(){
  $('setHints').textContent = 'COACH HINTS: ' + (settings.hints ? 'ON' : 'OFF');
  $('setAssist').textContent = 'RIDING ASSIST: ' + (settings.assist ? 'ON' : 'OFF');
  $('setCam').textContent = 'CAMERA: ' + ['CHASE', 'FAR', 'HELMET'][settings.cam];
  $('setShake').textContent = 'SCREEN SHAKE: ' + (settings.shake ? 'ON' : 'OFF');
  $('setSound').textContent = 'SOUND: ' + (muted ? 'OFF' : 'ON');
  $('setMud').textContent = 'GOGGLE MUD: ' + (settings.lensMud !== false ? 'ON' : 'OFF');
  $('setDrift').textContent = 'TOUCH AUTO-SLIDE: ' + (settings.autoDrift === true ? 'ON' : 'OFF');
  $('setSteer').textContent = (settings.steerMode === 'tilt' ? 'TILT' : 'TOUCH') + ' STEERING: ' + ['LOW', 'MEDIUM', 'HIGH'][settings.steerSens ?? 1];
  $('setTilt').textContent = 'STEER WITH: ' + (settings.steerMode === 'tilt' ? 'TILT (STICK OVERRIDES)' : 'THUMB STICK');
  $('setHaptics').textContent = 'VIBRATION: ' + (settings.haptics !== false ? 'ON' : 'OFF');
  $('setSaver').textContent = 'BATTERY SAVER (30 FPS): ' + (settings.saver ? 'ON' : 'OFF');
  $('setFull').textContent = 'FULLSCREEN RACES: ' + (settings.fullscreen !== false ? 'ON' : 'OFF');
  for (const id of ['setTilt', 'setHaptics', 'setFull', 'setDrift']) $(id).classList.toggle('hidden', !isTouch);
}
on('setHints', () => { settings.hints = !settings.hints; saveSettings(); syncSettings(); });
on('setAssist', () => { settings.assist = !settings.assist; saveSettings(); syncSettings(); });
on('setCam', () => { settings.cam = (settings.cam + 1) % 3; saveSettings(); syncSettings(); camSnap = true; });
on('setShake', () => { settings.shake = !settings.shake; saveSettings(); syncSettings(); });
on('setSound', () => { toggleMute(); syncSettings(); });
on('setMud', () => { settings.lensMud = settings.lensMud === false; saveSettings(); syncSettings(); if (!settings.lensMud) lensClear(); });
on('setDrift', () => { settings.autoDrift = settings.autoDrift !== true; saveSettings(); syncSettings(); });
on('setTilt', async () => { if (settings.steerMode !== 'tilt'){ if (!(await askTilt())) return; settings.steerMode = 'tilt'; tiltRecentre(); } else settings.steerMode = 'stick'; saveSettings(); syncSettings(); updateTouchHint(); });
on('setHaptics', () => { settings.haptics = settings.haptics === false; saveSettings(); syncSettings(); if (settings.haptics) try { navigator.vibrate && navigator.vibrate(25); } catch (e){} });
on('setSaver', () => { settings.saver = !settings.saver; saveSettings(); syncSettings(); });
on('setFull', () => { settings.fullscreen = settings.fullscreen === false; saveSettings(); syncSettings(); });
function updateTouchHint(){ const h = document.querySelector('.tzHint'); if (h) h.textContent = settings.steerMode === 'tilt' ? '◀ TILT TO STEER ▶' : '◀ DRAG TO STEER ▶'; }
updateTouchHint();
on('setSteer', () => { settings.steerSens = ((settings.steerSens ?? 1) + 1) % 3; saveSettings(); syncSettings(); applyStickR(); });

/* ---------------- audio (see audio.js) ---------------- */
const AU = createAudio();
const sfx = AU.sfx;
const finale = createFinale({ $, sfx, low:LOWFX });
let muted = localStorage.getItem('tracks:mute') === '1', eng = null, aiEngs = [];
AU.setMuted(muted);
function audioInit(){
  AU.init(); AU.setMuted(muted); AU.setVenue(trackDef.theme);
  if (AU.ready && !eng){ eng = AU.makeEngine(0.55); aiEngs = racers.filter(r => !r.isPlayer).map((r, i) => AU.makeEngine(0.4, [0.95, 1.04, 0.99][i % 3])); }
  $('muteBtn').textContent = muted ? '🔇' : '🔊';
}
function toggleMute(){ muted = !muted; localStorage.setItem('tracks:mute', muted ? '1' : '0'); AU.setMuted(muted); $('muteBtn').textContent = muted ? '🔇' : '🔊'; }
// throttle the rider is (audibly) holding
function throttleOf(s, inp){
  if (s.phase === 'crash') return 0;
  if (s.air) return s.trick ? 0.15 : (s.airT < 0.25 ? 1 : (Math.sin(s.airT * 13) > -0.2 ? 0.9 : 0.1));   // pinned off the lip, then braaap blips
  if (inp && inp.brake) return 0;
  if (s.boosting || s.drifting) return 1;
  return clamp(0.35 + (s.accel || 0) * 0.12 + (s.slide || 0) * 0.5, 0.15, 1);
}
const audPrev = new Map();
const camRight = new THREE.Vector3();
let lastPInp = null;
function audioFrame(dt){
  if (!AU.ready || !eng) return;
  const s = player.st;
  const live = s && (R.phase === 'race' || R.phase === 'count') && !R.paused && !R.demo;
  AU.beds({ riding:live, air:s && s.air, v:s ? s.v : 0, grass:s && Math.abs(s.d) > T.HW, slide:s ? s.slide : 0, accel:s ? Math.max(0, s.accel || 0) : 0, boost:s && s.boosting, drift:s && s.drifting, dt });
  if (!live){ AU.silence(eng); aiEngs.forEach(e => AU.silence(e)); return; }
  if (R.phase === 'count'){
    // neutral: free revs, holding POP holds it on the limiter
    const blip = Math.sin(performance.now() * 0.004) > 0.6 ? 0.8 : 0.05;
    AU.driveEngine(eng, { v:0, air:true, throttle:s.chargeHeld ? 1 : blip, boost:false, crashed:false }, dt, null);
  } else {
    AU.driveEngine(eng, { v:s.v, air:s.air, throttle:throttleOf(s, lastPInp), boost:s.boosting, slide:s.drifting, crashed:s.phase === 'crash' }, dt, null);
  }
  camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
  const rivals = racers.filter(r => !r.isPlayer);
  rivals.forEach((r, i) => {
    const e = aiEngs[i]; if (!e) return;
    if (!r.mesh.visible || !r.st){ AU.silence(e); return; }
    const rs = r.st;
    tmpV.copy(r.mesh.position).sub(camera.position);
    const dist = tmpV.length(), pan = tmpV.dot(camRight) / Math.max(1, dist);
    const prev = audPrev.get(r); audPrev.set(r, dist);
    const vRel = prev != null && dt > 0 ? clamp(-(dist - prev) / dt, -40, 40) : 0;
    const st = R.phase === 'count' ? { v:0, air:true, throttle:Math.sin(performance.now() * 0.003 + i * 2) > 0.5 ? 0.8 : 0.05, boost:false, crashed:false }
                                   : { v:rs.v, air:rs.air, throttle:throttleOf(rs, null), boost:rs.boosting, slide:rs.drifting, crashed:rs.phase === 'crash' };
    AU.driveEngine(e, st, dt, { pan, dist, vRel });
  });
}

/* ---------------- view ---------------- */
const tmpV = new THREE.Vector3();
function placeRacer(r, dt){
  const s = r.st, M = r.mesh, u = M.userData;
  const sp = T.wrap(s.sTot), fr = T.frameAt(sp);
  M.position.set(fr.x + fr.rx * s.d, s.y, fr.z + fr.rz * s.d);
  const cp = Math.cos(s.psi), sn = Math.sin(s.psi);
  const hx = fr.tx * cp + fr.rx * sn, hz = fr.tz * cp + fr.rz * sn;
  // drift: nose tucks into the turn while the rear steps out
  const pv = s.psi + s.driftVis, hvx = fr.tx * Math.cos(pv) + fr.rx * Math.sin(pv), hvz = fr.tz * Math.cos(pv) + fr.rz * Math.sin(pv);
  const yaw = Math.atan2(hvx, hvz) - Math.sign(s.omega || 0) * s.slide * 0.35;
  const k = T.samp(T.K, sp), tb = Math.abs(s.d) <= T.HW ? T.samp(T.BANK, sp) : 0;
  const roll = s.air ? s.steerS * 0.12 : (Math.atan(s.v * (s.omega || 0) / G) * 0.85 + Math.atan(tb) * 0.25 + s.driftVis * 0.35);
  M.rotation.order = 'YXZ';
  M.rotation.y = yaw;
  M.rotation.x = lerp(M.rotation.x, -s.pitch, 1 - Math.exp(-dt * (s.air ? 30 : 18)));
  M.rotation.z = lerp(M.rotation.z, clamp(roll, -0.95, 0.95), 1 - Math.exp(-dt * 10));
  s.wheel += (s.air ? s.v * 0.7 : s.v) * dt / 0.41;
  const cornering = !s.air && (s.drifting || (Math.abs((s.omega || 0) * s.v) > 5.5 && Math.abs(s.d) <= T.HW));
  s.standS = lerp(s.standS, cornering ? 0 : 1, 1 - Math.exp(-dt * 5));
  s.cornerS = lerp(s.cornerS, cornering ? (s.drifting ? s.driftSide : clamp((s.omega || 0) * s.v / 10, -1, 1)) : 0, 1 - Math.exp(-dt * 6));
  if (s.phase === 'crash'){ crashPose(M, s.crashT, s.crashSide); M.rotation.x = 0; M.rotation.z = 0; }
  else poseModel(M, { trick:s.cele ? 'w' : s.trick, ext:s.cele || s.ext, susp:Math.max(-0.5, s.susp), wheel:s.wheel, stand:s.standS, corner:s.cornerS, crouch:s.charge * 0.9 + (s.air && !s.trick ? 0.1 : 0), roll:-roll, steer:s.steerS });
  M.visible = !(s.blinkT > 0 && Math.floor(s.blinkT * 12) % 2) && (r.isPlayer || R.demo || M.position.distanceTo(camera.position) > 3.2 || camOverride);
  if (r.isPlayer) u.rider.visible = !(settings.cam === 2 && !R.demo && R.phase !== 'menu' && R.phase !== 'done');
  if (u.flame){ u.flame.visible = s.boosting; if (s.boosting){ const f = 0.4 + Math.random() * 0.35; u.flame.scale.set(f, f, f); } }
  if (r.tag){
    const show = !solo() && !R.demo && (R.phase === 'race' || R.phase === 'count' || R.phase === 'done');
    const dist = M.position.distanceTo(camera.position);
    r.tag.visible = show && dist > 6 && dist < 90;
    r.tag.position.set(M.position.x, M.position.y + 2.2, M.position.z);
    r.tag.material.opacity = clamp((dist - 6) / 6, 0, 1) * clamp((90 - dist) / 20, 0, 1);
  }
  if (botFn || dt <= 0) return;
  // ruts + roost + slide spray
  if (!s.air && s.phase === 'ride' && s.v > 3){
    s.rutAcc += s.v * dt;
    if (s.rutAcc > 0.95 && (!LOWFX || r.isPlayer)){
      s.rutAcc = 0;
      const rx = M.position.x - hx * 0.74, rz = M.position.z - hz * 0.74;
      W.addRut(rx, T.groundY(s.sTot - 0.74, s.d), rz, yaw, s.pitch, Math.abs(s.d) <= T.HW ? Math.atan(-tb) : 0);
    }
    s.dustAcc += s.v * dt * (LOWFX ? 0.45 : 0.9) * (Math.abs(s.d) > T.HW ? 0.4 : 1) * (1 + s.slide * 2 + (s.boosting ? 0.6 : 0));
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    while (s.dustAcc > 1){
      s.dustAcc -= 1;
      const side = -Math.sign(s.omega || 0) * (Math.abs(s.omega || 0) * s.v * 0.08 + s.slide * 3);
      dust.emit(M.position.x - fx * 0.8 + (Math.random() - 0.5) * 0.4, M.position.y + 0.15, M.position.z - fz * 0.8 + (Math.random() - 0.5) * 0.4,
        -fx * s.v * 0.18 + fr.rx * side + (Math.random() - 0.5) * 1.5, 0.8 + Math.random() * 1.8, -fz * s.v * 0.18 + fr.rz * side + (Math.random() - 0.5) * 1.5,
        0.35 + Math.random() * 0.35, 0.6 + Math.random() * 0.7);
    }
    if ((s.accel > 3 || s.slide > 0.1) && Math.random() < (LOWFX ? 0.3 : 0.7)){
      const kick = 3 + s.v * 0.2;
      dust.emit(M.position.x - fx * 0.9, M.position.y + 0.25, M.position.z - fz * 0.9, -fx * kick + (Math.random() - 0.5) * 2, 2.5 + Math.random() * 3, -fz * kick + (Math.random() - 0.5) * 2, 0.08 + Math.random() * 0.07, 0.7, 0.3, 0.2, 0.12, 14, 0.4, 0);
    }
    if (s.boosting && Math.random() < 0.7){ const p = u.exhaustTip.getWorldPosition(tmpV); glow.emit(p.x, p.y, p.z, -fx * 3, 0.5, -fz * 3, 0.3, 0.3, 0.3, 0.7, 1.0, 0, 3, 1); }
    // roost: clods off the rear tyre (heavier on the gas, huge in a slide, fanned to the outside)
    const camD = M.position.distanceTo(camera.position);
    const roost = (Math.max(0, s.accel) * 2.2 + (s.drifting ? 80 : 0) + (s.boosting ? 20 : 0) + s.slide * 40 + s.v * 0.8) * (W.wet ? 1.6 : 1);
    if (camD < 75){
      s.mudAcc = (s.mudAcc || 0) + roost * dt * (LOWFX ? 0.45 : 1) * (camD > 40 ? 0.5 : 1);
      const rxp = M.position.x - fx * 0.78, rzp = M.position.z - fz * 0.78, gy = T.groundY(s.sTot - 0.78, s.d);
      const out = s.drifting ? -s.driftSide : -Math.sign(s.omega || 0) * clamp(Math.abs(s.omega || 0) * s.v / 12, 0, 1);
      while (s.mudAcc > 1){
        s.mudAcc -= 1;
        const back = 2 + Math.random() * 4 + (s.drifting ? 2 : 0), up = 2.2 + Math.random() * 3.5, side = out * (s.drifting ? 3 + Math.random() * 5 : Math.random() * 2) + (Math.random() - 0.5) * 2.2;
        mud.emit(rxp + (Math.random() - 0.5) * 0.25, gy + 0.12, rzp + (Math.random() - 0.5) * 0.25,
          -fx * back + fr.rx * side, up, -fz * back + fr.rz * side, 0.05 + Math.random() * (s.drifting ? 0.13 : 0.09), gy);
      }
      if (s.drifting && Math.random() < 0.9){
        dust.emit(rxp, gy + 0.2, rzp, fr.rx * out * 4 - fx * 2 + (Math.random() - 0.5) * 2, 1 + Math.random() * 2, fr.rz * out * 4 - fz * 2 + (Math.random() - 0.5) * 2, 0.5 + Math.random() * 0.5, 0.8 + Math.random() * 0.6);
      }
    }
    // riding in their roost: mud on your goggles
    if (!r.isPlayer && live(player) && R.phase === 'race' && player.st.phase === 'ride' && !player.st.air){
      const gap = s.sTot - player.st.sTot;
      if (gap > 2 && gap < 11 && Math.abs(s.d - player.st.d) < 1.8 && Math.random() < dt * (roost / 22) * (1 - gap / 13)) lensSplat(0.6 + Math.random() * 0.6);
    }
  }
}

const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let camSnap = true, lastCount = 4, lastPos = 0, camOverride = null, lastOrder = null;
function tvCam(dt){
  // menu demo: trackside TV cameras that pick up a rider and follow them past
  const tr = racers[demo.target], s = tr.st, M = tr.mesh;
  if (!demo.cam || s.sTot - demo.cam.s > 14 || demo.camT > 9){
    demo.target = (demo.target + 1 + Math.floor(Math.random() * 3)) % 4;
    const t2 = racers[demo.target].st, ahead = 22 + Math.random() * 16, cs = t2.sTot + ahead, side = Math.random() < 0.5 ? -1 : 1;
    const fr = T.frameAt(cs), i = Math.floor(T.wrap(cs) / T.DS), d = side * (T.HW + T.SKIRT[i] + 3 + Math.random() * 3);
    demo.cam = { s:cs, x:fr.x + fr.rx * d, z:fr.z + fr.rz * d, y:T.groundY(cs, d) + 1.6 + Math.random() * 2.5 };
    demo.camT = 0; camSnap = true;
    return tvCam(dt);
  }
  demo.camT += dt;
  const target = racers[demo.target].mesh.position;
  return [tmpV.set(demo.cam.x, Math.max(demo.cam.y, T.terrainY(demo.cam.x, demo.cam.z) + 1.2), demo.cam.z).clone(), target.clone().add(new THREE.Vector3(0, 1.0, 0))];
}
function updateCamera(dt){
  let tp, tl, snapRate = 7, lookRate = 10;
  const s = player.st;
  if (R.demo || R.phase === 'menu'){
    [tp, tl] = tvCam(dt); snapRate = 20; lookRate = 6;
  } else if (R.phase === 'done' && fin && !fin.shown){
    // the hero shot: low and ahead of the bike, drifting round as it rolls toward us
    const fd = 5.2 + Math.min(2, fin.t) * 0.5, side = (s.d > 0 ? -1 : 1) * (1.5 + fin.t * 0.5), fr = T.frameAt(T.wrap(s.sTot + fd)), d = s.d + side, p = player.mesh.position;
    tp = new THREE.Vector3(fr.x + fr.rx * d, Math.max(T.groundY(s.sTot + fd, d) + 0.75, p.y + 0.5), fr.z + fr.rz * d); tl = new THREE.Vector3(p.x, p.y + 1.25, p.z); snapRate = 30; lookRate = 30;
  } else if (R.phase === 'done'){
    const p = player.mesh.position, a = performance.now() * 0.00025;
    tp = new THREE.Vector3(p.x + Math.cos(a) * 9, p.y + 3.2, p.z + Math.sin(a) * 9); tl = p.clone().add(new THREE.Vector3(0, 1, 0)); snapRate = 3.5; lookRate = 9;
  } else if (settings.cam === 2 && s.phase === 'ride'){
    const u = player.mesh.userData, hp = u.head.getWorldPosition(new THREE.Vector3());
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(player.mesh.quaternion);
    tp = hp.clone().addScaledVector(fwd, 0.12).add(new THREE.Vector3(0, 0.08, 0)); tl = tp.clone().addScaledVector(fwd, 10).add(new THREE.Vector3(0, -1.2, 0));
    snapRate = 40; lookRate = 22;
  } else {
    const sp = T.wrap(s.sTot), far = settings.cam === 1;
    const ahead = T.frameAt(sp + 7);
    const back = (far ? 9.5 : 6.3) + s.v * 0.06 + (s.air ? 1.2 : 0) + (s.boosting ? 0.9 : 0);
    const cb = T.frameAt(sp - back), cd = s.d * 0.75;
    const baseY = Math.max(s.y - 0.6, T.groundY(sp - back, cd), T.groundY(sp - back * 0.5, cd));
    tp = new THREE.Vector3(cb.x + cb.rx * cd, baseY + (far ? 4.2 : 2.8) + (s.air ? 0.6 : 0), cb.z + cb.rz * cd);
    tl = new THREE.Vector3(ahead.x + ahead.rx * s.d * 0.7, s.y + 1.1, ahead.z + ahead.rz * s.d * 0.7);
  }
  if (camOverride){ const p = player.mesh.position; tp = p.clone().add(new THREE.Vector3(...camOverride[0])); tl = p.clone().add(new THREE.Vector3(...camOverride[1])); camSnap = true; }
  if (camSnap){ camPos.copy(tp); camLook.copy(tl); camSnap = false; }
  camPos.lerp(tp, 1 - Math.exp(-dt * snapRate)); camLook.lerp(tl, 1 - Math.exp(-dt * lookRate));
  camera.position.copy(camPos);
  if (R.shake > 0){ camera.position.x += (Math.random() - 0.5) * R.shake * 0.35; camera.position.y += (Math.random() - 0.5) * R.shake * 0.35; R.shake = Math.max(0, R.shake - dt * 2.5); }
  camera.lookAt(camLook);
  // results card on the left, your rider on the right
  const off = R.phase === 'done' && fin && fin.shown && innerWidth >= 1000;
  if (off) camera.setViewOffset(innerWidth, innerHeight, -innerWidth * 0.2, 0, innerWidth, innerHeight); else if (camera.view && camera.view.enabled) camera.clearViewOffset();
  if (!R.demo && R.phase === 'race' && s && s.phase === 'ride' && !s.air && settings.shake && !R.paused){
    // engine + ground chatter through the bars: tiny, fast, speed-scaled
    const t = performance.now() * 0.001, a = s.v * 0.0011 * (1 + (Math.abs(s.d) > T.HW ? 1.6 : 0) + (s.drifting ? 1.2 : 0) + Math.min(1, Math.abs(s.susp)) * 2);
    camera.rotateX((Math.sin(t * 41) * 0.6 + Math.sin(t * 67 + 1.3) * 0.4) * a * 0.12);
    camera.rotateZ(Math.sin(t * 33 + 2.1) * a * 0.08);
    camera.position.y += Math.sin(t * 53) * a * 0.5;
  }
  const ps = R.demo ? racers[demo.target].st : s;
  const v = ps ? ps.v : 0, fp = settings.cam === 2 && !R.demo && R.phase !== 'done';
  const fov = (R.demo ? 42 : fp ? 74 : 60) + (R.demo ? 0 : clamp((v - 12) * 0.5, 0, 10) + (ps && ps.boosting ? 8 : 0) + (ps && ps.driftKick ? ps.driftKick * 18 : 0));
  if (Math.abs(camera.fov - fov) > 0.05){ camera.fov = lerp(camera.fov, fov, 1 - Math.exp(-dt * 4)); camera.updateProjectionMatrix(); }
  W.followSun(R.demo ? racers[demo.target].mesh.position : player.mesh.position);
}

/* minimap */
const mapCtx = $('map').getContext('2d');
let mapPath = null;
function buildMapPath(){
  const pad = 18, Wm = 264, sc = (Wm - pad * 2) / Math.max(T.BOUNDS.w, T.BOUNDS.h);
  const toM = (x, z) => [Wm / 2 + (x - T.BOUNDS.cx) * sc, Wm / 2 + (z - T.BOUNDS.cz) * sc];
  const p = new Path2D();
  for (let i = 0; i <= T.NS; i += 4){ const [x, y] = toM(T.SX[i % T.NS], T.SZ[i % T.NS]); i ? p.lineTo(x, y) : p.moveTo(x, y); }
  p.closePath(); mapPath = { p, toM };
}
function drawMap(){
  const g = mapCtx; g.clearRect(0, 0, 264, 264);
  g.lineJoin = 'round'; g.lineCap = 'round';
  g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 16; g.stroke(mapPath.p);
  g.strokeStyle = '#c9a272'; g.lineWidth = 9; g.stroke(mapPath.p);
  for (const f of T.FEATURES){ const i = Math.floor(T.wrap(f.lip || f.s0) / T.DS); const [x, y] = mapPath.toM(T.SX[i], T.SZ[i]); g.fillStyle = f.lip ? '#ffd23f' : '#e8d3a8'; g.beginPath(); g.arc(x, y, f.lip ? 5 : 3.5, 0, 7); g.fill(); }
  const [sx, sy] = mapPath.toM(T.SX[0], T.SZ[0]); g.fillStyle = '#fff'; g.fillRect(sx - 2, sy - 9, 4, 18);
  if (ghostMesh.visible){ const [x, y] = mapPath.toM(ghostMesh.position.x, ghostMesh.position.z); g.fillStyle = 'rgba(159,216,255,.9)'; g.beginPath(); g.arc(x, y, 7, 0, 7); g.fill(); }
  for (const r of [...active()].reverse()){
    const [x, y] = mapPath.toM(r.mesh.position.x, r.mesh.position.z);
    g.fillStyle = r.cfg.color; g.strokeStyle = r.isPlayer ? '#fff' : 'rgba(0,0,0,.6)'; g.lineWidth = r.isPlayer ? 3.5 : 2;
    g.beginPath(); g.arc(x, y, r.isPlayer ? 10 : 7.5, 0, 7); g.fill(); g.stroke();
  }
}

/* HUD + coach + landing gauge */
const gaugeCtx = $('gauge').getContext('2d');
let hudT = 0;
function coachMsg(s){
  if (R.phase === 'count') return settings.hints ? `HOLD <kbd>${lbl('pop')}</kbd> · LET GO ON <b>GO!</b> FOR A HOLESHOT` : null;
  if (R.phase !== 'race' || s.phase !== 'ride') return null;
  if (s.trick && timeToLand(s) < 0.38) return '<span class="warn">LET GO!</span>';
  if (!settings.hints) return null;
  if (s.air){
    const tl = timeToLand(s);
    if (!s.trick && !s.jumpTricks.length && s.airT < 0.55 && tl > 0.55){ const tk = ['u', 'n', 'd', 'l'][(s.tricks + s.perfect) % 4]; return `HOLD <kbd>${lbl('pop')}</kbd> + ${tk === 'n' ? 'NO DIRECTION' : `<kbd>${lbl({ u:'up', d:'down', l:'left' }[tk])}</kbd>`} = ${TRICKS[tk].name}`; }
    if (s.trick && s.trickFull) return `HOLDING · LET GO BEFORE YOU LAND`;
    if (!s.trick && tl < 0.7 && tl > 0.12 && !(isTouch && !gamepadSeen)){ const e = s.pitch - landAngle(s, tl); if (Math.abs(e) > 0.2) return `LEAN <kbd>${e > 0 ? lbl('up') : lbl('down')}</kbd> TO MATCH THE LANDING`; }
    return null;
  }
  if (s.boost >= 1 && !s.boosting && s.boostUses < 4) return `BOOST READY · HOLD <kbd>${lbl('boost')}</kbd>`;
  if (!settings.assist && s.v > assistAllowed(s) + 1) return `<span class="warn">BRAKE</span> <kbd>${lbl('brake')}</kbd> FOR THE CORNER`;
  return null;
}
let lastCoach = '';
function updateHUD(dt){
  const s = player.st;
  const t = R.phase === 'count' ? 0 : (s.finished ? s.finishT : R.time);
  if (R.mode === 'fs'){
    const left = Math.max(0, FS_TIME - t);
    $('timeVal').textContent = Math.floor(left / 60) + ':' + String(Math.floor(left % 60)).padStart(2, '0');
    $('lapVal').textContent = 'FREESTYLE · ' + (s.fsScore || 0).toLocaleString('en-US') + ' PTS';
  } else {
    $('timeVal').textContent = fmt(t);
    $('lapVal').textContent = 'LAP ' + Math.min(s.lap, laps()) + '/' + laps();
  }
  $('speedVal').firstChild.nodeValue = Math.round(s.v * 3.6);
  $('bestVal').textContent = R.mode === 'fs' ? (bestFS() ? 'BEST ' + bestFS().toLocaleString('en-US') + ' PTS' : 'BEST —') : R.mode === 'tt' ? (bestTT ? 'BEST ' + fmt(bestTT) : 'BEST —') : (R.mode === 'champ' ? `ROUND ${champ.round + 1}/${TRACKS.length}` : career ? career.name : 'RIVALS ' + diff);
  $('boostFill').style.width = (s.boost / BOOST_MAX * 100).toFixed(0) + '%';
  $('boostWrap').classList.toggle('ready', s.boost >= 1); $('boostWrap').classList.toggle('on', s.boosting);
  $('boostBtn').classList.toggle('ready', s.boost >= 0.3); $('boostBtn').classList.toggle('active', s.boosting);
  $('slideBtn').classList.toggle('sliding', s.drifting);
  document.body.classList.toggle('boosting', s.boosting && R.phase === 'race');
  // slide meter
  const sm = $('slideMeter');
  if (s.drifting){
    const lvl = slideTier(s.driftT), nxt = SLIDE_TIERS[Math.min(3, lvl + 1)], prevT = lvl ? SLIDE_TIERS[lvl].t : 0;
    sm.classList.add('show');
    $('slideName').textContent = lvl ? SLIDE_TIERS[lvl].name : 'SLIDING…';
    sm.style.setProperty('--c', lvl ? SLIDE_TIERS[lvl].col : '#cfe0ff');
    sm.querySelectorAll('i').forEach((el, i) => { el.style.setProperty('--f', i < lvl ? 1 : i === lvl ? clamp((s.driftT - prevT) / (nxt.t - prevT), 0, 1) : 0); });
  } else sm.classList.remove('show');
  goalsHUD(dt);
  hudT += dt;
  if (!solo() && hudT > 0.12){
    hudT = 0;
    const st = standings(), pos = st.findIndex(x => x.r.isPlayer) + 1;
    const order = st.map(x => x.r.i);
    if (lastOrder && pos !== lastPos && R.time > 4 && !R.demo && R.phase === 'race'){
      const was = lastOrder.indexOf(0);
      const passed = lastOrder.slice(0, was).filter(i => order.indexOf(i) > pos - 1), lost = lastOrder.slice(was + 1).filter(i => order.indexOf(i) < pos - 1);
      if (passed.length){ player.st.passes += passed.length; toast('PASSED ' + passed.map(i => RIDER_CFG[i].short).join(' + ') + '  ▲ ' + ord(pos)); }
      else if (lost.length) toast(lost.map(i => RIDER_CFG[i].short).join(' + ') + ' GOT BY  ▼ ' + ord(pos));
    }
    lastOrder = order;
    if (pos !== lastPos){ $('posVal').innerHTML = pos + '<sup>' + ord(pos).replace(/^\d+/, '') + '</sup>'; if (lastPos){ $('posBox').classList.remove('pulse'); void $('posBox').offsetWidth; $('posBox').classList.add('pulse'); } lastPos = pos; }
    const me = player.st;
    $('board').innerHTML = st.map((x, i) => { const gap = x.r.isPlayer ? '' : ((x.s.sTot - me.sTot) / Math.max(10, me.v)); return `<div class="row ${x.r.isPlayer ? 'me' : ''}"><span class="p">${i + 1}</span><span class="sw" style="background:${x.r.cfg.color}"></span><span class="n">${x.r.cfg.short}</span><span class="g">${x.r.isPlayer ? '' : (gap > 0 ? '▲' : '▼') + Math.abs(gap).toFixed(1)}</span></div>`; }).join('');
  }
  if (R.phase === 'count'){
    const n = Math.ceil(R.countT - 0.2);
    if (n !== lastCount && n <= 3 && n >= 1){ lastCount = n; const el = $('count'); el.textContent = n; el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick'); sfx.beep(false); }
  } else if (lastCount !== 0 && R.phase === 'race'){ lastCount = 0; const el = $('count'); el.textContent = 'GO!'; el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick'); sfx.beep(true); }
  const lip = T.lipAhead(s.sTot);
  const showJ = (R.phase === 'race' || R.phase === 'count') && lip && lip.ds < 34 && lip.ds > -1.5 && !s.air && s.phase === 'ride';
  $('jump').classList.toggle('show', !!showJ);
  if (showJ){
    $('jumpName').textContent = lip.name;
    $('jumpDot').style.left = (6 + clamp(lip.ds / 34, 0, 1) * 94).toFixed(1) + '%';
    const hot = lip.ds <= 2.8 && lip.ds >= -0.4;
    $('jump').classList.toggle('hot', hot);
    $('jumpTip').textContent = hot ? (s.chargeHeld ? 'LET GO!' : 'POP!') : (s.chargeHeld ? (s.charge >= 1 ? 'LOADED · WAIT FOR IT' : 'LOADING…') : `HOLD ${lbl('pop')} NOW`);
  }
  $('chargeFill').style.width = (s.charge * 100).toFixed(0) + '%';
  const canTrick = s.air && s.airT > 0.1 && R.phase === 'race' && s.phase === 'ride';
  $('pad').classList.toggle('air', canTrick);
  $('padLbl').textContent = canTrick ? 'TRICK' : 'POP'; $('padSub').textContent = canTrick ? 'HOLD · SWIPE' : 'HOLD · LET GO';
  const tl = $('trickLive');
  if (s.trick || (s.air && s.jumpTricks.length)){
    tl.classList.add('show');
    const names = s.jumpTricks.map(t => t.name); if (s.trick) names.push(TRICKS[s.trick].name);
    $('trickName').textContent = names.join(' + ');
    const pts = s.jumpTricks.reduce((a, t) => a + t.pts, 0) + (s.trick && s.trickFull ? Math.round(s.trickPts) : 0);
    $('trickPts').textContent = pts ? pts + (s.trick ? '' : ' — LAND IT!') : (s.trick ? '…' : '');
    $('trickName').style.color = s.trick && timeToLand(s) < 0.38 ? '#ff6b4a' : '#b6f0ff';
  } else tl.classList.remove('show');
  const cm = coachMsg(s);
  if (cm !== lastCoach){ lastCoach = cm; $('coach').innerHTML = cm || ''; $('coach').classList.toggle('show', !!cm); }
  // landing gauge
  const tland = s.air ? timeToLand(s) : 0;
  const showG = s.air && s.airT > 0.2 && tland > 0.08 && s.phase === 'ride' && R.phase === 'race';
  $('gauge').classList.toggle('show', showG);
  if (showG){
    const g = gaugeCtx, w = 120, h = 70, ga = landAngle(s, tland), e = s.pitch - ga, ae = Math.abs(e);
    const col = ae < 0.12 ? '#5cf08a' : ae < 0.38 ? '#ffd23f' : '#ff6b4a';
    g.clearRect(0, 0, w, h);
    g.save(); g.translate(w / 2, h * 0.62); g.rotate(-ga); g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 3; g.beginPath(); g.moveTo(-48, 14); g.lineTo(48, 14); g.stroke(); g.restore();
    g.save(); g.translate(w / 2, h * 0.62); g.rotate(-s.pitch); g.fillStyle = col; g.strokeStyle = col; g.lineWidth = 4;
    g.beginPath(); g.arc(-17, 4, 7, 0, 7); g.arc(17, 4, 7, 0, 7); g.fill(); g.beginPath(); g.moveTo(-17, 4); g.lineTo(-4, -6); g.lineTo(10, -6); g.lineTo(17, 4); g.stroke(); g.restore();
  }
  // speed lines
  drawFX(s);
}
const fxCtx = $('fx').getContext('2d');
let fxOn = false;
function drawFX(s){
  const want = s && (s.boosting || s.v > 25) && R.phase === 'race';
  if (!want && !fxOn) return;
  const c = $('fx'); if (c.width !== innerWidth || c.height !== innerHeight){ c.width = innerWidth; c.height = innerHeight; }
  const g = fxCtx; g.clearRect(0, 0, c.width, c.height); fxOn = want; if (!want) return;
  const cx = c.width / 2, cy = c.height * 0.45, n = s.boosting ? 46 : 18, a0 = s.boosting ? 0.35 : 0.14;
  g.strokeStyle = s.boosting ? `rgba(190,240,255,${a0})` : `rgba(255,255,255,${a0})`; g.lineWidth = 2;
  for (let i = 0; i < n; i++){
    const a = Math.random() * Math.PI * 2, r0 = Math.max(c.width, c.height) * (0.32 + Math.random() * 0.2), len = 60 + Math.random() * 140;
    g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len)); g.stroke();
  }
}
function updateGhost(){
  if (!ghostMesh.visible || !ghostRec || !ghostRec.length) return;
  const f = (R.phase === 'count' ? 0 : R.time) * 30;
  const i = Math.min(Math.floor(f), ghostRec.length - 1), j = Math.min(i + 1, ghostRec.length - 1), t = f - Math.floor(f);
  const a = ghostRec[i], b = ghostRec[j];
  ghostMesh.position.set(lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t));
  ghostMesh.rotation.order = 'YXZ';
  let dy = b[3] - a[3]; if (dy > Math.PI) dy -= 2 * Math.PI; if (dy < -Math.PI) dy += 2 * Math.PI;
  ghostMesh.rotation.set(lerp(a[4], b[4], t), a[3] + dy * t, lerp(a[5], b[5], t));
  poseModel(ghostMesh, { wheel:R.time * 50, stand:1 });
  const dist = Math.min(ghostMesh.position.distanceTo(player.mesh.position), ghostMesh.position.distanceTo(camera.position) - 1.5);
  ghostMesh.userData.gm.opacity = clamp((dist - 1.2) / 4, 0, 1) * 0.32;
}
let jumboT = 0;
function drawJumbo(dt){
  if (!W.jumbo) return;
  jumboT -= dt; if (jumboT > 0) return; jumboT = 0.5;
  const { ctx:g, canvas:c, tex } = W.jumbo, w = c.width, h = c.height;
  g.fillStyle = '#050a16'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#ffd23f'; g.font = '900 34px "Chakra Petch", system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText('TRACK MX · ' + trackDef.name, 20, 30);
  const list = (R.demo || R.phase === 'menu') ? standings() : standings();
  list.slice(0, 4).forEach((x, i) => {
    g.fillStyle = x.r.cfg.color; g.fillRect(20, 66 + i * 44, 14, 34);
    g.fillStyle = '#fff'; g.font = '900 30px "Chakra Petch", system-ui, sans-serif'; g.fillText(`${i + 1}. #${x.r.cfg.num} ${x.r.cfg.name}`, 46, 84 + i * 44);
  });
  if (!R.demo && player.st){ g.textAlign = 'right'; g.fillStyle = '#46c8ff'; g.fillText('LAP ' + Math.min(player.st.lap, laps()) + '/' + laps(), w - 20, 30); }
  tex.needsUpdate = true;
}

/* ---------------- loop ---------------- */
let lastT = performance.now(), acc = 0;
let lastDraw = 0;
function frame(){
  const now = performance.now();
  if (settings.saver && now - lastDraw < 31){ requestAnimationFrame(frame); return; }   // battery saver: ~30 fps
  lastDraw = now;
  let dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  if (demo.reset) startDemo();
  if (!R.paused && R.phase !== 'done'){
    acc += dt;
    while (acc >= FIX){ step(FIX); acc -= FIX; if (R.phase === 'done') break; }
    if (R.demo) for (const r of racers){ const s = r.st; if (s.sTot > T.L * 60) s.sTot -= T.L * 50; }
  } else if (R.phase === 'done' && !R.paused){
    if (fin){ fin.t += dt; dt *= fin.t < 1.1 ? 0.28 : Math.min(1, 0.28 + (fin.t - 1.1) * 1.4); }   // slow motion over the line, easing back to speed
    acc += dt;
    while (acc >= FIX){
      R.time += FIX;
      for (const r of active()) if (!r.isPlayer) stepRacer(r, aiInput(r), FIX);
      const ps = player.st; ps.v = Math.max(5, ps.v - 6 * FIX); ps.sTot += ps.v * FIX; ps.y = T.groundY(ps.sTot, ps.d); ps.air = false; ps.trick = null; ps.charge = 0; ps.boosting = false; ps.psi *= 0.97; ps.phase = 'ride';
      ps.pitch = Math.atan(T.groundY(ps.sTot + 0.6, ps.d) - T.groundY(ps.sTot - 0.6, ps.d)) * 0.85;
      if (fin && fin.tier){
        fin.g = (fin.g || 0) + FIX;
        ps.cele = Math.min(1, fin.g * 5) * (0.82 + 0.18 * Math.sin(fin.g * 9));
        if (fin.tier === 2 && fin.g < 1.5){ const w = 0.6 * Math.sin(Math.PI * Math.min(1, fin.g / 1.5)); ps.pitch += w; ps.y += Math.sin(w) * 0.72; }   // winner's wheelie, pivoting on the rear wheel
      }
      acc -= FIX;
    }
  } else acc = 0;
  for (const r of active()) if (r.st) placeRacer(r, R.paused ? 0 : dt);
  if (!R.demo && R.phase !== 'menu'){ updateHUD(dt); drawMap(); }
  if (R.phase === 'race' && R.gateT >= 0 && R.gateT < 0.6) for (const g of W.startGates) g.rotation.x = Math.min(Math.PI / 2 * 0.98, R.gateT * 6);
  else if (R.phase === 'count') for (const g of W.startGates) g.rotation.x = 0;
  else if (R.demo) for (const g of W.startGates) g.rotation.x = Math.PI / 2 * 0.98;
  dust.update(R.paused ? 0 : dt); glow.update(R.paused ? 0 : dt); mud.update(R.paused ? 0 : dt); drawLens(R.paused ? 0 : dt);
  crowdExcite = Math.max(0, crowdExcite - dt * 0.4);
  W.update(dt, now * 0.001, crowdExcite + (R.phase === 'count' ? 0.3 : 0));
  if (W.rainUpdate) W.rainUpdate(camera, dt);
  drawJumbo(dt);
  updateGhost();
  updateCamera(dt);
  try { audioFrame(dt); } catch (e){ if (!audioFrame.warned){ audioFrame.warned = true; console.warn('audio', e); } }
  renderer.render(scene, camera);
  if (window.DSDAGfx) DSDAGfx.frame();
  requestAnimationFrame(frame);
}
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); dust.mat.uniforms.scale.value = glow.mat.uniforms.scale.value = innerHeight * 0.5; });

/* ---------------- test hooks ---------------- */
window.__track = {
  get audio(){ return { ctx:AU.ctx && AU.ctx.state, ready:AU.ready, eng:eng && { rpm:Math.round(eng.rpm), gear:eng.gear, load:+eng.load.toFixed(2) }, ai:aiEngs.map(e => e && Math.round(e.rpm)) }; },
  get info(){ return { calls:renderer.info.render.calls, tris:renderer.info.render.triangles, geos:renderer.info.memory.geometries, tex:renderer.info.memory.textures, tier:GP.tier, pr:renderer.getPixelRatio(), shadows:renderer.shadowMap.enabled }; },
  LANDLOG, R, racers, keys, DIFFS, TRACKS, settings, resetRun, toMenu, standings, bot, timeToLand, loadTrack, startChamp,
  rideEvent, setCareer(ev){ career = ev; diff = ev ? ev.diff : savedDiff(); }, CIRCUITS, judge, get career(){ return career; }, get W(){ return W; },
  endRun(){ const s = player.st; s.finished = true; if (!s.finishT) s.finishT = R.time; R.cheated = false; finishRun(); },
  get T(){ return T; }, get trackDef(){ return trackDef; },
  setDiff(d){ diff = d; },
  setCam(o){ camOverride = o; },
  autopilot(on){ autopilot = on; },
  lensSplat(p){ lensSplat(p); },
  get mudAlive(){ return mud.alive; },
  simHuman(on){ simHuman = on; if (on) R.cheated = true; },
  simulate(mode = 'tt', fn = bot, maxT = 300){
    botFn = fn; resetRun(mode); R.cheated = true; let t = 0;
    while (R.phase !== 'done' && t < maxT){ step(FIX); for (const r of active()) placeRacer(r, FIX); t += FIX; }
    botFn = null;
    const s = player.st;
    const out = { track:trackDef.id, time:+(s.finishT || R.time).toFixed(2), laps:s.laps.map(x => +x.toFixed(2)), perfect:s.perfect, perfLand:s.perfectLand, clean:s.clean, cased:s.cased, tricks:s.tricks, crashes:s.crashes, offT:+s.offT.toFixed(1), boostUses:s.boostUses, drifts:s.drifts, hops:s.hops, fence:s.fenceHits, bumps:s.bumps, flips:s.flips || 0, fs:s.fsScore || 0, best:s.bestTrick };
    if (mode !== 'tt') out.standings = standings().map(x => ({ n:x.r.cfg.short, fin:x.s.finished ? +x.s.finishT.toFixed(2) : null, prog:+(x.s.sTot / T.L).toFixed(2), tr:x.s.tricks, cr:x.s.crashes, cs:x.s.cased }));
    return out;
  },
  runTo(mode, cond, fn = bot, maxT = 200){
    botFn = fn; resetRun(mode); R.cheated = true; let t = 0;
    while (t < maxT && !(R.phase === 'race' && cond(R, player.st))){ step(FIX); for (const r of active()) placeRacer(r, FIX); t += FIX; }
    botFn = null; R.paused = true; camSnap = true;
    return { t:+R.time.toFixed(2), s:+(player.st.sTot % T.L).toFixed(1), air:player.st.air, trick:player.st.trick };
  }
};

/* ---------------- boot ---------------- */
applyLook();
buildMenu();
loadTrack(selTrack);
if (BEAT) setTimeout(() => toast(BEAT.locked ? '🔒 ' + BEAT.n + "'S TRACK IS STILL LOCKED IN CAREER" : '🎯 ' + BEAT.n + ' CHALLENGED YOU · BEAT ' + fmt(BEAT.t) + ' IN TIME TRIAL'), 1200);
startDemo();
refreshMenu(); refreshKeyLabels();
showLoading(false);
requestAnimationFrame(frame);
document.addEventListener('visibilitychange', () => { const c = AU.ctx; if (!c) return; if (document.hidden) c.suspend(); else if (!muted || true) c.resume(); });
