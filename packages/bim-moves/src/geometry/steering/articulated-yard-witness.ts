// SPDX-License-Identifier: Apache-2.0
/** Independent wire reader. R20 adjacent-float arithmetic and separate trig
 * recurrence; re-integrate the program from the command, never from claimed
 * poses or AABBs. No use of submitted poses as premises. */
import { canonicalJson, copyPlainData, sha384Digest } from "@permitzip/bim-kernel";
/** Only data hygiene and digests are shared; all geometry is replayed independently. */
const sha = (part: unknown) => sha384Digest(new TextEncoder().encode(canonicalJson(part)));
function present<T>(value:T|undefined|null):T {
  if(value===undefined||value===null)throw new Error("Missing internal replay value");
  return value;
}
type Iv = readonly [number, number];
type Pt = readonly [number, number];
type V2 = readonly [Iv, Iv];

const { isInteger } = Number;
const { min, max, abs, floor, ceil, round } = Math;
const f64 = new Float64Array(1), u64 = new BigUint64Array(f64.buffer);
function nextUp(x: number): number {
  if (Number.isNaN(x) || x === Infinity) return x;
  if (x === 0) return Number.MIN_VALUE;
  f64[0] = x;
  u64[0] = present(u64[0]) + (x > 0 ? 1n : -1n);
  return present(f64[0]);
}
const nextDown = (x: number) => -nextUp(-x);
const widen = (l: number, h: number): Iv => [nextDown(l), nextUp(h)];
const pt = (x: number): Iv => [x, x];
const ZERO: Iv = [0, 0], ONE: Iv = [1, 1], UNIT: Iv = [-1, 1];
const zero = (a: Iv) => a[0] === 0 && a[1] === 0;
const add = (a: Iv, b: Iv): Iv => zero(a) ? b : zero(b) ? a : widen(a[0] + b[0], a[1] + b[1]);
const neg = (a: Iv): Iv => [-a[1], -a[0]];
const sub = (a: Iv, b: Iv): Iv => add(a, neg(b));
function mul(a: Iv, b: Iv): Iv {
  if (zero(a) || zero(b)) return ZERO;
  if (a[0] === 1 && a[1] === 1) return b;
  if (b[0] === 1 && b[1] === 1) return a;
  const p = a[0] * b[0], q = a[0] * b[1], r = a[1] * b[0], s = a[1] * b[1];
  return widen(min(p, q, r, s), max(p, q, r, s));
}
function div(a: Iv, b: Iv): Iv {
  return b[0] > 0 || b[1] < 0 ? mul(a, widen(1 / b[1], 1 / b[0])) : [-Infinity, Infinity];
}
function sq(a: Iv): Iv {
  const l = a[0] * a[0], h = a[1] * a[1];
  return [a[0] <= 0 && a[1] >= 0 ? 0 : max(0, nextDown(min(l, h))), nextUp(max(l, h))];
}
const apart = (a: Iv, b: Iv) => a[1] < b[0] || b[1] < a[0];

// The binary64 lower endpoint is the double below pi; its successor is above.
const PI: Iv = [3.141592653589793, 3.1415926535897936];
const QUARTER_TURN: Iv = [PI[0] / 2, PI[1] / 2];
const TRIG_LIMIT = 2 ** 20;
const TAYLOR_TAIL: Iv = [-(2 ** -60), 2 ** -60];

