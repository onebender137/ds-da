/* DRAGON SLALOM — the look (Dec 2026)
 *
 * RENDER ONLY. Textures, shaders, geometry and the final grade live here; nothing
 * in this file may touch steering, scoring, the course, hazards or heightAt().
 * index.html imports it with a ?v= query: bump that on every change, the arcade
 * service worker caches .js files by URL.
 */
import * as THREE from "three";

const TAU = Math.PI * 2;
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);
const sm = x => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const C = h => new THREE.Color(h);

/* ---------------- uniforms shared by every material ----------------
   The fog ones are plain {x,y,z} objects on purpose: three's uniform cloning
   copies plain objects by reference, so one write here reaches every material. */
export const U = {
  time: { value: 0 }, boost: { value: 0 }, night: { value: 0 }, flash: { value: 0 }, water: { value: 1.2 },
  top: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, bot: { value: new THREE.Color() },
  sunC: { value: new THREE.Color() }, sunDir: { value: new THREE.Vector3(0, 1, 0) }, rim: { value: new THREE.Color(1, 1, 1) },
  fogC: { value: new THREE.Color() },
  fogSunD: { value: { x: 0, y: 1, z: 0 } }, fogSunC: { value: { x: 0, y: 0, z: 0 } }, fogH: { value: { x: 0, y: .03, z: 0 } },
  noise: { value: null }, nrm: { value: null }
};

/* ---------------- fog: height mist + sun-tinted haze ---------------- */
(function installFog() {
  const S = THREE.ShaderChunk;
  S.fog_pars_vertex = "#ifdef USE_FOG\n varying float vFogDepth; varying vec3 vFogW;\n#endif";
  S.fog_vertex = "#ifdef USE_FOG\n vFogDepth = -mvPosition.z; vFogW = cameraPosition + mvPosition.xyz * mat3(viewMatrix);\n#endif";
  S.fog_pars_fragment = "#ifdef USE_FOG\n uniform vec3 fogColor, fogSunD, fogSunC, fogH; uniform float fogNear, fogFar; varying float vFogDepth; varying vec3 vFogW;\n#endif";
  S.fog_fragment = `#ifdef USE_FOG
    vec3 fogV = vFogW - cameraPosition; float fogL = length(fogV);
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
    float fogM = exp(-max(vFogW.y - fogH.x, 0.) * fogH.y) * fogH.z * (1. - exp(-max(fogL - 30., 0.) * .0032));
    fogFactor = 1. - (1. - fogFactor) * (1. - clamp(fogM, 0., .92));
    float fogG = max(dot(fogV / max(fogL, .001), fogSunD), 0.);
    vec3 fogBase = fogColor;
    #ifdef TONE_MAPPING
      fogBase = pow(fogBase, vec3(2.2)); /* drawing straight to screen: three has already sRGB-encoded it */
    #endif
    vec3 fogCol = fogBase + fogSunC * (pow(fogG, 8.) * .55 + pow(fogG, 40.) * .5);
    #ifdef TONE_MAPPING
      fogCol = toneMapping(fogCol);
    #endif
    fogCol = linearToOutputTexel(vec4(fogCol, 1.)).rgb;
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogCol, fogFactor);
  #endif`;
  for (const k of ["basic", "standard", "physical", "points", "sprite"]) {
    const u = THREE.ShaderLib[k].uniforms;
    u.fogSunD = U.fogSunD; u.fogSunC = U.fogSunC; u.fogH = U.fogH;
  }
})();
function fogUniforms() {
  return { fogColor: { value: new THREE.Color() }, fogNear: { value: 1 }, fogFar: { value: 1000 }, fogSunD: U.fogSunD, fogSunC: U.fogSunC, fogH: U.fogH };
}

/* ---------------- tileable noise textures ---------------- */
function lattice(seed) { return (i, j) => { let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 1442695041)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }; }
function tileNoise(H, x, y, p) { /* x,y in [0,1), p cells */
  const fx = x * p, fy = y * p, i = Math.floor(fx), j = Math.floor(fy), u = sm(fx - i), v = sm(fy - j), i1 = (i + 1) % p, j1 = (j + 1) % p;
  return mix(mix(H(i, j), H(i1, j), u), mix(H(i, j1), H(i1, j1), u), v);
}
(function noiseTextures() {
  const N = 256, d = new Uint8Array(N * N * 4), h = new Float32Array(N * N), H1 = lattice(11), H2 = lattice(29), H3 = lattice(53), CELLS = 9, pts = [];
  for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) pts.push([H3(i, j), H3(i + 40, j + 7)]);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N, k = y * N + x;
    let a = 0, b = 0, w = .5, s = 0;
    for (let o = 0, p = 4; o < 5; o++, p *= 2) { a += tileNoise(H1, u, v, p) * w; b += tileNoise(H2, u, v, p * 2) * w; s += w; w *= .52; }
    a /= s; b /= s;
    const cx = u * CELLS, cy = v * CELLS, ci = Math.floor(cx), cj = Math.floor(cy); let f1 = 9, f2 = 9;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const P = pts[((cj + dj + CELLS) % CELLS) * CELLS + (ci + di + CELLS) % CELLS], q = Math.hypot(ci + di + P[0] - cx + (b - .5) * .5, cj + dj + P[1] - cy + (a - .5) * .5);
      if (q < f1) { f2 = f1; f1 = q; } else if (q < f2) f2 = q;
    }
    h[k] = a * .6 + b * .4;
    d[k * 4] = clamp((a - .5) * 1.7 + .5, 0, 1) * 255; d[k * 4 + 1] = clamp((b - .5) * 1.7 + .5, 0, 1) * 255;
    d[k * 4 + 2] = clamp((f2 - f1) * 1.6, 0, 1) * 255; d[k * 4 + 3] = H2(x, y) * 255;
  }
  const n = new Uint8Array(N * N * 4), at = (x, y) => h[((y + N) % N) * N + (x + N) % N];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const k = (y * N + x) * 4, dx = (at(x + 1, y) - at(x - 1, y)) * 14, dy = (at(x, y + 1) - at(x, y - 1)) * 14, l = Math.hypot(dx, dy, 1);
    n[k] = (-dx / l * .5 + .5) * 255; n[k + 1] = (-dy / l * .5 + .5) * 255; n[k + 2] = (1 / l * .5 + .5) * 255; n[k + 3] = 255;
  }
  const mk = (a) => { const t = new THREE.DataTexture(a, N, N, THREE.RGBAFormat); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t; };
  U.noise.value = mk(d); U.nrm.value = mk(n);
})();

/* ---------------- GLSL shared bits ---------------- */
const REALM_GLSL = `
  vec3 realmAt(float z){ float i=max(floor(z/1670.),0.),l=z-i*1670.,a=i,b=i,t=0.;
    if(l<150.&&i>0.){a=i-1.;t=smoothstep(0.,1.,(l+150.)/300.);} else if(l>1520.){b=i+1.;t=smoothstep(0.,1.,(l-1520.)/300.);}
    return vec3(floor(mod(a+.5,6.)),floor(mod(b+.5,6.)),t); }
  float rw(vec3 r,float k){ return (abs(r.x-k)<.5?1.-r.z:0.)+(abs(r.y-k)<.5?r.z:0.); }`;

