import type { Vec2 } from "../types";
import type { Box } from "./space-geometry";

const MAX_BAND_WORK = 262_144;
const MAX_BANDS = 2048;
// Bound exact products and keep the final rational-to-length conversion finite.
const MAX_GRID_COORD = 1n << 100n;

export interface CoverageRing { readonly points: readonly Vec2[]; readonly cutId?: number; readonly roomId?: string }
interface GridPoint { readonly x: bigint; readonly y: bigint }
interface Fraction { readonly n: bigint; readonly d: bigint }
interface SpanEdge {
  readonly a: GridPoint;
  readonly b: GridPoint;
  readonly dx: bigint;
  readonly dy: bigint;
  readonly cutId?: number;
  readonly roomId?: string;
}
interface Dyadic { readonly n: bigint; readonly exponent: number }

const cmp = (a: Fraction, b: Fraction): number => {
  const difference = a.n * b.d - b.n * a.d;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
};
const difference = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
const midpoint = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.d + b.n * a.d, d: 2n * a.d * b.d });
const integer = (n: bigint): Fraction => ({ n, d: 1n });

function reduced(x: Fraction): Fraction {
  let a = x.n < 0n ? -x.n : x.n;
  let b = x.d;
  while (b !== 0n) [a, b] = [b, a % b];
  return { n: x.n / a, d: x.d / a };
}

// Lift the stored binary coordinates without snapping. Exact predicates keep
// crossing order and coincident edges stable even in nearly parallel plans.
function exactGrid(rings: readonly CoverageRing[]) {
  const origin = rings[0]?.points[0];
  if (!origin) return;
  const bits = new DataView(new ArrayBuffer(8));
  let scale: number | undefined;
  const dyadic = (value: number): Dyadic => {
    bits.setFloat64(0, value);
    const raw = bits.getBigUint64(0);
    const encoded = Number((raw >> 52n) & 0x7ffn);
    let n = (raw & ((1n << 52n) - 1n)) | (encoded === 0 ? 0n : 1n << 52n);
    let exponent = encoded === 0 ? -1074 : encoded - 1075;
    if (n !== 0n) {
      while ((n & 1n) === 0n) { n >>= 1n; exponent++; }
      scale = scale === undefined ? exponent : Math.min(scale, exponent);
    }
    return { n: raw >> 63n ? -n : n, exponent };
  };
  const lifted = rings.map(({ points }) => points.map(({ x, y }) => ({ x: dyadic(x), y: dyadic(y) })));
  const unitExponent = scale ?? 0;
  const lift = ({ n, exponent }: Dyadic) => n === 0n ? 0n : n << BigInt(exponent - unitExponent);
  const ox = lift(dyadic(origin.x)), oy = lift(dyadic(origin.y));
  const local = lifted.map((ring) => ring.map((p) => ({ x: lift(p.x) - ox, y: lift(p.y) - oy })));
  if (local.some((ring) => ring.some((p) => p.x <= -MAX_GRID_COORD || p.x >= MAX_GRID_COORD || p.y <= -MAX_GRID_COORD || p.y >= MAX_GRID_COORD))) return;
  const outer = local[0] ?? [];
  return {
    local, toLength: ({ n, d }: Fraction) => (Number(n) / Number(d)) * 2 ** unitExponent,
    xMin: outer.reduce((best, p) => p.x < best ? p.x : best, 0n),
    xMax: outer.reduce((best, p) => p.x > best ? p.x : best, 0n),
    origin,
  };
}

function yAt(edge: SpanEdge, x: Fraction): Fraction {
  const d = edge.dx * x.d;
  return { n: edge.a.y * d + edge.dy * (x.n - edge.a.x * x.d), d };
}

function crossing(a: SpanEdge, b: SpanEdge): Fraction | undefined {
  if (a.b.x <= b.a.x || b.b.x <= a.a.x) return;
  let d = a.dx * b.dy - a.dy * b.dx;
  if (d === 0n) return;
  const x = b.a.x - a.a.x, y = b.a.y - a.a.y;
  let at = x * b.dy - y * b.dx, bt = x * a.dy - y * a.dx;
  if (d < 0n) { d = -d; at = -at; bt = -bt; }
  // An endpoint already cuts the sweep at its own x. Collinear segments
  // are grouped at identical y rather than treated as intersections.
  if (at <= 0n || at >= d || bt <= 0n || bt >= d) return;
  return reduced({ n: a.a.x * d + a.dx * at, d });
}

type Cell = (mm2: number, roomIds: ReadonlySet<string>, region: () => { box: Box; outline: readonly Vec2[] }) => void;

