// SPDX-License-Identifier: Apache-2.0
/** Synthetic articulated chassis. Extend steer-moving-axle's no-slip equation
 * (Li et al., Sensors 25(4), 1135, Eq. 1) to closed cells of a piecewise
 * quadratic command. H = F − a u(θ), R = H − b u(θ−γ), F' = v u(θ).
 * Projecting R' onto the rear lateral direction gives
 *   θ' = (v sin γ + b γ')/(b + a cos γ).
 * Primes here are per leg fraction, NOT per second. The denominator is
 * positive throughout the supported hinge sector. No pose resets at knots.
 */
import { canonicalJson, copyPlainData, sha384Digest } from "@permitzip/bim-kernel";
import { add, sub, scale, mul, recip, pt, sqr, sqrtI, type I } from "./interval";
import { steerSin as sin, steerCos as cos } from "./steer-sweep";
import { isSteerArray } from "./steer-shape";
import type { SteerRect } from "./vehicle-steer-types";

type Triple = readonly [number, number, number];
export interface ArticulatedYardLeg {
  readonly ms: number;
  /** Bernstein controls, not interpolation samples. Angles are front minus rear. */
  readonly mrad: Triple;
  readonly mmPerSec: Triple;
}
export interface ArticulatedYardInput {
  readonly frontMm: number;
  readonly rearMm: number;
  readonly front: SteerRect;
  readonly rear: SteerRect;
  readonly limitMrad: number;
  readonly maxDiameterMm: number;
  readonly legs: readonly ArticulatedYardLeg[];
  readonly posts: readonly {id:string; rect:SteerRect}[];
  readonly budget: number;
}
const n=64;
const assumptions = [
  "Front axle starts at (0,0) facing +X. Left is +Y. Ideal planar rolling at both axle centres.",
  "Piecewise quadratic steering and signed front speed. Continuous hinge, no slew-rate or load check.",
  "Only declared rigid rectangles versus static posts. No self, link, tyre, slip or site claims.",
  "Minimum steady wall-to-wall diameter over permitted locks for midpoint-bounded lateral offsets, not a circle fitted to the transient route.",
];
type Pose = readonly [I,I,I];
type Hit = {ms:number;body:"front"|"rear";post:string;pointMm:readonly [number,number]};
type Status = "met"|"short"|"not proven";
type Stop = "hinge-jump"|"hinge-stop"|"budget"|"unresolved-overlap"|"contact"|null;
const integer=(x:number,max:number)=>Number.isInteger(x)&&Math.abs(x)<=max;
const ownKeys=(v:unknown,keys:string):boolean=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(" ")===keys;
const invalid=():never=>{throw new RangeError("Articulated yard input outside the integer command contract");};
const rect=(r:SteerRect)=>isSteerArray(r)&&r.length===4&&r.every(v=>integer(v,1e7))&&r[0]<r[1]&&r[2]<r[3];
const triple=(v:Triple,m:number)=>isSteerArray(v)&&v.length===3&&v.every(x=>integer(x,m));
function validate(f:ArticulatedYardInput){
  if(!(ownKeys(f,"budget front frontMm legs limitMrad maxDiameterMm posts rear rearMm")&&[f.frontMm,f.rearMm].every(v=>integer(v,10000)&&v>=100)&&
    integer(f.limitMrad,1200)&&f.limitMrad>0&&integer(f.maxDiameterMm,1e8)&&f.maxDiameterMm>0&&
    [f.front,f.rear].every(r=>rect(r)&&r[2]<=0&&r[3]>=0)&&
    Math.abs(f.front[2]+f.front[3])<=2*f.rearMm&&Math.abs(f.rear[2]+f.rear[3])<=2*f.frontMm&&
    f.front[0]<=f.frontMm&&f.frontMm<=f.front[1]&&f.rear[0]<=-f.rearMm&&-f.rearMm<=f.rear[1]&&
    integer(f.budget,1024)&&f.budget>=0&&isSteerArray(f.legs)&&f.legs.length>0&&f.legs.length<=16&&
    f.legs.every(l=>ownKeys(l,"mmPerSec mrad ms")&&integer(l.ms,10000)&&l.ms>0&&triple(l.mrad,1800)&&triple(l.mmPerSec,5000))&&
    isSteerArray(f.posts)&&f.posts.length<=32&&f.posts.every(o=>ownKeys(o,"id rect")&&typeof o.id==="string"&&/^[\w.-]{1,64}$/u.test(o.id)&&rect(o.rect))&&new Set(f.posts.map(p=>p.id)).size===f.posts.length))
    invalid();
}