/* ---------------- sky ---------------- */
export function makeSky() {
  const mat = new THREE.ShaderMaterial({
    defines: { LAYERS: 3 }, side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      top: U.top, hor: U.hor, bot: U.bot, sunC: U.sunC, sunDir: U.sunDir, fogC: U.fogC, time: U.time, noise: U.noise, flash: U.flash,
      stars: { value: 0 }, aurora: { value: 0 }, cover: { value: 0 }, cLit: { value: new THREE.Color() }, cDark: { value: new THREE.Color() },
      disc: { value: 0 }, moon: { value: 0 }, planet: { value: 0 }, mtn: { value: 0 }, mtnC: { value: new THREE.Color() }, jag: { value: 0 }
    },
    vertexShader: `varying vec3 vD;void main(){vD=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `uniform vec3 top,hor,bot,sunC,sunDir,fogC,cLit,cDark,mtnC;uniform float stars,aurora,time,cover,disc,moon,planet,mtn,jag,flash;uniform sampler2D noise;varying vec3 vD;
    float h3(vec3 p){return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453);}
    void main(){ vec3 d=normalize(vD); float h=d.y; float az=atan(d.x,d.z);
      vec3 c=h>0.?mix(hor,top,1.-pow(max(1.-h,0.),2.6)):mix(hor,bot,min(-h*4.,1.));
      float s=max(dot(d,sunDir),0.);
      c+=sunC*(pow(s,10.)*.16+pow(s,80.)*.3+pow(s,600.)*.8)*(disc+moon*.35);
      /* stars + milky way */
      if(stars>.01&&h>0.){ vec3 q=d*210.,g=floor(q); float r=h3(g); vec3 f=fract(q)-.5;
        float st=step(.988,r)*smoothstep(.3,.0,length(f))*(.35+.65*h3(g+3.));
        st*=.65+.35*sin(time*(1.5+3.*h3(g+1.))+r*400.);
        float mw=exp(-pow(dot(d,normalize(vec3(.75,.55,-.35)))*3.2,2.)); vec2 mu=vec2(az*.45,h*1.1);
        float n=texture2D(noise,mu).r*texture2D(noise,mu*2.7+.3).g;
        c+=(vec3(.9,.95,1.)*st*2.2+(vec3(.34,.3,.62)*n*1.5+vec3(.5,.28,.4)*n*n*1.6)*mw)*stars*smoothstep(0.,.2,h); }
      /* sun or moon */
      float ds=acos(clamp(dot(d,sunDir),-1.,1.));
      c+=sunC*smoothstep(.034,.028,ds)*disc*7.;
      if(moon>.01){ float R=.062; if(ds<R*1.05){ vec3 X=normalize(cross(vec3(0.,1.,0.),sunDir)),Y=cross(sunDir,X); vec2 m=vec2(dot(d,X),dot(d,Y))/R;
          float cr=texture2D(noise,m*.13+.2).r*.6+texture2D(noise,m*.33+.6).g*.4; float lim=sqrt(max(1.-dot(m,m),0.));
          c=mix(c,vec3(1.,.95,.84)*(.62+.75*smoothstep(.3,.66,cr))*(.7+.4*lim)*1.55,smoothstep(1.02,.97,length(m))*moon); }
        c+=vec3(.42,.5,.85)*exp(-ds*7.)*.34*moon; }
      /* aurora curtains */
      if(aurora>.01&&h>.02){ vec3 au=vec3(0.); for(int i=0;i<LAYERS;i++){ float fi=float(i); float n=texture2D(noise,vec2(az*.16+fi*.31+time*.0035,fi*.27+time*.002)).r;
          float base=.09+fi*.1+(n-.5)*.34; float y=h-base; float ray=texture2D(noise,vec2(az*1.9+n*.5+fi*.2,time*.006+fi*.4)).g;
          float cur=smoothstep(0.,.02,y)*exp(-y*(7.-fi))*(.25+1.3*ray*ray); au+=mix(vec3(.2,1.,.62),vec3(.72,.3,1.),clamp(y*4.5+fi*.18,0.,1.))*cur; } c+=au*aurora; }
      /* a ringed world hangs over the celestial gate */
      if(planet>.01){ vec3 P=normalize(vec3(-.5,.27,.82)),X=normalize(cross(vec3(.25,1.,0.),P)),Y=cross(P,X); vec2 m=vec2(dot(d,X),dot(d,Y))/.17; float r=length(m);
        if(dot(d,P)>0.){ vec2 e=vec2(m.x,m.y*3.6+m.x*.0); float rr=length(e); float ring=smoothstep(1.35,1.45,rr)*smoothstep(2.25,2.1,rr)*(.55+.45*texture2D(noise,vec2(rr*.9,.3)).r)*(1.-.75*smoothstep(1.72,1.76,rr)*smoothstep(1.84,1.8,rr));
          float body=smoothstep(1.,.985,r); float lz=sqrt(max(1.-r*r,0.)); float li=smoothstep(-.25,.9,dot(vec3(m,lz),normalize(vec3(-.75,.5,.5))));
          float bd=texture2D(noise,vec2(.2+m.x*.06,m.y*.55)).r; vec3 pc=mix(vec3(.42,.24,.62),vec3(1.,.7,.66),smoothstep(.25,.75,bd))*(.05+1.15*li)+vec3(.55,.45,1.)*pow(max(1.-lz,0.),3.)*.5*li;
          float front=step(0.,-m.y); vec3 rc=vec3(1.,.82,.78)*.95;
          c=mix(c,rc,ring*.6*planet*(1.-front)); c=mix(c,pc,body*planet*.96); c=mix(c,rc,ring*.7*planet*front);
          c+=vec3(.7,.45,1.)*exp(-max(r-1.,0.)*5.)*.16*planet*(1.-body);} }
      /* clouds, lit from the sun side */
      if(cover>.01&&h>.0){ vec2 p=d.xz/(h+.16)*.16+vec2(time*.0016,time*.0009);
        float a=texture2D(noise,p).r*.62+texture2D(noise,p*2.9+.37).g*.27+texture2D(noise,p*8.3).r*.11;
        vec2 q=p+normalize(sunDir.xz+.001)*.035; float b=texture2D(noise,q).r*.66+texture2D(noise,q*2.9+.37).g*.34;
        float den=smoothstep(1.-cover,1.-cover+.32,a+.13), lit=clamp((a-b)*2.6+.55,0.,1.);
        vec3 cc=mix(cDark,cLit,lit)+sunC*pow(s,14.)*(1.-den*.6)*.5*disc+vec3(.6,.7,1.)*flash*(.3+a);
        c=mix(c,cc,den*smoothstep(.015,.22,h)*.95); }
      /* haze meets the fogged terrain exactly at the horizon */
      vec3 fc=fogC+sunC*(pow(s,8.)*.12+pow(s,40.)*.11)*(disc+moon*.3);
      c=mix(c,fc,exp(-max(h,0.)*11.)*.94);
      /* ink-wash ranges on the horizon */
      if(mtn>.01&&h<.4){ for(int i=0;i<LAYERS;i++){ float fi=float(i); float u=az*(.21+fi*.07)+fi*.37;
          float n=texture2D(noise,vec2(u,.13+fi*.3)).r,n2=texture2D(noise,vec2(u*4.3,.6+fi*.2)).g;
          float karst=smoothstep(.42,.6,n+(n2-.5)*.22)*.62+n*.42; float r=mix(karst,n*.75+abs(n2-.5)*.7,jag);
          float H=(.012+r*(.25-fi*.055))*mtn; float e=H-h; float m=smoothstep(0.,.0035,e);
          vec3 mc=mix(fc,mtnC,(.3+fi*.17)*smoothstep(.0,.11,h+.012)); c=mix(c,mc,m*step(-.02,h)); } }
      if(h<0.)c=mix(c,fc,exp(h*14.));
      gl_FragColor=vec4(c,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }` });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(4000, 32, 20), mat);
  mesh.frustumCulled = false; mesh.renderOrder = -10;
  return { mesh, mat };
}

/* ---------------- terrain ---------------- */
export function terrainMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .94, metalness: 0 });
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, { uN: U.noise, uNr: U.nrm, uT: U.time, uFl: U.flash });
    s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>
      varying vec3 vWp,vNw,vRa,vRb;${REALM_GLSL}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
      vWp=position;vNw=normal;vec3 rr=realmAt(position.z);vRa=vec3(rw(rr,0.),rw(rr,1.),rw(rr,2.));vRb=vec3(rw(rr,3.),rw(rr,4.),rw(rr,5.));`);
    s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>
      varying vec3 vWp,vNw,vRa,vRb;uniform sampler2D uN,uNr;uniform float uT,uFl;float gRough,gGlow;vec3 gN;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
      vec3 nw=normalize(vNw); float steep=1.-nw.y; vec2 wuv=vec2(vWp.z,vWp.y*1.25);
      float side=smoothstep(.22,.5,steep);
      vec4 n0=texture2D(uN,vWp.xz*.0043),n1=texture2D(uN,vWp.xz*.031),n2=mix(texture2D(uN,vWp.xz*.17),texture2D(uN,wuv*.06),side);
      #ifdef LITE
      vec4 nW=n1; vec3 dn=texture2D(uNr,mix(vWp.xz*.05,wuv*.03,side)).xyz*2.-1.,dn2=dn; float fine=.5;
      #else
      vec4 nW=texture2D(uN,wuv*vec2(.012,.02)); float fine=texture2D(uN,vWp.xz*.61).r*(1.-side)+.5*side;
      vec3 dn=mix(texture2D(uNr,vWp.xz*.12).xyz,texture2D(uNr,wuv*.05).xyz,side)*2.-1.; vec3 dn2=mix(texture2D(uNr,vWp.xz*.028).xyz,texture2D(uNr,wuv*.014).xyz,side)*2.-1.;
      #endif
      vec2 dd=dn.xy*.55+dn2.xy*.75; gN=normalize(nw+mix(vec3(dd.x,0.,dd.y)*.5,vec3(0.,dd.y,dd.x)*1.05,side));
      gRough=.94; gGlow=0.;
      float wl=dot(vRa,vec3(1.2))+vRb.x*1.2+vRb.y*1.6-vRb.z*3.; float above=vWp.y-wl;
      vec3 c=diffuseColor.rgb; float lum=n1.r*.55+n2.g*.45;
      float grass=(vRa.x+vRa.y*.8+vRb.x)*(1.-smoothstep(.2,.42,steep+(n1.g-.5)*.22));
      c*=mix(1.,.5+lum*1.02,.9)*(.74+fine*.52);
      c=mix(c,c*vec3(1.28,1.12,.62),grass*smoothstep(.5,.75,n0.r)*.6); c=mix(c,c*vec3(.55,.82,.62),grass*smoothstep(.55,.32,n0.g)*.7);
      #ifndef LITE
      c*=1.-grass*.36*smoothstep(.5,.72,texture2D(uN,vWp.xz*.075).g);
      /* wildflower drifts in the valley */
      float fd=length(vWp-cameraPosition); float fl=smoothstep(.62,.8,texture2D(uN,vWp.xz*.0097+.4).g)*step(.86,texture2D(uN,vWp.xz*.021).a)*smoothstep(260.,60.,fd);
      c=mix(c,mix(vec3(1.,.55,.72),vec3(1.,.93,.6),step(.5,n0.b)),fl*vRa.x*(1.-side)*.7);
      #endif
      /* bare rock shows on slopes, with strata */
      float rk=smoothstep(.24,.46,steep+(n1.r-.5)*.3); float band=sin(vWp.y*.62+nW.r*9.+n0.g*5.)*.5+.5;
      vec3 rock=vRa.x*mix(vec3(.21,.2,.17),vec3(.43,.4,.33),band)+vRa.y*mix(vec3(.25,.17,.105),vec3(.56,.41,.26),band)+vRa.z*mix(vec3(.05,.055,.068),vec3(.17,.18,.21),band)+vRb.x*mix(vec3(.05,.06,.1),vec3(.12,.13,.19),band)+vRb.y*mix(vec3(.016,.012,.012),vec3(.075,.05,.045),band)+vRb.z*vec3(.3,.25,.5);
      rock*=.5+nW.g*.62+n2.r*.45; float moss=smoothstep(.52,.75,nW.r+gN.y*.35)*(vRa.x*.5+vRa.y*.75);
      rock=mix(rock,vec3(.075,.15,.04)*(.6+n2.g),moss); c=mix(c,rock,rk);
      /* storm: wet black rock, snow on every ledge */
      float snow=vRa.z*smoothstep(34.,92.,vWp.y+(n1.r-.5)*46.)*smoothstep(.62,.2,steep-(n2.r-.5)*.34); c=mix(c,vec3(.72,.78,.88)*(.78+n2.g*.3),snow);
      gRough=mix(gRough,mix(.94,.34,smoothstep(.55,.36,n1.g)),vRa.z*(1.-snow));
      /* ember: lava breathing through the cracks */
      float cr=texture2D(uN,vWp.xz*.0125+dn2.xy*.006).b, cr2=1.;
      #ifndef LITE
      cr2=texture2D(uN,vWp.xz*.041).b;
      #endif
      float hot=smoothstep(44.,3.,above)*(1.-side*.8); float puls=.65+.35*sin(uT*1.3+n0.r*18.);
      gGlow=vRb.y*hot*(smoothstep(.075,.0,cr)*1.25+smoothstep(.055,.0,cr2)*smoothstep(.5,.72,n0.g)*.8)*puls; c*=1.-vRb.y*smoothstep(.2,.05,cr)*.5*hot;
      /* shoreline: wet band and a lapping foam edge */
      float wet=smoothstep(2.4,.2,above)*(1.-vRb.y)*(1.-vRb.z); c*=1.-wet*.45; gRough=mix(gRough,.32,wet);
      float lap=.42+.26*sin(uT*1.1+n1.r*9.+vWp.z*.05); float foam=smoothstep(.22,.0,abs(above-lap+.1))*smoothstep(.46,.72,n2.g+.06)*(1.-vRa.y*.6)*(1.-vRb.y)*(1.-vRb.z);
      c=mix(c,vec3(.85,.93,.96),foam*.62);
      diffuseColor.rgb=c;`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor=gRough;")
      .replace("#include <normal_fragment_maps>", "normal=normalize((viewMatrix*vec4(gN,0.)).xyz);")
      .replace("#include <emissivemap_fragment>", `totalEmissiveRadiance+=vec3(1.9,.3,.03)*gGlow+vec3(.8,.45,.1)*gGlow*gGlow;
      totalEmissiveRadiance+=vec3(1.5,.32,.05)*vRb.y*smoothstep(5.,0.,above)*(.03+.09*n2.r);
      totalEmissiveRadiance+=diffuseColor.rgb*vec3(.5,.62,1.)*uFl*.5;`);
  };
  return m;
}

/* ---------------- water → lava → cloud sea ---------------- */
export function waterMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, fog: true,
    uniforms: { ...fogUniforms(), uN: U.noise, uNr: U.nrm, uT: U.time, top: U.top, hor: U.hor, sunC: U.sunC, sunDir: U.sunDir, deep: { value: new THREE.Color() }, uFl: U.flash, rim: U.rim },
    vertexShader: `varying vec3 vWp;
      #include <common>
      #include <fog_pars_vertex>
      void main(){vec4 w=modelMatrix*vec4(position,1.);vWp=w.xyz;vec4 mvPosition=viewMatrix*w;gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `varying vec3 vWp;uniform sampler2D uN,uNr;uniform float uT,uFl;uniform vec3 top,hor,sunC,sunDir,deep,rim;
      #include <common>
      #include <fog_pars_fragment>
      ${REALM_GLSL}
      void main(){ vec3 r=realmAt(vWp.z); float lava=rw(r,4.),sea=rw(r,5.),lan=rw(r,3.); vec3 V=normalize(cameraPosition-vWp); vec2 p=vWp.xz; float dist=length(cameraPosition-vWp);
        vec3 col=vec3(0.); float a=1.;
        float wtr=1.-lava-sea;
        if(wtr>.003){ vec2 n=(texture2D(uNr,p*.022+vec2(uT*.012,uT*.021)).xy+texture2D(uNr,p*.061-vec2(uT*.021,uT*.013)).xy+texture2D(uNr,p*.16+vec2(uT*.03,-uT*.02)).xy*.6)-1.3;
          vec3 N=normalize(vec3(n.x*.34,1.,n.y*.34)); float fr=.03+.97*pow(1.-clamp(dot(N,V),0.,1.),4.2); vec3 R=reflect(-V,N); R.y=abs(R.y);
          vec3 sk=mix(hor,top,1.-pow(max(1.-R.y,0.),2.6)); float gl=max(dot(R,sunDir),0.); sk+=sunC*(pow(gl,420.)*7.+pow(gl,40.)*.35);
          float cl=texture2D(uN,R.xz/(R.y+.2)*.13).r; sk*=.82+cl*.35;
          vec3 w=mix(deep*(.75+.5*texture2D(uN,p*.013).r),sk,clamp(fr,0.,1.));
          /* lantern light lying in long streaks on the river */
          float st=texture2D(uN,vec2(p.x*.018+n.x*.05,p.y*.0021)).r*texture2D(uN,vec2(p.x*.06+n.x*.12,p.y*.006+.3)).g; w+=vec3(1.7,.72,.2)*smoothstep(.3,.58,st)*lan*(.45+n.x*.8);
          w+=vec3(.5,.6,.9)*uFl*.4; col+=w*wtr; a=mix(1.,.95,wtr); }
        if(lava>.003){ vec2 f=vec2(uT*.006,-uT*.016); float w1=texture2D(uN,p*.0045+f*.4).r; vec2 q=p*.0105+f+(w1-.5)*.35;
          float cr=texture2D(uN,q).b, cf=texture2D(uN,q*3.1+f).b, n=texture2D(uN,q*1.7-f).r;
          float heat=smoothstep(.23,.0,cr)*.85+smoothstep(.11,.0,cf)*.3+smoothstep(.64,.92,w1)*.7; heat*=.72+.42*n+.12*sin(uT*1.7+w1*30.);
          vec3 crust=vec3(.05,.017,.012)*(.4+1.3*texture2D(uN,p*.07+f).g); vec3 l=crust+vec3(1.05,.085,.008)*heat+vec3(1.9,.72,.07)*pow(max(heat,0.),3.4)*.72;
          vec3 N=normalize(vec3((texture2D(uNr,q*2.).xy-.5)*1.2,1.).xzy); l+=hor*pow(1.-clamp(dot(N,V),0.,1.),4.)*.35*(1.-min(heat,1.)); col+=l*lava; }
        if(sea>.003){ vec2 f=vec2(uT*.0014,-uT*.0022); vec2 q=p*.0034+f; vec2 L=normalize(sunDir.xz)*.05;
          float h0=texture2D(uN,q).r*.6+texture2D(uN,q*2.7+.2-f).g*.28+texture2D(uN,q*7.+.6).r*.12, h1=texture2D(uN,q+L).r*.64+texture2D(uN,(q+L)*2.7+.2-f).g*.36;
          float li=clamp((h0-h1)*2.7+.5,0.,1.); float gap=smoothstep(.44,.26,h0); vec3 s=mix(vec3(.17,.1,.4),vec3(.72,.48,.68),li); s=mix(s,vec3(1.02,.76,.74),smoothstep(.62,.86,h0)*li*.75);
          s=mix(s,vec3(.12,.07,.33)+vec3(.05,.16,.22)*texture2D(uN,p*.02).r,gap*.85); s+=sunC*pow(max(dot(-V,sunDir),0.),6.)*.25*li; col+=s*sea; }
        gl_FragColor=vec4(col,a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }` });
}

