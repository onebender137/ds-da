/* TRACK MX — dirt bike + rider models, IK posing, tricks, crash tumble */
import * as THREE from 'three';
import { lerp, clamp, mergeGeos, M4 } from './core.js?v=3';

const V2 = (x, y) => new THREE.Vector2(x, y);
function smoothShape(pts, n = 44){
  const c = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(p[0], p[1], 0)), true, 'centripetal');
  return new THREE.Shape(c.getPoints(n).map(p => V2(p.x, p.y)));
}
const polyShape = pts => new THREE.Shape(pts.map(p => V2(p[0], p[1])));
// extrude a side profile (shape x = forward z, shape y = up) across the bike's width
function extrude(shape, width, bevel = 0.012){
  const depth = Math.max(0.002, width - 2 * bevel);
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled:bevel > 0, bevelThickness:bevel, bevelSize:bevel, bevelSegments:2, curveSegments:6 });
  g.translate(0, 0, -depth / 2); g.rotateY(-Math.PI / 2); return g;
}
const tubeAlong = (pts, r, seg = 24, closed = false) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p)), closed, 'centripetal'), seg, r, 7, closed);
function cylBetween(a, b, r1, r2 = r1, seg = 8){
  const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b), len = va.distanceTo(vb);
  const g = new THREE.CylinderGeometry(r2, r1, len, seg);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), vb.clone().sub(va).normalize());
  g.applyQuaternion(q); const m = va.clone().lerp(vb, 0.5); g.translate(m.x, m.y, m.z); return g;
}
const boxAt = (w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) => { const g = new THREE.BoxGeometry(w, h, d); g.applyMatrix4(M4(x, y, z, rx, ry, rz)); return g; };

export const SHARED = {
  tire: new THREE.MeshStandardMaterial({ color:0x141518, roughness:0.95 }),
  rim: new THREE.MeshStandardMaterial({ color:0x1d1f24, roughness:0.3, metalness:0.9 }),
  alu: new THREE.MeshStandardMaterial({ color:0xb9bec6, roughness:0.32, metalness:0.9 }),
  steel: new THREE.MeshStandardMaterial({ color:0x9aa0a8, roughness:0.25, metalness:1 }),
  chrome: new THREE.MeshStandardMaterial({ color:0xeef2f6, roughness:0.12, metalness:1 }),
  gold: new THREE.MeshStandardMaterial({ color:0xd9a530, roughness:0.28, metalness:0.95 }),
  mag: new THREE.MeshStandardMaterial({ color:0x8a7a52, roughness:0.4, metalness:0.8 }),
  black: new THREE.MeshStandardMaterial({ color:0x121317, roughness:0.6 }),
  seat: new THREE.MeshStandardMaterial({ color:0x17181c, roughness:0.85 }),
  engine: new THREE.MeshStandardMaterial({ color:0x2c2f35, roughness:0.42, metalness:0.75 }),
  goggle: new THREE.MeshStandardMaterial({ color:0x1a2a40, roughness:0.04, metalness:1, envMapIntensity:2 }),
  glove: new THREE.MeshStandardMaterial({ color:0x24272e, roughness:0.75 }),
  bootBlack: new THREE.MeshStandardMaterial({ color:0x1b1c20, roughness:0.6 }),
  rad: null
};
{
  const c = document.createElement('canvas'); c.width = 64; c.height = 64; const g = c.getContext('2d');
  g.fillStyle = '#1a1c20'; g.fillRect(0, 0, 64, 64); g.fillStyle = '#3a3e46'; for (let y = 2; y < 64; y += 6) g.fillRect(0, y, 64, 2);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  SHARED.rad = new THREE.MeshStandardMaterial({ map:t, roughness:0.6, metalness:0.5 });
}

