/* TRACK MX — core: math, noise, geometry helpers, track definitions + track builder */
import * as THREE from 'three';

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const fmt = t => (t >= 60 ? Math.floor(t / 60) + ':' + (t % 60).toFixed(2).padStart(5, '0') : t.toFixed(2));
export const ord = n => n + (['TH', 'ST', 'ND', 'RD'][(n % 100 > 10 && n % 100 < 14) ? 0 : (n % 10 < 4 ? n % 10 : 0)] || 'TH');
export function rng(seed){ return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

const PERM = new Uint8Array(512);
{ const r = rng(1337), p = [...Array(256).keys()]; for (let i = 255; i > 0; i--){ const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; } for (let i = 0; i < 512; i++) PERM[i] = p[i & 255]; }
export function vnoise(x, y){
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const h = (a, b) => PERM[(PERM[a & 255] + (b & 255)) & 511] / 255;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return lerp(lerp(h(xi, yi), h(xi + 1, yi), u), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), u), v);
}
export const fbm = (x, y) => vnoise(x, y) * 0.55 + vnoise(x * 2.1, y * 2.1) * 0.28 + vnoise(x * 4.3, y * 4.3) * 0.17;

export function mergeGeos(list){
  const pos = [], nor = [], uv = [], idx = []; let off = 0;
  for (const [g0, m] of list){
    const g = g0.index ? g0.clone() : g0.clone(); if (m) g.applyMatrix4(m);
    const p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv;
    for (let i = 0; i < p.count; i++){ pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); uv.push(u ? u.getX(i) : 0, u ? u.getY(i) : 0); }
    if (g.index) for (let i = 0; i < g.index.count; i++) idx.push(g.index.getX(i) + off); else for (let i = 0; i < p.count; i++) idx.push(i + off);
    off += p.count; g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  out.setIndex(idx); return out;
}
export const M4 = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));

export function canvasTex(w, h, draw, opts = {}){
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (!opts.linear) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = opts.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  t.anisotropy = opts.aniso || 4;
  return t;
}
export function heightToNormal(hgt, S, strength){
  const c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'); const img = g.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++){
    const hL = hgt[y * S + (x - 1 + S) % S], hR = hgt[y * S + (x + 1) % S], hU = hgt[((y - 1 + S) % S) * S + x], hD = hgt[((y + 1) % S) * S + x];
    let nx = (hL - hR) * strength, ny = (hU - hD) * strength, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const o = (y * S + x) * 4; img.data[o] = (nx * 0.5 + 0.5) * 255; img.data[o + 1] = (ny * 0.5 + 0.5) * 255; img.data[o + 2] = (nz * 0.5 + 0.5) * 255; img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}

/* =====================================================================
   TRACKS
   feature tuples: ['rollers', s0, count, len, h, name]
                   ['table',   s0, up, top, down, h, name]
                   ['double',  s0, up, gap, face, down, h, name]
   ===================================================================== */
