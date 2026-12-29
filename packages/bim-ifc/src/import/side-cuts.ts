import { FOOT_CUTS, OUTLINE_WITH_HOLES, SIDE_CUTS, simplePrismRing, TOP_CUTS, withoutPointsOnEdges, type ImportExtrusion, type ImportPoint, type ImportSideCut } from "@permitzip/bim-kernel";
import type { ReadEntity } from "../read";
import { trimmedBox } from "./box-trims";
import { add, apply, compose, dot, mul, type Frame } from "./frame";
import type { GeometryReader, ShapeReading } from "./geometry";

/**
 * Pieces cut out of an upright solid from the side (`ImportSideCut`), for a wall that may hold them as recesses: a
 * half-space whose plane stands upright, bounded by an outline drawn square to it, as Revit cuts a wall back over part
 * of one face. The piece is that outline pushed from the plane to past the solid. Nothing is guessed: anything else is
 * null, and the shape stays unread as before.
 */

/** Why a shape is unread when a cut in it is none that is read. */
export const CUT_BY_ANOTHER_SHAPE = "cut by another shape";
/** A plane whose normal's upward part is below this is upright (as `top-cuts.ts`, which reads the rest). */
const UPRIGHT = 1e-3;
/** An outline is drawn square to the plane when their directions agree to this. */
const PARALLEL = 1e-9;
/** Lengths this close are the same, mm. */
const SAME_MM = 0.01;

const sub = (a: ImportPoint, b: ImportPoint): ImportPoint => add(a, mul(b, -1));

/** `first` (one upright solid, cut from the side or not at all) less the half-space of the DIFFERENCE `e`; else null. */
export function cutFromSide(geo: GeometryReader, e: ReadEntity, frame: Frame, first: ShapeReading): ImportExtrusion | null {
  const [x, ...rest] = first.extrusions;
  if (!x || rest.length > 0 || first.unread || first.holed || first.topCut || first.footCut || first.sweptDisks.length > 0 || first.meshes.length > 0) return null;
  if (x.circle || x.holes || x.holesUnread || x.outerBound || Math.hypot(x.along.x, x.along.y) > 1e-6 * Math.abs(x.along.z)) return null;
  // An end cut off after a piece was: the file may list them either way round.
  const trimmed = x.sideCuts ? trimmedBox(geo, e, frame, x) : null;
  if (trimmed) return trimmed.footCuts || Math.abs(trimmed.along.z - x.along.z) > SAME_MM ? null : { ...trimmed, sideCuts: x.sideCuts };
  const piece = sideCut(geo, e, frame, x);
  return piece && { ...x, sideCuts: [...(x.sideCuts ?? []), piece] };
}

function sideCut(geo: GeometryReader, e: ReadEntity, frame: Frame, x: ImportExtrusion): ImportSideCut | null {
  if (e.args[0]?.kind !== "enum" || e.args[0].value !== "DIFFERENCE") return null;
  const cut = geo.entity(e.args[2]);
  if (cut?.type !== "IFCPOLYGONALBOUNDEDHALFSPACE") return null;
  const plane = geo.entity(cut.args[0]);
  const flag = cut.args[1];
  if (plane?.type !== "IFCPLANE" || flag?.kind !== "enum" || (flag.value !== "T" && flag.value !== "F")) return null;
  const local = compose(frame, geo.axis2(plane.args[0]));
  const normal = geo.planeNormal(local);
  if (!normal || Math.abs(normal.z) > UPRIGHT) return null;
  // AgreementFlag TRUE: the plane's normal points away from the half-space's material, the part that is removed.
  const n = mul(normal, flag.value === "T" ? -1 : 1);
  const at = compose(frame, geo.axis2(cut.args[2]));
  if (!(Math.abs(dot(at.z, n)) >= (1 - PARALLEL) * Math.hypot(at.z.x, at.z.y, at.z.z))) return null;
  const line = geo.entity(cut.args[3]);
  const pts = line?.type === "IFCPOLYLINE" && line.args[0]?.kind === "list" ? line.args[0].items.map((r) => geo.point(r)) : [];
  if (pts.some((p) => !p)) return null;
  const ring = (pts as ImportPoint[]).map((p) => ({ x: p.x, y: p.y }));
  const [start, end] = [ring[0], ring[ring.length - 1]];
  if (start && end && Math.hypot(start.x - end.x, start.y - end.y) < SAME_MM) ring.pop();
  const outline = simplePrismRing(withoutPointsOnEdges(ring));
  if (!outline || typeof outline === "string") return null;
  // How far past the plane the solid reaches: beyond it there is nothing to take.
  const depth = x.base.reduce((m, p) => Math.max(m, dot(n, sub(p, local.o)), dot(n, sub(add(p, x.along), local.o))), 0);
  if (!(depth > 0)) return null;
  const base = outline.map((q) => {
    const p = apply(at, { x: q.x, y: q.y, z: 0 });
    return add(p, mul(n, dot(n, sub(local.o, p))));
  });
  return { base, along: mul(n, depth) };
}

/** Why a shape read without anything else amiss still isn't one plain solid: what cuts it, else null. */
export function cutsUnread(shape: ShapeReading): string | null {
  // Pieces cut from the side are kept only on a body that is that one solid.
  if (shape.sideCut) return shape.extrusions.length === 1 && shape.sweptDisks.length === 0 && shape.meshes.length === 0 && !shape.topCut && !shape.footCut && !shape.holed ? SIDE_CUTS : CUT_BY_ANOTHER_SHAPE;
  return shape.topCut ? TOP_CUTS : shape.footCut ? FOOT_CUTS : shape.holed ? OUTLINE_WITH_HOLES : null;
}