/* bottom graphics tier: fewer texture reads per pixel, no wind */
export function setLite(on, sky, mats) {
  if (sky.defines.LAYERS !== (on ? 1 : 3)) { sky.defines.LAYERS = on ? 1 : 3; sky.needsUpdate = true; }
  for (const m of new Set(mats)) { m.defines = m.defines || {}; if (("LITE" in m.defines) !== on) { if (on) m.defines.LITE = ""; else delete m.defines.LITE; m.needsUpdate = true; } }
}

/* ---------------- geometry helpers ---------------- */
/* merge parts into one indexed geometry with colour, glow (self-lit) and sway (wind) per vertex.
   part = {g, m?:Matrix4, c: hex | (x,y,z,nx,ny,nz)=>Color, glow?: number|fn, sway?: number|fn} */
export function merge(parts) {
  let nv = 0, ni = 0; for (const p of parts) { if (p.m) p.g.applyMatrix4(p.m); nv += p.g.attributes.position.count; ni += p.g.index ? p.g.index.count : p.g.attributes.position.count; }
  const P = new Float32Array(nv * 3), N = new Float32Array(nv * 3), Cc = new Float32Array(nv * 3), G = new Float32Array(nv), W = new Float32Array(nv), UV = new Float32Array(nv * 2), I = new Uint32Array(ni);
  let v = 0, i = 0; const col = new THREE.Color();
  for (const p of parts) {
    const g = p.g, n = g.attributes.position.count, pa = g.attributes.position.array, na = g.attributes.normal.array;
    P.set(pa, v * 3); N.set(na, v * 3); if (g.attributes.uv) UV.set(g.attributes.uv.array, v * 2);
    for (let k = 0; k < n; k++) {
      const x = pa[k * 3], y = pa[k * 3 + 1], z = pa[k * 3 + 2], nx = na[k * 3], ny = na[k * 3 + 1], nz = na[k * 3 + 2];
      if (typeof p.c === "function") col.copy(p.c(x, y, z, nx, ny, nz)); else col.set(p.c === undefined ? 0xffffff : p.c);
      Cc[(v + k) * 3] = col.r; Cc[(v + k) * 3 + 1] = col.g; Cc[(v + k) * 3 + 2] = col.b;
      G[v + k] = typeof p.glow === "function" ? p.glow(x, y, z) : (p.glow || 0); W[v + k] = typeof p.sway === "function" ? p.sway(x, y, z) : (p.sway || 0);
    }
    if (g.index) for (let k = 0; k < g.index.count; k++) I[i++] = g.index.array[k] + v; else for (let k = 0; k < n; k++) I[i++] = k + v;
    v += n;
  }
  const o = new THREE.BufferGeometry();
  o.setAttribute("position", new THREE.BufferAttribute(P, 3)); o.setAttribute("normal", new THREE.BufferAttribute(N, 3)); o.setAttribute("uv", new THREE.BufferAttribute(UV, 2));
  o.setAttribute("color", new THREE.BufferAttribute(Cc, 3)); o.setAttribute("aGlow", new THREE.BufferAttribute(G, 1)); o.setAttribute("aSway", new THREE.BufferAttribute(W, 1));
  o.setIndex(new THREE.BufferAttribute(nv > 65535 ? I : new Uint16Array(I), 1)); return o;
}
export function M(x, y, z, sx = 1, sy = sx, sz = sx, rx = 0, ry = 0, rz = 0) { return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz)); }
let _s = 1; const R = (a = 0, b = 1) => { _s = (_s * 16807) % 2147483647; return a + _s / 2147483647 * (b - a); };
const seed = s => { _s = s; };
function n3(x, y, z) { const f = (a, b, c) => Math.sin(a * 1.7 + b * 2.3 + 1.3) * Math.sin(b * 1.9 - c * 1.3 + .7) + Math.sin(c * 2.1 + a * 1.1); return (f(x, y, z) + f(x * 2.3 + 5, y * 2.3, z * 2.3) * .5 + f(x * 5.1, y * 5.1 + 3, z * 5.1) * .22) / 3; }
function displace(g, fn) { /* weld-free: same position gets the same push, so no cracks */
  const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const r = fn(p.getX(i), p.getY(i), p.getZ(i)); p.setXYZ(i, r[0], r[1], r[2]); }
  smoothNormals(g); return g;
}
function smoothNormals(g) {
  g.computeVertexNormals(); const p = g.attributes.position, n = g.attributes.normal, map = new Map();
  for (let i = 0; i < p.count; i++) { const k = Math.round(p.getX(i) * 2000) + "," + Math.round(p.getY(i) * 2000) + "," + Math.round(p.getZ(i) * 2000); let e = map.get(k); if (!e) map.set(k, e = [0, 0, 0, []]); e[0] += n.getX(i); e[1] += n.getY(i); e[2] += n.getZ(i); e[3].push(i); }
  for (const e of map.values()) { const l = Math.hypot(e[0], e[1], e[2]) || 1; for (const i of e[3]) n.setXYZ(i, e[0] / l, e[1] / l, e[2] / l); }
}
/* tapered tube along a point list */
export function taper(pts, r0, r1, seg = 10, rad = 6) {
  const c = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p))), g = new THREE.TubeGeometry(c, seg, 1, rad, false), P = g.attributes.position, N = g.attributes.normal;
  for (let i = 0; i <= seg; i++) { const q = c.getPointAt(i / seg), r = mix(r0, r1, i / seg); for (let j = 0; j <= rad; j++) { const k = i * (rad + 1) + j; P.setXYZ(k, q.x + N.getX(k) * r, q.y + N.getY(k) * r, q.z + N.getZ(k) * r); } }
  return g;
}
/* one lick of mane: root at 0, tip at y=1, curls toward -z */
export function blade(w = .16, bend = .5, twist = 0, seg = 6) {
  const P = [], I = [], uv = [];
  for (let i = 0; i <= seg; i++) { const t = i / seg, ww = w * Math.pow(1 - t, .75) * (.62 + 1.7 * t * (1 - t)) + .001, cx = twist * Math.sin(t * 2.6) * .22, cz = -bend * t * t + Math.sin(t * 3.1) * .08;
    for (const [a, b] of [[-1, 0], [0, .5], [1, 0], [0, -.5]]) { P.push(cx + a * ww, t, cz + b * ww); uv.push(.5, t); } }
  for (let i = 0; i < seg; i++) for (let j = 0; j < 4; j++) { const a = i * 4 + j, b = i * 4 + (j + 1) % 4, c = a + 4, d = b + 4; I.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(I); g.computeVertexNormals(); return g;
}
/* closed loft: sections [z, halfWidth, top, bottom] */
function loft(sec, rad = 22, pw = .82) {
  const P = [], uv = [], I = [], z0 = sec[0][0];
  const put = (s, e) => { for (let j = 0; j <= rad; j++) { const a = j / rad * TAU, ca = Math.cos(a), sa = Math.sin(a), mid = (s[2] + s[3]) / 2, hh = (s[2] - s[3]) / 2; P.push(Math.sign(sa) * Math.pow(Math.abs(sa), pw) * s[1] * e, mid + Math.sign(ca) * Math.pow(Math.abs(ca), pw) * hh * e, s[0]); uv.push((s[0] - z0) * .34, j / rad); } };
  const c = new THREE.CatmullRomCurve3(sec.map(s => new THREE.Vector3(s[1], s[2], s[0]))), c2 = new THREE.CatmullRomCurve3(sec.map(s => new THREE.Vector3(s[3], 0, s[0]))), n = (sec.length - 1) * 3, rows = [];
  for (let i = 0; i <= n; i++) { const a = c.getPoint(i / n), b = c2.getPoint(i / n); rows.push([a.z, a.x, a.y, b.x]); }
  put(rows[0], .02); for (const r of rows) put(r, 1); put(rows[n], .02);
  for (let i = 0; i < n + 2; i++) for (let j = 0; j < rad; j++) { const a = i * (rad + 1) + j, b = a + 1, d = a + rad + 1, e = d + 1; I.push(a, d, b, b, d, e); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(I); smoothNormals(g); return g;
}

/* ---------------- scenery geometry ---------------- */
const lerpC = (a, b, t) => a.clone().lerp(b, clamp(t, 0, 1));
function pineGeo(hi) {
  seed(77); const T = hi ? 7 : 5, K = hi ? 9 : 7, parts = [{ g: new THREE.CylinderGeometry(.05, .13, .42, 5).translate(0, .21, 0), c: 0x4a3424, sway: 0 }], dk = C(0x5c6b5a), lt = C(0xffffff);
  for (let t = 0; t < T; t++) { const f = t / (T - 1), y = mix(.2, .84, f), r = mix(1, .24, Math.pow(f, .85)), h = mix(.27, .18, f), P = [0, y + h, 0], I = [], off = R(0, 6);
    for (let k = 0; k < K * 2; k++) { const a = k / (K * 2) * TAU + off, rr = r * (k % 2 ? .56 : 1) * R(.86, 1.08); P.push(Math.cos(a) * rr, y - (k % 2 ? 0 : .055) * (1.3 - f), Math.sin(a) * rr); }
    for (let k = 0; k < K * 2; k++) I.push(0, 1 + (k + 1) % (K * 2), 1 + k); P.push(0, y + .035, 0); for (let k = 0; k < K * 2; k++) I.push(K * 2 + 1, 1 + k, 1 + (k + 1) % (K * 2));
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I); g.computeVertexNormals();
    const N = g.attributes.normal; for (let q = 1; q <= K * 2; q++) { const x = P[q * 3], z = P[q * 3 + 2], l = Math.hypot(x, z); N.setXYZ(q, x / l * .75, .66, z / l * .75); }
    parts.push({ g, c: (x, yy, z) => lerpC(dk, lt, Math.hypot(x, z) / r * .9 + f * .2 - .1), sway: (x, yy) => yy * yy }); }
  return merge(parts);
}
function crownGeo(hi) { /* unit height; a dark core of blobs dressed in leaf sprays */
  seed(41); const parts = [], dk = C(0x5a5a5a), lt = C(0xffffff);
  parts.push({ g: taper([[0, 0, 0], [.03, .2, .02], [-.02, .42, 0], [.02, .6, .03]], .05, .022, 4, 5), c: 0x4a3226 });
  for (const [a, b] of [[.2, .55], [-.22, .5], [.05, .58]]) parts.push({ g: taper([[0, .3, 0], [a * .5, .42, b * .16], [a, b, -a * .6]], .024, .009, 3, 4), c: 0x4a3226 });
  const blobs = [[0, .74, 0, .25], [.24, .62, .08, .18], [-.25, .6, -.04, .19], [.06, .58, -.25, .18], [-.05, .56, .26, .18], [.16, .83, -.08, .15], [-.15, .82, .09, .15]];
  for (const [x, y, z, r] of blobs) { const g = new THREE.IcosahedronGeometry(1, hi ? 1 : 1); displace(g, (a, b, c) => { const k = .9 + n3(a * 2.4 + x * 9, b * 2.4, c * 2.4 + z * 9) * .34; return [a * k, b * k * .82, c * k]; });
    parts.push({ g, m: M(x, y, z, r), c: (px, py, pz, nx, ny) => lerpC(dk, lt, (py - .46) * 1.3 + ny * .25).multiplyScalar(.78), sway: (px, py) => py * py * .8 });
    const L = hi ? 95 : 16, P = [], N = [], I = [], cl = [];
    for (let q = 0; q < L; q++) { const u = R(-.75, 1), a = R(0, TAU), w = Math.sqrt(1 - u * u), n = [Math.cos(a) * w, u, Math.sin(a) * w], d = r * R(.82, 1.3), c = [x + n[0] * d, y + n[1] * d * .82, z + n[2] * d], b = R(0, TAU), l = (hi ? .052 : .105) * R(.65, 1.35), tx = [Math.cos(b), R(-.8, .5), Math.sin(b)], ty = [-Math.sin(b) + n[0] * .5, R(-.2, .9), Math.cos(b) + n[2] * .5], k = P.length / 3;
      for (const [e, f] of [[-1, 0], [0, .55], [1, 0], [0, -.55]]) { P.push(c[0] + (tx[0] * e + ty[0] * f) * l, c[1] + (tx[1] * e + ty[1] * f) * l, c[2] + (tx[2] * e + ty[2] * f) * l); N.push(n[0] * .7, n[1] * .7 + .45, n[2] * .7); } I.push(k, k + 1, k + 2, k, k + 2, k + 3); }
    const g2 = new THREE.BufferGeometry(); g2.setAttribute("position", new THREE.Float32BufferAttribute(P, 3)); g2.setAttribute("normal", new THREE.Float32BufferAttribute(N, 3)); g2.setIndex(I);
    parts.push({ g: g2, c: (px, py, pz, nx, ny) => lerpC(dk, lt, (py - .36) * 1.2 + ny * .3 + R(-.15, .3)), sway: (px, py) => py * py * 1.3 }); }
  return merge(parts);
}
function bambooGeo(hi) { /* clump of culms; y is 0..1 of the height, x/z in metres */
  seed(19); const parts = [], n = hi ? 5 : 3;
  for (let k = 0; k < n; k++) { const a = R(0, TAU), d = k ? R(.7, 2.6) : 0, bx = Math.cos(a) * d, bz = Math.sin(a) * d, H = k ? R(.62, .98) : 1, lx = R(-1.6, 1.6), lz = R(-1.2, 1.2), pts = [];
    for (let i = 0; i <= 5; i++) { const t = i / 5; pts.push([bx + lx * t * t, t * H, bz + lz * t * t]); }
    const g = new THREE.CylinderGeometry(.13, .24, 1, 5, hi ? 14 : 7, true).translate(0, .5, 0), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const t = p.getY(i); p.setXYZ(i, p.getX(i) + bx + lx * t * t, t * H, p.getZ(i) + bz + lz * t * t); }
    parts.push({ g, c: (x, y) => lerpC(C(0xd8d68e), C(0x7f9a4e), Math.pow(Math.abs(Math.sin(y * 24)), 9)), sway: (x, y) => y * y * 2 });
    const L = hi ? 26 : 13; for (let i = 0; i < L; i++) { const t = R(.42, 1), an = R(0, TAU), len = R(1.5, 3.4) * (1.25 - t * .35), w = R(.2, .42), cx = bx + lx * t * t, cz = bz + lz * t * t, y = t * H, dx = Math.cos(an), dz = Math.sin(an), dr = R(.02, .06);
      const q = new THREE.BufferGeometry(); q.setAttribute("position", new THREE.Float32BufferAttribute([cx, y, cz, cx + dx * len * .45 - dz * w, y + .012, cz + dz * len * .45 + dx * w, cx + dx * len * .45 + dz * w, y + .012, cz + dz * len * .45 - dx * w, cx + dx * len, y - dr, cz + dz * len], 3));
      q.setAttribute("normal", new THREE.Float32BufferAttribute([dx * .3, .9, dz * .3, dx * .3, .9, dz * .3, dx * .3, .9, dz * .3, dx * .3, .9, dz * .3], 3)); q.setIndex([0, 1, 2, 1, 3, 2]);
      parts.push({ g: q, c: lerpC(C(0x8fd05a), C(0xe8ff9a), R()), sway: y * y * 2 + .4 }); } }
  return merge(parts);
}
function rockGeo(hi) { const g = new THREE.IcosahedronGeometry(1, hi ? 3 : 2); displace(g, (x, y, z) => { const c = Math.max(Math.abs(x) * .9, Math.abs(y), Math.abs(z) * .95), k = mix(1, .78 / c, .55) * (1 + n3(x * 2.1, y * 2.1, z * 2.1) * .34); return [x * k, y * k, z * k]; }); return merge([{ g, c: (x, y, z, nx, ny) => lerpC(C(0x6d6a66), C(0xffffff), ny * .5 + .5) }]); }
function karstGeo(hi) { /* limestone pillar with a wooded crown */
  const g = new THREE.CylinderGeometry(1, 1, 1, hi ? 22 : 13, hi ? 16 : 9, false).translate(0, .5, 0);
  displace(g, (x, y, z) => { const a = Math.atan2(z, x), l = Math.hypot(x, z), w = l < .01 ? 0 : (.5 + .34 * (1 - y) * (1 - y) + Math.sin(y * 7 + 1) * .05 + Math.sin(a * 3 + y * 4) * .07 + n3(Math.cos(a) * 2, y * 7, Math.sin(a) * 2) * .24) * (y > .97 ? .72 : 1); return [Math.cos(a) * w, y + (y > .97 ? .035 * (1 - w) : 0), Math.sin(a) * w]; });
  const parts = [{ g, c: (x, y, z, nx, ny) => { const b = Math.sin(y * 46 + n3(x * 3, y * 9, z * 3) * 4) * .5 + .5; const r = lerpC(C(0x6f6a60), C(0xcdc3ae), b); return lerpC(r, C(0x4c7a34), sm((ny - .28) * 3) + sm((n3(x * 5, y * 11, z * 5) - .28) * 5) * .8); } }];
  seed(5); for (let i = 0; i < (hi ? 11 : 6); i++) { const a = R(0, TAU), d = i ? R(.1, .42) : 0, r = R(.14, .24), b = new THREE.IcosahedronGeometry(1, 1); displace(b, (x, y, z) => { const k = 1 + n3(x * 2 + i, y * 2, z * 2) * .4; return [x * k, y * k, z * k]; });
    parts.push({ g: b, m: M(Math.cos(a) * d, 1.005 + R(0, .02), Math.sin(a) * d, r, r * .26, r), c: (x, y, z, nx, ny) => lerpC(C(0x20401c), C(0x74a548), ny * .5 + .5) }); }
  return merge(parts);
}
function spireGeo(hi) { const g = new THREE.ConeGeometry(1, 1, hi ? 12 : 8, hi ? 12 : 7).translate(0, .5, 0); displace(g, (x, y, z) => { const k = 1 + n3(x * 3, y * 6, z * 3) * .75 + Math.sin(Math.atan2(z, x) * 3) * .15; return [x * k + Math.sin(y * 4) * .06, y, z * k]; }); return merge([{ g, c: (x, y, z, nx, ny) => lerpC(lerpC(C(0x23262e), C(0x5a606c), n3(x * 4, y * 9, z * 4) + .5), C(0xe6eef8), sm((ny - .22 + y * .3) * 3)) }]); }
/* curved hip roof: half-width 1, rises to y=1, corners flick up */
function roofGeo(ridge = 0) { const P = [], I = [], n = 8, m = 5;
  for (let s = 0; s < 4; s++) { const b = P.length / 3, ca = [1, 0, -1, 0][s], sa = [0, 1, 0, -1][s];
    for (let i = 0; i <= m; i++) for (let j = 0; j <= n; j++) { const t = i / m, u = j / n * 2 - 1, y = Math.pow(1 - t, 1.75) + .2 * Math.pow(Math.abs(u), 3) * Math.pow(t, 3); let o = t, q = u * t; if (ridge) { if (s % 2) { q = u * mix(ridge, 1, t); } else o = mix(ridge, 1, t); } P.push(ca * o - sa * q, y, sa * o + ca * q); }
    for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) { const a = b + i * (n + 1) + j; I.push(a, a + 1, a + n + 1, a + 1, a + n + 2, a + n + 1); } }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3)); g.setIndex(I); g.computeVertexNormals(); return g; }