/* ---------- shared bike geometry (built once) ---------- */
let BG = null;
function bikeGeo(){
  if (BG) return BG;
  BG = {};
  const WR = 0.41;
  { // knobby tire + rim/spokes/hub
    const parts = [[new THREE.TorusGeometry(0.305, 0.09, 12, 36), M4(0, 0, 0, 0, Math.PI / 2, 0)]];
    for (let i = 0; i < 36; i++){
      const a = i / 36 * Math.PI * 2, off = (i % 2 ? 0.035 : -0.035);
      parts.push([new THREE.BoxGeometry(0.075, 0.032, 0.05), M4(off, Math.sin(a) * 0.392, Math.cos(a) * 0.392, Math.PI / 2 - a, 0, 0)]);
      if (i % 2 === 0) parts.push([new THREE.BoxGeometry(0.03, 0.03, 0.04), M4(0, Math.sin(a + 0.08) * 0.392, Math.cos(a + 0.08) * 0.392, Math.PI / 2 - a, 0, 0)]);
    }
    BG.tire = mergeGeos(parts);
    const rp = [[new THREE.TorusGeometry(0.235, 0.022, 6, 32), M4(0, 0, 0, 0, Math.PI / 2, 0)], [new THREE.CylinderGeometry(0.05, 0.05, 0.16, 12), M4(0, 0, 0, 0, 0, Math.PI / 2)]];
    for (let i = 0; i < 18; i++){ const a = i / 18 * Math.PI * 2 + (i % 2) * 0.1; rp.push([new THREE.CylinderGeometry(0.0045, 0.0045, 0.19, 3), M4(i % 2 ? 0.035 : -0.035, Math.sin(a) * 0.14, Math.cos(a) * 0.14, Math.PI / 2 - a, 0, 0)]); }
    BG.rim = mergeGeos(rp);
    BG.disc = new THREE.CylinderGeometry(0.12, 0.12, 0.007, 24); BG.disc.rotateZ(Math.PI / 2);
    BG.sprocket = new THREE.CylinderGeometry(0.115, 0.115, 0.01, 20); BG.sprocket.rotateZ(Math.PI / 2);
    BG.WR = WR;
  }
  // frame: twin-spar cradle + subframe
  const fp = s => [[s, 1.0, 0.46], [s * 1.2, 0.74, 0.37], [s * 1.25, 0.46, 0.27], [s * 1.2, 0.31, 0.06], [s, 0.36, -0.16], [s, 0.62, -0.22], [s, 0.86, -0.2], [s * 1.2, 0.97, 0.12], [s, 1.03, 0.44]];
  BG.frame = mergeGeos([
    [tubeAlong(fp(0.07), 0.022, 40)], [tubeAlong(fp(-0.07), 0.022, 40)],
    [cylBetween([0.07, 0.86, -0.2], [0.08, 0.97, -0.78], 0.015)], [cylBetween([-0.07, 0.86, -0.2], [-0.08, 0.97, -0.78], 0.015)],
    [cylBetween([0.07, 0.62, -0.22], [0.08, 0.93, -0.72], 0.013)], [cylBetween([-0.07, 0.62, -0.22], [-0.08, 0.93, -0.72], 0.013)],
    [cylBetween([0, 1.08, 0.48], [0, 0.94, 0.53], 0.045, 0.045, 12)]
  ]);
  BG.swing = mergeGeos([
    [extrude(polyShape([[-0.12, 0.5], [-0.74, 0.45], [-0.76, 0.38], [-0.12, 0.38]]), 0.035, 0.006), M4(0.105)],
    [extrude(polyShape([[-0.12, 0.5], [-0.74, 0.45], [-0.76, 0.38], [-0.12, 0.38]]), 0.035, 0.006), M4(-0.105)],
    [boxAt(0.24, 0.06, 0.08, 0, 0.44, -0.2)]
  ]);
  BG.engine = mergeGeos([
    [extrude(smoothShape([[0.25, 0.62], [0.28, 0.44], [0.18, 0.3], [-0.02, 0.27], [-0.15, 0.35], [-0.16, 0.56], [0.03, 0.67]]), 0.25, 0.02)],
    [boxAt(0.2, 0.2, 0.17, 0, 0.76, 0.16, -0.35)],
    [boxAt(0.22, 0.07, 0.19, 0, 0.9, 0.2, -0.35)],
    ...[0, 1, 2, 3, 4].map(k => [boxAt(0.245, 0.01, 0.2, 0, 0.69 + k * 0.035, 0.155 + k * 0.012, -0.35)]),
    [boxAt(0.16, 0.12, 0.2, 0, 0.6, -0.1)]
  ]);
  BG.covers = mergeGeos([
    [new THREE.CylinderGeometry(0.11, 0.11, 0.035, 20), M4(-0.135, 0.44, 0.04, 0, 0, Math.PI / 2)],
    [new THREE.CylinderGeometry(0.085, 0.085, 0.03, 18), M4(0.13, 0.4, -0.03, 0, 0, Math.PI / 2)]
  ]);
  BG.rads = mergeGeos([[boxAt(0.045, 0.3, 0.2, 0.15, 0.82, 0.33, -0.2, 0.18)], [boxAt(0.045, 0.3, 0.2, -0.15, 0.82, 0.33, -0.2, -0.18)]]);
  const exPts = [[0.02, 0.86, 0.3], [0.08, 0.74, 0.42], [0.15, 0.56, 0.38], [0.18, 0.5, 0.18], [0.18, 0.56, -0.12], [0.2, 0.74, -0.36]];
  BG.exhaust = tubeAlong(exPts, 0.034, 40);
  BG.muffler = mergeGeos([[cylBetween([0.2, 0.74, -0.34], [0.215, 0.95, -0.86], 0.068, 0.062, 16)]]);
  BG.mufflerTip = cylBetween([0.215, 0.95, -0.86], [0.218, 0.97, -0.92], 0.04, 0.04, 12);
  BG.tank = extrude(smoothShape([[0.44, 1.07], [0.34, 1.13], [0.1, 1.1], [0.02, 0.99], [0.08, 0.9], [0.38, 0.93]]), 0.3, 0.03);
  BG.seat = extrude(smoothShape([[0.2, 1.08], [0.02, 1.115], [-0.5, 1.075], [-0.82, 1.055], [-0.82, 1.0], [-0.3, 0.99], [0.2, 1.0]]), 0.23, 0.03);
  BG.rearFender = extrude(smoothShape([[-0.22, 1.0], [-0.62, 1.01], [-1.13, 1.13], [-1.18, 1.09], [-0.62, 0.95], [-0.22, 0.93]]), 0.25, 0.012);
  BG.frontFender = extrude(smoothShape([[0.48, 0.93], [0.72, 0.965], [1.02, 0.9], [1.17, 0.81], [1.16, 0.78], [0.98, 0.845], [0.72, 0.9], [0.48, 0.885]]), 0.18, 0.01);
  BG.airbox = boxAt(0.22, 0.2, 0.36, 0, 0.88, -0.45);
  BG.shroudShape = smoothShape([[0.64, 1.05], [0.46, 1.13], [0.14, 1.07], [0.1, 0.88], [0.25, 0.68], [0.52, 0.71], [0.62, 0.88]]);
  BG.panelShape = smoothShape([[-0.26, 1.0], [-0.78, 1.03], [-0.88, 0.87], [-0.64, 0.7], [-0.3, 0.74]]);
  // forks + controls (in the steering frame: z forward, axis tilted with rake)
  const head = new THREE.Vector3(0, 1.03, 0.46), axle = new THREE.Vector3(0, WR, 0.78);
  const fd = axle.clone().sub(head).normalize();
  const at = t => head.clone().addScaledVector(fd, t);
  const tTop = -0.12, tMid = 0.32, tAxle = axle.distanceTo(head);
  const P = (v, x) => [x, v.y, v.z];
  BG.forkUp = mergeGeos([[cylBetween(P(at(tTop), 0.1), P(at(tMid), 0.1), 0.034, 0.034, 12)], [cylBetween(P(at(tTop), -0.1), P(at(tMid), -0.1), 0.034, 0.034, 12)]]);
  BG.forkLow = mergeGeos([[cylBetween(P(at(tMid - 0.02), 0.1), P(at(tAxle), 0.1), 0.028, 0.03, 12)], [cylBetween(P(at(tMid - 0.02), -0.1), P(at(tAxle), -0.1), 0.028, 0.03, 12)]]);
  BG.forkGuard = mergeGeos([[cylBetween(P(at(tMid + 0.04), 0.125), P(at(tAxle - 0.08), 0.125), 0.018, 0.024, 8)], [cylBetween(P(at(tMid + 0.04), -0.125), P(at(tAxle - 0.08), -0.125), 0.018, 0.024, 8)]]);
  const clampAt = (t) => { const p = at(t); const g = new THREE.BoxGeometry(0.3, 0.045, 0.1); g.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.atan2(fd.z, -fd.y) * 0)); g.translate(p.x, p.y, p.z); return g; };
  BG.clamps = mergeGeos([[clampAt(-0.06)], [clampAt(0.08)]]);
  const bar = [[-0.4, 1.22, 0.38], [-0.2, 1.2, 0.42], [0.2, 1.2, 0.42], [0.4, 1.22, 0.38]];
  BG.bars = mergeGeos([[tubeAlong(bar, 0.014, 16)], [cylBetween([0, 1.07, 0.47], [0, 1.2, 0.42], 0.02)], [cylBetween([0, 1.07, 0.47], [-0.06, 1.19, 0.425], 0.015)], [cylBetween([0, 1.07, 0.47], [0.06, 1.19, 0.425], 0.015)]]);
  BG.grips = mergeGeos([[cylBetween([-0.43, 1.225, 0.375], [-0.31, 1.215, 0.395], 0.022, 0.022, 10)], [cylBetween([0.31, 1.215, 0.395], [0.43, 1.225, 0.375], 0.022, 0.022, 10)]]);
  BG.barPad = boxAt(0.16, 0.05, 0.05, 0, 1.235, 0.425);
  const hg = extrude(smoothShape([[0.1, 0.02], [0.02, 0.05], [-0.06, 0.02], [-0.02, -0.02], [0.08, -0.03]]), 0.07, 0.008);
  BG.guards = mergeGeos([[hg, M4(-0.39, 1.235, 0.43, 0, 0.3, 0)], [hg, M4(0.39, 1.235, 0.43, 0, -0.3, 0)]]);
  BG.shock = cylBetween([0, 0.55, -0.3], [0, 0.95, -0.18], 0.05, 0.05, 12);
  BG.shockRod = cylBetween([0, 0.5, -0.32], [0, 1.0, -0.16], 0.018, 0.018, 8);
  BG.chain = mergeGeos([[boxAt(0.015, 0.012, 0.8, 0.12, 0.52, -0.33, 0.03)], [boxAt(0.015, 0.012, 0.8, 0.12, 0.31, -0.33, -0.05)]]);
  BG.pegs = mergeGeos([[boxAt(0.09, 0.025, 0.05, 0.19, 0.47, -0.04)], [boxAt(0.09, 0.025, 0.05, -0.19, 0.47, -0.04)]]);
  BG.head = { head, fd, at };
  return BG;
}

