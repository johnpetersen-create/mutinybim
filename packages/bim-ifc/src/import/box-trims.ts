import type { ImportExtrusion, ImportPoint } from "@permitzip/bim-kernel";
import type { ReadEntity } from "../read";
import type { Frame, GeometryReader } from "./geometry";

/**
 * A box (a rectangle pushed square to its plane) less a half-space whose plane is parallel to one of its faces and
 * which takes off a slab of it across the whole of the other two directions, read as the smaller box that is left:
 * Revit clips a wall so where it shortens an end or takes a layer off one face along its whole length (a level cut
 * under it is read first as a foot cut, so the wall rule knows its foot was cut). Cuts already on its top or foot are
 * kept when the box is trimmed across its height. That box is exactly the solid, so nothing is guessed. Anything
 * else (a plane at an angle, a bounded half-space that takes off only part of a face, so the solid is stepped or
 * notched) is null.
 */

/** Corners this close are the same, mm. */
const SAME_MM = 0.01;
/** A plane this close to parallel to a face is (about 0.005 degrees). */
const PARALLEL = 1e-8;
/** A box corner may lie this far outside a bounded half-space's polygon and count as inside it, mm. */
const INSIDE_MM = 1;
/** What is left must be at least this thick, mm. */
const LEFT_MM = 1;

const sub = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const mul = (a: ImportPoint, k: number): ImportPoint => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a: ImportPoint): number => Math.hypot(a.x, a.y, a.z);
const turn = (f: Frame, v: ImportPoint): ImportPoint => ({ x: f.x.x * v.x + f.y.x * v.y + f.z.x * v.z, y: f.x.y * v.x + f.y.y * v.y + f.z.y * v.z, z: f.x.z * v.x + f.y.z * v.y + f.z.z * v.z });
const apply = (f: Frame, p: ImportPoint): ImportPoint => add(f.o, turn(f, p));
const compose = (outer: Frame, inner: Frame): Frame => ({ o: apply(outer, inner.o), x: turn(outer, inner.x), y: turn(outer, inner.y), z: turn(outer, inner.z) });

/** Whether two vectors are square to each other (relative to their lengths). */
const square = (a: ImportPoint, b: ImportPoint): boolean => Math.abs(dot(a, b)) <= 1e-9 * len(a) * len(b);