// Extrema at endpoints and the single possible internal derivative zero.
// Rational cross products under the integer input caps are exact (< 2^53).
function steering(f:ArticulatedYardInput){
  let peak={leg:0,uNum:0,uDen:1,mradNum:0,mradDen:1};
  for(const [leg,{mrad:[a,b,c]}] of f.legs.entries()){
    if(leg&&f.legs[leg-1]?.mrad[2]!==a)return {status:"not proven" as const,jumpAt:leg,peak:null};
    const visit=(p:number,q:number)=>{
      const v=a*(q-p)**2+2*b*p*(q-p)+c*p*p;
      // At the vertex v/q² reduces to an integer divided by q.
      if(Math.abs(v/q)*peak.mradDen>Math.abs(peak.mradNum)*q)peak={leg,uNum:p,uDen:q,mradNum:v/q,mradDen:q};
    };
    visit(0,1); visit(1,1);
    const d=a-2*b+c,p=(a-b)*Math.sign(d);
    if(p>0&&p<Math.abs(d))visit(p,Math.abs(d));
  }
  const status:Status=Math.abs(peak.mradNum)>f.limitMrad*peak.mradDen?"short":"met";
  return {status,jumpAt:null,peak};
}
const mm=(r:I):I=>[Math.floor(r[0]-1e-6),Math.ceil(r[1]+1e-6)];
const milli=(x:I)=>mul(x,recip(pt(1000)));
/** In the two hinge frames the common steady ICR is (a, ±Rf), (−b, ±Rr).
 * For |γ|≤1.2, the front ICR radius is at least the rear axle span and
 * the rear radius is at least the front axle span. The lateral midpoint
 * guards make the opposite lateral endpoint farthest for either sign.
 * Radius decreases with |γ|, so both farthest corner distances decrease.
 * The smaller full-lock outer diameter is the global steady minimum. */
function circle(f:ArticulatedYardInput){
  const g=milli(pt(f.limitMrad)),s=sin(g),c=cos(g);
  const rf=mul(add(pt(f.rearMm),scale(f.frontMm,c)),recip(s));
  const rr=mul(add(pt(f.frontMm),scale(f.rearMm,c)),recip(s));
  const lock=(sign:number):I=>{
    let low=0,high=0;
    for(const [body,axle,r] of [[f.front,f.frontMm,rf],[f.rear,-f.rearMm,rr]] as const){
      for(const x of [body[0],body[1]])for(const y of [body[2],body[3]]){
        const d=scale(2,sqrtI(add(sqr(pt(x-axle)),sqr(sub(pt(y),scale(sign,r))))));
        low=Math.max(low,d[0]);high=Math.max(high,d[1]);
      }
    }
    return [low,high];
  };
  const left=lock(1),right=lock(-1);
  const minimum:I=[Math.min(left[0],right[0]),Math.min(left[1],right[1])];
  const status:Status=minimum[1]<=f.maxDiameterMm?"met":minimum[0]>f.maxDiameterMm?"short":"not proven";
  return {status,leftMm:mm(left),rightMm:mm(right),minimumMm:mm(minimum),
    rearInwardMm:f.frontMm===f.rearMm?[0,0]:mm(sub(rf,rr))};
}

