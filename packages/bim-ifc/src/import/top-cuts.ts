import type { ImportExtrusion, ImportPoint, ImportTopCut } from "@permitzip/bim-kernel";
import type { ReadEntity, StepToken } from "../read";
import type { Frame, GeometryReader } from "./geometry";

/**
 * The tops of upright solids cut by planes, read as those planes (`ImportTopCut`), for walls whose top isn't level:
 * a half-space clipping an extrusion (Revit's gables and walls cut to a roof), and the top faces of a brep that is an
 * upright prism but for its top (ArchiCAD's dormer cheeks, knee walls and gables). Their feet too, cut by a
 * half-space from below (Revit's walls standing on a stair or ramp). Neither guesses: anything else is
 * null, and the shape stays unread as before.
 */

/** Corners at the same height, or a face upright, to this, mm. */
const FLAT_MM = 0.5;
/** A face whose normal's upward part is below this is upright (about 0.06 degrees). */
const UPRIGHT = 1e-3;
/** A top face's projected area may differ from the footprint's by this share. */
const AREA_SHARE = 1e-3;

const dot = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
// A frame's own (geometry.ts has the same; kept here so this file doesn't import geometry.ts at run time, which imports it).
const turn = (f: Frame, v: ImportPoint): ImportPoint => ({ x: f.x.x * v.x + f.y.x * v.y + f.z.x * v.z, y: f.x.y * v.x + f.y.y * v.y + f.z.y * v.z, z: f.x.z * v.x + f.y.z * v.y + f.z.z * v.z });
const apply = (f: Frame, p: ImportPoint): ImportPoint => {
  const r = turn(f, p);
  return { x: f.o.x + r.x, y: f.o.y + r.y, z: f.o.z + r.z };
};
const compose = (outer: Frame, inner: Frame): Frame => ({ o: apply(outer, inner.o), x: turn(outer, inner.x), y: turn(outer, inner.y), z: turn(outer, inner.z) });
const unit = (a: ImportPoint): ImportPoint => {
  const l = Math.hypot(a.x, a.y, a.z);
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};

/**
 * The cut a DIFFERENCE's half-space makes in the top of `first` (one upright extrusion), or null: the half-space's
 * removed side must face up (not upright), and a bounded half-space's boundary must stand upright, so it bounds the
 * cut to a plan polygon. A boxed half-space's box only helps a renderer; the cut is its plane's.
 */
export function clipTopCut(geo: GeometryReader, e: ReadEntity, frame: Frame): ImportTopCut | null {
  return clipCut(geo, e, frame, 1);
}

/** As `clipTopCut`, the cut a half-space makes in the foot of `first`: its removed side faces down, its normal too. */
export function clipFootCut(geo: GeometryReader, e: ReadEntity, frame: Frame): ImportTopCut | null {
  return clipCut(geo, e, frame, -1);
}

function clipCut(geo: GeometryReader, e: ReadEntity, frame: Frame, side: 1 | -1): ImportTopCut | null {
  if (e.args[0]?.kind !== "enum" || e.args[0].value !== "DIFFERENCE") return null;
  const cut = geo.entity(e.args[2]);
  if (!cut || !["IFCHALFSPACESOLID", "IFCPOLYGONALBOUNDEDHALFSPACE", "IFCBOXEDHALFSPACE"].includes(cut.type)) return null;
  const plane = geo.entity(cut.args[0]);
  const flag = cut.args[1];
  if (plane?.type !== "IFCPLANE" || flag?.kind !== "enum" || (flag.value !== "T" && flag.value !== "F")) return null;
  const local = compose(frame, geo.axis2(plane.args[0]));
  const normal = geo.planeNormal(local);
  if (!normal) return null;
  // AgreementFlag TRUE: the plane's normal points away from the half-space's material, the part that is removed.
  const n = flag.value === "T" ? { x: -normal.x, y: -normal.y, z: -normal.z } : normal;
  if (!(side * n.z > UPRIGHT)) return null;
  if (cut.type !== "IFCPOLYGONALBOUNDEDHALFSPACE") return { point: local.o, normal: n };
  const at = compose(frame, geo.axis2(cut.args[2]));
  const up = unit(at.z);
  if (!(Math.abs(up.z) > 1 - 1e-6)) return null;
  const line = geo.entity(cut.args[3]);
  const pts = line?.type === "IFCPOLYLINE" && line.args[0]?.kind === "list" ? line.args[0].items.map((r) => geo.point(r)) : [];
  if (pts.length < 3 || pts.some((p) => !p)) return null;
  const within = (pts as ImportPoint[]).map((p) => apply(at, { x: p.x, y: p.y, z: 0 })).map((p) => ({ x: p.x, y: p.y }));
  const [first, last] = [within[0], within[within.length - 1]];
  if (first && last && Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) within.pop();
  return within.length >= 3 ? { point: local.o, normal: n, within } : null;
}

