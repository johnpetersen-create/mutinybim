// SPDX-License-Identifier: Apache-2.0
/** Conditional 2D section envelope for a bounded, guided flex assembly. Obstacles
 * are conservative projections across the full declared specimen width.
 * Boxes are bisected as closed sets, sharing their boundary. A cap failure is
 * witnessed only at one independently evaluable point; unlike a cap failure,
 * an outer-envelope overlap cannot witness actual physical contact.
 */
import { canonicalJson, sha384Digest } from "@permitzip/bim-kernel";
import { add, sub, mul, sqr, recip, pt, type I } from "./steering/interval";
import { snapshotFlexPaveInput } from "./flex-pave-witness";

const FLEX_PAVE_SCHEMA = "mutiny.flex-pave/1" as const;

export type FlexBox = readonly [I, I];
export interface FlexPaveInput {
  readonly kind: "blind" | "shade";
  /** Blind: gathered fold count, tan(tilt/2). Shade: top and bottom rail heights (mm, down positive). */
  readonly driver: FlexBox;
  readonly obstacles: readonly FlexBox[];
  /** Blind only. For shade set folds=1, layer=0, foldReach=0, deployed=0. */
  readonly folds: number;
  readonly layer: number;
  readonly foldReach: number;
  readonly deployed: number;
  /** Half chord (blind), maximum pleat excursion (shade). */
  readonly halfDepth: number;
  readonly allowance: number;
  readonly heightLimit: number;
  readonly maxDepth: number;
}
type Stop = "certified" | "height-violation" | "rail-order" | "outer-overlap" | "interval-limit" | "invalid-input";
type Node = "met" | "unknown" | "short" | readonly [0 | 1, Node, Node];
type Fail = { readonly driver: readonly [number,number]; readonly row: "height" | "rail-order" };
export const flexBlindFixture: FlexPaveInput = {kind:"blind",driver:[[0,8],[0,1]],obstacles:[[[100,120],[0,200]]],
  folds:8,layer:4,foldReach:22,deployed:200,halfDepth:16,allowance:1,heightLimit:52,maxDepth:4};
export const flexShadeFixture: FlexPaveInput = {kind:"shade",driver:[[15,22],[120,130]],obstacles:[[[50,70],[0,200]]],
  folds:1,layer:0,foldReach:0,deployed:0,halfDepth:12,allowance:2,heightLimit:130,maxDepth:4};
const assumptions = ["Guides remain engaged; no unmodeled knots, skew, stretch or slack.",
  "Blind gathers folds sequentially; the unfinished fold takes its full allowance before completion.",
  "Shade has declared maximum excursion about the rail plane; no inferred contact or force.",
  "Obstacles are projected over the complete assembly width. Outer overlap does not prove contact."] as const;
const sha = (x:unknown) => sha384Digest(new TextEncoder().encode(canonicalJson([FLEX_PAVE_SCHEMA,x])));
const valid = (x:FlexPaveInput) => (x.kind === "blind" || x.kind === "shade")
  && Number.isInteger(x.folds) && x.folds >= 1 && x.folds <= 128
  && [x.layer,x.foldReach,x.deployed,x.halfDepth,x.allowance,x.heightLimit].every(n=>n>=0 && n<=1e6)
  && Number.isInteger(x.maxDepth) && x.maxDepth>=0 && x.maxDepth<=10
  && x.obstacles.length<=128
  && [...x.driver,...x.obstacles.flatMap(o=>[...o])].every(r=>r.length===2 && r.every(v=>Math.abs(v)<=1e6) && r[0]<=r[1])
  && (x.kind==="shade" ? x.folds===1 && !x.layer && !x.foldReach && !x.deployed
    : x.driver[0][0]>=0 && x.driver[0][1]<=x.folds && x.driver[1][0]>=0 && x.driver[1][1]<=1);
