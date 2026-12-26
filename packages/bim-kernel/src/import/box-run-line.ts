import { matchesStatedRunLength, rectangleCorners } from "./shape";
import type { ImportPoint, ImportPort, ImportProduct, ImportSource } from "./types";

/**
 * Which way a run piece drawn as a box runs, when its stated length fits more than one of the box's edges (a level
 * piece as long as it is deep). The length alone can't say, so its openings and what it joins do: a run's line goes
 * in at one end and out at the other. Settled once, before any rule reads the piece, so the run rule, the fittings
 * and the joins all see the same line (`runSweep`).
 */

/** Why such a piece stays linked when nothing settles it (read after "its shape is"). */
export const BOX_LINE_UNSETTLED = "a box, the length the file states fits more than one of its edges, and neither its openings nor what it joins says which of them it runs along";

/** How near a stated opening must be to the middle of an end, and how far a neighbour may reach past one, mm. */
const MEET_MM = 1;

const sub = (p: ImportPoint, q: ImportPoint): ImportPoint => ({ x: p.x - q.x, y: p.y - q.y, z: p.z - q.z });
const add = (p: ImportPoint, q: ImportPoint, k = 1): ImportPoint => ({ x: p.x + q.x * k, y: p.y + q.y * k, z: p.z + q.z * k });
const dot = (p: ImportPoint, q: ImportPoint): number => p.x * q.x + p.y * q.y + p.z * q.z;
const len = (p: ImportPoint): number => Math.hypot(p.x, p.y, p.z);

interface Edge {
  readonly vector: ImportPoint;
  readonly unit: ImportPoint;
  readonly half: number;
  /** The stated length fits it. */
  readonly fits: boolean;
}
interface Box {
  readonly corner: ImportPoint;
  readonly centre: ImportPoint;
  /** The profile's two sides, then the push. */
  readonly edges: readonly [Edge, Edge, Edge];
}

/** The piece as a square box whose stated length fits two or three of its edges, else null (`runSweep` reads it alone). */
function tiedBox(p: ImportProduct): Box | null {
  const [only, ...rest] = p.geometry.extrusions;
  if (p.runLength === undefined || !only || only.circle || rest.length > 0 || p.geometry.unread) return null;
  const corners = only.rectangle ? only.base : rectangleCorners(only.base);
  const [a, b, c] = corners ?? [];
  if (!a || !b || !c) return null;
  const edge = (vector: ImportPoint): Edge => {
    const l = len(vector);
    return { vector, unit: { x: vector.x / l, y: vector.y / l, z: vector.z / l }, half: l / 2, fits: matchesStatedRunLength(l, p.runLength) };
  };
  const edges = [edge(sub(b, a)), edge(sub(c, b)), edge(only.along)] as const;
  if (edges.filter((e) => e.fits).length < 2 || edges.some((e) => !(e.half > 0))) return null;
  const [s, t, push] = edges;
  if (Math.abs(dot(s.unit, push.unit)) > 0.009 || Math.abs(dot(t.unit, push.unit)) > 0.009) return null;
  return { corner: a, centre: edges.reduce((at, e) => add(at, e.vector, 0.5), a), edges };
}

/** Points a product is known to lie within: its solids' corners when all were read, its box in the world, and its box along its own axes. */
function pointsAround(p: ImportProduct): ImportPoint[][] {
  const corners = (b: { readonly min: ImportPoint; readonly max: ImportPoint }): ImportPoint[] =>
    [b.min.x, b.max.x].flatMap((x) => [b.min.y, b.max.y].flatMap((y) => [b.min.z, b.max.z].map((z) => ({ x, y, z }))));
  const out = p.geometry.bounds ? [corners(p.geometry.bounds)] : [];
  const solids = p.geometry.unread ? [] : p.geometry.extrusions;
  if (solids.length > 0) out.push(solids.flatMap((e) => e.base.flatMap((q) => [q, add(q, e.along)])));
  const own = p.placement;
  if (own?.bounds) {
    const { xAxis: x, zAxis: z } = own;
    const y = { x: z.y * x.z - z.z * x.y, y: z.z * x.x - z.x * x.z, z: z.x * x.y - z.y * x.x };
    out.push(corners(own.bounds).map((q) => add(add(add(own.origin, x, q.x), y, q.y), z, q.z)));
  }
  return out;
}