/** `extrusion` with `cut` added to its top cuts. */
export function withTopCut(extrusion: ImportExtrusion, cut: ImportTopCut): ImportExtrusion {
  return { ...extrusion, topCuts: [...(extrusion.topCuts ?? []), cut] };
}

/** `extrusion` with `cut` added to its foot cuts. */
export function withFootCut(extrusion: ImportExtrusion, cut: ImportTopCut): ImportExtrusion {
  return { ...extrusion, footCuts: [...(extrusion.footCuts ?? []), cut] };
}

/** Twice a plan loop's signed area. */
const area2 = (loop: readonly { x: number; y: number }[]): number => loop.reduce((sum, p, i) => {
  const q = loop[(i + 1) % loop.length] as { x: number; y: number };
  return sum + p.x * q.y - q.x * p.y;
}, 0);

/**
 * A closed shell that is an upright prism but for its top and its foot, as the prism from its lowest corner to
 * its highest and the cuts its top and bottom faces make: every face upright or lying (each a plane), and each point
 * of the footprint under exactly one lying face's middle and over one (so each lying face is a bottom face or a top
 * face, told by which of the two it is at its own middle); the bottom faces making one outline with no holes, and the
 * top faces and the bottom faces, seen from above, each covering it once (their areas add up to its area, so no face
 * overhangs another). A bottom face above the lowest corner is a cut from below (`footCuts`: a wall's foot stepped
 * up over part of its length). Null for anything else.
 */
export function cappedPrism(geo: GeometryReader, shellRef: StepToken | undefined, frame: Frame, maxFaces: number): ImportExtrusion | null {
  const shell = geo.entity(shellRef);
  const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
  if (faceRefs.length < 5 || faceRefs.length > maxFaces) return null;
  const faces: ImportPoint[][] = [];
  for (const f of faceRefs) {
    const bounds = geo.entity(f)?.args[0];
    if (bounds?.kind !== "list" || bounds.items.length !== 1) return null;
    const loop = geo.entity(geo.entity(bounds.items[0])?.args[0]);
    const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
    const pts = refs.map((r) => geo.point(r));
    if (pts.length < 3 || pts.some((p) => !p)) return null;
    faces.push((pts as ImportPoint[]).map((p) => apply(frame, p)));
  }
  return cappedPrismOf(faces, maxFaces);
}

/**
 * `cappedPrism` read from faces in world space, each one loop: a shell's, or a face set's with the triangles in one
 * plane put back together (`mergeCoplanar`). Null for anything else.
 */