function enclose(i:FlexPaveInput,b:FlexBox) {
  const [a,q]=b;
  const depth=add(pt(i.halfDepth),pt(i.allowance))[1];
  if(i.kind==="shade")return {height:sub(q,a), rect:[[-depth,depth],[Math.min(a[0],q[0]),Math.max(a[1],q[1])]] as FlexBox};
  const folded=Math.min(i.folds,Math.floor(a[0]));
  const lastUnfinished=Math.min(i.folds-1,Math.floor(a[1]));
  const finished=mul(pt(i.folds),pt(i.layer));
  const partial=(k:number)=>add(mul(pt(k),pt(i.layer)),pt(Math.max(i.foldReach,i.layer)));
  const height:I=[folded===i.folds?finished[0]:a[1]===i.folds?Math.min(finished[0],partial(folded)[0]):partial(folded)[0],
    folded===i.folds?finished[1]:Math.max(partial(lastUnfinished)[1],a[1]===i.folds?finished[1]:0)];
  const t=q[1], rise=mul(pt(i.halfDepth),mul(pt(2*t),recip(add(pt(1),sqr(pt(t))))))[1];
  const descend=mul(pt(i.deployed),recip(pt(i.folds)));
  const bottom=sub(pt(i.deployed),mul(a,descend))[1];
  return {height,rect:[[-depth,depth],add([-rise,add(pt(Math.max(bottom,height[1])),pt(rise))[1]],[-i.allowance,i.allowance])] as FlexBox};
}
const separate = (a:FlexBox,b:FlexBox) => a[0][1]<b[0][0] || a[0][0]>b[0][1] || a[1][1]<b[1][0] || a[1][0]>b[1][1];
function pointFailure(i:FlexPaveInput,b:FlexBox):Fail|null {
  for(const a of b[0])for(const q of b[1]){
    const p=enclose(i,[[a,a],[q,q]]).height;
    if(p[0]>i.heightLimit)return {driver:[a,q],row:"height"};
    if(i.kind==="shade"&&p[1]<0)return {driver:[a,q],row:"rail-order"};
  }
  return null;
}
export function proveFlexPave(value:FlexPaveInput) {
  const i=snapshotFlexPaveInput(value);
  let fail:Fail|null=null, overlap=false;
  function solve(box:FlexBox,depth:number):Node {
    const e=enclose(i,box), clear=i.obstacles.every(o=>separate(e.rect,o));
    if(clear && e.height[1]<=i.heightLimit && (i.kind==="blind" || e.height[0]>=0))return "met";
    const witness=pointFailure(i,box);
    if(witness){fail=witness;return "short";}
    const chosen = (depth % 2) as 0|1;
    const k = box[chosen][0]===box[chosen][1] ? (1-chosen) as 0|1 : chosen;
    const [lo,hi]=box[k], m=lo+(hi-lo)/2;
    if(depth>=i.maxDepth || m<=lo || m>=hi){overlap ||= !clear;return "unknown";}
    const left=box.slice() as [I,I], right=box.slice() as [I,I];
    left[k]=[lo,m];right[k]=[m,hi];
    const a=solve(left,depth+1), b=solve(right,depth+1);
    return [k,a,b];
  }
  const ready=valid(i), tree=ready?solve(i.driver,0):"unknown";
  const onlyMet=(n:Node):boolean=>typeof n==="string"?n==="met":onlyMet(n[1])&&onlyMet(n[2]);
  const witness=fail as Fail|null, met=ready&&onlyMet(tree);
  const verdict=met?"met":witness?"short":"not_proven";
  const stop:Stop=met?"certified":!ready?"invalid-input":witness?witness.row==="height"?"height-violation":"rail-order":overlap?"outer-overlap":"interval-limit";
  const rows=(["clearance","height",...(i.kind==="shade"?["rail-order"]:[])]).map(id=>({
    id, relation:id==="height"?"≤":id==="rail-order"?"≥":">", limit:id==="height"?i.heightLimit:0,
    status:met?"met":witness?.row===id?"short":"not_proven"}));
  const travel={input:i,verified:met?i.driver:null};
  const obstacles={verdict,stop,rows,failure:witness};
  const declared={schema:FLEX_PAVE_SCHEMA,kind:"flex-pave" as const,assumptions:[...assumptions] as const,travelDigest:sha(travel),obstacleDigest:sha(obstacles)};
  const stored={...declared,travel,obstacles,tree};
  return {...stored,digest:sha(declared),storedDigest:sha(stored)};
}