export const G = 18;
export const DS = 0.5;
export const TRACKS = [
  {
    id:'pine', name:'PINE VALLEY', tag:'DAY · FOREST · ROLLING HILLS', theme:'pine', laps:3, hw:3.8, designV:18,
    ctrl:[[0,0],[40,0],[80,0],[102,6],[112,24],[102,42],[80,48],[50,48],[20,48],[-2,56],[-10,72],[-2,88],[20,96],[55,96],[90,96],[118,92],[136,74],[140,50],[140,20],[132,-12],[112,-30],[80,-34],[40,-34],[10,-34],[-14,-33],[-29,-23],[-31,-9],[-20,-1]],
    elev:[[2.2,1,0.6],[1.1,2,2.1]], elevBase:3.5,
    features:[['rollers',26,6,5,0.55,'WHOOPS'],['rollers',186,3,8,0.8,'ROLLERS'],['table',334,8,13,12,2.4,'TABLETOP'],['double',455,8,11,2.4,11,2.2,'DOUBLE'],['table',578,9,15,14,3.0,'BIG TABLE']],
    terrain:{ hills:26, rim:40 },
    medals:{ gold:105, silver:111, bronze:119 }
  },
  {
    id:'canyon', name:'RED CANYON', tag:'SUNSET · DESERT · BIG AIR', theme:'canyon', laps:2, hw:4.0, designV:19,
    ctrl:[[0,0],[60,0],[110,4],[138,24],[140,52],[122,72],[92,76],[70,64],[58,44],[40,34],[16,40],[4,62],[12,88],[40,104],[90,110],[140,108],[178,96],[196,68],[196,30],[186,-6],[160,-30],[120,-40],[70,-40],[30,-36],[-4,-28],[-24,-14],[-20,-1]],
    elev:[[3.2,1,0.3],[1.6,3,1.2]], elevBase:5,
    features:[['rollers',36,3,9,0.8,'ROLLERS'],['table',440,9,16,14,3.2,'MESA TABLE'],['double',492,8,12,2.4,11,2.4,'DOUBLE'],['rollers',608,6,5,0.6,'WHOOPS'],['double',746,9,14,2.6,12,2.8,'TRIPLE'],['table',806,9,14,13,3.0,'TABLETOP']],
    terrain:{ hills:18, rim:30 },
    medals:{ gold:89, silver:94, bronze:101 }
  },
  {
    id:'stadium', name:'NIGHT STADIUM', tag:'SUPERCROSS · UNDER THE LIGHTS', theme:'stadium', laps:3, hw:3.6, designV:16,
    ctrl:[[0,0],[40,0],[70,0],[90,0],[98.5,3.5],[102,12],[98.5,20.5],[90,24],[60,24],[30,24],[20,24],[11.5,27.5],[8,36],[11.5,44.5],[20,48],[50,48],[90,48],[98.5,51.5],[102,60],[98.5,68.5],[90,72],[50,72],[10,72],[-12,72],[-20.5,68.5],[-24,60],[-24,36],[-24,12],[-20.5,3.5],[-12,0]],
    elev:[[0.3,1,0]], elevBase:0.6,
    features:[['table',44,7,9,9,1.8,'TABLETOP'],['double',142,8,14,2.4,10,2.6,'TRIPLE'],['rollers',248,8,5,0.6,'WHOOPS'],['rollers',356,3,7,1.1,'RHYTHM'],['double',392,8,11,2.4,10,2.2,'DOUBLE'],['rollers',476,2,8,0.7,'ROLLERS']],
    terrain:{ hills:0, rim:0 },
    medals:{ gold:80, silver:85, bronze:91 }
  },
  {
    id:'hollow', name:'MUDDY HOLLOW', tag:'DUSK · DEEP WOODS · RAIN & RUTS', theme:'hollow', laps:3, hw:3.6, designV:14, weather:'rain',
    ctrl:[[0,0],[50,0],[80,0],[92,6],[96,18],[88,30],[70,34],[50,36],[38,44],[36,58],[46,68],[64,70],[96,70],[120,66],[136,54],[146,36],[160,24],[178,24],[188,36],[188,56],[180,76],[170,96],[168,116],[156,130],[132,134],[96,134],[60,134],[30,128],[8,114],[-6,94],[-10,70],[-18,48],[-24,26],[-20,8],[-10,1]],
    elev:[[2.6,1,0.4],[1.4,3,1.0]], elevBase:4,
    features:[['rollers',22,6,5,0.6,'WHOOPS'],['double',218,8,11,2.4,11,2.3,'LOG DOUBLE'],['table',508,8,13,12,2.6,'MUD TABLE'],['rollers',550,3,5,0.7,'STUTTERS']],
    terrain:{ hills:30, rim:40 },
    medals:{ gold:110, silver:117, bronze:125 }
  },
  {
    id:'coast', name:'SURF SANDS', tag:'MIDDAY · ISLAND BEACH · DEEP SAND', theme:'coast', laps:2, hw:4.2, designV:19,
    ctrl:[[0,0],[60,0],[120,0],[160,10],[180,36],[172,66],[146,80],[110,78],[84,90],[78,116],[96,140],[136,150],[186,148],[226,132],[244,100],[240,60],[230,24],[220,-10],[196,-36],[156,-48],[100,-50],[50,-48],[10,-42],[-18,-28],[-26,-10],[-14,0]],
    elev:[[1.2,1,0.2],[0.6,2,1.5]], elevBase:3,
    features:[['rollers',30,4,9,0.7,'SAND ROLLERS'],['table',408,9,16,14,3.0,'DUNE TABLE'],['double',578,9,13,2.6,12,2.6,'TRIPLE'],['double',730,8,12,2.4,11,2.4,'DOUBLE'],['table',800,10,18,15,3.4,'BIG KICKER'],['rollers',852,5,5,0.55,'WHOOPS']],
    terrain:{ hills:6, rim:-14 },
    medals:{ gold:91, silver:96, bronze:103 }
  }
];
export const trackById = id => TRACKS.find(t => t.id === id) || TRACKS[0];

