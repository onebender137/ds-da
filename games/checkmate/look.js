// CHECKMATE look — everything you SEE, nothing that plays. (2026-12-22)
//
// RENDER ONLY. This file never touches the engine, the AI, the clocks or the VERSUS protocol.
// index.html tells it which board and piece set are on, hands it meshes to animate, and calls
// tick()/render(). Math.random here is cosmetic only (the AI has its own seeded generator).
//
//   worlds — every board lives somewhere: CLASSIC a candle-lit study, OBSIDIAN a neon void,
//            MARBLE a moonlit hall, AURORA a frozen lake under northern lights
//   board  — one slab whose whole top (squares, seams, inlay, labels) is painted once on the GPU into
//            textures, so the running cost is one ordinary textured plane. Labels are on all four
//            edges, each readable from its own side, so a flipped board needs no rebuild
//   pieces — full-size Staunton set, two draw calls each (body + trim), geometry shared
//   marks  — last move / selected / legal / capture / check / cursor are one shader plane
//   fx     — shards, sparks, rings, shock waves, one flash light
//
// Tiers (games/gfx.js): high = bloom + MSAA + soft shadows, mid (phones) = half-size bloom + hard
// shadows, low = straight to canvas, no shadow map, no glass transmission.
import * as THREE from './three.module.js';
import { EffectComposer } from './jsm/postprocessing/EffectComposer.js';
import { RenderPass } from './jsm/postprocessing/RenderPass.js';
import { ShaderPass } from './jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from './jsm/postprocessing/UnrealBloomPass.js';
import { mergeGeometries } from './jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from './jsm/geometries/RoundedBoxGeometry.js';

const TOP = 0.1, SLAB = 9.5, FLOOR = -0.52;
const V3 = THREE.Vector3, C = h => new THREE.Color(h), rnd = (a, b) => a + Math.random() * (b - a), clamp = THREE.MathUtils.clamp;
export const BIT = { LAST: 1, SEL: 2, LEGAL: 4, CAP: 8, CHECK: 16, CURSOR: 32, HOVER: 64 };

/* ---------------------------------- worlds ---------------------------------- */
const WORLDS = {
  classic:  { n: 0, accent: '#ffc65a', rim: '#ffb060', key: ['#ffd6a0', 3.1, [6, 9, 1.6]], back: ['#ffb27a', .85, [-6, 5, -7]], hemi: ['#ffe2c0', '#3a2010', .50], env: .50,
              exp: 1.0, bloom: [.34, .92], vig: .55, tint: [1.0, 1.0, .97], room: ['#24140a', '#4a2f1a', '#ffbf80', '#ffe0c0'], motes: ['#ffcf90', .35, 'dust'] },
  obsidian: { n: 1, accent: '#4fe3ff', rim: '#4fe3ff', key: ['#cfe6ff', 2.3, [6, 9, 1.8]], back: ['#ff3fd0', 1.1, [-7, 4, -6]], hemi: ['#6fb8ff', '#0a0618', .16], env: .42,
              exp: .98, bloom: [.42, .86], vig: .60, tint: [.97, 1.0, 1.05], room: ['#04060f', '#0a1230', '#7fe9ff', '#ff49cf'], motes: ['#66e8ff', .9, 'rise'] },
  marble:   { n: 2, accent: '#ffd27a', rim: '#cfe0ff', key: ['#eef2ff', 2.7, [6.2, 9, 1.6]], back: ['#ffc07a', .8, [-6, 4, -6]], hemi: ['#b9ccff', '#1c1a22', .34], env: .55,
              exp: .92, bloom: [.26, .97], vig: .50, tint: [1.0, 1.0, 1.02], room: ['#0c1020', '#26304e', '#f3f6ff', '#ffbf78'], motes: ['#dfe8ff', .3, 'dust'] },
  aurora:   { n: 3, accent: '#7dffc4', rim: '#8affd8', key: ['#e6fff8', 1.9, [6, 9, 1.8]], back: ['#a06bff', .9, [-6, 5, -6]], hemi: ['#7dffd0', '#141038', .20], env: .45,
              exp: .86, bloom: [.32, .95], vig: .52, tint: [.98, 1.02, 1.02], room: ['#050a18', '#12304a', '#8dffd2', '#b07cff'], motes: ['#ffffff', .9, 'snow'] },
};

/* ---------------------------------- glsl ---------------------------------- */
const NOISE = `
precision highp float;
#define K(r,g,b) pow(vec3(r,g,b),vec3(2.2))
float h1(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float h3(vec3 p){p=fract(p*.1031);p+=dot(p,p.zyx+31.32);return fract((p.x+p.y)*p.z);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
float vn3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);vec2 o=vec2(0,1);
 return mix(mix(mix(h3(i),h3(i+o.yxx),f.x),mix(h3(i+o.xyx),h3(i+o.yyx),f.x),f.y),mix(mix(h3(i+o.xxy),h3(i+o.yxy),f.x),mix(h3(i+o.xyy),h3(i+o.yyy),f.x),f.y),f.z);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*vn(p);p=mat2(1.6,1.2,-1.2,1.6)*p+7.1;a*=.5;}return s;}
float fbm3(vec3 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*vn3(p);p=p*2.03+5.3;a*=.5;}return s;}
// grain runs along x
float grain(vec2 p,float seed){p+=vec2(h1(vec2(seed,3.7)),h1(vec2(seed,9.1)))*50.;
 float w=fbm(p*vec2(.35,1.3)),r=p.y*2.2+w*5.5;float g=.5+.5*sin(r*6.283);g=pow(g,1.6);
 float fib=vn(p*vec2(2.2,46.)),fi2=vn(p*vec2(5.,85.));return clamp(g*.55+fib*.32+fi2*.2,0.,1.);}
float vein(vec2 p,float s){vec2 q=p+vec2(fbm(p*1.3+s),fbm(p*1.3-s+9.))*1.9;float a=abs(fbm(q*1.1+s*3.)-.5);float b=abs(fbm(q*2.7-s)-.5);
 return clamp(smoothstep(.055,.0,a)*.9+smoothstep(.022,.0,b)*.5,0.,1.);}
float crack(vec2 p,float s){float m=9.,m2=9.;vec2 i=floor(p),f=fract(p);for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 g=vec2(x,y);vec2 o=vec2(h1(i+g+s),h1(i+g+s+17.));float d=length(g+o-f);if(d<m){m2=m;m=d;}else m2=min(m2,d);}return m2-m;}
`;
const TAIL = `
#include <tonemapping_fragment>
#include <colorspace_fragment>
`;
// the whole top of the board, painted once: PASS 0 = colour, PASS 1 = height / roughness / metal / glow
const BOARD_FRAG = `
varying vec2 vUv; uniform sampler2D lab;
void main(){
 vec2 w=(vUv-.5)*vec2(${SLAB.toFixed(2)},-${SLAB.toFixed(2)}),g=4.-w,id=floor(g),f=g-id;
 bool sq=max(abs(w.x),abs(w.y))<4.;float L=mod(id.x+id.y,2.)<.5?1.:0.,sd=id.x*13.+id.y*71.+1.;
 float e=min(min(f.x,1.-f.x),min(f.y,1.-f.y)),fr=max(abs(w.x),abs(w.y))-4.,hs=h1(id+3.);
 float seam=1.-smoothstep(.004,.020,e),edge=1.-smoothstep(.0,.09,e);
 bool side=abs(w.x)>abs(w.y);vec2 fp=side?w.yx:w;
 float inl=smoothstep(.012,.004,abs(fr-.085))+smoothstep(.016,.006,abs(fr-.135))*.6+smoothstep(.012,.004,abs(fr-.655));
 float mitre=smoothstep(.014,.0,abs(abs(w.x)-abs(w.y)))*step(0.,fr);
 float lb=texture2D(lab,vUv).a;vec3 c;float h=.5,ro=.5,me=0.,em=0.;
#if W==0
 vec3 gold=K(.93,.72,.33);
 if(sq){float G=grain((mod(id.x+id.y*3.,4.)<2.?w:w)*vec2(1.,1.)+hs*7.,sd);
  c=L>.5?mix(K(.93,.76,.52),K(.72,.49,.27),G):mix(K(.47,.29,.18),K(.21,.115,.070),G);c*=.86+.26*hs;c*=1.-.35*edge;
  h=.5-.06*G-seam*.45;ro=.34+.16*G;}
 else{float G=grain(fp*vec2(1.,1.4),side?5.:8.);c=mix(K(.30,.135,.07),K(.11,.045,.025),G);ro=.30+.15*G;h=.5-.05*G-mitre*.3;c*=1.-.5*mitre;}
 float m=max(inl,lb);if(!sq){c=mix(c,gold,m);me=m;ro=mix(ro,.26,m);h+=m*.10;}
 if(sq)c*=1.-.7*seam;
#elif W==1
 float fl=fbm(w*vec2(1.2,3.)+fbm(w*2.)*2.+hs*9.),sp=pow(vn(w*70.),14.);
 if(sq){c=L>.5?mix(K(.30,.40,.56),K(.42,.54,.70),fl):mix(K(.012,.014,.030),K(.045,.045,.085),fl);c+=sp*.25*vec3(.5,.8,1.);
  ro=L>.5?.34+.12*fl:.09+.08*fl;me=L>.5?.55:.2;h=.5+.05*fl-seam*.4;em=seam*.75+edge*.05;}
 else{c=mix(K(.02,.022,.04),K(.07,.075,.12),fl);ro=.18+.12*fl;me=.5;h=.5+.04*fl;}
 if(!sq){em=max(inl*.9,lb*.9);}
#elif W==2
 vec3 gold=K(.95,.76,.40);
 if(sq){vec2 q=w*.75+hs*11.;float v=vein(q,hs*4.),cl=fbm(q*1.8);
  c=L>.5?mix(K(.84,.83,.81),K(.70,.70,.73),cl):mix(K(.07,.115,.10),K(.12,.20,.17),cl);
  c=L>.5?mix(c,K(.50,.50,.55),v*.75):mix(c,K(.80,.88,.82),v*.55);ro=L>.5?.24:.16;h=.5-seam*.35;c*=1.-.14*edge;
  c=mix(c,gold,seam);me=seam;}
 else{vec2 q=fp*.8;float v=vein(q,2.),cl=fbm(q*2.);c=mix(K(.055,.06,.075),K(.13,.14,.165),cl);c=mix(c,K(.85,.80,.70),v*.5);ro=.18;c*=1.-.5*mitre;h=.5-mitre*.3;
  float m=max(inl,lb);c=mix(c,gold,m);me=m;ro=mix(ro,.22,m);h+=m*.1;}
#else
 float cr=crack(w*1.1+fbm(w*1.4)*.8,3.),cr2=crack(w*3.1+fbm(w*3.)*.6,8.),fg=fbm(w*2.2+hs*3.),bub=pow(vn(w*38.),16.);
 float lines=smoothstep(.055,.0,cr)*.8+smoothstep(.05,.0,cr2)*.35;
 if(sq){c=L>.5?mix(K(.42,.66,.74),K(.68,.84,.89),fg):mix(K(.02,.085,.16),K(.045,.20,.29),fg);
  c+=lines*(L>.5?.10:.12)*vec3(.6,.95,1.)+bub*.4;ro=L>.5?.42+.22*fg:.07+.18*lines;me=.0;h=.5+(L>.5?.10*fg:0.)-seam*.4-lines*.08;em=seam*.55+lines*(1.-L)*.05;}
 else{c=mix(K(.05,.12,.20),K(.16,.30,.40),fg)+lines*.12;ro=.2+.2*fg;h=.5+.08*fg;em=max(inl*.8,lb*.85);}
#endif
#if PASS==0
 gl_FragColor=vec4(c,1.);
#else
 gl_FragColor=vec4(h,ro,me,em);
#endif
}`;
const NORMAL_FRAG = `varying vec2 vUv;uniform sampler2D src;uniform vec2 px;uniform float k;
void main(){float l=texture2D(src,vUv-vec2(px.x,0.)).r,r=texture2D(src,vUv+vec2(px.x,0.)).r,d=texture2D(src,vUv-vec2(0.,px.y)).r,u=texture2D(src,vUv+vec2(0.,px.y)).r;
 vec3 n=normalize(vec3((l-r)*k,(d-u)*k,1.));gl_FragColor=vec4(n*.5+.5,1.);}`;
