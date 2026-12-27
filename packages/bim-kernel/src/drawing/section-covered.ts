import { elementLook } from "../categories/element";
import { viewContentItems } from "../commands/views";
import { effectiveCrop } from "../crop";
import { add, scale, sub, unit } from "../geometry";
import { kindRowOf } from "../kinds";
import type { BimElement, ModelState, ViewElement } from "../types";
import { reachesPlanBox } from "./plan-bounds";
import { clipSegmentToPolygon } from "./polygon-clip";
import { FaceIndex, projectSolid, projectSolidFaces, sectionProjector, splitHidden, type Face, type ProjPoint } from "./projection";
import { seenCut } from "../section-cut";
import { drawsCentreline } from "./runs";
import { ceilingInSection } from "./section-cuts";
import { elementSolid } from "./solids";
import { levelElements, organizationStanding, ownFloor, viewFloor, visibleViewLevelElements } from "./view-visibility";

/** Showing by less than this, mm, is not showing. */
const SLIVER_MM = 1;
/** Most heights one face is looked at; past it, the widest bands are. Only a tangle of small faces in front asks for more. */
const MAX_SCANS = 100;
/** Bodies can stand this far outside the line or point they are placed by. */
const BODY_REACH_MM = 3048;

type Segment = readonly [ProjPoint, ProjPoint];
/** What an element shows a section: its faces, or its lines when it is drawn as lines. */
interface Body {
  readonly faces: readonly Face[];
  readonly lines: readonly Segment[];
}

const nearOn = (f: Face, u: number, v: number) => f.a * u + f.b * v + f.c;

/** Where a convex face crosses a height, left to right. */
function spanAt(f: Face, v: number): readonly [number, number] | null {
  let u0 = Infinity;
  let u1 = -Infinity;
  f.poly.forEach((p, i) => {
    const q = f.poly[(i + 1) % f.poly.length] ?? p;
    if (p.v > v === q.v > v) return;
    const u = p.u + ((q.u - p.u) * (v - p.v)) / (q.v - p.v);
    u0 = Math.min(u0, u);
    u1 = Math.max(u1, u);
  });
  return u1 > u0 ? [u0, u1] : null;
}

/** The heights where the outlines of two faces cross. */
function crossingHeights(f: Face, g: Face): number[] {
  const out: number[] = [];
  f.poly.forEach((a, i) => {
    const b = f.poly[(i + 1) % f.poly.length] ?? a;
    g.poly.forEach((c, j) => {
      const d = g.poly[(j + 1) % g.poly.length] ?? c;
      const cross = (b.u - a.u) * (d.v - c.v) - (b.v - a.v) * (d.u - c.u);
      if (Math.abs(cross) < 1e-9) return;
      const t = ((c.u - a.u) * (d.v - c.v) - (c.v - a.v) * (d.u - c.u)) / cross;
      const s = ((c.u - a.u) * (b.v - a.v) - (c.v - a.v) * (b.u - a.u)) / cross;
      if (t >= 0 && t <= 1 && s >= 0 && s <= 1) out.push(a.v + t * (b.v - a.v));
    });
  });
  return out;
}

/**
 * Which of `candidates` a section or elevation leaves wholly behind others: true when no part of any face shows past
 * what stands nearer, inside the crop. Edges alone can't say. Two things on one floor share the line of that floor,
 * and a wide thing seen through a gap has its edges covered and its middle in plain sight.
 *
 * Never true in a view that hides nothing (wireframe), or for an element the view cuts, draws dashed where hidden, or
 * draws only where cut (a floor). A kind that draws its own section graphics (a stair) hides nothing, as in the drawing.
 *
 * The elements in front are read once, at the first answer, and only as far as the candidates reach.
 */
