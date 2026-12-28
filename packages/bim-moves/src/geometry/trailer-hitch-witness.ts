// SPDX-License-Identifier: Apache-2.0
/** A declared unsteered trailer with its hitch at the leader rear-axle midpoint.
 * Angles unwrapped radians; signed leader rear-axle distance metres, curvature 1/m.
 * A scalar angle question only: no vehicle/obstacle envelopes, steering lock,
 * tyre slip, coupling capacity, offset pin, tiller, clothoid or safety claim.
 * Numeric assurance inherits the shared interval sine's hardened host trig,
 * not a formal libm error guarantee.
 */
import { add, exactly, mul, reciprocal, sine, sub, type Interval } from "../interval";
import { copyPlainData } from "@permitzip/bim-kernel";
import { z } from "zod";

export interface TrailerHitchSegment {
  readonly signedLengthM: number;
  readonly curvaturePerM: number;
}
export interface TrailerHitchInput {
  readonly trailerAxleDistanceM: number;
  readonly initialAngleRad: Interval;
  readonly limitRad: number;
  readonly segments: readonly TrailerHitchSegment[];
}
export type TrailerHitchVerdict = "within_declared_limit" | "outside_declared_limit" | "not_proven";
export interface TrailerHitchWitness {
  readonly schema: "mutiny.trailer-hitch/1";
  readonly assurance: "hardened-host-trig";
  readonly request: TrailerHitchInput;
  /** Uniform power-of-two grid per segment, endpoint encloses every possible initial angle. */
  readonly endpoints: readonly (readonly Interval[])[];
  readonly endRad: Interval;
  readonly rangeRad: Interval;
  readonly verdict: TrailerHitchVerdict;
}
export type TrailerHitchRead =
  | { readonly status: "accepted"; readonly verdict: TrailerHitchVerdict; readonly endRad: Interval; readonly rangeRad: Interval }
  | { readonly status: "rejected"; readonly reason: string };
const HITCH_DATA_LIMITS = {depth:8,entries:30000,characters:16384};
const invalidWire = (): never => { throw new RangeError("Invalid trailer hitch wire data"); };
const intervalSchema = z.tuple([z.number().min(-10000).max(10000),z.number().min(-10000).max(10000)]).refine(([lo,hi])=>lo<=hi);
const segmentSchema = z.strictObject({signedLengthM:z.number().min(-20).max(20).refine(x=>Math.abs(x)>=0.001),curvaturePerM:z.number().min(-1).max(1)});
const requestSchema: z.ZodType<TrailerHitchInput> = z.strictObject({trailerAxleDistanceM:z.number().min(0.5).max(20),initialAngleRad:intervalSchema.refine(([lo,hi])=>lo>=-1.4&&hi<=1.4),limitRad:z.number().min(0.001).max(1.4),segments:z.array(segmentSchema).min(1).max(8).refine(x=>x.reduce((s,v)=>s+Math.abs(v.signedLengthM),0)<=40)});
const witnessSchema: z.ZodType<TrailerHitchWitness> = z.strictObject({schema:z.literal("mutiny.trailer-hitch/1"),assurance:z.literal("hardened-host-trig"),request:requestSchema,endpoints:z.array(z.array(intervalSchema).min(1).max(2048)).min(1).max(8),endRad:intervalSchema,rangeRad:intervalSchema,verdict:z.enum(["within_declared_limit","outside_declared_limit","not_proven"])});
function snapshot<T>(v:unknown,schema:z.ZodType<T>):T|null {
  const parsed=schema.safeParse(copyPlainData(v,invalidWire,HITCH_DATA_LIMITS));
  return parsed.success?parsed.data:null;
}
export function snapshotTrailerHitch(v:unknown):TrailerHitchInput|null {return snapshot(v,requestSchema);}
export function hitchSteps(s: TrailerHitchSegment): number {
  let n=1;
  while(Math.abs(s.signedLengthM)/n>0.01) n*=2;
  return n;
}
const eq = (a: Interval,b: Interval) => a[0]===b[0] && a[1]===b[1];
function sameRequest(a: TrailerHitchInput,b: TrailerHitchInput): boolean {
  return a.trailerAxleDistanceM===b.trailerAxleDistanceM && a.limitRad===b.limitRad && eq(a.initialAngleRad,b.initialAngleRad)
    && a.segments.length===b.segments.length && a.segments.every((x,j)=>{ const y=b.segments[j]; return y!==undefined && x.signedLengthM===y.signedLengthM && x.curvaturePerM===y.curvaturePerM; });
}
const hull = (a: Interval,b: Interval): Interval => [Math.min(a[0],b[0]),Math.max(a[1],b[1])];
const contains = (a: Interval,b: Interval) => a[0]<=b[0] && a[1]>=b[1];

/** Independent local certificate check: x'=k-sin(x)/L, |x''| <= (|k|+1/L)/L.
 * Autonomy and uniqueness preserve endpoint order and make each trajectory monotone
 * on a constant-curvature segment (a fixed point cannot be crossed). Thus endpoints
 * enclose the entire segment, not just sample positions. This checker does not
 * import the producer, ask it for a step, or trust its reported summaries.
 */
function checkedEndpoint(x: number, h: number, k: number, length: number): Interval {
  const inv=reciprocal(exactly(length)), ds=exactly(h);
  // Separate leader and follower angular displacements, rather than factoring h.
  const first=add(exactly(x),sub(mul(ds,exactly(k)),mul(mul(ds,inv),sine(exactly(x)))));
  const acc=mul(add(exactly(Math.abs(k)),inv),inv);
  const error=mul(mul(exactly(0.5),mul(ds,ds)),acc)[1];
  return add(first,[-error,error]);
}
export function readTrailerHitchWitness(authored: unknown, requested: TrailerHitchInput): TrailerHitchRead {
  try {
    const expected=snapshotTrailerHitch(requested),witness=snapshot(authored,witnessSchema);
    if(!expected||!witness||!sameRequest(witness.request,expected)||witness.endpoints.length!==expected.segments.length)
      return {status:"rejected",reason:"invalid or stale declaration"};
    let current=expected.initialAngleRad, range=current;
    let outside=current[0]>expected.limitRad || current[1]<-expected.limitRad;
    for(let j=0;j<expected.segments.length;j++) {
      const s=expected.segments[j], states=witness.endpoints[j];
      if (!s) return {status:"rejected",reason:"missing segment"};
      const n=hitchSteps(s), h=s.signedLengthM/n;
      if(!states || states.length!==n) return {status:"rejected",reason:"incomplete grid"};
      for(const next of states) {
        const lo=checkedEndpoint(current[0],h,s.curvaturePerM,expected.trailerAxleDistanceM);
        const hi=checkedEndpoint(current[1],h,s.curvaturePerM,expected.trailerAxleDistanceM);
        if(!contains(next,hull(lo,hi))) return {status:"rejected",reason:"endpoint enclosure too small"};
        current=next; range=hull(range,current);
        outside ||= current[0]>expected.limitRad || current[1]<-expected.limitRad;
      }
    }
    // Strict inequalities: exact tangency and unresolved overlap never count as within.
    const verdict: TrailerHitchVerdict=outside?"outside_declared_limit":range[0]>-expected.limitRad && range[1]<expected.limitRad?"within_declared_limit":"not_proven";
    if(witness.verdict!==verdict || !eq(witness.endRad,current) || !eq(witness.rangeRad,range))
      return {status:"rejected",reason:"summary differs from checked endpoints"};
    return {status:"accepted",verdict,endRad:current,rangeRad:range};
  } catch { return {status:"rejected",reason:"malformed receipt"}; }
}
