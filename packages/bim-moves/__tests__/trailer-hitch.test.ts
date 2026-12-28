/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { proveTrailerHitch, readTrailerHitchWitness, type TrailerHitchInput, type TrailerHitchSegment } from "../src";
import type { Interval } from "../src/interval";

const base: TrailerHitchInput={trailerAxleDistanceM:8,initialAngleRad:[0.2,0.2],limitRad:0.8,segments:[{signedLengthM:10,curvaturePerM:0}]};
function prove(f: TrailerHitchInput) {
  const a=proveTrailerHitch(f);
  if(a.status!=="checked") throw new Error(a.reason);
  expect(readTrailerHitchWitness(JSON.parse(JSON.stringify(a.witness)),f).status).toBe("accepted");
  return a.witness;
}
const has=(i: Interval,v: number)=>i[0]<=v && v<=i[1];
// Independent analytic centered-hitch solution using tangent half-angle.
// This host-math oracle is test evidence only; neither product path imports it.
function analytic(k: number,s: number,p: number,L: number) {
  if(k===0) return 2*Math.atan(Math.tan(p/2)*Math.exp(-s/L));
  const q=Math.sqrt(1/L**2-k*k), up=(1/L+q)/k, um=(1/L-q)/k, u=Math.tan(p/2);
  const r=((u-up)/(u-um))*Math.exp(q*s);
  return 2*Math.atan((up-r*um)/(1-r));
}
it("all 9 selected donor straight/arc controls enclose analytic angle, including reverse",()=>{
  const cases=[[0,10,0.4],[0,-3,0.4],[0,25,-1.1],[0,-8,0.02],[1/12,20,0],[1/12,30,0.2],[-1/15,-6,0.05],[1/9,15,0],[1/20,-9,-0.1]] as const;
  for(const [k,s,p] of cases) {
    // Keep product segment length <=20m; subdivide long same-curvature routes.
    const n=Math.ceil(Math.abs(s)/20), segments=Array.from({length:n},()=>({signedLengthM:s/n,curvaturePerM:k}));
    const f={...base,initialAngleRad:[p,p] as Interval,segments};
    const w=prove(f);
    expect(has(w.endRad,analytic(k,s,p,8))).toBe(true);
    let offset=0, checks=0;
    for(let j=0;j<n;j++) {
      const states=w.endpoints[j]!;
      for(let i=0;i<states.length;i+=Math.max(1,Math.floor(states.length/50))) {
        const exact=analytic(k,offset+(i+1)*s/n/states.length,p,8);
        expect(has(states[i]!,exact)).toBe(true);
        expect(has(w.rangeRad,exact)).toBe(true);
        checks++;
      }
      offset+=s/n;
    }
    expect(checks).toBeGreaterThan(40);
    expect(w.endRad[1]-w.endRad[0]).toBeLessThan(0.03);
  }
});
it("seeded intervals contain independent analytic endpoint at both initial extremes",()=>{
  let seed=19;
  const rand=(a: number,b: number)=>{seed=seed*48271%2147483647;return a+(b-a)*seed/2147483647;};
  let checks=0;
  for(let i=0;i<30;i++) {
    const k=rand(-0.08,0.08), s=rand(-6,6), p=rand(-0.2,0.2), q=p+0.05;
    if(Math.abs(s)<0.001) continue;
    const w=prove({...base,initialAngleRad:[p,q],segments:[{signedLengthM:s,curvaturePerM:k}]});
    for(const a of [p,(p+q)/2,q]) {
      expect(has(w.endRad,analytic(k,s,a,8))).toBe(true);
      checks++;
    }
  }
  expect(checks).toBe(90);
});
it("an intermediate segment crosses the limit even when both route ends are inside",()=>{
  const f: TrailerHitchInput={...base,initialAngleRad:[0.1,0.1],limitRad:0.3,segments:[{signedLengthM:-12,curvaturePerM:0},{signedLengthM:12,curvaturePerM:0}]};
  const w=prove(f);
  expect(w.endRad[0]).toBeGreaterThan(-0.3);
  expect(w.endRad[1]).toBeLessThan(0.3);
  expect(w.verdict).toBe("outside_declared_limit");
});
it("strict tangency or a mixed initial interval never earns within",()=>{
  expect(prove({...base,initialAngleRad:[0.8,0.8]}).verdict).toBe("not_proven");
  expect(prove({...base,initialAngleRad:[0.7,0.9]}).verdict).toBe("not_proven");
  expect(prove(base).verdict).toBe("within_declared_limit");
  expect(prove({...base,initialAngleRad:[-1,-1]}).verdict).toBe("outside_declared_limit");
});
it("invalid/unsupported declarations fail closed, no silent offset or tiller",()=>{
  for(const f of [null,{...base,trailerAxleDistanceM:0},{...base,initialAngleRad:[0.3,0.2]},{...base,limitRad:Infinity},{...base,segments:[]},{...base,segments:[{signedLengthM:0,curvaturePerM:0}]},{...base,segments:[{signedLengthM:10,curvaturePerM:0,offsetM:1}]},{...base,offsetM:1},{...base,tiller:1},{...base,segments:[{signedLengthM:10,curvaturePerM:0,toCurvaturePerM:1}]}]) expect(proveTrailerHitch(f as TrailerHitchInput).status).toBe("not_proven");
});
it("stale or altered receipt cannot gain a false within",()=>{
  const w=prove(base);
  for(const f of [{...base,limitRad:0.3},{...base,trailerAxleDistanceM:7},{...base,initialAngleRad:[0,0] as Interval},{...base,segments:[{signedLengthM:-10,curvaturePerM:0}]},{...base,segments:[{signedLengthM:10,curvaturePerM:0.01}]}]) expect(readTrailerHitchWitness(w,f).status).toBe("rejected");
  const clone=()=>JSON.parse(JSON.stringify(w));
  const a=clone();a.endpoints[0].pop();expect(readTrailerHitchWitness(a,base).status).toBe("rejected");
  const b=clone();b.endpoints[0][0]=[0.1,0.1];expect(readTrailerHitchWitness(b,base).status).toBe("rejected");
  const c=clone();c.rangeRad=[0,0];expect(readTrailerHitchWitness(c,base).status).toBe("rejected");
  const d=clone();d.verdict="outside_declared_limit";expect(readTrailerHitchWitness(d,base).status).toBe("rejected");
  const e=clone();e.capacity=1;expect(readTrailerHitchWitness(e,base).status).toBe("rejected");
});
it("curve sign is antisymmetric in the centered pin, no absolute curvature collapse",()=>{
  const segment: TrailerHitchSegment={signedLengthM:4,curvaturePerM:0.08};
  const a=prove({...base,initialAngleRad:[0,0],segments:[segment]});
  const b=prove({...base,initialAngleRad:[0,0],segments:[{...segment,curvaturePerM:-segment.curvaturePerM}]});
  expect(a.endRad[0]).toBeGreaterThan(0);
  expect(b.endRad[1]).toBeLessThan(0);
  expect(a.endRad[0]).toBeCloseTo(-b.endRad[1],10);
});

