// ShatterBlock look — everything you SEE, nothing that plays. (2026-12-21)
//
// RENDER ONLY. index.html owns the physics, scoring and drops; it hands this file positions
// after they are decided. Nothing in here is ever read back by the game, and Math.random is
// used for cosmetics only.
//
// The idea: a wall of cast glass, a white-hot plasma ball, and a planet that already lost.
//   glass  — light is traced through each block (refract in, bounce, refract out, absorb by
//            distance). The pressed pattern on the back says how tough it is: 1 = lens,
//            2 = fluted, 3 = diamond cut. Colour still means hits left, same as always.
//   cracks — every block has one of 3 fracture maps. Damage draws the map's cracks, and when
//            it goes, it breaks into exactly those pieces (animated on the GPU).
//   ball   — the only real light in the arena. It shines through the glass and throws tinted
//            shadows on the hex wall behind.
//   armour — bolted, brushed steel. It heats up where you hit it and cools off.
// No three.js lights and no shadow maps: one 16x10 texture of the wall does all of it.
//
// Tiers (games/gfx.js): high = bloom + MSAA + 3 bounces, mid (phones) = bloom + 2 bounces,
// low = no post-processing, 1 bounce.
import { RoundedBoxGeometry } from './jsm/geometries/RoundedBoxGeometry.js';