function trigReduced(x: Iv): V2 {
  // Through degree 19 (sin) and 20 (cos), evaluated with interval
  // coefficients in Horner form. At |x| <= 1 the alternating remainder
  // is <= 1/21! or 1/22!, respectively, both < 2^-60.
  const x2 = sq(x);
  let s = ONE, c = ONE;
  for (let i = 9; i >= 1; i--) s = sub(ONE, div(mul(x2, s), pt(2 * i * (2 * i + 1))));
  for (let i = 10; i >= 1; i--) c = sub(ONE, div(mul(x2, c), pt((2 * i - 1) * (2 * i))));
  return [add(mul(x, s), TAYLOR_TAIL), add(c, TAYLOR_TAIL)];
}
function trigPoint(x: number): V2 {
  if (x === 0) return [ZERO, ONE];
  if (!(abs(x) <= TRIG_LIMIT)) return [UNIT, UNIT];
  const q = round(x / QUARTER_TURN[0]), r = sub(pt(x), mul(pt(q), QUARTER_TURN));
  if (!(r[0] >= -1 && r[1] <= 1)) return [UNIT, UNIT];
  const [s, c] = trigReduced(r);
  switch (((q % 4) + 4) % 4) {
    case 0: return [s, c];
    case 1: return [c, neg(s)];
    case 2: return [neg(s), neg(c)];
    default: return [neg(c), s];
  }
}
function trig(t: Iv): V2 {
  // The steering wire format uses the full range from six radians onward.
  if (!(abs(t[0]) <= TRIG_LIMIT && abs(t[1]) <= TRIG_LIMIT && t[1] - t[0] < 6)) return [UNIT, UNIT];
  const [sl, cl] = trigPoint(t[0]), [sh, ch] = trigPoint(t[1]);
  const s = [max(-1, min(sl[0], sh[0])), min(1, max(sl[1], sh[1]))] as [number, number];
  const c = [max(-1, min(cl[0], ch[0])), min(1, max(cl[1], ch[1]))] as [number, number];
  // Divide by an enclosure of pi/2. Any critical quarter-turn k lies
  // at an integer in this quotient, including peaks at a closed endpoint.
  const q = div(t, QUARTER_TURN);
  for (let k = ceil(q[0]); k <= floor(q[1]); k++) {
    switch (((k % 4) + 4) % 4) {
      case 0: c[1] = 1; break;
      case 1: s[1] = 1; break;
      case 2: c[0] = -1; break;
      case 3: s[0] = -1; break;
    }
  }
  return [s, c];
}
type Rect = readonly [number, number, number, number];
type Dict = Record<string,unknown>;
const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
const record=(o:unknown,keys:string):o is Dict=>!!o&&typeof o==="object"&&!Array.isArray(o)&&
  Object.keys(o).sort().join(" ")===keys.split(" ").sort().join(" ");
