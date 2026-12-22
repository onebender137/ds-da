// BioBlocks look — everything you SEE, nothing that plays. (2026-12-21)
//
// RENDER ONLY. This file never imports, reads or writes sim.js and never touches input. index.html
// hands it positions after the sim has stepped, and Math.random is used for cosmetics only, so
// challenge replays and VERSUS cannot tell it exists.
//
// The idea: every piece is a molecule growing in a stainless bioreactor.
//   atoms  — a glass shell with that element alive inside it (same colours as always):
//            Xe plasma globe · C buckyball · N marbled liquid · S crystal · O fizzing liquid ·
//            Co polished metal · P smouldering ember · dead grey tissue for VERSUS garbage
//   bonds  — the glass necks between them, with charge running through
//   well   — a microplate: 200 dimples that pick up the colour of whatever sits next to them
//   tubes  — the sight glasses either side fill up with your lines; full = next level
//   behind — DNA, drifting cells and light shafts; each level has its own colour
// No three.js lights, no shadow maps: surfaces shade themselves from one small analytic studio plus
// a 12x24 texture of the board (that is how atoms throw light on the plate and on each other).
//
// Tiers (games/gfx.js): high = bloom + MSAA, mid (phones) = bloom, low / SAFE = straight to canvas.
import { RoundedBoxGeometry } from './jsm/geometries/RoundedBoxGeometry.js';

export const KINDS = ['I', 'O', 'T', 'S', 'Z', 'J', 'L', 'G', 'H'];        // shader branches on this order
const SYM = ['Xe', 'C', 'N', 'S', 'O', 'Co', 'P', '', 'H'];