function roofC(x, y, z, nx, ny) { const r = Math.abs(nx) > Math.abs(nz_(nx, ny)) ? z : x; return lerpC(C(0x16302c), C(0x3f7a6c), Math.sin(r * 9) * .3 + .4 + y * .02); }
const nz_ = (a, b) => Math.sqrt(Math.max(0, 1 - a * a - b * b));
function towerGeo() { /* five-storey pagoda, metres */
  const p = []; let y = 0; const red = 0x8c1f16, box = (w, h, d, x, yy, z, c, glow) => p.push({ g: new THREE.BoxGeometry(w, h, d), m: M(x, yy, z), c, glow });
  box(15, 1.6, 15, 0, .3, 0, 0x7d7a74); y = 1.1;
  for (let t = 0; t < 5; t++) { const w = 9.4 - t * 1.35, h = 4 - t * .22; box(w * .86, h, w * .86, 0, y + h / 2, 0, 0xc9b590);
    for (const a of [-1, 1]) for (const b of [-1, 1]) box(.55, h, .55, a * w * .45, y + h / 2, b * w * .45, red);
    for (let s = 0; s < 4; s++) for (const o of [-.24, 0, .24]) { const a = s * Math.PI / 2; p.push({ g: new THREE.PlaneGeometry(w * .17, h * .5), m: M(Math.sin(a) * w * .436 + Math.cos(a) * o * w, y + h * .5, Math.cos(a) * w * .436 - Math.sin(a) * o * w, 1, 1, 1, 0, a, 0), c: 0xffa648, glow: 1 }); }
    box(w, .35, w, 0, y + h * .93, 0, red);
    p.push({ g: roofGeo(), m: M(0, y + h - .35, 0, w * .92, 3 - t * .2, w * .92), c: roofC });
    for (const a of [-1, 1]) for (const b of [-1, 1]) p.push({ g: new THREE.SphereGeometry(.34, 6, 5), m: M(a * w * .88, y + h - .55, b * w * .88, 1, 1.3, 1), c: 0xff7a28, glow: 1.4 });
    y += h + .95; }
  p.push({ g: new THREE.ConeGeometry(.4, 5, 8), m: M(0, y + 2.6, 0), c: 0xffcf6a, glow: .15 }); for (let i = 0; i < 4; i++) p.push({ g: new THREE.TorusGeometry(.75 - i * .13, .1, 5, 10), m: M(0, y + 1.1 + i * .7, 0, 1, 1, 1, Math.PI / 2), c: 0xffcf6a, glow: .15 });
  return merge(p);
}
function houseGeo() { const p = [], box = (w, h, d, x, y, z, c, glow) => p.push({ g: new THREE.BoxGeometry(w, h, d), m: M(x, y, z), c, glow });
  box(12, 1.4, 9, 0, .2, 0, 0x6f6c66); box(9.6, 3.6, 6.6, 0, 2.6, 0, 0xbfae8c); for (const a of [-1, -.34, .34, 1]) for (const b of [-1, 1]) box(.42, 3.7, .42, a * 4.85, 2.6, b * 3.4, 0x6e2016);
  for (const b of [-1, 1]) for (const a of [-.67, 0, .67]) p.push({ g: new THREE.PlaneGeometry(2.1, 2), m: M(a * 4.8, 2.6, b * 3.36, 1, 1, 1, 0, b < 0 ? Math.PI : 0, 0), c: 0xffa648, glow: 1 }); for (const b of [-1, 1]) p.push({ g: new THREE.PlaneGeometry(3, 1.8), m: M(b * 4.86, 2.6, 0, 1, 1, 1, 0, b * Math.PI / 2, 0), c: 0xffa648, glow: .9 });
  p.push({ g: roofGeo(.5), m: M(0, 4.1, 0, 7.4, 3.2, 5.4), c: roofC }); for (const a of [-1, 1]) p.push({ g: new THREE.SphereGeometry(.42, 6, 5), m: M(a * 5.6, 3.3, -4.4, 1, 1.25, 1), c: 0xff6a22, glow: 1.4 }); return merge(p); }
