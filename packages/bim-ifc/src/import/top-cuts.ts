import type { ImportExtrusion, ImportPoint, ImportTopCut } from "@permitzip/bim-kernel";
import type { ReadEntity, StepToken } from "../read";
import type { Frame, GeometryReader } from "./geometry";

/**
 * The tops of upright solids cut by planes, read as those planes (`ImportTopCut`), for walls whose top isn't level:
 * a half-space clipping an extrusion (Revit's gables and walls cut to a roof), and the top faces of a brep that is an
 * upright prism but for its top (ArchiCAD's dormer cheeks, knee walls and gables). Neither guesses: anything else is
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
  if (e.args[0]?.kind !== "enum" || e.args[0].value !== "DIFFERENCE") return null;
  const cut = geo.entity(e.args[2]);
  if (!cut || !["IFCHALFSPACESOLID", "IFCPOLYGONALBOUNDEDHALFSPACE", "IFCBOXEDHALFSPACE"].includes(cut.type)) return null;
  const plane = geo.entity(cut.args[0]);
  const flag = cut.args[1];
  if (plane?.type !== "IFCPLANE" || flag?.kind !== "enum" || (flag.value !== "T" && flag.value !== "F")) return null;
  const local = compose(frame, geo.axis2(plane.args[0]));
  if (!(Math.hypot(local.z.x, local.z.y, local.z.z) > 0)) return null;
  // AgreementFlag TRUE: the plane's normal points away from the half-space's material, the part that is removed.
  const n = unit(flag.value === "T" ? { x: -local.z.x, y: -local.z.y, z: -local.z.z } : local.z);
  if (!(n.z > UPRIGHT)) return null;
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

/** Twice a plan loop's signed area. */
const area2 = (loop: readonly { x: number; y: number }[]): number => loop.reduce((sum, p, i) => {
  const q = loop[(i + 1) % loop.length] as { x: number; y: number };
  return sum + p.x * q.y - q.x * p.y;
}, 0);

/**
 * A closed shell that is an upright prism but for its top, as the prism up to its highest corner and the cuts its top
 * faces make: every face flat at its bottom, upright, or a top face above the bottom; the bottom faces making one
 * outline with no holes, and the top faces, seen from above, covering it once (their areas add up to its area, so no
 * face overhangs another: each point of the footprint has one top face over it). Null for anything else.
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
  const zMin = Math.min(...faces.flat().map((p) => p.z));
  const zMax = Math.max(...faces.flat().map((p) => p.z));
  if (!(zMax - zMin > 1)) return null;
  const bottoms: ImportPoint[][] = [];
  const tops: { pts: ImportPoint[]; n: ImportPoint }[] = [];
  for (const pts of faces) {
    // Newell's normal: the way the face's loop turns.
    const sum = pts.reduce((s, p, i) => {
      const q = pts[(i + 1) % pts.length] as ImportPoint;
      return { x: s.x + (p.y - q.y) * (p.z + q.z), y: s.y + (p.z - q.z) * (p.x + q.x), z: s.z + (p.x - q.x) * (p.y + q.y) };
    }, { x: 0, y: 0, z: 0 });
    if (!(Math.hypot(sum.x, sum.y, sum.z) > 0)) return null;
    // Which way a face's loop runs isn't trusted: a face is told by where it is, and its normal taken upward.
    const turned = unit(sum);
    if (Math.abs(turned.z) <= UPRIGHT) continue;
    if (pts.every((p) => Math.abs(p.z - zMin) <= FLAT_MM)) {
      bottoms.push(pts);
      continue;
    }
    const n = turned.z > 0 ? turned : { x: -turned.x, y: -turned.y, z: -turned.z };
    // Every corner on the face's plane.
    if (pts.some((p) => Math.abs(dot(n, { x: p.x - (pts[0] as ImportPoint).x, y: p.y - (pts[0] as ImportPoint).y, z: p.z - (pts[0] as ImportPoint).z })) > FLAT_MM)) return null;
    tops.push({ pts, n });
  }
  if (bottoms.length === 0 || tops.length === 0) return null;
  // The bottom faces' edges, those two of them share taken out: what is left goes once round the outline.
  const key = (p: ImportPoint): string => `${Math.round(p.x / FLAT_MM)},${Math.round(p.y / FLAT_MM)}`;
  const edges = new Map<string, [ImportPoint, ImportPoint]>();
  for (const face of bottoms) {
    // Each face clockwise seen from above (looking down), so an edge two faces share runs opposite ways in them.
    const loop = area2(face) > 0 ? [...face].reverse() : face;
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
  // The footprint anticlockwise seen from above.
  const base = area2(outline) < 0 ? [...outline].reverse() : outline;
  const topCuts: ImportTopCut[] = tops.map(({ pts, n }) => ({ point: pts[0] as ImportPoint, normal: n, within: pts.map((p) => ({ x: p.x, y: p.y })) }));
  return { base, along: { x: 0, y: 0, z: zMax - zMin }, topCuts };
}