interface BoxEnd { readonly edge: Edge; readonly way: 1 | -1 }

/** All ends consistent with at least one placement. Conflicting placements cannot choose the run's axis by file order. */
function endsOf(box: Box, port: ImportPort, joined: readonly { readonly port: ImportPort; readonly product: ImportProduct }[]): BoxEnd[] {
  const ends = box.edges.filter((e) => e.fits).flatMap((edge) => ([1, -1] as const).map((way) => ({ edge, way })));
  const positions = [port.position, ...joined.map((j) => j.port.position)];
  const placed = ends.filter(({ edge, way }) => {
    const centre = add(box.centre, edge.unit, way * edge.half);
    return positions.some((at) => at && len(sub(at, centre)) <= MEET_MM);
  });
  if (placed.length > 0) return placed;
  // No place that is an end's: the side of the box its neighbour is wholly beyond, across from that end.
  return ends.filter(({ edge, way }) => joined.some(({ product }) => pointsAround(product).some((corners) => {
    const reach = (e: Edge) => corners.map((q) => dot(sub(q, box.centre), e.unit));
    return Math.min(...reach(edge).map((d) => d * way)) >= edge.half - MEET_MM
      && box.edges.every((e) => e === edge || (Math.min(...reach(e)) < e.half && Math.max(...reach(e)) > -e.half));
  })));
}

/**
 * The edge the piece runs along: the only one with an opening at each end; or, for a piece with one opening placed
 * and no more than two in all (a free end), the one that opening is at the end of. A piece with more than two may
 * have a branch on its side, so each of them must be placed.
 */
function lineOf(box: Box, p: ImportProduct, joinedTo: (port: ImportPort) => readonly { readonly port: ImportPort; readonly product: ImportProduct }[]): Edge | null {
  const placed: BoxEnd[] = [];
  for (const port of p.ports) {
    const candidates = endsOf(box, port, joinedTo(port));
    if (candidates.length > 1) return null;
    if (candidates[0]) placed.push(candidates[0]);
  }
  if (p.ports.length > 2 && placed.length < p.ports.length) return null;
  const through = box.edges.filter((edge) => ([1, -1] as const).every((way) => placed.some((e) => e.edge === edge && e.way === way)));
  if (through.length > 0) return through.length === 1 ? through[0] ?? null : null;
  return p.ports.length <= 2 && placed.length === 1 ? placed[0]?.edge ?? null : null;
}

/** The same solid drawn along `line`: the box's end pushed along it, from its west end (then south, then bottom). */
function drawnAlong(box: Box, line: Edge): { readonly base: readonly ImportPoint[]; readonly along: ImportPoint } {
  const [s, t] = box.edges.filter((e) => e !== line) as [Edge, Edge];
  const v = line.vector;
  const back = (Math.abs(v.x) > 0.5 ? v.x : Math.abs(v.y) > 0.5 ? v.y : v.z) < 0;
  const a = back ? add(box.corner, v) : box.corner;
  const b = add(a, s.vector);
  return { base: [a, b, add(b, t.vector), add(a, t.vector)], along: back ? { x: -v.x, y: -v.y, z: -v.z } : v };
}

/** The source with every such piece drawn along its line, or its shape marked unread when nothing says which. The same source when it has none. */
export function settleBoxRuns(source: ImportSource): ImportSource {
  const tied = new Map(source.products.flatMap((p) => {
    const box = tiedBox(p);
    return box ? [[p, box] as const] : [];
  }));
  if (tied.size === 0) return source;
  const owners = new Map(source.products.flatMap((product) => product.ports.map((port) => [port.id, { port, product }] as const)));
  const joinedTo = (port: ImportPort) => port.connectedTo.flatMap((id) => owners.get(id) ?? []);
  const products = source.products.map((p) => {
    const box = tied.get(p);
    if (!box) return p;
    const line = lineOf(box, p, joinedTo);
    if (!line) return { ...p, geometry: { ...p.geometry, unread: BOX_LINE_UNSETTLED } };
    // Along its push already: as the file draws it.
    return line === box.edges[2] ? p : { ...p, geometry: { ...p.geometry, extrusions: [drawnAlong(box, line)] } };
  });
  return { ...source, products };
}