export function cappedPrismOf(read: readonly (readonly ImportPoint[])[], maxFaces: number): ImportExtrusion | null {
  if (read.length < 5 || read.length > maxFaces) return null;
  const faces = read.map((loop) => [...loop]);
  // Every face there: read from the lying faces alone, a shell missing an upright face would pass for a prism.
  if (!closesRound(faces)) return null;
  const { min: { z: zMin }, max: { z: zMax } } = boxOf(faces.flat());
  if (!(zMax - zMin > 1)) return null;
  const lying: { pts: ImportPoint[]; n: ImportPoint }[] = [];
  for (const pts of faces) {
    // Newell's normal: the way the face's loop turns.
    const sum = pts.reduce((s, p, i) => {
      const q = pts[(i + 1) % pts.length] as ImportPoint;
      return { x: s.x + (p.y - q.y) * (p.z + q.z), y: s.y + (p.z - q.z) * (p.x + q.x), z: s.z + (p.x - q.x) * (p.y + q.y) };
    }, { x: 0, y: 0, z: 0 });
    // A face with no area (an edge written there and back) covers nothing: neither upright nor lying.
    if (!(Math.hypot(sum.x, sum.y, sum.z) > 0)) continue;
    // Which way a face's loop runs isn't trusted: a face is told by where it is, and its normal taken upward.
    const turned = unit(sum);
    if (Math.abs(turned.z) <= UPRIGHT) continue;
    const n = turned.z > 0 ? turned : { x: -turned.x, y: -turned.y, z: -turned.z };
    // Every corner on the face's plane.
    if (pts.some((p) => Math.abs(dot(n, { x: p.x - (pts[0] as ImportPoint).x, y: p.y - (pts[0] as ImportPoint).y, z: p.z - (pts[0] as ImportPoint).z })) > FLAT_MM)) return null;
    lying.push({ pts, n });
  }
  // A lying face is a bottom face or a top face by what is over and under its middle: one other lying face, above it
  // or below it. A face flat at the lowest corner is a bottom face whatever lies over it.
  const bottoms: ImportPoint[][] = [];
  const raised: { pts: ImportPoint[]; n: ImportPoint }[] = [];
  const tops: { pts: ImportPoint[]; n: ImportPoint }[] = [];
  for (const face of lying) {
    // A face no wider seen from above than corners are apart on one plane (a sliver writers leave where two edges
    // meet) covers nothing: neither.
    const { min, max } = boxOf(face.pts);
    const extent = Math.hypot(max.x - min.x, max.y - min.y);
    if (Math.abs(area2(face.pts)) / 2 <= FLAT_MM * extent) continue;
    if (face.pts.every((p) => Math.abs(p.z - zMin) <= FLAT_MM)) {
      bottoms.push(face.pts);
      continue;
    }
    const mid = middleOf(face.pts, lying.map((f) => f.pts));
    if (!mid) return null;
    const over = lying.filter((f) => f !== face && insidePlan(mid, f.pts));
    if (over.length !== 1) return null;
    const other = over[0] as (typeof lying)[number];
    const [here, there] = [heightOn(face, mid), heightOn(other, mid)];
    if (Math.abs(here - there) <= FLAT_MM) return null;
    if (here > there) tops.push(face);
    else {
      bottoms.push(face.pts);
      raised.push(face);
    }
  }
  if (bottoms.length === 0 || tops.length === 0) return null;
  // The bottom faces' edges, those two of them share taken out: what is left goes once round the outline.
  const key = (p: ImportPoint): string => `${Math.round(p.x / FLAT_MM)},${Math.round(p.y / FLAT_MM)}`;
  const edges = new Map<string, [ImportPoint, ImportPoint]>();
  for (const face of bottoms) {
    // Each face clockwise seen from above (looking down), so an edge two faces share runs opposite ways in them; a
    // corner on a straight edge left out, so an edge one face splits where another meets it is still one edge.
    const loop = straightened(area2(face) > 0 ? [...face].reverse() : face);
    for (const [i, p] of loop.entries()) {
      const q = loop[(i + 1) % loop.length] as ImportPoint;
      if (key(p) === key(q)) continue;
      const back = `${key(q)}>${key(p)}`;
      if (edges.has(back)) edges.delete(back);
      else edges.set(`${key(p)}>${key(q)}`, [p, q]);
    }
  }
  const next = new Map<string, [ImportPoint, ImportPoint]>();
  for (const edge of edges.values()) {
    if (next.has(key(edge[0]))) return null;
    next.set(key(edge[0]), edge);
  }
  const [first] = edges.values();
  if (!first) return null;
  const outline: ImportPoint[] = [];
  for (let edge: [ImportPoint, ImportPoint] | undefined = first; edge && outline.length <= edges.size; edge = next.get(key(edge[1]))) {
    outline.push({ x: edge[0].x, y: edge[0].y, z: zMin });
    if (key(edge[1]) === key(first[0])) break;
  }
  if (outline.length !== edges.size || outline.length < 3) return null;
  // The top faces cover the footprint once: their areas in plan add up to its area.
  const footprint = Math.abs(area2(outline));
  const covered = tops.reduce((sum, t) => sum + Math.abs(area2(t.pts)), 0);
  if (Math.abs(covered - footprint) > AREA_SHARE * footprint) return null;
  const under = bottoms.reduce((sum, pts) => sum + Math.abs(area2(pts)), 0);
  if (Math.abs(under - footprint) > AREA_SHARE * footprint) return null;
  // The footprint anticlockwise seen from above.
  const base = area2(outline) < 0 ? [...outline].reverse() : outline;
  const topCuts: ImportTopCut[] = tops.map(({ pts, n }) => ({ point: pts[0] as ImportPoint, normal: n, within: pts.map((p) => ({ x: p.x, y: p.y })) }));
  // A bottom face above the lowest corner cuts away what is under it: its normal pointing down, into that part.
  const footCuts: ImportTopCut[] = raised.map(({ pts, n }) => ({ point: pts[0] as ImportPoint, normal: { x: -n.x, y: -n.y, z: -n.z }, within: pts.map((p) => ({ x: p.x, y: p.y })) }));
  return { base, along: { x: 0, y: 0, z: zMax - zMin }, topCuts, ...(footCuts.length > 0 ? { footCuts } : {}) };
}