// grain for turned pieces: u goes round the piece, so the noise is read on a cylinder and has no seam
const GRAIN_FRAG = `varying vec2 vUv;void main(){float a=vUv.x*6.2832;vec3 q=vec3(cos(a),sin(a),0.);
#if W==0
 float g=fbm3(vec3(q.xy*2.2,vUv.y*2.5)),f=vn3(vec3(q.xy*24.,vUv.y*4.)),r=.5+.5*sin((g*7.+q.x*1.4)*6.283);float v=.80+.16*r+.12*f;gl_FragColor=vec4(vec3(v,v*(.97+.03*r),v*(.93+.07*r))*.95,1.);
#else
 float g=fbm3(vec3(q.xy*3.,vUv.y*6.)),s=vn3(vec3(q.xy*40.,vUv.y*60.));float v=.80+.28*g-.16*step(.86,s);gl_FragColor=vec4(vec3(v),1.);
#endif
}`;
const FLOOR_FRAG = `varying vec2 vUv;void main(){vec3 c=vec3(0.);
#if W==0
 vec2 p=vUv*vec2(14.,14.);float n=floor(p.y/1.75),ju=step(.5,fract(n*.5));vec2 q=p+vec2(ju*3.5,0.);float b=floor(q.x/7.);float G=grain(p*vec2(.55,1.),n*3.+b*7.+2.);
 float gy=abs(fract(p.y/1.75)-.5)*1.75,gx=abs(fract(q.x/7.)-.5)*7.;float gap=smoothstep(.855,.873,gy)+smoothstep(3.482,3.497,gx);
 c=mix(K(.34,.165,.085),K(.13,.055,.03),G)*(.75+.5*h1(vec2(n,b)));c*=1.-.85*clamp(gap,0.,1.);
#elif W==2
 vec2 p=vUv*8.,i=floor(p/2.),f=fract(p/2.);float l=mod(i.x+i.y,2.);float s=h1(i+5.);vec2 q=p*.42+s*13.;float v=vein(q,s*5.),cl=fbm(q*2.);
 c=l<.5?mix(K(.62,.63,.68),K(.46,.48,.54),cl):mix(K(.20,.215,.26),K(.13,.14,.18),cl);c=mix(c,l<.5?K(.36,.36,.42):K(.52,.54,.6),v*.6);
 float e=min(min(f.x,1.-f.x),min(f.y,1.-f.y));c*=.35+.65*smoothstep(.002,.009,e);
#elif W==3
 vec2 p=vUv*18.;float a=crack(p*.42+fbm(p*.5)*.9,2.),b=crack(p*1.3+fbm(p)*.7,6.),f=fbm(p*.5),sn=smoothstep(.52,.72,fbm(p*.33+4.));
 c=mix(K(.02,.085,.15),K(.04,.19,.27),f);c+=vec3(.45,.8,.9)*(smoothstep(.05,.0,a)*.30+smoothstep(.035,.0,b)*.09);c=mix(c,K(.70,.82,.90),sn*.75);
#endif
 gl_FragColor=vec4(c,1.);}`;