export function coveredInSection(model: ModelState, view: ViewElement, candidates: readonly BimElement[]): (el: BimElement) => boolean {
  const stored = view.viewType === "section" || view.viewType === "elevation" ? view.props?.section : undefined;
  const props = view.props ?? {};
  if (!stored || props.visualStyle === "wireframe" || props.showHiddenLines === true || candidates.length === 0) return () => false;
  const dashed = new Set<string | null>(props.hiddenLineCategories ?? []);
  const cut = seenCut(stored);
  const projector = sectionProjector(cut.start, cut.end, cut.direction, cut.depthMm);
  const floor = viewFloor(model, view);
  const standing = organizationStanding(model, view);

  /** An element as the section draws it, before anything hides it. Null: not drawn as a body, so neither hidden nor hiding. `hidingOnly` skips an element's lines, which hide nothing. */
  const bodyOf = (el: BimElement, hidingOnly = false): (Body & { readonly dashed: boolean }) | null => {
    if (el.kind === "slab") return null;
    const z = ownFloor(model, el, floor);
    if (el.kind === "ceiling") {
      const { lines, bodies } = ceilingInSection(model, view, el, z);
      if (lines.length > 0) return null;
      const solids = bodies.map((b) => b.solid);
      return { faces: solids.flatMap((s) => projectSolidFaces(s, projector)), lines: [], dashed: solids.some((s) => dashed.has(s.category)) };
    }
    const look = elementLook(model, view, el);
    const detail = look.detailLevel ?? props.detailLevel ?? "medium";
    const solid = elementSolid(model, el, z, "display", standing, detail);
    if (!solid) return null;
    const faces = props.visualStyle !== "shaded" && drawsCentreline(solid, look, detail) ? [] : projectSolidFaces(solid, projector);
    if (faces.length > 0 || hidingOnly) return { faces, lines: [], dashed: dashed.has(solid.category) };
    const seen = projectSolid(solid, projector);
    const lines = seen.centerline.length > 0 ? seen.centerline : seen.edges;
    return seen.centerCuts.length > 0 ? null : { faces: [], lines: lines.map((e) => [e.a, e.b] as const), dashed: dashed.has(solid.category) };
  };

  const { min, max } = effectiveCrop(model, view, viewContentItems(model, view));
  const polygon = props.cropView !== false ? props.cropPolygon : undefined;
  /** Whether a level or sloping line shows inside the crop, past the faces in `front`. */
  const lineShows = ([a, b]: Segment, front: FaceIndex): boolean =>
    splitHidden(a, b, front).visible.some(([p, q]) => {
      const inside = clipToCrop({ x: p.u, y: p.v }, { x: q.u, y: q.v });
      return inside.reduce((mm, [s, e]) => mm + Math.hypot(e.x - s.x, e.y - s.y), 0) > SLIVER_MM;
    });
  const window = [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
  const clipToCrop = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const pieces = clipSegmentToPolygon(a, b, window);
    return polygon ? pieces.flatMap(([p, q]) => clipSegmentToPolygon(p, q, polygon)) : pieces;
  };

  const faceShows = (face: Face, front: FaceIndex): boolean => {
    const v0 = Math.max(face.minV, min.y);
    const v1 = Math.min(face.maxV, max.y);
    if (v1 - v0 <= SLIVER_MM || Math.min(face.maxU, max.x) - Math.max(face.minU, min.x) <= SLIVER_MM) return false;
    const nearer: Face[] = [];
    let covered = false;
    front.over(face, Math.min(...face.poly.map((q) => q.near)), (f) => {
      if (f.owner === face.owner && f.piece === face.piece) return false;
      nearer.push(f);
      covered = coversWhole(f, face);
      return covered;
    });
    if (covered) return false;
    // What is in front changes only at the heights of its corners and where outlines cross: one look between each two.
    const heights = [v0, v1, ...face.poly.map((q) => q.v)];
    for (const f of nearer) heights.push(...f.poly.map((q) => q.v), ...crossingHeights(face, f));
    for (const q of polygon ?? []) heights.push(q.y);
    const stops = heights.filter((v) => v >= v0 && v <= v1).sort((a, b) => a - b);
    let bands = stops.slice(1).map((v, i) => [stops[i] ?? v, v] as const).filter(([a, b]) => b - a > SLIVER_MM);
    if (bands.length > MAX_SCANS) bands = bands.sort((a, b) => b[1] - b[0] - (a[1] - a[0])).slice(0, MAX_SCANS);
    const local = new FaceIndex();
    for (const f of nearer) local.add(f);
    return bands.some(([a, b]) => {
      const v = (a + b) / 2;
      const span = spanAt(face, v);
      return span !== null && lineShows([{ u: span[0], v, near: nearOn(face, span[0], v) }, { u: span[1], v, near: nearOn(face, span[1], v) }], local);
    });
  };

  const read = () => {
    const own = new Map<string, ReturnType<typeof bodyOf>>(candidates.map((el) => [el.id, bodyOf(el)]));
    const front = new FaceIndex();
    let u0 = Infinity;
    let u1 = -Infinity;
    let far = 0;
    for (const body of own.values()) {
      for (const q of body ? [...body.faces.flatMap((f) => f.poly), ...body.lines.flat()] : []) {
        u0 = Math.min(u0, q.u);
        u1 = Math.max(u1, q.u);
        far = Math.max(far, -q.near);
      }
    }
    if (u0 > u1) return { own, front };
    const axis = unit(sub(cut.end, cut.start));
    const look = { x: -axis.y * cut.direction, y: axis.x * cut.direction };
    const strip = [u0, u1].flatMap((u) => [0, far].map((d) => add(add(cut.start, scale(axis, u)), scale(look, d))));
    const box = {
      minX: Math.min(...strip.map((q) => q.x)) - BODY_REACH_MM,
      minY: Math.min(...strip.map((q) => q.y)) - BODY_REACH_MM,
      maxX: Math.max(...strip.map((q) => q.x)) + BODY_REACH_MM,
      maxY: Math.max(...strip.map((q) => q.y)) + BODY_REACH_MM,
    };
    const near = levelElements(model, view).filter((el) => !kindRowOf(el.kind)?.sectionGraphics && reachesPlanBox(model, el, box));
    for (const el of visibleViewLevelElements(model, view, new Set(near.map((x) => x.id)))) {
      const body = own.get(el.id) ?? bodyOf(el, true);
      for (const f of body?.faces ?? []) if (f.maxU > u0 && f.minU < u1) front.add(f);
    }
    return { own, front };
  };

  let scene: ReturnType<typeof read> | undefined;
  return (el) => {
    scene ??= read();
    const body = scene.own.get(el.id);
    if (!body || body.dashed || (body.faces.length === 0 && body.lines.length === 0)) return false;
    const { front } = scene;
    return !body.faces.some((f) => faceShows(f, front)) && !body.lines.some((line) => lineShows(line, front));
  };
}

/** One face in front of the whole of another, however the two slope. Both are convex. */
function coversWhole(front: Face, face: Face): boolean {
  return face.poly.every((p) => nearOn(front, p.u, p.v) > p.near + SLIVER_MM && front.poly.every((a, i) => {
    const b = front.poly[(i + 1) % front.poly.length] ?? a;
    return (b.u - a.u) * (p.v - a.v) - (b.v - a.v) * (p.u - a.u) >= -1e-6;
  }));
}
