// SPDX-License-Identifier: Apache-2.0
/** Standalone geometry replay: compile no solver, recompute each claimed leaf. */
import { canonicalJson, copyPlainData, isReadonlyArray, sha384Digest } from "@permitzip/bim-kernel";
import type { FlexPaveInput } from "./flex-pave";

const FLEX_PAVE_SCHEMA = "mutiny.flex-pave/1" as const;
const sha = (part: unknown) => sha384Digest(new TextEncoder().encode(canonicalJson([FLEX_PAVE_SCHEMA,part])));
const invalid = (): never => { throw new TypeError("invalid flex-pave wire data"); };
const snapshot = <T>(value: T): T => copyPlainData(value, invalid, { depth: 64, entries: 50_000, characters: 2_000_000 });

type I = readonly [number,number];
type B = readonly [I,I];
type O=Record<string,unknown>;
const obj=(x:unknown): x is O=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const n=(x:unknown):x is number=>typeof x==="number"&&Math.abs(x)<=1e6;
const i=(x:unknown):x is I=>Array.isArray(x)&&x.length===2&&n(x[0])&&n(x[1])&&x[0]<=x[1];
const b=(x:unknown):x is B=>Array.isArray(x)&&x.length===2&&i(x[0])&&i(x[1]);
const eq=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
const hasKeys=(x:O,names:readonly string[])=>names.every(k=>Object.hasOwn(x,k));
const keys=(x:O,names:readonly string[])=>Object.keys(x).length===names.length && hasKeys(x,names);
function inputShape(x:unknown): x is FlexPaveInput {
  return obj(x) && keys(x,["kind","driver","obstacles","folds","layer","foldReach","deployed","halfDepth","allowance","heightLimit","maxDepth"]) &&
    (x.kind==="blind"||x.kind==="shade") && b(x.driver) && Array.isArray(x.obstacles) && x.obstacles.every(b) &&
    [x.folds,x.layer,x.foldReach,x.deployed,x.halfDepth,x.allowance,x.heightLimit,x.maxDepth].every(n);
}
export function snapshotFlexPaveInput(value:unknown):FlexPaveInput {
  const input=snapshot(value);
  if(!inputShape(input))return invalid();
  return input;
}
const f=(x:number,s:number)=>x+s*((2**-53)*(1+2**-52)*Math.abs(x)+Number.MIN_VALUE);
const enc=(a:number,b:number):I=>[f(a,-1),f(b,1)];
const plus=(a:I,b:I)=>enc(a[0]+b[0],a[1]+b[1]);
const minus=(a:I,b:I)=>enc(a[0]-b[1],a[1]-b[0]);
const times=(a:I,b:I)=>{const c=a.flatMap(x=>b.map(y=>x*y));return enc(Math.min(...c),Math.max(...c));};
const p=(x:number):I=>[x,x];
const inverse=(a:I)=>enc(1/a[1],1/a[0]);
const assumed=["Guides remain engaged; no unmodeled knots, skew, stretch or slack.",
  "Blind gathers folds sequentially; the unfinished fold takes its full allowance before completion.",
  "Shade has declared maximum excursion about the rail plane; no inferred contact or force.",
  "Obstacles are projected over the complete assembly width. Outer overlap does not prove contact."];