/** Corners this close are one corner, and a corner this near an edge lies on it, mm. */
const JOIN_MM = 0.05;

/**
 * Whether faces close round a solid: every edge of every face, split where another face's corner lies on it (a
 * T-junction, where a writer splits one face and not its neighbour), shared by exactly two faces. The corners an edge
 * might pass through are looked up from a list sorted along the shape's longest side, so a face of many corners costs
 * about as much as it has corners; a shape whose lookups still run past `CLOSE_CHECKS` (edges lying over one another
 * all along it, no wall's shape) counts as not closing, and its wall stays linked.
 */
function closesRound(faces: readonly (readonly ImportPoint[])[]): boolean {
  const key = (p: ImportPoint): string => `${Math.round(p.x / JOIN_MM)},${Math.round(p.y / JOIN_MM)},${Math.round(p.z / JOIN_MM)}`;
  const corners = new Map<string, ImportPoint>();
  for (const loop of faces) for (const p of loop) if (!corners.has(key(p))) corners.set(key(p), p);
  // The axis the corners spread furthest along, and the corners sorted along it.
  const box = boxOf([...corners.values()]);
  const spread = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
  const axis = spread.indexOf(Math.max(spread[0] as number, spread[1] as number, spread[2] as number));
  const at = (p: ImportPoint): number => (axis === 0 ? p.x : axis === 1 ? p.y : p.z);
  const sorted = [...corners.entries()].map(([k, p]) => ({ k, p, s: at(p) })).sort((a, b) => a.s - b.s);
  /** The first index in `sorted` at or past `s`. */
  const from = (s: number): number => {
    let [lo, hi] = [0, sorted.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((sorted[mid] as (typeof sorted)[number]).s < s) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  let checks = 0;
  const counts = new Map<string, number>();
  for (const loop of faces) {
    // A face with no area (an edge written there and back) closes nothing and opens nothing.
    const newell = loop.reduce((n, p, i) => {
      const q = loop[(i + 1) % loop.length] as ImportPoint;
      return { x: n.x + (p.y - q.y) * (p.z + q.z), y: n.y + (p.z - q.z) * (p.x + q.x), z: n.z + (p.x - q.x) * (p.y + q.y) };
    }, { x: 0, y: 0, z: 0 });
    const o = loop[0] as ImportPoint;
    const span = loop.reduce((m, p) => Math.max(m, Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z)), 0);
    if (Math.hypot(newell.x, newell.y, newell.z) / 2 <= JOIN_MM * span) continue;
    for (const [i, a] of loop.entries()) {
      const b = loop[(i + 1) % loop.length] as ImportPoint;
      const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
      const l2 = dot(d, d);
      const [ka, kb] = [key(a), key(b)];
      if (ka === kb || !(l2 > 0)) continue;
      // The corners on this edge, in order along it: only those within reach of it along the sorted axis are tried.
      const on: { p: ImportPoint; t: number }[] = [];
      const [s0, s1] = [Math.min(at(a), at(b)) - JOIN_MM, Math.max(at(a), at(b)) + JOIN_MM];
      for (let j = from(s0); j < sorted.length; j++) {
        const c = sorted[j] as (typeof sorted)[number];
        if (c.s > s1) break;
        if (++checks > CLOSE_CHECKS) return false;
        if (c.k === ka || c.k === kb) continue;
        const t = dot({ x: c.p.x - a.x, y: c.p.y - a.y, z: c.p.z - a.z }, d) / l2;
        if (t > 0 && t < 1 && Math.hypot(a.x + d.x * t - c.p.x, a.y + d.y * t - c.p.y, a.z + d.z * t - c.p.z) <= JOIN_MM) on.push({ p: c.p, t });
      }
      on.sort((m, n) => m.t - n.t);
      const run = [a, ...on.map(({ p }) => p), b];
      for (let j = 0; j + 1 < run.length; j++) {
        const [u, w] = [key(run[j] as ImportPoint), key(run[j + 1] as ImportPoint)];
        const edge = u < w ? `${u}|${w}` : `${w}|${u}`;
        counts.set(edge, (counts.get(edge) ?? 0) + 1);
      }
    }
  }
  return counts.size > 0 && [...counts.values()].every((n) => n === 2);
}

/**
 * The most corners `closesRound` tries against a shape's edges. A shape whose edges each pass few corners (any wall in
 * the sample files) needs about as many tries as it has corners, far below this.
 */
const CLOSE_CHECKS = 2_000_000;

/** The least and greatest x, y and z of `pts` (no spread into `Math.min`, which a face of very many corners overflows). */
function boxOf(pts: readonly ImportPoint[]): { min: ImportPoint; max: ImportPoint } {
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of pts) {
    min.x = Math.min(min.x, p.x);
    min.y = Math.min(min.y, p.y);
    min.z = Math.min(min.z, p.z);
    max.x = Math.max(max.x, p.x);
    max.y = Math.max(max.y, p.y);
    max.z = Math.max(max.z, p.z);
  }
  return { min, max };
}

