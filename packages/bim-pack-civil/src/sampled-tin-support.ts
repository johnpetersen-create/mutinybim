// SPDX-License-Identifier: Apache-2.0
/** Exact incidence and equal-height tests on the finite decoded binary64
 * coordinates supplied to a sampled station. No geometric tolerance, survey
 * accuracy or continuous coverage assertion is made here. */
export interface SampleTinFace {
  readonly sourceFaceIndex: number;
  readonly vertexIds: readonly [string, string, string];
  readonly ax: number; readonly ay: number; readonly az: number;
  readonly bx: number; readonly by: number; readonly bz: number;
  readonly cx: number; readonly cy: number; readonly cz: number;
}
export type SampleTinSupport =
  | { readonly status: "supported"; readonly elevationMm: number; readonly faces: readonly SampleTinFace[] }
  | { readonly status: "off_surface" | "ambiguous_surface"; readonly faces: readonly SampleTinFace[] }
  | { readonly status: "unsupported_surface"; readonly reason: "candidate_budget"; readonly faces: readonly SampleTinFace[] };

export const SAMPLED_TIN_BUCKET_LIMIT = 4096;
export const SAMPLED_TIN_EXACT_LIMIT = 512;

const bits = new DataView(new ArrayBuffer(8));
/** Common integer lattice: every finite binary64 equals an integer * 2^-1074. */
function exact(x: number): bigint {
  bits.setFloat64(0, x);
  const b = bits.getBigUint64(0);
  const exponent = Number((b >> 52n) & 2047n);
  const mantissa = b & ((1n << 52n) - 1n);
  const n = exponent === 0 ? mantissa : ((1n << 52n) | mantissa) << BigInt(exponent - 1);
  return b >> 63n === 0n ? n : -n;
}
interface XY { readonly x: bigint; readonly y: bigint }
const orient = (a: XY, b: XY, c: XY): bigint => (b.x-a.x)*(c.y-a.y) - (b.y-a.y)*(c.x-a.x);
interface Height { readonly n: bigint; readonly d: bigint }
/** Round an exact rational lattice elevation to nearest binary64, ties-even.
 * Avoid overflow from converting huge numerator/denominator individually. */
function elevation({ n, d }: Height): number {
  if (n === 0n) return 0;
  const negative = n < 0n;
  if (negative) n = -n;
  let e = n.toString(2).length - d.toString(2).length;
  if (e >= 0 ? n < (d << BigInt(e)) : (n << BigInt(-e)) < d) e--;
  const k = Math.max(-1074, e - 1074 - 52);
  const den = d << BigInt(k + 1074);
  let q = n / den;
  const twice = 2n * (n % den);
  if (twice > den || (twice === den && (q & 1n) !== 0n)) q++;
  return (negative ? -1 : 1) * Number(q) * 2 ** k;
}

export function sampleTinSupport(faces: readonly SampleTinFace[], x: number, y: number): SampleTinSupport {
  const hits: SampleTinFace[] = [];
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { status: "off_surface", faces: hits };
  // Do not let a pathological bucket or high-valence vertex turn one
  // station into an unbounded exact computation. Exhaustion is not support.
  if (faces.length > SAMPLED_TIN_BUCKET_LIMIT) return { status: "unsupported_surface", reason: "candidate_budget", faces: [] };
  const p = { x: exact(x), y: exact(y) };
  let h: Height | undefined, ambiguous = false, candidates = 0;
  for (const t of faces) {
    if (![t.ax,t.ay,t.az,t.bx,t.by,t.bz,t.cx,t.cy,t.cz].every(Number.isFinite)) continue;
    if (x < Math.min(t.ax,t.bx,t.cx) || x > Math.max(t.ax,t.bx,t.cx)
      || y < Math.min(t.ay,t.by,t.cy) || y > Math.max(t.ay,t.by,t.cy)) continue;
    if (++candidates > SAMPLED_TIN_EXACT_LIMIT) return { status: "unsupported_surface", reason: "candidate_budget", faces: [] };
    const a = { x: exact(t.ax), y: exact(t.ay) }, b = { x: exact(t.bx), y: exact(t.by) }, c = { x: exact(t.cx), y: exact(t.cy) };
    const det = orient(a,b,c);
    if (det === 0n) continue;
    const sign = det < 0n ? -1n : 1n;
    const wa = sign * orient(b,c,p), wb = sign * orient(c,a,p), wc = sign * orient(a,b,p);
    if (wa < 0n || wb < 0n || wc < 0n) continue;
    hits.push(t);
    const next = { n: wa*exact(t.az) + wb*exact(t.bz) + wc*exact(t.cz), d: sign*det };
    if (h && h.n*next.d !== next.n*h.d) ambiguous = true;
    h ??= next;
  }
  if (ambiguous) return { status: "ambiguous_surface", faces: hits };
  if (!h) return { status: "off_surface", faces: hits };
  const z = elevation(h);
  return Number.isFinite(z) ? { status: "supported", elevationMm: z, faces: hits } : { status: "off_surface", faces: hits };
}