export function buildTrack(def){
  const HW = def.hw, FENCE = HW + 5.5;
  const curve = new THREE.CatmullRomCurve3(def.ctrl.map(p => new THREE.Vector3(p[0], 0, p[1])), true, 'centripetal');
  const L = curve.getLength();
  const NS = Math.ceil(L / DS);
  const SX = new Float32Array(NS + 1), SZ = new Float32Array(NS + 1), TX = new Float32Array(NS + 1), TZ = new Float32Array(NS + 1);
  const K = new Float32Array(NS + 1), BASE = new Float32Array(NS + 1), PROF = new Float32Array(NS + 1), BANK = new Float32Array(NS + 1), SKIRT = new Float32Array(NS + 1);
  const v = new THREE.Vector3(), t = new THREE.Vector3();
  for (let i = 0; i <= NS; i++){
    const u = (i % NS) / NS;
    curve.getPointAt(u, v); curve.getTangentAt(u, t);
    SX[i] = v.x; SZ[i] = v.z;
    const n = Math.hypot(t.x, t.z); TX[i] = t.x / n; TZ[i] = t.z / n;
  }
  const raw = new Float32Array(NS + 1);
  for (let i = 0; i <= NS; i++){
    const a = (i - 2 + NS) % NS, b = (i + 2) % NS;
    let d = Math.atan2(TZ[b], TX[b]) - Math.atan2(TZ[a], TX[a]);
    while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    raw[i] = d / (4 * DS);
  }
  for (let i = 0; i <= NS; i++){
    let sum = 0, w = 0;
    for (let k = -8; k <= 8; k++){ const ww = 9 - Math.abs(k); sum += raw[(i + k + NS) % NS] * ww; w += ww; }
    K[i] = sum / w;
    BANK[i] = clamp(def.designV * def.designV * K[i] / G, -0.6, 0.6);
    const s = i * DS;
    let b = def.elevBase;
    for (const [A, n, ph] of def.elev) b += A * Math.sin(2 * Math.PI * n * s / L + ph);
    BASE[i] = b;
  }
  const FEATURES = [];
  for (const f of def.features){
    const [type, s0] = f;
    if (type === 'rollers'){ const [, , n, len, h, name] = f; FEATURES.push({ type, s0, s1:s0 + n * len, n, len, h, name }); }
    else if (type === 'table'){ const [, , up, top, down, h, name] = f; FEATURES.push({ type, s0, lip:s0 + up, s1:s0 + up + top + down, up, top, down, h, name }); }
    else if (type === 'double'){ const [, , up, gap, face, down, h, name] = f; FEATURES.push({ type, s0, lip:s0 + up, s1:s0 + up + gap + face + down, up, gap, face, down, h, name }); }
  }
  function featureHeight(s){
    for (const f of FEATURES){
      if (s < f.s0 || s > f.s1) continue;
      const x = s - f.s0;
      if (f.type === 'rollers') return f.h * 0.5 * (1 - Math.cos(2 * Math.PI * x / f.len));
      if (f.type === 'table'){
        if (x < f.up) return f.h * Math.pow(x / f.up, 1.25);
        if (x < f.up + f.top) return f.h;
        return f.h * 0.5 * (1 + Math.cos(Math.PI * (x - f.up - f.top) / f.down));
      }
      if (f.type === 'double'){
        if (x < f.up) return f.h * Math.pow(x / f.up, 1.25);
        if (x < f.up + f.gap) return 0;
        if (x < f.up + f.gap + f.face) return f.h * smooth(0, 1, (x - f.up - f.gap) / f.face);
        return f.h * 0.5 * (1 + Math.cos(Math.PI * (x - f.up - f.gap - f.face) / f.down));
      }
    }
    return 0;
  }
  { const b0 = BANK.slice();
    for (let i = 0; i <= NS; i++){
      let sum = 0, w = 0;
      for (let k = -20; k <= 20; k++){ const ww = 21 - Math.abs(k); sum += b0[(i + k + NS) % NS] * ww; w += ww; }
      let b = sum / w; const s = i * DS;
      for (const f of FEATURES){ const m = Math.min(smooth(f.s0 - 13, f.s0 - 3, s), 1 - smooth(f.s1 + 1, f.s1 + 9, s)); b *= 1 - m; }
      BANK[i] = b;
    }
    BANK[NS] = BANK[0];
  }
  for (let i = 0; i <= NS; i++){ PROF[i] = featureHeight(i * DS); SKIRT[i] = 1.4 + PROF[i] * 1.5 + Math.abs(BANK[i]) * HW * 2.2; }
  const LIPS = FEATURES.filter(f => f.lip).map(f => ({ s:f.lip, name:f.name, f }));

  const wrap = s => { s %= L; return s < 0 ? s + L : s; };
  const idxf = s => { const f = wrap(s) / DS; const i = Math.floor(f); return [Math.min(i, NS - 1), f - i]; };
  const samp = (arr, s) => { const [i, f] = idxf(s); return arr[i] + (arr[i + 1] - arr[i]) * f; };
  const surfY = s => samp(BASE, s) + samp(PROF, s);
  const surfSlope = s => { const [i] = idxf(s); return ((BASE[i + 1] + PROF[i + 1]) - (BASE[i] + PROF[i])) / DS; };
  function groundY(s, d){
    const top = surfY(s), tb = samp(BANK, s), dc = clamp(d, -HW, HW);
    const edge = top - dc * tb + HW * Math.abs(tb);
    if (Math.abs(d) <= HW) return edge;
    const tt = clamp((Math.abs(d) - HW) / samp(SKIRT, s), 0, 1);
    return lerp(edge, Math.min(edge, samp(BASE, s) - 0.35), tt * tt * (3 - 2 * tt));
  }
  function frameAt(s){
    const [i, f] = idxf(s);
    let tx = TX[i] + (TX[i + 1] - TX[i]) * f, tz = TZ[i] + (TZ[i + 1] - TZ[i]) * f;
    const n = Math.hypot(tx, tz); tx /= n; tz /= n;
    return { x:SX[i] + (SX[i + 1] - SX[i]) * f, z:SZ[i] + (SZ[i + 1] - SZ[i]) * f, tx, tz, rx:-tz, rz:tx };
  }
  function lipAhead(sTot, range = 40){
    const s = wrap(sTot); let lip = null;
    for (const l of LIPS){ let ds = l.s - s; if (ds < -2) ds += L; if (ds >= -2 && ds < range && (!lip || ds < lip.ds)) lip = { ...l, ds }; }
    return lip;
  }
  const onDeck = s => { for (const f of FEATURES) if (f.type === 'table' && s >= f.lip + 0.3 && s <= f.lip + f.top) return true; return false; };
  const inFeature = (s, pad = 0) => { for (const f of FEATURES) if (s > f.s0 - pad && s < f.s1 + pad) return f; return null; };

  let a = 1e9, b = -1e9, c = 1e9, d = -1e9;
  for (let i = 0; i < NS; i++){ a = Math.min(a, SX[i]); b = Math.max(b, SX[i]); c = Math.min(c, SZ[i]); d = Math.max(d, SZ[i]); }
  const BOUNDS = { cx:(a + b) / 2, cz:(c + d) / 2, w:b - a, h:d - c, minX:a, maxX:b, minZ:c, maxZ:d };
  function nearestSample(x, z, stride = 4){
    let best = 1e18, bi = 0;
    for (let i = 0; i < NS; i += stride){ const dx = SX[i] - x, dz = SZ[i] - z, dd = dx * dx + dz * dz; if (dd < best){ best = dd; bi = i; } }
    if (stride > 1) for (let i = bi - stride; i <= bi + stride; i++){ const j = (i + NS) % NS; const dx = SX[j] - x, dz = SZ[j] - z, dd = dx * dx + dz * dz; if (dd < best){ best = dd; bi = j; } }
    return { i:bi, d:Math.sqrt(best) };
  }
  const TER = def.terrain;
  function terrainY(x, z, n = nearestSample(x, z, 6)){
    const hills = (fbm(x * 0.012, z * 0.012) - 0.45) * TER.hills + (fbm(x * 0.05, z * 0.05) - 0.5) * (TER.hills ? 2.5 : 0);
    const far = Math.hypot(x - BOUNDS.cx, z - BOUNDS.cz);
    const rim = smooth(170, 360, far) * TER.rim * (0.6 + fbm(x * 0.006, z * 0.006));
    const base = BASE[n.i] - 0.42, foot = HW + SKIRT[n.i];
    const y = lerp(base, base + hills * 0.5 + rim, smooth(foot, foot + 26, n.d));
    return n.d < foot ? Math.min(y, base) : y;
  }
  const clearOfTrack = (x, z, m) => { const n = nearestSample(x, z, 6); return n.d > HW + SKIRT[n.i] + m; };
  // grip-limited corner speed at s (used by the AI and the "BRAKE" coach)
  const cornerLimit = (s, mu) => { const k = Math.abs(samp(K, s)); if (k < 0.004) return 99; const bank = Math.abs(samp(BANK, s)); return Math.sqrt((mu + G * bank * 1.5) / k); };

  return { def, HW, FENCE, L, NS, DS, SX, SZ, TX, TZ, K, BASE, PROF, BANK, SKIRT, FEATURES, LIPS, BOUNDS,
    wrap, samp, surfY, surfSlope, groundY, frameAt, lipAhead, onDeck, inFeature, nearestSample, terrainY, clearOfTrack, cornerLimit };
}