export function createLook(THREE, { renderer, scene, camera, tier }) {
  const V3 = THREE.Vector3, C = h => new THREE.Color(h), rand = (a, b) => a + Math.random() * (b - a);
  const LOW = tier === 'low', HIGH = tier === 'high', R = .44;
  const TINT = ['#00c4f5', '#6cf00c', '#ff22dc', '#ffcf00', '#ff2030', '#2f6bff', '#ff6c04', '#55646c', '#dfeeff'].map(C);
  const kind = t => Math.max(0, KINDS.indexOf(t));
  const WORLDS = [                                                         // [deep water, light], one per level
    ['#04182c', '#18b4e0'], ['#03211f', '#14c9a0'], ['#1a0a30', '#9a5cff'], ['#2a0820', '#ff4fa0'], ['#2a1206', '#ff9a3c'],
    ['#0a2408', '#7ddc3a'], ['#08123a', '#4f7dff'], ['#2a0608', '#ff5548'], ['#1e1a04', '#e8c53a'], ['#161a26', '#c8d8f0'],
  ].map(w => w.map(C));
  let world = WORLDS[0];

  // ---------------- shared uniforms + shader library ----------------
  const FC = 12, FR = 24, fNow = new Float32Array(FC * FR * 4), fTo = new Float32Array(FC * FR * 4), fBytes = new Uint8Array(FC * FR * 4);
  const fieldTex = new THREE.DataTexture(fBytes, FC, FR, THREE.RGBAFormat); fieldTex.magFilter = fieldTex.minFilter = THREE.LinearFilter; fieldTex.needsUpdate = true;
  const NW = 5;
  const U = {
    uTime: { value: 0 }, uDanger: { value: 0 }, uDrain: { value: 0 }, uFill: { value: 0 }, uSurge: { value: 0 },
    uA: { value: world[0].clone() }, uB: { value: world[1].clone() }, uPulse: { value: C(0) }, uField: { value: fieldTex },
    uWv: { value: Array.from({ length: NW }, () => new THREE.Vector4(0, 0, 99, 0)) }, uWc: { value: Array.from({ length: NW }, () => C(0)) },
    uCol: { value: TINT }, uPc: { value: C(0) }, uGuide: { value: new THREE.Vector4(0, 0, 0, 0) }, uGa: { value: 0 },
  };
  const LIB = /* glsl */`
    uniform float uTime,uDanger,uDrain,uFill,uSurge,uGa; uniform vec3 uA,uB,uPulse,uPc; uniform vec4 uWv[${NW}],uGuide; uniform vec3 uWc[${NW}]; uniform sampler2D uField;
    float h1(float p){ return fract(sin(p*127.1)*43758.5); }
    float h2(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5); }
    float h3(vec3 p){ return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5); }
    float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y); }
    float vn3(vec3 p){ vec3 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
    float sbox(vec3 d, vec3 k, vec3 u, vec2 s, float b){ float z=dot(d,k); if(z<=.02) return 0.; vec3 v=cross(k,u); vec2 p=abs(vec2(dot(d,u),dot(d,v))/z)-s; return 1.-smoothstep(-b,b,max(p.x,p.y)); }
    vec3 studio(vec3 d, float b){               // what shiny things reflect
      vec3 c=mix(uA*.7,uB*.35,smoothstep(-.7,.9,d.y));
      c+=vec3(1.,.98,.95)*4.6*sbox(d,normalize(vec3(-.42,.74,.52)),normalize(vec3(.87,.49,0.)),vec2(.30,.20),.03+b);
      c+=(uB*.9+vec3(.35))*2.0*sbox(d,normalize(vec3(.90,.10,.42)),vec3(0.,1.,0.),vec2(.80,.08),.03+b);
      c+=(uB+vec3(.1))*1.3*sbox(d,normalize(vec3(-.95,-.1,.25)),vec3(0.,1.,0.),vec2(.8,.12),.04+b);
      return c+uPulse*(.10+.25*max(d.y,0.)); }
    vec4 field(vec2 p){ return texture2D(uField,(p+vec2(6.,12.))/vec2(${FC}.,${FR}.)); }
    vec3 waves(vec2 p, float w, float speed){ vec3 c=vec3(0.); for(int i=0;i<${NW};i++){ float x=length(p-uWv[i].xy)-uWv[i].z*speed; c+=uWc[i]*uWv[i].w*exp(-x*x/(w*w))*exp(-uWv[i].z*2.4); } return c; }
  `;
  const OUT = `\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n`;
  const WVS = `varying vec3 vN,vW; varying vec2 vU; void main(){ vU=uv; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*viewMatrix*w; }`;
  const mat = (o, extra) => new THREE.ShaderMaterial(Object.assign(o, { uniforms: Object.assign({}, U, extra || {}) }));
  const ADD = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
  const add = (m, order) => { m.frustumCulled = false; if (order !== undefined) m.renderOrder = order; scene.add(m); return m; };
  const inst = (g0, n, attrs) => { const g = new THREE.InstancedBufferGeometry(); g.index = g0.index; for (const k in g0.attributes) g.setAttribute(k, g0.attributes[k]); for (const k of attrs) g.setAttribute(k, new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage)); g.instanceCount = 0; return g; };

  // ---------------- element symbols: r = letter, g = soft dark backing ----------------
  const symCv = document.createElement('canvas'); symCv.width = 128 * 9; symCv.height = 128; const symTex = new THREE.CanvasTexture(symCv); symTex.anisotropy = 4;
  function drawSymbols() {
    const g = symCv.getContext('2d'); g.globalCompositeOperation = 'source-over'; g.fillStyle = '#000'; g.fillRect(0, 0, symCv.width, 128); g.globalCompositeOperation = 'lighter'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    SYM.forEach((s, i) => { if (!s) return; g.font = `800 ${s.length > 1 ? 66 : 84}px "Orbitron","Share Tech Mono",sans-serif`; const x = i * 128 + 64; g.save(); g.filter = 'blur(5px)'; g.strokeStyle = '#0f0'; g.lineWidth = 20; g.strokeText(s, x, 68); g.restore(); g.fillStyle = '#f00'; g.fillText(s, x, 68); });
    symTex.needsUpdate = true;
  }
  drawSymbols();

  // ---------------- atoms ----------------
  const MAXA = 420, MAXB = 420;
  const ball = LOW ? new THREE.SphereGeometry(1, 16, 11) : new THREE.SphereGeometry(1, HIGH ? 32 : 24, HIGH ? 22 : 16);
  const ATOM_VS = /* glsl */`attribute vec4 iP,iS,iE; uniform vec3 uCol[9]; varying vec3 vL,vW,vC; varying float vK,vF; varying vec4 vE;
    void main(){ vL=position; vK=iP.w; vF=iS.w; vE=iE; vC=uCol[int(iP.w+.5)]; vec4 w=vec4(iP.xyz+position*iS.xyz*${R},1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`;
  const atomGeo = inst(ball, MAXA, ['iP', 'iS', 'iE']);
  const atomMat = mat({ vertexShader: ATOM_VS, defines: LOW ? { LOWQ: 1 } : {}, fragmentShader: /* glsl */`
    varying vec3 vL,vW,vC; varying float vK,vF; varying vec4 vE; uniform sampler2D uSym; ${LIB}
    // buckyball seams: fold the sphere into one corner of an icosahedron, then measure to the seams
    float bucky(vec3 p){ const vec3 nc=vec3(-.5,-.809017,.309017); for(int i=0;i<5;i++){ p.xy=abs(p.xy); p-=2.*min(0.,dot(p,nc))*nc; }
      float a=dot(p,vec3(.525731,0.,.850651))/2.32744, b=dot(p,vec3(0.,.356822,.934172))/2.26728; float e=abs(a-b)*3.6; return b>a?min(e,abs(p.y)):e; }
    void main(){
      vec3 n=normalize(vL), rd=normalize(vW-cameraPosition); float nv=clamp(dot(-rd,n),0.,1.), F=.04+.96*pow(1.-nv,5.);
      vec3 d=refract(rd,n,.72); float len=2.*max(dot(-d,n),0.); vec3 m=n+d*len*.5, b=n+d*len;       // through the glass: mid point, far wall
      float a1=vE.x*6.28+uTime*(.22+vE.w*.9)*(vE.x>.5?1.:-1.), a2=vE.x*17.; float s1=sin(a1),c1=cos(a1),s2=sin(a2)*.6,c2=sqrt(1.-s2*s2);
      mat3 M=mat3(c1,s2*s1,-c2*s1, 0.,c2,s2, s1,-s2*c1,c2*c1); vec3 qn=M*n, qm=M*m, qb=M*b;
      vec3 K=vC, c; float core=max(1.-dot(m,m)*1.5,0.), t=uTime+vE.x*40., shell=1.;
      if(vK<.5){                                                  // Xe: plasma globe
        float r1=1.-abs(vn3(qn*2.6+vec3(0.,t*.8,0.))*2.-1.), r2=1.-abs(vn3(qb*2.9-vec3(t*.7,0.,0.))*2.-1.);
        c=K*(.50+.80*core)+(K+vec3(.08))*(pow(r1,10.)*1.15+pow(r2,10.)*.45)+vec3(.6,1.,1.)*pow(core,6.)*.55;
      } else if(vK<1.5){                                          // C: buckyball
        float e=1.-smoothstep(.035,.085,bucky(qn)), e2=1.-smoothstep(.04,.12,bucky(qb));
        c=K*(.10+.34*core)+K*e2*.42+(K*1.5+vec3(.12))*e;
      } else if(vK<2.5){                                          // N: marbled liquid
        float w=vn3(qm*2.2+vec3(0.,t*.25,0.))*5.+vn3(qn*3.1)*2.2; float s=.5+.5*sin(qn.y*3.2+w*1.7+t*.4);
        c=mix(vec3(.16,.02,.42),K*1.05,smoothstep(.15,.6,s))+vec3(1.,.55,.95)*smoothstep(.86,1.,s)*.75+K*core*.25;
      } else if(vK<3.5){                                          // S: crystal
        vec3 fn=vec3(0.); float x1=0.,x2=0.;
        for(int i=0;i<6;i++){ vec3 ax=i==0?vec3(0.,.5257,.8507):i==1?vec3(0.,-.5257,.8507):i==2?vec3(.5257,.8507,0.):i==3?vec3(-.5257,.8507,0.):i==4?vec3(.8507,0.,.5257):vec3(-.8507,0.,.5257); float q=dot(qn,ax), aq=abs(q); if(aq>x1){ x2=x1; x1=aq; fn=ax*sign(q); } else if(aq>x2) x2=aq; }
        vec3 fw=fn*M; float e=1.-smoothstep(.0,.075,x1-x2); float lit=max(dot(fw,normalize(vec3(-.4,.75,.55))),0.);
        c=K*(.52+.95*lit*lit)+K*vec3(1.,.45,.1)*.30*max(-fw.y,0.)+studio(reflect(rd,fw),.10)*K*.20+K*e*.55;
      } else if(vK<4.5){                                          // O: fizzing liquid (always level, whatever the piece does)
        float lv=.30+.07*sin(n.x*4.+t*2.6)+.05*vE.w*sin(t*7.+n.x*7.), y=n.y; float liq=smoothstep(lv+.03,lv-.03,y), sur=exp(-pow((y-lv)*13.,2.));
        vec2 g=vec2(n.x*3.2,n.y*3.2-t*.9); vec2 id=floor(g); vec2 o=vec2(h2(id),h2(id+7.))*.5+.25; float br=.12+.16*h2(id+3.), bd=length(fract(g)-o); float bub=smoothstep(br,br-.06,bd)*.5+smoothstep(.05,.0,abs(bd-br))*.9;
        c=K*(.12+.10*core)+liq*(K*(.42+.55*core)+(K+vec3(.35))*bub*step(.35,h2(id+5.))*.8)+(K+vec3(.3))*sur*.9;
      } else if(vK<5.5){                                          // Co: polished metal
        shell=.35; vec3 r=reflect(rd,n); c=studio(normalize(r+(vn3(qn*9.)-.5)*.10),.07)*(K*1.15+vec3(.05))+K*(.12+.45*pow(max(dot(n,normalize(vec3(-.35,.6,.7))),0.),2.));
        float bn=abs(qn.y); c+=(K*1.7+vec3(.15,.3,.4))*(1.-smoothstep(.03,.07,abs(bn-.34)))*(.8+.4*sin(t*2.));      // two glowing seams
      } else if(vK<6.5){                                          // P: ember
        float w=vn3(qn*2.4)*1.2, e=1.-abs(vn3(qn*3.0+w)*2.-1.), e2=1.-abs(vn3(qn*6.1+4.)*2.-1.); float hot=smoothstep(.55,.98,e*.85+e2*.18)*(.75+.35*sin(t*1.7+qn.x*3.));
        c=K*vec3(.55,.32,.2)*(.5+.6*vn3(qn*7.))+K*1.45*hot+vec3(1.,.55,.08)*hot*hot*hot*.7+K*core*.18;
      } else if(vK<7.5){                                          // dead tissue (VERSUS garbage)
        shell=.10; float p=vn3(qn*4.)*.6+vn3(qn*9.)*.4; float pit=smoothstep(.42,.30,p); float l=.35+.75*max(dot(n,normalize(vec3(-.4,.7,.6))),0.); c=vec3(.17,.20,.22)*l*(.55+.9*p)*(1.-.6*pit)+vec3(.10,.13,.15)*pow(1.-nv,3.);
      } else c=K*(.30+.55*pow(max(dot(n,normalize(vec3(-.4,.7,.6))),0.),1.5));      // H: pearl
      // the glass shell: light gathers low, rim glows, the room reflects
      float ca=pow(max(dot(n,normalize(vec3(.30,-.78,.42))),0.),3.); c+=(K+vec3(.02))*ca*.80*shell; c+=K*pow(1.-nv,2.4)*.55*shell;
      c*=1.-.45*smoothstep(.34,.10,nv)*shell;
      c+=studio(reflect(rd,n),0.)*(F*.95+.035)*max(shell,.3);
      vec4 fd=field(vW.xy+n.xy*.95); c+=fd.rgb*pow(1.-nv,1.5)*.34*max(shell,.45);                      // coloured light off the neighbours
      c+=waves(vW.xy,.8,17.)*(.12+.7*pow(1.-nv,1.5)); c+=uPulse*.05;
      if(vK<6.5||vK>7.5){ vec2 su=n.xy*.66*(1.-.12*dot(n.xy,n.xy)); if(abs(su.x)<.5&&abs(su.y)<.5){ vec2 s=texture2D(uSym,vec2((su.x+.5+floor(vK+.5))/9.,su.y+.5)).rg; c*=1.-s.g*.80; c=mix(c,vec3(1.05),s.r*.92); } }
      float gz=smoothstep(-3.,-9.,vW.z);                                                          // the ones drifting behind the well
      float dd=max(vE.z,0.); c=mix(c,(vec3(.10,.115,.125)+dot(c,vec3(.3,.5,.2))*.16)*(.6+.5*max(n.y,0.)),dd);
      c=mix(c,uA*.55+uB*.10+dot(c,vec3(.25))*uB*.35,gz*.92);
      float ht=vE.y; c=mix(c*(1.+ht),K*(.9+1.3*ht)*(.35+.9*nv)+vec3(1.)*pow(nv,3.5)*ht*.7+(K+vec3(.3))*pow(1.-nv,3.)*ht,smoothstep(0.,.9,ht)); c+=(K+vec3(.16))*vF*(.35+.9*(1.-nv));
      gl_FragColor=vec4(c,1.); ${OUT} }` }, { uSym: { value: symTex } });
  const atoms = add(new THREE.Mesh(atomGeo, atomMat));

  // ---------------- bonds: necks that flow into both atoms ----------------
  const tubeGeo = new THREE.CylinderGeometry(1, 1, 1, LOW ? 10 : 18, LOW ? 6 : 10, true);
  const BOND_VS = /* glsl */`attribute vec4 iA,iB,iE; uniform vec3 uCol[9]; varying vec3 vN,vW,vC; varying float vY,vX; varying vec4 vE;
    void main(){ vec3 ax=iB.xyz-iA.xyz; float L=max(length(ax),.001); ax/=L; vec3 s=normalize(abs(ax.z)<.9?cross(ax,vec3(0.,0.,1.)):cross(ax,vec3(1.,0.,0.))), t=cross(s,ax);
      float jelly=iE.w, half_=mix(.5,.225,jelly), Y=position.y*2.*half_, r=iE.y*(.185+jelly*2.9*Y*Y), dr=iE.y*jelly*5.8*Y;
      vec3 o=s*position.x+t*position.z; vec4 w=vec4((iA.xyz+iB.xyz)*.5+ax*Y*L+o*r,1.); vN=normalize(o-ax*dr/L); vW=w.xyz; vY=position.y+.5; vX=position.x; vE=iE;
      vC=mix(uCol[int(iA.w+.5)],uCol[int(iB.w+.5)],smoothstep(.35,.65,vY)); gl_Position=projectionMatrix*viewMatrix*w; }`;
  const bondGeo = inst(tubeGeo, MAXB, ['iA', 'iB', 'iE']);
  const bondMat = mat({ vertexShader: BOND_VS, fragmentShader: /* glsl */`varying vec3 vN,vW,vC; varying float vY,vX; varying vec4 vE; ${LIB}
    void main(){ vec3 n=normalize(vN), rd=normalize(vW-cameraPosition); float nv=clamp(dot(-rd,n),0.,1.), F=.04+.96*pow(1.-nv,5.); vec3 K=vC;
      float f=fract(vY*.5-uTime*.9+vE.x*7.), run=exp(-pow((f-.5)*7.,2.)); float wire=exp(-pow((abs(vX)-.34)*7.,2.));
      vec3 c=K*(.16+.25*nv)+K*pow(1.-nv,2.)*.5+(K+vec3(.18))*wire*(.22+1.5*run)+studio(reflect(rd,n),.02)*(F+.05)+K*pow(max(-n.y,0.),2.)*.4;
      c+=waves(vW.xy,.8,17.)*.5; c+=field(vW.xy+n.xy*.7).rgb*.12;
      float dd=max(vE.z,0.); c=mix(c,vec3(.10,.115,.125)*(.5+nv*.6),min(dd,1.)); c=mix(c,K*1.6+vec3(.15),max(-vE.z,0.)); c=mix(c,uA*.55+uB*.10,smoothstep(-3.,-9.,vW.z)*.92);
      gl_FragColor=vec4(c,1.); ${OUT} }` });
  const bonds = add(new THREE.Mesh(bondGeo, bondMat));

  let na = 0, nb = 0; const aP = atomGeo.attributes, bP = bondGeo.attributes;
  function atom(k, x, y, z, sx, sy, sz, seed, flash, heat, dead, act) { if (na >= MAXA) return; aP.iP.setXYZW(na, x, y, z, k); aP.iS.setXYZW(na, sx, sy, sz, flash || 0); aP.iE.setXYZW(na, seed, heat || 0, dead || 0, act || 0); na++; }
  function bond(ka, ax, ay, az, kb, bx, by, bz, seed, w, state, jelly) { if (nb >= MAXB) return; bP.iA.setXYZW(nb, ax, ay, az, ka); bP.iB.setXYZW(nb, bx, by, bz, kb); bP.iE.setXYZW(nb, seed, w, state || 0, jelly); nb++; }
  function flush(g, n, m) { g.instanceCount = n; m.visible = n > 0; for (const k of ['iP', 'iS', 'iE', 'iA', 'iB']) { const a = g.attributes[k]; if (a) { a.clearUpdateRanges && a.clearUpdateRanges(); a.addUpdateRange && a.addUpdateRange(0, n * 4); a.needsUpdate = true; } } }

  // ---------------- ghost: the empty shell of where it will land ----------------
  const ghostA = inst(ball, 4, ['iP', 'iS', 'iE']), ghostB = inst(tubeGeo, 4, ['iA', 'iB', 'iE']);
  const gA = add(new THREE.Mesh(ghostA, mat(Object.assign({ vertexShader: ATOM_VS, fragmentShader: `varying vec3 vL,vW,vC; varying float vK,vF; varying vec4 vE; ${LIB} void main(){ float nv=clamp(dot(-normalize(vW-cameraPosition),normalize(vL)),0.,1.); float r=smoothstep(.72,.34,nv)*smoothstep(.0,.14,nv); float h=.5+.5*sin((vW.x+vW.y)*16.-uTime*5.); vec3 c=(vC+vec3(.16))*(r*1.35+.07+.07*h); gl_FragColor=vec4(c,1.); ${OUT} }` }, ADD))), 2);
  const gB = add(new THREE.Mesh(ghostB, mat(Object.assign({ vertexShader: BOND_VS, fragmentShader: `varying vec3 vN,vW,vC; varying float vY,vX; varying vec4 vE; ${LIB} void main(){ float nv=clamp(dot(-normalize(vW-cameraPosition),normalize(vN)),0.,1.); gl_FragColor=vec4((vC+vec3(.16))*(smoothstep(.62,.25,nv)*.6+.12),1.); ${OUT} }` }, ADD))), 2);
  gA.visible = gB.visible = false;

  // ---------------- electrons round the piece you are flying ----------------
  const orbitMat = mat(Object.assign({ vertexShader: `varying vec2 vU; varying float vS; void main(){ vU=uv; vS=modelMatrix[0].x*3.+modelMatrix[1].z*5.; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec2 vU; varying float vS; ${LIB} void main(){ float k=0.; for(int i=0;i<2;i++){ float a=fract(vU.x-uTime*1.1+float(i)*.5+vS*0.); k+=pow(a,9.)*1.3+smoothstep(.965,.985,a)*4.; } gl_FragColor=vec4((uPc+vec3(.15))*(.10+k),1.); ${OUT} }` }, ADD));
  const orbitGeo = new THREE.TorusGeometry(.60, .017, LOW ? 4 : 6, LOW ? 36 : 56), orbits = [];
  for (let i = 0; i < 4; i++) { const m = add(new THREE.Mesh(orbitGeo, orbitMat), 3); m.visible = false; m.userData = { x: rand(.9, 1.4) * (i % 2 ? 1 : -1), y: rand(-.6, .6), s: rand(.5, 1.1) }; orbits.push(m); }

  // ---------------- the reactor: microplate, sight glasses, stainless ----------------
  function merge(parts) {                                       // [geometry, matrix, weldHalfLength]
    const P = [], N = [], S = [];
    for (const [g0, m, hl] of parts) { const g = g0.index ? g0.toNonIndexed() : g0, p = g.attributes.position, n = g.attributes.normal, nm = new THREE.Matrix3().getNormalMatrix(m), v = new V3();
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i); S.push(hl ? hl - Math.abs(v.y) : 9); v.applyMatrix4(m); P.push(v.x, v.y, v.z); v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); N.push(v.x, v.y, v.z); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('aS', new THREE.Float32BufferAttribute(S, 1)); return g;
  }
  const M4 = (x, y, z, rz, rx) => new THREE.Matrix4().compose(new V3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx || 0, 0, rz || 0)), new V3(1, 1, 1));
  const TX = 5.50, TR = .33;
  const bgU = { uNow: { value: null }, uOld: { value: null }, uMix: { value: 1 }, uRes: { value: new THREE.Vector2(1, 1) }, uPar: { value: new THREE.Vector2() } };
  let slot;
  function buildReactor() {
    const plate = add(new THREE.Mesh(new THREE.PlaneGeometry(10.4, 20.5), mat({ vertexShader: WVS, fragmentShader: /* glsl */`varying vec3 vN,vW; varying vec2 vU; uniform sampler2D uNow; uniform vec2 uRes; ${LIB}
      void main(){ vec2 p=vW.xy, g=fract(p)-.5, id=floor(p); float r=length(g), aa=fwidth(p.x)*1.2+.004;
        float inWell=smoothstep(.445+aa,.445-aa,r), lip=smoothstep(.36,.43,r)*smoothstep(.475,.44,r); vec2 dir=g/max(r,.001);
        vec3 bg=texture2D(uNow,gl_FragCoord.xy/uRes).rgb; vec3 c=uA*mix(.16,.055,inWell)+bg*bg*mix(.16,.07,inWell);
        c+=(uB*.10+vec3(.012))*lip*(.35+.65*smoothstep(.2,-.9,dir.y))+uB*.030*inWell*smoothstep(.05,-.45,g.y);      // lit from above, so the lower lip catches it
        vec3 nr=field(p).rgb, wide=field(p+vec2(1.1,0.)).rgb+field(p-vec2(1.1,0.)).rgb+field(p+vec2(0.,1.1)).rgb+field(p-vec2(0.,1.1)).rgb;
        c+=(nr*.10+wide*.030)*(.5+1.7*lip); c*=1.-.45*field(p+vec2(-.05,.12)).a;
        // the lane under the piece
        float lane=smoothstep(uGuide.x-.02,uGuide.x+.05,p.x)*smoothstep(uGuide.y+.02,uGuide.y-.05,p.x)*smoothstep(uGuide.w,uGuide.w-3.,p.y)*step(uGuide.z,p.y); c+=uPc*lane*uGa*(.034+.035*lip);
        c+=waves(p,.6,15.)*(.07+1.15*lip); c+=uPulse*(.02+.10*lip);
        c+=vec3(.75,.03,.07)*uDanger*(.5+.5*sin(uTime*6.3))*(.05+.55*lip)*smoothstep(-2.,9.,p.y);
        c+=uB*.28*exp(-(p.y+10.)*.75)*(.3+lip)*(1.+uSurge*2.);
        c*=smoothstep(5.2,4.9,abs(p.x))*.6+.4; c*=1.-.5*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }` }, bgU)));
    plate.position.set(0, 0, -.62);
    // sight glasses: ten marks, one per line to the next level
    const tubeM = mat({ vertexShader: WVS, fragmentShader: /* glsl */`varying vec3 vN,vW; varying vec2 vU; ${LIB}
      void main(){ vec3 n=normalize(vN), rd=normalize(vW-cameraPosition); float nv=clamp(dot(-rd,n),0.,1.), F=.04+.96*pow(1.-nv,4.), y=vW.y, x=n.x;
        float lv=mix(-9.75,9.45,uFill)+.06*sin(x*3.+uTime*3.)+.10*uSurge*sin(x*5.-uTime*17.); float liq=smoothstep(lv+.03,lv-.03,y), sur=exp(-pow((y-lv)*8.,2.));
        vec3 K=mix(uB*1.15+vec3(.0,.03,.03),vec3(1.,.06,.10),uDanger*.85); float sp=1.4+uDanger*2.+uSurge*5.;
        vec3 c=uA*.10+uB*.04*nv;
        float bub=0.; for(int i=0;i<2;i++){ float q=1.6+float(i)*1.3; vec2 g=vec2((x*.5+.5)*q*.9+float(i)*.37,y*q-uTime*sp*(.8+.5*float(i))); vec2 id=floor(g); vec2 o=.3+.4*vec2(h2(id),h2(id+9.)); float r=.08+.17*h2(id+3.), d=length((fract(g)-o)*vec2(1.,1.)); bub+=(smoothstep(.05,0.,abs(d-r))+smoothstep(r,0.,d)*.35)*step(.45,h2(id+5.)); }
        c+=liq*(K*(.20+.38*nv*nv+.20*vn(vec2(x*2.,y*.9-uTime*.5)))+(K+vec3(.25))*bub*nv*.75)+(K+vec3(.35))*sur*(1.1+uSurge);
        c+=K*exp(-max(y-lv,0.)*1.4)*.12*(1.-liq);
        float my=(y+9.75)/1.92, mk=smoothstep(.022,.008,abs(fract(my+.5)-.5))*smoothstep(-.75,-.55,-abs(x-.25)-.05); c+=vec3(.55,.62,.66)*mk*(.35+.4*liq)*step(.5,my)*step(my,9.5);
        c+=studio(reflect(rd,n),.02)*(F*.8+.06)+waves(vW.xy,1.,17.)*.4+uB*pow(1.-nv,3.)*.10; c*=1.-.5*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }` });
    const tg = new THREE.CylinderGeometry(TR, TR, 19.7, LOW ? 14 : 26, 1, true); for (const s of [-1, 1]) add(new THREE.Mesh(tg, tubeM)).position.set(s * TX, -.1, 0);
    // stainless: sanitary flanges + clamps, header, base
    const parts = [], cap = new THREE.CylinderGeometry(.42, .42, .30, 30), fl = new THREE.CylinderGeometry(.50, .50, .09, 34), wing = new RoundedBoxGeometry(.16, .24, .34, 2, .05), bolt = new THREE.CylinderGeometry(.07, .07, .16, 6), pipe = new THREE.CylinderGeometry(.27, .27, .66, 24);
    const clamp = (x, y) => { parts.push([cap, M4(x, y, 0), .15], [fl, M4(x, y + .19, 0), 0], [fl, M4(x, y - .19, 0), 0], [wing, M4(x + Math.sign(x) * .50, y, .1), 0], [bolt, M4(x + Math.sign(x) * .50, y, .32, 0, Math.PI / 2), 0]); };
    for (const s of [-1, 1]) { clamp(s * TX, 9.55); clamp(s * TX, -9.62); parts.push([pipe, M4(s * TX, 10.05, -.12), .33], [pipe, M4(s * TX, -10.0, -.1), .33]); }
    parts.push([new RoundedBoxGeometry(12.0, .78, .72, 4, .20), M4(0, 10.62, -1.05), 0], [new RoundedBoxGeometry(12.1, .60, 1.9, 4, .18), M4(0, -10.42, -.15), 0]);
    const nz = new THREE.CylinderGeometry(.11, .16, .26, 14); for (let i = 0; i < 10; i++) parts.push([nz, M4(i - 4.5, 10.16, -.95), 0]);
    for (let i = 0; i < 7; i++) parts.push([bolt, M4((i - 3) * 1.8, -10.42, .82, 0, Math.PI / 2), 0], [bolt, M4((i - 3) * 1.8, 10.78, -.69, 0, Math.PI / 2), 0]);
    add(new THREE.Mesh(merge(parts), mat({ vertexShader: `attribute float aS; varying vec3 vN,vW; varying float vS; void main(){ vS=aS; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*viewMatrix*w; }`,
      fragmentShader: /* glsl */`varying vec3 vN,vW; varying float vS; ${LIB}
        void main(){ vec3 n=normalize(vN), rd=normalize(vW-cameraPosition), r=reflect(rd,n); r=normalize(r+vec3(0.,(h2(vec2(floor(vW.y*60.),1.))-.5)*.10,0.));
          vec3 c=(studio(r,.16)+studio(normalize(r+vec3(.22,0.,0.)),.16)+studio(normalize(r-vec3(.22,0.,0.)),.16))/3.; float fc=max(dot(n,normalize(vec3(-.25,.5,.83))),0.);
          c=c*vec3(.68,.72,.78)*.62+vec3(.40,.45,.52)*(pow(fc,3.)*.26+pow(fc,26.)*.55)+vec3(.022,.027,.036);
          float d=vS; vec3 t=mix(vec3(.62,.66,.74),vec3(.30,.52,1.25),smoothstep(.0,.03,d)); t=mix(t,vec3(.95,.34,1.05),smoothstep(.04,.07,d)); t=mix(t,vec3(1.35,.62,.30),smoothstep(.08,.11,d)); t=mix(t,vec3(1.),smoothstep(.12,.18,d)); c*=t;
          c+=field(vW.xy+n.xy*.8).rgb*.16+waves(vW.xy,.9,17.)*.45+uB*max(n.z,0.)*.02; c*=1.-.45*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }` })));
    // light: the injector slit, and the glow the reactor sits in
    slot = mat(Object.assign({ vertexShader: WVS, fragmentShader: `varying vec3 vN,vW; varying vec2 vU; uniform float uK; ${LIB} void main(){ vec2 q=vU*2.-1.; float d=abs(q.y); float l=exp(-d*d*90.)*1.1+exp(-d*5.)*.16; float x=smoothstep(1.,.93,abs(q.x)); float run=.75+.25*sin(vW.x*3.-uTime*5.); vec3 k=mix(uB,uPc,min(uK,1.)); k=mix(k,vec3(1.,.1,.12),uDanger*.7); gl_FragColor=vec4((k+vec3(.15)*uK)*l*x*run*(.55+uK*1.6)*(1.-uDrain*.7),1.); ${OUT} }` }, ADD), { uK: { value: 0 } });
    add(new THREE.Mesh(new THREE.PlaneGeometry(10.7, 1.1), slot), 1).position.set(0, 10.42, -.66);
    add(new THREE.Mesh(new THREE.PlaneGeometry(26, 7), mat(Object.assign({ vertexShader: WVS, fragmentShader: `varying vec3 vN,vW; varying vec2 vU; ${LIB} void main(){ vec2 q=(vU*2.-1.)*vec2(1.,1.25); float k=max(1.-length(q),0.); vec3 g=mix(uB,vec3(1.,.08,.1),uDanger*.6); gl_FragColor=vec4((g*(.42+uSurge*.6)+uPulse*.7)*k*k*k*(1.-uDrain*.6),1.); ${OUT} }` }, ADD))), -40).position.set(0, -10.4, -2.4);
  }

  // ---------------- behind it: water, DNA, cells, bubbles ----------------
  const bgRT = [0, 1].map(() => new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false })); let bgI = 0;
  const quadScene = new THREE.Scene(), quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const tri3 = new THREE.BufferGeometry(); tri3.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new THREE.Mesh(tri3, null); quad.frustumCulled = false; quadScene.add(quad);
  const PV = 'varying vec2 vU; void main(){ vU=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }';
  const bakeMat = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, vertexShader: PV, uniforms: { uA: { value: C(0) }, uB: { value: C(0) }, uAsp: { value: 1 } }, fragmentShader: /* glsl */`varying vec2 vU; uniform vec3 uA,uB; uniform float uAsp;
    float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5); } float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
    float fb(vec2 p){ float a=.5,s=0.; for(int i=0;i<5;i++){ s+=a*vn(p); p=p*2.03+7.1; a*=.5; } return s; }
    void main(){ vec2 p=(vU*2.-1.)*vec2(uAsp,1.); float w=fb(p*1.1+3.), n=fb(p*1.3+vec2(w*2.1,w*1.4)); vec3 B2=mix(uB,uB.brg,.35);
      vec3 c=uA*(.30+.75*vU.y)+uA*1.1*n*n+uB*.42*pow(n,3.)*(.3+vU.y)+B2*.30*pow(fb(p*1.7-w*2.+11.),4.);
      for(int L=0;L<2;L++){ float s=L==0?1.7:3.4; vec2 g=p*s+float(L)*5.3, id=floor(g); for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++){ vec2 q=id+vec2(float(x),float(y)); float k=h(q+31.); if(k<.62) continue; vec2 o=q+.5+.35*(vec2(h(q),h(q+5.))-.5); float r=.16+.26*h(q+9.), d=length(g-o)/r;   // out-of-focus cells
        c+=mix(uB,B2,h(q+2.))*(smoothstep(1.,.86,d)*.045+smoothstep(.16,.0,abs(d-.90))*.07)*(L==0?1.:.7); } }
      c+=uB*.35*exp(-length((p-vec2(0.,1.15))*vec2(.7,1.2))*1.7); c*=1.-.35*dot(vU-.5,vU-.5)*2.; gl_FragColor=vec4(sqrt(max(c,0.)),1.); }` });
  function bake() {
    const p = renderer.getDrawingBufferSize(new THREE.Vector2()), k = Math.min(1, 1000 / Math.max(p.x, p.y)); bgI = 1 - bgI; bgU.uOld.value = bgU.uNow.value || bgRT[bgI].texture;
    const t = bgRT[bgI]; t.setSize(Math.max(8, p.x * k | 0), Math.max(8, p.y * k | 0)); const u = bakeMat.uniforms; u.uA.value.copy(world[0]); u.uB.value.copy(world[1]); u.uAsp.value = p.x / p.y;
    const was = renderer.getRenderTarget(); quad.material = bakeMat; renderer.setRenderTarget(t); renderer.render(quadScene, quadCam); renderer.setRenderTarget(was); bgU.uNow.value = t.texture; bgU.uMix.value = 0;
  }
  const uPx = { value: 1000 }; let helix, rungs, cells;
  function buildWater() {
    const sky = add(new THREE.Mesh(tri3, mat({ depthTest: false, depthWrite: false, vertexShader: 'varying vec2 vU; void main(){ vU=position.xy*.5+.5; gl_Position=vec4(position.xy,1.,1.); }', fragmentShader: /* glsl */`varying vec2 vU; uniform sampler2D uNow,uOld; uniform float uMix; uniform vec2 uPar,uRes; ${LIB}
      void main(){ vec2 u=(vU-.5)*.95+.5+uPar; u+=.004*vec2(sin(vU.y*9.+uTime*.5),cos(vU.x*8.+uTime*.4)); vec3 c=mix(texture2D(uOld,u),texture2D(uNow,u),smoothstep(0.,1.,uMix)).rgb; c*=c;
        vec2 q=vec2((vU.x-.5)*uRes.x/uRes.y,1.25-vU.y); float a=q.x/q.y; float ray=vn(vec2(a*7.+uTime*.10,1.))*vn(vec2(a*15.-uTime*.16,4.)); c+=uB*pow(ray,2.)*1.15*smoothstep(.05,1.,vU.y)*(1.+uSurge);     // light shafts
        c+=uPulse*.05*(.4+vU.y); c+=vec3(.055,.0,.006)*uDanger*(.5+.5*sin(uTime*6.3)); c*=1.-.45*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }` }, bgU)), -100);
    // DNA: two helices either side; position is worked out from the instance number
    const N = LOW ? 60 : 104, HV = /* glsl */`uniform float uTime; vec3 strand(float i,float s){ float col=mod(i,2.), k=floor(i*.5); float sd=col<.5?-1.:1.; float y=(k-${(N / 4 - .5).toFixed(1)})*.92; float a=k*.42+uTime*.35*sd+s*3.1416+col*1.3; vec3 p=vec3(cos(a)*1.9,y,sin(a)*1.9); float t=.30*sd; p.xy=mat2(cos(t),sin(t),-sin(t),cos(t))*p.xy; return p+vec3(sd*(10.6+.4*sin(uTime*.2+col)),0.,-9.); }`;
    const HF = /* glsl */`varying vec3 vN,vW; varying float vK; ${LIB} void main(){ vec3 n=normalize(vN), rd=normalize(vW-cameraPosition); float nv=clamp(dot(-rd,n),0.,1.); vec3 K=mix(uB,uB.gbr,vK*.55); vec3 c=K*(.07+.30*pow(max(n.y*.6+n.z*.35,0.),1.5))+K*pow(1.-nv,2.5)*.65+studio(reflect(rd,n),.03)*.09+waves(vW.xy,1.8,17.)*.5+uPulse*.12;
        c=mix(c,uA*.45,smoothstep(-6.6,-11.5,vW.z)*.75); c*=1.-.5*uDrain; gl_FragColor=vec4(c,1.); ${OUT} }`;
    const ig = (g0, n) => { const g = new THREE.InstancedBufferGeometry(); g.index = g0.index; g.setAttribute('position', g0.attributes.position); g.setAttribute('normal', g0.attributes.normal); const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = i; g.setAttribute('iI', new THREE.InstancedBufferAttribute(a, 1)); g.instanceCount = n; return g; };
    helix = add(new THREE.Mesh(ig(new THREE.SphereGeometry(.42, 14, 10), N * 2), mat({ vertexShader: `attribute float iI; varying vec3 vN,vW; varying float vK; ${HV} void main(){ float s=mod(iI,2.), i=floor(iI*.5); vK=s; vN=normal; vec4 w=vec4(strand(i,s)+position,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`, fragmentShader: HF })));
    rungs = add(new THREE.Mesh(ig(new THREE.CylinderGeometry(.12, .12, 1, 8, 1, true), N), mat({ vertexShader: `attribute float iI; varying vec3 vN,vW; varying float vK; ${HV} void main(){ vec3 a=strand(iI,0.),b=strand(iI,1.),d=normalize(b-a); vec3 s=normalize(cross(d,vec3(0.,1.,0.01))),t=cross(s,d); vK=step(0.,position.y); vN=normalize(s*normal.x+t*normal.z); vec4 w=vec4(mix(a,b,position.y+.5)+s*position.x+t*position.z,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`, fragmentShader: HF })));
    // cells: soft membranes with a nucleus, drifting up
    const nc = LOW ? 6 : 14, cg = new THREE.InstancedBufferGeometry(), sg = new THREE.PlaneGeometry(2, 2); cg.index = sg.index; cg.setAttribute('position', sg.attributes.position); const cp = new Float32Array(nc * 4); for (let i = 0; i < nc; i++) cp.set([rand(5, 19) * (i % 2 ? 1 : -1), rand(-14, 14), rand(-18, -4.5), rand(.8, 2.6)], i * 4); cg.setAttribute('iP', new THREE.InstancedBufferAttribute(cp, 4)); cg.instanceCount = nc;
    cells = add(new THREE.Mesh(cg, mat(Object.assign({ vertexShader: `attribute vec4 iP; uniform float uTime; varying vec2 vU; varying float vS; void main(){ vU=position.xy; vS=iP.x; vec3 c=iP.xyz; c.y=mod(c.y+uTime*(.12+.1*fract(iP.w*7.))+15.,30.)-15.; c.x+=sin(uTime*.2+iP.w*9.)*.6; vec4 v=viewMatrix*vec4(c,1.); v.xy+=position.xy*iP.w; gl_Position=projectionMatrix*v; }`,
      fragmentShader: /* glsl */`varying vec2 vU; varying float vS; ${LIB} void main(){ float a=atan(vU.y,vU.x), r=length(vU)*(1.+.05*sin(a*3.+uTime*.7+vS)+.03*sin(a*5.-uTime+vS*2.)); vec3 K=mix(uB,uB.brg,.5+.5*sin(vS*3.)); if(r>1.) discard;
        float mem=smoothstep(.72,.93,r)*smoothstep(1.,.95,r); vec2 q=vU-.22*vec2(sin(vS+uTime*.3),cos(vS*2.+uTime*.2)); float nu=smoothstep(.34,.24,length(q)); float gr=vn(vU*9.+vS*3.); vec3 c=K*(mem*.30+.035+.04*gr*smoothstep(.95,.3,r)+nu*(.20+.14*gr))+vec3(.5)*smoothstep(.16,.0,length(vU-vec2(-.42,.48)))*.22; c+=uPulse*mem*.25; gl_FragColor=vec4(c*(1.-.5*uDrain),1.); ${OUT} }` }, ADD))), -50);
    // bubbles / motes
    const n = LOW ? 70 : 220, sp = new Float32Array(n * 3), sk = new Float32Array(n); for (let i = 0; i < n; i++) { sp[i * 3] = rand(-19, 19); sp[i * 3 + 1] = rand(-13, 13); sp[i * 3 + 2] = rand(-14, 3.5); sk[i] = Math.random(); }
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(sp, 3)); pg.setAttribute('aK', new THREE.BufferAttribute(sk, 1));
    add(new THREE.Points(pg, mat(Object.assign({ vertexShader: `attribute float aK; uniform float uTime,uPx,uSurge; varying float vK; void main(){ vK=aK; vec3 p=position; p.y=mod(p.y+uTime*(.25+aK*.9)+13.,26.)-13.; p.x+=sin(uTime*(.5+aK)+aK*50.)*.35; vec4 v=viewMatrix*vec4(p,1.); gl_Position=projectionMatrix*v; gl_PointSize=max(1.5,uPx*(.05+.20*pow(aK,5.))/-v.z); }`,
      fragmentShader: `varying float vK; ${LIB} void main(){ float d=length(gl_PointCoord-.5)*2.; float big=smoothstep(.7,.9,vK); float a=mix(pow(max(1.-d,0.),1.5),smoothstep(.22,0.,abs(d-.76))+smoothstep(.2,0.,length(gl_PointCoord-vec2(.36,.34)))*.9,big); gl_FragColor=vec4((uB*.8+vec3(.12))*a*(.22+.35*vK)*(1.-.6*uDrain),1.); ${OUT} }` }, ADD), { uPx })), -30);
  }

  // ---------------- FX: droplets, sparks, rings, arcs, drop trails ----------------
  const ND = LOW ? 90 : 320, NS = LOW ? 140 : 520, drops = [], sparks = [], rings = [], arcs = [], trails = [], card = new THREE.PlaneGeometry(2, 2);
  const dropGeo = inst(new THREE.SphereGeometry(1, LOW ? 6 : 10, LOW ? 5 : 8), ND, ['iP', 'iV']);
  const dropMesh = add(new THREE.Mesh(dropGeo, mat({ vertexShader: /* glsl */`attribute vec4 iP,iV; uniform vec3 uCol[9]; varying vec3 vN,vW,vC; void main(){ vC=uCol[int(iV.w+.5)]; float sp=length(iV.xyz); vec3 d=sp>.01?iV.xyz/sp:vec3(0.,1.,0.); float k=min(sp*.075,.9); float a=dot(position,d); vec3 q=position*(1.-k*.32)+d*a*(k*1.32); vN=normalize(position-d*a*k*.6); vec4 w=vec4(iP.xyz+q*iP.w,1.); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `varying vec3 vN,vW,vC; ${LIB} void main(){ vec3 n=normalize(vN), rd=normalize(vW-cameraPosition); float nv=clamp(dot(-rd,n),0.,1.); vec3 c=vC*(.35+.9*pow(max(-n.y*.7+n.z*.4,0.),2.))+vC*pow(1.-nv,2.)*.9+studio(reflect(rd,n),0.)*(.05+.95*pow(1.-nv,4.)+.10); gl_FragColor=vec4(c,1.); ${OUT} }` })));
  const spGeo = new THREE.BufferGeometry(); spGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NS * 6), 3)); spGeo.setAttribute('aC', new THREE.BufferAttribute(new Float32Array(NS * 6), 3));
  const sparkMesh = add(new THREE.LineSegments(spGeo, mat(Object.assign({ vertexShader: `attribute vec3 aC; varying vec3 vC; void main(){ vC=aC; gl_Position=projectionMatrix*viewMatrix*vec4(position,1.); }`, fragmentShader: `varying vec3 vC; void main(){ gl_FragColor=vec4(vC,1.); ${OUT} }` }, ADD))), 6);
  const K_OF = {}; TINT.forEach((c, i) => { K_OF[i] = c; });
  function burst(x, y, z, k, count, speed, up) {                 // k = element index: droplets of it + a few sparks
    const nd = Math.ceil(count * (LOW ? .3 : .5)), c = K_OF[k];
    for (let i = 0; i < nd && drops.length < ND; i++) { const a = rand(0, 6.283), s = speed * rand(.35, 1.2); drops.push({ x: x + rand(-.2, .2), y: y + rand(-.2, .2), z: z + rand(0, .3), vx: Math.cos(a) * s, vy: Math.sin(a) * s + speed * (up || .4), vz: rand(-.1, 1) * s * .9, r: rand(.05, .15), t: 0, life: rand(.5, 1.05), k }); }
    for (let i = 0; i < count - nd; i++) spark(x, y, z + .2, c, speed * 1.5);
  }
  function spark(x, y, z, c, s) { if (sparks.length >= NS) return; const a = rand(0, 6.283); s *= rand(.3, 1.15); sparks.push({ x, y, z, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: rand(-.2, .9) * s * .5, t: 0, life: rand(.2, .6), r: c.r * .8 + .35, g: c.g * .8 + .35, b: c.b * .8 + .35 }); }
  const cardFx = (pool, max, fs, vs) => { let f = pool.find(q => !q.m.visible); if (!f) { if (pool.length >= max) f = pool[0]; else { f = { m: add(new THREE.Mesh(card, mat(Object.assign({ vertexShader: vs || `varying vec2 vU; void main(){ vU=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`, fragmentShader: `varying vec2 vU; uniform vec3 uC; uniform float uK,uSd,uAs; ${LIB}` + fs }, ADD), { uC: { value: C(0) }, uK: { value: 0 }, uSd: { value: 0 }, uAs: { value: 1 } })), 5) }; pool.push(f); } } f.t = 0; f.m.visible = true; f.u = f.m.material.uniforms; f.u.uK.value = 0; f.u.uSd.value = Math.random() * 50; return f; };
  const RING_FS = `void main(){ float d=length(vU), w=.010+.035*(1.-uK), x=(d-.86)/w; float r=exp(-x*x)+.10*smoothstep(.2,.86,d)*step(d,.86)*(1.-uK); gl_FragColor=vec4((uC+vec3(.15))*r*pow(max(1.-uK,0.),1.6),1.); ${OUT} }`;
  function ring(x, y, col, size, dur) { const f = cardFx(rings, 12, RING_FS); f.u.uC.value.copy(col); f.m.position.set(x, y, .6); f.size = size; f.dur = dur || .5; f.m.scale.setScalar(.01); }
  const ARC_FS = `void main(){ float x=vU.x*5.2, g=clamp(uK*3.2,0.,1.), on=smoothstep(g+.02,g-.06,abs(vU.x)); vec3 c=vec3(0.); for(int i=0;i<3;i++){ float s=float(i)*13.7+uSd+floor(uTime*24.)*3.1; float y=((vn(vec2(x*1.3,s))-.5)*1.1+(vn(vec2(x*4.7,s+5.))-.5)*.5)*(1.-pow(abs(vU.x),6.)); float d=abs(vU.y*1.3-y); c+=(uC*.055/(d+.03)+vec3(1.)*.010/(d+.012))*(i==0?1.:.5); }
    c+=(uC+vec3(.2))*exp(-vU.y*vU.y*7.)*.22; gl_FragColor=vec4(c*on*pow(max(1.-uK,0.),1.2)*smoothstep(1.,.55,abs(vU.y)),1.); ${OUT} }`;
  function arc(y, col) { const f = cardFx(arcs, 4, ARC_FS); f.u.uC.value.copy(col); f.m.position.set(0, y, .62); f.m.scale.set(5.35, 1.0, 1); f.dur = .42; }
  const TRAIL_FS = `void main(){ float y=vU.y*.5+.5, x=vU.x; float w=mix(.25,.95,1.-y); float e=max(1.-pow(abs(x)/w,2.),0.); float st=vn(vec2(x*5.+uSd,y*uAs*.8+uK*5.)); vec3 c=(uC*(.35+.9*st)+vec3(.25)*st*st)*e*pow(1.-y,1.3); gl_FragColor=vec4(c*pow(max(1.-uK,0.),1.7),1.); ${OUT} }`;
  function trail(x, y0, y1, col) { const f = cardFx(trails, 10, TRAIL_FS), h = Math.max(.5, y1 - y0); f.u.uC.value.copy(col); f.u.uAs.value = h; f.m.position.set(x, y0 + h / 2, -.1); f.m.scale.set(.47, h / 2, 1); f.dur = .34; }
  let wi = 0;
  function wave(x, y, col, power) { U.uWv.value[wi].set(x, y, 0, power); U.uWc.value[wi].copy(col); wi = (wi + 1) % NW; }
  const pulse = (col, k) => { const p = U.uPulse.value; p.r = Math.max(p.r, col.r * k); p.g = Math.max(p.g, col.g * k); p.b = Math.max(p.b, col.b * k); };
  function updateFx(dt) {
    for (let i = drops.length - 1; i >= 0; i--) { const s = drops[i]; s.t += dt; if (s.t >= s.life || s.y < -13) { drops[i] = drops[drops.length - 1]; drops.pop(); continue; } s.vy -= 15 * dt; const k = 1 - 1.1 * dt; s.vx *= k; s.vy *= k; s.vz *= k; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; }
    drops.forEach((s, i) => { dropGeo.attributes.iP.setXYZW(i, s.x, s.y, s.z, s.r * Math.min(1, (s.life - s.t) / .25)); dropGeo.attributes.iV.setXYZW(i, s.vx, s.vy, s.vz, s.k); });
    dropGeo.instanceCount = drops.length; dropMesh.visible = drops.length > 0; if (drops.length) dropGeo.attributes.iP.needsUpdate = dropGeo.attributes.iV.needsUpdate = true;
    for (let i = sparks.length - 1; i >= 0; i--) { const s = sparks[i]; s.t += dt; if (s.t >= s.life) { sparks[i] = sparks[sparks.length - 1]; sparks.pop(); continue; } const k = 1 - 2.2 * dt; s.vx *= k; s.vy = s.vy * k - 5 * dt; s.vz *= k; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; }
    const P = spGeo.attributes.position, Q = spGeo.attributes.aC; sparks.forEach((s, i) => { const k = (1 - s.t / s.life) * 2.4, l = .045; P.setXYZ(i * 2, s.x, s.y, s.z); P.setXYZ(i * 2 + 1, s.x - s.vx * l, s.y - s.vy * l, s.z - s.vz * l); Q.setXYZ(i * 2, s.r * k, s.g * k, s.b * k); Q.setXYZ(i * 2 + 1, 0, 0, 0); });
    sparkMesh.visible = sparks.length > 0; spGeo.setDrawRange(0, sparks.length * 2); if (sparks.length) P.needsUpdate = Q.needsUpdate = true;
    for (const pool of [rings, arcs, trails]) for (const f of pool) if (f.m.visible) { f.t += dt; const k = f.t / f.dur; if (k >= 1) { f.m.visible = false; continue; } f.u.uK.value = k; if (pool === rings) f.m.scale.setScalar(.3 + (1 - Math.pow(1 - k, 3)) * f.size); }
    for (const w of U.uWv.value) w.z += dt;
  }
  function clearFx() { drops.length = sparks.length = 0; for (const pool of [rings, arcs, trails]) for (const f of pool) f.m.visible = false; for (const w of U.uWv.value) w.z = 99; U.uPulse.value.setRGB(0, 0, 0); U.uSurge.value = 0; }

  // ---------------- molecules that are not in play: the drifters, and the new-#1 compound ----------------
  const drift = Array.from({ length: LOW ? 4 : 8 }, (_, i) => {
    const pts = [[0, 0, 0]], n = 3 + (i * 7 % 4), bd = []; for (let k = 1; k < n; k++) { const j = Math.random() * pts.length | 0, d = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1]][Math.random() * 5 | 0], q = pts[j].map((v, a) => v + d[a]); if (pts.some(p => p.every((v, a) => v === q[a]))) continue; bd.push([j, pts.length]); pts.push(q); }
    return { pts, bd, k: i % 7, o: new V3((i % 2 ? 1 : -1) * rand(8, 15), rand(-9, 9), rand(-14, -8.5)), e: new THREE.Euler(rand(0, 6), rand(0, 6), 0), rx: rand(-.2, .2), ry: rand(-.25, .25), ph: rand(0, 6) };
  });
  const _a = new V3(), _b = new V3();
  function writeDrift(dt) { for (const d of drift) { d.e.x += d.rx * dt; d.e.y += d.ry * dt; const y = d.o.y + Math.sin(U.uTime.value * .3 + d.ph) * .8, at = p => _a.set(p[0], p[1], p[2]).applyEuler(d.e).clone(); const w = d.pts.map(at); w.forEach((p, i) => atom(d.k, p.x + d.o.x, p.y + y, p.z + d.o.z, 1, 1, 1, .1 + i * .13)); for (const [i, j] of d.bd) bond(d.k, w[i].x + d.o.x, w[i].y + y, w[i].z + d.o.z, d.k, w[j].x + d.o.x, w[j].y + y, w[j].z + d.o.z, .3, 1, 0, 1); } }
  let mol = null;
  const EL = { C: 1, N: 2, S: 3, O: 4, H: 8 };
  function spawnMolecule() {                                     // benzene core, side groups; builds itself, then orbits above the stack
    const A = [], B = [], RR = 1.05, ang = i => i / 6 * Math.PI * 2 - Math.PI / 2, put = (x, y, s, k, d) => A.push({ x, y, s, k: EL[k], d }) - 1, out = (i, l) => [Math.cos(ang(i)) * (RR + l), Math.sin(ang(i)) * (RR + l)];
    for (let i = 0; i < 6; i++) put(Math.cos(ang(i)) * RR, Math.sin(ang(i)) * RR, .27, 'C', .05 + i * .07);
    for (let i = 0; i < 6; i++) B.push([i, (i + 1) % 6]);
    const side = (ringI, l, k, hs, d) => { const [x, y] = out(ringI, l), c = put(x, y, .25, k, d); B.push([ringI, c]); hs.forEach(([hx, hy], j) => B.push([c, put(x + hx, y + hy, .14, 'H', d + .1 + j * .05)])); };
    side(1, 1.1, 'O', [[.36, .34]], .56); side(2, 1.15, 'N', [[.42, .22], [-.1, .46]], .5); side(3, 1.15, 'C', [[-.42, -.3], [.42, -.3], [0, -.52]], .6); side(4, 1.1, 'S', [], .64); side(5, 1.1, 'O', [[-.36, .34]], .6);
    mol = { A, B, t: 0, sp: 0 };
  }
  const clearMolecule = () => { mol = null; };
  const backOut = t => { const c = 1.70158; t -= 1; return 1 + t * t * ((c + 1) * t + c); };
  function writeMolecule(dt) {
    if (!mol) return; mol.t += dt; const T = mol.t, S = .72, rk = 1 - Math.pow(1 - Math.min(1, T / 1.1), 3), oy = 2 + 7.3 * rk, e = new THREE.Euler(Math.sin(T * .8) * .14, T * .55, 0), W = mol.A.map(a => _a.set(a.x * S, a.y * S, 0).applyEuler(e).clone());
    mol.A.forEach((a, i) => { const k = backOut(Math.min(1, Math.max(0, (T - a.d) / .18))) * a.s * S / R; if (k > .02) atom(a.k, W[i].x, W[i].y + oy, W[i].z + 2, k, k, k, .2 + i * .05, .15 + .15 * Math.sin(T * 2.4 + i), 0, 0, 1); });
    for (const [i, j] of mol.B) if (T > Math.max(mol.A[i].d, mol.A[j].d) + .1) bond(mol.A[i].k, W[i].x, W[i].y + oy, W[i].z + 2, mol.A[j].k, W[j].x, W[j].y + oy, W[j].z + 2, i * .1, .42 * S, -.15, 0);
    mol.sp -= dt; if (mol.sp <= 0) { mol.sp = rand(.14, .34); const p = W[Math.random() * W.length | 0]; for (let i = 0; i < 3; i++) spark(p.x, p.y + oy, p.z + 2, Math.random() < .5 ? TINT[3] : TINT[0], 1.6); }
  }

  // ---------------- per-frame ----------------
  // view = { cells:[{atom:{mesh:{position,scale},seed}, type, heat, flash}], bonds:[{a,b}], piece, ghost, deadY, danger, fill, level }
  let slotK = 0, wantGhost = null; const ghostAt = new V3();
  function setLevel(n) { const w = WORLDS[(n - 1) % WORLDS.length]; if (w === world && bgU.uNow.value) return; world = w; bake(); }
  const spawnGlow = () => { slotK = 1.3; };
  const surge = k => { U.uSurge.value = Math.max(U.uSurge.value, k); };
  function update(dt, v) {
    U.uTime.value += dt; const T = U.uTime.value, e = k => 1 - Math.exp(-dt * k);
    U.uPulse.value.multiplyScalar(Math.exp(-dt * 3.4)); U.uSurge.value *= Math.exp(-dt * 1.6); U.uDanger.value += ((v.danger ? 1 : 0) - U.uDanger.value) * e(3);
    U.uDrain.value += ((v.dead ? 1 : 0) - U.uDrain.value) * e(v.dead ? 2 : 8); U.uFill.value += (v.fill - U.uFill.value) * e(3.2);
    U.uA.value.lerp(world[0], e(1.6)); U.uB.value.lerp(world[1], e(1.6)); bgU.uMix.value = Math.min(1, bgU.uMix.value + dt * .7);
    bgU.uPar.value.set(camera.position.x * .004, Math.sin(T * .1) * .003); slotK *= Math.exp(-dt * 5); slot.uniforms.uK.value = slotK;
    na = nb = 0; fTo.fill(0);
    const light = (x, y, k, w) => { const c = Math.round(x + 5.5), r = Math.round(y + 11.5); if (c < 0 || r < 0 || c >= FC || r >= FR) return; const j = (r * FC + c) * 4, q = TINT[k], g = k === 7 ? .25 : 1; fTo[j] = Math.min(1, q.r * w * g); fTo[j + 1] = Math.min(1, q.g * w * g); fTo[j + 2] = Math.min(1, q.b * w * g); fTo[j + 3] = 1; };
    for (const c of v.cells) { const p = c.atom.mesh.position, s = c.atom.mesh.scale, k = kind(c.type), dead = v.dead ? Math.max(0, Math.min(1, (v.overT * 26 - (p.y + 10)) * .35)) : 0; atom(k, p.x, p.y, p.z, s.x, s.y, s.z, c.atom.seed, c.flash || 0, c.heat || 0, dead, 0); light(p.x, p.y, k, (1 + (c.heat || 0)) * (1 - dead)); }
    for (const b of v.bonds) { const p = b.a.atom.mesh.position, q = b.b.atom.mesh.position, dead = v.dead ? Math.max(0, Math.min(1, (v.overT * 26 - (p.y + 10)) * .35)) : 0; bond(kind(b.a.type), p.x, p.y, p.z, kind(b.b.type), q.x, q.y, q.z, b.a.atom.seed, Math.min(1, b.a.atom.mesh.scale.y), dead, 1); }
    const pc = v.piece, pk = pc ? kind(pc.type) : 0;
    if (pc) {
      const g = pc.group.position; U.uPc.value.lerp(TINT[pk], e(20));
      pc.atoms.forEach((a, i) => { const p = a.mesh.position, s = a.mesh.scale, y = p.y + g.y; atom(pk, p.x + g.x, y, p.z + g.z, s.x, s.y, s.z, a.seed, (a.flash || 0) + .06, 0, 0, 1); light(p.x + g.x, y, pk, .8); const o = orbits[i], u = o.userData; o.visible = !LOW || i < 2; o.position.set(p.x + g.x, y, p.z + g.z); o.scale.setScalar(Math.max(.01, s.x)); o.rotation.set(u.x + Math.sin(T * u.s) * .25, u.y, T * u.s); });
      for (const b of pc.bonds) { const p = pc.atoms[b.i].mesh.position, q = pc.atoms[b.j].mesh.position; bond(pk, p.x + g.x, p.y + g.y, p.z + g.z, pk, q.x + g.x, q.y + g.y, q.z + g.z, b.i * .21, Math.min(1, pc.atoms[b.i].mesh.scale.x), 0, 1); }
    } else for (const o of orbits) o.visible = false;
    if (v.mol !== false) writeMolecule(dt); writeDrift(dt);
    flush(atomGeo, na, atoms); flush(bondGeo, nb, bonds);
    // ghost + lane
    const gh = v.ghost && pc; gA.visible = gB.visible = !!gh; U.uGa.value += ((gh ? 1 : 0) - U.uGa.value) * e(12);
    if (gh) {
      const P = v.ghost.position; let lo = 99, hi = -99; pc.cells.forEach(([cx, cy], i) => { ghostA.attributes.iP.setXYZW(i, P.x + cx, P.y - cy, 0, pk); ghostA.attributes.iS.setXYZW(i, .97, .97, .97, 0); lo = Math.min(lo, cx); hi = Math.max(hi, cx); });
      pc.pairs.forEach(([i, j], k) => { const a = pc.cells[i], b = pc.cells[j]; ghostB.attributes.iA.setXYZW(k, P.x + a[0], P.y - a[1], 0, pk); ghostB.attributes.iB.setXYZW(k, P.x + b[0], P.y - b[1], 0, pk); ghostB.attributes.iE.setXYZW(k, 0, 1, 0, 1); });
      ghostA.instanceCount = 4; ghostB.instanceCount = pc.pairs.length; for (const g of [ghostA, ghostB]) for (const k of ['iP', 'iS', 'iA', 'iB', 'iE']) if (g.attributes[k]) g.attributes[k].needsUpdate = true;
      U.uGuide.value.set(P.x + lo - .5, P.x + hi + .5, P.y - 1.5, pc.group.position.y);
    }
    const fe = e(16); for (let i = 0; i < fTo.length; i++) { fNow[i] += (fTo[i] - fNow[i]) * fe; fBytes[i] = fNow[i] * 255; } fieldTex.needsUpdate = true;
    updateFx(dt * (v.slow || 1));
  }

  // ---------------- output: HDR target -> bloom -> screen (same chain as ShatterBlock) ----------------
  const canPost = !LOW && renderer.capabilities.isWebGL2 && (renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float'));
  let post = canPost, bloomOn = canPost, rt = null, bloomK = 0; const mips = [];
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
    let w = s.x, h = s.y; for (let i = 0; i < 5; i++) { w = Math.max(2, w >> 1); h = Math.max(2, h >> 1); if (!mips[i]) mips[i] = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false }); else mips[i].setSize(w, h); }
  }
  function blit(m, src, dst) { quad.material = m; m.uniforms.tA.value = src.texture; m.uniforms.uS.value.set(1 / src.width, 1 / src.height); renderer.setRenderTarget(dst); renderer.render(quadScene, quadCam); }
  function render() {
    if (!post || !rt) { renderer.setRenderTarget(null); renderer.render(scene, camera); return; }
    renderer.setRenderTarget(rt); renderer.render(scene, camera); outMat.uniforms.uB.value = bloomOn ? .46 + bloomK * .35 : 0;
    if (bloomOn) { const ac = renderer.autoClear; downMat.uniforms.uT.value = 1.0; blit(downMat, rt, mips[0]); downMat.uniforms.uT.value = 0; for (let i = 1; i < 5; i++) blit(downMat, mips[i - 1], mips[i]); renderer.autoClear = false; for (let i = 4; i > 0; i--) blit(upMat, mips[i], mips[i - 1]); renderer.autoClear = ac; }
    outMat.uniforms.tB.value = mips[0].texture; blit(outMat, rt, null);
  }
  const setTier = t => { if (t === 'low') post = bloomOn = false; else if (canPost) post = bloomOn = true; };
  // Build every shader up front, so the first line clear of a run doesn't stutter.
  function prewarm() {
    const W = TINT[8]; ring(0, 0, W, 1, .01); arc(0, W); trail(0, 0, 1, W); for (const m of [gA, gB, dropMesh, sparkMesh, atoms, bonds, ...orbits]) m.visible = true;
    renderer.setRenderTarget(post ? rt : null); renderer.compile(scene, camera); renderer.setRenderTarget(null); clearFx(); gA.visible = gB.visible = dropMesh.visible = sparkMesh.visible = false; for (const o of orbits) o.visible = false;
  }
  // HOLD / NEXT pictures: the real molecules, photographed once
  function icons(PIECES, u) {
    const out = {}, sc = new THREE.Scene(); const mA = new THREE.Mesh(atomGeo, atomMat), mB = new THREE.Mesh(bondGeo, bondMat); mA.frustumCulled = mB.frustumCulled = false; sc.add(mA, mB);
    const cam = new THREE.PerspectiveCamera(8, 1, 1, 60), H = 2.1, ca = renderer.getClearAlpha(), z = H / 2 / Math.tan(THREE.MathUtils.degToRad(4)); renderer.setClearAlpha(0);
    for (const t in PIECES) {
      const cs = PIECES[t].cells, xs = cs.map(c => c[0]), ys = cs.map(c => c[1]), mx = (Math.min(...xs) + Math.max(...xs)) / 2, my = (Math.min(...ys) + Math.max(...ys)) / 2, W = t === 'I' ? 4.1 : 3.1, w = Math.round(W * u), h = Math.round(H * u), k = kind(t);
      na = nb = 0; cs.forEach((c, i) => atom(k, c[0] - mx, my - c[1], 0, 1, 1, 1, .13 + i * .21, .05)); for (const [i, j] of PIECES[t].pairs) bond(k, cs[i][0] - mx, my - cs[i][1], 0, k, cs[j][0] - mx, my - cs[j][1], 0, i * .2, 1, 0, 1); flush(atomGeo, na, mA); flush(bondGeo, nb, mB);
      const rtI = new THREE.WebGLRenderTarget(w, h, { samples: LOW ? 0 : 4 }), buf = new Uint8Array(w * h * 4); cam.aspect = w / h; cam.position.set(0, 0, z); cam.updateProjectionMatrix(); renderer.setRenderTarget(rtI); renderer.clear(); renderer.render(sc, cam); renderer.readRenderTargetPixels(rtI, 0, 0, w, h, buf); rtI.dispose();
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d'), im = g.createImageData(w, h), enc = q => { q = Math.min(1, q / 255); return 255 * (q < .0031308 ? q * 12.92 : 1.055 * Math.pow(q, 1 / 2.4) - .055); };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = ((h - 1 - y) * w + x) * 4, j = (y * w + x) * 4, a = buf[i + 3], q = a ? 255 / a : 0; im.data[j] = enc(buf[i] * q); im.data[j + 1] = enc(buf[i + 1] * q); im.data[j + 2] = enc(buf[i + 2] * q); im.data[j + 3] = a; }
      g.putImageData(im, 0, 0); out[t] = cv.toDataURL();
    }
    renderer.setRenderTarget(null); renderer.setClearAlpha(ca); na = nb = 0; return out;
  }

  buildWater(); buildReactor();
  return { TINT, kind, burst, ring, arc, trail, wave, pulse, surge, spawnGlow, setLevel, spawnMolecule, clearMolecule, clearFx, update, resize, render, prewarm, setTier, icons, drawSymbols,
    setBloom(k) { bloomK = k; }, stats: () => ({ tier, post, bloomOn, atoms: na, bonds: nb, drops: drops.length, sparks: sparks.length, mol: mol ? { t: mol.t, atoms: mol.A.length, bonds: mol.B.length } : null, calls: renderer.info.render.calls, tris: renderer.info.render.triangles }) };
}