function lanternGeo() { /* paper lantern: ribbed barrel, caps, tassel */
  const pr = []; for (let i = 0; i <= 8; i++) { const t = i / 8; pr.push(new THREE.Vector2(.42 + Math.sin(t * Math.PI) * .42 + (i % 2 ? .035 : 0), t * 1.35 - .67)); }
  const g = new THREE.LatheGeometry(pr, 10), hot = C(0xffd98a), ed = C(0xe0521c);
  return merge([{ g, c: (x, y) => lerpC(ed, hot, 1 - Math.pow(Math.abs(y + .12) / .72, 1.5)), glow: (x, y) => 1.9 - Math.abs(y) * 1.4, sway: 0 },
  { g: new THREE.CylinderGeometry(.3, .44, .16, 8).translate(0, .75, 0), c: 0x5a1a10 }, { g: new THREE.CylinderGeometry(.44, .3, .16, 8).translate(0, -.75, 0), c: 0x5a1a10 }, { g: new THREE.CylinderGeometry(.05, .1, .9, 4).translate(0, -1.25, 0), c: 0xff9a30, glow: .5 }]);
}
function volcanoGeo(hi) { const g = new THREE.CylinderGeometry(.16, 1, 1, hi ? 40 : 22, hi ? 16 : 9, true).translate(0, .5, 0), gully = a => Math.sin(a * 5 + 1) * .5 + Math.sin(a * 11) * .3 + Math.sin(a * 17 + 2) * .2;
  displace(g, (x, y, z) => { const a = Math.atan2(z, x), t = 1 - y, r = (.13 + .87 * Math.pow(t, 1.55)) * (1 + gully(a) * .1 * (1 - Math.abs(t - .5)) + n3(Math.cos(a) * 3, y * 5, Math.sin(a) * 3) * .1); return [Math.cos(a) * r, y * (y > .95 ? 1 + Math.sin(a * 4) * .02 : 1), Math.sin(a) * r]; });
  const flow = (x, y, z) => { const a = Math.atan2(z, x) + Math.sin(y * 9) * .1, k = Math.sin(a * 3 + 1.2) * .6 + Math.sin(a * 7 + y * 3) * .4; return sm((k - .72 + y * .22) * 5) * sm((y - .1) * 3); };
  return merge([{ g, c: (x, y, z, nx, ny) => { const f = flow(x, y, z); return lerpC(lerpC(C(0x130d0c), C(0x43302a), n3(x * 7, y * 12, z * 7) * .7 + .4), C(0xff6418), f); }, glow: (x, y, z) => flow(x, y, z) * 2.4 + sm((y - .9) * 9) * .8 }, { g: new THREE.CircleGeometry(.15, 14).rotateX(-Math.PI / 2).translate(0, .94, 0), c: 0xffa030, glow: 3 }]);
}
function isleGeo(hi) { /* floating island: grass at y≈0, root hanging to -1.35 */
  const g = new THREE.CylinderGeometry(1, 1, 1, hi ? 26 : 15, hi ? 12 : 7).translate(0, -.5, 0);
  displace(g, (x, y, z) => { const a = Math.atan2(z, x), l = Math.hypot(x, z), t = -y, w = l < .01 ? 0 : (1 - Math.pow(t, .7) * .93) * (1 + Math.sin(a * 3 + 1) * .12 + Math.sin(a * 5) * .07) + (t > .03 && t < .97 ? n3(Math.cos(a) * 2, y * 5, Math.sin(a) * 2) * .24 : 0); return [Math.cos(a) * w, l < .01 && t < .1 ? .07 : -Math.pow(t, 1.25) * 1.35 - (t > .95 ? 0 : n3(a, y * 3, 1) * .05 * t), Math.sin(a) * w]; });
  const parts = [{ g, c: (x, y, z, nx, ny) => { const r = lerpC(C(0x5b4668), C(0xbd9a92), n3(x * 3, y * 9, z * 3) * .8 + .5 + y * .25); return lerpC(r, C(0x5fbf72), sm((ny - .35) * 4) * sm((y + .22) * 9)); } }]; seed(23);
  for (let i = 0; i < 9; i++) { const a = i / 9 * TAU + R(0, .5), r = .88 + Math.sin(a * 3 + 1) * .1, h = R(.12, .3); parts.push({ g: new THREE.ConeGeometry(.05, h, 4).rotateX(Math.PI), m: M(Math.cos(a) * r, -h * .42, Math.sin(a) * r), c: 0x3f8c58 }); }
  for (let i = 0; i < 6; i++) { const a = R(0, TAU), d = R(.15, .55), h = R(.18, .42); parts.push({ g: new THREE.ConeGeometry(.06, h, 5), m: M(Math.cos(a) * d, -.62 - d * -.3, Math.sin(a) * d, 1, 1, 1, Math.PI + R(-.4, .4), 0, R(-.4, .4)), c: i % 2 ? 0x9f7bff : 0x6fe3ff, glow: 1.3 }); }
  for (let i = 0; i < 3; i++) { const a = R(0, TAU), d = R(.3, .7), h = R(.16, .34); parts.push({ g: new THREE.ConeGeometry(.045, h, 5), m: M(Math.cos(a) * d, h * .4, Math.sin(a) * d, 1, 1, 1, R(-.25, .25), 0, R(-.25, .25)), c: 0xc79bff, glow: 1.2 }); }
  return merge(parts);
}
/* one lit material for every prop: glow = self-lit by night, sway = wind */
export function propMaterial(extra = {}) {
  const m = new THREE.MeshStandardMaterial(Object.assign({ vertexColors: true, roughness: .9, side: THREE.FrontSide }, extra));
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, { uT: U.time, uNt: U.night, uN: U.noise, uNr: U.nrm, uSd: U.sunDir, uSc: U.sunC, uFl: U.flash });
    s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>
      attribute float aGlow,aSway;varying float vGlow,vSw;varying vec3 vWq,vNq;uniform float uT;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
      vGlow=aGlow;vSw=aSway;
      #ifdef USE_INSTANCING
        vec3 io=instanceMatrix[3].xyz; vec2 isc=vec2(length(instanceMatrix[0].xyz),length(instanceMatrix[1].xyz));
        
        #ifdef LITE
        float gust=0.;
        #else
        float gust=sin(uT*1.5+io.x*.05+io.z*.04)*.6+sin(uT*3.7+io.x*.3+position.y*3.)*.25;
        #endif
        transformed.xz+=vec2(gust,gust*.5)*aSway*.035*isc.y/max(isc.x,.01)*.5;
        vWq=(instanceMatrix*vec4(transformed,1.)).xyz; vNq=normalize(mat3(instanceMatrix)*(objectNormal/vec3(isc.x*isc.x,isc.y*isc.y,isc.x*isc.x)));
      #else
        vWq=(modelMatrix*vec4(transformed,1.)).xyz; vNq=normalize(mat3(modelMatrix)*objectNormal);
      #endif`);
    s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>
      varying float vGlow,vSw;varying vec3 vWq,vNq;uniform float uNt,uFl;uniform sampler2D uN,uNr;uniform vec3 uSd,uSc;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
      vec3 aq=abs(vNq); vec2 pu=aq.y>max(aq.x,aq.z)?vWq.xz:(aq.x>aq.z?vWq.zy:vWq.xy); vec4 pn=texture2D(uN,pu*.19),pn2=texture2D(uN,pu*.032);
      float solid=1.-min(vGlow,1.); diffuseColor.rgb*=mix(1.,(.52+pn.g*.6+pn2.r*.38),solid);`)
      .replace("#include <normal_fragment_maps>", `
      #ifdef LITE
        vec2 pd=vec2(0.);
      #else
        vec2 pd=(texture2D(uNr,pu*.21).xy*2.-1.)*solid;
      #endif
      vec3 pv=normalize(vNq+vec3(pd.x,pd.y,pd.x*pd.y)*.55); normal=normalize((viewMatrix*vec4(pv,0.)).xyz);
      #ifdef DOUBLE_SIDED
        normal*=faceDirection;
      #endif`)
      .replace("#include <emissivemap_fragment>", `totalEmissiveRadiance+=diffuseColor.rgb*vGlow*mix(.35,1.9,uNt);
      vec3 pvw=normalize(vWq-cameraPosition); totalEmissiveRadiance+=diffuseColor.rgb*uSc*pow(max(dot(pvw,uSd),0.),4.)*min(vSw,1.)*.55+diffuseColor.rgb*vec3(.5,.62,1.)*uFl*.4;`);
  };
  return m;
}
/* quads that always face the flight direction: glows, smoke, waterfalls */
function cardMat(kind) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: true, blending: kind === "smoke" ? THREE.NormalBlending : THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { ...fogUniforms(), uN: U.noise, uT: U.time, hor: U.hor },
    vertexShader: `varying vec2 vU;varying vec3 vC;varying float vS;
      #include <common>
      #include <fog_pars_vertex>
      void main(){vU=uv;vS=instanceMatrix[3].x*.013+instanceMatrix[3].z*.007;vC=instanceColor;vec4 mvPosition=viewMatrix*instanceMatrix*vec4(position,1.);gl_Position=projectionMatrix*mvPosition;
      #include <fog_vertex>
      }`,
    fragmentShader: `varying vec2 vU;varying vec3 vC;varying float vS;uniform sampler2D uN;uniform float uT;uniform vec3 hor;
      #include <common>
      #include <fog_pars_fragment>
      void main(){ vec2 u0=clamp(vU,0.,1.),p=u0*2.-1.; vec3 c=vC; float a;
      ${kind === "halo" ? "float r=length(p); a=pow(max(1.-r,0.),2.6)*(.85+.15*sin(uT*3.+vS*40.));"
        : kind === "smoke" ? `float w=mix(.16,.85,pow(u0.y,.8)); float n=texture2D(uN,vec2(u0.x*.55+vS+(u0.y)*.18,u0.y*.8-uT*.018+vS)).r,n2=texture2D(uN,vec2(u0.x*1.6+vS,u0.y*2.1-uT*.045)).g; float lean=(u0.y*u0.y)*.35; float x=(p.x-lean+(n-.5)*.7*u0.y)/w; a=smoothstep(1.,.15,abs(x))*smoothstep(0.,.06,u0.y)*smoothstep(1.,.45,u0.y)*smoothstep(.22,.62,n*.65+n2*.45); c=mix(vec3(.05,.022,.02),hor*.75,n2*.5+max(x,0.)*.2)+vec3(1.8,.42,.06)*pow(1.-u0.y,7.)*n2*2.;a*=.92;`
        : `float n=texture2D(uN,vec2(u0.x*.7+vS,u0.y*.35+uT*.22)).r*texture2D(uN,vec2(u0.x*1.9,u0.y*.8+uT*.4)).g; a=smoothstep(1.,.5,abs(p.x))*(.18+n*1.5)*smoothstep(0.,.35,u0.y)*smoothstep(1.,.97,u0.y);`}
        gl_FragColor=vec4(c,a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        ${kind === "smoke" ? "#include <fog_fragment>" : "#ifdef USE_FOG\n gl_FragColor.a*=1.-smoothstep(fogNear,fogFar,vFogDepth);\n#endif"}
      }` });
}
export function propDefs(hi) {
  const std = propMaterial(), leafy = propMaterial({ side: THREE.DoubleSide, roughness: .8 }), roofy = propMaterial({ side: THREE.DoubleSide, roughness: .62 }), quad = new THREE.PlaneGeometry(1, 1);
  return {
    pine: { geo: pineGeo(hi), mat: leafy, cap: hi ? 420 : 800, shadow: true, far: pineGeo(false) }, crown: { geo: crownGeo(hi), mat: leafy, cap: hi ? 260 : 380, shadow: true, far: crownGeo(false) }, bamboo: { geo: bambooGeo(hi), mat: leafy, cap: hi ? 320 : 800, shadow: true, far: bambooGeo(false) },
    rock: { geo: rockGeo(hi), mat: std, cap: hi ? 160 : 300, shadow: true, far: rockGeo(false) }, karst: { geo: karstGeo(hi), mat: std, cap: 90, shadow: false }, spire: { geo: spireGeo(hi), mat: std, cap: 160 },
    tower: { geo: towerGeo(), mat: roofy, cap: 24, shadow: true }, house: { geo: houseGeo(), mat: roofy, cap: 90, shadow: true }, lantern: { geo: lanternGeo(), mat: std, cap: 640 },
    volcano: { geo: volcanoGeo(hi), mat: roofy, cap: 40 }, isle: { geo: isleGeo(hi), mat: std, cap: 160, shadow: true },
    halo: { geo: quad, mat: cardMat("halo"), cap: 700, order: 3 }, smoke: { geo: quad.clone().translate(0, .5, 0), mat: cardMat("smoke"), cap: 40, order: 1 }, fall: { geo: quad.clone().translate(0, -.5, 0), mat: cardMat("fall"), cap: 120, order: 2 }
  };
}

