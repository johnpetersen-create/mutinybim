// SPDX-License-Identifier: Apache-2.0
import { topOver, type MasonryShape } from "./masonry-profile";

/**
 * Whether the masonry over an opening is shaped so that it could arch, by the
 * published conditions of the Concrete Masonry & Hardscapes Association. It is
 * a reading of geometry and takes no load off a lintel: the thrust an arch
 * puts on the masonry beside it is not worked out, so arching is never taken
 * as proven. Lengths are inches from the wall's start point.
 */
export const ARCHING_SOURCE = "CMHA CMU-MAN-007, Concrete Masonry Lintel Design Manual, Section 5.2";
export interface ArchingRead {
  readonly openingId: string;
  /** Not possible, or possible by its geometry with its thrust still to be shown. */
  readonly state: "not_possible" | "thrust_open";
  readonly why: readonly string[];
  /** Middle to middle of the bearings, and the masonry needed and there over the lintel. */
  readonly spanIn: number; readonly needOverIn: number; readonly overIn: number;
  /** Masonry each side before a joint, an opening or the wall's end. */
  readonly besideIn: readonly [number, number];
  /** Weight of the 45 degree triangle over the lintel. Null without unit weights. */
  readonly triangleLb: number | null;
  readonly source: string;
}
type Span = readonly [number, number];
interface Hole { readonly id: string; readonly span: Span; readonly z: Span }

export function readArching(o: {
  readonly lintel: { readonly openingId: string; readonly clearIn: number; readonly bearingIn: readonly [number, number]; readonly span: Span; readonly topIn: number };
  readonly bond: "running" | "stack"; readonly face: Span; readonly heightIn: number; readonly shape?: MasonryShape | undefined; readonly holes: readonly Hole[]; readonly joints: readonly Span[]; readonly facePsf: number | null; readonly say: (inches: number) => string;
}): ArchingRead {
  const { lintel: p, say } = o, spanIn = p.clearIn + (p.bearingIn[0] + p.bearingIn[1]) / 2, needOverIn = spanIn / 2 + 8;
  const top = o.shape ? topOver(o.shape.top, p.span, Infinity).reduce((n, [, z]) => Math.min(n, z), Infinity) : o.heightIn;
  const overIn = Math.max(0, (Number.isFinite(top) ? top : o.heightIn) - p.topIn);
  const mid = (p.span[0] + p.span[1]) / 2, reach: Span = [p.topIn, p.topIn + needOverIn];
  const stops = [...o.holes.filter((h) => h.id !== p.openingId && h.z[1] > p.topIn - 16 && h.z[0] < reach[1]).map((h) => h.span), ...o.joints];
  const left = Math.max(o.face[0], ...stops.map((s) => s[1]).filter((u) => u <= mid)), right = Math.min(o.face[1], ...stops.map((s) => s[0]).filter((u) => u >= mid));
  const own: Span = [mid - p.clearIn / 2, mid + p.clearIn / 2], besideIn = [Math.max(0, own[0] - left), Math.max(0, right - own[1])] as const;
  const inside = o.holes.find((h) => h.id !== p.openingId && h.span[0] < p.span[1] && h.span[1] > p.span[0] && h.z[1] > p.topIn && h.z[0] < reach[1]);
  const why: string[] = [];
  if (o.bond === "stack") why.push("the wall is in stack bond");
  if (overIn < needOverIn - 0.01) why.push(`${say(overIn)} of masonry is over the lintel, and an arch needs ${say(needOverIn)}`);
  if (Math.min(...p.bearingIn) < 4 - 0.01) why.push("a bearing is under 4 in");
  if (inside) why.push("another opening is in the masonry over it");
  if (o.joints.some((j) => j[1] > p.span[0] - 8 && j[0] < p.span[1] + 8)) why.push("a joint is at the opening");
  if (Math.min(...besideIn) <= Math.max(...p.bearingIn) + 0.01) why.push("no masonry is beside a bearing to take the thrust");
  const triangle = o.facePsf === null ? null : (o.facePsf * spanIn ** 2) / 4 / 144;
  return { openingId: p.openingId, state: why.length ? "not_possible" : "thrust_open", why: why.length ? why : ["its geometry meets the published conditions. The thrust on the masonry beside it, and any point load over it, are not worked out"], spanIn, needOverIn, overIn, besideIn, triangleLb: triangle, source: ARCHING_SOURCE };
}
