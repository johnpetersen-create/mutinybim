// SPDX-License-Identifier: Apache-2.0
import { add, exactly, mul, outward, reciprocal, sine, sub, type Interval } from "../interval";
import { hitchSteps, readTrailerHitchWitness, snapshotTrailerHitch, type TrailerHitchInput, type TrailerHitchVerdict, type TrailerHitchWitness } from "./trailer-hitch-witness";

export type TrailerHitchAnswer =
  | { readonly status: "checked"; readonly witness: TrailerHitchWitness }
  | { readonly status: "not_proven"; readonly reason: string; readonly witness: null };
const hull = (a: Interval,b: Interval): Interval => [Math.min(a[0],b[0]),Math.max(a[1],b[1])];
/** Producer uses second-order Taylor enclosure with a global derivative bound;
 * no exponential, root finding, or additional interval implementation.
 */
function step(x: number,h: number,k: number,length: number): Interval {
  const inv=reciprocal(exactly(length));
  const speed=sub(exactly(k),mul(sine(exactly(x)),inv));
  const remainder=mul(mul(mul(exactly(h),exactly(h)),exactly(0.5)),mul(inv,add(exactly(Math.abs(k)),inv)))[1];
  const y=add(add(exactly(x),mul(exactly(h),speed)),[-remainder,remainder]);
  // Permit independently associated outward interval arithmetic in the reader.
  return outward(y[0]-1e-12,y[1]+1e-12);
}
export function proveTrailerHitch(authored: TrailerHitchInput): TrailerHitchAnswer {
  try {
    const request=snapshotTrailerHitch(authored);
    if(!request) return {status:"not_proven",reason:"unsupported hitch declaration",witness:null};
    const endpoints: Interval[][]=[];
    let current=request.initialAngleRad, range=current;
    let outside=current[0]>request.limitRad || current[1]<-request.limitRad;
    for(const s of request.segments) {
      const n=hitchSteps(s), h=s.signedLengthM/n, states: Interval[]=[];
      for(let j=0;j<n;j++) {
        current=hull(step(current[0],h,s.curvaturePerM,request.trailerAxleDistanceM),step(current[1],h,s.curvaturePerM,request.trailerAxleDistanceM));
        states.push(current); range=hull(range,current);
        outside ||= current[0]>request.limitRad || current[1]<-request.limitRad;
      }
      endpoints.push(states);
    }
    const verdict: TrailerHitchVerdict=outside?"outside_declared_limit":range[0]>-request.limitRad && range[1]<request.limitRad?"within_declared_limit":"not_proven";
    const witness: TrailerHitchWitness={schema:"mutiny.trailer-hitch/1",assurance:"hardened-host-trig",request,endpoints,endRad:current,rangeRad:range,verdict};
    return readTrailerHitchWitness(witness,request).status==="accepted"?{status:"checked",witness}:{status:"not_proven",reason:"reader did not accept enclosure",witness:null};
  } catch { return {status:"not_proven",reason:"hitch enclosure unavailable",witness:null}; }
}