/** A loop seen from above without the corners that lie on the straight line between their neighbours. */
function straightened(loop: readonly ImportPoint[]): ImportPoint[] {
  const out = [...loop];
  for (let i = 0; out.length > 3 && i < out.length; ) {
    const a = out[(i + out.length - 1) % out.length] as ImportPoint;
    const p = out[i] as ImportPoint;
    const b = out[(i + 1) % out.length] as ImportPoint;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    const off = l > 1e-9 ? Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / l : Math.hypot(p.x - a.x, p.y - a.y);
    const between = (p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y) >= 0 && (p.x - b.x) * (a.x - b.x) + (p.y - b.y) * (a.y - b.y) >= 0;
    if (off <= FLAT_MM && between) out.splice(i, 1);
    else i += 1;
  }
  return out;
}

/** A lying face's height over a plan point: its plane's. */
function heightOn(face: { readonly pts: readonly ImportPoint[]; readonly n: ImportPoint }, p: { x: number; y: number }): number {
  const o = face.pts[0] as ImportPoint;
  return o.z - (face.n.x * (p.x - o.x) + face.n.y * (p.y - o.y)) / face.n.z;
}

/** Whether a plan point is inside a face seen from above. */
function insidePlan(p: { x: number; y: number }, pts: readonly ImportPoint[]): boolean {
  let odd = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i] as ImportPoint;
    const b = pts[j] as ImportPoint;
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y)) odd = !odd;
  }
  return odd;
}

/** A plan point this near an edge isn't taken as a face's middle, mm. */
const OFF_EDGE_MM = 0.1;

/**
 * A plan point well inside a face seen from above and off every lying face's edges (so which faces it is under or
 * over isn't a matter of rounding): across the face along lines at odd fractions of its depth, the middle of the
 * widest stretch inside it. Null when no such point is found.
 */
function middleOf(pts: readonly ImportPoint[], faces: readonly (readonly ImportPoint[])[]): { x: number; y: number } | null {
  const { min: { y: y0 }, max: { y: y1 } } = boxOf(pts);
  const nearEdge = (p: { x: number; y: number }): boolean => faces.some((f) => f.some((a, i) => {
    const b = f[(i + 1) % f.length] as ImportPoint;
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y) <= OFF_EDGE_MM;
    const t = Math.max(0, Math.min(l, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l));
    return Math.hypot(a.x + ((b.x - a.x) * t) / l - p.x, a.y + ((b.y - a.y) * t) / l - p.y) <= OFF_EDGE_MM;
  }));
  for (const k of [0.4871, 0.3119, 0.6733, 0.1291, 0.8713]) {
    const y = y0 + (y1 - y0) * k;
    const xs: number[] = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i] as ImportPoint;
      const b = pts[j] as ImportPoint;
      if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
    }
    xs.sort((a, b) => a - b);
    let best: { x: number; y: number } | null = null;
    let widest = 0;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const w = (xs[i + 1] as number) - (xs[i] as number);
      if (w > widest) [widest, best] = [w, { x: (xs[i] as number) + w * 0.4613, y }];
    }
    if (best && !nearEdge(best)) return best;
  }
  return null;
}