const digestShape=(x:unknown):boolean=>typeof x==="string"&&/^sha384:[0-9a-f]{96}$/.test(x);
function receiptShape(w:unknown):w is O {
  // Producers may add receipt metadata. Replay includes those fields in both
  // digests below. The input and proof still have their exact versioned shapes.
  return obj(w)&&hasKeys(w,["schema","kind","assumptions","travelDigest","obstacleDigest","travel","obstacles","tree","digest","storedDigest"])&&
    w.schema===FLEX_PAVE_SCHEMA&&w.kind==="flex-pave"&&
    [w.travelDigest,w.obstacleDigest,w.digest,w.storedDigest].every(digestShape);
}
function replay(w:unknown){
  const bad={ok:false} as const;
  if(!receiptShape(w)||!eq(w.assumptions,assumed)||!obj(w.travel)||!keys(w.travel,["input","verified"])||
    !obj(w.obstacles)||!inputShape(w.travel.input))return bad;
  const {kind,driver,obstacles,folds,layer,foldReach,deployed,halfDepth,allowance,heightLimit,maxDepth}=w.travel.input;
  const legal=Number.isInteger(folds)&&folds>=1&&folds<=128
    && [layer,foldReach,deployed,halfDepth,allowance,heightLimit].every(v=>v>=0)
    && Number.isInteger(maxDepth)&&maxDepth>=0&&maxDepth<=10&&obstacles.length<=128
    && (kind==="shade"?folds===1&&!layer&&!foldReach&&!deployed:
          driver[0][0]>=0&&driver[0][1]<=folds&&driver[1][0]>=0&&driver[1][1]<=1);
  function bounds(box:B) {
    const [u,v]=box;
    const depth=plus(p(halfDepth as number),p(allowance as number))[1];
    const across:I=[-depth,depth];
    if(kind==="shade")return {height:minus(v,u),region:[across,[Math.min(u[0],v[0]),Math.max(u[1],v[1])]] as B};
    const end=folds as number,h=layer as number;
    const reaches:I[]=[];
    // Enumerate available piecewise-constant branch values including the isolated final fold.
    for(let k=0;k<end;k++)if(u[0]<k+1&&u[1]>=k)reaches.push(plus(times(p(k),p(h)),p(Math.max(foldReach as number,h))));
    if(u[1]===end)reaches.push(times(p(end),p(h)));
    const height:I=[Math.min(...reaches.map(r=>r[0])),Math.max(...reaches.map(r=>r[1]))];
    const theta=v[1], halfRise=times(p(halfDepth as number),times(p(2*theta),inverse(plus(p(1),enc(theta*theta,theta*theta)))))[1];
    const z=minus(p(deployed as number),times(u,times(p(deployed as number),inverse(p(end)))))[1];
    return {height,region:[across,plus([-halfRise,plus(p(Math.max(height[1],z)),p(halfRise))[1]],[-(allowance as number),allowance as number])] as B};
  }
  const clear=(region:B)=>obstacles.every(o=>region[0][1]<o[0][0]||region[0][0]>o[0][1]||region[1][1]<o[1][0]||region[1][0]>o[1][1]);
  function point(a:number,q:number) {
    const h=bounds([[a,a],[q,q]]).height;
    return h[0]>(heightLimit as number)?"height":kind==="shade"&&h[1]<0?"rail-order":null;
  }
  let matched=false,short=false,unknown=false,overlap=false;
  const claim=w.obstacles.failure;
  function walk(box:B,depth:number,node:unknown):boolean {
    if(isReadonlyArray(node)){
      if(node.length!==3||depth>=(maxDepth as number)||!(node[0]===0||node[0]===1))return false;
      const axis:0|1=node[0], range=box[axis], m=range[0]+(range[1]-range[0])/2;
      if(m<=range[0]||m>=range[1])return false;
      const lower=[...box] as [I,I],upper=[...box] as [I,I];
      lower[axis]=[range[0],m];upper[axis]=[m,range[1]];
      return walk(lower,depth+1,node[1])&&walk(upper,depth+1,node[2]);
    }
    if(node==="short"){
      short=true;
      let has=false;
      for(const a of box[0])for(const q of box[1]){
        const row=point(a,q);
        if(row){has=true;matched ||= eq(claim,{driver:[a,q],row});}
      }
      return has;
    }
    const x=bounds(box), separated=clear(x.region);
    if(node==="unknown"){unknown=true;overlap ||= !separated;return true;}
    return node==="met"&&separated&&x.height[1]<=(heightLimit as number)&&(kind==="blind"||x.height[0]>=0);
  }
  if(legal?!walk(driver,0,w.tree):w.tree!=="unknown")return bad;
  if(short ? !matched : claim!==null)return bad;
  const met=legal&&!short&&!unknown;
  const verdict=met?"met":short?"short":"not_proven";
  const row=obj(claim)?claim.row:null;
  const stop=met?"certified":!legal?"invalid-input":short?(row==="height"?"height-violation":"rail-order"):overlap?"outer-overlap":"interval-limit";
  const rows=["clearance","height",...(kind==="shade"?["rail-order"]:[])].map(id=>({id,relation:id==="height"?"≤":id==="rail-order"?"≥":">",limit:id==="height"?heightLimit:0,status:met?"met":row===id?"short":"not_proven"}));
  if(!eq(w.travel.verified,met?driver:null)||!eq(w.obstacles,{verdict,stop,rows,failure:claim}))return bad;
  const {digest,storedDigest,tree,travel,obstacles:obs,...head}=w;
  if(head.travelDigest!==sha(travel)||head.obstacleDigest!==sha(obs)||digest!==sha(head)||storedDigest!==sha({...head,travel,obstacles:obs,tree}))return bad;
  return {ok:true,verdict,stop} as const;
}
/** Unbound diagnostic reader; public receiving code must use the bound reader. */
export function checkFlexPaveWitness(w:unknown){try{return replay(snapshot(w));}catch{return {ok:false} as const;}}
export type FlexPaveCheck =
  | { readonly ok:true; readonly verdict:"met"|"short"|"not_proven"; readonly stop:"certified"|"height-violation"|"rail-order"|"outer-overlap"|"interval-limit"|"invalid-input" }
  | { readonly ok:false; readonly reason:"shape"|"stale"|"proof" };
/** Replay the independently supplied declaration. No replay, including a bad
 * receipt, requests a new solve. A sealed receipt cannot authorize itself. */
export function checkDeclaredFlexPaveWitness(raw:unknown,expected:FlexPaveInput):FlexPaveCheck {
  try {
    const w=snapshot(raw), input=snapshotFlexPaveInput(expected);
    if(!receiptShape(w)||!obj(w.travel)||!inputShape(w.travel.input))return {ok:false,reason:"shape"};
    if(!eq(w.travel.input,input))return {ok:false,reason:"stale"};
    const checked=replay(w);
    return checked.ok?checked:{ok:false,reason:"proof"};
  }catch{return {ok:false,reason:"shape"};}
}