export function createLook(THREE, { renderer, scene, camera, tier, W, H, BW, BH, BD, PX, PY, X0, YTOP, PADDLE_H, BALL_R, MAX_BALLS, POWERS }) {
  const V3 = THREE.Vector3, C = h => new THREE.Color(h);
  const rand = (a, b) => a + Math.random() * (b - a);
  const LOW = tier === 'low', HIGH = tier === 'high';
  const NB = LOW ? 2 : MAX_BALLS, f1 = v => v.toFixed(3);

  // [deep space, light] and the three glass tints (hits left 1 / 2 / 3) — same order as THEMES in index.html
  const WORLDS = [
    { a: '#120a30', b: '#6a5cff', g: ['#ff1230', '#ffc21a', '#1eb0ff'] },   // Neon Candy
    { a: '#03201d', b: '#1fc48c', g: ['#22ff5a', '#dcff1e', '#14e6ea'] },   // Acid Garden
    { a: '#260a14', b: '#ff6a3c', g: ['#ff7a10', '#ff1f78', '#a040ff'] },   // Ember Sunset
    { a: '#06182f', b: '#46a6ff', g: ['#24bcff', '#5f86ff', '#a6f0ff'] },   // Frost
    { a: '#220626', b: '#d24cc4', g: ['#ff1ec0', '#ffd21a', '#1cff86'] },   // Jewel
    { a: '#0d1222', b: '#8c9ee0', g: ['#e6ecfa', '#8c9cf0', '#4456c0'] },   // Steel
  ].map(w => ({ a: C(w.a), b: C(w.b), g: w.g.map(C) }));
  let world = WORLDS[0];

  // ---------------- shared uniforms ----------------
  const FC = 16, FR = 10, fieldNow = new Float32Array(FC * FR * 4), fieldBytes = new Uint8Array(FC * FR * 4);
  const fieldTex = new THREE.DataTexture(fieldBytes, FC, FR, THREE.RGBAFormat);
  fieldTex.magFilter = fieldTex.minFilter = THREE.LinearFilter; fieldTex.needsUpdate = true;
  const NW = 4, vec4s = (n, z) => Array.from({ length: n }, () => new THREE.Vector4(0, -99, z || 0, 0));
  const U = {
    uTime: { value: 0 }, uDanger: { value: 0 }, uDrain: { value: 0 },
    uA: { value: world.a.clone() }, uB: { value: world.b.clone() }, uPulse: { value: C(0) },
    uBalls: { value: vec4s(NB) }, uBallCol: { value: C(0xffffff) },
    uPad: { value: new THREE.Vector4(0, 1.7, 1.4, 0) }, uPadCol: { value: C('#58b8ff') },
    uWv: { value: vec4s(NW, 99) }, uWc: { value: Array.from({ length: NW }, () => C(0)) },
    uField: { value: fieldTex },
  };
  const LIB = /* glsl */`
    uniform float uTime,uDanger,uDrain; uniform vec3 uA,uB,uPulse,uBallCol,uPadCol; uniform vec4 uBalls[${NB}],uPad,uWv[${NW}]; uniform vec3 uWc[${NW}]; uniform sampler2D uField;
    float h1(float p){ return fract(sin(p*127.1)*43758.5); }
    float h2(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5); }
    float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y); }
    float fbm(vec2 p){ return vn(p)*.5+vn(p*2.1+7.)*.27+vn(p*4.3+3.)*.15+vn(p*8.7)*.08; }
    float sbox(vec3 d, vec3 k, vec3 u, vec2 s, float b){
      float z=dot(d,k); if(z<=.02) return 0.; vec3 v=cross(k,u); vec2 p=abs(vec2(dot(d,u),dot(d,v))/z)-s; return 1.-smoothstep(-b,b,max(p.x,p.y)); }
    vec3 studio(vec3 d, float b){               // what shiny things reflect
      vec3 c=mix(uA*.6,uB*.28,smoothstep(-.6,.9,d.y));
      c+=vec3(1.,.97,.93)*4.2*sbox(d,normalize(vec3(.3,.8,.5)),normalize(vec3(.84,-.55,0.)),vec2(.5,.22),.03+b);
      c+=vec3(.6,.82,1.)*2.4*sbox(d,normalize(vec3(-.86,.12,.45)),vec3(0.,1.,0.),vec2(.95,.10),.03+b);
      c+=(uB*1.4+vec3(.3,.15,.3))*1.5*sbox(d,normalize(vec3(.9,-.05,.32)),vec3(0.,1.,0.),vec2(.8,.12),.04+b);
      return c+uPulse*(.08+.2*max(d.y,0.)); }
    vec3 backlit(vec3 d){                       // what a ray sees after it left the glass
      float up=d.y*.5+.5, bars=.5+.5*sin(d.x*8.+d.y*5.); return vec3(.05+1.75*up*up*up)*(.35+.95*bars*bars)+studio(d,.04)*.60; }
    vec4 field(vec2 p){ return texture2D(uField,vec2((p.x-(${f1(X0)}))/${f1(PX)}+1.5,(${f1(YTOP)}-p.y)/${f1(PY)}+1.5)/vec2(${FC}.,${FR}.)); }
    vec3 waves(vec2 p, float w, float speed){ vec3 c=vec3(0.); for(int i=0;i<${NW};i++){ float x=length(p-uWv[i].xy)-uWv[i].z*speed; c+=uWc[i]*uWv[i].w*exp(-x*x/(w*w))*exp(-uWv[i].z*2.2); } return c; }
    vec3 ballLight(vec3 P){ float l=0.; for(int i=0;i<${NB};i++){ vec3 d=uBalls[i].xyz-P; l+=uBalls[i].w/(.30+dot(d,d)); } return uBallCol*l; }
  `;
  const OUT = `\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n`;
  const WVS = `varying vec3 vN,vW; varying vec2 vU; void main(){ vU=uv; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*viewMatrix*w; }`;
  const mat = (o, extra) => new THREE.ShaderMaterial(Object.assign(o, { uniforms: Object.assign({}, U, extra || {}) }));
  const ADD = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };

  // ---------------- fracture maps: 3 ways a block breaks ----------------
  const NP = 13, NV = 3;
  const cutSeeds = [], cutPolys = [];
  { let sd = 4242; const R = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
    for (let v = 0; v < NV; v++) {
      const s = [];                                            // small pieces near the strike, big ones out at the ends
      for (let i = 0; i < NP; i++) { const a = i * 2.4 + R() * .9, r = Math.pow((i + .4) / NP, .62) * 1.02; s.push([Math.cos(a) * r * BW / 2, Math.sin(a) * r * BH / 2]); }
      cutSeeds.push(s);
      cutPolys.push(s.map((c, i) => {
        let poly = [[-BW / 2, -BH / 2], [BW / 2, -BH / 2], [BW / 2, BH / 2], [-BW / 2, BH / 2]];
        s.forEach((o, j) => {
          if (j === i) return;
          const nx = o[0] - c[0], ny = o[1] - c[1], k = (o[0] * o[0] + o[1] * o[1] - c[0] * c[0] - c[1] * c[1]) / 2, out = [];
          poly.forEach((p, q) => { const n = poly[(q + 1) % poly.length], dp = p[0] * nx + p[1] * ny - k, dn = n[0] * nx + n[1] * ny - k;
            if (dp <= 0) out.push(p); if (dp * dn < 0) { const t = dp / (dp - dn); out.push([p[0] + (n[0] - p[0]) * t, p[1] + (n[1] - p[1]) * t]); } });
          poly = out;
        });
        return poly;
      }));
    } }
  const CW = 192, CH = 124, crackBytes = new Uint8Array(CW * CH * NV * 4);
  for (let v = 0; v < NV; v++) for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
    let px = ((x + .5) / CW - .5) * BW, py = ((y + .5) / CH - .5) * BH; const j = Math.sin(px * 31 + v) * .006 + Math.sin(py * 47) * .005; px += j; py -= j;
    let a = 9, b = 9, ia = 0, ib = 0;
    cutSeeds[v].forEach((s, i) => { const d = Math.hypot(px - s[0], py - s[1]); if (d < a) { b = a; ib = ia; a = d; ia = i; } else if (d < b) { b = d; ib = i; } });
    const k = ((v * CH + y) * CW + x) * 4, sa = cutSeeds[v][ia], sb = cutSeeds[v][ib];
    const e = (b * b - a * a) / (2 * Math.hypot(sa[0] - sb[0], sa[1] - sb[1]) + 1e-5);   // true distance to the crack
    crackBytes[k] = Math.min(255, e / .06 * 255);
    crackBytes[k + 1] = 255 * (.12 + .88 * Math.min(1, (Math.min(ia, ib) + .5) / (NP * .8)));   // which hit opens this crack
    crackBytes[k + 2] = (ia * 97 % 255); crackBytes[k + 3] = 255;
  }
  const crackTex = new THREE.DataTexture(crackBytes, CW, CH * NV, THREE.RGBAFormat);
  crackTex.magFilter = crackTex.minFilter = THREE.LinearFilter; crackTex.needsUpdate = true;

  // ---------------- the wall: glass + armour, two draw calls ----------------
  const MAXB = 14 * 9;
  const boxGeo = new RoundedBoxGeometry(BW, BH, BD, LOW ? 2 : 3, .075);
  const instGeo = () => { const g = boxGeo.clone(); g.setAttribute('iC', new THREE.InstancedBufferAttribute(new Float32Array(MAXB * 3), 3)); g.setAttribute('iI', new THREE.InstancedBufferAttribute(new Float32Array(MAXB * 4), 4)); g.setAttribute('iH', new THREE.InstancedBufferAttribute(new Float32Array(MAXB * 3), 3)); return g; };
  const BRICK_VS = /* glsl */`
    attribute vec3 iC,iH; attribute vec4 iI; varying vec3 vP,vN,vCam,vW,vC,vH; varying vec4 vI;
    void main(){ vP=position; vN=normal; vC=iC; vI=iI; vH=iH;
      vec3 t=instanceMatrix[3].xyz, s=vec3(instanceMatrix[0].x,instanceMatrix[1].y,instanceMatrix[2].z);
      vCam=(cameraPosition-t)/max(s,vec3(.01)); vec4 w=instanceMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`;
  const glassMat = mat({
    defines: { BOUNCES: LOW ? 1 : HIGH ? 3 : 2 }, vertexShader: BRICK_VS,
    fragmentShader: /* glsl */`
      varying vec3 vP,vN,vCam,vW,vC,vH; varying vec4 vI; uniform sampler2D uCrack; ${LIB}
      const vec3 B=vec3(${f1(BW / 2)},${f1(BH / 2)},${f1(BD / 2)});
      vec2 pressed(vec2 q,float k){                               // slope of the pattern on the back
        vec2 e=smoothstep(B.xy-vec2(.13),B.xy-vec2(.04),abs(q))*sign(q)*.9;
        if(k<1.5) return q*vec2(1.0,1.5)+e;
        if(k<2.5) return vec2(sin(q.x*30.8)*.95,q.y*.9)+e;
        vec2 u=vec2(q.x/.34+q.y/.33,q.x/.34-q.y/.33); vec2 s=(fract(u)-.5)*2.; s=sign(s)*smoothstep(0.,.35,abs(s)); return vec2(s.x+s.y,s.x-s.y)*.52+e; }
      void main(){
        vec3 rd=normalize(vP-vCam), n=normalize(vN); vec3 gl=vC;
        float dmg=vI.x; vec4 ck=vec4(1.); float line=0., deep=0.;
        if(dmg>.01){                                              // cracks: near the surface, and again deeper in the glass
          vec2 cu=vP.xy/(B.xy*2.)+.5; float v=floor(vI.z*2.999);
          ck=texture2D(uCrack,vec2(cu.x,(clamp(cu.y,.01,.99)+v)/3.)); float on=smoothstep(dmg+.05,dmg-.05,ck.g);
          line=(1.-smoothstep(.10,.34,ck.r))*on;
          vec2 cd=(vP.xy+rd.xy*.5)/(B.xy*2.)*.94+.5; vec4 k2=texture2D(uCrack,vec2(clamp(cd.x,0.,1.),(clamp(cd.y,.01,.99)+v)/3.)); deep=(1.-smoothstep(.0,.55,k2.r))*smoothstep(dmg+.05,dmg-.05,k2.g);
          n=normalize(n+vec3(ck.b-.5,fract(ck.b*7.)-.5,0.)*.34*on);
        }
        vec3 o=vP, d=refract(rd,n,.66), T=vec3(1.), sum=vec3(0.);
        for(int b=0;b<BOUNCES;b++){
          d+=vec3(1e-5); vec3 tt=(sign(d)*B-o)/d; float l=max(min(tt.x,min(tt.y,tt.z)),0.); o+=d*l;
          T*=exp(-(vec3(1.02)-gl)*(l+.06)*2.9);
          vec3 en=l>=tt.z-1e-4?vec3(0.,0.,-sign(d.z)):l>=tt.y-1e-4?vec3(0.,-sign(d.y),0.):vec3(-sign(d.x),0.,0.);
          if(en.z>.5) en=normalize(vec3(-pressed(o.xy,vI.y),1.));
          vec3 x=refract(d,en,1.5);
          if(dot(x,x)>0.){ float F=.05+.95*pow(1.-clamp(dot(-d,en),0.,1.),5.); sum+=T*(1.-F)*backlit(x); T*=F; }
          d=reflect(d,en); o+=en*.002;
        }
        sum+=T*backlit(d)*.6;
        float f=.05+.95*pow(1.-clamp(dot(-rd,n),0.,1.),5.); vec3 r=reflect(rd,n);
        vec2 pt=pressed(vP.xy+rd.xy*.4,vI.y); float cut=.75+.5*dot(pt,normalize(vec2(-.5,.8)));
        vec3 c=sum*(1.-f)*(vI.y>1.5?1.7:1.25)+gl*gl*(.05+.22*max(n.y,0.));
        c+=studio(r,0.)*f*1.2;
        // the ball shines through the block
        vec3 L=ballLight(vW+vec3(0.,0.,-.15)); c+=(gl*1.05+vec3(.05))*L*cut*.62+L*f*.6;
        c+=(gl*.7+vec3(.1))*waves(vW.xy,.75,15.)*.9+gl*uPulse*.05;
        // a slow glint crosses the wall now and then
        float g=dot(vW.xy,vec2(.35,.22))-fract(uTime*.07)*26.+9.; c+=(gl*gl*.10+vec3(.9)*max(f-.06,0.))*exp(-g*g*9.);   // bevels only: colour means hits left
        c+=(gl*.45+vec3(.5))*line*(.55+length(L)*.35)+gl*deep*.35;
        c=mix(c,dot(c,vec3(.3,.5,.2))*vec3(.22,.24,.32),uDrain*.85);
        c=mix(c,(gl*1.3+vec3(1.))*1.9,vI.w);
        gl_FragColor=vec4(c,1.); ${OUT} }`,
  }, { uCrack: { value: crackTex } });
  const armourMat = mat({ vertexShader: BRICK_VS, fragmentShader: /* glsl */`
      varying vec3 vP,vN,vCam,vW,vC,vH; varying vec4 vI; ${LIB}
      void main(){
        vec3 rd=normalize(vP-vCam), n=normalize(vN); vec2 q=vP.xy, B=vec2(${f1(BW / 2)},${f1(BH / 2)}); float face=step(.9,n.z);
        vec2 e=B-abs(q); float edge=min(e.x,e.y), lip=smoothstep(.075,.10,edge)*smoothstep(.135,.11,edge);
        n=normalize(n+face*lip*vec3(sign(q)*step(e,e.yx),0.)*-.55);           // milled step round the plate
        vec2 b=abs(q)-B+vec2(.185,.17); float bd=length(b), hexr=max(abs(b.x)*.866+abs(b.y)*.5,abs(b.y)); float bolt=1.-smoothstep(.046,.056,hexr);
        n=normalize(n+face*vec3(b*sign(q),0.)*9.*smoothstep(.034,.046,hexr)*bolt);
        n=normalize(n+vec3(0.,(h2(vec2(floor(q.y*170.),floor(q.x*5.+vI.z*40.)))-.5)*.16,0.)*(1.-bolt)*face);
        vec3 r=reflect(rd,n); float F=.6+.4*pow(1.-clamp(dot(-rd,n),0.,1.),5.);
        vec3 st=(studio(r,.16)+studio(normalize(r+vec3(.2,.0,0.)),.16)+studio(normalize(r-vec3(.2,0.,0.)),.16))/3.;
        vec3 c=st*F*vec3(.62,.66,.74)+vec3(.105,.115,.14)*(.6+.8*max(n.y*.6+n.z*.5,0.));
        c*=1.-.55*smoothstep(.062,.05,hexr)*(1.-bolt)*face; c*=1.-.35*lip; c*=mix(1.,1.5,bolt*face);
        // heat tint creeping in from the welds at both ends
        float w=e.x+.02*sin(q.y*30.+vI.z*9.); vec3 tint=mix(vec3(.40,.55,1.3),vec3(1.05,.45,1.1),smoothstep(.0,.03,w)); tint=mix(tint,vec3(1.35,.72,.36),smoothstep(.04,.07,w)); tint=mix(tint,vec3(1.),smoothstep(.08,.14,w)); c*=mix(vec3(1.),tint,.8);
        // lit by the ball
        for(int i=0;i<${NB};i++){ vec3 D=uBalls[i].xyz+vec3(0.,0.,.35)-vW; float l2=dot(D,D); vec3 l=D/sqrt(l2); float s=pow(max(dot(n,normalize(l-rd)),0.),26.); c+=uBallCol*uBalls[i].w/(.4+l2)*(vec3(.16)*max(dot(n,l),0.)+vec3(.85)*s); }
        c+=field(vW.xy+vec2(sign(q.x)*.7*step(e.x,e.y),sign(q.y)*.6*step(e.y,e.x))).rgb*(1.-smoothstep(.0,.13,edge))*.30;
        c+=waves(vW.xy,.75,15.)*(.10+.6*lip);
        // the strike glows, then cools: white > orange > dull red
        float hd=length((vP.xy-vH.xy)*vec2(1.,1.2)), ht=vH.z*exp(-hd*hd*(9.+14.*(1.-vH.z))); c+=vec3(3.2,1.15*ht,.55*ht*ht)*ht*ht*1.3+vec3(.6,.04,.0)*ht*.5;
        c=mix(c,vec3(1.5),vI.w*.6); c*=1.-uDrain*.5;
        gl_FragColor=vec4(c,1.); ${OUT} }` });
  const glassMesh = new THREE.InstancedMesh(instGeo(), glassMat, MAXB), armourMesh = new THREE.InstancedMesh(instGeo(), armourMat, MAXB);
  for (const m of [glassMesh, armourMesh]) { m.count = 0; m.frustumCulled = false; scene.add(m); }
  // The game keeps one light "handle" per brick (position + scale, for its punch()); the rest is ours.
  let wall = [];
  function addBrick(x, y, hp, maxHp, solid, delay) {
    const b = { position: new V3(x, y, 0), scale: new V3(1, 1, 1), userData: {}, hp, maxHp, solid, seed: Math.random(), dmg: 0, dmgTo: 0, flash: 0, hx: 0, hy: 0, heat: 0, born: -(delay || 0), hide: false };
    wall.push(b); return b;
  }
  const localHit = (b, hit) => { b.hx = Math.max(-BW / 2, Math.min(BW / 2, hit.x - b.position.x)); b.hy = Math.max(-BH / 2, Math.min(BH / 2, hit.y - b.position.y)); };
  function hitBrick(b, hp, hit) {
    localHit(b, hit); b.flash = b.solid ? .35 : .75;
    const at = new V3(b.position.x + b.hx, b.position.y + b.hy, .3);
    if (b.solid) { b.heat = 1; sparks(at, HOT, LOW ? 6 : 18, 7.5, .13, hit); wave(at.x, at.y, HOT, .35); return; }
    b.hp = hp; b.dmgTo = (b.maxHp - hp) / b.maxHp + .12;
    const c = world.g[hp]; chips(at, c, LOW ? 3 : 7, 1, hit); sparks(at, c, LOW ? 3 : 8, 4.5, .1, hit); wave(at.x, at.y, c, .5);
  }
  function breakBrick(b, hit, power) {
    localHit(b, hit); removeBrick(b);
    const c = b.solid ? STEEL : world.g[b.maxHp - 1];
    fracture(b, b.solid ? c : world.g[Math.max(0, b.hp - 1)], hit);
    chips(b.position, c, LOW ? 2 : 5, 1.2, hit); sparks(b.position, c, LOW ? 5 : 16, 6.5, .13, hit);
    wave(b.position.x, b.position.y, c, .75 + .35 * power); U.uPulse.value.copy(c).multiplyScalar(.3 + .5 * power);
  }
  function removeBrick(b) { const i = wall.indexOf(b); if (i >= 0) wall.splice(i, 1); }
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new V3(), _p = new V3();
  function writeWall(dt) {
    let g = 0, a = 0; const G = glassMesh, A = armourMesh, target = new Float32Array(FC * FR * 4);
    _q.identity();
    for (const b of wall) {
      b.born += dt; b.flash = Math.max(0, b.flash - dt * 6); b.heat = Math.max(0, b.heat - dt * .85); b.dmg += (b.dmgTo - b.dmg) * Math.min(1, dt * 22);
      if (b.hide) continue;
      const k = Math.min(1, Math.max(0, b.born / .42)); if (k <= 0) continue;
      const pop = 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2);          // ease-out-back
      _p.copy(b.position); _p.z += (1 - k) * (1 - k) * 3.5; _s.copy(b.scale).multiplyScalar(Math.max(.02, pop)); _m.compose(_p, _q, _s);
      const M = b.solid ? A : G, i = b.solid ? a++ : g++, col = b.solid ? STEEL : world.g[b.hp - 1], at = M.geometry.attributes;
      M.setMatrixAt(i, _m); at.iC.setXYZ(i, col.r, col.g, col.b); at.iI.setXYZW(i, b.dmg, b.maxHp || 1, b.seed, b.flash + (1 - k) * .5); at.iH.setXYZ(i, b.hx, b.hy, b.heat);
      const c = Math.round((b.position.x - X0) / PX) + 1, r = Math.round((YTOP - b.position.y) / PY) + 1;
      if (c >= 0 && c < FC && r >= 0 && r < FR) { const j = (r * FC + c) * 4, w = b.solid ? .05 : 1; target[j] = col.r * w * k; target[j + 1] = col.g * w * k; target[j + 2] = col.b * w * k; target[j + 3] = k; }
    }
    for (const [M, n] of [[G, g], [A, a]]) { M.count = n; M.visible = n > 0; M.instanceMatrix.needsUpdate = true; for (const k of ['iC', 'iI', 'iH']) M.geometry.attributes[k].needsUpdate = true; }
    const e = Math.min(1, dt * 14);
    for (let i = 0; i < target.length; i++) { fieldNow[i] += (target[i] - fieldNow[i]) * e; fieldBytes[i] = fieldNow[i] * 255; }
    fieldTex.needsUpdate = true;
  }
  const HOT = C('#ffb050'), STEEL = C('#8d97aa'), ICE = C('#58c8ff'), PLASMA = C('#b04cff'), WHITE = C('#ffffff');

  // ---------------- breaking: the block's own pieces, flown by the vertex shader ----------------
  const NF = LOW ? 10 : 22, breaks = [];
  function buildBreaks() {
    for (let v = 0; v < NV; v++) {
      const pos = [], nor = [], cen = [], rnd = [], z = BD / 2;
      cutPolys[v].forEach(poly => {
        if (poly.length < 3) return;
        const c = poly.reduce((s, p) => [s[0] + p[0] / poly.length, s[1] + p[1] / poly.length], [0, 0]), R = [Math.random(), Math.random(), Math.random()];
        const put = (p, n) => { pos.push(p[0], p[1], p[2]); nor.push(n[0], n[1], n[2]); cen.push(c[0], c[1]); rnd.push(R[0], R[1], R[2]); };
        for (let i = 1; i < poly.length - 1; i++) { for (const p of [poly[0], poly[i], poly[i + 1]]) put([p[0], p[1], z], [0, 0, 1]); for (const p of [poly[0], poly[i + 1], poly[i]]) put([p[0], p[1], -z], [0, 0, -1]); }
        poly.forEach((p, i) => { const q = poly[(i + 1) % poly.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, n = [(q[1] - p[1]) / l, -(q[0] - p[0]) / l, 0];
          for (const w of [[p, -z], [q, -z], [q, z], [p, -z], [q, z], [p, z]]) put([w[0][0], w[0][1], w[1]], n); });
      });
      const g = new THREE.InstancedBufferGeometry(); g.instanceCount = NF;
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('aC', new THREE.Float32BufferAttribute(cen, 2)); g.setAttribute('aR', new THREE.Float32BufferAttribute(rnd, 3));
      for (const [k, n] of [['iP', 4], ['iG', 4], ['iV', 4]]) g.setAttribute(k, new THREE.InstancedBufferAttribute(new Float32Array(NF * n).fill(k === 'iP' ? -99 : 0), n));
      const m = new THREE.Mesh(g, mat({
        side: THREE.DoubleSide, transparent: true, depthWrite: false,
        vertexShader: /* glsl */`attribute vec2 aC; attribute vec3 aR; attribute vec4 iP,iG,iV; uniform float uTime; varying vec3 vN,vW,vC; varying float vS;
          void main(){ float t=uTime-iP.w, life=1.05+aR.x*.55; vC=iG.rgb; vS=iG.a;
            if(t<0.||t>life){ gl_Position=vec4(2.,2.,2.,1.); vN=vW=vec3(0.); return; }
            vec2 away=aC-iV.xy; float d=length(away);
            vec3 v=vec3(away/(d+.12)*(1.6+3.6*aR.y)/(.55+d)+iV.zw*(.16+.30*aR.z), 1.2+5.5*aR.x*aR.x+2.*aR.y);
            float drag=(1.-exp(-1.5*t))/1.5; vec3 c=vec3(aC,0.)+v*drag+vec3(0.,-6.5*t*t,0.);
            vec3 ax=normalize(aR-.5+vec3(.01)); float a=t*(3.+13.*aR.z), s=sin(a), k=cos(a);
            float sz=smoothstep(life,life-.45,t)*mix(.97,.72,t/life); vec3 q=(position-vec3(aC,0.))*sz; q.z*=mix(1.,.30,smoothstep(0.,.14,t));
            q=q*k+cross(ax,q)*s+ax*dot(ax,q)*(1.-k); vec3 n=normal*k+cross(ax,normal)*s+ax*dot(ax,normal)*(1.-k);
            vN=n; vec4 w=vec4(iP.xyz+c+q,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
        fragmentShader: /* glsl */`varying vec3 vN,vW,vC; varying float vS; ${LIB}
          void main(){ vec3 wd=normalize(vW-cameraPosition), n=normalize(vN); if(dot(wd,n)>0.) n=-n; float f=.06+.94*pow(1.-clamp(dot(-wd,n),0.,1.),4.);
            vec3 x=refract(wd,n,.67); vec3 c=mix(vC*backlit(x)*(.55+.75*max(n.y*.5+n.z*.5,0.))+vC*vC*.10, vec3(.10)+studio(reflect(wd,n),.12)*.6*vC, vS)+studio(reflect(wd,n),.02)*(f*1.3+.16);
            c+=(vC+vec3(.1))*ballLight(vW)*.7; float a=clamp(.42+f*.6+dot(c,vec3(.25)),0.,.96); gl_FragColor=vec4(c,mix(a,1.,vS)); ${OUT} }`,
      }));
      m.frustumCulled = false; scene.add(m); breaks.push({ g, next: 0, last: -99, m });
    }
  }
  function fracture(b, col, hit) {
    const v = Math.min(NV - 1, Math.floor(b.seed * 2.999)), B = breaks[v], i = B.next; B.next = (i + 1) % NF; B.last = U.uTime.value;
    const at = B.g.attributes, vx = hit.vx || 0, vy = hit.vy || 0, l = Math.hypot(vx, vy) || 1;
    at.iP.setXYZW(i, b.position.x, b.position.y, 0, U.uTime.value); at.iG.setXYZW(i, col.r, col.g, col.b, b.solid ? 1 : 0); at.iV.setXYZW(i, b.hx, b.hy, vx / l * 9, vy / l * 9);
    at.iP.needsUpdate = at.iG.needsUpdate = at.iV.needsUpdate = true; B.m.visible = true;
  }

  // ---------------- small merged-geometry helper + stainless ----------------
  function merge(parts) {                                       // [geometry, matrix, weldHalfLength]
    const P = [], N = [], S = [];
    for (const [g0, m, hl] of parts) { const g = g0.index ? g0.toNonIndexed() : g0, p = g.attributes.position, n = g.attributes.normal, nm = new THREE.Matrix3().getNormalMatrix(m), v = new V3();
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); S.push(hl ? hl - Math.abs(v.y) : 9); v.applyMatrix4(m); P.push(v.x, v.y, v.z); v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); N.push(v.x, v.y, v.z); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('aS', new THREE.Float32BufferAttribute(S, 1)); return g;
  }
  const M4 = (x, y, z, rz, rx) => new THREE.Matrix4().compose(new V3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx || 0, 0, rz || 0)), new V3(1, 1, 1));
  const steelMat = mat({
    vertexShader: `attribute float aS; varying vec3 vN,vW; varying float vS; void main(){ vS=aS; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: /* glsl */`varying vec3 vN,vW; varying float vS; ${LIB}
      void main(){ vec3 n=normalize(vN), wd=normalize(vW-cameraPosition), r=reflect(wd,n);
        vec3 c=(studio(r,.16)+studio(normalize(r+vec3(0.,.22,0.)),.16)+studio(normalize(r-vec3(0.,.22,0.)),.16))/3.; float fc=max(dot(n,normalize(vec3(.25,.45,.85))),0.);
        c=c*vec3(.7,.73,.8)*.7+vec3(.42,.46,.53)*(pow(fc,3.)*.34+pow(fc,24.)*.6)+vec3(.03,.034,.045);
        float d=vS; vec3 t=mix(vec3(.62,.66,.74),vec3(.30,.52,1.25),smoothstep(.0,.03,d)); t=mix(t,vec3(.95,.34,1.05),smoothstep(.04,.07,d)); t=mix(t,vec3(1.35,.62,.30),smoothstep(.08,.11,d)); t=mix(t,vec3(1.28,1.02,.55),smoothstep(.12,.15,d)); t=mix(t,vec3(1.),smoothstep(.16,.22,d)); c*=t;
        c+=ballLight(vW)*.35*max(n.z,.2)+waves(vW.xy,.9,15.)*.5; gl_FragColor=vec4(c,1.); ${OUT} }` });

  // ---------------- arena: hex wall, plasma tubes, death pool ----------------
  let pool, poolU;
  function buildArena() {
    const back = new THREE.Mesh(new THREE.PlaneGeometry(W + .3, H + .3), mat({
      vertexShader: WVS,
      fragmentShader: /* glsl */`varying vec3 vN,vW; varying vec2 vU; uniform sampler2D uBg; uniform vec2 uRes; ${LIB}
        vec4 hex(vec2 p){ const vec2 s=vec2(1.,1.7320508); vec4 c=floor(vec4(p,p-vec2(.5,1.))/s.xyxy)+.5; vec4 h=vec4(p-c.xy*s,p-(c.zw+.5)*s); return dot(h.xy,h.xy)<dot(h.zw,h.zw)?vec4(h.xy,c.xy):vec4(h.zw,c.zw+9.5); }
        void main(){ vec2 p=vW.xy; vec4 h=hex(p*.92+vec2(.2,.35)); vec2 a=abs(h.xy); float e=.5-max(dot(a,vec2(.5,.8660254)),a.x);
          float aa=fwidth(p.x)*1.1+.004, tile=smoothstep(.035-aa,.035+aa,e), lip=smoothstep(.10,.035,e)*tile, id=h2(h.zw);
          vec3 n=normalize(vec3(-h.xy*lip*2.2+(id-.5)*.05,1.));
          vec3 c=uA*(.050+.035*id)*tile+texture2D(uBg,gl_FragCoord.xy/uRes).rgb*.16*tile;                      // smoked glass: space shows through
          c+=(uB*.045+vec3(.006))*lip*(.5+.5*smoothstep(-.4,.4,h.y));
          vec4 fd=field(p+vec2(0.,.22)); vec3 near=fd.rgb;
          vec3 wide=field(p+vec2(.9,.3)).rgb+field(p+vec2(-.9,.3)).rgb+field(p+vec2(0.,1.3)).rgb+field(p+vec2(0.,2.3)).rgb*.6;
          c+=(near*.055+wide*.022)*(.35*tile+1.3*lip);
          c*=1.-.5*field(p+vec2(-.05,.18)).a;
          // ball light, tinted and dimmed by any glass it has to come through
          for(int i=0;i<${NB};i++){ vec3 b=uBalls[i].xyz; if(uBalls[i].w>0.){ vec3 D=b-vW; float l2=dot(D,D); vec3 l=D/sqrt(l2);
            vec4 o=field(mix(p,b.xy,.34)); vec3 th=mix(vec3(1.),o.rgb*1.5+.04,o.a);
            float dif=max(dot(n,l),0.), sp=pow(max(dot(reflect(normalize(vW-cameraPosition),n),l),0.),18.);
            c+=uBallCol*th*uBalls[i].w*(dif*.62/(.5+l2*.8)*(.16+.12*id)+sp*.5/(1.+l2*.35))*(.35+.65*tile+lip); } }
          float px=max(abs(p.x-uPad.x)-uPad.y,0.), py=p.y-uPad.z; c+=uPadCol*.30/(1.+px*px*3.+py*py*1.8)*(.12*tile+.45*lip);
          c+=waves(p,.55,13.)*(.10*tile+1.15*lip+.25*(1.-tile));
          c+=vec3(.42,.08,.85)*exp(-max(p.y,0.)*.85)*(.10*tile+.5*lip)*(1.+uDanger);                         // the pool glows on it
          c+=vec3(.55,.03,.08)*uDanger*(.5+.5*sin(uTime*7.))*lip*smoothstep(10.,0.,p.y);
          c*=1.-.35*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }`,
    }, { uBg: bgU.uNow, uRes: bgU.uRes }));
    back.position.set(0, H / 2, -.6); scene.add(back);

    // plasma tubes: quartz with arcs inside. Inner face sits exactly on the ball's bounce line.
    const R = .2, tubeFS = /* glsl */`varying vec3 vN,vW; varying vec2 vU; uniform vec2 uAx; ${LIB}
      float arc(float x,float s,float k,float w){ float y=(vn(vec2(s*1.1+k*17.,uTime*(1.6+k)))-.5)*1.1+(vn(vec2(s*4.3-k*9.,uTime*3.7+k*5.))-.5)*.55; float d=abs(x-y); return w/(d+w)*smoothstep(1.,.7,abs(x)); }
      void main(){ vec3 n=normalize(vN), wd=normalize(vW-cameraPosition); float x=dot(n.xy,uAx.yx), s=dot(vW.xy,uAx); float f=pow(1.-clamp(dot(-wd,n),0.,1.),2.5);
        vec3 surge=vec3(0.); float hit=0.; for(int i=0;i<${NW};i++){ vec2 q=vW.xy-uWv[i].xy; float g=uWv[i].w*exp(-dot(q,q)*.55)*exp(-uWv[i].z*4.5); hit+=g; surge+=uWc[i]*g; } hit=min(hit,1.6);
        vec3 cA=vec3(.02,.75,1.), cB=vec3(.1,1.,.5), cC=vec3(.12,.32,1.); float m=fbm(vec2(s*.22,uTime*.25)); vec3 col=mix(mix(cC,cA,smoothstep(.25,.5,m)),cB,smoothstep(.5,.72,m)); col=mix(col,uB*1.2,.25);
        float a=arc(x,s,1.,.075)+arc(x,s,2.,.05)*.8+arc(x,s,3.3,.04)*.7;
        vec3 c=col*(.03+.10*fbm(vec2(s*1.5,x+uTime)))+col*col*a*a*(.95+2.4*hit)+vec3(1.)*pow(min(a,1.7)*.58,7.)*(.9+2.*hit);
        c+=surge*2.2+vec3(1.,.72,.3)*hit*.9; c+=waves(vW.xy,.9,13.)*.6;
        c+=studio(reflect(wd,n),.03)*(.03+f*.4)+col*f*.22; c*=1.-.6*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }`;
    const tube = (len, x, y, rot, ax) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(R, R, len, LOW ? 12 : 20, 1, true), mat({ vertexShader: WVS, fragmentShader: tubeFS }, { uAx: { value: ax } })); m.position.set(x, y, 0); m.rotation.z = rot; scene.add(m); };
    const vx = W / 2 + R, vy = H + R;
    tube(H + .5, -vx, H / 2 - .1, 0, new THREE.Vector2(0, 1)); tube(H + .5, vx, H / 2 - .1, 0, new THREE.Vector2(0, 1)); tube(W + .3, 0, vy, Math.PI / 2, new THREE.Vector2(1, 0));

    // stainless: corner blocks, clamps, flanges, bolts
    const parts = [], clamp = new THREE.CylinderGeometry(.262, .262, .5, 28), fl = new THREE.CylinderGeometry(.36, .36, .10, 32), bolt = new THREE.CylinderGeometry(.036, .036, .18, 6), corner = new RoundedBoxGeometry(.66, .66, .62, 3, .12), cap = new THREE.CylinderGeometry(.13, .13, .06, 6);
    const flange = (x, y, rz) => { const m = M4(x, y, 0, rz); parts.push([fl, m, 0]); for (let i = 0; i < 8; i++) { const a = (i + .5) / 8 * Math.PI * 2; parts.push([bolt, m.clone().multiply(M4(Math.cos(a) * .3, 0, Math.sin(a) * .3)), 0]); } };
    for (const s of [-1, 1]) {
      parts.push([corner, M4(s * vx, vy, 0), 0], [cap, M4(s * vx, vy, .33, 0, Math.PI / 2), 0]);
      flange(s * vx, vy - .40, 0); flange(s * (vx - .40), vy, Math.PI / 2);
      for (const y of [4.6, 11.2]) { parts.push([clamp, M4(s * vx, y, 0), .25]); flange(s * vx, y + .28, 0); flange(s * vx, y - .28, 0); }
      parts.push([clamp, M4(s * vx, -.45, 0), .25]); flange(s * vx, -.16, 0); flange(s * vx, -.74, 0);
    }
    parts.push([clamp, M4(0, vy, 0, Math.PI / 2), .25]); flange(.28, vy, Math.PI / 2); flange(-.28, vy, Math.PI / 2);
    scene.add(new THREE.Mesh(merge(parts), steelMat));

    // the death pool: purple plasma, licking up. On game over it floods the arena.
    poolU = { uFlood: { value: 0 }, uGulp: { value: new THREE.Vector4(0, 99, 0, 0) } };
    pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat(Object.assign({
      vertexShader: `varying vec3 vW; void main(){ vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: /* glsl */`varying vec3 vW; uniform float uFlood; uniform vec4 uGulp; ${LIB}
        void main(){ vec2 p=vW.xy; float lvl=-.06+uFlood*13.;
          float dx=p.x-uGulp.x, g=exp(-uGulp.y*2.6); lvl+=g*(1.1*exp(-dx*dx*2.2)*sin(min(uGulp.y*9.,3.14))+.22*cos(abs(dx)*5.-uGulp.y*16.)*exp(-abs(dx)*.5));
          lvl+=(sin(p.x*1.7+uTime*1.3)+sin(p.x*3.1-uTime*1.9)*.5)*.05*(1.+uFlood*5.);
          float n=fbm(vec2(p.x*1.6,p.y*1.3-uTime*1.5)), n2=fbm(vec2(p.x*3.4+5.,p.y*2.2-uTime*2.6)); float y=p.y-lvl;
          float fl=max(0.,1.-max(y,0.)/(.16+.95*n*n2*2.2*(1.+uFlood))); fl*=fl;
          float body=smoothstep(.04,-.06,y), edge=exp(-y*y*420.); float x=smoothstep(8.02,7.7,abs(p.x));
          vec3 hot=mix(vec3(.62,.16,1.),vec3(1.,.10,.22),uDanger*.8);
          vec3 c=hot*fl*.62*(1.-body)+hot*hot*body*(.14+1.5*n2*n)+(hot+vec3(.22))*edge*(.95+.7*n+g*1.6)+hot*g*exp(-dx*dx*.6)*exp(-abs(y)*1.2)*1.4;
          c*=x*smoothstep(-1.15,-.5,p.y)*mix(1.,.55,uFlood); gl_FragColor=vec4(c,1.); ${OUT} }`,
    }, ADD), poolU));
    pool.renderOrder = 4; scene.add(pool);
  }

  // ---------------- space: baked once per level, then it is one texture read ----------------
  const bgU = { uNow: { value: null }, uOld: { value: null }, uMix: { value: 1 }, uRes: { value: new THREE.Vector2(1, 1) }, uPar: { value: new THREE.Vector2() } };
  const bgRT = [0, 1].map(() => new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false })); let bgI = 0, belt, stars;
  const quadScene = new THREE.Scene(), quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const tri3 = new THREE.BufferGeometry(); tri3.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new THREE.Mesh(tri3, null); quad.frustumCulled = false; quadScene.add(quad);
  const PV = 'varying vec2 vU; void main(){ vU=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }';
  const bakeMat = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, vertexShader: PV, uniforms: { uA: { value: C(0) }, uB: { value: C(0) }, uC: { value: C(0) }, uAsp: { value: 1 }, uPl: { value: new V3() } },
    fragmentShader: /* glsl */`varying vec2 vU; uniform vec3 uA,uB,uC,uPl; uniform float uAsp;
      float h(vec3 p){ return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5); } vec3 h3(vec3 p){ return vec3(h(p),h(p+17.3),h(p+41.9)); }
      float vn(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(mix(h(i),h(i+vec3(1,0,0)),f.x),mix(h(i+vec3(0,1,0)),h(i+vec3(1,1,0)),f.x),f.y),mix(mix(h(i+vec3(0,0,1)),h(i+vec3(1,0,1)),f.x),mix(h(i+vec3(0,1,1)),h(i+vec3(1,1,1)),f.x),f.y),f.z); }
      float fb(vec3 p){ float a=.5,s=0.; for(int i=0;i<5;i++){ s+=a*vn(p); p=p*2.07+3.1; a*=.5; } return s; }
      void main(){ vec2 p=(vU*2.-1.)*vec2(uAsp,1.); vec3 q=vec3(p*1.15,3.7);
        float w=fb(q+4.), n=fb(q+vec3(w*1.7,w*1.1,0.)), m=fb(q*1.9+vec3(n*1.5,0.,7.)); float lane=smoothstep(.95,.0,abs(p.y*.75-p.x*.33+(w-.5)*1.1));
        vec3 c=uA*.13+uA*.55*n*n+uB*.30*pow(n,3.)*lane*2.+mix(uB,uC,.35)*.20*pow(m,4.)*lane*2.2; c*=.40+.9*smoothstep(.35,.7,m); c=mix(vec3(dot(c,vec3(.3,.5,.2))),c,.78);
        float glow=0.;
        // the planet that already lost
        vec2 d=(p-uPl.xy)/uPl.z; float r=length(d); c+=uB*.16*exp(-max(r-1.,0.)*2.6);
        if(r<1.){ vec3 N=vec3(d,sqrt(1.-r*r)), P=N*2.3+vec3(1.3,.4,2.); vec3 ip=floor(P); float a=9.,b=9.; vec3 id=vec3(0.);
          for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++)for(int z=-1;z<=1;z++){ vec3 g=ip+vec3(float(x),float(y),float(z)); float dd=length(g+h3(g)-P); if(dd<a){ b=a; a=dd; id=g; } else if(dd<b) b=dd; }
          float e=b-a, lost=smoothstep(.25,1.1,dot(N,normalize(vec3(uPl.x<0.?.8:-.8,-.25,.5)))+(h(id)-.5)*1.1); float gap=.022+.13*lost*lost;
          float crack=1.-smoothstep(gap*.5,gap,e); vec3 L=normalize(vec3(uPl.x<0.?-.62:.62,.62,.42)); float lit=max(dot(N,L),0.);
          vec3 rock=mix(uA*1.5,vec3(.5),.16)*(.12+1.1*pow(fb(N*5.),1.6))*(lit*1.5+.03)*(.6+.7*h(id+3.)); rock+=uB*.55*pow(1.-N.z,3.)*(.25+lit);
          glow=crack*(.55+.45*fb(N*9.))+exp(-e*11.)*.42*(.25+lost); vec3 pl=rock*(1.-crack)+mix(uB*1.1,uC,.25)*glow*.75;
          float aa=smoothstep(1.,.985,r); c=mix(c,pl,aa); glow*=aa; }
        gl_FragColor=vec4(sqrt(max(c,0.)),glow); }` });
  function bake() {
    const p = renderer.getDrawingBufferSize(new THREE.Vector2()), asp = p.x / p.y, k = Math.min(1, 1100 / Math.max(p.x, p.y));
    bgI = 1 - bgI; bgU.uOld.value = bgU.uNow.value || bgRT[bgI].texture; const t = bgRT[bgI]; t.setSize(Math.max(8, p.x * k | 0), Math.max(8, p.y * k | 0));
    const u = bakeMat.uniforms; u.uA.value.copy(world.a); u.uB.value.copy(world.b); u.uC.value.copy(world.g[0]); u.uAsp.value = asp;
    if (asp > 1.2) u.uPl.value.set(-asp * .74, .46, .56); else u.uPl.value.set(asp * .55, .93, .34);
    const was = renderer.getRenderTarget(); quad.material = bakeMat; renderer.setRenderTarget(t); renderer.render(quadScene, quadCam); renderer.setRenderTarget(was);
    bgU.uNow.value = t.texture; bgU.uMix.value = 0;
  }
  function buildSpace() {
    const sky = new THREE.Mesh(tri3, mat({ depthTest: false, depthWrite: false, vertexShader: 'varying vec2 vU; void main(){ vU=position.xy*.5+.5; gl_Position=vec4(position.xy,1.,1.); }',
      fragmentShader: /* glsl */`varying vec2 vU; uniform sampler2D uNow,uOld; uniform float uMix; uniform vec2 uPar; ${LIB}
        void main(){ vec2 u=(vU-.5)*.965+.5+uPar; vec4 t=mix(texture2D(uOld,u),texture2D(uNow,u),smoothstep(0.,1.,uMix)); vec3 c=t.rgb*t.rgb;
          c+=(uB*(.20+.14*sin(uTime*.9))+uPulse*.7)*t.a*t.a; c+=uPulse*.012; c+=vec3(.10,.0,.02)*uDanger*(.5+.5*sin(uTime*7.))*smoothstep(.7,.0,vU.y);
          c*=1.-.4*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }` }, bgU));
    sky.renderOrder = -100; sky.frustumCulled = false; scene.add(sky);
    const n = LOW ? 260 : 700, sp = new Float32Array(n * 3), sk = new Float32Array(n);
    for (let i = 0; i < n; i++) { sp[i * 3] = rand(-75, 75); sp[i * 3 + 1] = rand(-34, 52); sp[i * 3 + 2] = rand(-70, -45); sk[i] = Math.random(); }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3)); sg.setAttribute('aK', new THREE.BufferAttribute(sk, 1));
    stars = new THREE.Points(sg, mat(Object.assign({ vertexShader: `attribute float aK; uniform float uTime,uPx; varying float vA; varying vec3 vC; void main(){ vec4 v=viewMatrix*vec4(position,1.); gl_Position=projectionMatrix*v; float b=pow(aK,6.); vA=(.25+b*1.6)*(.7+.3*sin(uTime*(1.+aK*3.)+aK*90.)); vC=mix(vec3(.65,.8,1.),vec3(1.,.85,.7),fract(aK*13.)); gl_PointSize=max(1.2,uPx*(.07+.22*b)/-v.z); }`,
      fragmentShader: `varying float vA; varying vec3 vC; void main(){ float d=length(gl_PointCoord-.5)*2.; gl_FragColor=vec4(vC*vA*pow(max(1.-d,0.),1.6),1.); ${OUT} }` }, ADD), { uPx }));
    stars.frustumCulled = false; stars.renderOrder = -90; scene.add(stars);
    // the debris belt: what is left of the planet, as glass
    const g = new THREE.InstancedBufferGeometry(), base = new THREE.OctahedronGeometry(1, 0), bp = base.attributes.position; for (let i = 0; i < bp.count; i++) { const x = bp.getX(i), y = bp.getY(i), z = bp.getZ(i); bp.setXYZ(i, x * .55 + y * .15, y * (y > 0 ? 1.25 : .8), z * .38 + x * .12); } base.computeVertexNormals();
    g.setAttribute('position', bp); g.setAttribute('normal', base.attributes.normal); const N = LOW ? 40 : 120, a = new Float32Array(N * 4), b = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) { const near = i % 5 === 0; const x = rand(-1, 1) * (near ? 24 : 44); a.set([x, 9 + x * .34 + (Math.random() + Math.random() - 1) * (near ? 13 : 17), near ? rand(-15, -5) : rand(-44, -15), (near ? rand(.18, .6) : rand(.3, 1.5))], i * 4); b.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4); }
    g.setAttribute('iP', new THREE.InstancedBufferAttribute(a, 4)); g.setAttribute('iR', new THREE.InstancedBufferAttribute(b, 4)); g.instanceCount = N;
    belt = new THREE.Mesh(g, mat({
      vertexShader: `attribute vec4 iP,iR; uniform float uTime; varying vec3 vN,vW; varying float vK; void main(){ vK=iR.w; vec3 ax=normalize(iR.xyz-.5+vec3(.01)); float a=iR.x*6.28+uTime*(.10+.35*iR.y), s=sin(a),k=cos(a); vec3 q=position*iP.w; q=q*k+cross(ax,q)*s+ax*dot(ax,q)*(1.-k); vN=normal*k+cross(ax,normal)*s+ax*dot(ax,normal)*(1.-k);
        vec3 c=iP.xyz; float L=48.; c.x=mod(c.x+uTime*(.12+.25*iR.z)+L,2.*L)-L; c.y+=(c.x-iP.x)*.34+sin(uTime*.3+iR.y*20.)*.3; vec4 w=vec4(c+q,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `varying vec3 vN,vW; varying float vK; ${LIB} void main(){ vec3 n=normalize(vN), wd=normalize(vW-cameraPosition); float f=.06+.94*pow(1.-clamp(dot(-wd,n),0.,1.),4.); vec3 t=mix(uB,uB.brg,vK*.35);
        vec3 c=t*backlit(refract(wd,n,.67))*.20+uA*.3+studio(reflect(wd,n),.03)*(f*.7+.05)+t*uPulse*.5+uPulse*.10; float fog=smoothstep(28.,72.,length(vW-cameraPosition)); c=mix(c,uA*.35,fog*.85); c*=1.-.5*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }` }));
    belt.frustumCulled = false; scene.add(belt);
  }
  const uPx = { value: 1000 };

  // ---------------- paddle: one mesh that stretches in the shader, so its ends never deform ----------------
  const paddle = new THREE.Group(); let padHalf = 1.7, padTo = 1.7, padPower = null, thrust = 0, padLastX = 0, guns = 0;
  const padU = { uHalf: { value: 1.7 }, uStrike: { value: new THREE.Vector4(0, 99, 0, 0) }, uSticky: { value: 0 }, uThrust: { value: new THREE.Vector2() } }; let gunMesh = [];
  function buildPaddle() {
    const PVS = `uniform float uHalf; varying vec3 vN,vW,vL; void main(){ vec3 p=position; p.x+=sign(p.x)*(uHalf-.5); vL=p; vec4 w=modelMatrix*vec4(p,1.); vW=w.xyz; vN=normalize(normal); gl_Position=projectionMatrix*viewMatrix*w; }`;
    const body = new THREE.Mesh(new RoundedBoxGeometry(1, PADDLE_H, .5, 5, .2), mat({ vertexShader: PVS, fragmentShader: /* glsl */`
      varying vec3 vN,vW,vL; uniform float uHalf,uSticky; uniform vec4 uStrike; ${LIB}
      void main(){ vec3 n=normalize(vN), wd=normalize(vW-cameraPosition); float en=uHalf-abs(vL.x), front=step(.6,n.z);
        float slot=smoothstep(.105,.09,abs(vL.y))*smoothstep(.40,.46,en)*front, rim=smoothstep(.135,.105,abs(vL.y))*smoothstep(.37,.42,en)*front*(1.-slot);
        float wd2=abs(en-.32); float bead=exp(-wd2*wd2*900.); n=normalize(n+vec3(0.,sin(vL.y*60.)*.35*bead,0.)+vec3(0.,(h2(vec2(floor(vL.y*120.),floor(vL.x*3.)))-.5)*.12,0.));
        vec3 r=reflect(wd,n); vec3 c=(studio(r,.10)+studio(normalize(r+vec3(.25,0.,0.)),.10)+studio(normalize(r-vec3(.25,0.,0.)),.10))/3.; float fc=max(dot(n,normalize(vec3(.2,.6,.75))),0.);
        c=c*vec3(.62,.72,.92)*.8+vec3(.32,.40,.56)*(pow(fc,2.)*.42+pow(fc,26.)*1.1)+vec3(.03,.04,.06);
        vec3 t=mix(vec3(.45,.6,1.3),vec3(1.05,.42,1.1),smoothstep(.02,.06,wd2)); t=mix(t,vec3(1.35,.70,.34),smoothstep(.07,.11,wd2)); t=mix(t,vec3(1.),smoothstep(.12,.19,wd2)); c*=t;
        c*=1.-.7*rim;
        // plasma core, coloured by the power-up you hold; a hit runs along it
        float s=abs(vL.x-uStrike.x), age=uStrike.y; float run=exp(-pow((s-age*9.)*2.2,2.))*exp(-age*3.);
        float fl=.55+.6*vn(vec2(vL.x*5.-uTime*3.,vL.y*9.))+.3*sin(vL.x*3.+uTime*4.); vec3 core=uPadCol*(1.15*fl)+vec3(1.)*exp(-vL.y*vL.y*900.)*.75;
        c=mix(c,core*(1.+run*3.),slot); c+=uPadCol*(rim*.8+run*1.1+.05);
        c+=uPadCol*max(n.y,0.)*uSticky*(.8+.7*vn(vec2(vL.x*4.,uTime*2.)));
        c+=ballLight(vW)*(.12+.30*max(n.y,0.)); c*=1.-.5*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }` }, padU));
    paddle.add(body);
    // aura + goo + side jets, one additive card
    const aura = new THREE.Mesh(new THREE.PlaneGeometry(1, 3), mat(Object.assign({ vertexShader: `uniform float uHalf; varying vec2 vL; void main(){ vec3 p=position; p.x+=sign(p.x)*(uHalf+1.); vL=p.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.); }`,
      fragmentShader: /* glsl */`varying vec2 vL; uniform float uHalf,uSticky; uniform vec2 uThrust; ${LIB}
        void main(){ vec2 q=vec2(max(abs(vL.x)-uHalf+.2,0.),vL.y); float d=length(vec2(q.x,max(abs(q.y)-.2,0.))); vec3 c=uPadCol*exp(-d*4.2)*.34;
          float g=.10+.12*vn(vec2(vL.x*2.2,uTime*1.3)); c+=uPadCol*uSticky*smoothstep(g+.05,g-.06,vL.y-.25)*step(.2,vL.y)*step(abs(vL.x),uHalf-.12)*.9;
          float e=vL.x>0.?vL.x-uHalf:-vL.x-uHalf; float th=vL.x>0.?uThrust.x:uThrust.y; float w=.13*(1.-e/(.05+1.1*th)); if(e>-.05&&w>0.){ float k=exp(-pow(vL.y/max(w,.01),2.)*2.)*(1.-e/(.05+1.1*th)); c+=(uPadCol*1.6+vec3(.5)*k)*k*th*(.8+.4*vn(vec2(e*9.-uTime*22.,vL.y*8.))); }
          float edge=smoothstep(1.5,.9,abs(vL.y))*smoothstep(uHalf+1.5,uHalf+1.,abs(vL.x)); gl_FragColor=vec4(c*edge,1.); ${OUT} }` }, ADD), padU));
    aura.position.z = .02; aura.renderOrder = 3; aura.frustumCulled = false; paddle.add(aura); body.frustumCulled = false;
    const gun = merge([[new THREE.CylinderGeometry(.075, .10, .42, 16), M4(0, 0, 0), .21], [new THREE.CylinderGeometry(.10, .10, .07, 16), M4(0, .2, 0), 0], [new THREE.CylinderGeometry(.14, .17, .12, 16), M4(0, -.2, 0), 0]]);
    for (const s of [-1, 1]) { const m = new THREE.Mesh(gun, steelMat); m.userData.s = s; paddle.add(m); gunMesh.push(m); }
    paddle.position.y = 1.4; scene.add(paddle);
  }
  const setPaddleWidth = w => { padTo = w / 2; };
  const setPower = t => { padPower = t; };
  function strikePaddle(x) { padU.uStrike.value.set(x - paddle.position.x, 0, 0, 0); sparks(new V3(x, paddle.position.y + .27, .1), U.uPadCol.value, LOW ? 5 : 14, 5, .11, { vx: 0, vy: 3 }); wave(x, paddle.position.y, U.uPadCol.value, .45); }

  // ---------------- ball + ribbon ----------------
  const ballGeo = new THREE.SphereGeometry(BALL_R, 24, 16), RIB = LOW ? 12 : 26; let balls = [];
  const ballMat = mat({ vertexShader: `varying vec3 vN,vW; varying vec2 vU; void main(){ vU=position.xy; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `varying vec3 vN,vW; varying vec2 vU; ${LIB} void main(){ vec3 n=normalize(vN), wd=normalize(vW-cameraPosition); float f=clamp(dot(-wd,n),0.,1.); float s=vn(n.xy*4.+uTime*3.)*.6+vn(n.yz*7.-uTime*4.)*.4; vec3 c=mix(uBallCol*1.9,vec3(3.4),smoothstep(.12,.62,f+s*.3-.12)); gl_FragColor=vec4(c,1.); ${OUT} }` });
  const haloMat = mat(Object.assign({ vertexShader: `varying vec2 vU; void main(){ vU=position.xy; vec4 v=modelViewMatrix*vec4(0.,0.,0.,1.); v.xy+=position.xy*1.25; gl_Position=projectionMatrix*v; }`, fragmentShader: `varying vec2 vU; ${LIB} void main(){ float d=length(vU); float k=max(1.-d,0.); gl_FragColor=vec4(uBallCol*(k*k*k*1.25+.0),1.); ${OUT} }` }, ADD));
  const ribPos = new Float32Array(MAX_BALLS * RIB * 2 * 3), ribA = new Float32Array(MAX_BALLS * RIB * 2 * 2), ribGeo = new THREE.BufferGeometry(); let ribbon;
  function buildBalls() {
    const ix = []; for (let b = 0; b < MAX_BALLS; b++) for (let i = 0; i < RIB - 1; i++) { const o = (b * RIB + i) * 2; ix.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); }
    ribGeo.setAttribute('position', new THREE.BufferAttribute(ribPos, 3)); ribGeo.setAttribute('aA', new THREE.BufferAttribute(ribA, 2)); ribGeo.setIndex(ix);
    ribbon = new THREE.Mesh(ribGeo, mat(Object.assign({ side: THREE.DoubleSide, vertexShader: `attribute vec2 aA; varying vec2 vA; void main(){ vA=aA; gl_Position=projectionMatrix*viewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec2 vA; ${LIB} void main(){ float e=max(1.-vA.y*vA.y,0.), k=max(vA.x,0.); vec3 c=uBallCol*e*k*k*.85+vec3(1.)*pow(e,5.)*k*k*k*.75; gl_FragColor=vec4(c,1.); ${OUT} }` }, ADD)));
    ribbon.frustumCulled = false; ribbon.renderOrder = 2; scene.add(ribbon);
  }
  function addBall() { const m = new THREE.Mesh(ballGeo, ballMat); m.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), haloMat)); m.children[0].renderOrder = 3; m.userData.h = []; scene.add(m); balls.push(m); return m; }
  function removeBall(m) { scene.remove(m); balls = balls.filter(b => b !== m); }
  const COOL = C('#4fb4ff'), WARM = C('#ffb02e'), HOTC = C('#ff3aa8'), _c = C(0);
  function writeBalls(dt, combo, power) {
    const k = Math.min(1, combo / 10), k2 = Math.max(0, Math.min(1, (combo - 10) / 15)); _c.copy(COOL).lerp(WARM, k).lerp(HOTC, k2); if (power === 'fast') _c.set('#ff6a1e'); if (power === 'slow') _c.set('#20e0ff');
    U.uBallCol.value.lerp(_c, Math.min(1, dt * 7));
    ribA.fill(0);
    for (let b = 0; b < MAX_BALLS; b++) {
      const m = balls[b]; if (b < NB) { const u = U.uBalls.value[b]; if (m) u.set(m.position.x, m.position.y, m.position.z, 1.15 + .5 * k + .25 * k2); else u.set(0, -99, 0, 0); }
      if (!m) continue; const h = m.userData.h, p = m.position;
      if (h.length && Math.hypot(h[0].x - p.x, h[0].y - p.y) > 3) h.length = 0;            // teleported
      if (dt > 0 || !h.length) h.unshift({ x: p.x, y: p.y, t: 0 }); for (const q of h) q.t += dt;
      while (h.length > 2 && (h[h.length - 1].t > .30 || h.length > 60)) h.pop();
      let vx = 0, vy = 0; if (h.length > 1) { vx = h[0].x - h[1].x; vy = h[0].y - h[1].y; } const v = Math.hypot(vx, vy);
      if (v > .02) { m.rotation.z = Math.atan2(vy, vx); m.scale.set(1.12, .95, 1); } else m.scale.set(1, 1, 1);
      for (let i = 0; i < RIB; i++) {
        const f = i / (RIB - 1) * (h.length - 1), j = Math.min(h.length - 1, f | 0), a = h[j], c = h[Math.min(h.length - 1, j + 1)], fr = f - j, x = a.x + (c.x - a.x) * fr, y = a.y + (c.y - a.y) * fr;
        const e = h[Math.max(0, j - 1)], g = h[Math.min(h.length - 1, j + 2)]; let tx = e.x - g.x, ty = e.y - g.y; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
        const u = 1 - i / (RIB - 1), w = BALL_R * (.15 + .85 * u) * (1 + .35 * k), o = (b * RIB + i) * 2;
        for (const s of [0, 1]) { const q = s ? 1 : -1; ribPos[(o + s) * 3] = x - ty * w * q; ribPos[(o + s) * 3 + 1] = y + tx * w * q; ribPos[(o + s) * 3 + 2] = -.03; ribA[(o + s) * 2] = l > .06 ? u : 0; ribA[(o + s) * 2 + 1] = q; }
      }
    }
    ribGeo.attributes.position.needsUpdate = ribGeo.attributes.aA.needsUpdate = true;
  }

  // ---------------- power-ups: an icon floating in a glass bead ----------------
  const ICON = {
    wide: g => { g.moveTo(14, 50); g.lineTo(86, 50); g.moveTo(30, 32); g.lineTo(12, 50); g.lineTo(30, 68); g.moveTo(70, 32); g.lineTo(88, 50); g.lineTo(70, 68); },
    shrink: g => { g.moveTo(8, 50); g.lineTo(38, 50); g.moveTo(24, 34); g.lineTo(40, 50); g.lineTo(24, 66); g.moveTo(92, 50); g.lineTo(62, 50); g.moveTo(76, 34); g.lineTo(60, 50); g.lineTo(76, 66); },
    multi: g => { for (const [x, y] of [[50, 27], [27, 66], [73, 66]]) { g.moveTo(x + 9, y); g.arc(x, y, 9, 0, 7); } },
    slow: g => { g.moveTo(28, 18); g.lineTo(72, 18); g.lineTo(28, 82); g.lineTo(72, 82); g.closePath(); },
    fast: g => { for (const x of [16, 40, 64]) { g.moveTo(x, 28); g.lineTo(x + 20, 50); g.lineTo(x, 72); } },
    laser: g => { g.moveTo(58, 12); g.lineTo(30, 54); g.lineTo(50, 54); g.lineTo(42, 88); g.lineTo(72, 42); g.lineTo(51, 42); g.closePath(); },
    sticky: g => { g.moveTo(24, 20); g.lineTo(24, 52); g.arc(50, 52, 26, Math.PI, 0, true); g.lineTo(76, 20); g.moveTo(15, 32); g.lineTo(33, 32); g.moveTo(67, 32); g.lineTo(85, 32); },
    life: g => { g.moveTo(50, 82); g.bezierCurveTo(6, 52, 14, 20, 34, 20); g.bezierCurveTo(44, 20, 50, 30, 50, 34); g.bezierCurveTo(50, 30, 56, 20, 66, 20); g.bezierCurveTo(86, 20, 94, 52, 50, 82); },
  };
  const FILL = { multi: 1, laser: 1, life: 1, slow: 1 };
  function drawIcon(g, type, s, color) { g.save(); g.scale(s / 100, s / 100); g.beginPath(); ICON[type](g); g.lineWidth = FILL[type] ? 6 : 11; g.lineCap = g.lineJoin = 'round'; g.strokeStyle = g.fillStyle = color; if (FILL[type]) g.fill(); g.stroke(); g.restore(); }
  function icon(type, px) { const cv = document.createElement('canvas'); cv.width = cv.height = px || 64; drawIcon(cv.getContext('2d'), type, cv.width, '#' + POWERS[type].color.toString(16).padStart(6, '0')); return cv.toDataURL(); }
  const beadGeo = new THREE.SphereGeometry(.37, 28, 20), ringG = new THREE.TorusGeometry(.47, .035, 8, 40), beadMats = {};
  function beadMat(type) {
    if (beadMats[type]) return beadMats[type];
    const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d'); g.translate(14, 14); drawIcon(g, type, 100, '#fff'); const t = new THREE.CanvasTexture(cv), bad = type === 'shrink' || type === 'fast', col = C(POWERS[type].color);
    const u = { uIcon: { value: t }, uCol: { value: col }, uBad: { value: bad ? 1 : 0 } };
    return beadMats[type] = {
      bead: mat({ vertexShader: WVS, fragmentShader: `varying vec3 vN,vW; varying vec2 vU; uniform sampler2D uIcon; uniform vec3 uCol; uniform float uBad; ${LIB} void main(){ vec3 n=normalize(vN), wd=normalize(vW-cameraPosition); float f=pow(1.-clamp(dot(-wd,n),0.,1.),2.6); float ic=texture2D(uIcon,n.xy*.74*(1.-.12*dot(n.xy,n.xy))+.5).a;
        vec3 c=uCol*uCol*(.10+.22*max(-n.y,0.))+uCol*f*1.5+studio(reflect(wd,n),.02)*(.10+.5*f); c+=uCol*exp(-dot(n.xy,n.xy)*3.)*.16; c=mix(c,mix(uCol,vec3(1.),.72)*1.75,ic); c+=uCol*uBad*(.5+.5*sin(uTime*12.))*f*1.2; c+=ballLight(vW)*.12; gl_FragColor=vec4(c,1.); ${OUT} }` }, u),
      ring: mat({ vertexShader: WVS, fragmentShader: `varying vec3 vN,vW; varying vec2 vU; uniform vec3 uCol; uniform float uBad; ${LIB} void main(){ float s=step(.5,fract(vU.x*8.)); vec3 c=mix(uCol*1.5+vec3(.15),mix(vec3(.05),uCol*2.2,s),uBad); gl_FragColor=vec4(c,1.); ${OUT} }` }, u),
      glow: mat(Object.assign({ vertexShader: `varying vec2 vU; void main(){ vU=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position.xy*1.15,-.1,1.); }`, fragmentShader: `varying vec2 vU; uniform vec3 uCol; void main(){ float k=max(1.-length(vU),0.); gl_FragColor=vec4(uCol*k*k*.75,1.); ${OUT} }` }, ADD), u),
    };
  }
  const cardGeo = new THREE.PlaneGeometry(2, 2); let beads = [];
  function addPowerup(type) { const M = beadMat(type), g = new THREE.Group(), r = new THREE.Mesh(ringG, M.ring), gl = new THREE.Mesh(cardGeo, M.glow); gl.renderOrder = 1; g.add(new THREE.Mesh(beadGeo, M.bead), r, gl); g.userData = { r, t: Math.random() * 6, type }; scene.add(g); beads.push(g); return g; }
  function removePowerup(m, caught) { scene.remove(m); beads = beads.filter(b => b !== m); if (caught) { const c = C(POWERS[m.userData.type].color); ring(m.position, c, 3, .45); sparks(m.position, c, LOW ? 8 : 22, 5.5, .13, { vx: 0, vy: 5 }); wave(m.position.x, m.position.y, c, 1); U.uPulse.value.copy(c).multiplyScalar(.7); } }

  // ---------------- laser bolts ----------------
  const boltMat = mat(Object.assign({ vertexShader: `varying vec2 vU; void main(){ vU=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position.xy*vec2(.34,.85),0.,1.); }`, fragmentShader: `varying vec2 vU; void main(){ float y=vU.y*.5+.5; float w=.16+.5*y*(1.-y); float x=vU.x/w; float t=smoothstep(0.,.75,y)*smoothstep(1.,.86,y); vec3 c=vec3(1.,.74,.12)*exp(-x*x*.55)*t*1.5+vec3(1.)*exp(-x*x*5.)*t*2.4; gl_FragColor=vec4(c,1.); ${OUT} }` }, ADD));
  function addLaser(x, y) { const m = new THREE.Mesh(cardGeo, boltMat); m.renderOrder = 3; scene.add(m); sparks(new V3(x, y + .3, .1), HOT, LOW ? 3 : 7, 4, .1, { vx: 0, vy: 9 }); return m; }

  // ---------------- FX: chips, sparks, rings, waves ----------------
  const NSH = LOW ? 60 : 240, NSP = LOW ? 140 : 520, bits = [], sp = [], rings = []; let chipMesh, sparkPts;
  function buildFx() {
    const a = new V3(0, .62, 0), b = new V3(-.42, -.3, .22), c = new V3(.46, -.22, .12), d = new V3(.02, -.12, -.36), P = [], N = [];
    for (const f of [[a, b, c], [a, c, d], [a, d, b], [b, d, c]]) { const g = new V3().subVectors(f[1], f[0]).cross(new V3().subVectors(f[2], f[0])).normalize(); for (const v of f) { P.push(v.x, v.y, v.z); N.push(g.x, g.y, g.z); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
    chipMesh = new THREE.InstancedMesh(g, mat({ vertexShader: `varying vec3 vN,vW,vC; void main(){ vec4 w=instanceMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(instanceMatrix)*normal); vC=instanceColor; gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `varying vec3 vN,vW,vC; ${LIB} void main(){ vec3 n=normalize(vN), wd=normalize(vW-cameraPosition); float f=.08+.92*pow(max(1.-abs(dot(wd,n)),0.),4.); vec3 c=vC*backlit(refract(wd,n,.7))*1.3+vC*.3+studio(reflect(wd,n),.02)*(f+.1); gl_FragColor=vec4(c,1.); ${OUT} }` }), NSH);
    chipMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(NSH * 3), 3); chipMesh.count = 0; chipMesh.frustumCulled = false; scene.add(chipMesh);
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NSP * 6), 3)); pg.setAttribute('aC', new THREE.BufferAttribute(new Float32Array(NSP * 6), 3));
    sparkPts = new THREE.LineSegments(pg, mat(Object.assign({ vertexShader: `attribute vec3 aC; varying vec3 vC; void main(){ vC=aC; gl_Position=projectionMatrix*viewMatrix*vec4(position,1.); }`, fragmentShader: `varying vec3 vC; void main(){ gl_FragColor=vec4(vC,1.); ${OUT} }` }, ADD)));   // streaks, like grinder sparks
    sparkPts.frustumCulled = false; sparkPts.renderOrder = 5; scene.add(sparkPts);
  }
  function chips(pos, c, n, power, hit) {
    const l = Math.hypot(hit.vx || 0, hit.vy || 0) || 1;
    for (let i = 0; i < n && bits.length < NSH; i++) { const a = Math.random() * 6.283, s = rand(1, 4) * power; bits.push({ p: new V3(pos.x + rand(-.3, .3), pos.y + rand(-.2, .2), rand(.1, .4)), v: new V3(Math.cos(a) * s + (hit.vx || 0) / l * 2, Math.sin(a) * s + (hit.vy || 0) / l * 2 + 1, rand(1, 6)), ax: new V3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize(), w: rand(5, 17), a: 0, sz: rand(.08, .2), t: 0, life: rand(.6, 1.2), c }); }
  }
  function sparks(pos, c, n, speed, size, hit) {
    const l = Math.hypot(hit.vx || 0, hit.vy || 0) || 1, dx = -(hit.vx || 0) / l, dy = (hit.vx === 0 && hit.vy > 0) ? 1 : -(hit.vy || 0) / l;
    for (let i = 0; i < n && sp.length < NSP; i++) { const a = Math.random() * 6.283, s = speed * rand(.25, 1.15); sp.push({ p: new V3(pos.x, pos.y, (pos.z || 0) + .1), v: new V3(Math.cos(a) * s * .75 + dx * s * .55, Math.sin(a) * s * .75 + dy * s * .55, rand(-.2, 1) * s * .5), t: 0, life: rand(.22, .7), r: c.r * .75 + .4, g: c.g * .75 + .3, b: c.b * .75 + .25 }); }
  }
  function ring(pos, c, size, dur) {
    let r = rings.find(q => q.t >= q.dur);
    if (!r) { if (rings.length > 26) return; r = { t: 9, dur: 0, m: new THREE.Mesh(cardGeo, mat(Object.assign({ vertexShader: `varying vec2 vU; void main(){ vU=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec2 vU; uniform vec3 uCol; uniform float uK; void main(){ float d=length(vU), w=.03+.10*(1.-uK), x=(d-.86)/w; float r=exp(-x*x)+.30*smoothstep(.2,.86,d)*step(d,.86)*(1.-uK); gl_FragColor=vec4((uCol+vec3(.2))*r*pow(max(1.-uK,0.),1.6),1.); ${OUT} }` }, ADD), { uCol: { value: C(0) }, uK: { value: 0 } })) }; r.m.renderOrder = 3; rings.push(r); scene.add(r.m); }
    r.m.position.copy(pos); r.m.position.z = .45; r.size = size; r.dur = dur || .45; r.t = 0; r.m.material.uniforms.uCol.value.copy(c); r.m.visible = true;
  }
  let wi = 0;
  function wave(x, y, c, power) { U.uWv.value[wi].set(x, y, 0, power); U.uWc.value[wi].copy(c); wi = (wi + 1) % NW; }
  function wallHit(x, y, vx, vy) { wave(x, y, ICE, 1.1); const side = Math.abs(x) > W / 2 - .1; sparks(new V3(x, y, 0), ICE, LOW ? 5 : 14, 6, .1, side ? { vx: Math.sign(x) * 8, vy: 0 } : { vx: .01, vy: 8 }); }
  function drown(x) { poolU.uGulp.value.set(x, 0, 0, 0); wave(x, 0, PLASMA, 1.4); sparks(new V3(x, .1, 0), PLASMA, LOW ? 14 : 44, 8, .13, { vx: 0, vy: 9 }); ring(new V3(x, 0, 0), PLASMA, 4.5, .6); U.uPulse.value.copy(PLASMA).multiplyScalar(.6); }
  function updateFx(dt) {
    for (let i = bits.length - 1; i >= 0; i--) { const s = bits[i]; s.t += dt; if (s.t >= s.life) { bits[i] = bits[bits.length - 1]; bits.pop(); continue; } s.v.y -= 13 * dt; s.v.multiplyScalar(1 - .7 * dt); s.p.addScaledVector(s.v, dt); s.a += s.w * dt; }
    bits.forEach((s, i) => { _q.setFromAxisAngle(s.ax, s.a); const k = Math.min(1, (s.life - s.t) / .3) * s.sz; _m.compose(s.p, _q, _s.set(k, k, k)); chipMesh.setMatrixAt(i, _m); chipMesh.setColorAt(i, s.c); });
    chipMesh.count = bits.length; chipMesh.visible = bits.length > 0; if (bits.length) { chipMesh.instanceMatrix.needsUpdate = true; chipMesh.instanceColor.needsUpdate = true; }
    const P = sparkPts.geometry.attributes.position, Q = sparkPts.geometry.attributes.aC;
    for (let i = sp.length - 1; i >= 0; i--) { const s = sp[i]; s.t += dt; if (s.t >= s.life) { sp[i] = sp[sp.length - 1]; sp.pop(); continue; } s.v.y -= 9 * dt; s.v.multiplyScalar(1 - 1.4 * dt); s.p.addScaledVector(s.v, dt); }
    sp.forEach((s, i) => { const k = 1 - s.t / s.life, l = .045; P.setXYZ(i * 2, s.p.x, s.p.y, s.p.z); P.setXYZ(i * 2 + 1, s.p.x - s.v.x * l, s.p.y - s.v.y * l, s.p.z - s.v.z * l); Q.setXYZ(i * 2, s.r * k * 2.6, s.g * k * 2.6, s.b * k * 2.6); Q.setXYZ(i * 2 + 1, 0, 0, 0); });
    sparkPts.visible = sp.length > 0; sparkPts.geometry.setDrawRange(0, sp.length * 2); if (sp.length) P.needsUpdate = Q.needsUpdate = true;
    for (const r of rings) if (r.m.visible) { r.t += dt; const k = r.t / r.dur; if (k >= 1) { r.m.visible = false; continue; } r.m.scale.setScalar(.2 + (1 - Math.pow(1 - k, 3)) * r.size * .5); r.m.material.uniforms.uK.value = k; }
    for (const w of U.uWv.value) w.z += dt;
    for (const B of breaks) B.m.visible = U.uTime.value - B.last < 1.8;
  }
  function clearFx() {
    bits.length = sp.length = 0; rings.forEach(r => { r.m.visible = false; r.t = 9; r.dur = 0; }); for (const w of U.uWv.value) w.z = 99; for (const B of breaks) { B.last = -99; B.g.attributes.iP.array.fill(-99); B.g.attributes.iP.needsUpdate = true; }
  }

  // ---------------- level clear: the armour goes too, then fireworks in glass ----------------
  let party = -1, partyNext = 0;
  function celebrate() { party = 0; partyNext = 0; }
  function updateParty(dt) {
    if (party < 0) return; party += dt; if (party > 2.9) { party = -1; return; }
    partyNext -= dt; if (partyNext > 0) return; partyNext = .085;
    const left = wall.filter(b => !b.hide); const n = Math.max(1, Math.ceil(left.length / 10));
    for (let i = 0; i < n && left.length; i++) { const b = left.splice(Math.random() * left.length | 0, 1)[0]; b.hide = true; localHit(b, b.position); fracture(b, STEEL, { vx: 0, vy: 1 }); sparks(b.position, HOT, LOW ? 5 : 12, 7, .12, { vx: 0, vy: 1 }); }
    if (party < 2.3) { const c = world.g[Math.random() * 3 | 0], p = new V3(rand(-6.5, 6.5), rand(4, 16), rand(0, 2)); ring(p, c, rand(4, 9), .7); sparks(p, c, LOW ? 12 : 30, 10, .14, { vx: 0, vy: 1 }); chips(p, c, LOW ? 3 : 9, 1.8, {}); wave(p.x, p.y, c, 1); U.uPulse.value.copy(c).multiplyScalar(.6); }
  }

  // ---------------- per-frame ----------------
  function setTheme(n) { const w = WORLDS[(n - 1) % WORLDS.length], same = w === world && bgU.uNow.value; world = w; if (!same) bake(); return w; }
  let flood = 0, drained = false; const setOver = on => { drained = on; if (!on) { U.uDrain.value = 0; flood = 0; } };
  function update(dt, s) {                                       // s: { combo, danger, power, padX }
    U.uTime.value += dt; const T = U.uTime.value, e = k => Math.min(1, dt * k);
    U.uPulse.value.multiplyScalar(Math.exp(-dt * 3.6)); U.uDanger.value += ((s.danger ? 1 : 0) - U.uDanger.value) * e(3);
    U.uA.value.lerp(world.a, e(1.8)); U.uB.value.lerp(world.b, e(1.8)); bgU.uMix.value = Math.min(1, bgU.uMix.value + dt * .8);
    U.uDrain.value += ((drained ? 1 : 0) - U.uDrain.value) * e(1.6); flood += ((drained ? 1 : 0) - flood) * e(.9); poolU.uFlood.value = flood;
    const top = 1.9 + flood * 15; pool.scale.set(W + .1, top + 1.2, 1); pool.position.set(0, (top - 1.2) / 2, .06); poolU.uGulp.value.y += dt;
    // paddle
    padHalf += (padTo - padHalf) * e(16); padU.uHalf.value = padHalf; padU.uStrike.value.y += dt;
    const px = paddle.position.x, v = dt > 0 ? (px - padLastX) / dt : 0; padLastX = px; if (dt > 0) thrust += (Math.max(-1, Math.min(1, v / 14)) - thrust) * e(14);
    padU.uThrust.value.set(Math.max(0, -thrust), Math.max(0, thrust)); _c.set(s.power ? POWERS[s.power].color : 0x3f9cff); U.uPadCol.value.lerp(_c, e(9)); padU.uSticky.value += ((s.power === 'sticky' ? 1 : 0) - padU.uSticky.value) * e(9);
    guns += ((s.power === 'laser' ? 1 : 0) - guns) * e(11); for (const m of gunMesh) { m.visible = guns > .03; m.position.set(m.userData.s * (padHalf - .35), .12 + .26 * guns, 0); }
    U.uPad.value.set(px, padHalf, paddle.position.y, 0);
    bgU.uPar.value.set(px * .0009, Math.sin(T * .1) * .002);
    for (const b of beads) { const u = b.userData; u.t += dt; u.r.rotation.set(1.15 + Math.sin(u.t * 1.7) * .3, u.t * 2.4, 0); }
    updateParty(dt); writeWall(dt); writeBalls(dt, s.combo, s.power); updateFx(dt);
  }

  // ---------------- output: HDR target -> bloom -> screen (same chain as DropBlock) ----------------
  const canPost = !LOW && renderer.capabilities.isWebGL2 && (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
  let post = canPost, bloomOn = canPost, rt = null; const mips = [];
  const pass = (fs, u, o) => new THREE.ShaderMaterial(Object.assign({ vertexShader: PV, fragmentShader: 'varying vec2 vU; uniform sampler2D tA; uniform vec2 uS;' + fs, uniforms: Object.assign({ tA: { value: null }, uS: { value: new THREE.Vector2() } }, u), depthTest: false, depthWrite: false }, o));
  const downMat = pass(`uniform float uT; void main(){ vec3 c=vec3(0.); vec2 h=uS; c+=texture2D(tA,vU).rgb*4.; c+=texture2D(tA,vU+h).rgb+texture2D(tA,vU-h).rgb+texture2D(tA,vU+vec2(h.x,-h.y)).rgb+texture2D(tA,vU+vec2(-h.x,h.y)).rgb; c/=8.;
      if(uT>0.){ c=clamp(c,vec3(0.),vec3(10.)); float l=max(c.r,max(c.g,c.b)); c*=max(l-uT,0.)/max(l,.001); } gl_FragColor=vec4(c,1.); }`, { uT: { value: 0 } });
  const upMat = pass(`void main(){ vec2 h=uS; vec3 c=texture2D(tA,vU).rgb*4.+(texture2D(tA,vU+vec2(h.x,0.)).rgb+texture2D(tA,vU-vec2(h.x,0.)).rgb+texture2D(tA,vU+vec2(0.,h.y)).rgb+texture2D(tA,vU-vec2(0.,h.y)).rgb)*2.
      +texture2D(tA,vU+h).rgb+texture2D(tA,vU-h).rgb+texture2D(tA,vU+vec2(h.x,-h.y)).rgb+texture2D(tA,vU+vec2(-h.x,h.y)).rgb; gl_FragColor=vec4(c/16.*.80,1.); }`, {}, { blending: THREE.AdditiveBlending, transparent: true });
  const outMat = pass(`uniform sampler2D tB; uniform float uB; float hh(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
      void main(){ vec3 c=texture2D(tA,vU).rgb+texture2D(tB,vU).rgb*uB; vec2 q=vU-.5; c*=1.-dot(q,q)*.45; gl_FragColor=vec4(c,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      gl_FragColor.rgb+=(hh(gl_FragCoord.xy)-.5)/255.; }`, { tB: { value: null }, uB: { value: 0 } });
  let lastAsp = 0;
  function resize() {
    const s = renderer.getDrawingBufferSize(new THREE.Vector2()); uPx.value = s.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))); bgU.uRes.value.copy(s);
    if (Math.abs(s.x / s.y - lastAsp) > .01) { lastAsp = s.x / s.y; bake(); bgU.uMix.value = 1; }
    if (!canPost) return;
    if (!rt) rt = new THREE.WebGLRenderTarget(s.x, s.y, { type: THREE.HalfFloatType, samples: HIGH ? (s.x * s.y > 5e6 ? 2 : 4) : 0 }); else rt.setSize(s.x, s.y);
    let w = s.x, h = s.y;
    for (let i = 0; i < 5; i++) { w = Math.max(2, w >> 1); h = Math.max(2, h >> 1); if (!mips[i]) mips[i] = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false }); else mips[i].setSize(w, h); }
  }
  // Build every shader up front, so the first power-up of a run doesn't stutter.
  function prewarm() {
    ring(new V3(0, -50, 0), WHITE, 1, .01); const ps = Object.keys(POWERS).map(t => { const p = addPowerup(t); p.position.y = -50; return p; }), l = addLaser(0, -50), b = addBall(); b.position.y = -50;
    renderer.setRenderTarget(post ? rt : null); renderer.compile(scene, camera); renderer.setRenderTarget(null);
    ps.forEach(p => removePowerup(p)); scene.remove(l); removeBall(b); clearFx();
  }
  function blit(m, src, dst) { quad.material = m; m.uniforms.tA.value = src.texture; m.uniforms.uS.value.set(1 / src.width, 1 / src.height); renderer.setRenderTarget(dst); renderer.render(quadScene, quadCam); }
  function render() {
    if (!post || !rt) { renderer.setRenderTarget(null); renderer.render(scene, camera); return; }
    renderer.setRenderTarget(rt); renderer.render(scene, camera); outMat.uniforms.uB.value = bloomOn ? .50 : 0;
    if (bloomOn) {
      const ac = renderer.autoClear; downMat.uniforms.uT.value = 1.05; blit(downMat, rt, mips[0]); downMat.uniforms.uT.value = 0;
      for (let i = 1; i < 5; i++) blit(downMat, mips[i - 1], mips[i]);
      renderer.autoClear = false; for (let i = 4; i > 0; i--) blit(upMat, mips[i], mips[i - 1]); renderer.autoClear = ac;
    }
    outMat.uniforms.tB.value = mips[0].texture; blit(outMat, rt, null);
  }
  // Mid-run step-down: bloom only (no shader recompiles while someone is playing). Off the board: the whole chain.
  function lowerQuality(full) { bloomOn = false; if (full) post = false; }
  function setTier(t) { if (t === 'low') lowerQuality(true); else if (canPost) post = bloomOn = true; }

  // cracked-glass fill for the menu title
  function crackImage() {
    const w = 340, h = 200, cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d'), s = []; let sd = 99; const R = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 34; i++) s.push([R() * w, R() * h, R()]); const im = g.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 1e9, b = 1e9, ia = 0; for (let i = 0; i < 34; i++) { let dx = Math.abs(x - s[i][0]); dx = Math.min(dx, w - dx); const dy = y - s[i][1], d = Math.sqrt(dx * dx + dy * dy); if (d < a) { b = a; a = d; ia = i; } else if (d < b) b = d; }
      const e = b - a, l = e < 2 ? 1 : 0, t = s[ia][2], k = (y * w + x) * 4; im.data[k] = im.data[k + 1] = im.data[k + 2] = l ? 6 : t > .5 ? 255 : 0; im.data[k + 3] = l ? 190 : Math.abs(t - .5) * 120; }
    g.putImageData(im, 0, 0); return cv.toDataURL();
  }

  buildSpace(); buildArena(); buildBreaks(); buildPaddle(); buildBalls(); buildFx();
  return { paddle, addBrick, hitBrick, breakBrick, removeBrick, addBall, removeBall, addPowerup, removePowerup, addLaser, setPaddleWidth, setPower, strikePaddle, ring, sparks, wave, wallHit, drown, celebrate, setTheme, setOver, clearFx, update, resize, render, prewarm, lowerQuality, setTier, icon, crackImage,
    stopParty() { party = -1; }, stats: () => ({ tier, post, bloomOn, wall: wall.length, balls: balls.length, beads: beads.length, bits: bits.length, sparks: sp.length, calls: renderer.info.render.calls, tris: renderer.info.render.triangles }) };
}