const GROUND_FRAG = `precision highp float;varying vec3 vP;uniform sampler2D map;uniform float t,flick;uniform vec3 acc,fogC,wc[3];uniform vec4 wv[3];uniform vec2 sh;
float h1(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
float box(vec2 p,float b,float r){vec2 d=abs(p)-b+r;return length(max(d,0.))+min(max(d.x,d.y),0.)-r;}
float hexe(vec2 p){p=abs(p);return max(dot(p,vec2(.5,.8660254)),p.x);}
void main(){vec2 p=vP.xz;float d=length(p),bd=box(p,4.95,.2);vec3 c,V=normalize(cameraPosition-vP),R=reflect(-V,vec3(0.,1.,0.));
 float ao=mix(.10,1.,smoothstep(-.1,1.9,bd))*mix(.42,1.,smoothstep(-.2,.7,box(p+sh,4.9,.3)));
#if W==0
 vec3 tx=texture2D(map,(p+vec2(4.6,31.))/14.).rgb;float l=0.;vec3 sp=vec3(0.);
 for(int i=0;i<2;i++){vec3 cd=vec3(i==0?7.7:-7.7,2.1,i==0?2.9:3.4);float q=dot(p-cd.xz,p-cd.xz);l+=1./(1.+q*.10);vec3 dl=normalize(cd-vP);sp+=vec3(1.,.55,.22)*pow(max(dot(R,dl),0.),46.)*.55;}
 c=tx*(vec3(1.,.70,.42)*l*1.5*flick+vec3(.16,.13,.15)+vec3(1.,.8,.55)*.55*exp(-d*d*.012));c+=sp*(.35+tx*2.)*flick;
#elif W==1
 vec2 s=vec2(1.,1.7320508),q=p*.62,a=mod(q,s)-s*.5,b=mod(q-s*.5,s)-s*.5,g=dot(a,a)<dot(b,b)?a:b,id=q-g;float e=.5-hexe(g),n=h1(floor(id*7.+.5));
 float ln=smoothstep(.028,.0,e),pu=pow(.5+.5*sin(d*.75-t*1.3+n*1.4),6.);c=vec3(.004,.006,.014)+acc*ln*(.05+.55*pu)*exp(-d*.075);
 c+=mix(acc,vec3(1.,.2,.8),step(.93,n))*step(.88,n)*(.5+.5*sin(t*1.7+n*90.))*.10*smoothstep(.0,.25,e)*exp(-d*.06);
 c+=acc*.55*exp(-max(bd,0.)*1.7);c+=mix(vec3(.1,.5,.8),vec3(.9,.15,.7),.5+.5*sin(atan(R.x,R.z)*3.))*pow(1.-max(R.y,0.),6.)*.25;
#elif W==2
 vec3 tx=texture2D(map,(p+vec2(48.,48.))/16.).rgb;float ring=smoothstep(.07,.03,abs(d-8.1))+smoothstep(.04,.015,abs(d-8.4));tx=mix(tx,vec3(.75,.48,.16),clamp(ring,0.,1.)*.85);
 vec2 w=p*mat2(.86,.5,-.5,.86);w.x+=1.5;float wx=abs(fract(w.x/7.)-.5)*7.,wy=w.y;float arch=smoothstep(1.55,1.35,wx)*smoothstep(-13.,-11.,wy)*smoothstep(13.,10.,wy)*(.55+.45*smoothstep(.05,.10,abs(fract(w.y/2.6)-.5)))*(.55+.45*smoothstep(.05,.10,wx));
 c=tx*(vec3(.17,.20,.30)+vec3(.62,.74,1.05)*arch+vec3(1.,.66,.36)*.30*exp(-pow(length(p-vec2(8.,-7.))*.17,2.))+vec3(1.,.66,.36)*.30*exp(-pow(length(p+vec2(8.,7.))*.17,2.)));
 c+=vec3(.55,.68,1.)*pow(max(dot(R,normalize(vec3(.35,.55,.76))),0.),70.)*.5;
#else
 vec3 tx=texture2D(map,(p+vec2(6.3,29.1))/18.).rgb;float a=atan(R.x,R.z),b=vn(vec2(a*3.+t*.10,R.y*2.+t*.05)),b2=vn(vec2(a*7.-t*.16,3.));vec3 au=mix(vec3(.10,1.,.55),vec3(.55,.22,1.),smoothstep(.35,.8,b2))*pow(b,2.)*1.5;
 c=tx*(vec3(.30,.42,.55)+au*.8)+au*pow(1.-max(R.y,0.),3.)*.35;c+=vec3(.05,.5,.36)*.6*exp(-max(bd,0.)*1.5);
#endif
 c*=ao;
 for(int i=0;i<3;i++){float r=length(p-wv[i].xy),k=wv[i].z;c+=wc[i]*wv[i].w*exp(-pow((r-k*13.)*1.5,2.))*exp(-k*2.8)*.16;}
 c=mix(c,fogC,smoothstep(11.,46.,d));gl_FragColor=vec4(c,1.);
${TAIL}}`;
const SKY_FRAG = `precision highp float;varying vec3 vD;uniform float t;uniform vec3 fogC,acc;
float h1(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
void main(){vec3 d=normalize(vD);float az=atan(d.x,d.z),el=d.y;vec3 c=fogC;
#if W==0
 c=mix(vec3(.030,.014,.007),vec3(.008,.005,.006),smoothstep(0.,.6,el));
 for(int k=0;k<2;k++){float s=k==0?9.:15.;vec2 q=vec2(az*s*.5,el*s)+float(k)*7.3,i=floor(q),f=fract(q)-.5;float n=h1(i);vec2 o=(vec2(h1(i+3.),h1(i+8.))-.5)*.45;float r=.12+.20*h1(i+5.);
  float b=smoothstep(r,r*.82,length(f-o))*(.7+.3*smoothstep(r*.6,r,length(f-o)));c+=mix(vec3(1.,.48,.16),vec3(1.,.75,.42),n)*b*step(.62,n)*(.10+.05*sin(t*.7+n*40.))*smoothstep(-.05,.10,el)*smoothstep(.75,.2,el);}
#elif W==1
 c=mix(vec3(.012,.022,.055),vec3(.002,.003,.010),smoothstep(0.,.5,el));c+=mix(acc,vec3(1.,.16,.75),.5+.5*sin(az*2.+.6))*exp(-abs(el)*13.)*.13;
 float q=az*26.,i=floor(q),f=fract(q)-.5,n=h1(vec2(i,2.)),H=.05+.32*n*n;c+=mix(acc,vec3(1.,.2,.8),step(.6,h1(vec2(i,9.))))*smoothstep(.10,.03,abs(f))*step(.45,n)*smoothstep(H,H*.2,el)*step(0.,el)*.45*(.6+.4*sin(t*.9+n*30.));
 vec2 g=d.xz/(el+.25)*38.;c+=step(.985,h1(floor(g)))*smoothstep(.1,.5,el)*.5*smoothstep(.45,.1,length(fract(g)-.5));
#elif W==2
 c=mix(vec3(.045,.060,.115),vec3(.010,.014,.036),smoothstep(0.,.6,el));float m=distance(d,normalize(vec3(.35,.55,.76)));c+=vec3(.9,.95,1.)*smoothstep(.075,.068,m)*1.3+vec3(.35,.45,.75)*exp(-m*5.)*.35;
 vec2 g=d.xz/(el+.3)*42.;c+=step(.982,h1(floor(g)))*smoothstep(.05,.4,el)*.45*smoothstep(.45,.1,length(fract(g)-.5));
#else
 c=mix(vec3(.015,.045,.070),vec3(.004,.007,.022),smoothstep(0.,.5,el));vec2 g=d.xz/(el+.3)*42.;c+=step(.978,h1(floor(g)))*smoothstep(.02,.3,el)*.6*smoothstep(.45,.1,length(fract(g)-.5));
 for(int k=0;k<3;k++){float o=float(k)*4.7,b=.13+.10*float(k)+.13*vn(vec2(az*2.2+o,t*.05+o))+.03*sin(az*9.+t*.35+o),x=el-b,ray=.45+.55*vn(vec2(az*(34.+o*3.),t*.5+o));
  float I=x>0.?exp(-x*(6.5-float(k)))*ray:exp(x*70.);I*=smoothstep(.25,.75,vn(vec2(az*1.7-t*.04,o+t*.03)));c+=mix(vec3(.10,1.,.50),vec3(.60,.18,1.),clamp(x*3.2,0.,1.))*I*.42;}
 float sp=abs(fract(az*30.)-.5)*2.,hh=.020+.055*vn(vec2(az*7.,1.))+.055*(1.-sp)*h1(vec2(floor(az*30.),4.));c=mix(c,vec3(.003,.008,.012),smoothstep(hh+.003,hh-.003,el));
#endif
 c=mix(fogC,c,smoothstep(-.02,.05,el));gl_FragColor=vec4(c,1.);
${TAIL}}`;
const MARK_FRAG = `precision highp float;varying vec2 vUv;uniform sampler2D cells;uniform float t;uniform vec3 acc,wc[3];uniform vec4 wv[3];
float bit(float b,float n){return step(.5,mod(floor(b/n),2.));}
float box(vec2 p,vec2 b,float r){vec2 d=abs(p)-b+r;return length(max(d,0.))+min(max(d.x,d.y),0.)-r;}
void main(){vec2 g=vec2(1.-vUv.x,vUv.y)*8.,id=floor(g),f=g-id-.5;float b=floor(texture2D(cells,(id+.5)/8.).r*255.+.5),a=0.;vec3 c=vec3(0.);
 float bx=box(f,vec2(.475),.07),ln=smoothstep(.030,.012,abs(bx+.012)),in_=smoothstep(.0,-.03,bx),r=length(f),gl=smoothstep(-.30,.0,bx)*in_;
 vec3 gold=vec3(1.,.72,.25);
 #define MIXA(col,al) {float A=clamp(al,0.,1.);c=mix(c,col,A);a=a+(1.-a)*A;}
 if(bit(b,1.)>0.){MIXA(gold,in_*.20+gl*.26)}
 if(bit(b,2.)>0.){float an=atan(f.y,f.x);MIXA(acc*1.5,in_*.20+gl*.40+ln*(.75+.25*sin(an*4.-t*5.)))}
 if(bit(b,4.)>0.){float p=.5+.5*sin(t*3.2-(id.x+id.y)*.55);MIXA(acc*1.7,smoothstep(.150+.018*p,.125+.018*p,r)*.92+smoothstep(.30,.10,r)*.22)}
 if(bit(b,8.)>0.){float an=atan(f.y,f.x)+t*.9,q=smoothstep(.055,.025,abs(r-.415))*smoothstep(.0,.12,abs(fract(an/1.5708)-.5)*2.-.16);MIXA(vec3(1.9,.34,.20),q*.98+smoothstep(.47,.30,r)*.20)}
 if(bit(b,16.)>0.){float p=.55+.45*sin(t*7.);MIXA(vec3(2.1,.16,.10),in_*(.28+.24*p)+gl*.45+ln*.8)}
 if(bit(b,64.)>0.){MIXA(vec3(1.,.95,.85),ln*.42+in_*.05)}
 if(bit(b,32.)>0.){float k=step(.27,abs(f.x))*step(.27,abs(f.y));MIXA(vec3(1.5),ln*k)}
 vec2 w=vec2(4.)-g;vec3 wa=vec3(0.);for(int i=0;i<3;i++){float d=length(w-wv[i].xy),k=wv[i].z;wa+=wc[i]*wv[i].w*exp(-pow((d-k*13.)*1.8,2.))*exp(-k*3.2)*(.35+.65*smoothstep(-.10,.0,bx));}
 float wl=clamp(max(wa.r,max(wa.g,wa.b)),0.,1.);c=mix(c,wa/max(wl,.001),wl*(1.-a*.5));a=max(a,wl*.75);
 if(a<.004)discard;gl_FragColor=vec4(c,a);
${TAIL}}`;
const FINAL = { uniforms: { tDiffuse: { value: null }, t: { value: 0 }, exp: { value: 1 }, vig: { value: .5 }, tint: { value: new V3(1, 1, 1) }, pulse: { value: 0 }, desat: { value: 0 }, flash: { value: 0 }, asp: { value: 1 } },
  vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader: `precision highp float;varying vec2 vUv;uniform sampler2D tDiffuse;uniform float t,exp,vig,pulse,desat,flash,asp;uniform vec3 tint;
vec3 aces(vec3 x){const mat3 a=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777),b=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602);x=a*x;x=(x*(x+.0245786)-.000090537)/(x*(.983729*x+.4329510)+.238081);return clamp(b*x,0.,1.);}
void main(){vec2 q=vUv-.5;float r=length(q*vec2(mix(1.,asp,.35),1.));vec3 c;
 float ca=.0011+.004*flash;c.r=texture2D(tDiffuse,vUv+q*ca*r).r;c.g=texture2D(tDiffuse,vUv).g;c.b=texture2D(tDiffuse,vUv-q*ca*r).b;
 c*=exp*tint/.6*(1.+flash*.5);c*=1.-vig*smoothstep(.30,.95,r);c+=vec3(.16,.006,.004)*pulse*smoothstep(.42,1.05,r);c=aces(c);
 float l=dot(c,vec3(.2126,.7152,.0722));c=mix(vec3(l),c,1.08-desat);c=mix(12.92*c,1.055*pow(max(c,0.),vec3(1./2.4))-.055,step(.0031308,c));
 c+=(fract(sin(dot(gl_FragCoord.xy+fract(t)*61.,vec2(12.9898,78.233)))*43758.5453)-.5)/160.;gl_FragColor=vec4(c,1.);}` };