/** `x` less the half-space of the DIFFERENCE `e`, when that is a smaller box; else null. */
export function trimmedBox(geo: GeometryReader, e: ReadEntity, frame: Frame, x: ImportExtrusion): ImportExtrusion | null {
  if (e.args[0]?.kind !== "enum" || e.args[0].value !== "DIFFERENCE") return null;
  if (x.circle || x.holes || x.outerBound || x.base.length !== 4) return null;
  const [b0, b1, b2, b3] = x.base as [ImportPoint, ImportPoint, ImportPoint, ImportPoint];
  const e1 = sub(b1, b0);
  const e2 = sub(b3, b0);
  const sides = [e1, e2, x.along];
  if (sides.some((v) => !(len(v) > SAME_MM)) || len(sub(b2, add(b0, add(e1, e2)))) > SAME_MM) return null;
  if (!square(e1, e2) || !square(e1, x.along) || !square(e2, x.along)) return null;

  const cut = geo.entity(e.args[2]);
  if (!cut || !["IFCHALFSPACESOLID", "IFCPOLYGONALBOUNDEDHALFSPACE", "IFCBOXEDHALFSPACE"].includes(cut.type)) return null;
  const plane = geo.entity(cut.args[0]);
  const flag = cut.args[1];
  if (plane?.type !== "IFCPLANE" || flag?.kind !== "enum" || (flag.value !== "T" && flag.value !== "F")) return null;
  const local = compose(frame, geo.axis2(plane.args[0]));
  const length = len(local.z);
  if (!(length > 0)) return null;
  // AgreementFlag TRUE: the plane's normal points away from the half-space's material, the part that is removed.
  const n = mul(local.z, (flag.value === "T" ? -1 : 1) / length);
  const corners = [0, 1].flatMap((k) => x.base.map((p) => add(p, mul(x.along, k))));

  // A bounded half-space takes off the same as its plane when the box lies inside its boundary: a polygon that turns
  // one way (straight runs allowed), every corner of the box within it.
  if (cut.type === "IFCPOLYGONALBOUNDEDHALFSPACE") {
    const at = compose(frame, geo.axis2(cut.args[2]));
    const line = geo.entity(cut.args[3]);
    const pts = line?.type === "IFCPOLYLINE" && line.args[0]?.kind === "list" ? line.args[0].items.map((r) => geo.point(r)) : [];
    if (pts.length < 3 || pts.some((p) => !p)) return null;
    const poly = (pts as ImportPoint[]).map((p) => ({ x: p.x, y: p.y }));
    const [first, last] = [poly[0], poly[poly.length - 1]];
    if (first && last && Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) poly.pop();
    if (poly.length < 3) return null;
    const ax = dot(at.x, at.x);
    const ay = dot(at.y, at.y);
    if (!(ax > 0 && ay > 0) || !square(at.x, at.y)) return null;
    // Corners in the boundary's own plane (its frame may carry a mapped item's scale: its axes' lengths divide it out).
    const inPlane = corners.map((p) => ({ x: dot(sub(p, at.o), at.x) / ax, y: dot(sub(p, at.o), at.y) / ay }));
    const edges = poly.map((p, i) => {
      const q = poly[(i + 1) % poly.length] as { x: number; y: number };
      return { p, dx: q.x - p.x, dy: q.y - p.y };
    });
    const area2 = edges.reduce((s, { p, dx, dy }) => s + p.x * (p.y + dy) - (p.x + dx) * p.y, 0);
    if (!(Math.abs(area2) > 0)) return null;
    const way = Math.sign(area2);
    // Turning one way: each edge's cross with the next on the polygon's side (or straight on).
    for (const [i, a] of edges.entries()) {
      const b = edges[(i + 1) % edges.length] as (typeof edges)[number];
      if (way * (a.dx * b.dy - a.dy * b.dx) < -1e-9 * Math.hypot(a.dx, a.dy) * Math.hypot(b.dx, b.dy)) return null;
    }
    // The boundary's units are the file's scaled to mm with its axes' lengths; the tolerance is mm in its plane.
    const unitMm = Math.sqrt(ax);
    for (const c of inPlane) {
      for (const { p, dx, dy } of edges) {
        const l = Math.hypot(dx, dy);
        if (!(l > 0)) continue;
        if ((way * (dx * (c.y - p.y) - dy * (c.x - p.x)) / l) * unitMm < -INSIDE_MM) return null;
      }
    }
  }

  // The plane parallel to one of the box's faces: the side square to it is the one it shortens.
  const i = sides.findIndex((v) => Math.abs(Math.abs(dot(n, v)) - len(v)) <= PARALLEL * len(v));
  if (i < 0) return null;
  // A tiny angle can still taper a long face by several millimetres. Across
  // the four corners the plane's signed distance spans both projected edges.
  const drift = sides.reduce((mm, side, j) => j === i ? mm : mm + Math.abs(dot(n, side)), 0);
  if (drift > SAME_MM) return null;
  // A box whose top or foot is cut keeps those cuts only when it is trimmed across, not along its height.
  if (i === 2 && (x.topCuts || x.footCuts)) return null;
  const v = sides[i] as ImportPoint;
  // How far past the plane, into the removed side, the box reaches at its start (s = 0) and per unit of `v`.
  const d0 = dot(n, sub(b0, local.o));
  const k = dot(n, v);
  // Keep s where d0 + s k <= 0, within [0, 1].
  const edge = -d0 / k;
  const [lo, hi] = k > 0 ? [0, Math.min(1, edge)] : [Math.max(0, edge), 1];
  if (!((hi - lo) * len(v) >= LEFT_MM)) return null;
  // Nothing taken off: removesNothing says so first; a cut taking it all is no box.
  if (lo <= 0 && hi >= 1) return null;
  const start = add(b0, mul(v, lo));
  const sized = sides.map((s, j) => (j === i ? mul(s, hi - lo) : s)) as [ImportPoint, ImportPoint, ImportPoint];
  const [s1, s2, along] = sized;
  const base = [start, add(start, s1), add(start, add(s1, s2)), add(start, s2)];
  const rectangle = x.rectangle ? { x: len(s1), y: len(s2) } : undefined;
  // A trim that raises the box's foot (one the foot-cut reading passed by) is kept as a cut on its foot too, so a wall
  // still knows its foot was cut and checks it against the doors and windows in it.
  const lowest = (pts: readonly ImportPoint[]) => pts.reduce((m, p) => Math.min(m, p.z), Infinity);
  const raised = lowest(base.flatMap((p) => [p, add(p, along)])) > lowest(corners) + SAME_MM;
  const footCuts = raised ? [...(x.footCuts ?? []), { point: local.o, normal: n }] : x.footCuts;
  return { base, along, ...(rectangle ? { rectangle } : {}), ...(x.topCuts ? { topCuts: x.topCuts } : {}), ...(footCuts ? { footCuts } : {}) };
}