const int=(x:unknown,cap:number,low=-cap):x is number=>typeof x==="number"&&isInteger(x)&&x>=low&&x<=cap;
const box=(r:unknown):r is Rect=>Array.isArray(r)&&r.length===4&&int(r[0],1e7)&&int(r[1],1e7)&&int(r[2],1e7)&&int(r[3],1e7)&&r[0]<r[1]&&r[2]<r[3];
const triple=(r:unknown,n:number):r is readonly [number,number,number]=>Array.isArray(r)&&r.length===3&&r.every(v=>int(v,n));
const band=(i:Iv):Iv=>[floor(i[0]-1e-6),ceil(i[1]+1e-6)];
const milli=(x:Iv)=>div(x,pt(1000));
const assumptions=[
  "Front axle starts at (0,0) facing +X. Left is +Y. Ideal planar rolling at both axle centres.",
  "Piecewise quadratic steering and signed front speed. Continuous hinge, no slew-rate or load check.",
  "Only declared rigid rectangles versus static posts. No self, link, tyre, slip or site claims.",
  "Minimum steady wall-to-wall diameter over permitted locks for midpoint-bounded lateral offsets, not a circle fitted to the transient route.",
];
type Command={ms:number;angle:readonly [number,number,number];speed:readonly [number,number,number]};
// Stationary point in power basis. At u=-B/(2A), q=C+B*u/2.
function checkLock(legs:Command[],limit:number){
  let peak={leg:0,uNum:0,uDen:1,mradNum:0,mradDen:1};
  for(let j=0;j<legs.length;j++){
    const [x,y,z]=present(legs[j]).angle;
    if(j&&present(legs[j-1]).angle[2]!==x)return {status:"not proven",jumpAt:j,peak:null};
    const A=x+z-2*y,B=y-x,d=abs(A),t=-B*Math.sign(A);
    const values=[[0,1,x],[1,1,z]];
    if(0<t&&t<d)values.push([t,d,x*d+B*t]);
    for(const v of values){
      if(abs(present(v[2]))*peak.mradDen>abs(peak.mradNum)*present(v[1]))
        peak={leg:j,uNum:present(v[0]),uDen:present(v[1]),mradNum:present(v[2]),mradDen:present(v[1])};
    }
  }
  return {status:abs(peak.mradNum)<=limit*peak.mradDen?"met":"short",jumpAt:null,peak};
}
function checkDiameter(a:number,b:number,front:Rect,rear:Rect,lock:number,limit:number){
  const [s,c]=trig(milli(pt(lock))),f=div(add(pt(b),mul(pt(a),c)),s),r=div(add(pt(a),mul(pt(b),c)),s);
  // Maximise each independent coordinate separately in axle coordinates.
  function outer(body:Rect,axle:number,radius:Iv,left:boolean){
    const x=max(abs(body[0]-axle),abs(body[1]-axle));
    const y=add(radius,pt(left?-body[2]:body[3]));
    const d2=add(pt(x*x),sq(y));
    return widen(2*Math.sqrt(d2[0]),2*Math.sqrt(d2[1]));
  }
  function side(left:boolean):Iv{
    const F=outer(front,a,f,left),R=outer(rear,-b,r,left);
    return [max(F[0],R[0]),max(F[1],R[1])];
  }
  const l=side(true),h=side(false),D:Iv=[min(l[0],h[0]),min(l[1],h[1])];
  const offset=div(mul(pt(b-a),s),add(ONE,c));
  return {status:D[1]<=limit?"met":D[0]>limit?"short":"not proven",leftMm:band(l),rightMm:band(h),
    minimumMm:band(D),rearInwardMm:a===b?[0,0]:band(offset)};
}
type Axles={position:V2;yaw:Iv};
function geometry(p:Axles,hinge:Iv,a:number){
  const [s,c]=trig(p.yaw),[sr,cr]=trig(sub(p.yaw,hinge));
  const x=sub(p.position[0],mul(pt(a),c)),y=sub(p.position[1],mul(pt(a),s));
  return {x,y,front:{c,s},rear:{c:cr,s:sr}};
}
function components(r:Rect):V2{return [[r[0],r[1]],[r[2],r[3]]];}
function project(o:V2,h:ReturnType<typeof geometry>,id:"front"|"rear"):V2{
  const x=sub(o[0],h.x),y=sub(o[1],h.y),{s,c}=h[id];
  return [add(mul(c,x),mul(s,y)),sub(mul(c,y),mul(s,x))];
}
function check(w:unknown,expectedInput?:unknown){
  if(!record(w,"schema kind assumptions travelDigest obstacleDigest digest storedDigest travel obstacles")||
    w.schema!=="mutiny.spatial/2"||w.kind!=="articulated-yard"||!same(w.assumptions,assumptions)||
    !record(w.travel,"input requestedMs integratedMs hinge turning knots")||
    !record(w.obstacles,"items clearMs stop hit verdict"))return false;
  const {travel,obstacles,digest,storedDigest,...head}=w,{input}=travel;
  if(!record(input,"frontMm rearMm front rear limitMrad maxDiameterMm legs budget"))return false;
  const {frontMm:a,rearMm:b,front,rear,limitMrad:m,maxDiameterMm:limit,legs,budget}=input;
  if(!int(a,10000,100)||!int(b,10000,100)||!int(m,1200,1)||!int(limit,1e8,1)||!int(budget,1024,0)||
    !box(front)||!box(rear)||front[0]>a||front[1]<a||rear[0]>-b||rear[1]<-b||
    [front,rear].some(v=>v[2]>0||v[3]<0)||abs(front[2]+front[3])>2*b||abs(rear[2]+rear[3])>2*a||!Array.isArray(legs)||!legs.length||legs.length>16||
    !Array.isArray(obstacles.items)||obstacles.items.length>32)return false;
  const commands:Command[]=[],posts:{id:string;rect:Rect}[]=[];
  for(const l of legs){
    if(!record(l,"ms mrad mmPerSec")||!int(l.ms,10000,1)||!triple(l.mrad,1800)||!triple(l.mmPerSec,5000))return false;
    commands.push({ms:l.ms,angle:l.mrad,speed:l.mmPerSec});
  }
  for(const o of obstacles.items){
    if(!record(o,"id rect")||typeof o.id!=="string"||!/^[-.\w]{1,64}$/u.test(o.id)||!box(o.rect)||posts.some(x=>x.id===o.id))return false;
    posts.push({id:o.id,rect:o.rect});
  }
  if(expectedInput!==undefined&&!same(expectedInput,{...input,posts}))return false;
  const hinge=checkLock(commands,m),turning=checkDiameter(a,b,front,rear,m,limit);
  const requestedMs=[0,commands.reduce((t,l)=>t+l.ms,0)];
  if(!same(travel.hinge,hinge)||!same(travel.turning,turning)||!same(travel.requestedMs,requestedMs))return false;
  const shapes={front:components(front),rear:components(rear)},bodies=["front","rear"] as const;
  let p:Axles={position:[ZERO,ZERO],yaw:ZERO};
  const knots:unknown[]=[];
  let stop:string|null=hinge.jumpAt!==null?"hinge-jump":hinge.status==="short"?"hinge-stop":null;
  let hit:{ms:number;body:string;post:string;pointMm:Pt}|null=null;
  let clear=0,elapsed=0;
  const contact=(g:Iv)=>{
    const h=geometry(p,g,a);
    for(const o of posts){
      const [l,r,d,u]=o.rect,x=(l+r)/2,y=(u+d)/2;
      for(const body of bodies){
        const xy=project([pt(x),pt(y)],h,body),q=shapes[body];
        if(xy.every(([lo,hi],j)=>lo>present(q[j])[0]&&hi<present(q[j])[1]))return {ms:elapsed,body,post:o.id,pointMm:[x,y] as Pt};
      }
    }
    return null;
  };
  const count=64;
  if(stop===null)for(let i=0;i<commands.length*count;i++){
    if(i===budget){stop??="budget";break;}
    const l=present(commands[floor(i/count)]),u=(i%count)/count,v=u+1/count;
    // Independent power form: blossom(u,v)=P(u)+(v−u)P'(u)/2.
    const poly=([x,y,z]:Command["angle"])=>{
      const A=x-2*y+z,B=2*(y-x),at=(t:number)=>x+t*(B+t*A),slope=(t:number)=>B+2*t*A;
      const vals=[at(u),at(v),at(u)+(v-u)*slope(u)/2];
      return {start:pt(at(u)),range:[min(...vals),max(...vals)] as Iv,rate:[min(slope(u),slope(v)),max(slope(u),slope(v))] as Iv};
    };
    const q=poly(l.angle),g=milli(q.range),[sg,cg]=trig(g);
    const den=add(pt(b),mul(pt(a),cg));
    if(!(den[0]>0))return false;
    const run=mul(poly(l.speed).range,milli(pt(l.ms))),w=div(add(mul(run,sg),mul(pt(b),milli(q.rate))),den);
    const angle=add(p.yaw,mul([0,1/count],w)),[s,c]=trig(angle);
    const position=(dt:Iv):V2=>[add(p.position[0],mul(dt,mul(c,run))),add(p.position[1],mul(dt,mul(s,run)))];
    if(!stop){
      const h=geometry({position:position([0,1/count]),yaw:angle},g,a);
      for(const body of bodies){
        const [x,y]=shapes[body],axis=h[body];
        const wx=add(h.x,sub(mul(x,axis.c),mul(y,axis.s))),wy=add(h.y,add(mul(y,axis.c),mul(x,axis.s)));
        for(const o of posts){
          const world=components(o.rect);
          if(apart(world[0],wx)||apart(world[1],wy))continue;
          const [dx,dy]=project(world,h,body);
          if(!apart(dx,x)&&!apart(dy,y))stop="unresolved-overlap";
        }
      }
    }
    if(stop){hit=contact(milli(q.start));if(hit){stop="contact";break;}}
    p={position:position(pt(1/count)),yaw:add(p.yaw,mul(pt(1/count),w))};
    elapsed+=l.ms/count;
    if(!stop)clear=elapsed;
    if(v===1){
      const end=milli(pt(l.angle[2])),h=geometry(p,end,a);
      knots.push({frontMm:p.position.map(band),rearMm:[band(sub(h.x,mul(pt(b),h.rear.c))),band(sub(h.y,mul(pt(b),h.rear.s)))],
        yawMrad:band(mul(p.yaw,pt(1000)))});
      if(stop){hit=contact(end);if(hit){stop="contact";break;}}
    }
  }
  const clearMs=clear?[0,clear]:null,verdict=hit?"Blocked":stop?"Not proven":"Clear";
  if(!same(knots,travel.knots)||travel.integratedMs!==elapsed||
    !same(obstacles,{items:posts,clearMs,stop,hit,verdict}))return false;
  return head.travelDigest===sha({input,requestedMs,integratedMs:elapsed,hinge,turning:turning.status})&&
    head.obstacleDigest===sha({items:posts,clearMs,stop,verdict,hit:hit?[hit.body,hit.post]:null})&&
    digest===sha(head)&&storedDigest===sha({...head,travel,obstacles});
}
/** Verify the independent replay. Provide the expected input to bind the result
 * to the intended declared scene; without it this checks only the stored record. */
export function readArticulatedYardWitness(w:unknown,expectedInput?:unknown):boolean{
  try{
    const invalid=():never=>{throw new RangeError("Invalid articulated yard wire data");};
    const limits={depth:16,entries:4096,characters:32768};
    return check(copyPlainData(w,invalid,limits),expectedInput===undefined?undefined:copyPlainData(expectedInput,invalid,limits));
  }catch{return false;}
}