it("state-changing endpoint accessors cannot promote a real reverse-limit crossing",()=>{
 const f:TrailerHitchInput={...base,initialAngleRad:[.1,.1],limitRad:.3,segments:[{signedLengthM:-12,curvaturePerM:0}]};
 const w=prove(f);expect(w.verdict).toBe("outside_declared_limit");expect(analytic(0,-12,.1,8)).toBeGreaterThan(.3);
 let calls=0;const forged={...w,endpoints:w.endpoints.map(states=>states.map((good,i)=>{
  let lo=0,hi=0;const final=i+1===states.length,pair:number[]=[];
  Object.defineProperty(pair,"0",{enumerable:true,get(){calls++;lo++;return lo<=3||(!final&&lo===6)?good[0]:.1;}});
  Object.defineProperty(pair,"1",{enumerable:true,get(){calls++;hi++;return hi<=2||(!final&&hi===5)?good[1]:.1;}});return pair;
 })),endRad:[.1,.1],rangeRad:[.1,.1],verdict:"within_declared_limit"};
 expect(readTrailerHitchWitness(forged,f).status).toBe("rejected");expect(calls).toBe(0);
 const impure={...f,get initialAngleRad(){calls++;return f.initialAngleRad;}};
 expect(proveTrailerHitch(impure).status).toBe("not_proven");expect(readTrailerHitchWitness(w,impure).status).toBe("rejected");expect(calls).toBe(0);
 const sparse=Array<number>(2);sparse[0]=.1;expect(proveTrailerHitch({...f,initialAngleRad:sparse as unknown as Interval}).status).toBe("not_proven");
 const bad=structuredClone(w);Object.defineProperty(bad.endpoints[0]!,"5",{value:sparse,enumerable:true});expect(readTrailerHitchWitness(bad,f).status).toBe("rejected");
 const receipt=structuredClone(w),r=readTrailerHitchWitness(receipt,f);if(r.status!=="accepted")throw Error(r.reason);Object.defineProperty(receipt.endpoints[0]!.at(-1)!,"0",{value:999,enumerable:true});expect(r.endRad[0]).toBeLessThan(1);
});
it("bounded snapshot accepts a maximum-size feasible multi-leg transcript",()=>{
 const lengths=[10.241,10.241,10.241,5.121,2.561,1.281,.161,.152];
 const long:TrailerHitchInput={...base,initialAngleRad:[0,0],limitRad:1.4,segments:lengths.map(signedLengthM=>({signedLengthM,curvaturePerM:0}))};
 const w=prove(long);expect(w.endpoints.flat().length).toBeGreaterThan(7900);
});