/**
 * Visits positive disjoint slab cells from validated rings, the slab's outer
 * ring first. Bands between consecutive corner and crossing x values are
 * trapezoids, so their areas are exact up to the final conversion. A refusal
 * invalidates any cells already visited.
 */
export function visitDiagonalCoverage(rings: readonly CoverageRing[], cell: Cell): "complex" | "unreadable" | undefined {
  const grid = exactGrid(rings);
  if (!grid) return "unreadable";
  const { local, toLength, xMin, xMax, origin } = grid;
  const edges: SpanEdge[] = [], cuts = new Map<string, Fraction>();
  const addCut = (x: Fraction) => {
    if (xMin * x.d <= x.n && x.n <= xMax * x.d) cuts.set(x.n.toString() + "/" + x.d.toString(), x);
  };
  for (const [index, ring] of local.entries()) {
    const cutId = rings[index]?.cutId;
    const roomId = rings[index]?.roomId;
    for (const [i, p] of ring.entries()) {
      addCut(integer(p.x));
      const q = ring[(i + 1) % ring.length];
      if (!q || p.x === q.x) continue;
      const [a, b] = p.x < q.x ? [p, q] : [q, p];
      edges.push({
        a, b, dx: b.x - a.x, dy: b.y - a.y,
        ...(cutId === undefined ? {} : { cutId }),
        ...(roomId === undefined ? {} : { roomId }),
      });
    }
  }
  const tooComplex = () => cuts.size > 1 + MAX_BANDS || (cuts.size - 1) * edges.length > MAX_BAND_WORK;
  if (tooComplex()) return "complex";
  for (const [i, a] of edges.entries()) {
    for (const b of edges.slice(i + 1)) {
      const x = crossing(a, b);
      if (x) { addCut(x); if (tooComplex()) return "complex"; }
    }
  }

  const xs = [...cuts.values()].sort(cmp);
  for (const [i, x1] of xs.entries()) {
    const x0 = xs[i - 1];
    if (!x0) continue;
    const mid = midpoint(x0, x1);
    // Between two consecutive vertex/crossing events lines cannot change order.
    // The midpoint only sorts edges. The area uses both exact endpoints.
    const entries = edges.filter(({ a, b }) => a.x * x0.d <= x0.n && x1.n <= b.x * x1.d)
      .map((edge) => ({ edge, y: yAt(edge, mid) })).sort((a, b) => cmp(a.y, b.y));
    const active = new Set<string>();
    const activeCuts = new Set<number>();
    const width = toLength(difference(x1, x0));
    let inSlab = false, at = 0;
    for (let lower = entries[at]; lower; lower = entries[at]) {
      for (let entry = entries[at]; entry && cmp(entry.y, lower.y) === 0; entry = entries[++at]) {
        const { roomId, cutId } = entry.edge;
        if (roomId !== undefined) {
          if (!active.delete(roomId)) active.add(roomId);
        } else if (cutId !== undefined) {
          if (!activeCuts.delete(cutId)) activeCuts.add(cutId);
        } else {
          inSlab = !inSlab;
        }
      }
      const upper = entries[at];
      if (!inSlab || activeCuts.size > 0 || !upper) continue;
      const low0 = yAt(lower.edge, x0), low1 = yAt(lower.edge, x1);
      const high0 = yAt(upper.edge, x0), high1 = yAt(upper.edge, x1);
      const gap0 = difference(high0, low0), gap1 = difference(high1, low1);
      if (gap0.n < 0n || gap1.n < 0n) return "unreadable";
      const mm2 = width * (toLength(gap0) + toLength(gap1)) / 2;
      if (!(mm2 > 0) || !Number.isFinite(mm2)) return "unreadable";
      cell(mm2, active, () => {
        const xLeft = origin.x + toLength(x0), xRight = origin.x + toLength(x1);
        const yLowLeft = origin.y + toLength(low0), yLowRight = origin.y + toLength(low1);
        const yHighLeft = origin.y + toLength(high0), yHighRight = origin.y + toLength(high1);
        return {
          box: { minX: xLeft, maxX: xRight, minY: Math.min(yLowLeft, yLowRight), maxY: Math.max(yHighLeft, yHighRight) },
          outline: [
            { x: xLeft, y: yLowLeft }, { x: xRight, y: yLowRight },
            ...(gap1.n === 0n ? [] : [{ x: xRight, y: yHighRight }]),
            ...(gap0.n === 0n ? [] : [{ x: xLeft, y: yHighLeft }]),
          ],
        };
      });
    }
    if (inSlab || activeCuts.size > 0 || active.size > 0) return "unreadable";
  }
  return undefined;
}
