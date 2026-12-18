/* TRACK MX — world builder: sky, terrain, track surface, themed scenery, crowds, ruts */
import * as THREE from 'three';
import { clamp, lerp, smooth, rng, vnoise, fbm, mergeGeos, M4, canvasTex, heightToNormal } from './core.js?v=3';

export const THEMES = {
  pine: { sky:['#16509f', '#4f90d8', '#a9cdee', '#d4e4ef'], fog:0xd4e4ef, fogNear:140, fogFar:560, sunDir:[70, 95, 40], sunCol:0xfff0d2, sunInt:2.6, hemi:[0xdfeeff, 0x6a7a44, 0.55], exposure:1.05,
    dirt:['#9c7048', 'rgba(80,52,30,', 'rgba(200,160,110,'], ground:'grass', sunSize:260, sunGlow:'255,235,180', clouds:18, cloudTint:'255,255,255',
    env:['#0f3d86', '#2f74c4', '#a3cdf0', '#e3eef6', '#8a9560', '#3b3424'], tint:[0.82, 0.9, 0.78], worn:[1.15, 0.92, 0.72],
    outdoor:true, flora:'forest', tuft:'green', barrier:'tyres', ridge:0x7c9a88, snow:true, leafL:1, stand:0xd7263d, tape:0xff3b3b },
  canyon: { sky:['#1b2154', '#6d3a7a', '#e2795a', '#f7b46c'], fog:0xeaa673, fogNear:130, fogFar:540, sunDir:[-90, 20, -70], sunCol:0xffb37c, sunInt:2.7, hemi:[0xffd7b8, 0x7a4630, 0.62], exposure:1.0,
    dirt:['#b6683e', 'rgba(110,48,22,', 'rgba(236,170,120,'], ground:'sand', sunSize:520, sunGlow:'255,190,120', clouds:12, cloudTint:'255,214,190',
    env:['#2a2460', '#8a4a80', '#f09a6a', '#ffd0a0', '#b07040', '#4a2a18'], tint:[1.0, 0.86, 0.74], worn:[1.1, 0.8, 0.62],
    outdoor:true, flora:'desert', tuft:'dry', barrier:'hay', stand:0x1f6fe0, tape:0x2a6bff },
  stadium: { night:true, sky:['#010208', '#040814', '#0a1226', '#121a2e'], fog:0x0b1020, fogNear:120, fogFar:430, sunDir:[22, 100, 16], sunCol:0xeaf1ff, sunInt:2.4, hemi:[0x6684c0, 0x24180e, 0.55], exposure:1.12,
    dirt:['#7c5436', 'rgba(55,34,18,', 'rgba(170,128,88,'], ground:'arena', clouds:0,
    env:['#05070f', '#0a1020', '#2a3448', '#8090b0', '#3a2a1e', '#15100a'], tint:[0.62, 0.5, 0.4], worn:[0.85, 0.66, 0.48], indoor:true },
  hollow: { sky:['#2b3440', '#46525e', '#6f7a82', '#8e989c'], fog:0x7d878c, fogNear:70, fogFar:390, sunDir:[-60, 45, 30], sunCol:0xd8dfe6, sunInt:1.4, hemi:[0xc2ccd2, 0x3a4030, 0.8], exposure:1.02,
    dirt:['#5e3e26', 'rgba(40,24,12,', 'rgba(140,100,66,'], ground:'grass', sunSize:120, sunGlow:'200,205,210', clouds:30, cloudTint:'150,158,166',
    env:['#2b3440', '#46525e', '#7a858c', '#9aa3a8', '#4a5238', '#262a1c'], tint:[0.6, 0.72, 0.56], worn:[0.82, 0.66, 0.5],
    outdoor:true, flora:'forest', tuft:'green', barrier:'tyres', ridge:0x5a6a62, snow:false, leafL:0.78, stand:0x2ca34a, tape:0xffb000 },
  coast: { sky:['#0d5fbf', '#3d96e6', '#9fd3f5', '#dff1fb'], fog:0xd8eef8, fogNear:170, fogFar:640, sunDir:[30, 110, -50], sunCol:0xfff6e0, sunInt:2.9, hemi:[0xe8f6ff, 0xc8b080, 0.6], exposure:1.04,
    dirt:['#c9a06c', 'rgba(120,86,50,', 'rgba(245,222,180,'], ground:'beach', sunSize:240, sunGlow:'255,245,210', clouds:10, cloudTint:'255,255,255',
    env:['#0d5fbf', '#3d96e6', '#a8d8f5', '#eaf6fc', '#d8c090', '#7a6440'], tint:[1.08, 0.98, 0.8], worn:[1.0, 0.86, 0.66],
    outdoor:true, flora:'beach', tuft:'dry', barrier:'tyres', stand:0xff7a1a, tape:0x00b4d8, sea:true }
};
// rain: grey the sky down, pull the fog in, dim the sun, wet the dirt
const mixHex = (a, b, t) => { const A = new THREE.Color(a), B = new THREE.Color(b); return '#' + A.lerp(B, t).getHexString(); };
function rainTheme(th){
  const grey = '#7c858c';
  return { ...th, sky:th.sky.map((c, i) => mixHex(c, ['#323a44', '#4a535c', '#6c757c', '#868e94'][i], 0.9)),
    fog:new THREE.Color(th.fog).lerp(new THREE.Color(grey), 0.7).getHex(), fogNear:th.fogNear * 0.5, fogFar:th.fogFar * 0.62,
    sunInt:th.sunInt * 0.42, hemi:[th.hemi[0], th.hemi[1], th.hemi[2] * 1.2], exposure:th.exposure * 0.9, sunSize:th.sunSize * 0.5, sunGlow:'190,196,202',
    clouds:Math.max(th.clouds || 0, 30), cloudTint:'140,148,156', env:th.env.map((c, i) => mixHex(c, i < 4 ? grey : '#2a2c26', 0.6)),
    tint:th.tint.map(v => v * 0.8), worn:th.worn.map(v => v * 0.72), wet:true };
}

const people = (() => { // low-poly spectator: legs, torso, head
  const g = mergeGeos([[new THREE.BoxGeometry(0.3, 0.45, 0.2), M4(0, 0.23, 0)], [new THREE.BoxGeometry(0.42, 0.5, 0.26), M4(0, 0.7, 0)], [new THREE.SphereGeometry(0.14, 8, 6), M4(0, 1.1, 0)]]);
  return g;
})();
const SHIRTS = [0xd7263d, 0xffd23f, 0x1f4fd1, 0xffffff, 0x2ca34a, 0xff7a1a, 0x111111, 0x8a3ffc, 0x46c8ff, 0xf25cb0];