/* ---------------------------------- piece shapes ---------------------------------- */
const HEIGHT = { P: .77, R: .99, N: 1.16, B: 1.24, Q: 1.36, K: 1.63 };
const BASE_R = { P: .285, R: .33, N: .335, B: .325, Q: .36, K: .375 };
function indexed(g) { if (!g.index) { const n = g.attributes.position.count, a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = i; g.setIndex(new THREE.BufferAttribute(a, 1)); } for (const k of Object.keys(g.attributes)) if (!/^(position|normal|uv)$/.test(k)) g.deleteAttribute(k); return g; }
function pieceShape(type, seg, div, flat) {
  const body = [], trim = [], R = BASE_R[type];
  const lathe = (path, d) => { const pts = path.getPoints(d || div).filter((p, i, a) => !i || p.distanceTo(a[i - 1]) > .0008); pts.forEach(p => { p.x = Math.max(p.x, .0004); }); return new THREE.LatheGeometry(pts, seg, Math.PI / seg); };
  const ring = (r, y, t) => { const g = new THREE.TorusGeometry(r, t, flat ? 4 : 10, seg); g.rotateX(Math.PI / 2); if (flat) g.rotateY(Math.PI / seg); g.translate(0, y, 0); trim.push(g); };
  const ball = (r, y, to) => { const g = new THREE.SphereGeometry(r, flat ? 8 : Math.max(16, seg * .7 | 0), flat ? 5 : Math.max(10, seg * .4 | 0)); g.translate(0, y, 0); (to || body).push(g); };
  const start = (nx, waist, wy, top) => {                                                   // plinth, cove, torus, then the stem up to `top`
    const p = new THREE.Path(); p.moveTo(0, 0); p.lineTo(R * .95, 0); p.quadraticCurveTo(R, 0, R, .025); p.lineTo(R, .075); p.quadraticCurveTo(R, .105, R * .92, .11);
    p.lineTo(R * .84, .113); p.quadraticCurveTo(R * .80, .13, R * .82, .145); p.quadraticCurveTo(R * .84, .20, nx, .225); p.quadraticCurveTo(waist * 1.02, wy, waist, top); return p; };
  const collar = (p, y, r, back) => { p.lineTo(r * .94, y + .018); p.quadraticCurveTo(r * 1.06, y + .038, r * .94, y + .058); p.lineTo(back, y + .078); };
  ring(R * .845, .128, .013);
  if (type === 'P') { const p = start(.19, .092, .27, .43); collar(p, .43, .17, .098); p.absarc(0, .62, .148, -.84, Math.PI / 2, false); body.push(lathe(p)); ring(.172, .468, .011); }
  if (type === 'N') {
    const p = start(.235, .205, .235, .255); p.quadraticCurveTo(.16, .275, 0, .28); body.push(lathe(p)); body.push(horse(flat ? .066 : seg > 40 ? .0165 : seg > 24 ? .022 : .032, flat));
    for (const z of [-1, 1]) { const e = new THREE.ConeGeometry(.040, .165, flat ? 4 : 12, 1); e.scale(.62, 1, 1); e.rotateX(z * .16); e.rotateZ(.10); e.translate(.052, 1.105, z * .050); body.push(e); }
  }
  if (type === 'R') {
    const p = start(.225, .165, .30, .62); p.quadraticCurveTo(.17, .69, .235, .715); p.quadraticCurveTo(.258, .72, .258, .745); p.lineTo(.258, .895); p.lineTo(.250, .90); p.lineTo(.180, .90); p.lineTo(.174, .895); p.lineTo(.174, .845); p.lineTo(0, .84); body.push(lathe(p)); ring(.262, .748, .011);
    for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3, w = .33, s = new THREE.Shape(); s.absarc(0, 0, .252, a - w, a + w, false); s.absarc(0, 0, .180, a + w, a - w, true); const g = new THREE.ExtrudeGeometry(s, { depth: .085, bevelEnabled: true, bevelSize: .006, bevelThickness: .006, bevelSegments: 1, curveSegments: flat ? 2 : 6 }); g.rotateX(-Math.PI / 2); g.translate(0, .895, 0); body.push(g); }
  }
  if (type === 'B') {
    const p = start(.215, .100, .30, .62); collar(p, .62, .185, .112); p.lineTo(.145, .715); p.quadraticCurveTo(.158, .73, .140, .745); p.lineTo(.108, .757); body.push(lathe(p)); ring(.187, .658, .011);
    const m = new THREE.Path(); m.moveTo(.100, .755); m.quadraticCurveTo(.232, .85, .168, 1.0); m.quadraticCurveTo(.115, 1.12, .022, 1.175); m.lineTo(0, 1.178);
    const g = lathe(m, flat ? 3 : 30), P = g.attributes.position;                          // the mitre, with the cut carved in
    if (!flat) { for (let i = 0; i < P.count; i++) { const x = P.getX(i), y = P.getY(i), z = P.getZ(i), d = (y - 1.0) * .77 - x * .64 + .045, q = Math.abs(d); if (x > .015 && q < .026) { const k = 1 - .36 * (1 - Math.pow(q / .026, 3)); P.setX(i, x * k); P.setZ(i, z * k); } } g.computeVertexNormals(); }
    body.push(g); ball(.042, 1.200, trim);
  }
  if (type === 'Q' || type === 'K') {
    const K = type === 'K', t = K ? .90 : .80, p = start(K ? .255 : .24, K ? .125 : .115, .36, t); collar(p, t, K ? .215 : .205, K ? .142 : .13); ring(K ? .217 : .207, t + .038, .012);
    p.lineTo(.165, t + .095); p.quadraticCurveTo(.175, t + .108, .155, t + .12); p.lineTo(.128, t + .13);
    if (!K) { p.quadraticCurveTo(.145, 1.04, .238, 1.205); p.lineTo(.232, 1.212); p.lineTo(.214, 1.206); p.quadraticCurveTo(.175, 1.15, .165, 1.155); p.quadraticCurveTo(.12, 1.245, 0, 1.262); } else { p.quadraticCurveTo(.145, 1.14, .222, 1.275); p.quadraticCurveTo(.228, 1.296, .205, 1.302); p.quadraticCurveTo(.13, 1.372, .045, 1.382); p.lineTo(0, 1.384); }
    const g = lathe(p);
    if (!K) { const P = g.attributes.position; for (let i = 0; i < P.count; i++) { const x = P.getX(i), y = P.getY(i), z = P.getZ(i), r = Math.hypot(x, z); if (r > .178 && y > 1.10) P.setY(i, y - .062 * Math.pow(Math.abs(Math.sin(Math.atan2(z, x) * 4)), 3) * clamp((y - 1.10) / .09, 0, 1)); } g.computeVertexNormals(); ball(.052, 1.30, trim); }
    else {
      ring(.226, 1.285, .010); const s = new THREE.Shape(), a = .026, b = .054, l = .115; s.moveTo(a, a); s.lineTo(l, b); s.lineTo(l, -b); s.lineTo(a, -a); s.lineTo(b, -l); s.lineTo(-b, -l); s.lineTo(-a, -a); s.lineTo(-l, -b); s.lineTo(-l, b); s.lineTo(-a, a); s.lineTo(-b, l); s.lineTo(b, l); s.closePath();
      const x = new THREE.ExtrudeGeometry(s, { depth: .036, bevelEnabled: true, bevelSize: .008, bevelThickness: .008, bevelSegments: 2 }); x.translate(0, 1.495, -.018); trim.push(x);
    }
    body.push(g);
  }
  return finish(body, trim, flat);
}
// The knight's head: a side-on outline inflated into a volume (surface nets on a small grid), then carved —
// cheek, eye, nostril, mouth, and a mane of raised locks down the back of the neck. Faces +x.
function horse(res, flat) {
  const ctl = [[.165, .23], [.205, .34], [.190, .46], [.125, .565], [.105, .625], [.150, .652], [.225, .635], [.292, .622], [.335, .655], [.350, .715], [.322, .772], [.262, .835], [.205, .925], [.150, 1.010], [.085, 1.055], [-.005, 1.060], [-.090, 1.020], [-.165, .935], [-.210, .820], [-.228, .690], [-.226, .540], [-.212, .390], [-.205, .23]];
  const line = new THREE.CatmullRomCurve3(ctl.map(p => new V3(p[0], p[1], 0)), true, 'catmullrom', .5).getPoints(120).slice(0, -1);
  const x0 = -.30, y0 = .19, z0 = -.26, nx = Math.ceil(.72 / res) + 1, ny = Math.ceil(.94 / res) + 1, nz = Math.ceil(.52 / res) + 1, ss = THREE.MathUtils.smoothstep, g2 = (x, y, a, b, r) => Math.exp(-((x - a) ** 2 + (y - b) ** 2) / (r * r));
  const sdf = (x, y) => { let d = 1e9, inside = false; for (let i = 0, j = line.length - 1; i < line.length; j = i++) { const a = line[i], b = line[j], ex = b.x - a.x, ey = b.y - a.y, wx = x - a.x, wy = y - a.y, t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey), 0, 1); d = Math.min(d, Math.hypot(wx - ex * t, wy - ey * t)); if ((a.y > y) !== (b.y > y) && x < ex * (y - a.y) / ey + a.x) inside = !inside; } return inside ? d : -d; };
  const F = new Float32Array(nx * ny * nz), at = (i, j, k) => i + nx * (j + ny * k);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + i * res, y = y0 + j * res, d = sdf(x, y), head = ss(y, .58, .86), snout = ss(x, .12, .30) * ss(y, .56, .62);
    let W = .172 - .062 * head - .026 * snout; const D = .10 - .025 * snout; let T = d > 0 ? W * Math.sqrt(1 - (1 - Math.min(d / D, 1)) ** 2) : 0;
    if (d > 0 && !flat) {
      const back = -.055 + .06 * ss(y, .75, 1.05) - .02 * ss(y, .6, .2), mane = 1 - ss(x, back - .012, back + .012), a = Math.atan2(y - .62, x - .22), locks = Math.sin((a * 1.0 + (x + .2) * 1.6) * 34);
      T += mane * (.016 + .011 * locks) * Math.min(1, d / .03);
      T += .020 * g2(x, y, .085, .775, .075) - .016 * g2(x, y, .150, .700, .040);                               // cheek, and the hollow in front of it
      T += -.022 * g2(x, y, .150, .885, .034) + .030 * g2(x, y, .152, .882, .018);                                // eye in its socket
      T -= .024 * g2(x, y, .312, .722, .017); T -= .016 * Math.exp(-(((y - .672 - (x - .28) * .12) / .009) ** 2)) * ss(x, .235, .265);   // nostril, mouth
    }
    for (let k = 0; k < nz; k++) { const z = Math.abs(z0 + k * res); F[at(i, j, k)] = d > 0 ? z - T : z - d; }
  }
  const id = new Int32Array(F.length).fill(-1), P = [], I = [];
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let n = 0, X = 0, Y = 0, Z = 0; const c = [0, 1, 2, 3, 4, 5, 6, 7].map(q => F[at(i + (q & 1), j + (q >> 1 & 1), k + (q >> 2))]);
    for (let a = 0; a < 8; a++) for (const b of [1, 2, 4]) if (!(a & b)) { const u = c[a], v = c[a | b]; if ((u < 0) !== (v < 0)) { const t = u / (u - v); X += (a & 1) + (b === 1 ? t : 0); Y += (a >> 1 & 1) + (b === 2 ? t : 0); Z += (a >> 2) + (b === 4 ? t : 0); n++; } }
    if (n) { id[at(i, j, k)] = P.length / 3; P.push(x0 + (i + X / n) * res, y0 + (j + Y / n) * res, z0 + (k + Z / n) * res); }
  }
  const quad = (a, b, c, d, f) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (f) I.push(a, b, c, a, c, d); else I.push(a, c, b, a, d, c); };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const o = F[at(i, j, k)] < 0;
    if (o !== (F[at(i + 1, j, k)] < 0)) quad(id[at(i, j - 1, k - 1)], id[at(i, j, k - 1)], id[at(i, j, k)], id[at(i, j - 1, k)], o);
    if (o !== (F[at(i, j + 1, k)] < 0)) quad(id[at(i - 1, j, k - 1)], id[at(i - 1, j, k)], id[at(i, j, k)], id[at(i, j, k - 1)], o);
    if (o !== (F[at(i, j, k + 1)] < 0)) quad(id[at(i - 1, j - 1, k)], id[at(i, j - 1, k)], id[at(i, j, k)], id[at(i - 1, j, k)], o);
  }
  const g = new THREE.BufferGeometry(), uv = new Float32Array(P.length / 3 * 2); for (let i = 0; i < P.length / 3; i++) { uv[i * 2] = (P[i * 3] + P[i * 3 + 2] * .5) * .7 + .5; uv[i * 2 + 1] = P[i * 3 + 1]; }
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(I); g.computeVertexNormals(); return g;
}
function finish(body, trim, flat) {
  const join = l => { let g = mergeGeometries(l.map(indexed), false); if (flat) { g = g.toNonIndexed(); g.computeVertexNormals(); } return g; };
  const b = join(body), P = b.attributes.position, col = new Float32Array(P.count * 3);       // the foot sits in its own shade
  for (let i = 0; i < P.count; i++) { const k = .50 + .50 * THREE.MathUtils.smoothstep(P.getY(i), -.02, .36); col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = k; }
  b.setAttribute('color', new THREE.BufferAttribute(col, 3)); b.computeBoundingSphere();
  return { body: b, trim: trim.length ? join(trim) : null };
}