/* ---------- textures ---------- */
function tex(w, h, draw){ const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; }
function numberFont(g, size){ g.font = `900 ${size}px "Chakra Petch", "Arial Black", system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; }
function shroudTex(cfg, mirror){
  // shape space: z 0.1..0.64, y 0.68..1.13 → texture covers that box
  const t = tex(256, 220, (g, W, H) => {
    g.fillStyle = cfg.color; g.fillRect(0, 0, W, H);
    g.fillStyle = cfg.color2; g.beginPath(); g.moveTo(0, H * 0.72); g.lineTo(W, H * 0.38); g.lineTo(W, H * 0.58); g.lineTo(0, H * 0.92); g.fill();
    g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(0, H * 0.66); g.lineTo(W, H * 0.32); g.lineTo(W, H * 0.37); g.lineTo(0, H * 0.71); g.fill();
    numberFont(g, 70); g.lineWidth = 8; g.strokeStyle = cfg.color2; g.strokeText(String(cfg.num), W * 0.56, H * 0.36); g.fillStyle = cfg.numColor || '#fff'; g.fillText(String(cfg.num), W * 0.56, H * 0.36);
    g.font = '900 22px "Chakra Petch", system-ui, sans-serif'; g.fillStyle = '#fff'; g.globalAlpha = 0.9; g.fillText('DSDA', W * 0.36, H * 0.86); g.globalAlpha = 1;
  });
  const z0 = 0.08, w = 0.6, y0 = 0.66, h = 0.5;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  if (mirror){ t.repeat.set(-1 / w, 1 / h); t.offset.set((z0 + w) / w, -y0 / h); }
  else { t.repeat.set(1 / w, 1 / h); t.offset.set(-z0 / w, -y0 / h); }
  return t;
}
function panelTex(cfg, mirror){
  const t = tex(256, 180, (g, W, H) => {
    g.fillStyle = cfg.plate || '#f4f4f2'; g.fillRect(0, 0, W, H);
    g.fillStyle = cfg.color; g.fillRect(0, H * 0.82, W, H * 0.18);
    numberFont(g, 112); g.fillStyle = cfg.plateNum || '#111'; g.fillText(String(cfg.num), W * 0.5, H * 0.46);
  });
  const z0 = -0.9, w = 0.66, y0 = 0.68, h = 0.37;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  if (mirror){ t.repeat.set(-1 / w, 1 / h); t.offset.set((z0 + w) / w, -y0 / h); }
  else { t.repeat.set(1 / w, 1 / h); t.offset.set(-z0 / w, -y0 / h); }
  return t;
}
function frontPlateTex(cfg){
  return tex(160, 140, (g, W, H) => {
    g.clearRect(0, 0, W, H);
    g.fillStyle = cfg.plate || '#f4f4f2'; g.beginPath(); g.roundRect(6, 6, W - 12, H - 12, 34); g.fill();
    g.fillStyle = cfg.color; g.beginPath(); g.roundRect(6, 6, W - 12, 26, [34, 34, 4, 4]); g.fill();
    numberFont(g, 86); g.fillStyle = cfg.plateNum || '#111'; g.fillText(String(cfg.num), W / 2, H * 0.6);
  });
}
function jerseyTex(cfg0){
  const cfg = { ...cfg0, color:cfg0.jersey || cfg0.color, color2:cfg0.jersey2 || cfg0.color2 };   // riding gear can differ from the plastics
  return tex(512, 256, (g, W, H) => {
    g.fillStyle = cfg.color; g.fillRect(0, 0, W, H);
    g.fillStyle = cfg.color2; g.fillRect(0, H * 0.06, W, H * 0.12); g.fillRect(0, H * 0.86, W, H * 0.14);
    g.fillStyle = '#ffffff'; g.globalAlpha = 0.85; g.fillRect(W * 0.2, 0, W * 0.04, H); g.fillRect(W * 0.76, 0, W * 0.04, H); g.globalAlpha = 1;
    numberFont(g, 120); g.lineWidth = 10; g.strokeStyle = cfg.color2; g.strokeText(String(cfg.num), W * 0.5, H * 0.5); g.fillStyle = cfg.numColor || '#fff'; g.fillText(String(cfg.num), W * 0.5, H * 0.5);
    g.font = '900 30px "Chakra Petch", system-ui, sans-serif'; g.fillStyle = cfg.numColor || '#fff'; g.fillText(cfg.short || cfg.name, W * 0.5, H * 0.18 + 22);
    g.font = '900 34px "Chakra Petch", system-ui, sans-serif'; g.fillText('DSDA', W * 0.02 + 40, H * 0.45); g.fillText('DSDA', W * 0.98 - 40, H * 0.45);
  });
}
function helmetTex(cfg){
  return tex(256, 128, (g, W, H) => {
    g.fillStyle = cfg.helmet || cfg.color; g.fillRect(0, 0, W, H);
    g.fillStyle = cfg.helmet2 || cfg.color2; g.fillRect(W * 0.21, 0, W * 0.08, H); g.fillRect(W * 0.71, 0, W * 0.08, H);
    g.fillStyle = '#fff'; g.fillRect(W * 0.235, 0, W * 0.03, H); g.fillRect(W * 0.735, 0, W * 0.03, H);
    g.fillStyle = cfg.color; g.fillRect(0, H * 0.62, W, H * 0.1);
  });
}

/* ---------- rider geometry (shared) ---------- */
let RG = null;
function riderGeo(){
  if (RG) return RG;
  RG = {};
  RG.chest = new THREE.LatheGeometry([V2(0.001, 0), V2(0.15, 0.0), V2(0.165, 0.1), V2(0.19, 0.3), V2(0.2, 0.42), V2(0.17, 0.52), V2(0.08, 0.58), V2(0.001, 0.585)], 20);
  RG.chest.scale(1, 1, 0.74);
  RG.hips = new THREE.SphereGeometry(0.16, 14, 10); RG.hips.scale(1.05, 0.72, 0.85);
  RG.helmet = new THREE.SphereGeometry(0.165, 24, 18); RG.helmet.scale(1, 1.04, 1.16);
  RG.chin = extrude(smoothShape([[0.08, -0.02], [0.2, -0.06], [0.23, -0.13], [0.16, -0.19], [0.04, -0.17]]), 0.2, 0.025);
  RG.peak = extrude(smoothShape([[0.04, 0.15], [0.26, 0.135], [0.31, 0.1], [0.12, 0.1]]), 0.26, 0.01);
  RG.goggle = new THREE.BoxGeometry(0.22, 0.07, 0.05);
  RG.strap = new THREE.TorusGeometry(0.17, 0.012, 6, 28); RG.strap.rotateX(Math.PI / 2); RG.strap.scale(1, 1, 1.15);
  RG.neck = new THREE.TorusGeometry(0.1, 0.04, 8, 18); RG.neck.rotateX(Math.PI / 2);
  RG.shoulder = new THREE.SphereGeometry(0.075, 12, 8);
  RG.upperArm = new THREE.CylinderGeometry(0.048, 0.06, 1, 10);
  RG.foreArm = new THREE.CylinderGeometry(0.04, 0.05, 1, 10);
  RG.elbow = new THREE.SphereGeometry(0.052, 10, 8);
  RG.glove = new THREE.SphereGeometry(0.05, 10, 8); RG.glove.scale(1, 0.85, 1.3);
  RG.thigh = new THREE.CylinderGeometry(0.07, 0.092, 1, 12);
  RG.shin = new THREE.CylinderGeometry(0.055, 0.065, 1, 10);
  RG.knee = new THREE.SphereGeometry(0.08, 12, 8); RG.knee.scale(1, 1.2, 0.9);
  RG.boot = extrude(smoothShape([[-0.07, 0.0], [0.17, 0.0], [0.2, 0.05], [0.07, 0.11], [0.065, 0.36], [-0.075, 0.36], [-0.09, 0.12]], 30), 0.13, 0.02);
  RG.buckles = mergeGeos([0.14, 0.22, 0.3].map(y => [new THREE.BoxGeometry(0.15, 0.018, 0.03), M4(0, y, 0.07)]));
  RG.sole = boxAt(0.12, 0.03, 0.27, 0, 0.012, 0.05);
  return RG;
}

/* ---------- build ---------- */
export function buildRacerModel(cfg, ghost){
  const B = bikeGeo(), RGG = riderGeo();
  const gm = ghost ? new THREE.MeshBasicMaterial({ color:0x9fd8ff, transparent:true, opacity:0.3, depthWrite:false }) : null;
  const std = (o) => gm || new THREE.MeshStandardMaterial(o);
  const plastic = std({ color:cfg.color, roughness:0.3, envMapIntensity:1.2 });
  const plastic2 = std({ color:cfg.color2, roughness:0.4 });
  const decalR = gm || new THREE.MeshStandardMaterial({ map:shroudTex(cfg, true), roughness:0.3, envMapIntensity:1.2 });
  const decalL = gm || new THREE.MeshStandardMaterial({ map:shroudTex(cfg, false), roughness:0.3, envMapIntensity:1.2 });
  const panelR = gm || new THREE.MeshStandardMaterial({ map:panelTex(cfg, true), roughness:0.4 });
  const panelL = gm || new THREE.MeshStandardMaterial({ map:panelTex(cfg, false), roughness:0.4 });
  const plateMat = gm || new THREE.MeshStandardMaterial({ map:frontPlateTex(cfg), roughness:0.4, transparent:true, alphaTest:0.5 });
  const jersey = gm || new THREE.MeshStandardMaterial({ map:jerseyTex(cfg), roughness:0.8 });
  const pants = std({ color:cfg.pants || cfg.color2, roughness:0.8 });
  const helmet = gm || new THREE.MeshStandardMaterial({ map:helmetTex(cfg), roughness:0.2, metalness:0.05, envMapIntensity:1.4 });
  const helmetSolid = std({ color:cfg.helmet || cfg.color, roughness:0.22, envMapIntensity:1.3 });
  const boot = std({ color:cfg.boot || 0xf2f2ef, roughness:0.45 });
  const M = (k) => gm || SHARED[k];
  const mesh = (g, m, p) => { const o = new THREE.Mesh(g, m); (p).add(o); return o; };

  const rig = new THREE.Group();
  const bikeQ = new THREE.Group(); rig.add(bikeQ);
  const bike = new THREE.Group(); bikeQ.add(bike);
  const wheels = [];
  for (const z of [-0.74, 0.78]){
    const w = new THREE.Group(); w.position.set(0, B.WR, z);
    mesh(B.tire, M('tire'), w); mesh(B.rim, M('rim'), w);
    const disc = mesh(B.disc, M('steel'), w); disc.position.x = z > 0 ? 0.075 : -0.07;
    if (z < 0){ const sp = mesh(B.sprocket, M('gold'), w); sp.position.x = 0.12; }
    w.rotation.order = 'YXZ'; bike.add(w); wheels.push(w);
  }
  const chassis = new THREE.Group(); bike.add(chassis);
  const C = (g, m) => mesh(g, m, chassis);
  C(B.frame, M('alu')); C(B.engine, M('engine')); C(B.covers, M('mag')); C(B.rads, M('rad'));
  C(B.exhaust, M('chrome')); C(B.muffler, M('alu')); C(B.mufflerTip, M('black'));
  C(B.tank, plastic); C(B.seat, M('seat')); C(B.rearFender, plastic); C(B.airbox, M('black'));
  C(B.shock, gm || new THREE.MeshStandardMaterial({ color:cfg.spring || 0xe8b400, roughness:0.35, metalness:0.4 })); C(B.shockRod, M('chrome'));
  C(B.chain, M('black')); C(B.pegs, M('steel'));
  for (const sd of [1, -1]){
    const sh = new THREE.Mesh(extrude(B.shroudShape, 0.024, 0.008), [sd > 0 ? decalL : decalR, plastic]);
    sh.position.x = sd * 0.185; sh.rotation.y = sd * 0.1; chassis.add(sh);
    const pn = new THREE.Mesh(extrude(B.panelShape, 0.02, 0.006), [sd > 0 ? panelL : panelR, plastic]);
    pn.position.x = sd * 0.14; pn.rotation.y = -sd * 0.04; chassis.add(pn);
  }
  // swingarm pivots with the rear wheel
  const swing = new THREE.Group(); swing.position.set(0, 0.44, -0.14); chassis.add(swing);
  { const s = new THREE.Mesh(B.swing, M('alu')); s.position.set(0, -0.44, 0.14); swing.add(s); }
  // steering assembly
  const steer = new THREE.Group(); steer.position.copy(B.head.head); chassis.add(steer);
  const sa = new THREE.Group(); sa.position.copy(B.head.head).multiplyScalar(-1); steer.add(sa);
  for (const [g, m] of [[B.forkUp, M('gold')], [B.forkLow, M('chrome')], [B.forkGuard, plastic2], [B.clamps, M('alu')], [B.bars, M('alu')], [B.grips, M('black')], [B.barPad, plastic2], [B.guards, plastic], [B.frontFender, plastic]]) mesh(g, m, sa);
  { const pl = new THREE.Mesh(new THREE.PlaneGeometry(0.27, 0.24), plateMat); pl.position.set(0, 1.04, 0.57); pl.rotation.x = -0.42; sa.add(pl); }
  const exhaustTip = new THREE.Object3D(); exhaustTip.position.set(0.218, 0.98, -0.95); chassis.add(exhaustTip);

  // rider
  const rider = new THREE.Group(); rig.add(rider);
  const pelvis = new THREE.Group(); rider.add(pelvis);
  mesh(RGG.hips, pants, pelvis);
  const torso = new THREE.Group(); pelvis.add(torso);
  { const ch = mesh(RGG.chest, jersey, torso); ch.position.y = 0.02; ch.rotation.y = 0; }
  mesh(RGG.neck, M('black'), torso).position.set(0, 0.585, 0.0);
  const shoulders = [];
  for (const sd of [1, -1]){ const s = mesh(RGG.shoulder, jersey, torso); s.position.set(sd * 0.19, 0.49, 0); shoulders.push(s); }
  const head = new THREE.Group(); head.position.set(0, 0.72, 0.03); torso.add(head);
  mesh(RGG.helmet, helmet, head);
  mesh(RGG.chin, helmetSolid, head);
  mesh(RGG.peak, plastic2 === gm ? gm : helmetSolid, head);
  mesh(RGG.goggle, M('goggle'), head).position.set(0, 0.02, 0.175);
  mesh(RGG.strap, M('black'), head).position.y = 0.02;
  const limbs = {};
  for (const sd of [1, -1]){
    const k = sd > 0 ? 'L' : 'R';
    limbs['ua' + k] = mesh(RGG.upperArm, jersey, rider); limbs['fa' + k] = mesh(RGG.foreArm, jersey, rider);
    limbs['el' + k] = mesh(RGG.elbow, jersey, rider); limbs['hand' + k] = mesh(RGG.glove, M('glove'), rider);
    limbs['th' + k] = mesh(RGG.thigh, pants, rider); limbs['sh' + k] = mesh(RGG.shin, pants, rider);
    limbs['knee' + k] = mesh(RGG.knee, plastic2, rider);
    const b = new THREE.Group(); rider.add(b); mesh(RGG.boot, boot, b); mesh(RGG.buckles, M('bootBlack'), b); mesh(RGG.sole, M('bootBlack'), b);
    limbs['boot' + k] = b;
  }
  let flame = null;
  if (!ghost){
    const t = tex(64, 64, (g) => { const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(230,252,255,1)'); gr.addColorStop(0.3, 'rgba(70,200,255,.9)'); gr.addColorStop(1, 'rgba(30,80,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); });
    flame = new THREE.Sprite(new THREE.SpriteMaterial({ map:t, transparent:true, blending:THREE.AdditiveBlending, depthWrite:false }));
    flame.visible = false; exhaustTip.add(flame);
  }
  rig.traverse(o => { if (o.isMesh){ o.castShadow = !ghost; o.receiveShadow = false; } });
  rig.userData = { bikeQ, bike, chassis, wheels, swing, steer, rider, pelvis, torso, head, limbs, exhaustTip, flame, ghost, gm };
  return rig;
}

/* ---------- posing ---------- */
export const TRICKS = {
  n: { name:'NO-HANDER', pts:260, key:'NONE' },
  u: { name:'SUPERMAN', pts:420, key:'↑' },
  d: { name:'HEEL CLICKER', pts:360, key:'↓' },
  l: { name:'WHIP', pts:320, key:'←' },
  r: { name:'WHIP', pts:320, key:'→' }
};
const SIT = { hip:[0, 1.17, -0.3], lean:0.5 };
const STAND = { hip:[0, 1.43, -0.15], lean:0.82 };
const GRIP = { L:[0.37, 1.215, 0.39], R:[-0.37, 1.215, 0.39] };
const PEG = { L:[0.19, 0.5, -0.04], R:[-0.19, 0.5, -0.04] };
const POSE_TRICK = {
  n: { hip:[0, 1.32, -0.2], lean:0.28, handL:[0.72, 2.05, 0.05], handR:[-0.72, 2.05, 0.05] },
  u: { hip:[0, 1.47, -0.6], lean:1.42, footL:[0.26, 1.42, -1.48], footR:[-0.26, 1.42, -1.48] },
  d: { hip:[0, 1.2, -0.14], lean:-0.1, footL:[0.06, 1.46, 0.72], footR:[-0.06, 1.46, 0.72] },
  l: { hip:[-0.1, 1.38, -0.2], lean:0.6, whip:1 },
  r: { hip:[0.1, 1.38, -0.2], lean:0.6, whip:-1 },
  w: { hip:[0, 1.4, -0.24], lean:0.12, handR:[-0.4, 2.42, 0.12] }   // finish line: standing tall, fist up
};
const _v = { d:new THREE.Vector3(), p:new THREE.Vector3(), up:new THREE.Vector3(0, 1, 0), t:new THREE.Vector3() };
function ik(A, B, l1, l2, hint, outJ, outB){
  const d = _v.d.copy(B).sub(A); let dist = d.length(); d.divideScalar(dist || 1);
  dist = clamp(dist, Math.abs(l1 - l2) + 0.01, l1 + l2 - 0.002);
  outB.copy(A).addScaledVector(d, dist);
  const a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist), h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const perp = _v.p.copy(hint).addScaledVector(d, -hint.dot(d)).normalize();
  outJ.copy(A).addScaledVector(d, a).addScaledVector(perp, h);
}
function seg(mesh, a, b){ const len = a.distanceTo(b); mesh.position.copy(a).lerp(b, 0.5); mesh.scale.set(1, len, 1); mesh.quaternion.setFromUnitVectors(_v.up, _v.t.copy(b).sub(a).normalize()); }
const tA = new THREE.Vector3(), tB = new THREE.Vector3(), tJ = new THREE.Vector3(), tE = new THREE.Vector3(), tH = new THREE.Vector3(), tF = new THREE.Vector3(), tX = new THREE.Vector3();
const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _m = new THREE.Matrix4();
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const mixA = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/* o: { trick, ext, susp, wheel, stand, crouch, corner, steer, roll, crash } */
export function poseModel(R, o){
  const u = R.userData;
  const susp = o.susp || 0;
  u.chassis.position.y = -susp * 0.12;
  u.swing.rotation.x = -susp * 0.12;
  for (const w of u.wheels) w.rotation.x = o.wheel || 0;
  u.wheels[1].rotation.y = clamp(o.steer || 0, -1, 1) * 0.25;
  u.steer.rotation.set(0, 0, 0); u.steer.rotateOnAxis(tX.set(0, -0.86, 0.5).normalize(), clamp(o.steer || 0, -1, 1) * 0.28);
  const crash = o.crash;
  const tr = !crash && o.trick ? POSE_TRICK[o.trick] : null, e = tr ? o.ext : 0;
  const whip = tr && tr.whip ? tr.whip * e : 0;
  if (!crash){ u.bikeQ.rotation.set(0, whip * 0.95, whip * 0.75, 'YXZ'); u.rider.position.set(0, 0, 0); u.rider.rotation.set(0, 0, 0); }
  if (crash) _q.identity(); else _q.copy(u.bikeQ.quaternion);
  const onBike = (a) => v3(a).add(tX.set(0, -susp * 0.12, 0)).applyQuaternion(_q);
  const st = clamp(o.stand ?? 1, 0, 1), cr = o.crouch || 0;
  let hip = mixA(SIT.hip, STAND.hip, st), lean = lerp(SIT.lean, STAND.lean, st);
  hip[1] -= cr * 0.2 + susp * 0.12; lean += cr * 0.2;
  if (tr){ hip = mixA(hip, tr.hip, e); lean = lerp(lean, tr.lean, e); }
  if (crash){ hip = [0, 0.55, 0]; lean = 0.15 + Math.sin(o.crash * 9) * 0.3; }
  u.pelvis.position.set(hip[0], hip[1], hip[2]);
  u.pelvis.rotation.set(0, 0, crash ? 0 : (o.roll || 0) * 0.25);
  u.torso.rotation.set(lean - (crash ? 0 : 0), 0, 0);
  u.head.rotation.set(crash ? 0.3 : -lean * 0.85 + 0.12, 0, 0);
  const cor = o.corner || 0;
  for (const sd of [1, -1]){
    const k = sd > 0 ? 'L' : 'R';
    // arms
    let hand;
    if (crash) hand = v3([sd * 0.62, hip[1] + 0.35 + Math.sin(o.crash * 7 + sd) * 0.2, hip[2] + 0.25]);
    else if (tr && tr['hand' + k]) hand = v3(mixA(onBike(GRIP[k]).toArray(), tr['hand' + k], e));
    else hand = onBike(GRIP[k]);
    const sh = tA.set(sd * 0.19, 0.49, 0).applyEuler(_e.set(lean, 0, 0)).add(u.pelvis.position);
    ik(sh, hand, 0.32, 0.31, tH.set(sd * 0.9, -0.15, -0.4), tJ, tE);
    seg(u.limbs['ua' + k], sh, tJ); seg(u.limbs['fa' + k], tJ, tE);
    u.limbs['el' + k].position.copy(tJ); u.limbs['hand' + k].position.copy(tE);
    u.limbs['hand' + k].quaternion.copy(_q);
    // legs
    let foot, footTrick = tr && tr['foot' + k];
    if (crash) foot = v3([sd * 0.38, hip[1] - 0.75, hip[2] - 0.35 + Math.sin(o.crash * 8 - sd) * 0.2]);
    else if (footTrick) foot = v3(mixA(onBike(PEG[k]).toArray(), footTrick, e));
    else {
      foot = onBike(PEG[k]);
      const out = Math.max(0, -sd * cor) * (1 - e); // inside foot comes off the peg and forward in corners
      if (out > 0.01){ foot.lerp(tF.set(sd * 0.46, 0.3, 0.5), out); }
    }
    const hp = tB.set(sd * 0.11, -0.05, 0).add(u.pelvis.position);
    ik(hp, foot, 0.46, 0.47, tH.set(sd * 0.25, 0.1, 1), tJ, tE);
    seg(u.limbs['th' + k], hp, tJ); seg(u.limbs['sh' + k], tJ, tE);
    u.limbs['knee' + k].position.copy(tJ); u.limbs['knee' + k].quaternion.copy(u.limbs['sh' + k].quaternion);
    const bootG = u.limbs['boot' + k]; bootG.position.copy(tE);
    const up = tF.copy(tJ).sub(tE).normalize();
    const fwd = tX.set(0, 0, 1).applyQuaternion(_q); fwd.addScaledVector(up, -fwd.dot(up)).normalize();
    const right = tA.copy(up).cross(fwd);
    _m.makeBasis(right, up, fwd); bootG.quaternion.setFromRotationMatrix(_m);
    bootG.position.addScaledVector(up, -0.05);
  }
}

/* crash tumble: t seconds since the crash, side ±1 */
export function crashPose(R, t, side){
  const u = R.userData;
  u.bikeQ.rotation.set(0, side * Math.min(1.2, t * 1.6) * Math.exp(-t * 0.5), side * Math.min(1.45, t * 5), 'YXZ');
  u.bikeQ.position.set(side * Math.min(0.35, t * 0.6), 0, 0);
  const fly = 1 - Math.exp(-t * 2.2);
  const bounce = Math.abs(Math.sin(Math.min(t, 1.2) * 5)) * Math.exp(-t * 2.5) * 1.1;
  u.rider.position.set(-side * fly * 0.9, 0.05 + bounce - Math.min(0.5, t * 0.8), fly * 3.2);
  u.rider.rotation.set(Math.min(t, 1.1) * 6.2, 0, -side * Math.min(1.2, t * 2));
  poseModel(R, { crash:t + 0.01, wheel:t * 20 });
}
export function resetCrashPose(R){ const u = R.userData; u.bikeQ.position.set(0, 0, 0); u.rider.position.set(0, 0, 0); u.rider.rotation.set(0, 0, 0); }
