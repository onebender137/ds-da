// DropBlock look — everything you SEE, nothing that plays. (2026-12-21)
//
// RENDER ONLY. This file never imports, reads or writes sim.js, never touches input,
// and uses Math.random for cosmetics only. index.html hands it positions and colours
// after the sim has stepped; replays cannot tell it exists.
//
// The idea: cut gems in a TIG-welded stainless pipe frame, inside a rock-candy geode.
//   gems   — light is traced through the real facet planes of each stone (refract in,
//            bounce, refract out, absorb by distance), so they look like glass, not paint
//   pipe   — brushed stainless; heat tint (straw > bronze > violet > blue) around each weld
//   geode  — agate bands + instanced crystals; a match sends a wave of its colour through it
// There are no lights and no shadow maps: every surface shades itself from one small
// analytic "studio" (studio() below) plus a 6x12 texture of what is on the board, which
// is how the gems throw coloured light on the back plate, the pipe and the wet floor.
//
// Tiers (games/gfx.js): high = bloom + MSAA + colour dispersion + 3 bounces,
// mid (phones) = bloom + 2 bounces, low = no post-processing at all, 1 bounce.

export function createLook(THREE, { renderer, scene, camera, tier, COLS, ROWS, COLORS }) {
  const V3 = THREE.Vector3;
  const rand = (a, b) => a + Math.random() * (b - a);
  const lin = COLORS.map(p => new THREE.Color(p.c));          // linear working colours
  // the glass itself: same hue as the UI colour, pushed deeper so it stays rich when light goes through it
  const glass = [0xff1034, 0xffa01c, 0xfff046, 0x1ce070, 0x1ea0ff, 0xb23cff].map(h => new THREE.Color(h));
  const xOf = c => c - (COLS - 1) / 2;
  const LOW = tier === 'low', HIGH = tier === 'high';

  // ---------------- shared uniforms ----------------
  // One pair per level: [deep rock, crystal light]. Dark and dusty on purpose —
  // the gems are the only saturated things on screen.
  const CAVES = [
    ['#130a2e', '#6d4bd8'], ['#07182e', '#2f7fd0'], ['#04201f', '#1fa08c'], ['#1f0b26', '#b0479f'],
    ['#22100a', '#c4703a'], ['#0a1430', '#5468e0'], ['#220a14', '#c8405e'], ['#0b1f12', '#4aa455'],
    ['#1c1406', '#c79a3c'], ['#160a30', '#8a50e6'], ['#04202c', '#35b0cf'], ['#260812', '#e0485a'],
    ['#1a1626', '#c9c2ea'],
  ].map(p => p.map(h => new THREE.Color(h)));

  const cells = new Float32Array(COLS * ROWS * 4);            // smoothed glow per cell
  const cellBytes = new Uint8Array(COLS * ROWS * 4);
  const boardTex = new THREE.DataTexture(cellBytes, COLS, ROWS, THREE.RGBAFormat);
  boardTex.magFilter = boardTex.minFilter = THREE.LinearFilter;
  boardTex.needsUpdate = true;

  const U = {
    uTime: { value: 0 },
    uCaveA: { value: CAVES[0][0].clone() }, uCaveB: { value: CAVES[0][1].clone() },
    uPulse: { value: new THREE.Color(0, 0, 0) },              // light thrown by the last match
    uWavePos: { value: new THREE.Vector2(0, 0) }, uWaveT: { value: 99 }, uWaveCol: { value: new THREE.Color() },
    uDanger: { value: 0 }, uBoard: { value: boardTex },
  };

  // The studio every shiny thing reflects and refracts. d = world direction, b = blur.
  const STUDIO = /* glsl */`
    uniform float uTime, uDanger, uWaveT; uniform vec3 uCaveA, uCaveB, uPulse, uWaveCol; uniform vec2 uWavePos;
    uniform sampler2D uBoard;
    float sbox(vec3 d, vec3 k, vec3 u, vec2 s, float b){
      float z = dot(d,k); if(z<=0.02) return 0.;
      vec3 v = cross(k,u); vec2 p = abs(vec2(dot(d,u),dot(d,v))/z)-s;
      return 1.-smoothstep(-b,b,max(p.x,p.y));
    }
    vec3 studio(vec3 d, float b){
      vec3 c = mix(uCaveA*.6, uCaveB*.30, smoothstep(-.6,.9,d.y));
      c += vec3(1.,.96,.9)*4.6*sbox(d, normalize(vec3(.35,.78,.55)), normalize(vec3(.84,-.55,0.)), vec2(.42,.26), .03+b);
      c += vec3(.62,.82,1.)*2.6*sbox(d, normalize(vec3(-.86,.12,.45)), vec3(0.,1.,0.), vec2(.95,.10), .03+b);
      c += (uCaveB*1.3+vec3(.5,.2,.45))*1.6*sbox(d, normalize(vec3(.9,-.05,.32)), vec3(0.,1.,0.), vec2(.8,.12), .04+b);
      return c + uPulse*(.10+.25*max(d.y,0.));
    }
    // what a ray sees when it leaves a gem: lit from behind, so stones glow instead of going black
    vec3 backlit(vec3 d){
      float up = d.y*.5+.5;
      float bars = .5+.5*sin(d.x*9.+d.y*5.);
      vec3 c = vec3(.26+1.5*up*up) * (.62+.55*bars*bars);
      return c + studio(d,.05)*.55;
    }
    vec3 boardGlow(vec2 p){          // p in board units (x -3..3, y 0..12)
      vec2 uv = vec2((p.x+${(COLS / 2).toFixed(1)})/${COLS.toFixed(1)}, p.y/${ROWS.toFixed(1)});
      return texture2D(uBoard, uv).rgb;
    }
    float waveRing(float r, float speed, float w){   // expanding ring of the last match
      float x = r - uWaveT*speed; return exp(-x*x/(w*w)) * exp(-uWaveT*1.6);
    }
  `;
  const OUT = `\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n`;
  const mat = (o, extra) => new THREE.ShaderMaterial(Object.assign(o, { uniforms: Object.assign({}, U, extra || {}) }));

  // ---------------- gem geometry: planes -> rounded convex solid ----------------
  // Every stone is a list of planes {n, d}. The mesh is that solid with its edges
  // rounded by r (a real bevel catches the light), the shader traces the same planes.
  function solid(planes, r) {
    const P = planes.map(([x, y, z, d]) => ({ n: new V3(x, y, z).normalize(), d }));
    const faces = P.map(() => []);
    const verts = [];
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) for (let k = j + 1; k < P.length; k++) {
      const a = P[i].n, b = P[j].n, c = P[k].n;
      const bc = new V3().crossVectors(b, c), det = a.dot(bc);
      if (Math.abs(det) < 1e-5) continue;
      const v = bc.multiplyScalar(P[i].d - r)
        .add(new V3().crossVectors(c, a).multiplyScalar(P[j].d - r))
        .add(new V3().crossVectors(a, b).multiplyScalar(P[k].d - r)).divideScalar(det);
      if (P.some(q => q.n.dot(v) > q.d - r + 1e-4)) continue;
      let id = verts.findIndex(w => w.distanceTo(v) < 1e-3);
      if (id < 0) { id = verts.length; verts.push(v); }
      for (const f of [i, j, k]) if (!faces[f].includes(id)) faces[f].push(id);
    }
    // a vertex can sit on more planes than the triple that found it
    faces.forEach((f, i) => verts.forEach((v, id) => { if (Math.abs(P[i].n.dot(v) - (P[i].d - r)) < 1e-3 && !f.includes(id)) f.push(id); }));
    const around = (n) => { const u = new V3(Math.abs(n.y) < .9 ? 0 : 1, Math.abs(n.y) < .9 ? 1 : 0, 0).cross(n).normalize(); return [u, new V3().crossVectors(n, u)]; };
    const pos = [], nor = [];
    const tri = (a, na, b, nb, c, nc) => {
      const g = new V3().subVectors(b, a).cross(new V3().subVectors(c, a));
      if (g.lengthSq() < 1e-14) return;
      const flip = g.dot(new V3().add(na).add(nb).add(nc)) < 0;
      for (const [p, n] of flip ? [[a, na], [c, nc], [b, nb]] : [[a, na], [b, nb], [c, nc]]) { pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z); }
    };
    const at = (v, n) => v.clone().addScaledVector(n, r);
    const mix = (a, b, t) => a.clone().lerp(b, t).normalize();
    const edges = new Map(), SEG = 3;
    faces.forEach((f, i) => {
      if (f.length < 3) return;
      const n = P[i].n, [u, w] = around(n);
      const c = f.reduce((s, id) => s.add(verts[id]), new V3()).divideScalar(f.length);
      f.sort((a, b) => { const A = verts[a].clone().sub(c), B = verts[b].clone().sub(c); return Math.atan2(A.dot(w), A.dot(u)) - Math.atan2(B.dot(w), B.dot(u)); });
      for (let k = 1; k < f.length - 1; k++) tri(at(verts[f[0]], n), n, at(verts[f[k]], n), n, at(verts[f[k + 1]], n), n);
      f.forEach((a, k) => { const b = f[(k + 1) % f.length]; const key = Math.min(a, b) + '_' + Math.max(a, b); (edges.get(key) || edges.set(key, []).get(key)).push(i); });
    });
    for (const [key, fs] of edges) {
      if (fs.length !== 2) continue;
      const [a, b] = key.split('_').map(k => verts[+k]), n1 = P[fs[0]].n, n2 = P[fs[1]].n;
      for (let s = 0; s < SEG; s++) {
        const p = mix(n1, n2, s / SEG), q = mix(n1, n2, (s + 1) / SEG);
        tri(at(a, p), p, at(b, p), p, at(b, q), q); tri(at(a, p), p, at(b, q), q, at(a, q), q);
      }
    }
    verts.forEach((v, id) => {
      const fs = faces.map((f, i) => f.includes(id) && f.length > 2 ? i : -1).filter(i => i >= 0);
      const m = fs.reduce((s, i) => s.add(P[i].n), new V3()).normalize(), [u, w] = around(m);
      fs.sort((a, b) => Math.atan2(P[a].n.dot(w), P[a].n.dot(u)) - Math.atan2(P[b].n.dot(w), P[b].n.dot(u)));
      fs.forEach((f, k) => {
        const n1 = P[f].n, n2 = P[fs[(k + 1) % fs.length]].n;
        for (let s = 0; s < SEG; s++) { const p = mix(n1, n2, s / SEG), q = mix(n1, n2, (s + 1) / SEG); tri(at(v, m), m, at(v, p), p, at(v, q), q); }
      });
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    const lp = [];                                             // true edges, for the landing outline
    for (const key of edges.keys()) for (const k of key.split('_')) { const v = verts[+k]; lp.push(v.x * 1.06, v.y * 1.06, v.z * 1.06); }
    const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    return { g, eg, planes: P.map(p => new THREE.Vector4(p.n.x, p.n.y, p.n.z, p.d)) };
  }
  const ruby = [], mint = [], lemon = [], sapphire = [];
  for (const s of [1, -1]) {
    ruby.push([s, 0, 0, .43], [0, s, 0, .43], [0, 0, s, .43]);
    for (const q of [1, -1]) { ruby.push([s, q, 0, .515], [s, 0, q, .515], [0, s, q, .515]); for (const z of [1, -1]) mint.push([s, q, z, .315]); }
  }
  { const f = (1 + Math.sqrt(5)) / 2;                          // icosahedron faces = dodecahedron corners
    for (const a of [1, -1]) for (const b of [1, -1]) { for (const c of [1, -1]) lemon.push([a, b, c, .405]);
      lemon.push([0, a / f, b * f, .405], [a / f, b * f, 0, .405], [a * f, 0, b / f, .405]); } }
  sapphire.push([0, -1, 0, .43]);
  for (let i = 0; i < 8; i++) { const a = (i + .5) / 8 * Math.PI * 2; sapphire.push([Math.cos(a), .46, Math.sin(a), .222], [Math.cos(a), -1.1, Math.sin(a), .545]); }
  const SHAPES = [
    solid(ruby, .035),
    { g: new THREE.SphereGeometry(.455, 40, 28), planes: null, kind: 1 },
    solid(lemon, .03), solid(mint, .03), solid(sapphire, .03),
    { g: new THREE.TorusGeometry(.315, .155, 22, 48), planes: null, kind: 2 },
  ];
  const REST = [[.16, -.3], [0, 0], [.1, .2], [.12, .38], [.12, .2], [.12, -.2]];   // how each stone sits in its cell

  // ---------------- gem shader ----------------
  const GEM_VS = /* glsl */`
    varying vec3 vP, vN, vCam, vW; varying mat3 vM;
    void main(){
      vP = position; vN = normal; vM = mat3(modelMatrix);
      vCam = (inverse(modelMatrix)*vec4(cameraPosition,1.)).xyz;
      vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz;
      gl_Position = projectionMatrix*viewMatrix*w;
    }`;
  const GEM_FS = /* glsl */`
    varying vec3 vP, vN, vCam, vW; varying mat3 vM;
    uniform vec3 uCol, uGlass; uniform float uFlash, uDead, uSeed;
    #if NP > 0
    uniform vec4 uPl[NP];
    #endif
    ${STUDIO}
    // distance to where the ray leaves the stone, and the inward normal there
    float leave(vec3 o, vec3 d, out vec3 n){
      #if NP > 0
        float t = 9.; n = vec3(0.,1.,0.);
        for(int i=0;i<NP;i++){ float k = dot(uPl[i].xyz,d); if(k>1e-4){ float q=(uPl[i].w-dot(uPl[i].xyz,o))/k; if(q<t){ t=q; n=-uPl[i].xyz; } } }
        return max(t,0.);
      #elif KIND == 1
        float b = dot(o,d); float t = -b+sqrt(max(b*b-dot(o,o)+.207,0.)); n = -normalize(o+d*t); return max(t,0.);
      #else
        // ring: march out of the torus
        float t=.03; for(int i=0;i<6;i++){ vec3 q=o+d*t; float s=.155-length(vec2(length(q.xy)-.315,q.z)); t+=max(s,.012); }
        vec3 q=o+d*t; vec2 c=normalize(q.xy)*.315; n=-normalize(q-vec3(c,0.)); return t;
      #endif
    }
    vec3 absorb(float l){ return exp(-(vec3(1.02)-uGlass)*(l+.12)*DENS); }
    vec3 through(vec3 o, vec3 d, float ior){
      vec3 sum=vec3(0.), T=vec3(1.), n;
      for(int b=0;b<BOUNCES;b++){
        float l = leave(o,d,n); T *= absorb(l); o += d*l;
        #if KIND == 1
          // hard-candy ribbon twisted through the ball
          if(b==0){ vec3 m=o-d*l*.5; float a=atan(m.z,m.x)+m.y*5.5; float r=length(m.xz);
            float rib=smoothstep(.55,.95,sin(a*2.))*smoothstep(.02,.16,r); sum+=T*(uCol*.8+vec3(.30))*rib*.6; T*=1.-rib*.45; }
        #endif
        vec3 x = refract(d,n,ior);
        if(dot(x,x)>0.){ float F=.05+.95*pow(1.-clamp(dot(-d,n),0.,1.),5.); sum+=T*(1.-F)*backlit(normalize(vM*x)); T*=F; }
        d = reflect(d,n); o += n*.001;
      }
      return sum + T*backlit(normalize(vM*d))*.55;
    }
    void main(){
      vec3 rd = normalize(vP-vCam), n = normalize(vN);
      if(dot(rd,n)>0.) n = normalize(n-rd*(dot(rd,n)+.02));
      vec3 o = vP - n*.002;
      #ifdef DISPERSE
        vec3 g = through(o, refract(rd,n,1./1.50), 1.50);
        vec3 c = vec3(through(o, refract(rd,n,1./1.46), 1.46).r, g.g, through(o, refract(rd,n,1./1.55), 1.55).b);
      #else
        vec3 c = through(o, refract(rd,n,1./1.5), 1.5);
      #endif
      vec3 wn = normalize(vM*n), wd = normalize(vW-cameraPosition);
      float f = .045+.955*pow(1.-clamp(dot(-wd,wn),0.,1.),5.);
      vec3 r = reflect(wd,wn);
      c = c*(1.-f)*1.15 + uGlass*(.16+.20*max(wn.y,0.));                       // a little milk in the glass
      vec3 near = boardGlow(vW.xy + r.xy*1.1);                          // the neighbours' colour in the facets
      c += studio(r,.0)*f*1.25 + near*(.05+f*.7);
      // a glint that walks over the stones now and then
      float g1 = fract(uTime*.11+uSeed)*16.-1.; float gl = exp(-pow((dot(vP,vec3(.6,.75,.28))-g1)/.05,2.));
      c += gl*(f*2.5+uCol*.4+vec3(.12));
      c += uPulse*.02;
      c = mix(c, dot(c,vec3(.3,.5,.2))*vec3(.20,.21,.27), uDead);
      c = mix(c, (uCol*1.2+vec3(1.))*2.4, uFlash);
      gl_FragColor = vec4(c,1.);
      ${OUT}
    }`;
  const pools = COLORS.map(() => []);
  function newGem(color) {
    const S = SHAPES[color];
    const defines = { NP: S.planes ? S.planes.length : 0, KIND: S.kind || 0, BOUNCES: LOW ? 1 : HIGH ? 3 : 2, DENS: ['4.6', '3.5', '3.6', '4.2', '3.4', '4.6'][color] };
    if (HIGH) defines.DISPERSE = 1;
    const extra = { uCol: { value: lin[color] }, uGlass: { value: glass[color] }, uFlash: { value: 0 }, uDead: { value: 0 }, uSeed: { value: Math.random() } };
    if (S.planes) extra.uPl = { value: S.planes };
    const m = new THREE.Mesh(S.g, mat({ vertexShader: GEM_VS, fragmentShader: GEM_FS, defines }, extra));
    m.userData.color = color;
    return m;
  }
  // Pooled: a run makes thousands of stones, and disposing materials would drop the shader program.
  function makeCandy(color) {
    const m = pools[color].pop() || newGem(color);
    const u = m.material.uniforms;
    u.uFlash.value = 0; u.uDead.value = 0;
    m.scale.setScalar(1); m.rotation.set(REST[color][0], REST[color][1], 0); m.visible = true;
    m.userData.src = null; m.userData.popped = false; m.userData.rest = REST[color];
    m.userData.ph = u.uSeed.value * 6.28;
    return m;
  }
  function freeCandy(m) { if (!m) return; if (m.parent) m.parent.remove(m); pools[m.userData.color].push(m); }
  const setFlash = (m, v) => { m.material.uniforms.uFlash.value = v; };
  const setDead = (m, v) => { m.material.uniforms.uDead.value = v; };

  const WHITE = new THREE.Color(1, 1, 1);
  // landing ghost: the outline of the same stone
  const ghostMat = mat({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `varying vec3 vN,vD; void main(){ vec4 w=modelMatrix*vec4(position,1.); vN=normalize(mat3(modelMatrix)*normal); vD=normalize(w.xyz-cameraPosition); gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `varying vec3 vN,vD; uniform vec3 uCol; uniform float uA,uFill,uRim; void main(){ float f=1.-abs(dot(normalize(vN),normalize(vD))); gl_FragColor=vec4(mix(uCol,vec3(1.),.25)*(uFill+uRim*f*f*f)*uA,1.); ${OUT} }`,
  }, { uCol: { value: new THREE.Color() }, uA: { value: 1 }, uFill: { value: .02 }, uRim: { value: .05 } });
  const ghostLine = new THREE.LineSegments(SHAPES[0].eg, new THREE.LineBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  const ghost = new THREE.Mesh(SHAPES[0].g, ghostMat); ghost.visible = false; ghost.renderOrder = 2; ghost.add(ghostLine);

  // ---------------- back plate ----------------
  const guide = { value: new THREE.Vector4(0, 0, 0, 12) }, guideCol = { value: new THREE.Color() };
  function buildPlate(group) {
    const m = mat({
      vertexShader: `varying vec2 vP; varying vec3 vW; void main(){ vP=position.xy; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: /* glsl */`
        varying vec2 vP; varying vec3 vW; uniform vec4 uGuide; uniform vec3 uGuideCol;
        ${STUDIO}
        void main(){
          vec2 p = vP + vec2(0.,${(ROWS / 2).toFixed(1)});                 // board units
          vec2 c = fract(p+vec2(${(COLS / 2).toFixed(1)},0.))-.5;
          vec2 q = abs(c)-.40; float d = length(max(q,0.))+min(max(q.x,q.y),0.)-.055;   // tile edge
          float aa = fwidth(p.x)*1.2+.004;
          float tile = 1.-smoothstep(-aa,aa,d);
          float lip = smoothstep(.05,.0,abs(d+.012));
          vec3 wd = normalize(vW-cameraPosition);
          vec3 r = reflect(wd, normalize(vec3(c.x*.05*tile, c.y*.05*tile, 1.)));
          vec3 base = mix(vec3(.0035,.0035,.006), uCaveA*.42+vec3(.004), tile);
          base *= .72+.4*p.y/${ROWS.toFixed(1)};
          base += studio(r,.35)*.018*tile;
          base += lip*(uCaveB*.075+vec3(.012))*(.6+.8*smoothstep(-.4,.4,c.y));
          // coloured light from the stones: tight pool + wide spill
          vec3 g = boardGlow(p)*.6;
          vec3 s = boardGlow(p+vec2(.9,0.))+boardGlow(p-vec2(.9,0.))+boardGlow(p+vec2(0.,.9))+boardGlow(p-vec2(0.,.9));
          base += (g*.24+s*.04)*(.45+.55*tile) + lip*(g*.5+s*.08);
          // guide: a soft shaft from the falling stone to where it lands
          float inCol = 1.-smoothstep(.40,.50,abs(p.x-uGuide.x));
          float span = step(uGuide.y,p.y)*(1.-smoothstep(uGuide.w-.6,uGuide.w+.2,p.y));
          float fall = .35+.65*smoothstep(uGuide.w,uGuide.y,p.y);
          base += uGuideCol*inCol*span*uGuide.z*(.10*fall*tile+.30*lip*fall);
          // the match wave runs over the tiles
          float w = waveRing(length(p-uWavePos),13.,.9);
          base += uWaveCol*w*(.13*tile+.75*lip);
          // heat building at the top when the stack gets there
          float hot = smoothstep(7.5,12.,p.y)*uDanger*(.7+.3*sin(uTime*6.5));
          base += vec3(.75,.05,.07)*hot*(.16*tile+.5*lip);
          gl_FragColor = vec4(base,1.);
          ${OUT}
        }`,
    }, { uGuide: guide, uGuideCol: guideCol });
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(COLS, ROWS), m);
    plate.position.set(0, ROWS / 2, -.52); group.add(plate);
    const slab = new THREE.Mesh(new THREE.BoxGeometry(COLS + .3, ROWS + .12, .22), new THREE.MeshBasicMaterial({ color: 0x050409 }));
    slab.position.set(0, ROWS / 2 - .06, -.64); group.add(slab);
  }

  // ---------------- the pipe frame ----------------
  const PIPE_R = .2, X = COLS / 2 + .255, Y0 = -.255, BEND = .52, TOP = ROWS + .35;
  const PIPE_FS = /* glsl */`
    varying vec3 vN, vW; varying float vS; varying vec2 vL;
    uniform float uWelds[NW];
    ${STUDIO}
    void main(){
      vec3 n = normalize(vN), wd = normalize(vW-cameraPosition);
      #ifdef BEAD
        float rip = sin(vL.x*46.+cos(vL.y)*1.3); n = normalize(n + vec3(0.,rip*.32,rip*.12));   // stack of dimes
      #endif
      vec3 r = reflect(wd,n);
      // brushed: stretch the reflection round the pipe
      vec3 c = (studio(r,.16)+studio(normalize(r+vec3(0.,.22,0.)),.16)+studio(normalize(r-vec3(0.,.22,0.)),.16))/3.;
      float F = .62+.38*pow(1.-clamp(dot(-wd,n),0.,1.),5.);
      float face = max(dot(n,normalize(vec3(.25,.45,.85))),0.);
      c = c*F*vec3(.86,.89,.94)*.8 + vec3(.50,.54,.60)*(pow(face,3.)*.42+pow(face,22.)*.7) + vec3(.045,.05,.06) + uCaveB*.10*max(-n.x*sign(vW.x),0.);
      #ifndef PLAIN
        // heat tint by distance from the nearest weld: straw, bronze, violet, blue, bare
        float d = 9.; for(int i=0;i<NW;i++) d = min(d, abs(vS-uWelds[i]));
        d += .025*sin(vL.y*3.+vS*7.);
        vec3 tint = vec3(.62,.66,.74);
        tint = mix(tint, vec3(.30,.52,1.25), smoothstep(.06,.12,d));
        tint = mix(tint, vec3(.95,.34,1.05), smoothstep(.15,.21,d));
        tint = mix(tint, vec3(1.35,.62,.30), smoothstep(.24,.30,d));
        tint = mix(tint, vec3(1.28,1.02,.55), smoothstep(.33,.40,d));
        tint = mix(tint, vec3(1.), smoothstep(.42,.60,d));
        c *= tint; c += max(tint-vec3(.75),0.)*.05*step(d,.6);
      #endif
      // gems light the inside of the pipe
      float side = sign(-vW.x)*n.x;
      c += boardGlow(vec2(clamp(vW.x,-2.6,2.6), vW.y))*(.06+.5*max(side,0.)*step(.2,vW.y) + .4*max(n.y,0.)*step(vW.y,.2));
      c += uWaveCol*waveRing(length(vW.xy-uWavePos),13.,1.1)*.8;
      c += vec3(.9,.05,.06)*uDanger*smoothstep(8.,12.5,vW.y)*(.25+.12*sin(uTime*6.5));
      gl_FragColor = vec4(c,1.);
      ${OUT}
    }`;
  const PIPE_VS = `attribute float aS; varying vec3 vN,vW; varying float vS; varying vec2 vL;
    void main(){ vS=aS; vL=uv*6.28318; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*viewMatrix*w; }`;
  function buildFrame(group) {
    // one continuous run: down the left leg, round the elbow, along the bottom, round, up the right
    const leg = TOP - (Y0 + BEND), arc = BEND * Math.PI / 2, bot = 2 * (X - BEND), L = 2 * leg + 2 * arc + bot;
    class Run extends THREE.Curve {
      getPoint(t, out = new V3()) {
        let s = t * L;
        if (s <= leg) return out.set(-X, TOP - s, 0);
        s -= leg; if (s <= arc) { const a = Math.PI + s / BEND; return out.set(-X + BEND + Math.cos(a) * BEND, Y0 + BEND + Math.sin(a) * BEND, 0); }
        s -= arc; if (s <= bot) return out.set(-X + BEND + s, Y0, 0);
        s -= bot; if (s <= arc) { const a = 1.5 * Math.PI + s / BEND; return out.set(X - BEND + Math.cos(a) * BEND, Y0 + BEND + Math.sin(a) * BEND, 0); }
        s -= arc; return out.set(X, Y0 + BEND + s, 0);
      }
    }
    const run = new Run();
    const welds = [.06, leg * .5, leg, leg + arc, L - leg - arc, L - leg, L - leg * .5, L - .06];
    const seg = 220, tube = new THREE.TubeGeometry(run, seg, PIPE_R, HIGH ? 24 : 16, false);
    const n = tube.attributes.position.count, aS = new Float32Array(n);
    for (let i = 0; i < n; i++) aS[i] = tube.attributes.uv.getX(i) * L;
    tube.setAttribute('aS', new THREE.BufferAttribute(aS, 1));
    const uW = { uWelds: { value: welds } };
    const zF = -.12, pipe = new THREE.Mesh(tube, mat({ vertexShader: PIPE_VS, fragmentShader: PIPE_FS, defines: { NW: welds.length } }, uW));
    pipe.position.z = zF; group.add(pipe);
    const beadMat = mat({ vertexShader: PIPE_VS, fragmentShader: PIPE_FS, defines: { NW: welds.length, BEAD: 1, PLAIN: 1 } }, uW);
    const plain = mat({ vertexShader: PIPE_VS, fragmentShader: PIPE_FS, defines: { NW: welds.length, PLAIN: 1 } }, uW);
    const bead = new THREE.TorusGeometry(PIPE_R + .004, .032, 10, 56);
    for (const s of welds) {
      const p = run.getPoint(s / L), q = run.getPoint(Math.min(1, s / L + .002)), o = run.getPoint(Math.max(0, s / L - .002));
      const b = new THREE.Mesh(bead, beadMat); b.position.copy(p); b.position.z += zF; b.lookAt(q.sub(o).add(b.position)); group.add(b);
    }
    // weld-neck flanges and bolts on the open ends
    const fl = new THREE.CylinderGeometry(.33, .33, .13, 40), hub = new THREE.CylinderGeometry(.2, PIPE_R, .16, 32), hex = new THREE.CylinderGeometry(.043, .043, .2, 6), bore = new THREE.CircleGeometry(PIPE_R * .82, 28);
    const dark = new THREE.MeshBasicMaterial({ color: 0x020205 });
    for (const x of [-X, X]) {
      const f = new THREE.Mesh(fl, plain); f.position.set(x, TOP + .19, zF); group.add(f);
      const h = new THREE.Mesh(hub, plain); h.position.set(x, TOP + .06, zF); group.add(h);
      const b = new THREE.Mesh(bore, dark); b.rotation.x = -Math.PI / 2; b.position.set(x, TOP + .2562, zF); group.add(b);
      for (let i = 0; i < 8; i++) { const a = (i + .5) / 8 * Math.PI * 2, k = new THREE.Mesh(hex, plain); k.position.set(x + Math.cos(a) * .255, TOP + .19, zF + Math.sin(a) * .255); group.add(k); }
    }
    // saddle feet under the bottom run
    const foot = new THREE.BoxGeometry(.16, .34, .5);
    for (const x of [-1.7, 1.7]) { const m = new THREE.Mesh(foot, plain); m.position.set(x, Y0 - .27, zF); group.add(m); }
  }

  // ---------------- the geode ----------------
  const FLOOR = -.62;
  const NOISE = `float h2(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5); }
    float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y); }
    float fbm(vec2 p){ return vn(p)*.5+vn(p*2.1+7.)*.27+vn(p*4.3+3.)*.15+vn(p*8.7)*.08; }`;
  let crystals, dust;
  function buildWorld() {
    // agate wall: concentric bands, like the cut face of a geode, centred behind the board
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(170, 130), mat({
      depthWrite: false,
      vertexShader: `varying vec2 vP; void main(){ vP=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec2 vP; ${STUDIO} ${NOISE}
        void main(){
          vec2 p=vP; float a=fbm(p*.045+4.), r=length(p*vec2(.82,1.))+ (a-.5)*26. + (fbm(p*.16)-.5)*4.;
          float b=r*.42; float k=floor(b), f=fract(b);
          float tone=h2(vec2(k,3.)), line=smoothstep(.0,.08,f)*smoothstep(1.,.86,f);
          vec3 c=mix(uCaveA*.55, uCaveB*.26, tone*tone)*(.45+.55*line);
          c+=uCaveB*.12*smoothstep(.9,1.,f)*h2(vec2(k,9.));
          c*=.55+.75*fbm(p*.5);
          float rr=length(p);
          c*=smoothstep(78.,18.,rr)*.9+.1;
          c+=uCaveB*.12*exp(-rr*rr/520.);
          c+=uWaveCol*waveRing(rr,46.,6.)*(.15+.85*line)*.20;
          c=mix(uCaveA*.30+uCaveB*.03, c, smoothstep(-13.,3.,p.y));
          c+=vec3(.13,.004,.01)*uDanger*(.5+.2*sin(uTime*6.5))*smoothstep(60.,20.,rr);
          gl_FragColor=vec4(c,1.); ${OUT}
        }`,
    }));
    wall.position.set(0, 9, -34); wall.renderOrder = -10; scene.add(wall);

    // crystals: six-sided points, instanced, growing in clusters out of the walls and floor
    const cp = [], cn = [], ch = [];
    const ring = (y, r) => Array.from({ length: 6 }, (_, i) => new V3(Math.cos(i / 6 * 6.28318) * r, y, Math.sin(i / 6 * 6.28318) * r));
    const A = ring(0, .8), B = ring(.72, 1), T = new V3(.12, 1, .06);
    const put = (a, b, c) => { const g = new V3().subVectors(b, a).cross(new V3().subVectors(c, a)).normalize(); for (const v of [a, b, c]) { cp.push(v.x, v.y, v.z); cn.push(g.x, g.y, g.z); ch.push(v.y); } };
    for (let i = 0; i < 6; i++) { const j = (i + 1) % 6; put(A[i], B[i], B[j]); put(A[i], B[j], A[j]); put(B[i], T, B[j]); }
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3)); cg.setAttribute('normal', new THREE.Float32BufferAttribute(cn, 3)); cg.setAttribute('aH', new THREE.Float32BufferAttribute(ch, 1));
    const list = [];
    let sd = 137; const R = () => { sd = (sd * 16807) % 2147483647; return sd / 2147483647; };   // fixed layout, same cave every visit
    const cluster = (c, dir, n, size) => {
      for (let i = 0; i < n; i++) {
        const d = dir.clone().add(new V3(R() - .5, R() - .5, R() - .5).multiplyScalar(i ? 1.25 : .3)).normalize();
        const len = size * (i ? .35 + R() * .6 : 1.1), w = len * (.11 + R() * .09);
        const p = c.clone().add(new V3(R() - .5, R() - .5, R() - .5).multiplyScalar(size * .5)).addScaledVector(d, -len * .25);
        list.push({ p, d, len, w, k: R() });
      }
    };
    const N = LOW ? 34 : 58;
    for (let i = 0; i < N; i++) {                              // walls + ceiling
      const az = (R() * 1.24 - 1.12) * Math.PI, el = -.12 + R() * 1.45;
      const u = new V3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
      const c = new V3(u.x * 25, 4 + u.y * 19, -6 + u.z * 19);
      cluster(c, u.clone().negate().add(new V3(0, .15, 0)).normalize(), 7, 3.2 + R() * 4.2);
    }
    for (let i = 0; i < (LOW ? 14 : 26); i++) {                // floor, kept clear of the board
      const s = i % 2 ? 1 : -1, x = s * (5.4 + R() * 13), z = -11 + R() * 13;
      cluster(new V3(x, FLOOR - .1, z), new V3(s * .28, 1, .1).normalize(), 6, 1.1 + R() * 2.3 + Math.abs(x) * .08);
    }
    crystals = new THREE.InstancedMesh(cg, mat({
      vertexShader: `attribute float aH; attribute float aK; varying vec3 vN,vW; varying float vH,vK;
        void main(){ mat4 m=modelMatrix*instanceMatrix; vec4 w=m*vec4(position,1.); vW=w.xyz; vH=aH; vK=aK;
          mat3 q=mat3(m); vec3 s=vec3(dot(q[0],q[0]),dot(q[1],q[1]),dot(q[2],q[2])); vN=normalize(q*(normal/s)); gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `varying vec3 vN,vW; varying float vH,vK; ${STUDIO}
        void main(){
          vec3 n=normalize(vN), wd=normalize(vW-cameraPosition);
          float f=.06+.94*pow(1.-clamp(dot(-wd,n),0.,1.),4.);
          vec3 tone=mix(uCaveB, uCaveB.brg, vK*.28);
          float inner=pow(clamp(vH,0.,1.),2.2);
          vec3 c=uCaveA*.35 + tone*(.035+.34*inner)*(.55+.45*n.y+.35*n.z);
          c+=studio(reflect(wd,n),.12)*f*.45;
          c+=tone*.05*(.5+.5*sin(vH*24.+vK*40.))*inner;
          float r=length(vW-vec3(uWavePos.x,uWavePos.y,0.));
          c+=uWaveCol*waveRing(r,34.,4.)*(.05+.75*inner)*(.4+.6*max(n.z,0.));
          c+=uPulse*.05*inner;
          c+=boardGlow(vec2(clamp(vW.x,-2.5,2.5),clamp(vW.y,.5,11.)))*.35*smoothstep(12.,3.,length(vec2(max(abs(vW.x)-3.,0.),vW.z)))*(.3+.7*max(dot(n,normalize(vec3(-vW.x,2.,-vW.z))),0.));
          float fog=smoothstep(22.,58.,length(vW-cameraPosition)); c=mix(c,uCaveA*.30+uCaveB*.03,fog*.86);
          c*=.35+.65*smoothstep(-1.,2.5,vW.y+vH);
          c+=vec3(.35,.01,.02)*uDanger*inner*.35;
          gl_FragColor=vec4(c,1.); ${OUT}
        }`,
    }), list.length);
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), up = new V3(0, 1, 0), aK = new Float32Array(list.length);
    list.forEach((c, i) => { Q.setFromUnitVectors(up, c.d); M.compose(c.p, Q, new V3(c.w, c.len, c.w)); crystals.setMatrixAt(i, M); aK[i] = c.k; });
    cg.setAttribute('aK', new THREE.InstancedBufferAttribute(aK, 1));
    crystals.frustumCulled = false; scene.add(crystals);

    // wet floor. The board's reflection is solved per pixel (mirror the ray, hit the board
    // plane, read the 6x12 texture), so it costs one lookup instead of a second render.
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 70), mat({
      vertexShader: `varying vec3 vW; void main(){ vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `varying vec3 vW; ${STUDIO} ${NOISE}
        vec3 board(vec2 p, float s){ vec2 e=smoothstep(vec2(s),vec2(-s),abs(p-vec2(0.,6.))-vec2(3.,6.)); return boardGlow(vec2(p.x,clamp(p.y,.2,11.8)))*e.x*e.y; }
        void main(){
          vec3 wd=normalize(vW-cameraPosition);
          float n1=fbm(vW.xz*1.1+uTime*.03), n2=fbm(vW.zx*1.4-uTime*.025);
          float wet=smoothstep(.36,.62,fbm(vW.xz*.22+9.));
          vec3 n=normalize(vec3((n1-.5)*.10,1.,(n2-.5)*.16));
          vec3 r=reflect(wd,n);
          float f=.05+.95*pow(1.-clamp(-wd.y,0.,1.),4.);
          vec3 c=(uCaveA*.22+uCaveB*.012)*(.5+.9*n1);
          vec3 refl=studio(r,.4)*.22;
          float t=(-.0-vW.z)/min(r.z,-.02);
          if(r.z<0. && t>0.){ vec2 h=vW.xy+r.xy*t; float s=.18+t*.12;
            vec3 g=board(h,s)*.5+(board(h+vec2(.35,.5),s)+board(h-vec2(.35,-.6),s)+board(h+vec2(0.,1.3),s))*.18;
            float pipe=exp(-pow((abs(h.x)-3.23)/(.13+s*.3),2.))*smoothstep(13.2,11.5,h.y)*step(-.3,h.y);
            refl+=g*1.5+vec3(.55,.6,.68)*pipe*.45; }
          c+=refl*f*(.35+.65*wet)*1.6;
          c+=boardGlow(vec2(clamp(vW.x,-2.5,2.5),.5))*.10*exp(-dot(vW.xz*vec2(.3,.5),vW.xz*vec2(.3,.5)));
          c*=1.-.65*exp(-pow(max(abs(vW.x)-3.,0.)*1.6,2.)-pow(vW.z*1.5,2.));
          c+=uWaveCol*waveRing(length(vW.xz-vec2(uWavePos.x,0.)),20.,1.8)*.14;
          float fog=smoothstep(20.,46.,length(vW-cameraPosition)); c=mix(c,uCaveA*.30+uCaveB*.03,fog);
          gl_FragColor=vec4(c,1.); ${OUT}
        }`,
    }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(0, FLOOR, -10); scene.add(floor);

    // sugar dust hanging in the air
    const n = LOW ? 60 : 170, dp = new Float32Array(n * 3), dk = new Float32Array(n);
    for (let i = 0; i < n; i++) { dp[i * 3] = (R() - .5) * 34; dp[i * 3 + 1] = R() * 20 - .5; dp[i * 3 + 2] = -14 + R() * 22; dk[i] = R(); }
    const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(dp, 3)); dg.setAttribute('aK', new THREE.BufferAttribute(dk, 1));
    dust = new THREE.Points(dg, mat({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `attribute float aK; uniform float uTime,uPx; varying float vA; void main(){ vec3 p=position; p.y=mod(p.y+uTime*(.05+.12*aK)+.5,20.)-.5; p.x+=sin(uTime*.2+aK*40.)*.8; p.z+=cos(uTime*.17+aK*30.)*.6;
        vec4 v=viewMatrix*vec4(p,1.); gl_Position=projectionMatrix*v; vA=(.25+.75*pow(.5+.5*sin(uTime*(.6+aK)+aK*50.),3.))*smoothstep(-.5,2.,p.y)*smoothstep(19.5,16.,p.y); gl_PointSize=uPx*(.035+.05*aK)/-v.z; }`,
      fragmentShader: `varying float vA; uniform vec3 uCaveB,uPulse; void main(){ float d=length(gl_PointCoord-.5)*2.; gl_FragColor=vec4((uCaveB*.6+vec3(.35)+uPulse*.5)*pow(max(1.-d,0.),2.)*vA*.8,1.); ${OUT} }`,
    }, { uPx: uPx }));
    dust.frustumCulled = false; scene.add(dust);
  }
  const uPx = { value: 1000 };                                 // pixels per world unit at distance 1

  // ---------------- FX: shards, sparks, drop trails, rings ----------------
  const NSH = LOW ? 120 : 420, NSP = LOW ? 120 : 420;
  const shards = [], sparks = [];
  let shardMesh, sparkPts, fxGroup;
  const trails = [], rings = [];
  function buildFx(group) {
    fxGroup = group;
    const a = new V3(0, .62, 0), b = new V3(-.42, -.3, .22), c = new V3(.46, -.22, .12), d = new V3(.02, -.12, -.36), sp = [], sn = [];
    for (const f of [[a, b, c], [a, c, d], [a, d, b], [b, d, c]]) { const g = new V3().subVectors(f[1], f[0]).cross(new V3().subVectors(f[2], f[0])).normalize(); for (const v of f) { sp.push(v.x, v.y, v.z); sn.push(g.x, g.y, g.z); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(sn, 3));
    shardMesh = new THREE.InstancedMesh(g, mat({
      vertexShader: `varying vec3 vN,vW,vC; void main(){ mat4 m=modelMatrix*instanceMatrix; vec4 w=m*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(m)*normal); vC=instanceColor; gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: `varying vec3 vN,vW,vC; ${STUDIO} void main(){ vec3 n=normalize(vN),wd=normalize(vW-cameraPosition); float f=.08+.92*pow(max(1.-abs(dot(wd,n)),0.),4.);
        vec3 c=vC*backlit(refract(wd,n,.7))*1.5+vC*.35+studio(reflect(wd,n),.02)*(f+.12); gl_FragColor=vec4(c,1.); ${OUT} }`,
    }), NSH);
    shardMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(NSH * 3), 3);
    shardMesh.count = 0; shardMesh.frustumCulled = false; group.add(shardMesh);
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NSP * 3), 3)); pg.setAttribute('aC', new THREE.BufferAttribute(new Float32Array(NSP * 4), 4));
    sparkPts = new THREE.Points(pg, mat({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `attribute vec4 aC; uniform float uPx; varying vec3 vC; void main(){ vC=aC.rgb; vec4 v=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*v; gl_PointSize=max(1.5,uPx*aC.a/-v.z); }`,
      fragmentShader: `varying vec3 vC; void main(){ float d=length(gl_PointCoord-.5)*2.; float k=max(1.-d,0.); gl_FragColor=vec4(vC*(k*k+pow(k,8.)*3.),1.); ${OUT} }`,
    }, { uPx: uPx }));
    sparkPts.frustumCulled = false; group.add(sparkPts);
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        vertexShader: `varying vec2 vU; void main(){ vU=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
        fragmentShader: `varying vec2 vU; uniform vec3 uCol; uniform float uK; void main(){ float x=abs(vU.x-.5)*2.; float core=exp(-x*x*14.), wide=exp(-x*x*3.); float y=pow(max(1.-vU.y,0.),1.4)*smoothstep(uK*1.1-.1,uK*1.1+.25,1.-vU.y); gl_FragColor=vec4((uCol*wide*.7+(uCol+vec3(.6))*core*.9)*y*(1.-uK)*(1.-x),1.); ${OUT} }`,
      }, { uCol: { value: new THREE.Color() }, uK: { value: 1 } }));
      m.visible = false; group.add(m); trails.push({ m, t: 9 });
    }
  }
  const ringGeo = new THREE.PlaneGeometry(2, 2);
  function ring(pos, color, size, dur) {
    let r = rings.find(q => q.t >= q.dur);
    if (!r) {
      if (rings.length > 28) return;
      r = { t: 9, dur: 0, m: new THREE.Mesh(ringGeo, mat({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        vertexShader: `varying vec2 vU; void main(){ vU=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
        fragmentShader: `varying vec2 vU; uniform vec3 uCol; uniform float uK; void main(){ float d=length(vU); float w=.03+.10*(1.-uK); float x=(d-.86)/w; float r=exp(-x*x)+.35*smoothstep(.2,.86,d)*step(d,.86)*(1.-uK); gl_FragColor=vec4((uCol+vec3(.25))*r*pow(max(1.-uK,0.),1.5),1.); ${OUT} }`,
      }, { uCol: { value: new THREE.Color() }, uK: { value: 0 } })) };
      rings.push(r); fxGroup.add(r.m);
    }
    r.m.position.copy(pos); r.m.position.z += .5; r.size = size; r.dur = dur || .45; r.t = 0;
    r.m.material.uniforms.uCol.value.copy(lin[color]); r.m.visible = true;
  }
  function shatter(pos, color, power) {
    const n = LOW ? 5 : HIGH ? 15 : 10, c = lin[color];
    for (let i = 0; i < n && shards.length < NSH; i++) {
      const a = Math.random() * 6.283, s = rand(1.4, 4.6) * power;
      shards.push({ p: new V3(pos.x + rand(-.3, .3), pos.y + rand(-.3, .3), pos.z + rand(-.1, .35)), v: new V3(Math.cos(a) * s, Math.sin(a) * s + 2.2, rand(1.5, 6)),
        ax: new V3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize(), w: rand(5, 17), a: 0, sz: rand(.13, .34), t: 0, life: rand(.75, 1.35), c });
    }
    spark(pos, color, LOW ? 4 : 12, 5 * power, .16);
  }
  function spark(pos, color, n, speed, size, hot) {
    for (let i = 0; i < n && sparks.length < NSP; i++) {
      const a = Math.random() * 6.283, s = speed * rand(.25, 1), up = hot ? Math.abs(Math.sin(a)) : Math.sin(a);
      const c = lin[color]; const w = hot ? .75 : .3;
      sparks.push({ p: new V3(pos.x + rand(-.2, .2), pos.y, pos.z + rand(0, .3)), v: new V3(Math.cos(a) * s, up * s, rand(-.4, 1) * s * .6),
        t: 0, life: rand(.3, .85), sz: size * rand(.5, 1.2), r: c.r * (1 - w) + w * 1.0, g: c.g * (1 - w) + w * .72, b: c.b * (1 - w) + w * .42 });
    }
  }
  function trail(x, yTop, yBot, color) {
    const len = yTop - yBot; if (len < 1) return;
    const t = trails.reduce((a, b) => a.t > b.t ? a : b);
    t.t = 0; t.m.visible = true; t.m.scale.set(1.05, len + .3, 1); t.m.position.set(x, yBot + len / 2, .05);
    t.m.material.uniforms.uCol.value.copy(lin[color]);
  }
  function wave(x, y, color, power) {
    U.uWavePos.value.set(x, y); U.uWaveT.value = 0;
    U.uWaveCol.value.copy(lin[color]).multiplyScalar(.9 + power * .45);
    U.uPulse.value.copy(lin[color]).multiplyScalar(.7 + power * .5);
  }
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new V3();
  function updateFx(dt) {
    for (let i = shards.length - 1; i >= 0; i--) {
      const s = shards[i]; s.t += dt; if (s.t >= s.life) { shards[i] = shards[shards.length - 1]; shards.pop(); continue; }
      s.v.y -= 15 * dt; s.v.multiplyScalar(1 - .7 * dt); s.p.addScaledVector(s.v, dt); s.a += s.w * dt;
      if (s.p.y < -.4 && s.v.y < 0 && s.p.z > .3) { s.p.y = -.4; s.v.y *= -.42; s.v.x *= .7; s.w *= .6; }
    }
    shards.forEach((s, i) => {
      _q.setFromAxisAngle(s.ax, s.a); const k = Math.min(1, (s.life - s.t) / .3) * s.sz; _m.compose(s.p, _q, _s.set(k, k, k)); shardMesh.setMatrixAt(i, _m); shardMesh.setColorAt(i, s.c);
    });
    if (shardMesh.count || shards.length) { shardMesh.count = shards.length; shardMesh.instanceMatrix.needsUpdate = true; shardMesh.instanceColor.needsUpdate = true; }
    const P = sparkPts.geometry.attributes.position, C = sparkPts.geometry.attributes.aC, had = sparks.length;
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i]; s.t += dt; if (s.t >= s.life) { sparks[i] = sparks[sparks.length - 1]; sparks.pop(); continue; }
      s.v.y -= 11 * dt; s.p.addScaledVector(s.v, dt); if (s.p.y < -.05 && s.v.y < 0 && s.p.z > .1) { s.p.y = -.05; s.v.y *= -.5; }
    }
    if (had) {
      sparks.forEach((s, i) => { const k = 1 - s.t / s.life; P.setXYZ(i, s.p.x, s.p.y, s.p.z); C.setXYZW(i, s.r * k * 1.6, s.g * k * 1.6, s.b * k * 1.6, s.sz * (.5 + .5 * k)); });
      P.needsUpdate = C.needsUpdate = true;
    }
    sparkPts.geometry.setDrawRange(0, sparks.length); sparkPts.visible = sparks.length > 0;
    for (const t of trails) if (t.m.visible) { t.t += dt; const k = t.t / .34; if (k >= 1) t.m.visible = false; else t.m.material.uniforms.uK.value = k; }
    for (const r of rings) if (r.m.visible) { r.t += dt; const k = r.t / r.dur; if (k >= 1) { r.m.visible = false; continue; } r.m.scale.setScalar(.35 + (1 - Math.pow(1 - k, 3)) * r.size * .5); r.m.material.uniforms.uK.value = k; }
  }
  function clearFx() {
    shards.length = sparks.length = 0; if (shardMesh) shardMesh.count = 0; if (sparkPts) sparkPts.visible = false;
    trails.forEach(t => { t.m.visible = false; t.t = 9; }); rings.forEach(r => { r.m.visible = false; r.t = 9; }); U.uWaveT.value = 99;
  }

  // ---------------- per-frame ----------------
  // cellsNow: Int8Array-like [r*COLS+c] = colour or -1
  let caveLevel = 0;
  function update(dt, t, level, danger, cellsNow, falling) {
    U.uTime.value = t; U.uWaveT.value += dt;
    U.uPulse.value.multiplyScalar(Math.exp(-dt * 3.4));
    U.uDanger.value += ((danger ? 1 : 0) - U.uDanger.value) * Math.min(1, dt * 3);
    caveLevel = level % CAVES.length;
    const k = Math.min(1, dt * 1.1);
    U.uCaveA.value.lerp(CAVES[caveLevel][0], k); U.uCaveB.value.lerp(CAVES[caveLevel][1], k);
    const e = Math.min(1, dt * 11);
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c, col = cellsNow ? cellsNow[i] : -1; let R = 0, Gg = 0, B = 0, w = col >= 0 ? .8 : 0;
      if (falling && falling.col === c) { const d = 1 - Math.abs(falling.y - .5 - r); if (d > 0 && col < 0) { w = d; const q = lin[falling.color]; R = q.r * w; Gg = q.g * w; B = q.b * w; } }
      if (col >= 0) { const q = lin[col]; R = q.r * w; Gg = q.g * w; B = q.b * w; }
      const j = i * 4; cells[j] += (R - cells[j]) * e; cells[j + 1] += (Gg - cells[j + 1]) * e; cells[j + 2] += (B - cells[j + 2]) * e;
      cellBytes[j] = cells[j] * 255; cellBytes[j + 1] = cells[j + 1] * 255; cellBytes[j + 2] = cells[j + 2] * 255; cellBytes[j + 3] = 255;
    }
    boardTex.needsUpdate = true;
  }
  function setGuide(on, x, row, y, color, t) {
    ghost.visible = on; guide.value.z = on ? 1 : 0; if (!on) return;
    guide.value.set(x, row, 1, Math.min(ROWS, y)); guideCol.value.copy(lin[color]);
    const eg = SHAPES[color].eg; ghostLine.visible = !!eg; if (eg) ghostLine.geometry = eg;
    ghostMat.uniforms.uRim.value = eg ? .05 : 1.5;          // ball and ring have no edges: glow the rim instead
    ghost.geometry = SHAPES[color].g; ghost.position.set(x, row + .5, 0); ghost.rotation.set(REST[color][0], REST[color][1], 0);
    ghostMat.uniforms.uCol.value.copy(lin[color]); ghostMat.uniforms.uA.value = (y - row < 1.4 ? .25 : .85) * (.85 + .15 * Math.sin(t * 5));
    ghostLine.material.color.copy(lin[color]).lerp(WHITE, .35); ghostLine.material.opacity = ghostMat.uniforms.uA.value * .8;
  }

  // ---------------- output: HDR target -> bloom -> screen ----------------
  const canPost = !LOW && renderer.capabilities.isWebGL2 && (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
  let post = canPost, bloomOn = canPost, rt = null; const mips = [];
  const quadScene = new THREE.Scene(), quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const tri3 = new THREE.BufferGeometry(); tri3.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new THREE.Mesh(tri3, null); quad.frustumCulled = false; quadScene.add(quad);
  const PV = 'varying vec2 vU; void main(){ vU=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }';
  const pass = (fs, u, o) => new THREE.ShaderMaterial(Object.assign({ vertexShader: PV, fragmentShader: 'varying vec2 vU; uniform sampler2D tA; uniform vec2 uS;' + fs, uniforms: Object.assign({ tA: { value: null }, uS: { value: new THREE.Vector2() } }, u), depthTest: false, depthWrite: false }, o));
  const downMat = pass(`uniform float uT; void main(){ vec3 c=vec3(0.); vec2 h=uS;
      c+=texture2D(tA,vU).rgb*4.; c+=texture2D(tA,vU+h).rgb+texture2D(tA,vU-h).rgb+texture2D(tA,vU+vec2(h.x,-h.y)).rgb+texture2D(tA,vU+vec2(-h.x,h.y)).rgb; c/=8.;
      if(uT>0.){ c=clamp(c,vec3(0.),vec3(12.)); float l=max(c.r,max(c.g,c.b)); c*=max(l-uT,0.)/max(l,.001); } gl_FragColor=vec4(c,1.); }`, { uT: { value: 0 } });
  const upMat = pass(`void main(){ vec2 h=uS; vec3 c=texture2D(tA,vU).rgb*4.+(texture2D(tA,vU+vec2(h.x,0.)).rgb+texture2D(tA,vU-vec2(h.x,0.)).rgb+texture2D(tA,vU+vec2(0.,h.y)).rgb+texture2D(tA,vU-vec2(0.,h.y)).rgb)*2.
      +texture2D(tA,vU+h).rgb+texture2D(tA,vU-h).rgb+texture2D(tA,vU+vec2(h.x,-h.y)).rgb+texture2D(tA,vU+vec2(-h.x,h.y)).rgb; gl_FragColor=vec4(c/16.*.82,1.); }`, {}, { blending: THREE.AdditiveBlending, transparent: true });
  const outMat = pass(`uniform sampler2D tB; uniform float uB,uTime; float hh(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715)))); }
      void main(){ vec3 c=texture2D(tA,vU).rgb+texture2D(tB,vU).rgb*uB; vec2 q=vU-.5; c*=1.-dot(q,q)*.55; gl_FragColor=vec4(c,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      gl_FragColor.rgb+=(hh(gl_FragCoord.xy)-.5)/255.; }`, { tB: { value: null }, uB: { value: .16 }, uTime: U.uTime });
  function resize() {
    const s = renderer.getDrawingBufferSize(new THREE.Vector2());
    uPx.value = s.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
    if (!canPost) return;
    if (!rt) rt = new THREE.WebGLRenderTarget(s.x, s.y, { type: THREE.HalfFloatType, samples: HIGH ? (s.x * s.y > 5e6 ? 2 : 4) : 0 });
    else rt.setSize(s.x, s.y);
    let w = s.x, h = s.y;
    for (let i = 0; i < 5; i++) { w = Math.max(2, w >> 1); h = Math.max(2, h >> 1); if (!mips[i]) mips[i] = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false }); else mips[i].setSize(w, h); }
  }
  // Build every FX shader up front, so the first match of a run doesn't stutter.
  function prewarm() {
    ring(new V3(0, -50, 0), 0, 1, .01);
    renderer.setRenderTarget(post ? rt : null); renderer.compile(scene, camera); renderer.setRenderTarget(null);
    clearFx();
  }
  function blit(m, src, dst, texel) { quad.material = m; m.uniforms.tA.value = src.texture; m.uniforms.uS.value.set(texel / src.width, texel / src.height); renderer.setRenderTarget(dst); renderer.render(quadScene, quadCam); }
  function render() {
    if (!post || !rt) { renderer.setRenderTarget(null); renderer.render(scene, camera); return; }
    renderer.setRenderTarget(rt); renderer.render(scene, camera);
    outMat.uniforms.uB.value = bloomOn ? .62 : 0;
    if (bloomOn) {
      const ac = renderer.autoClear;
      downMat.uniforms.uT.value = 1.0; blit(downMat, rt, mips[0], 1); downMat.uniforms.uT.value = 0;
      for (let i = 1; i < 5; i++) blit(downMat, mips[i - 1], mips[i], 1);
      renderer.autoClear = false; for (let i = 4; i > 0; i--) blit(upMat, mips[i], mips[i - 1], 1);
      renderer.autoClear = ac;
    }
    outMat.uniforms.tB.value = mips[0].texture;
    blit(outMat, rt, null, 1);
  }
  // Mid-run step-down: drop the bloom only (no shader recompiles while someone is playing).
  // Once we're off the board, drop the whole post chain.
  function lowerQuality(full) { bloomOn = false; if (full) post = false; }
  function setTier(t) { if (t === 'low') lowerQuality(true); else if (canPost) { post = bloomOn = true; } }

  // Little portraits of each stone for the HUD (NEXT) and the how-to card.
  function icons(px) {
    const sc = new THREE.Scene(), cam = new THREE.PerspectiveCamera(20, 1, .1, 20); cam.position.set(0, .3, 3.5); cam.lookAt(0, 0, 0);
    const t = new THREE.WebGLRenderTarget(px, px, { samples: LOW ? 0 : 4 }), buf = new Uint8Array(px * px * 4), out = [];
    const pr = renderer.getClearAlpha(); renderer.setClearAlpha(0);
    for (let c = 0; c < COLORS.length; c++) {
      const m = makeCandy(c); sc.add(m); renderer.setRenderTarget(t); renderer.clear(); renderer.render(sc, cam);
      renderer.readRenderTargetPixels(t, 0, 0, px, px, buf); freeCandy(m);
      const cv = document.createElement('canvas'); cv.width = cv.height = px; const g = cv.getContext('2d'), im = g.createImageData(px, px);
      const enc = v => { v = Math.min(1, v / 255 * 1.08); return 255 * (v < .0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - .055); };
      for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) { const i = ((px - 1 - y) * px + x) * 4, j = (y * px + x) * 4, a = buf[i + 3], k = a ? 255 / a : 0; im.data[j] = enc(buf[i] * k); im.data[j + 1] = enc(buf[i + 1] * k); im.data[j + 2] = enc(buf[i + 2] * k); im.data[j + 3] = a; }
      g.putImageData(im, 0, 0); out.push(cv.toDataURL());
    }
    renderer.setRenderTarget(null); renderer.setClearAlpha(pr); t.dispose();
    return out;
  }

  return { makeCandy, freeCandy, setFlash, setDead, ghost, buildPlate, buildFrame, buildWorld, buildFx, ring, shatter, spark, trail, wave, updateFx, clearFx, update, setGuide, resize, render, prewarm, lowerQuality, setTier, icons, REST, stats: () => ({ post, bloomOn, tier, shards: shards.length, sparks: sparks.length, calls: renderer.info.render.calls }) };
}