/* ================================== the look ================================== */
export function createLook({ renderer, scene, camera, tier }) {
  let T = tier, world = null, W = null, wkey = '', time = 0;
  const maxAni = renderer.capabilities.getMaxAnisotropy();
  const dirty = { shadow: 3 };                                                              // frames of shadow map still to redraw
  const trash = [];                                                                         // everything that dies with the current world
  const keep = o => { trash.push(o); return o; };
  const worldG = new THREE.Group(), boardG = new THREE.Group(), fxG = new THREE.Group(); scene.add(worldG, boardG, fxG);
  scene.background = null; scene.fog = null;

  /* ---- bake a shader into a texture ---- */
  const bScene = new THREE.Scene(), bCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), bMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); bMesh.frustumCulled = false; bScene.add(bMesh);
  function bake(frag, size, defines, o) {
    o = o || {}; const wrap = o.wrap || THREE.ClampToEdgeWrapping;
    const rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: wrap, wrapT: wrap, anisotropy: Math.min(8, maxAni), colorSpace: o.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace });
    const m = new THREE.ShaderMaterial({ defines, uniforms: o.uniforms || {}, vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}', fragmentShader: NOISE + frag, depthTest: false, depthWrite: false });
    const prev = renderer.getRenderTarget(); bMesh.material = m; renderer.setRenderTarget(rt); renderer.render(bScene, bCam); renderer.setRenderTarget(prev); m.dispose(); return rt;
  }

  /* ---- lights ---- */
  const key = new THREE.DirectionalLight(0xffffff, 1), back = new THREE.DirectionalLight(0xffffff, 1), hemi = new THREE.HemisphereLight(0xffffff, 0, 1), boom = new THREE.PointLight(0xffffff, 0, 11, 1.6);
  key.castShadow = true; Object.assign(key.shadow.camera, { left: -6.6, right: 6.6, top: 6.6, bottom: -6.6, near: 1, far: 26 }); key.shadow.bias = -.0005; key.shadow.normalBias = .022; key.shadow.radius = 3.2;
  scene.add(key, back, hemi, boom); renderer.shadowMap.autoUpdate = false;

  /* ---- shared uniforms ---- */
  const U = { t: { value: 0 }, flick: { value: 1 }, acc: { value: C('#fff') }, fogC: { value: C('#000') }, sh: { value: new THREE.Vector2() }, wv: { value: [0, 1, 2].map(() => new THREE.Vector4(0, 0, 9, 0)) }, wc: { value: [0, 1, 2].map(() => C('#fff')) } };
  const VP = 'varying vec3 vP;void main(){vec4 w=modelMatrix*vec4(position,1.);vP=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}';

  /* ---- marks: one plane, 64 cells ---- */
  const cellData = new Uint8Array(256), cells = new THREE.DataTexture(cellData, 8, 8, THREE.RGBAFormat); cells.magFilter = cells.minFilter = THREE.NearestFilter; cells.needsUpdate = true;
  const marks = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { cells: { value: cells }, t: U.t, acc: U.acc, wv: U.wv, wc: U.wc }, vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: MARK_FRAG }));
  marks.rotation.x = -Math.PI / 2; marks.position.y = TOP + .006; marks.renderOrder = 1; fxG.add(marks);
  function setMarks(bits) { for (let i = 0; i < 64; i++) cellData[i * 4] = bits[i]; cells.needsUpdate = true; }

  /* ---- a soft contact shadow under every piece ---- */
  const blobs = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, vertexShader: 'varying vec2 vUv;varying float k;void main(){vUv=uv;k=instanceMatrix[1][1];mat4 m=instanceMatrix;m[1][1]=1.;gl_Position=projectionMatrix*modelViewMatrix*m*vec4(position,1.);}', fragmentShader: 'varying vec2 vUv;varying float k;void main(){float r=length(vUv-.5)*2.;gl_FragColor=vec4(0.,0.,0.,smoothstep(1.,.35,r)*k);}' }), 64);
  blobs.frustumCulled = false; blobs.renderOrder = 2; blobs.count = 0; fxG.add(blobs);
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), P0 = new V3(), S0 = new V3(), E = new THREE.Euler();
  function setBlobs(list) {
    let n = 0; const low = T === 'low';
    for (const g of list) { if (n >= 64 || !g.visible || g.userData.fallen) continue; const h = Math.max(0, g.position.y - TOP), r = (BASE_R[g.userData.type] || .3) * g.scale.x; M.makeScale(r * 2.9 * (1 + h * .8), (low ? .62 : .50) / (1 + h * 3.2), r * 2.9 * (1 + h * .8)); M.setPosition(g.position.x, TOP + .009, g.position.z); blobs.setMatrixAt(n++, M); }
    blobs.count = n; blobs.instanceMatrix.needsUpdate = true;
  }

  /* ================= worlds ================= */
  function envFor(w) {
    const s = new THREE.Scene(), mk = (geo, col, k, p) => { const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: C(col).multiplyScalar(k), side: THREE.DoubleSide })); m.position.set(...p); m.lookAt(0, 0, 0); s.add(m); return m; };
    const [lo, hi, k1, k2] = w.room, dome = new THREE.Mesh(new THREE.SphereGeometry(30, 24, 16), new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: { a: { value: C(lo) }, b: { value: C(hi) } }, vertexShader: 'varying float y;void main(){y=normalize(position).y;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: 'varying float y;uniform vec3 a,b;void main(){gl_FragColor=vec4(mix(a*.5,b*1.4,smoothstep(-.3,.9,y)),1.);}' })); s.add(dome);
    mk(new THREE.PlaneGeometry(7, 5), k1, 13, [12, 9, 0]);   /* off to the side: overhead it mirrors straight into either player's camera */ mk(new THREE.PlaneGeometry(6, 4), k1, 4, [-11, 9, 1]); mk(new THREE.PlaneGeometry(1.6, 10), k2, 9, [-12, 4, 2]); mk(new THREE.PlaneGeometry(9, 1.2), k2, 5, [-2, 5, -13]); mk(new THREE.PlaneGeometry(9, 1.2), k1, 5, [2, 4, 13]);
    const g = new THREE.PMREMGenerator(renderer), rt = g.fromScene(s, .03); g.dispose(); s.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); return rt;
  }
  function labels(font) {
    const n = T === 'high' ? 2048 : 1024, cv = document.createElement('canvas'); cv.width = cv.height = n; const g = cv.getContext('2d'), u = n / SLAB;
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '700 ' + (.34 * u) + 'px "Chakra Petch","Segoe UI",sans-serif';
    for (const wh of [1, 0]) { g.setTransform(1, 0, 0, 1, n / 2, n / 2); if (wh) g.rotate(Math.PI); for (let i = 0; i < 8; i++) { g.fillText('abcdefgh'[wh ? i : 7 - i], (i - 3.5) * u, 4.405 * u); g.fillText(String(wh ? i + 1 : 8 - i), -4.405 * u, (3.5 - i) * u); } }
    const t = new THREE.CanvasTexture(cv); t.anisotropy = 4; return t;
  }
  const phys = o => keep(new THREE.MeshPhysicalMaterial(o));
  function addProp(geo, mat, x, y, z, o) { const m = new THREE.Mesh(keep(geo), mat); m.position.set(x, y, z); if (o) { if (o.r) m.rotation.set(...o.r); if (o.s) m.scale.set(...o.s); } worldG.add(m); return m; }
  const flames = [];
  function setWorld(k) {
    wkey = k; W = WORLDS[k] || WORLDS.classic; world = W.n; trash.splice(0).forEach(o => o.dispose()); worldG.clear(); boardG.clear(); flames.length = 0;
    const high = T === 'high', low = T === 'low', D = { W: world };
    U.acc.value.set(W.accent); const fog = [[.012, .006, .003], [.004, .006, .018], [.022, .030, .060], [.008, .028, .044]][world]; U.fogC.value.setRGB(...fog); renderer.setClearColor(U.fogC.value, 1);
    const L = (l, [c, i, p]) => { l.color.set(c); l.intensity = i; l.userData.i = i; l.position.set(...p); }; L(key, W.key); L(back, W.back); hemi.color.set(W.hemi[0]); hemi.groundColor.set(W.hemi[1]); hemi.intensity = W.hemi[2] * (low ? 1.5 : 1);
    U.sh.value.set(W.key[2][0] / W.key[2][1] * .6, W.key[2][2] / W.key[2][1] * .6);
    scene.environment = keep(envFor(W)).texture;
    // the board
    const n = high ? 2048 : low ? 1024 : 1536, lab = labels(), u = { lab: { value: lab } };
    const col = keep(bake(BOARD_FRAG, n, { ...D, PASS: 0 }, { srgb: true, uniforms: u })), orm = keep(bake(BOARD_FRAG, n, { ...D, PASS: 1 }, { uniforms: u })), nor = keep(bake(NORMAL_FRAG, n, D, { uniforms: { src: { value: orm.texture }, px: { value: new THREE.Vector2(1.2 / n, 1.2 / n) }, k: { value: 1.5 } } })); lab.dispose();
    const top = phys({ map: col.texture, roughnessMap: orm.texture, metalnessMap: orm.texture, normalMap: nor.texture, roughness: 1, metalness: 1, envMapIntensity: W.env, clearcoat: [.12, 0, .3, .25][world], clearcoatRoughness: .30, ...(world === 3 && !low ? { iridescence: .9, iridescenceIOR: 1.35, iridescenceThicknessRange: [180, 520] } : {}) });
    const glow = { value: C(W.accent).multiplyScalar([0, 1.5, 0, 1.25][world]) }; top.onBeforeCompile = s => { s.uniforms.uGlow = glow; s.uniforms.uT = U.t; s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uGlow;uniform float uT;').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance+=uGlow*texture2D(roughnessMap,vRoughnessMapUv).a*(.82+.18*sin(uT*1.4+vRoughnessMapUv.x*9.+vRoughnessMapUv.y*7.));'); };
    const plane = new THREE.Mesh(keep(new THREE.PlaneGeometry(SLAB, SLAB)), top); plane.rotation.x = -Math.PI / 2; plane.position.y = TOP; plane.receiveShadow = true; boardG.add(plane);
    const slabC = ['#3a1a0c', '#0a0d18', '#23262e', '#16425a'][world], edge = phys({ color: slabC, roughness: [.35, .15, .2, .15][world], metalness: [0, .5, 0, 0][world], clearcoat: .6, clearcoatRoughness: .2, envMapIntensity: W.env });
    const slab = new THREE.Mesh(keep(new RoundedBoxGeometry(9.66, .44, 9.66, 3, .07)), edge); slab.position.y = TOP - .221; slab.receiveShadow = true; boardG.add(slab);
    const foot = new THREE.Mesh(keep(new RoundedBoxGeometry(9.96, .22, 9.96, 3, .06)), edge); foot.position.y = FLOOR + .10; boardG.add(foot);
    const lineM = keep(new THREE.MeshStandardMaterial(world === 0 || world === 2 ? { color: '#d9a441', roughness: .25, metalness: 1, envMapIntensity: 1.2 } : { color: '#000', emissive: W.accent, emissiveIntensity: 2.2 }));
    const line = new THREE.Mesh(keep(new RoundedBoxGeometry(9.70, .035, 9.70, 2, .016)), lineM); line.position.y = TOP - .27; boardG.add(line);
    // ground + sky
    const map = world === 1 ? null : keep(bake(FLOOR_FRAG, low ? 512 : 1024, D, { srgb: true, wrap: THREE.MirroredRepeatWrapping }));
    const gm = keep(new THREE.ShaderMaterial({ defines: D, uniforms: { map: { value: map && map.texture }, t: U.t, flick: U.flick, acc: U.acc, fogC: U.fogC, sh: U.sh, wv: U.wv, wc: U.wc }, vertexShader: VP, fragmentShader: GROUND_FRAG }));
    addProp(new THREE.PlaneGeometry(240, 240), gm, 0, FLOOR, 0, { r: [-Math.PI / 2, 0, 0] });
    const sky = addProp(new THREE.SphereGeometry(180, 32, 20), keep(new THREE.ShaderMaterial({ defines: D, side: THREE.BackSide, depthWrite: false, uniforms: { t: U.t, fogC: U.fogC, acc: U.acc }, vertexShader: 'varying vec3 vD;void main(){vD=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: SKY_FRAG })), 0, 0, 0); sky.renderOrder = -5; sky.frustumCulled = false; worldG.userData.sky = sky;
    props(high, low); motes(low);
    // finishing
    renderer.toneMappingExposure = W.exp; FINAL_U.exp.value = W.exp; FINAL_U.vig.value = W.vig; FINAL_U.tint.value.set(...W.tint); if (bloom) { bloom.strength = W.bloom[0]; bloom.threshold = W.bloom[1]; }
    matsDirty(); dirty.shadow = 3;
  }
  function props(high, low) {
    const path = (pts, seg) => new THREE.LatheGeometry(pts.map(p => new THREE.Vector2(p[0], p[1])), seg || 28);
    if (world === 0) {
      const brass = phys({ color: '#c98f35', roughness: .24, metalness: 1, envMapIntensity: 1.1 }), wax = phys({ color: '#f1e2c0', roughness: .5, emissive: '#ff9a3c', emissiveIntensity: .22 });
      const stick = [[0, 0], [.62, 0], [.64, .05], [.55, .10], [.22, .15], [.12, .28], [.16, .36], [.10, .46], [.09, .82], [.17, .90], [.11, .98], [.28, 1.08], [.30, 1.13], [.16, 1.14], [0, 1.14]];
      for (const [x, z, h] of [[7.7, 2.9, .85], [-7.7, 3.4, .62]]) {
        addProp(path(stick, 32), brass, x, FLOOR, z); addProp(path([[0, 0], [.13, 0], [.13, h - .03], [.10, h], [0, h - .02]], 20), wax, x, FLOOR + 1.12, z);
        const f = addProp(new THREE.PlaneGeometry(1.5, 1.5), keep(new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { t: U.t, s: { value: x } }, vertexShader: 'varying vec2 u;void main(){u=uv-.5;vec4 p=modelViewMatrix*vec4(0.,0.,0.,1.);p.xy+=position.xy;gl_Position=projectionMatrix*p;}', fragmentShader: `varying vec2 u;uniform float t,s;void main(){vec2 p=u*vec2(1.,1.);p.x+=sin(t*7.+s+p.y*9.)*.012*(p.y+.2);float w=.052*smoothstep(-.17,-.06,p.y)*smoothstep(.24,-.06,p.y);float f=smoothstep(w,w*.25,abs(p.x))*step(.001,w);float g=exp(-dot(p,p)*22.);float g2=exp(-dot(p,p)*70.);gl_FragColor=vec4(vec3(3.2,1.75,.62)*f+vec3(1.,.42,.12)*(g*.30+g2*.5)*smoothstep(.5,.35,length(u)),1.);}` })), x, FLOOR + 1.12 + h + .16, z); flames.push(f);
      }
      const covers = ['#4a1512', '#15302a', '#2a2140', '#5a3a16'].map(c => phys({ color: c, roughness: .55, clearcoat: .3, clearcoatRoughness: .4 })), pages = phys({ color: '#d8c49a', roughness: .9 });
      const book = (x, z, list) => { let y = FLOOR; for (const [w, h, d, c, r] of list) { const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = r; const a = new THREE.Mesh(keep(new RoundedBoxGeometry(w, h, d, 2, .03)), covers[c]); a.position.y = h / 2; const p = new THREE.Mesh(keep(new THREE.BoxGeometry(w - .06, h - .09, d + .012)), pages); p.position.set(.05, h / 2, 0); const s = new THREE.Mesh(keep(new THREE.BoxGeometry(w * .012, h + .008, d * .86)), brass); s.position.set(-w * .40, h / 2, 0); g.add(a, p, s); worldG.add(g); y += h; } };
      book(8.4, -1.8, [[1.9, .34, 2.5, 0, .25], [1.7, .28, 2.3, 1, -.1], [1.5, .24, 2.0, 3, .42]]); book(-8.6, -1.2, [[2.0, .36, 2.6, 2, -.3], [1.6, .26, 2.2, 0, .12]]);
    } else if (world === 1) {
      const glass = phys({ color: '#0b0f1e', roughness: .12, metalness: .4, flatShading: true, envMapIntensity: 1.4 }), wire = keep(new THREE.LineBasicMaterial({ color: C('#4fe3ff').multiplyScalar(1.6) })), wire2 = keep(new THREE.LineBasicMaterial({ color: C('#ff4fd2').multiplyScalar(1.6) }));
      for (let i = 0; i < 18; i++) { const a = i / 18 * 6.283 + .17, r = 9.6 + (i * 37 % 11) * .55, h = 1.6 + (i * 53 % 17) * .22, g = keep(new THREE.CylinderGeometry(.0, .5 + (i % 3) * .16, h, 5, 1)); const m = new THREE.Mesh(g, glass); m.position.set(Math.sin(a) * r, FLOOR + h * .46, Math.cos(a) * r); m.rotation.set(Math.cos(a) * .22, i, -Math.sin(a) * .22); m.add(new THREE.LineSegments(keep(new THREE.EdgesGeometry(g)), i % 4 ? wire : wire2)); worldG.add(m); }
    } else if (world === 2) {
      const stone = phys({ color: '#8d93a6', roughness: .55, envMapIntensity: .8 }), gold = phys({ color: '#d9a441', roughness: .28, metalness: 1 }), flute = new THREE.CylinderGeometry(.62, .72, 9, low ? 24 : 72, 1), P = flute.attributes.position;
      for (let i = 0; i < P.count; i++) { const x = P.getX(i), z = P.getZ(i), r = Math.hypot(x, z); if (r > .5) { const k = 1 - .07 * Math.pow(Math.abs(Math.sin(Math.atan2(z, x) * 9)), .6); P.setX(i, x * k); P.setZ(i, z * k); } } flute.computeVertexNormals(); keep(flute);
      const base = keep(path([[0, 0], [1.05, 0], [1.05, .28], [.95, .32], [1.0, .46], [.90, .58], [.78, .62], [.74, .8], [0, .8]], 40)), band = keep(new THREE.TorusGeometry(.78, .05, 10, 40).rotateX(Math.PI / 2));
      for (let i = 0; i < 10; i++) { const a = (i + .5) / 10 * 6.283, x = Math.sin(a) * 12.4, z = Math.cos(a) * 12.4; for (const [g, m, y] of [[flute, stone, FLOOR + 5.2], [base, stone, FLOOR], [band, gold, FLOOR + .84]]) { const q = new THREE.Mesh(g, m); q.position.set(x, y, z); worldG.add(q); } }
      const bowl = keep(path([[0, 0], [.34, 0], [.30, .1], [.10, .2], [.09, .8], [.36, .95], [.52, 1.2], [.46, 1.2], [.3, 1.02], [0, 1.0]], 28));
      for (const [x, z] of [[8, -7], [-8, -7], [8, 7], [-8, 7]]) { const b = new THREE.Mesh(bowl, gold); b.position.set(x, FLOOR, z); worldG.add(b); const f = addProp(new THREE.PlaneGeometry(2.2, 2.2), keep(new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { t: U.t, s: { value: x + z * 3 } }, vertexShader: 'varying vec2 u;void main(){u=uv-.5;vec4 p=modelViewMatrix*vec4(0.,0.,0.,1.);p.xy+=position.xy;gl_Position=projectionMatrix*p;}', fragmentShader: `varying vec2 u;uniform float t,s;void main(){vec2 p=u;p.x+=(sin(t*6.+s+p.y*11.)*.03+sin(t*9.7+s*2.+p.y*19.)*.018)*(p.y+.3);float w=.13*smoothstep(-.24,-.10,p.y)*smoothstep(.30,-.12,p.y);float f=smoothstep(w,w*.2,abs(p.x))*step(.001,w);gl_FragColor=vec4(vec3(2.6,1.15,.32)*f+vec3(1.,.42,.12)*exp(-dot(p,p)*20.)*.34*smoothstep(.5,.35,length(u)),1.);}` })), x, FLOOR + 1.65, z); flames.push(f); }
    } else {
      const ice = phys({ color: '#7fd8ea', roughness: .08, flatShading: true, envMapIntensity: 1.6, emissive: '#1d7a78', emissiveIntensity: .35, clearcoat: 1 }), snow = phys({ color: '#dcecf5', roughness: .9 });
      for (let i = 0; i < 7; i++) { const a = [1.25, 1.75, 2.35, 3.9, 4.55, 5.05, 5.75][i], r = 8.6 + (i * 31 % 7) * .42, cx = Math.sin(a) * r, cz = Math.cos(a) * r; for (let j = 0; j < 5; j++) { const h = .7 + ((i * 7 + j * 13) % 9) * .20, g = new THREE.CylinderGeometry(.02, .20 + j % 3 * .07, h, 6, 1), t = j * 1.26 + i; addProp(g, ice, cx + Math.sin(t) * .34, FLOOR + h * .42, cz + Math.cos(t) * .34, { r: [Math.cos(t) * .34, j, -Math.sin(t) * .34] }); } addProp(new THREE.SphereGeometry(1, 20, 10), snow, cx, FLOOR - .08, cz, { s: [1.25, .26, 1.0] }); }
    }
  }
  let moteU = null;
  function motes(low) {
    const [c, a, kind] = W.motes, n = low ? 60 : kind === 'snow' ? 320 : 170, g = keep(new THREE.BufferGeometry()), p = new Float32Array(n * 3), s = new Float32Array(n);
    for (let i = 0; i < n; i++) { p[i * 3] = rnd(-13, 13); p[i * 3 + 1] = rnd(0, 9); p[i * 3 + 2] = rnd(-11, 11); s[i] = Math.random(); } g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('s', new THREE.BufferAttribute(s, 1));
    const m = keep(new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: moteU = { t: U.t, c: { value: C(c) }, a: { value: a }, px: { value: 1 }, dir: { value: kind === 'snow' ? -.45 : kind === 'rise' ? .32 : .05 } }, vertexShader: 'attribute float s;uniform float t,px,dir;varying float k;void main(){vec3 p=position;p.y=mod(p.y+t*dir*(.5+s),9.)-.4;p.x+=sin(t*.31+s*40.)*.7;p.z+=cos(t*.27+s*70.)*.7;k=(.45+.55*sin(t*(.6+s)+s*90.))*smoothstep(-.4,.5,p.y)*smoothstep(8.6,6.5,p.y);vec4 q=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*q;gl_PointSize=px*(.035+.05*s*s)/-q.z;}', fragmentShader: 'uniform vec3 c;uniform float a;varying float k;void main(){gl_FragColor=vec4(c*a*k*smoothstep(.5,.0,length(gl_PointCoord-.5)),1.);}' }));
    const o = new THREE.Points(g, m); o.frustumCulled = false; o.renderOrder = 4; worldG.add(o);
  }

  /* ================= pieces ================= */
  const geoCache = {}, matCache = {}; const grainT = {};
  const segs = () => T === 'high' ? [48, 9] : T === 'mid' ? [30, 6] : [20, 4];
  function geo(type, flat) {
    const k = type + (flat ? 'f' : ''); if (geoCache[k]) return geoCache[k]; const [s, d] = segs();
    return geoCache[k] = pieceShape(type, flat ? 8 : s, flat ? 2 : d, flat);
  }
  const drop = g => { if (g) { g.body.dispose(); if (g.trim) g.trim.dispose(); } };
  function rimmed(m, col, k, pow) { m.onBeforeCompile = s => { s.uniforms.uRim = { value: C(col).multiplyScalar(k) }; s.uniforms.uPow = { value: pow }; s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uRim;uniform float uPow;').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance+=uRim*pow(1.-clamp(dot(normalize(vViewPosition),normal),0.,1.),uPow);'); }; return m; }
  function mats(set, color) {
    const k = set + color; if (matCache[k]) return matCache[k]; const w = color === 'w', low = T === 'low', P = (o) => new THREE.MeshPhysicalMaterial({ vertexColors: true, envMapIntensity: W.env * 1.25, ...o }); let body, trim;
    const gr = n => grainT[n] || (grainT[n] = bake(GRAIN_FRAG, low ? 256 : 512, { W: n }, { srgb: false, wrap: THREE.RepeatWrapping }));
    if (set === 'neon') {
      const c = w ? '#35dcff' : '#ff2fae';
      body = rimmed(P({ color: w ? '#0a2230' : '#260a1c', roughness: .16, metalness: .35, clearcoat: 1, clearcoatRoughness: .08 }), c, low ? 1.1 : 1.25, 2.7); trim = new THREE.MeshStandardMaterial({ color: '#000', emissive: c, emissiveIntensity: low ? 1.4 : 2.6 });
    } else if (set === 'block') {
      body = rimmed(P({ color: w ? '#e9e2d2' : '#3b4252', roughness: .82, metalness: 0, map: gr(1).texture, flatShading: true }), W.rim, .10, 3); trim = new THREE.MeshStandardMaterial({ color: w ? '#e8743b' : '#38c6b4', roughness: .5, flatShading: true });
    } else if (set === 'crystal') {
      const o = w ? { color: '#cfe6f5', attenuationColor: C('#7cc4f2') } : { color: '#7d4fd8', attenuationColor: C('#4a1fb0') };
      body = rimmed(P(T === 'high' ? { ...o, roughness: .05, transmission: .95, thickness: .55, ior: 1.52, attenuationDistance: w ? .9 : .40, clearcoat: 1, clearcoatRoughness: .04, envMapIntensity: .95, iridescence: .3 } : { color: o.color, roughness: .08, metalness: .05, clearcoat: 1, clearcoatRoughness: .05, transparent: true, opacity: w ? .72 : .84, envMapIntensity: 1.1 }), w ? '#9fd8ff' : '#a56bff', w ? .30 : .85, 2.4); trim = new THREE.MeshStandardMaterial({ color: w ? '#f3f7ff' : '#d9b8ff', roughness: .25, metalness: .8, envMapIntensity: 1.4, emissive: w ? '#5c8aa8' : '#7a45c8', emissiveIntensity: .5 });
    } else {
      body = rimmed(P({ color: w ? '#f6e3bd' : '#4a2a1c', roughness: w ? .38 : .30, metalness: 0, map: gr(0).texture, clearcoat: .75, clearcoatRoughness: .20 }), W.rim, w ? .05 : .30, 2.6); trim = new THREE.MeshStandardMaterial({ color: w ? '#e2ab45' : '#d4d8e0', roughness: .30, metalness: .85, envMapIntensity: 1.8, emissive: w ? '#a86a18' : '#5a6070', emissiveIntensity: .35 });
    }
    return matCache[k] = { body, trim };
  }
  function matsDirty() { for (const k in matCache) { matCache[k].body.dispose(); matCache[k].trim.dispose(); delete matCache[k]; } }
  function piece(set, color, type) {
    const g = new THREE.Group(), s = geo(type, set === 'block'), m = mats(set, color); g.userData.set = set; g.userData.type = type;
    for (const p of ['body', 'trim']) if (s[p]) { const o = new THREE.Mesh(s[p], m[p]); o.castShadow = o.receiveShadow = true; g.add(o); }
    if (type === 'N') for (const o of g.children) o.rotation.y = color === 'w' ? -.62 : Math.PI - .62;     // three-quarter turn toward the enemy, so the head still reads side-on
    return g;
  }

  /* ================= fx ================= */
  const NS = () => T === 'high' ? 240 : T === 'mid' ? 130 : 60, MAXS = 240, MAXP = 420;
  const shardM = new THREE.MeshStandardMaterial({ roughness: .35, flatShading: true, envMapIntensity: 1 }), shards = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(1, 0), shardM, MAXS); shards.frustumCulled = false; shards.count = 0; shards.setColorAt(0, C('#fff')); fxG.add(shards);
  const SH = []; let shardGlow = 0;
  const pp = new Float32Array(MAXP * 3), pc = new Float32Array(MAXP * 3), pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(pp, 3)); pg.setAttribute('color', new THREE.BufferAttribute(pc, 3)); pg.setDrawRange(0, 0);
  const sparkM = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { px: { value: 1 } }, vertexShader: 'attribute vec3 color;varying vec3 c;uniform float px;void main(){c=color;vec4 q=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*q;gl_PointSize=px*.075/-q.z;}', fragmentShader: `varying vec3 c;void main(){float r=length(gl_PointCoord-.5);gl_FragColor=vec4(c*(smoothstep(.5,.0,r)*.6+smoothstep(.16,.0,r)*1.6),1.);${TAIL}}` });
  const sparksO = new THREE.Points(pg, sparkM); sparksO.frustumCulled = false; sparksO.renderOrder = 6; fxG.add(sparksO); const SP = [];
  function spark(p, v, col, life, grav) { if (SP.length >= MAXP || (T === 'low' && Math.random() < .5)) return; SP.push({ x: p.x, y: p.y, z: p.z, vx: v.x, vy: v.y, vz: v.z, c: col, l: life, L: life, g: grav === undefined ? 6 : grav }); }
  const beams = [0, 1].map(() => { const m = new THREE.Mesh(new THREE.CylinderGeometry(.46, .46, 5, 28, 1, true), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { k: { value: 0 }, c: { value: C('#fff') }, t: U.t }, vertexShader: 'varying vec2 u;void main(){u=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}', fragmentShader: `varying vec2 u;uniform float k,t;uniform vec3 c;void main(){float s=.6+.4*sin(u.x*44.+t*3.)*sin(u.x*19.-t*5.);gl_FragColor=vec4(c*k*s*pow(1.-u.y,1.7),1.);${TAIL}}` })); m.visible = false; m.renderOrder = 5; fxG.add(m); return m; });
  let wi = 0, kick = 0, flash = 0, boomK = 0, pulse = 0, desat = 0, desatT = 0, bi = 0;
  function wave(p, col, s) { const i = wi++ % 3; U.wv.value[i].set(p.x, p.z, 0, s); U.wc.value[i].set(col); }
  function light(p, col, k) { boom.position.set(p.x, p.y + .9, p.z); boom.color.set(col); boomK = k; }
  function beam(p, col) { const b = beams[bi++ % 2]; b.position.set(p.x, TOP + 2.5, p.z); b.material.uniforms.c.value.set(col); b.userData.k = 1.5; b.visible = true; }
  const tintOf = (set, c) => set === 'neon' ? (c === 'w' ? '#35dcff' : '#ff2fae') : set === 'crystal' ? (c === 'w' ? '#cfeeff' : '#a56bff') : set === 'block' ? (c === 'w' ? '#e9e2d2' : '#566076') : (c === 'w' ? '#f0d7a6' : '#5a3220');
  const fx = {
    // a piece set down: dust ring, weight decides how much of the board feels it
    land(p, type, hard) {
      const k = ({ P: .35, N: .6, B: .5, R: .7, Q: .85, K: .8 })[type] || .5, s = hard ? 1.5 : 1; wave(p, W.accent, k * .34 * s); kick = Math.max(kick, k * .05 * s);
      for (let i = 0, n = Math.round((8 + 14 * k) * s); i < n; i++) { const a = Math.random() * 6.283, r = BASE_R[type] || .3, v = rnd(.7, 1.9) * (.6 + k); spark({ x: p.x + Math.cos(a) * r, y: TOP + .03, z: p.z + Math.sin(a) * r }, { x: Math.cos(a) * v, y: rnd(.1, .8), z: Math.sin(a) * v }, C(W.accent).multiplyScalar(rnd(.12, .42)), rnd(.25, .6), 2); }
    },
    // the taken piece breaks along its own shape: shards start where its surface was
    shatter(mesh, from, type) {
      const { set, type: vt } = mesh.userData, color = mesh.userData.color, g = geo(vt, set === 'block').body.attributes.position, big = ({ P: .7, N: 1, B: .95, R: 1.05, Q: 1.35, K: 1.5 })[vt] || 1, n = Math.round(NS() * .38 * big), base = C(tintOf(set, color)), p = mesh.position, dir = new V3(p.x - from.x, 0, p.z - from.z).normalize();
      shardM.roughness = set === 'crystal' || set === 'neon' ? .08 : .45; shardM.metalness = set === 'crystal' ? .3 : 0; shardM.emissive.set(tintOf(set, color)); shardGlow = set === 'neon' ? 1.8 : set === 'crystal' ? .35 : .02;
      while (SH.length > MAXS - n) SH.shift();
      for (let i = 0; i < n; i++) { const j = Math.random() * g.count | 0, x = g.getX(j), y = g.getY(j), z = g.getZ(j), out = Math.hypot(x, z) + .02, f = rnd(1.2, 4.2), col = base.clone().multiplyScalar(rnd(.65, 1.2)); SH.push({ p: new V3(p.x + x * .9, p.y + y, p.z + z * .9), v: new V3(x / out * rnd(.6, 2.4) + dir.x * f, rnd(1.2, 4.6) * (.5 + y * .7), z / out * rnd(.6, 2.4) + dir.z * f), r: new V3(rnd(0, 6), rnd(0, 6), rnd(0, 6)), w: new V3(rnd(-14, 14), rnd(-14, 14), rnd(-14, 14)), s: rnd(.030, .085) * (T === 'low' ? 1.5 : 1.08), sx: rnd(.5, 1.5), c: col, l: rnd(1.3, 2.3) }); }
      const hot = set === 'neon' || set === 'crystal' ? tintOf(set, color) : W.accent; for (let i = 0; i < 46 * big; i++) { const a = Math.random() * 6.283, v = rnd(1, 5.5); spark({ x: p.x, y: p.y + rnd(.1, .8), z: p.z }, { x: Math.cos(a) * v + dir.x * 2, y: rnd(.5, 5), z: Math.sin(a) * v + dir.z * 2 }, C(hot).multiplyScalar(rnd(.6, 2.2)), rnd(.3, .9), 8); }
      wave(p, hot, .9 * big); light(p, hot, 26 * big); kick = Math.max(kick, .13 * big); flash = Math.max(flash, .16 * big);
    },
    promote(p) { beam(p, W.accent); wave(p, W.accent, 1.2); light(p, W.accent, 34); kick = .10; flash = .3; for (let i = 0; i < 110; i++) { const a = Math.random() * 6.283, r = rnd(.1, .5); spark({ x: p.x + Math.cos(a) * r, y: rnd(.1, 1.4), z: p.z + Math.sin(a) * r }, { x: Math.cos(a) * .5, y: rnd(1.5, 5.5), z: Math.sin(a) * .5 }, C(i % 3 ? W.accent : '#ffffff').multiplyScalar(rnd(.7, 2.2)), rnd(.6, 1.6), 1); } },
    castle(a, b) { wave({ x: (a.x + b.x) / 2, z: a.z }, W.accent, .8); kick = Math.max(kick, .08); },
    check(p) { wave(p, '#ff2a18', 1.3); light(p, '#ff3a20', 16); pulse = 1; kick = Math.max(kick, .07); },
    mate(p, won) {
      const c = won ? W.accent : '#ff2a18'; wave(p, c, 2); light(p, c, 46); kick = .24; flash = .55; pulse = won ? 0 : 1; desatT = won ? 0 : .55;
      for (let i = 0; i < 120; i++) { const a = Math.random() * 6.283, v = rnd(1, 4.5); spark({ x: p.x, y: TOP + .1, z: p.z }, { x: Math.cos(a) * v, y: rnd(1, 6), z: Math.sin(a) * v }, C(c).multiplyScalar(rnd(.6, 2)), rnd(.6, 1.6), 6); }
    },
    party() { const cs = [W.accent, '#ffffff', '#ffd24a', W.rim], x = rnd(-3.6, 3.6), z = rnd(-3.6, 3.6), y = rnd(2.2, 3.8), c = cs[Math.random() * 4 | 0]; light({ x, y, z }, c, 12); for (let i = 0; i < 64; i++) { const a = Math.random() * 6.283, b = Math.acos(rnd(-1, 1)), v = rnd(1.8, 3.4); spark({ x, y, z }, { x: Math.sin(b) * Math.cos(a) * v, y: Math.cos(b) * v, z: Math.sin(b) * Math.sin(a) * v }, C(c).multiplyScalar(rnd(.6, 2.2)), rnd(.6, 1.4), 2.2); } },
    kick(k) { kick = Math.max(kick, k); },
    clear() { SH.length = SP.length = 0; desatT = desat = pulse = flash = kick = 0; },
  };
  function step(dt) {
    let n = 0;
    for (let i = SH.length - 1; i >= 0; i--) {
      const s = SH[i]; s.l -= dt; if (s.l <= 0) { SH.splice(i, 1); continue; }
      s.v.y -= 13 * dt; s.p.addScaledVector(s.v, dt); const on = Math.abs(s.p.x) < 4.8 && Math.abs(s.p.z) < 4.8, fl = (on ? TOP : FLOOR) + s.s * .35;
      if (s.p.y < fl && (on || s.p.y < FLOOR + .1)) { s.p.y = fl; if (s.v.y < -.6) { s.v.y *= -.36; s.w.multiplyScalar(.6); } else { s.v.y = 0; s.w.multiplyScalar(Math.max(0, 1 - 9 * dt)); } const f = Math.max(0, 1 - 5 * dt); s.v.x *= f; s.v.z *= f; }
      s.r.addScaledVector(s.w, dt);
    }
    for (const s of SH) { const k = s.s * Math.min(1, s.l * 2.4); M.compose(s.p, Q.setFromEuler(E.set(s.r.x, s.r.y, s.r.z)), S0.set(k * s.sx, k, k * 1.3)); shards.setMatrixAt(n, M); shards.setColorAt(n++, s.c); }
    shards.count = n; if (n) { shards.instanceMatrix.needsUpdate = true; shards.instanceColor.needsUpdate = true; } shardM.emissiveIntensity = shardGlow;
    n = 0; for (let i = SP.length - 1; i >= 0; i--) { const s = SP[i]; s.l -= dt; if (s.l <= 0) { SP[i] = SP[SP.length - 1]; SP.pop(); continue; } s.vy -= s.g * dt; const f = Math.max(0, 1 - 1.4 * dt); s.vx *= f; s.vz *= f; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; if (s.y < TOP && Math.abs(s.x) < 4.8 && Math.abs(s.z) < 4.8) { s.y = TOP; s.vy *= -.4; } }
    for (const s of SP) { const k = Math.pow(s.l / s.L, 1.3); pp[n * 3] = s.x; pp[n * 3 + 1] = s.y; pp[n * 3 + 2] = s.z; pc[n * 3] = s.c.r * k; pc[n * 3 + 1] = s.c.g * k; pc[n * 3 + 2] = s.c.b * k; n++; }
    pg.setDrawRange(0, n); if (n) { pg.attributes.position.needsUpdate = true; pg.attributes.color.needsUpdate = true; }
    for (const w of U.wv.value) { w.z += dt; if (w.z > 3) w.w = 0; }
    for (const b of beams) if (b.visible) { b.userData.k *= Math.exp(-2.3 * dt); b.material.uniforms.k.value = b.userData.k; b.visible = b.userData.k > .02; }
    kick *= Math.exp(-7 * dt); flash *= Math.exp(-6 * dt); boomK *= Math.exp(-6.5 * dt); pulse *= Math.exp(-1.7 * dt); desat += (desatT - desat) * Math.min(1, dt * 1.6); boom.intensity = boomK;
  }

  /* ================= post ================= */
  let composer = null, bloom = null, final = null; const FINAL_U = THREE.UniformsUtils.clone(FINAL.uniforms);
  function buildPost() {
    if (composer) { composer.dispose(); bloom.dispose(); composer = bloom = null; } if (T === 'low') return;
    const s = renderer.getDrawingBufferSize(new THREE.Vector2()); composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(s.x, s.y, { type: THREE.HalfFloatType, samples: T === 'high' ? 4 : 2 }));
    composer.addPass(new RenderPass(scene, camera)); bloom = new UnrealBloomPass(new THREE.Vector2(s.x, s.y), .4, .55, .9); composer.addPass(bloom);
    final = new ShaderPass(FINAL); final.uniforms = final.material.uniforms = FINAL_U; composer.addPass(final);
  }
  function resize() {
    const w = window.innerWidth, h = window.innerHeight, s = renderer.getDrawingBufferSize(new THREE.Vector2());
    if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); const k = T === 'high' ? 1 : .5; bloom.setSize(s.x * k, s.y * k); }
    FINAL_U.asp.value = w / h; const px = s.y / (2 * Math.tan(camera.fov * Math.PI / 360)); sparkM.uniforms.px.value = px * 1.15; if (moteU) moteU.px.value = px;
  }
  function setTier(t) {
    T = t; matsDirty(); for (const k in geoCache) { drop(geoCache[k]); delete geoCache[k]; }
    renderer.shadowMap.enabled = t !== 'low'; renderer.shadowMap.type = t === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap; key.castShadow = t !== 'low'; key.shadow.mapSize.setScalar(t === 'high' ? 2048 : 1024); if (key.shadow.map) { key.shadow.map.dispose(); key.shadow.map = null; }
    renderer.toneMapping = THREE.ACESFilmicToneMapping; buildPost(); if (wkey) setWorld(wkey); resize();
  }
  function tick(dt) {
    time += dt; U.t.value = time; const fl = world === 0 ? .90 + .06 * Math.sin(time * 9.1) + .05 * Math.sin(time * 14.7 + 1) + .03 * Math.sin(time * 23.3) : 1; U.flick.value = fl; key.intensity = (key.userData.i || 1) * (world === 0 ? .94 + .06 * fl : 1);
    step(dt); if (worldG.userData.sky) worldG.userData.sky.position.copy(camera.position);
    FINAL_U.t.value = time; FINAL_U.pulse.value = pulse; FINAL_U.desat.value = desat; FINAL_U.flash.value = flash;
  }
  renderer.info.autoReset = false;                                                          // stats() counts a whole frame, not its last pass
  function render() { renderer.info.reset(); if (dirty.shadow > 0) { dirty.shadow--; renderer.shadowMap.needsUpdate = true; } if (moteU && moteU.px.value === 1) resize(); if (composer) composer.render(); else renderer.render(scene, camera); }
  setTier(tier);
  return { setWorld, setTier, piece, setMarks, setBlobs, fx, tick, render, resize, HEIGHT, BASE_R,
    shadowDirty() { dirty.shadow = Math.max(dirty.shadow, 2); }, get shake() { return kick; }, get world() { return wkey; }, get accent() { return W.accent; },
    stats: () => ({ tier: T, world: wkey, calls: renderer.info.render.calls, tris: renderer.info.render.triangles, geos: renderer.info.memory.geometries, tex: renderer.info.memory.textures, shards: SH.length, sparks: SP.length }) };
}