// On [u,w], the three restricted Bernstein controls are B(u,u), B(u,w),
// B(w,w). All blossom products here are exactly representable dyadics.
function control([a,b,c]:Triple,u:number,w:number):I{
  const B=(x:number,y:number)=>a*(1-x)*(1-y)+b*(x+y-2*x*y)+c*x*y;
  const v=[B(u,u),B(u,w),B(w,w)];
  return [Math.min(...v),Math.max(...v)];
}
function advance(f:ArticulatedYardInput,l:ArticulatedYardLeg,k:number,p:Pose){
  const u=k/n,w=(k+1)/n,g=milli(control(l.mrad,u,w));
  const [a,b,c]=l.mrad,der=(x:number)=>2*((b-a)*(1-x)+(c-b)*x);
  const dg=milli([Math.min(der(u),der(w)),Math.max(der(u),der(w))]);
  const v=mul(control(l.mmPerSec,u,w),milli(pt(l.ms)));
  const yawRate=mul(add(mul(v,sin(g)),scale(f.rearMm,dg)),recip(add(pt(f.rearMm),scale(f.frontMm,cos(g)))));
  const dt:I=[0,1/n], theta=add(p[2],mul(dt,yawRate));
  const dx=mul(v,cos(theta)),dy=mul(v,sin(theta));
  const span:Pose=[add(p[0],mul(dt,dx)),add(p[1],mul(dt,dy)),theta];
  const end:Pose=[add(p[0],scale(1/n,dx)),add(p[1],scale(1/n,dy)),add(p[2],scale(1/n,yawRate))];
  return {span,end,g};
}
function frame(f:ArticulatedYardInput,[x,y,t]:Pose,g:I){
  const c=cos(t),s=sin(t),r=sub(t,g);
  return {x:sub(x,scale(f.frontMm,c)),y:sub(y,scale(f.frontMm,s)),front:[c,s] as const,rear:[cos(r),sin(r)] as const};
}
function knot(f:ArticulatedYardInput,p:Pose,g:I){
  const h=frame(f,p,g);
  return {frontMm:[mm(p[0]),mm(p[1])],rearMm:[mm(sub(h.x,scale(f.rearMm,h.rear[0]))),mm(sub(h.y,scale(f.rearMm,h.rear[1])))],
    yawMrad:mm(scale(1000,p[2]))};
}
const outside=(v:I,r:SteerRect,j:0|2)=>v[1]<r[j]||v[0]>r[j===0?1:3];
const inside=(v:I,r:SteerRect,j:0|2)=>v[0]>r[j]&&v[1]<r[j===0?1:3];
function clear(f:ArticulatedYardInput,p:Pose,g:I){
  const h=frame(f,p,g);
  for(const id of ["front","rear"] as const){
    const [c,s]=h[id],r=f[id],a:I=[r[0],r[1]],b:I=[r[2],r[3]];
    const x=add(h.x,sub(mul(a,c),mul(b,s))),y=add(h.y,add(mul(a,s),mul(b,c)));
    for(const {rect:o} of f.posts){
      if(outside(x,o,0)||outside(y,o,2))continue;
      const dx=sub([o[0],o[1]],h.x),dy=sub([o[2],o[3]],h.y);
      if(!outside(add(mul(dx,c),mul(dy,s)),r,0)&&!outside(sub(mul(dy,c),mul(dx,s)),r,2))return false;
    }
  }
  return true;
}
function witness(f:ArticulatedYardInput,p:Pose,g:I,ms:number):Hit|null{
  const h=frame(f,p,g);
  for(const o of f.posts){
    const [l,r,b,t]=o.rect,x=(l+r)/2,y=(b+t)/2,dx=sub(pt(x),h.x),dy=sub(pt(y),h.y);
    for(const body of ["front","rear"] as const){
      const [c,s]=h[body];
      if(inside(add(mul(dx,c),mul(dy,s)),f[body],0)&&inside(sub(mul(dy,c),mul(dx,s)),f[body],2))
        return {ms,body,post:o.id,pointMm:[x,y]};
    }
  }
  return null;
}

const sha=(v:unknown)=>sha384Digest(new TextEncoder().encode(canonicalJson(v)));
export function proveArticulatedYard(data:ArticulatedYardInput){
  const f=copyPlainData(data,invalid,{depth:12,entries:2048,characters:16384});validate(f);
  const {posts:items,...input}=f,hinge=steering(f),turning=circle(f);
  let stop:Stop=hinge.jumpAt!==null?"hinge-jump":hinge.status==="short"?"hinge-stop":null;
  let p:Pose=[pt(0),pt(0),pt(0)],elapsed=0,clearMs=0,cells=0,hit:Hit|null=null;
  const knots:ReturnType<typeof knot>[]=[];
  if(!stop){
    outer:for(const l of f.legs){
      for(let k=0;k<n;k++){
        if(cells>=f.budget){stop??="budget";break outer;}
        const {span,end,g}=advance(f,l,k,p);
        if(!stop&&!clear(f,span,g))stop="unresolved-overlap";
        if(stop){
          hit=witness(f,p,milli(control(l.mrad,k/n,k/n)),elapsed);
          if(hit){stop="contact";break outer;}
        }
        p=end;elapsed+=l.ms/n;cells++;
        if(!stop)clearMs=elapsed;
        if(k+1===n)knots.push(knot(f,p,milli(pt(l.mrad[2]))));
        if(stop&&k+1===n){
          hit=witness(f,p,milli(pt(l.mrad[2])),elapsed);
          if(hit){stop="contact";break outer;}
        }
      }
    }
  }
  const travel={input,requestedMs:[0,f.legs.reduce((s,l)=>s+l.ms,0)],integratedMs:elapsed,hinge,turning,knots};
  const obstacles={items,clearMs:clearMs?[0,clearMs]:null,stop,hit,verdict:hit?"Blocked" as const:stop?"Not proven" as const:"Clear" as const};
  const {knots:_poses,turning:_bounds,...claims}=travel;
  const {hit:_point,...answer}=obstacles;
  const head={schema:"mutiny.spatial/2",kind:"articulated-yard",assumptions:[...assumptions],
    travelDigest:sha({...claims,turning:turning.status}),obstacleDigest:sha({...answer,hit:hit?[hit.body,hit.post]:null})};
  return {...head,travel,obstacles,digest:sha(head),storedDigest:sha({...head,travel,obstacles})};
}
export type ArticulatedYardReceipt=ReturnType<typeof proveArticulatedYard>;