/* ---------------- soft clouds ---------------- */
export function cloudTextures() {
  const out = [], N = 192, H = [lattice(3), lattice(17), lattice(71)];
  for (const h of H) { const c = document.createElement("canvas"); c.width = c.height = N; const g = c.getContext("2d"), im = g.createImageData(N, N), den = new Float32Array(N * N), k = out.length;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const u = x / N, v = y / N; let n = 0, w = .5; for (let o = 0, p = 4; o < 5; o++, p *= 2) { n += tileNoise(h, u, v, p) * w; w *= .55; }
      let b = 0; for (const [bx, by, br] of [[.5, .52, .36], [.3 + k * .04, .58, .24], [.7 - k * .05, .57, .26], [.45 + k * .07, .4, .2]]) b = Math.max(b, 1 - Math.hypot((u - bx), (v - by) * 1.25) / br); den[y * N + x] = sm((b * 1.05 + (n - .5) * 1.5 - .12) * 1.7) * sm((.78 - v) * 6); }
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const i = y * N + x, a = den[i]; let sh = 0; for (let s = 1; s <= 6; s++) sh += den[Math.max(0, y - s * 5) * N + x]; const l = 255 * clamp(1.04 - sh * .085, .5, 1); im.data[i * 4] = l; im.data[i * 4 + 1] = l; im.data[i * 4 + 2] = Math.min(255, l * 1.04 + 4); im.data[i * 4 + 3] = a * 255; }
    g.putImageData(im, 0, 0); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; out.push(t); }
  return out;
}