export function buildWorld(renderer, scene, T, themeId, opts = {}){
  const th0 = THEMES[themeId] || THEMES.pine, wet = opts.weather === 'rain' && !th0.indoor;
  const th = wet ? rainTheme(th0) : th0;
  const LOWFX = !!opts.lowfx;
  const group = new THREE.Group(); scene.add(group);
  const { HW, NS, DS, SX, SZ, K, BASE, PROF, BANK, SKIRT, BOUNDS, LIPS, FEATURES } = T;
  const W = { group, crowds:[], flags:[], marshals:[], glares:[], startGates:[], jumbo:null, fireworksAt:[], spin:[] };
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const ctex = (w, h, draw, o = {}) => canvasTex(w, h, draw, { aniso, ...o });

  /* ---- atmosphere ---- */
  scene.background = new THREE.Color(th.fog);
  scene.fog = new THREE.Fog(th.fog, th.fogNear, th.fogFar);
  renderer.toneMappingExposure = th.exposure;
  {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 512; const g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 0, 512); const e = th.env;
    gr.addColorStop(0, e[0]); gr.addColorStop(0.34, e[1]); gr.addColorStop(0.48, e[2]); gr.addColorStop(0.52, e[3]); gr.addColorStop(0.62, e[4]); gr.addColorStop(1, e[5]);
    g.fillStyle = gr; g.fillRect(0, 0, 1024, 512);
    if (th.night){ for (const x of [128, 384, 640, 896]){ const r = g.createRadialGradient(x, 150, 1, x, 150, 70); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = r; g.fillRect(0, 0, 1024, 512); } }
    else { const rg = g.createRadialGradient(760, 120, 2, 760, 120, 200); rg.addColorStop(0, 'rgba(255,250,225,1)'); rg.addColorStop(0.12, `rgba(${th.sunGlow},.85)`); rg.addColorStop(1, `rgba(${th.sunGlow},0)`); g.fillStyle = rg; g.fillRect(0, 0, 1024, 512); }
    const tex = new THREE.CanvasTexture(c); tex.mapping = THREE.EquirectangularReflectionMapping; tex.colorSpace = THREE.SRGBColorSpace;
    const pm = new THREE.PMREMGenerator(renderer);
    W.envMap = pm.fromEquirectangular(tex).texture; scene.environment = W.envMap;
    tex.dispose(); pm.dispose();
  }
  const SUN_DIR = new THREE.Vector3(...th.sunDir).normalize();
  const hemi = new THREE.HemisphereLight(th.hemi[0], th.hemi[1], th.hemi[2]); group.add(hemi);
  const sun = new THREE.DirectionalLight(th.sunCol, th.sunInt);
  sun.castShadow = renderer.shadowMap.enabled;
  sun.shadow.mapSize.set(LOWFX ? 1024 : 2048, LOWFX ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left:-40, right:40, top:40, bottom:-40, near:1, far:300 });
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.035;
  group.add(sun, sun.target);
  W.sun = sun; W.SUN_DIR = SUN_DIR;
  W.followSun = (p) => { sun.target.position.copy(p); sun.position.copy(p).addScaledVector(SUN_DIR, 140); };

  /* ---- sky dome / sun / clouds / stars ---- */
  const skyGroup = new THREE.Group(); skyGroup.position.set(BOUNDS.cx, 0, BOUNDS.cz); group.add(skyGroup);
  {
    const s = th.sky;
    const tex = ctex(4, 512, (g) => { const gr = g.createLinearGradient(0, 0, 0, 512); gr.addColorStop(0, s[0]); gr.addColorStop(0.3, s[1]); gr.addColorStop(0.47, s[2]); gr.addColorStop(0.53, s[3]); gr.addColorStop(1, s[3]); g.fillStyle = gr; g.fillRect(0, 0, 4, 512); }, { clamp:true });
    skyGroup.add(new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), new THREE.MeshBasicMaterial({ map:tex, side:THREE.BackSide, fog:false, depthWrite:false })));
    if (!th.night){
      const st = ctex(256, 256, (g) => { const r = g.createRadialGradient(128, 128, 0, 128, 128, 128); r.addColorStop(0, 'rgba(255,255,240,1)'); r.addColorStop(0.08, 'rgba(255,248,215,1)'); r.addColorStop(0.22, `rgba(${th.sunGlow},.45)`); r.addColorStop(1, `rgba(${th.sunGlow},0)`); g.fillStyle = r; g.fillRect(0, 0, 256, 256); }, { clamp:true });
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map:st, transparent:true, fog:false, depthWrite:false, blending:THREE.AdditiveBlending }));
      sp.position.copy(SUN_DIR).multiplyScalar(900); sp.scale.set(th.sunSize, th.sunSize, 1); skyGroup.add(sp);
    } else {
      const N = 900, pos = new Float32Array(N * 3), r = rng(31);
      for (let i = 0; i < N; i++){ const a = r() * Math.PI * 2, y = 0.08 + r() * 0.92, rr = Math.sqrt(1 - y * y); pos[i * 3] = Math.cos(a) * rr * 950; pos[i * 3 + 1] = y * 950; pos[i * 3 + 2] = Math.sin(a) * rr * 950; }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      skyGroup.add(new THREE.Points(g, new THREE.PointsMaterial({ color:0xdfe8ff, size:1.6, sizeAttenuation:false, fog:false, transparent:true, opacity:0.85 })));
    }
    if (th.clouds){
      const ct = ctex(256, 128, (g) => { const rr = rng(11); for (let i = 0; i < 16; i++){ const x = 50 + rr() * 156, y = 60 + rr() * 30, rad = 20 + rr() * 34; const gg = g.createRadialGradient(x, y, 0, x, y, rad); gg.addColorStop(0, `rgba(${th.cloudTint},.95)`); gg.addColorStop(0.6, `rgba(${th.cloudTint},.5)`); gg.addColorStop(1, `rgba(${th.cloudTint},0)`); g.fillStyle = gg; g.fillRect(0, 0, 256, 128); } }, { clamp:true });
      const r = rng(7);
      for (let i = 0; i < th.clouds; i++){
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map:ct, transparent:true, opacity:0.9, fog:false, depthWrite:false }));
        const a = r() * Math.PI * 2, d = 380 + r() * 300; sp.position.set(Math.cos(a) * d, 90 + r() * 120, Math.sin(a) * d);
        const s = 150 + r() * 160; sp.scale.set(s, s * 0.42, 1); skyGroup.add(sp);
      }
    }
  }

  /* ---- dirt texture (themed) ---- */
  const DIRT = (() => {
    const S = 512, r = rng(3), hgt = new Float32Array(S * S);
    const c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
    g.fillStyle = th.dirt[0]; g.fillRect(0, 0, S, S);
    for (let i = 0; i < 60; i++){ const x = r() * S, y = r() * S, rad = 30 + r() * 90; const gr = g.createRadialGradient(x, y, 0, x, y, rad); const dark = r() < 0.5; gr.addColorStop(0, dark ? th.dirt[1] + '.35)' : th.dirt[2] + '.28)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, S, S); }
    for (let i = 0; i < 9000; i++){ g.fillStyle = r() < .5 ? th.dirt[1] + (r() * .3) + ')' : th.dirt[2] + (r() * .25) + ')'; const s = 1 + r() * 2.5; g.fillRect(r() * S, r() * S, s, s); }
    for (let i = 0; i < 260; i++){
      const x = r() * S, y = r() * S, s = 2 + r() * 5, stone = r() < 0.3;
      g.fillStyle = stone ? `rgba(150,140,128,${.55 + r() * .3})` : th.dirt[1] + (.5 + r() * .4) + ')'; g.beginPath(); g.ellipse(x, y, s, s * (0.6 + r() * 0.4), r() * 3, 0, 7); g.fill();
      for (let yy = -8; yy <= 8; yy++) for (let xx = -8; xx <= 8; xx++){ const d = Math.hypot(xx, yy) / s; if (d < 1){ const X = (Math.floor(x) + xx + S) % S, Y = (Math.floor(y) + yy + S) % S; hgt[Y * S + X] = Math.max(hgt[Y * S + X], Math.sqrt(1 - d * d) * (stone ? 1.4 : 1)); } }
    }
    for (const x0 of [S * 0.3, S * 0.7]){
      for (let y = 0; y < S; y++) for (let dx = -18; dx <= 18; dx++){ const X = Math.floor(x0 + dx + Math.sin(y * 0.02) * 4); const t = Math.abs(dx) / 18; hgt[y * S + ((X + S) % S)] -= (1 - t * t) * 0.9; }
      const gr = g.createLinearGradient(x0 - 20, 0, x0 + 20, 0); gr.addColorStop(0, th.dirt[1] + '0)'); gr.addColorStop(.5, th.dirt[1] + '.3)'); gr.addColorStop(1, th.dirt[1] + '0)'); g.fillStyle = gr; g.fillRect(x0 - 20, 0, 40, S);
      g.fillStyle = th.dirt[1] + '.25)'; for (let y = 0; y < S; y += 9){ g.fillRect(x0 - 10, y, 7, 4); g.fillRect(x0 + 3, y + 4, 7, 4); }
    }
    for (let i = 0; i < S * S; i++) hgt[i] += (vnoise((i % S) * 0.15, Math.floor(i / S) * 0.15) - 0.5) * 0.5;
    const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.wrapS = map.wrapT = THREE.RepeatWrapping; map.anisotropy = aniso;
    return { map, normal:heightToNormal(hgt, S, 2.2) };
  })();

  /* ---- track ribbon ---- */
  {
    const lat = [-1, -0.62, -0.31, 0, 0.31, 0.62, 1], cols = lat.length + 4;
    const pos = [], uv = [], col = [], idx = [];
    for (let r = 0; r <= NS; r++){
      const i = r % NS, s = i * DS, fr = T.frameAt(s);
      const top = BASE[i] + PROF[i], tb = BANK[i], sk = SKIRT[i], low = BASE[i] - 0.45;
      const lift = HW * Math.abs(tb), eL = top + HW * tb + lift, eR = top - HW * tb + lift;
      const berm = 1 - Math.abs(tb) * 0.35, packed = PROF[i] > 0.05 ? 1.06 : 1;
      const pts = [[-(HW + sk), low, 0.62], [-(HW + 0.5), eL + 0.18, 0.92]];
      for (const f of lat){ const d = f * HW; pts.push([d, top - d * tb + lift, (1 - (1 - Math.abs(f)) * 0.08) * berm * packed]); }
      pts.push([(HW + 0.5), eR + 0.18, 0.92], [(HW + sk), low, 0.62]);
      const lip = LIPS.some(l => Math.abs(s - l.s + 0.5) < 0.55);
      for (const [d, y, sh] of pts){
        pos.push(fr.x + fr.rx * d, y, fr.z + fr.rz * d); uv.push((d + HW) / 7.6, s / 7.6);
        if (lip && Math.abs(d) <= HW) col.push(1.32, 1.24, 1.08); else col.push(sh, sh * 0.98, sh * 0.95);
      }
    }
    for (let r = 0; r < NS; r++) for (let k = 0; k < cols - 1; k++){ const a = r * cols + k, b = a + 1, d = a + cols, e = d + 1; idx.push(a, b, d, b, e, d); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx); geo.computeVertexNormals();
    if (wet) for (let i = 0; i < col.length; i++) col[i] *= 0.66;
    if (wet) geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map:DIRT.map, normalMap:DIRT.normal, normalScale:new THREE.Vector2(0.9, 0.9), vertexColors:true, roughness:wet ? 0.6 : 0.97, envMapIntensity:wet ? 0.9 : 0.5 }));
    m.receiveShadow = true; group.add(m);
  }

  /* ---- terrain ---- */
  const groundTex = th.ground === 'grass' ? ctex(256, 256, (g, S) => { g.fillStyle = '#7a9e4f'; g.fillRect(0, 0, S, S); const r = rng(5); for (let i = 0; i < 9000; i++){ g.fillStyle = r() < .5 ? `rgba(40,75,28,${r() * .24})` : `rgba(190,215,120,${r() * .16})`; g.fillRect(r() * S, r() * S, 1 + r() * 2, 2 + r() * 3); } })
    : th.ground === 'beach' ? ctex(256, 256, (g, S) => { g.fillStyle = '#e6cf9e'; g.fillRect(0, 0, S, S); const r = rng(16); for (let i = 0; i < 8000; i++){ g.fillStyle = r() < .5 ? `rgba(170,140,90,${r() * .22})` : `rgba(255,248,225,${r() * .3})`; g.fillRect(r() * S, r() * S, 1 + r() * 1.5, 1 + r() * 1.5); } g.strokeStyle = 'rgba(180,150,100,.14)'; g.lineWidth = 2; for (let y = 0; y < S; y += 13){ g.beginPath(); for (let x = 0; x <= S; x += 8) g.lineTo(x, y + Math.sin(x * 0.05 + y) * 3); g.stroke(); } })
    : th.ground === 'sand' ? ctex(256, 256, (g, S) => { g.fillStyle = '#c98e5c'; g.fillRect(0, 0, S, S); const r = rng(6); for (let i = 0; i < 7000; i++){ g.fillStyle = r() < .5 ? `rgba(120,64,34,${r() * .22})` : `rgba(250,210,160,${r() * .2})`; g.fillRect(r() * S, r() * S, 1 + r() * 2, 1 + r() * 2); } g.strokeStyle = 'rgba(140,80,44,.12)'; g.lineWidth = 2; for (let y = 0; y < S; y += 11){ g.beginPath(); for (let x = 0; x <= S; x += 8) g.lineTo(x, y + Math.sin(x * 0.05 + y) * 3); g.stroke(); } })
    : ctex(256, 256, (g, S) => { g.fillStyle = '#5a4030'; g.fillRect(0, 0, S, S); const r = rng(9); for (let i = 0; i < 7000; i++){ g.fillStyle = r() < .5 ? `rgba(30,20,12,${r() * .3})` : `rgba(140,110,80,${r() * .18})`; g.fillRect(r() * S, r() * S, 1 + r() * 2, 1 + r() * 2); } });
  {
    const size = th.night ? 420 : 780, seg = th.night ? 84 : 156;
    const geo = new THREE.PlaneGeometry(size, size, seg, seg); geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position, col = new Float32Array(p.count * 3);
    for (let v = 0; v < p.count; v++){
      const x = p.getX(v) + BOUNDS.cx, z = p.getZ(v) + BOUNDS.cz;
      const n = T.nearestSample(x, z, 6), foot = HW + SKIRT[n.i];
      p.setXYZ(v, x, T.terrainY(x, z, n), z);
      const g = fbm(x * 0.03 + 9, z * 0.03), g2 = fbm(x * 0.008 - 3, z * 0.008);
      const worn = 1 - smooth(foot - 0.5, foot + 5, n.d), dry = smooth(0.45, 0.7, g2);
      col[v * 3] = lerp(th.tint[0] + g * 0.25 + dry * 0.22, th.worn[0], worn); col[v * 3 + 1] = lerp(th.tint[1] + g * 0.18 + dry * 0.05, th.worn[1], worn); col[v * 3 + 2] = lerp(th.tint[2] + g * 0.2 - dry * 0.1, th.worn[2], worn);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.computeVertexNormals();
    groundTex.repeat.set(size / 8, size / 8);
    const ground = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map:groundTex, vertexColors:true, roughness:wet ? 0.8 : 1, envMapIntensity:wet ? 0.7 : 0.4 }));
    ground.receiveShadow = true; group.add(ground);
  }

  /* ---- placement helpers ---- */
  const blocked = [];
  const isFree = (x, z, m) => { if (!T.clearOfTrack(x, z, m)) return false; for (const b of blocked) if (Math.hypot(x - b[0], z - b[1]) < b[2] + m) return false; return true; };
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3(), Yax = new THREE.Vector3(0, 1, 0), cc = new THREE.Color();
  const legMat = new THREE.MeshStandardMaterial({ color:0x20242c, roughness:0.6, metalness:0.4 });
  const yawFace = (fx, fz) => Math.atan2(fx, fz);
  function boardTex(top, bottom, bg, fg){
    return ctex(512, 128, (g) => {
      g.fillStyle = bg; g.fillRect(0, 0, 512, 128);
      g.fillStyle = fg; g.font = '900 64px "Chakra Petch", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(top, 256, bottom ? 52 : 66);
      if (bottom){ g.font = '800 26px "Chakra Petch", system-ui, sans-serif'; g.globalAlpha = 0.8; g.fillText(bottom, 256, 102); g.globalAlpha = 1; }
    });
  }
  const BOARDS = [['DSDA ARCADE', 'ds-da.ca', '#0a1628', '#ffd23f'], ['TRACK MX', 'POP · TRICK · BOOST', '#ffd23f', '#0a1628'], ['FULL SEND', '', '#d7263d', '#ffffff'], ['BRAAAP', '', '#ffffff', '#0a1628'], ['HOLESHOT', '', '#111111', '#46c8ff'], ['ROOST', 'DIRT CO.', '#2ca34a', '#ffffff']];
  const boardMats = BOARDS.map(b => new THREE.MeshStandardMaterial({ map:boardTex(...b), roughness:0.6, side:THREE.DoubleSide }));

  /* crowd block helper: rows of spectators in a local frame (x across, rows step back -z and up) */
  function addCrowd(parent, rows, perRow, spacing, rowStep, rise, x0, seed, fill = 0.88){
    const r = rng(seed), N = rows * perRow;
    const mesh = new THREE.InstancedMesh(people, new THREE.MeshStandardMaterial({ color:0xffffff, roughness:0.85 }), N);
    const base = []; let n = 0;
    for (let k = 0; k < rows; k++) for (let j = 0; j < perRow; j++){
      if (r() > fill) continue;
      base.push([x0 + j * spacing + (r() - 0.5) * 0.18, 0.02 + k * rise, -k * rowStep - 0.15, r() * 6, 0.85 + r() * 0.3, (r() - 0.5) * 0.6]);
      mesh.setColorAt(n++, cc.set(SHIRTS[Math.floor(r() * SHIRTS.length)]).multiplyScalar(0.75 + r() * 0.35));
    }
    mesh.count = n; mesh.castShadow = false; parent.add(mesh);
    const cr = { mesh, base, n }; W.crowds.push(cr); return cr;
  }
  function grandstand(cx, cz, yaw, width, rows, seed, roofCol = 0xd7263d){
    const y0 = T.terrainY(cx, cz);
    const stand = new THREE.Group(); stand.position.set(cx, y0, cz); stand.rotation.y = yaw; group.add(stand);
    const conc = new THREE.MeshStandardMaterial({ color:0xb9bec6, roughness:0.9 }), seatM = new THREE.MeshStandardMaterial({ color:0x1f4fd1, roughness:0.6 });
    for (let k = 0; k < rows; k++){
      const h = 0.3 + k * 0.55;
      const step = new THREE.Mesh(new THREE.BoxGeometry(width, h, 1.3), k % 2 ? conc : seatM); step.position.set(0, h / 2, -k * 1.3); step.castShadow = step.receiveShadow = true; stand.add(step);
    }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(width + 2, 0.25, rows * 1.3 + 2), new THREE.MeshStandardMaterial({ color:roofCol, roughness:0.5 }));
    roof.position.set(0, rows * 0.55 + 4.3, -rows * 0.65 + 0.4); roof.rotation.x = -0.07; roof.castShadow = true; stand.add(roof);
    for (const px of [-width / 2, -width / 6, width / 6, width / 2]){ const pole = new THREE.Mesh(new THREE.BoxGeometry(0.25, rows * 0.55 + 4.3, 0.25), legMat); pole.position.set(px, (rows * 0.55 + 4.3) / 2, -rows * 1.3 + 0.2); stand.add(pole); }
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(14, width * 0.4), 1.6), boardMats[0]); sign.position.set(0, rows * 0.55 + 5.3, 1.2); stand.add(sign);
    const crowdG = new THREE.Group(); crowdG.position.set(0, 0.3, 0); stand.add(crowdG);
    addCrowd(crowdG, rows, Math.floor(width / 0.8), 0.8, 1.3, 0.55, -width / 2 + 0.5, seed);
    blocked.push([cx - Math.sin(yaw) * rows * 0.65, cz - Math.cos(yaw) * rows * 0.65, Math.max(width / 2, rows) + 4]);
    return stand;
  }
  // find a spot beside a straight, `gap` metres outside the track edge, either side
  function besideTrack(s, gap, halfLen, depth){
    for (const side of [1, -1]){
      const fr = T.frameAt(s), i = Math.floor(T.wrap(s) / DS);
      const off = side * (HW + SKIRT[i] + gap + depth / 2);
      const cx = fr.x + fr.rx * off, cz = fr.z + fr.rz * off;
      let ok = true;
      for (const a of [-halfLen, 0, halfLen]) for (const b of [-depth / 2, depth / 2]){ const x = cx + fr.tx * a + fr.rx * side * b, z = cz + fr.tz * a + fr.rz * side * b; if (!isFree(x, z, 1.5)) ok = false; }
      if (ok) return { x:cx, z:cz, side, yaw:yawFace(-side * fr.rx, -side * fr.rz), fr };
    }
    return null;
  }

  /* ---- themed scenery ---- */
  const r = rng(99);
  if (th.outdoor){
    // grandstand + pits by the start straight
    const gs = besideTrack(26, 6, 18, 9);
    if (gs) grandstand(gs.x, gs.z, gs.yaw, 36, 6, 4, th.stand);
    const pit = besideTrack(-30, 8, 20, 10) || besideTrack(70, 8, 20, 10);
    if (pit){
      const tentCols = [0xd7263d, 0x2ca34a, 0x1f6fe0, 0xffd23f];
      for (let k = 0; k < 4; k++){
        const a = -15 + k * 10, x = pit.x + pit.fr.tx * a, z = pit.z + pit.fr.tz * a, y = T.terrainY(x, z);
        const tent = new THREE.Group(); tent.position.set(x, y, z); tent.rotation.y = pit.yaw; group.add(tent);
        const roof = new THREE.Mesh(new THREE.ConeGeometry(3.4, 1.4, 4, 1), new THREE.MeshStandardMaterial({ color:tentCols[k], roughness:0.6 })); roof.position.y = 3; roof.rotation.y = Math.PI / 4; roof.castShadow = true; tent.add(roof);
        for (const [lx, lz] of [[-2.2, -2.2], [2.2, -2.2], [-2.2, 2.2], [2.2, 2.2]]){ const p = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.4, 5), legMat); p.position.set(lx, 1.2, lz); tent.add(p); }
        const van = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.3, 5.2), new THREE.MeshStandardMaterial({ color:k % 2 ? 0xeeeeee : 0x22252c, roughness:0.4, metalness:0.3 })); van.position.set(0, 1.25, -5.5); van.castShadow = true; tent.add(van);
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.22, 0.35, 5.0), new THREE.MeshStandardMaterial({ color:tentCols[k] })); stripe.position.set(0, 1.1, -5.5); tent.add(stripe);
      }
      blocked.push([pit.x, pit.z, 26]);
    }
  }
  if (th.flora === 'forest'){
    const trunkGeo = new THREE.CylinderGeometry(0.16, 0.28, 1, 6); trunkGeo.translate(0, 0.5, 0);
    const pineGeo = mergeGeos([[new THREE.ConeGeometry(1, 0.55, 8), M4(0, 0.27)], [new THREE.ConeGeometry(0.8, 0.5, 8), M4(0, 0.55)], [new THREE.ConeGeometry(0.55, 0.45, 8), M4(0, 0.82)]]);
    const leafGeo = mergeGeos([[new THREE.IcosahedronGeometry(1, 1)], [new THREE.IcosahedronGeometry(0.75, 1), M4(0.6, 0.25, 0.2)], [new THREE.IcosahedronGeometry(0.7, 1), M4(-0.5, 0.3, -0.3)]]);
    const NT = LOWFX ? 260 : 420;
    const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color:0x5e4129, roughness:1 }), NT);
    const pines = new THREE.InstancedMesh(pineGeo, new THREE.MeshStandardMaterial({ color:0xffffff, roughness:0.95, flatShading:true }), NT);
    const broad = new THREE.InstancedMesh(leafGeo, new THREE.MeshStandardMaterial({ color:0xffffff, roughness:0.95, flatShading:true }), NT);
    const bushes = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color:0x4f8a3c, roughness:1, flatShading:true }), 220);
    let t = 0, np = 0, nb = 0, bu = 0, tries = 0;
    while (t < NT && tries < 9000){
      tries++;
      const x = BOUNDS.cx + (r() - 0.5) * 460, z = BOUNDS.cz + (r() - 0.5) * 420;
      if (!isFree(x, z, 9)) continue;
      const y = T.terrainY(x, z) - 0.1; q.setFromAxisAngle(Yax, r() * 6);
      if (r() < 0.62){
        const h = 6 + r() * 8, w = 1.8 + r() * 1.5;
        m4.compose(ps.set(x, y, z), q, sc.set(1, h * 0.25, 1)); trunks.setMatrixAt(t++, m4);
        m4.compose(ps.set(x, y + h * 0.18, z), q, sc.set(w, h, w)); pines.setMatrixAt(np, m4); pines.setColorAt(np++, cc.setHSL(0.3 + r() * 0.05, 0.45, (0.2 + r() * 0.08) * th.leafL));
      } else {
        const h = 3 + r() * 3, w = 2.2 + r() * 1.6;
        m4.compose(ps.set(x, y, z), q, sc.set(1.2, h, 1.2)); trunks.setMatrixAt(t++, m4);
        m4.compose(ps.set(x, y + h + w * 0.5, z), q, sc.set(w, w * 0.85, w)); broad.setMatrixAt(nb, m4); broad.setColorAt(nb++, cc.setHSL(0.2 + r() * 0.08, 0.5, (0.28 + r() * 0.1) * th.leafL));
      }
      if (bu < 220 && r() < 0.5){ const bx = x + (r() - 0.5) * 8, bz = z + (r() - 0.5) * 8; if (isFree(bx, bz, 3)){ const s = 0.7 + r() * 1.1; m4.compose(ps.set(bx, T.terrainY(bx, bz) + s * 0.3, bz), q, sc.set(s * 1.3, s * 0.8, s * 1.2)); bushes.setMatrixAt(bu++, m4); } }
    }
    trunks.count = t; pines.count = np; broad.count = nb; bushes.count = bu;
    for (const m of [trunks, pines, broad, bushes]){ m.castShadow = true; m.receiveShadow = true; group.add(m); }
    const ridgeMat = new THREE.MeshStandardMaterial({ color:th.ridge, roughness:1, flatShading:true, envMapIntensity:0.3 }), snowMat = new THREE.MeshStandardMaterial({ color:0xf2f6fa, roughness:0.9, flatShading:true });
    const rr = rng(21);
    for (let i = 0; i < 24; i++){
      const a = i / 24 * Math.PI * 2 + rr() * 0.2, d = 470 + rr() * 90, h = 80 + rr() * 120, rad = 80 + rr() * 70, sg = 6 + Math.floor(rr() * 3);
      const m = new THREE.Mesh(new THREE.ConeGeometry(rad, h, sg), ridgeMat); m.position.set(BOUNDS.cx + Math.cos(a) * d, h / 2 - 8, BOUNDS.cz + Math.sin(a) * d); m.rotation.y = rr() * 3; group.add(m);
      if (th.snow && h > 140){ const cap = new THREE.Mesh(new THREE.ConeGeometry(rad * 0.28, h * 0.28, sg), snowMat); cap.position.copy(m.position); cap.position.y = h - 8 - h * 0.14 + 0.5; cap.rotation.y = m.rotation.y; group.add(cap); }
    }
  }
  if (th.flora === 'desert'){
    // mesas: flat-topped rock with strata
    const strata = ctex(64, 256, (g, w, h) => { const rr = rng(41); let y = 0; while (y < h){ const bh = 4 + rr() * 18; const l = 40 + rr() * 22; g.fillStyle = `hsl(${12 + rr() * 14},${45 + rr() * 20}%,${l}%)`; g.fillRect(0, y, w, bh); y += bh; } });
    strata.repeat.set(4, 1);
    const mesaMat = new THREE.MeshStandardMaterial({ map:strata, roughness:1, flatShading:true });
    const rr = rng(22);
    for (let i = 0; i < 22; i++){
      const a = i / 22 * Math.PI * 2 + rr() * 0.25, d = 330 + rr() * 170, h = 30 + rr() * 60, rad = 30 + rr() * 60;
      const g = new THREE.CylinderGeometry(rad * (0.82 + rr() * 0.1), rad, h, 7 + Math.floor(rr() * 4), 3);
      const p = g.attributes.position; for (let v = 0; v < p.count; v++){ const yy = p.getY(v); if (Math.abs(yy) < h / 2 - 0.1){ p.setX(v, p.getX(v) * (0.9 + rr() * 0.2)); p.setZ(v, p.getZ(v) * (0.9 + rr() * 0.2)); } }
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, mesaMat); m.position.set(BOUNDS.cx + Math.cos(a) * d, h / 2 - 6, BOUNDS.cz + Math.sin(a) * d); m.rotation.y = rr() * 3; group.add(m);
    }
    // closer rock clusters
    const rock = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color:0xa0583a, roughness:1, flatShading:true }), 260);
    let nr = 0, tries = 0;
    while (nr < 260 && tries < 4000){
      tries++;
      const x = BOUNDS.cx + (r() - 0.5) * 440, z = BOUNDS.cz + (r() - 0.5) * 400; if (!isFree(x, z, 6)) continue;
      const n = 1 + Math.floor(r() * 4);
      for (let k = 0; k < n && nr < 260; k++){ const s = 0.6 + r() * (k ? 1.6 : 3.4); const xx = x + (r() - 0.5) * 4, zz = z + (r() - 0.5) * 4; q.setFromEuler(new THREE.Euler(r(), r() * 6, r())); m4.compose(ps.set(xx, T.terrainY(xx, zz) + s * 0.3, zz), q, sc.set(s, s * (0.6 + r() * 0.5), s * (0.8 + r() * 0.4))); rock.setMatrixAt(nr, m4); rock.setColorAt(nr++, cc.setHSL(0.04 + r() * 0.03, 0.45, 0.32 + r() * 0.15)); }
    }
    rock.count = nr; rock.castShadow = rock.receiveShadow = true; group.add(rock);
    // saguaro cacti
    const cactGeo = mergeGeos([
      [new THREE.CylinderGeometry(0.28, 0.32, 4.2, 10), M4(0, 2.1, 0)], [new THREE.SphereGeometry(0.28, 10, 6), M4(0, 4.2, 0)],
      [new THREE.CylinderGeometry(0.18, 0.2, 1.0, 8), M4(0.55, 1.9, 0, 0, 0, Math.PI / 2)], [new THREE.CylinderGeometry(0.18, 0.18, 1.6, 8), M4(1.0, 2.7, 0)], [new THREE.SphereGeometry(0.18, 8, 6), M4(1.0, 3.5, 0)],
      [new THREE.CylinderGeometry(0.16, 0.18, 0.8, 8), M4(-0.45, 2.5, 0, 0, 0, Math.PI / 2)], [new THREE.CylinderGeometry(0.16, 0.16, 1.1, 8), M4(-0.82, 3.0, 0)], [new THREE.SphereGeometry(0.16, 8, 6), M4(-0.82, 3.55, 0)]
    ]);
    const cact = new THREE.InstancedMesh(cactGeo, new THREE.MeshStandardMaterial({ color:0x4f7a3a, roughness:0.8 }), 140);
    const brush = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color:0x9a8a50, roughness:1, flatShading:true }), 300);
    let nc = 0, nbsh = 0; tries = 0;
    while ((nc < 140 || nbsh < 300) && tries < 6000){
      tries++;
      const x = BOUNDS.cx + (r() - 0.5) * 420, z = BOUNDS.cz + (r() - 0.5) * 380; if (!isFree(x, z, 4)) continue;
      q.setFromAxisAngle(Yax, r() * 6);
      if (nc < 140 && r() < 0.35){ const s = 0.8 + r() * 0.8; m4.compose(ps.set(x, T.terrainY(x, z) - 0.1, z), q, sc.set(s, s, s)); cact.setMatrixAt(nc++, m4); }
      else if (nbsh < 300){ const s = 0.4 + r() * 0.8; m4.compose(ps.set(x, T.terrainY(x, z) + s * 0.2, z), q, sc.set(s * 1.3, s * 0.7, s * 1.2)); brush.setMatrixAt(nbsh, m4); brush.setColorAt(nbsh++, cc.setHSL(0.12 + r() * 0.05, 0.3, 0.35 + r() * 0.12)); }
    }
    cact.count = nc; brush.count = nbsh; cact.castShadow = brush.castShadow = true; group.add(cact, brush);
  }
  if (th.flora === 'beach') beachScenery();
  if (th.outdoor){
    // grass tufts
    const green = th.tuft === 'green', tyres = th.barrier === 'tyres';
    const tuftTex = ctex(128, 128, (g, S) => { g.clearRect(0, 0, S, S); const rr = rng(8); for (let i = 0; i < 46; i++){ const x = 10 + rr() * 108, h = 50 + rr() * 70, lean = (rr() - 0.5) * 30; g.strokeStyle = green ? `hsl(${80 + rr() * 30},${45 + rr() * 20}%,${28 + rr() * 22}%)` : `hsl(${38 + rr() * 14},${35 + rr() * 20}%,${48 + rr() * 18}%)`; g.lineWidth = 2 + rr() * 2.5; g.beginPath(); g.moveTo(x, S); g.quadraticCurveTo(x + lean * 0.3, S - h * 0.5, x + lean, S - h); g.stroke(); } }, { clamp:true });
    const tuftGeo = mergeGeos([[new THREE.PlaneGeometry(1, 0.7), M4(0, 0.35, 0)], [new THREE.PlaneGeometry(1, 0.7), M4(0, 0.35, 0, 0, Math.PI / 3)], [new THREE.PlaneGeometry(1, 0.7), M4(0, 0.35, 0, 0, -Math.PI / 3)]]);
    const NTUFT = (LOWFX ? 1400 : 3600) * (green ? 1 : 0.5);
    const tufts = new THREE.InstancedMesh(tuftGeo, new THREE.MeshStandardMaterial({ map:tuftTex, alphaTest:0.45, side:THREE.DoubleSide, roughness:1 }), NTUFT);
    let nt = 0, tries = 0;
    while (nt < NTUFT && tries < NTUFT * 4){
      tries++;
      let x, z;
      if (r() < 0.65){ const i = Math.floor(r() * NS), fr = T.frameAt(i * DS), side = r() < 0.5 ? -1 : 1, d = side * (HW + SKIRT[i] + 0.4 + r() * r() * 16); x = fr.x + fr.rx * d; z = fr.z + fr.rz * d; }
      else { x = BOUNDS.cx + (r() - 0.5) * 360; z = BOUNDS.cz + (r() - 0.5) * 320; }
      if (!isFree(x, z, 0.2)) continue;
      const s = 0.45 + r() * 0.7; q.setFromAxisAngle(Yax, r() * 6); m4.compose(ps.set(x, T.terrainY(x, z) - 0.05, z), q, sc.set(s, s * (0.7 + r() * 0.5), s));
      tufts.setMatrixAt(nt++, m4);
    }
    tufts.count = nt; tufts.receiveShadow = true; group.add(tufts);

    // corner barriers (tyres in the pines, hay bales in the canyon) + tape fence
    const tyreGeo = new THREE.TorusGeometry(0.34, 0.15, 6, 12); tyreGeo.rotateX(Math.PI / 2);
    const hayTex = ctex(64, 64, (g) => { g.fillStyle = '#d8b25a'; g.fillRect(0, 0, 64, 64); const rr = rng(4); for (let i = 0; i < 300; i++){ g.strokeStyle = `rgba(${150 + rr() * 80},${110 + rr() * 60},40,.6)`; g.beginPath(); const x = rr() * 64, y = rr() * 64; g.moveTo(x, y); g.lineTo(x + (rr() - 0.5) * 12, y + (rr() - 0.5) * 4); g.stroke(); } });
    const barrier = tyres ? new THREE.InstancedMesh(tyreGeo, new THREE.MeshStandardMaterial({ color:0xffffff, roughness:0.9 }), 1500)
      : new THREE.InstancedMesh(new THREE.BoxGeometry(1.1, 0.5, 0.5), new THREE.MeshStandardMaterial({ map:hayTex, roughness:1 }), 900);
    const posts = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.05, 0.05, 1.1, 5), new THREE.MeshStandardMaterial({ color:0xf2f2f2 }), 1000);
    let ny = 0, npo = 0; const tapePts = [[], []];
    for (let i = 0; i < NS; i += 2){
      const s = i * DS, k = K[i], fr = T.frameAt(s);
      q.setFromAxisAngle(Yax, Math.atan2(fr.tx, fr.tz));
      if (Math.abs(k) > 0.022 && i % 4 === 0){
        const side = k > 0 ? -1 : 1, d = side * (HW + SKIRT[i] + 0.6), y = T.groundY(s, d);
        if (tyres) for (let h = 0; h < 3 && ny < 1500; h++){ m4.compose(ps.set(fr.x + fr.rx * d, y + 0.15 + h * 0.3, fr.z + fr.rz * d), q, sc.set(1, 1, 1)); barrier.setMatrixAt(ny, m4); barrier.setColorAt(ny++, cc.set(h === 2 && (i / 4) % 2 ? 0xe8e8e8 : (i / 4) % 6 === 0 ? 0xd7263d : 0x1b1d22)); }
        else if (ny < 900){ m4.compose(ps.set(fr.x + fr.rx * d, y + 0.25, fr.z + fr.rz * d), q, sc.set(1, 1, 1)); barrier.setMatrixAt(ny, m4); barrier.setColorAt(ny++, cc.setHSL(0.12, 0.3, 0.75 + (i % 3) * 0.08)); if (ny < 900 && i % 8 === 0){ m4.compose(ps.set(fr.x + fr.rx * d, y + 0.75, fr.z + fr.rz * d), q, sc.set(1, 1, 1)); barrier.setMatrixAt(ny, m4); barrier.setColorAt(ny++, cc.setHSL(0.12, 0.3, 0.85)); } }
      }
      if (i % 8 === 0) for (const side of [-1, 1]){
        const d = side * (HW + SKIRT[i] + 1.8), y = T.groundY(s, d);
        if (npo < 1000){ m4.compose(ps.set(fr.x + fr.rx * d, y + 0.5, fr.z + fr.rz * d), q, sc.set(1, 1, 1)); posts.setMatrixAt(npo++, m4); }
        tapePts[side < 0 ? 0 : 1].push(new THREE.Vector3(fr.x + fr.rx * d, y + 0.95, fr.z + fr.rz * d));
      }
    }
    barrier.count = ny; posts.count = npo; barrier.castShadow = barrier.receiveShadow = true; posts.castShadow = true; group.add(barrier, posts);
    const tapeMat = new THREE.LineBasicMaterial({ color:th.tape });
    for (const pts of tapePts){ pts.push(pts[0].clone()); group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), tapeMat)); }
    // ad boards on straights
    let bi = 0;
    for (let i = 0; i < NS; i += 26){
      if (Math.abs(K[i]) > 0.008) continue;
      const s = i * DS, fr = T.frameAt(s), side = (bi % 2) ? 1 : -1, d = side * (HW + SKIRT[i] + 3.2);
      const x = fr.x + fr.rx * d, z = fr.z + fr.rz * d;
      if (!isFree(x, z, 2.5)) continue;
      const y = T.terrainY(x, z);
      const b = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 1.05), boardMats[bi % boardMats.length]);
      b.position.set(x, y + 1.35, z); b.rotation.y = Math.atan2(fr.rx, fr.rz) + (side > 0 ? Math.PI : 0); b.castShadow = true; group.add(b);
      for (const o of [-1.8, 1.8]){ const lg = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.4, 0.1), legMat); lg.position.set(x + fr.tx * o, y + 0.7, z + fr.tz * o); group.add(lg); }
      bi++;
    }
    // spectators along the tape by every jump
    for (const l of LIPS){
      const s = l.f.s1 - 4, fr = T.frameAt(s), i = Math.floor(T.wrap(s) / DS);
      for (const side of [-1, 1]){
        const d = side * (HW + SKIRT[i] + 3.6), x = fr.x + fr.rx * d, z = fr.z + fr.rz * d;
        if (!isFree(x, z, 1.2)) continue;
        const grp = new THREE.Group(); grp.position.set(x, T.terrainY(x, z), z); grp.rotation.y = yawFace(-side * fr.rx, -side * fr.rz); group.add(grp);
        addCrowd(grp, 2, 12, 0.7, 0.8, 0.08, -4.2, Math.floor(s) + side, 0.8);
      }
    }
  }

  if (themeId === 'stadium'){
    // arena walls + stands all round
    const mx = 16, x0 = BOUNDS.minX - mx, x1 = BOUNDS.maxX + mx, z0 = BOUNDS.minZ - mx, z1 = BOUNDS.maxZ + mx;
    const floorY = T.terrainY(BOUNDS.cx, BOUNDS.cz);
    const wallTex = ctex(1024, 64, (g, w, h) => { const bb = BOARDS; for (let k = 0; k < 4; k++){ const b = bb[k % bb.length]; g.fillStyle = b[2]; g.fillRect(k * 256, 0, 256, h); g.fillStyle = b[3]; g.font = '900 34px "Chakra Petch", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(b[0], k * 256 + 128, h / 2 + 2); } });
    const wallMat = new THREE.MeshStandardMaterial({ map:wallTex, roughness:0.5, emissive:0xffffff, emissiveMap:wallTex, emissiveIntensity:0.25 });
    const standMat = new THREE.MeshStandardMaterial({ color:0x262a33, roughness:0.85 });
    const seatMat = new THREE.MeshStandardMaterial({ color:0x1d3f9a, roughness:0.7 });
    const sides = [[x0, z0, x1, z0], [x1, z0, x1, z1], [x1, z1, x0, z1], [x0, z1, x0, z0]];
    const rows = 12, rise = 0.62, step = 1.15;
    sides.forEach(([ax, az, bx, bz], si) => {
      const len = Math.hypot(bx - ax, bz - az), cx = (ax + bx) / 2, cz = (az + bz) / 2;
      const dx = (bx - ax) / len, dz = (bz - az) / len;
      const nx = dz, nz = -dx; // outward normal (track is inside)
      const yaw = Math.atan2(-nx, -nz);
      const sg = new THREE.Group(); sg.position.set(cx, floorY, cz); sg.rotation.y = yaw; group.add(sg);
      const wall = new THREE.Mesh(new THREE.BoxGeometry(len, 1.3, 0.3), wallMat); wall.position.set(0, 0.65, 0); wallTex.repeat.set(len / 40, 1); sg.add(wall);
      for (let k = 0; k < rows; k++){
        const h = 1.6 + k * rise;
        const st = new THREE.Mesh(new THREE.BoxGeometry(len + k * 2 * step, 0.3, step), k % 2 ? standMat : seatMat); st.position.set(0, h, -1.2 - k * step); st.receiveShadow = true; sg.add(st);
        const riser = new THREE.Mesh(new THREE.BoxGeometry(len + k * 2 * step, rise, 0.15), standMat); riser.position.set(0, h - rise / 2, -1.2 - k * step + step / 2); sg.add(riser);
      }
      const back = new THREE.Mesh(new THREE.BoxGeometry(len + rows * 2 * step + 4, 10, 0.5), standMat); back.position.set(0, 1.6 + rows * rise + 3, -1.2 - rows * step); sg.add(back);
      const cg = new THREE.Group(); cg.position.set(0, 1.75, -1.2); sg.add(cg);
      const per = Math.floor(len / 0.95);
      addCrowd(cg, LOWFX ? 5 : 8, per, 0.95, step, rise, -len / 2 + 0.4, 77 + si, LOWFX ? 0.7 : 0.8);
    });
    // light towers with glare
    const glareTex = ctex(128, 128, (g) => { const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.15, 'rgba(230,240,255,.85)'); gr.addColorStop(0.5, 'rgba(180,200,255,.2)'); gr.addColorStop(1, 'rgba(150,170,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); }, { clamp:true });
    for (const [x, z] of [[x0 - 8, z0 - 8], [x1 + 8, z0 - 8], [x1 + 8, z1 + 8], [x0 - 8, z1 + 8], [BOUNDS.cx, z0 - 10], [BOUNDS.cx, z1 + 10]]){
      const h = 34;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.8, h, 8), legMat); pole.position.set(x, floorY + h / 2, z); group.add(pole);
      const panel = new THREE.Mesh(new THREE.BoxGeometry(6, 3.4, 0.6), new THREE.MeshStandardMaterial({ color:0x111111, emissive:0xf0f6ff, emissiveIntensity:1.6 }));
      panel.position.set(x, floorY + h + 1.5, z); panel.lookAt(BOUNDS.cx, floorY, BOUNDS.cz); group.add(panel);
      const gl = new THREE.Sprite(new THREE.SpriteMaterial({ map:glareTex, transparent:true, blending:THREE.AdditiveBlending, depthWrite:false, fog:false }));
      gl.position.copy(panel.position); gl.scale.set(26, 26, 1); group.add(gl); W.glares.push(gl);
    }
    // jumbotron
    {
      const c = document.createElement('canvas'); c.width = 512; c.height = 256;
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(16, 8), new THREE.MeshBasicMaterial({ map:t, fog:false }));
      const frame = new THREE.Mesh(new THREE.BoxGeometry(17, 9, 0.6), legMat);
      const jx = BOUNDS.cx, jz = z0 - 14, jy = floorY + 20;
      frame.position.set(jx, jy, jz - 0.35); scr.position.set(jx, jy, jz); group.add(frame, scr);
      W.jumbo = { canvas:c, ctx:c.getContext('2d'), tex:t };
    }
    // tuff blocks lining every edge
    const tb = new THREE.InstancedMesh(new THREE.BoxGeometry(1.1, 0.42, 0.55), new THREE.MeshStandardMaterial({ color:0xffffff, roughness:0.7 }), 2200);
    let nb = 0;
    for (let i = 0; i < NS && nb < 2200; i += 3){
      const s = i * DS, fr = T.frameAt(s); q.setFromAxisAngle(Yax, Math.atan2(fr.tx, fr.tz));
      for (const side of [-1, 1]){
        const d = side * (HW + SKIRT[i] + 0.5), y = T.groundY(s, d);
        m4.compose(ps.set(fr.x + fr.rx * d, y + 0.2, fr.z + fr.rz * d), q, sc.set(1, 1, 1)); tb.setMatrixAt(nb, m4);
        tb.setColorAt(nb++, cc.set(((i / 3) | 0) % 2 ? 0xffd23f : 0xf4f4f4));
      }
    }
    tb.count = nb; tb.castShadow = tb.receiveShadow = true; group.add(tb);
    W.fireworksAt = [[x0 + 10, z0 + 6], [x1 - 10, z0 + 6], [x0 + 10, z1 - 6], [x1 - 10, z1 - 6]].map(([x, z]) => [x, floorY + 2, z]);
  }

  /* ---- start: arch, line, gates ---- */
  {
    const fr = T.frameAt(0), yaw0 = Math.atan2(fr.tx, fr.tz), y0 = T.surfY(0);
    const stripeTex = ctex(256, 256, (g, S) => { for (let i = 0; i < 16; i++){ g.fillStyle = i % 2 ? '#ffffff' : '#d7263d'; g.fillRect(i * 16, 0, 16, S); } });
    stripeTex.repeat.set(3, 1);
    const arch = new THREE.Mesh(new THREE.TorusGeometry(HW + 2.4, 0.55, 12, 40, Math.PI), new THREE.MeshStandardMaterial({ map:stripeTex, roughness:0.45 }));
    arch.position.set(fr.x, y0, fr.z); arch.rotation.y = yaw0; arch.castShadow = true; group.add(arch);
    const archBan = new THREE.Mesh(new THREE.PlaneGeometry(7, 1.5), new THREE.MeshStandardMaterial({ map:boardTex('DSDA MX', '', '#0a1628', '#ffd23f'), side:THREE.DoubleSide }));
    archBan.position.set(fr.x, y0 + HW + 1.6, fr.z); archBan.rotation.y = yaw0 + Math.PI; group.add(archBan);
    const chk = ctex(64, 64, g => { for (let x = 0; x < 8; x++) for (let y = 0; y < 2; y++){ g.fillStyle = (x + y) % 2 ? '#fff' : '#111'; g.fillRect(x * 8, y * 32, 8, 32); } }, { clamp:true });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(HW * 2, 1.0), new THREE.MeshStandardMaterial({ map:chk, roughness:0.8, polygonOffset:true, polygonOffsetFactor:-2 }));
    line.rotation.order = 'YXZ'; line.rotation.set(-Math.PI / 2, yaw0, 0); line.position.set(fr.x, y0 + 0.04, fr.z); line.receiveShadow = true; group.add(line);
    const gateStripe = ctex(128, 128, (g, S) => { g.fillStyle = '#c9ced6'; g.fillRect(0, 0, S, S); g.fillStyle = '#ffd23f'; for (let i = -4; i < 8; i++){ g.beginPath(); g.moveTo(i * 32, S); g.lineTo(i * 32 + 16, S); g.lineTo(i * 32 + 16 + S * 0.5, 0); g.lineTo(i * 32 + S * 0.5, 0); g.fill(); } });
    const gs = T.frameAt(2.0), gy0 = T.surfY(2.0), gateMat = new THREE.MeshStandardMaterial({ map:gateStripe, roughness:0.4, metalness:0.6 });
    for (let k = 0; k < 4; k++){
      const d = -(HW - 0.95) + k * (2 * (HW - 0.95) / 3);
      const pivot = new THREE.Group(); pivot.position.set(gs.x + gs.rx * d, gy0 + 0.02, gs.z + gs.rz * d); pivot.rotation.order = 'YXZ'; pivot.rotation.y = yaw0;
      const plate = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.62, 0.06), gateMat); plate.position.y = 0.31; plate.castShadow = true; pivot.add(plate);
      group.add(pivot); W.startGates.push(pivot);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(HW * 2 + 0.6, 0.12, 0.25), new THREE.MeshStandardMaterial({ color:0xc9ced6, roughness:0.4, metalness:0.7 }));
    beam.position.set(gs.x, gy0 + 0.06, gs.z); beam.rotation.y = yaw0; group.add(beam);
  }

  /* ---- feature signs, lip flags, flag marshals ---- */
  {
    const flagMat = new THREE.MeshStandardMaterial({ color:0xffd23f, side:THREE.DoubleSide, emissive:0x3a2a00 });
    const marshalBody = mergeGeos([[new THREE.BoxGeometry(0.3, 0.8, 0.2), M4(0, 0.4, 0)], [new THREE.BoxGeometry(0.44, 0.6, 0.28), M4(0, 1.1, 0)], [new THREE.SphereGeometry(0.15, 8, 6), M4(0, 1.55, 0)]]);
    const vestMat = new THREE.MeshStandardMaterial({ color:0xff7a1a, roughness:0.7, emissive:0x301000 });
    for (const f of FEATURES){
      const s = f.lip ? f.s0 - 16 : f.s0 - 8, fs = T.frameAt(s), sd = HW + SKIRT[Math.floor(T.wrap(s) / DS)] + 2.4;
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 0.9), new THREE.MeshStandardMaterial({ map:boardTex(f.name, '', '#0a1628', '#ffd23f'), side:THREE.DoubleSide, emissive:th.night ? 0x222222 : 0x000000 }));
      sign.position.set(fs.x + fs.rx * sd, T.groundY(s, sd) + 2.3, fs.z + fs.rz * sd); sign.rotation.y = Math.atan2(fs.tx, fs.tz) + Math.PI; group.add(sign);
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2, 0.12), legMat); leg.position.copy(sign.position); leg.position.y -= 1.3; group.add(leg);
      if (!f.lip) continue;
      const fl = T.frameAt(f.lip);
      for (const side of [-1, 1]){
        const d = side * (HW + 0.6), y = T.groundY(f.lip, d);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.8, 5), legMat); pole.position.set(fl.x + fl.rx * d, y + 0.9, fl.z + fl.rz * d); group.add(pole);
        const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.45), flagMat); flag.position.set(pole.position.x - fl.tx * 0.35, y + 1.55, pole.position.z - fl.tz * 0.35); flag.rotation.y = Math.atan2(fl.rx, fl.rz); group.add(flag);
        W.flags.push({ m:flag, base:flag.rotation.y, ph:Math.random() * 6 });
      }
      // marshal at the landing, waving a flag
      const ls = f.s1 - 5, lf = T.frameAt(ls), li = Math.floor(T.wrap(ls) / DS), md = (HW + SKIRT[li] + 1.0);
      const mg = new THREE.Group(); mg.position.set(lf.x + lf.rx * md, T.groundY(ls, md), lf.z + lf.rz * md); mg.rotation.y = yawFace(-lf.rx, -lf.rz); group.add(mg);
      mg.add(new THREE.Mesh(marshalBody, vestMat));
      const arm = new THREE.Group(); arm.position.set(0.25, 1.35, 0); mg.add(arm);
      const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.1, 4), legMat); stick.position.y = 0.55; arm.add(stick);
      const mflag = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.42), new THREE.MeshStandardMaterial({ color:0xffd23f, side:THREE.DoubleSide, emissive:0x2a2000 })); mflag.position.set(0, 0.95, 0.3); mflag.rotation.y = Math.PI / 2; arm.add(mflag);
      W.marshals.push({ arm, ph:Math.random() * 6 });
    }
  }

  /* ---- tyre ruts (instanced dark quads laid down by every bike) ---- */
  {
    const SK = LOWFX ? 1600 : 3600;
    const g = new THREE.PlaneGeometry(0.17, 0.62); g.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color:th.night ? 0x1a0f08 : 0x2c1a0c, transparent:true, opacity:0.32, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-4, polygonOffsetUnits:-4 });
    const mesh = new THREE.InstancedMesh(g, mat, SK); mesh.count = 0; mesh.frustumCulled = false; mesh.renderOrder = 1; group.add(mesh);
    let head = 0, used = 0;
    const e = new THREE.Euler(0, 0, 0, 'YXZ');
    W.addRut = (x, y, z, yaw, pitch, roll) => {
      e.set(-pitch, yaw, roll); q.setFromEuler(e);
      m4.compose(ps.set(x, y + 0.02, z), q, sc.set(1, 1, 1)); mesh.setMatrixAt(head, m4);
      head = (head + 1) % SK; used = Math.min(SK, used + 1); mesh.count = used; mesh.instanceMatrix.needsUpdate = true;
    };
    W.clearRuts = () => { head = 0; used = 0; mesh.count = 0; };
  }

  /* ---- beach: ocean all round the island, palms, umbrellas, pale rocks ---- */
  function beachScenery(){
    const sea = new THREE.Mesh(new THREE.CircleGeometry(2400, 64), new THREE.MeshStandardMaterial({ color:wet ? 0x3d5a66 : 0x1a8fb8, roughness:wet ? 0.35 : 0.12, metalness:0.15, envMapIntensity:1.3 }));
    sea.rotation.x = -Math.PI / 2; sea.position.set(BOUNDS.cx, 0.3, BOUNDS.cz); group.add(sea); W.sea = sea;
    // palms: a leaning trunk of stacked segments + a crown of drooping fronds
    const segs = []; for (let k = 0; k < 6; k++) segs.push([new THREE.CylinderGeometry(0.17 - k * 0.012, 0.2 - k * 0.012, 1.25, 7), M4(k * k * 0.035, 0.62 + k * 1.2, 0, 0, 0, -k * 0.045)]);
    const trunkGeo = mergeGeos(segs);
    const fr = []; for (let k = 0; k < 8; k++){ const g = new THREE.ConeGeometry(0.42, 3.4, 4, 1); g.scale(1, 1, 0.18); g.translate(0, 1.7, 0); g.rotateX(Math.PI / 2 - 0.55 - (k % 2) * 0.25); g.rotateY(k / 8 * Math.PI * 2); fr.push([g, M4(1.0, 7.4, 0)]); }
    fr.push([new THREE.SphereGeometry(0.35, 8, 6), M4(1.0, 7.3, 0)]);
    const crownGeo = mergeGeos(fr);
    const NP = LOWFX ? 90 : 160;
    const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color:0x8a6a46, roughness:1, flatShading:true }), NP);
    const crowns = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ color:0xffffff, roughness:0.9, flatShading:true, side:THREE.DoubleSide }), NP);
    const rocks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ color:0xd8ccb4, roughness:1, flatShading:true }), 120);
    let np = 0, nr = 0, tries = 0;
    while ((np < NP || nr < 120) && tries < 8000){
      tries++;
      const x = BOUNDS.cx + (r() - 0.5) * 460, z = BOUNDS.cz + (r() - 0.5) * 420; if (!isFree(x, z, 6)) continue;
      const y = T.terrainY(x, z); if (y < 0.7) continue;   // not in the sea
      q.setFromAxisAngle(Yax, r() * 6);
      if (np < NP && r() < 0.6){ const sc0 = 0.8 + r() * 0.5; m4.compose(ps.set(x, y - 0.1, z), q, sc.set(sc0, sc0, sc0)); trunks.setMatrixAt(np, m4); crowns.setMatrixAt(np, m4); crowns.setColorAt(np++, cc.setHSL(0.27 + r() * 0.06, 0.55, (0.3 + r() * 0.08) * (wet ? 0.8 : 1))); }
      else if (nr < 120){ const s0 = 0.4 + r() * 1.4; q.setFromEuler(new THREE.Euler(r(), r() * 6, r())); m4.compose(ps.set(x, y + s0 * 0.2, z), q, sc.set(s0 * 1.3, s0 * 0.7, s0)); rocks.setMatrixAt(nr++, m4); }
    }
    trunks.count = crowns.count = np; rocks.count = nr;
    for (const m of [trunks, crowns, rocks]){ m.castShadow = true; m.receiveShadow = true; group.add(m); }
    // beach umbrellas by the start straight
    const cols = [0xff4d6d, 0xffd23f, 0x00b4d8, 0xffffff, 0x2ca34a];
    let nu = 0; tries = 0;
    while (nu < 14 && tries < 600){
      tries++;
      const i = Math.floor(r() * NS), f = T.frameAt(i * DS), side = r() < 0.5 ? -1 : 1, d = side * (HW + SKIRT[i] + 6 + r() * 10), x = f.x + f.rx * d, z = f.z + f.rz * d;
      if (!isFree(x, z, 2)) continue;
      const y = T.terrainY(x, z), u = new THREE.Group(); u.position.set(x, y, z); group.add(u);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.4, 5), legMat); pole.position.y = 1.2; u.add(pole);
      const top = new THREE.Mesh(new THREE.ConeGeometry(1.4, 0.55, 10, 1, true), new THREE.MeshStandardMaterial({ color:cols[nu % cols.length], roughness:0.7, side:THREE.DoubleSide })); top.position.y = 2.4; top.castShadow = true; u.add(top);
      blocked.push([x, z, 2.5]); nu++;
    }
  }

  /* ---- rain: streaks that follow the camera + glossy puddles on the track ---- */
  if (wet){
    const N = LOWFX ? 700 : 1600, BX = 34, BY = 22;
    const pos = new Float32Array(N * 6), seed = new Float32Array(N * 3), rr = rng(77);
    for (let i = 0; i < N; i++){ seed[i * 3] = (rr() * 2 - 1) * BX; seed[i * 3 + 1] = rr() * BY; seed[i * 3 + 2] = (rr() * 2 - 1) * BX; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color:0xc8d4e0, transparent:true, opacity:0.38, depthWrite:false, fog:false }));
    lines.frustumCulled = false; group.add(lines);
    let fall = 0;
    W.rainUpdate = (cam, dt) => {
      fall += dt * 24;
      const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
      for (let i = 0; i < N; i++){
        let x = seed[i * 3], y = seed[i * 3 + 1] - fall, z = seed[i * 3 + 2];
        y = ((y % BY) + BY) % BY - BY * 0.4;
        x = ((x - cx) % (2 * BX) + 3 * BX) % (2 * BX) - BX; z = ((z - cz) % (2 * BX) + 3 * BX) % (2 * BX) - BX;   // world-anchored, wrapped round the camera
        const o = i * 6; pos[o] = cx + x; pos[o + 1] = cy + y; pos[o + 2] = cz + z; pos[o + 3] = cx + x + 0.12; pos[o + 4] = cy + y - 0.9; pos[o + 5] = cz + z + 0.05;
      }
      g.attributes.position.needsUpdate = true;
    };
    // puddles (flat, mirror-ish) on flat, unbanked bits of track
    const PN = 34, pg = new THREE.CircleGeometry(1, 18); pg.rotateX(-Math.PI / 2);
    const pm = new THREE.InstancedMesh(pg, new THREE.MeshStandardMaterial({ color:0x2a2c2e, roughness:0.04, metalness:0.3, envMapIntensity:1.8, transparent:true, opacity:0.8, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2 }), PN);
    let n = 0, tries = 0; const pr = rng(55);
    while (n < PN && tries < 2000){
      tries++;
      const s0 = pr() * T.L, i = Math.floor(s0 / DS);
      if (Math.abs(BANK[i]) > 0.06 || T.inFeature(s0, 6) || s0 < 30) continue;
      const d = (pr() * 2 - 1) * HW * 0.7, f = T.frameAt(s0), y = T.groundY(s0, d);
      q.setFromAxisAngle(Yax, Math.atan2(f.tx, f.tz)); m4.compose(ps.set(f.x + f.rx * d, y + 0.03, f.z + f.rz * d), q, sc.set(0.7 + pr() * 1.2, 1, 1.2 + pr() * 2.2)); pm.setMatrixAt(n++, m4);
    }
    pm.count = n; pm.receiveShadow = true; pm.renderOrder = 2; group.add(pm);
  }
  W.wet = wet;

  /* ---- per-frame animation ---- */
  const am4 = new THREE.Matrix4(), aq = new THREE.Quaternion(), as = new THREE.Vector3(), ap = new THREE.Vector3(), ae = new THREE.Euler();
  let frameNo = 0;
  W.update = (dt, t, excite) => {
    frameNo++;
    const every = LOWFX ? 4 : 2;
    for (let ci = 0; ci < W.crowds.length; ci++){
      if ((frameNo + ci) % every) continue;
      const c = W.crowds[ci];
      for (let i = 0; i < c.n; i++){
        const [x, y, z, ph, hs, tw] = c.base[i];
        const hop = Math.max(0, Math.sin(t * (6 + hs * 2) + ph)) * (0.03 + excite * 0.25);
        ae.set(0, tw + Math.sin(t * 1.3 + ph) * 0.15, 0); aq.setFromEuler(ae);
        as.set(1, hs, 1); am4.compose(ap.set(x, y + hop, z), aq, as); c.mesh.setMatrixAt(i, am4);
      }
      c.mesh.instanceMatrix.needsUpdate = true;
    }
    for (const f of W.flags) f.m.rotation.y = f.base + Math.sin(t * 5 + f.ph) * 0.35;
    for (const m of W.marshals) m.arm.rotation.z = Math.sin(t * (4 + excite * 6) + m.ph) * (0.5 + excite * 0.4);
    for (const g of W.glares){ const s = 24 + Math.sin(t * 13 + g.id) * 0.6; g.scale.set(s, s, 1); }
  };

  W.dispose = () => {
    scene.remove(group);
    const seen = new Set();
    group.traverse(o => {
      if (o.geometry && o.geometry !== people && !seen.has(o.geometry)){ seen.add(o.geometry); o.geometry.dispose(); }
      const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      for (const m of ms){ if (seen.has(m)) continue; seen.add(m); for (const k of ['map', 'normalMap', 'emissiveMap']) if (m[k] && !seen.has(m[k])){ seen.add(m[k]); m[k].dispose(); } m.dispose(); }
    });
    if (W.envMap) W.envMap.dispose();
  };
  return W;
}