/* ---------------- dragon hide ---------------- */
export function hideTextures(size) { /* u runs head → tail, v=0 spine, v=.5 belly */
  const mk = () => { const c = document.createElement("canvas"); c.width = c.height = size; return c; }, cc = mk(), hc = mk(), g = cc.getContext("2d"), b = hc.getContext("2d"), S = size;
  g.fillStyle = "#0b3b2c"; g.fillRect(0, 0, S, S); b.fillStyle = "#101010"; b.fillRect(0, 0, S, S);
  const cols = 10, rows = 20, cw = S / cols, rh = S / rows, H = lattice(91);
  const scale = (ctx, x, y, w, h) => { ctx.beginPath(); ctx.moveTo(x, y - h); ctx.bezierCurveTo(x + w * .75, y - h * 1.02, x + w * 1.18, y - h * .42, x + w * 1.42, y); ctx.bezierCurveTo(x + w * 1.18, y + h * .42, x + w * .75, y + h * 1.02, x, y + h); ctx.closePath(); };
  for (let i = cols; i >= -2; i--) for (let j = 0; j < rows; j++) { const v = (j + .5) / rows, bel = Math.abs(v - .5); if (bel < .13) continue; const off = (j % 2) * .5, x = (i + off) * cw, y = (j + .5) * rh, ii = (i + cols) % cols, r = H(ii, j), dor = Math.cos(v * TAU) * .5 + .5;
    const base = [mix(30, 6, dor) + r * 16, mix(196, 142, dor) + r * 46, mix(136, 104, dor) + r * 30], q = g.createLinearGradient(x, 0, x + cw * 1.42, 0);
    q.addColorStop(0, `rgb(${base.map(z => z * .22 | 0)})`); q.addColorStop(.45, `rgb(${base.map(z => z * .82 | 0)})`); q.addColorStop(.82, `rgb(${base[0] * 1.6 + 18 | 0},${base[1] * 1.32 | 0},${base[2] * 1.2 | 0})`); q.addColorStop(1, "rgb(236,196,104)");
    scale(g, x, y, cw, rh * .86); g.fillStyle = q; g.fill(); g.lineWidth = S / 256; g.strokeStyle = "rgba(4,24,18,.9)"; g.stroke();
    scale(g, x + cw * .02, y, cw * .95, rh * .74); g.lineWidth = S / 300; g.strokeStyle = "rgba(255,222,130,.55)"; g.stroke();
    const hq = b.createLinearGradient(x, 0, x + cw * 1.42, 0); hq.addColorStop(0, "#202020"); hq.addColorStop(.85, "#d8d8d8"); hq.addColorStop(1, "#b0b0b0"); scale(b, x, y, cw, rh * .86); b.fillStyle = hq; b.fill(); b.lineWidth = S / 170; b.strokeStyle = "#141414"; b.stroke();
    b.beginPath(); b.moveTo(x + cw * .3, y); b.lineTo(x + cw * 1.3, y); b.lineWidth = S / 150; b.strokeStyle = "rgba(255,255,255,.5)"; b.stroke(); }
  /* belly plates */
  const y0 = S * .365, yh = S * .27, np = 7; for (let k = np; k >= -1; k--) { const x = k * S / np, w = S / np, q = g.createLinearGradient(x, 0, x + w * 1.15, 0); q.addColorStop(0, "#8a6a34"); q.addColorStop(.5, "#e6c98c"); q.addColorStop(1, "#fff0c4"); g.fillStyle = q; g.beginPath(); g.roundRect(x, y0, w * 1.12, yh, w * .4); g.fill(); g.lineWidth = S / 200; g.strokeStyle = "rgba(90,56,20,.85)"; g.stroke();
    const h = b.createLinearGradient(x, 0, x + w * 1.15, 0); h.addColorStop(0, "#303030"); h.addColorStop(1, "#d0d0d0"); b.fillStyle = h; b.beginPath(); b.roundRect(x, y0, w * 1.12, yh, w * .4); b.fill(); b.strokeStyle = "#181818"; b.lineWidth = S / 170; b.stroke(); }
  const src = b.getImageData(0, 0, S, S).data, im = b.createImageData(S, S), at = (x, y) => src[(((y + S) % S) * S + (x + S) % S) * 4] / 255, K = S / 256 * 1.5;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const dx = (at(x + 1, y) - at(x - 1, y)) * K, dy = (at(x, y + 1) - at(x, y - 1)) * K, l = Math.hypot(dx, dy, 1), i = (y * S + x) * 4; im.data[i] = (-dx / l * .5 + .5) * 255; im.data[i + 1] = (dy / l * .5 + .5) * 255; im.data[i + 2] = (1 / l * .5 + .5) * 255; im.data[i + 3] = 255; }
  b.putImageData(im, 0, 0);
  const tx = (c, srgb) => { const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
  return { map: tx(cc, true), nrm: tx(hc, false) };
}
/* rim light + ki pulses running down the scales while boosting */
export function dragonGlow(m, amt = 1) {
  m.onBeforeCompile = s => { Object.assign(s.uniforms, { uT: U.time, uB: U.boost, uRim: U.rim, uNt: U.night });
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uT,uB,uNt;uniform vec3 uRim;")
      .replace("#include <emissivemap_fragment>", `float frn=pow(1.-saturate(dot(normal,normalize(vViewPosition))),2.6); totalEmissiveRadiance+=uRim*frn*${(.42 * amt).toFixed(2)}*(.35+diffuseColor.g);
      #ifdef USE_MAP
        float gold=smoothstep(.42,.8,diffuseColor.r); float pl=pow(.5+.5*sin(vMapUv.x*1.9+uT*13.),6.); totalEmissiveRadiance+=vec3(1.,.42,.1)*(gold*(.25+pl*2.4)+pl*.18)*uB+vec3(.3,1.,.65)*gold*.10*uNt;
      #endif`); };
  return m;
}
export function headParts() { /* head space: +z forward, +y up, +x right */
  const skull = [[-1.55, .78, .72, -.62], [-.7, 1.08, .98, -.66], [.15, 1.14, .98, -.5], [.8, .92, .78, -.36], [1.4, .66, .46, -.3], [2.1, .56, .36, -.28], [2.65, .62, .46, -.3], [3.05, .42, .3, -.26]], jaw = [[-.5, .82, -.3, -.78], [.4, .78, -.34, -.86], [1.2, .56, -.36, -.8], [2.1, .46, -.34, -.7], [2.6, .3, -.36, -.6]];
  const hide = [{ g: loft(skull), c: 0xffffff }, { g: loft(jaw, 16), m: M(0, -.04, .02, 1, 1, 1, .17), c: 0xfff0d0 }], bone = [], dark = [], mane = [], sph = () => new THREE.SphereGeometry(1, 14, 10);
  hide.push({ g: sph(), m: M(0, .5, 2.3, .16, .1, .5), c: 0xd8ffe0 });
  for (const s of [-1, 1]) {
    hide.push({ g: sph(), m: M(s * .66, .74, .62, .4, .24, .72, .12, s * .18, s * .3), c: 0xc8ffd8 }, { g: sph(), m: M(s * .4, .34, 2.72, .24, .2, .3), c: 0xd8ffe0 }, { g: sph(), m: M(s * .86, -.12, .1, .4, .46, .7), c: 0xe0ffe8 });
    dark.push({ g: sph(), m: M(s * .46, .4, 2.94, .09, .07, .1) }, { g: sph(), m: M(s * .97, .44, .92, .05, .16, .09) });
    const an = [[s * .46, .8, -.3], [s * .8, 1.75, -.75], [s * 1.35, 2.55, -1.5], [s * 1.5, 3.35, -2.6], [s * 1.25, 3.95, -3.5]];
    bone.push({ g: taper(an, .2, .035, 18, 7) }); for (const [a, b, c, r] of [[[s * .8, 1.7, -.72], [s * 1.2, 2.05, -.35], [s * 1.35, 2.55, .1], .1], [[s * 1.28, 2.45, -1.4], [s * 1.85, 2.75, -1.3], [s * 2.3, 3.3, -1.15], .1], [[s * 1.5, 3.2, -2.4], [s * 2, 3.6, -2.6], [s * 2.3, 4.15, -2.7], .075], [[s * 1.02, 2.1, -1.05], [s * .75, 2.7, -1.2], [s * .7, 3.2, -1.5], .075]]) bone.push({ g: taper([a, b, c], r, .02, 6, 5) });
    for (let i = 0; i < 6; i++) bone.push({ g: new THREE.ConeGeometry(.055, i === 0 ? .42 : .22, 5).rotateX(Math.PI), m: M(s * (.36 - (i ? 0 : .06) + (i > 3 ? .06 : 0)), i === 0 ? -.42 : -.36, 2.85 - i * .3) }); for (let i = 0; i < 4; i++) bone.push({ g: new THREE.ConeGeometry(.05, .24, 5), m: M(s * .32, -.42 - i * -.03 - .1, 2.45 - i * .36) });
    for (const [y, z, l, r] of [[-.1, -.35, 1.1, 1.75], [-.42, .1, .8, 2.05], [.3, -.75, 1, 1.45]]) bone.push({ g: new THREE.ConeGeometry(.12, l, 6).translate(0, l / 2, 0), m: M(s * .95, y, z, 1, 1, 1, -.55, 0, -s * r) });
    for (let i = 0; i < 7; i++) mane.push({ g: blade(.2, .55, s * .8), m: M(s * (.72 + i * .035), .55 - i * .2, -.75 - (i % 2) * .22, 1.25, 1.9 - Math.abs(i - 2.5) * .16, 1.25, -1.05, 0, -s * (.55 + i * .22)) });
    mane.push({ g: blade(.34, .3, s), m: M(s * .95, .5, -.35, 1, 1.5, .5, -.65, 0, -s * 1.15) }, { g: blade(.13, .5, s), m: M(s * .7, .92, .3, 1, .85, 1, -.95, 0, -s * .35) });
  }
  for (let i = 0; i < 7; i++) mane.push({ g: blade(.13, .6, i % 2 ? 1 : -1), m: M((i - 3) * .12, -.78, 1.95 - Math.abs(i - 3) * .16, 1, 1.25 - Math.abs(i - 3) * .14, 1, Math.PI - .35, 0, (i - 3) * .09) });
  for (let i = 0; i < 5; i++) mane.push({ g: blade(.2, .6, (i % 2 ? 1 : -1) * .8), m: M((i - 2) * .26, .88, -.5 - i % 2 * .25, 1.2, 1.7, 1.2, -.95, 0, -(i - 2) * .2) });
  const root = C(0xa3120c), mid = C(0xff4a14), tip = C(0xffc75a), hair = p => { const inv = p.m.clone().invert(), v = new THREE.Vector3(); return { ...p, c: (x, y, z) => { const t = v.set(x, y, z).applyMatrix4(inv).y; return t < .5 ? lerpC(root, mid, t * 2) : lerpC(mid, tip, t * 2 - 1); }, glow: 0 }; };
  return { hide: merge(hide), bone: merge(bone.map(p => ({ ...p, c: (x, y, z) => lerpC(C(0x9a7344), C(0xfff3d2), (y - .4) * .5 + .25) }))), dark: merge(dark), mane: merge(mane.map(hair)) };
}
export function maneTuft(n = 5) { seed(63 + n); const p = [], root = C(0x7d0a0a), mid = C(0xff3a10), tip = C(0xffd062); for (let i = 0; i < n; i++) { const o = i - (n - 1) / 2, l = (1 - Math.abs(o) * .16) * (n > 1 ? R(.72, 1.12) : 1); p.push({ g: blade(n > 1 ? .15 : .17, .78, o * .6 + R(-.4, .4), 7).scale(1, l, 1).rotateX(R(-.12, .16)).rotateZ(-o * .2 + R(-.06, .06)).translate(o * .09, 0, R(-.25, .12)), c: (x, y) => y < .45 ? lerpC(root, mid, y * 2.2) : lerpC(mid, tip, (y - .45) * 1.7) }); } return merge(p); }
export function legGeos() {
  const thigh = merge([{ g: taper([[0, .1, 0], [0, -.4, .1], [0, -.95, .04], [0, -1.5, 0]], .46, .2, 8, 9) }]), low = [{ g: taper([[0, .06, 0], [0, -.4, -.04], [0, -.95, .04]], .21, .15, 6, 8) }], claws = [];
  for (let c = -1.5; c <= 1.5; c++) { low.push({ g: taper([[0, -.88, 0], [c * .16, -1.02, .22], [c * .27, -1.14, .46]], .12, .08, 4, 6) }); claws.push({ g: taper([[c * .27, -1.12, .44], [c * .31, -1.16, .66], [c * .32, -1.36, .8]], .075, .01, 4, 5), c: 0xf6e6bc }); }
  low.push({ g: taper([[0, -.9, -.04], [0, -1.04, -.3]], .1, .06, 3, 6) }); claws.push({ g: taper([[0, -1.03, -.28], [0, -1.2, -.46]], .06, .01, 3, 5), c: 0xf6e6bc });
  return { thigh, low: merge(low), claws: merge(claws) };
}

/* ---------------- rings, gates, hazards ---------------- */
export function ringOrnament() { /* gold filigree around the glowing hoop */
  const p = [], gold = 0xffffff; p.push({ g: new THREE.TorusGeometry(1.1, .022, 6, 64), c: gold }, { g: new THREE.TorusGeometry(1.0, .03, 4, 64).translate(0, 0, .06), c: gold }, { g: new THREE.TorusGeometry(1.0, .03, 4, 64).translate(0, 0, -.06), c: gold });
  for (let i = 0; i < 16; i++) { const a = i / 16 * TAU, big = i % 4 === 0; p.push({ g: blade(big ? .3 : .24, 0, 0, 4), m: M(Math.cos(a) * 1.07, Math.sin(a) * 1.07, 0, big ? .34 : .2, big ? .34 : .15, big ? .3 : .2, 0, 0, a - Math.PI / 2), c: gold }); if (!(i % 2)) p.push({ g: new THREE.OctahedronGeometry(big ? .062 : .04), m: M(Math.cos(a) * .985, Math.sin(a) * .985, 0, 1, 1, 1.8), c: gold }); }
  for (let i = 0; i < 4; i++) for (const s of [-1, 1]) { const a = i / 4 * TAU + Math.PI / 4, q = []; for (let k = 0; k <= 8; k++) { const t = k / 8, r = 1.12 + .12 * Math.sin(t * 2.6), b = a + s * (.05 + t * .2) - s * Math.max(0, t - .6) * .28; q.push([Math.cos(b) * r, Math.sin(b) * r, 0]); } p.push({ g: taper(q, .026, .01, 10, 5), c: gold }); }
  return merge(p);
}
export function portalMat() { return new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { uN: U.noise, uT: U.time, col: { value: new THREE.Color() }, act: { value: 0 }, hit: { value: 0 } },
  vertexShader: `varying vec2 p;void main(){p=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader: `varying vec2 p;uniform sampler2D uN;uniform float uT,act,hit;uniform vec3 col;void main(){float r=length(p),a=atan(p.y,p.x)/6.28318;
    float n=texture2D(uN,vec2(a*2.+uT*.05,r*.55-uT*.22)).r*texture2D(uN,vec2(a*3.-uT*.08,r*.9-uT*.35)).g; float rim=smoothstep(.45,1.,r);
    float v=(pow(rim,2.2)*(.12+n*1.35)+pow(max(r,0.),14.)*.35)*act; float w=1.-abs(r-hit*1.05)/.16; v+=max(w,0.)*step(.001,hit)*(1.-hit)*1.6; v*=smoothstep(1.,.97,r);
    gl_FragColor=vec4(col*v*1.5+vec3(1.)*pow(v,3.)*.35,1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }` }); }
export function veilMat() { const m = portalMat(); m.uniforms.w = { value: 0 }; m.fragmentShader = `varying vec2 p;uniform sampler2D uN;uniform float uT,act;uniform vec3 col;void main(){vec2 q=p; float n=texture2D(uN,q*.011+vec2(uT*.02,-uT*.05)).r,m=texture2D(uN,q*.03+vec2(-uT*.03,uT*.04)+n*.12).g;
    float e=smoothstep(36.,14.,abs(p.x)); float edge=(1.-e)*.8+.2; float v=smoothstep(.36,.8,n*.6+m*.5)*.5*edge+pow(max(1.-abs(m-.5)*2.,0.),14.)*.45; v*=smoothstep(-32.,-6.,p.y)*act; gl_FragColor=vec4(col*v,1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`; return m; }
export function toriiGeo() {
  const red = [], blk = [], gold = [], cyl = (a, b, h, s = 16) => new THREE.CylinderGeometry(a, b, h, s, 1);
  const bow = (w, h, d, y, lift) => { const g = new THREE.BoxGeometry(w, h, d, 28, 1, 1), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), t = Math.abs(x) / (w / 2); p.setY(i, p.getY(i) * (1 + t * t * .35) + y + Math.pow(t, 3) * lift); p.setZ(i, p.getZ(i) * (p.getY(i) > y ? 1.25 : 1)); } g.computeVertexNormals(); return g; };
  for (const s of [-1, 1]) { red.push({ g: cyl(1.75, 2.35, 72, 20), m: M(s * 36, 36, 0, 1, 1, 1, 0, 0, s * .022) }); blk.push({ g: cyl(3.1, 3.7, 4.4, 12), m: M(s * 36.6, 1.6, 0) }, { g: cyl(2.65, 2.75, 1.5, 16), m: M(s * 36, 62.5, 0) });
    for (const y of [8, 55.5, 67.6]) gold.push({ g: cyl(2.5, 2.5, .9, 20), m: M(s * (36.7 - y * .022), y, 0) });
    for (const dz of [-6, 6]) red.push({ g: cyl(.9, 1.15, 26, 10), m: M(s * 36.5, 12, dz) }); red.push({ g: new THREE.BoxGeometry(1.4, 1.7, 15), m: M(s * 36.3, 20, 0) }); }
  blk.push({ g: bow(104, 3.4, 6.4, 75.6, 6.4) }); red.push({ g: bow(97, 2.9, 4.6, 72.2, 4.8) }, { g: new THREE.BoxGeometry(84, 2.7, 3.2), m: M(0, 60, 0) }); gold.push({ g: bow(104.6, .5, 6.9, 77.5, 6.6) }, { g: new THREE.BoxGeometry(8.6, 10, 1.5), m: M(0, 66, 0) }); blk.push({ g: new THREE.BoxGeometry(7, 8.4, 2), m: M(0, 66, 0) });
  for (const s of [-1, 1]) gold.push({ g: new THREE.BoxGeometry(1.4, 3.1, 3.6), m: M(s * 42.2, 60, 0) });
  const rope = [], lamp = []; for (let k = 0; k <= 10; k++) { const t = k / 10 * 2 - 1; rope.push([t * 33, 56.5 - (1 - t * t) * 6, 0]); } gold.push({ g: taper(rope, .5, .5, 26, 6) });
  for (let i = 0; i < 7; i++) { const t = (i / 6 * 2 - 1) * .88, y = 56.5 - (1 - t * t) * 6 - 3; lamp.push({ g: lanternGeo(), m: M(t * 33, y, 0, 2) }); }
  const lg = lamp.map(l => { l.g.applyMatrix4(l.m); return l.g; }); /* keep the lantern colours */
  const cat = gs => { const o = merge(gs.map(g => ({ g }))); let v = 0; for (const g of gs) { o.attributes.color.array.set(g.attributes.color.array, v * 3); o.attributes.aGlow.array.set(g.attributes.aGlow.array, v); v += g.attributes.position.count; } return o; };
  return { red: merge(red), blk: merge(blk), gold: merge(gold), lamps: cat(lg) };
}
export function columnMat() { return new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { uN: U.noise, uT: U.time, color: { value: new THREE.Color() }, opacity: { value: 0 }, vd: { value: 0 } },
  vertexShader: `varying vec2 vU;varying vec3 vN2,vV;void main(){vU=uv;vec4 m=modelViewMatrix*vec4(position,1.);vN2=normalMatrix*normal;vV=-m.xyz;gl_Position=projectionMatrix*m;}`,
  fragmentShader: `varying vec2 vU;varying vec3 vN2,vV;uniform sampler2D uN;uniform float uT,opacity,vd;uniform vec3 color;void main(){float f=clamp(1.-abs(dot(normalize(vN2),normalize(vV))),0.,1.);
    float s=mix(-1.3,.55,vd); float n=texture2D(uN,vec2(vU.x*2.+vU.y*mix(0.,2.5,vd),vU.y*3.+uT*s)).r,m=texture2D(uN,vec2(vU.x*5.-vU.y*mix(0.,3.,vd),vU.y*7.+uT*s*1.7)).g;
    float v=(.28+pow(f,2.)*1.1+smoothstep(.52,.8,n*.6+m*.5)*1.5)*smoothstep(1.,.75,vU.y); gl_FragColor=vec4(color*v*opacity*1.5,1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }` }); }
export function fireMat() { return new THREE.ShaderMaterial({ uniforms: { uN: U.noise, uT: U.time }, vertexShader: `varying vec3 q;varying vec3 n2,v2;uniform sampler2D uN;uniform float uT;void main(){q=position;float n=texture2D(uN,position.xy*.12+position.z*.09+uT*.25).r;vec3 p=position*(.82+n*.5);vec4 m=modelViewMatrix*vec4(p,1.);n2=normalMatrix*normal;v2=-m.xyz;gl_Position=projectionMatrix*m;}`,
  fragmentShader: `varying vec3 q,n2,v2;uniform sampler2D uN;uniform float uT;void main(){float a=texture2D(uN,q.xy*.16+vec2(uT*.3,q.z*.13)).r,b=texture2D(uN,q.yz*.3-uT*.4).b;float f=max(dot(normalize(n2),normalize(v2)),0.);float h=a*.7+f*.55+smoothstep(.2,0.,b)*.5;
    h=max(h,0.);gl_FragColor=vec4(vec3(1.5,.18,.02)*h+vec3(3.2,1.7,.35)*pow(h,3.),1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }` }); }

/* ---------------- final grade: shafts, boost blur, tone map, grain ---------------- */
export const FinalShader = {
  uniforms: { tDiffuse: { value: null }, sunP: { value: new THREE.Vector2(.5, .5) }, shaft: { value: 0 }, shaftC: { value: new THREE.Color() }, boost: { value: 0 }, sat: { value: 1.1 }, vig: { value: .32 }, asp: { value: 1.7 }, time: U.time },
  vertexShader: `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader: `varying vec2 vUv;uniform sampler2D tDiffuse;uniform vec2 sunP;uniform float shaft,boost,sat,vig,asp,time;uniform vec3 shaftC;
    float ign(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
    void main(){ vec2 c=vUv-.5; float r2=dot(c,c),j=ign(gl_FragCoord.xy); vec3 col;
      if(boost>.02){ col=vec3(0.); float k=boost*.085*smoothstep(.03,.4,r2); for(int i=0;i<7;i++){ float s=1.-k*(float(i)+j)/7.; col+=vec3(texture2D(tDiffuse,.5+c*(s+k*.10)).r,texture2D(tDiffuse,.5+c*s).g,texture2D(tDiffuse,.5+c*(s-k*.10)).b); } col/=7.; }
      else col=texture2D(tDiffuse,vUv).rgb;
      if(shaft>.004){ vec2 d=(sunP-vUv)*.88/16.; vec2 u=vUv+d*j; float a=0.,w=1.; for(int i=0;i<16;i++){ vec3 t=texture2D(tDiffuse,clamp(u,.002,.998)).rgb; a+=smoothstep(.55,1.5,dot(t,vec3(.3,.5,.2)))*w; w*=.93; u+=d; }
        vec2 e=(vUv-sunP)*vec2(asp,1.); col+=shaftC*a*.1*shaft*exp(-dot(e,e)*1.5); }
      float l=dot(col,vec3(.2126,.7152,.0722)); col=max(mix(vec3(l),col,sat),0.); col*=1.-vig*smoothstep(.12,.62,r2);
      gl_FragColor=vec4(col,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      gl_FragColor.rgb+=(j-.5)/200.; }`
};
