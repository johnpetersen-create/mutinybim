import { landsOnBody, registerDrawnTarget } from "../annotation/drawn-target";
import { activeCategoryRegistry } from "../categories/registry";
import { elementIsEmbedded, elementLook } from "../categories/element";
import { documentIndex, viewContentItems } from "../commands/views";
import { effectiveCrop } from "../crop";
import { resolveViewElement } from "../documents";
import { add, scale, sub, unit } from "../geometry";
import { kindRowOf } from "../kinds";
import { activePackSet, withDefaultModelStatePacks } from "../packs/scope";
import { isLiveElement } from "../store";
import type { BimElement, ModelState, Vec2, ViewElement } from "../types";
import { resolveElementMaterial } from "../materials";
import { reachesPlanBox } from "./plan-bounds";
import { clipSegmentToPolygon, pointInPolygon } from "./polygon-clip";
import { CutBodies, drawnByMark, embeddedCut, embeddedShown, markBoxes, type Box, type EmbeddedShown } from "./embedded";
import { cutOutlineFaces, cutShapeFaces, FaceIndex, projectSolid, projectSolidFaces, sectionProjector, splitHidden, type Face, type ProjPoint } from "./projection";
import { seenCut } from "../section-cut";
import { drawsCentreline } from "./runs";
import { ceilingInSection, sectionFrame, slabSectionCuts } from "./section-cuts";
import { BUILDING_ROLE, elementSolid, viewSolid3d, type ElementSolid } from "./solids";
import { levelElements, organizationDisplay, organizationStanding, ownFloor, viewFloor, visibleViewLevelElements } from "./view-visibility";

/** Showing by less than this, mm, is not showing. */
const SLIVER_MM = 1;
/** How far inside an element's edge a leader ends, paper mm, so its dot reads as on it. */
const LANDING_INSET_MM = 1;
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

const flat = (shape: readonly ProjPoint[]): Vec2[] => shape.map((q) => ({ x: q.u, y: q.v }));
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
function crossingHeights(f: readonly Pick<ProjPoint, "u" | "v">[], g: readonly Pick<ProjPoint, "u" | "v">[]): number[] {
  const out: number[] = [];
  f.forEach((a, i) => {
    const b = f[(i + 1) % f.length] ?? a;
    g.forEach((c, j) => {
      const d = g[(j + 1) % g.length] ?? c;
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
export function coveredInSection(model: ModelState, view: ViewElement, candidates: readonly BimElement[], scale?: number): (el: BimElement) => boolean {
  return (candidates.length > 0 ? shownInSection(model, view, candidates, undefined, scale)?.covered : undefined) ?? (() => false);
}

/** What a section or elevation shows of some elements. */
interface ShownInSection {
  /** Whether others hide the whole element (`coveredInSection`). */
  covered(el: BimElement): boolean;
  /** The nearest place to `toward` where the element shows (`DrawnTarget`). */
  nearest(el: BimElement, toward: Vec2): Vec2 | null | undefined;
  /** Whether any of the element is inside the view, behind others or not. Undefined: the view draws no body for it. */
  inside(el: BimElement): boolean | undefined;
  /** Whether the section draws the element at this place over the cut bodies it is set inside (`drawnOverAt`). */
  overAt(el: BimElement, at: Vec2): boolean;
}

function shownInSection(model: ModelState, view: ViewElement, candidates: readonly BimElement[], drawn?: FaceIndex, printedAt = view.props?.scale ?? 48): ShownInSection | null {
  const stored = view.viewType === "section" || view.viewType === "elevation" ? view.props?.section : undefined;
  const props = view.props ?? {};
  if (!stored) return null;
  const hidesNothing = props.visualStyle === "wireframe" || props.showHiddenLines === true;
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
    const asLine = props.visualStyle !== "shaded" && drawsCentreline(solid, look, detail);
    const faces = asLine ? [] : projectSolidFaces(solid, projector);
    const body = { faces, lines: [], dashed: dashed.has(solid.category) };
    if (hidingOnly || (faces.length > 0 && !solid.mesh)) return body;
    const seen = projectSolid(solid, projector);
    if (faces.length > 0) return { ...body, faces: [...faces, ...cutOutlineFaces(seen)] };
    if (seen.centerCuts.length > 0) return null;
    // Cut right through and seen end-on, with its far end past the view: the cut is all there is of it.
    const cutShape = asLine ? [] : cutShapeFaces(seen);
    if (cutShape.length > 0) return { ...body, faces: cutShape };
    const lines = seen.centerline.length > 0 ? seen.centerline : seen.edges;
    return { ...body, lines: lines.map((e) => [e.a, e.b] as const) };
  };

  const { min, max } = effectiveCrop(model, view, viewContentItems(model, view));
  const polygon = props.cropView !== false ? props.cropPolygon : undefined;
  /** The stretches of a level or sloping line that show inside the crop, past the faces in `front`. */
  const shownStretches = ([a, b]: Segment, front: FaceIndex) =>
    splitHidden(a, b, front).visible.map(([p, q]) => clipToCrop({ x: p.u, y: p.v }, { x: q.u, y: q.v }));
  const lineShows = (line: Segment, front: FaceIndex): boolean =>
    shownStretches(line, front).some((inside) => inside.reduce((mm, [s, e]) => mm + Math.hypot(e.x - s.x, e.y - s.y), 0) > SLIVER_MM);
  const window = [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
  const frame = window.map(({ x: u, y: v }) => ({ u, v }));
  const shape = polygon?.map(({ x: u, y: v }) => ({ u, v }));
  const cropStops = shape ? [...shape.map((p) => p.v), ...crossingHeights(frame, shape)] : [];
  const cropCrossings = (f: Face) => {
    const sides = f.minU < min.x || f.maxU > max.x ? crossingHeights(f.poly, frame) : [];
    return shape ? sides.concat(crossingHeights(f.poly, shape)) : sides;
  };
  const clipToCrop = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const pieces = clipSegmentToPolygon(a, b, window);
    return polygon ? pieces.flatMap(([p, q]) => clipSegmentToPolygon(p, q, polygon)) : pieces;
  };

  /** A face's bands of height between which nothing in front of it changes, and what is in front. Null: wholly covered or outside the crop. */
  const bandsOf = (face: Face, front: FaceIndex): { readonly bands: ReadonlyArray<readonly [number, number]>; readonly local: FaceIndex } | null => {
    const v0 = Math.max(face.minV, min.y);
    const v1 = Math.min(face.maxV, max.y);
    if (v1 - v0 <= SLIVER_MM || Math.min(face.maxU, max.x) - Math.max(face.minU, min.x) <= SLIVER_MM) return null;
    const nearer: Face[] = [];
    let covered = false;
    front.over(face, Math.min(...face.poly.map((q) => q.near)), (f) => {
      if (f.owner === face.owner && f.piece === face.piece) return false;
      nearer.push(f);
      covered = coversWhole(f, face);
      return covered;
    });
    if (covered) return null;
    // What is in front changes only at the heights of its corners and where outlines cross: one look between each two.
    // A crop edge can cross a face or a foreground screen between their vertices.
    // Split there too so the head cannot pull the only probe outside a visible wedge.
    const heights = [v0, v1, ...cropStops, ...cropCrossings(face)];
    for (const f of nearer) heights.push(...f.poly.map((q) => q.v), ...crossingHeights(face.poly, f.poly), ...cropCrossings(f));
    const between = (at: readonly number[]) => {
      const stops = at.filter((v) => v >= v0 && v <= v1).sort((a, b) => a - b);
      return stops.slice(1).map((v, i) => [stops[i] ?? v, v] as const).filter(([a, b]) => b - a > SLIVER_MM);
    };
    let bands = between([...heights, ...face.poly.map((q) => q.v)]);
    // A small round face has a corner every fraction of a millimetre: its own corners hide nothing, so look between the rest.
    if (bands.length === 0) bands = between(heights);
    if (bands.length > MAX_SCANS) bands = bands.sort((a, b) => b[1] - b[0] - (a[1] - a[0])).slice(0, MAX_SCANS);
    const local = new FaceIndex();
    for (const f of nearer) local.add(f);
    return { bands, local };
  };
  /** A face from side to side at one height. */
  const across = (face: Face, v: number): Segment | null => {
    const span = spanAt(face, v);
    return span && [{ u: span[0], v, near: nearOn(face, span[0], v) }, { u: span[1], v, near: nearOn(face, span[1], v) }];
  };
  const faceShows = (face: Face, front: FaceIndex): boolean => {
    const seen = bandsOf(face, front);
    return seen !== null && seen.bands.some(([a, b]) => {
      const line = across(face, (a + b) / 2);
      return line !== null && lineShows(line, seen.local);
    });
  };

  const inset = LANDING_INSET_MM * (props.scale ?? 48);
  /** The place nearest `toward` that shows of a body past `front`, a little inside its edges. */
  const nearestOn = (body: Body, front: FaceIndex, toward: Vec2): Vec2 | null => {
    let best: Vec2 | null = null;
    let bestMm = Infinity;
    /** Whether any of the line shows. */
    const offer = (line: Segment, past: FaceIndex): boolean => {
      let shows = false;
      for (const [s, e] of shownStretches(line, past).flat()) {
        const mm = Math.hypot(e.x - s.x, e.y - s.y);
        if (mm <= SLIVER_MM) continue;
        shows = true;
        const edge = Math.min(inset, mm / 2) / mm;
        const along = ((toward.x - s.x) * (e.x - s.x) + (toward.y - s.y) * (e.y - s.y)) / (mm * mm);
        const t = Math.max(edge, Math.min(1 - edge, along));
        const at = { x: s.x + (e.x - s.x) * t, y: s.y + (e.y - s.y) * t };
        const d = Math.hypot(at.x - toward.x, at.y - toward.y);
        if (d < bestMm) [best, bestMm] = [at, d];
      }
      return shows;
    };
    for (const face of body.faces) {
      const seen = bandsOf(face, front);
      for (const [a, b] of seen?.bands ?? []) {
        const edge = Math.min(inset, (b - a) / 2);
        // A band can narrow to nothing toward the head. Its middle still shows, as `faceShows` finds.
        for (const v of [Math.max(a + edge, Math.min(b - edge, toward.y)), (a + b) / 2]) {
          const line = across(face, v);
          if (line && seen && offer(line, seen.local)) break;
        }
      }
    }
    for (const line of body.lines) offer(line, front);
    return best;
  };

  let bodies: Map<string, ReturnType<typeof bodyOf>> | undefined;
  const ownBodies = () => (bodies ??= new Map(candidates.map((el) => [el.id, bodyOf(el)])));
  /** The view's elements that could stand in front of a strip from `u0` to `u1` along the cut, `far` deep. */
  const nearStrip = (u0: number, u1: number, far: number, all = false): BimElement[] => {
    const axis = unit(sub(cut.end, cut.start));
    const look = { x: -axis.y * cut.direction, y: axis.x * cut.direction };
    const strip = [u0, u1].flatMap((u) => [0, far].map((d) => add(add(cut.start, scale(axis, u)), scale(look, d))));
    const box = {
      minX: Math.min(...strip.map((q) => q.x)) - BODY_REACH_MM,
      minY: Math.min(...strip.map((q) => q.y)) - BODY_REACH_MM,
      maxX: Math.max(...strip.map((q) => q.x)) + BODY_REACH_MM,
      maxY: Math.max(...strip.map((q) => q.y)) + BODY_REACH_MM,
    };
    const near = levelElements(model, view).filter((el) => (all || !kindRowOf(el.kind)?.sectionGraphics) && reachesPlanBox(model, el, box));
    return visibleViewLevelElements(model, view, new Set(near.map((x) => x.id)));
  };
  const read = () => {
    const own = ownBodies();
    if (drawn) return { own, front: hidesNothing ? new FaceIndex() : drawn };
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
    if (u0 > u1 || hidesNothing) return { own, front };
    for (const el of nearStrip(u0, u1, far)) {
      const body = own.get(el.id) ?? bodyOf(el, true);
      for (const f of body?.faces ?? []) if (f.maxU > u0 && f.minU < u1) front.add(f);
    }
    return { own, front };
  };

  const detailOf = (el: BimElement) => elementLook(model, view, el).detailLevel ?? props.detailLevel ?? "medium";
  const solidOf = (el: BimElement) => elementSolid(model, el, ownFloor(model, el, floor), "display", standing, detailOf(el));
  /** How much of an element the view draws inside what it cuts. */
  const embeddedOf = (el: BimElement): EmbeddedShown => (elementIsEmbedded(model.elements, el) ? embeddedShown(props, printedAt, detailOf(el)) : "none");
  const shownAs = organizationDisplay(model, view);
  const { classGraphics, context, graphics } = sectionFrame(stored, 0, model, printedAt, props.detailLevel ?? "medium", (el) => elementLook(model, view, el).visible && shownAs(el).visible);
  /** What stands round an embedded body: a cut body's cut, whole solid and the marks its class draws in it, or the faces of anything else. */
  interface Round { readonly cuts: readonly (readonly Vec2[])[]; readonly solid: () => ElementSolid | null; readonly marks: readonly Box[]; readonly faces: readonly Face[] }
  const roundRead = new Map<string, Round>();
  const readRound = (x: BimElement): Round => {
    const nothing: Round = { cuts: [], solid: () => null, marks: [], faces: [] };
    const z = ownFloor(model, x, floor);
    if (x.kind === "slab") {
      let whole: ElementSolid | null | undefined;
      return { ...nothing, cuts: resolveElementMaterial(model, x)?.pattern === "water" ? [] : slabSectionCuts(x, cut, z), solid: () => (whole === undefined ? (whole = viewSolid3d(model, x, z, standing)) : whole) };
    }
    if (graphics(x, z)) return nothing;
    const solid = x.kind === "ceiling" ? null : solidOf(x);
    const seen = solid?.role === BUILDING_ROLE && embeddedOf(x) === "none" ? projectSolid(solid, projector) : null;
    const cuts = seen ? [...seen.cuts, ...seen.cutFills].map(flat) : [];
    if (cuts.length === 0) return { ...nothing, faces: bodyOf(x, true)?.faces ?? [] };
    return { cuts, solid: () => solid, marks: markBoxes(classGraphics(x)?.cutGraphics?.(x, { ...context(z), detail: detailOf(x) }) ?? []), faces: [] };
  };
  /** The bodies cut near a strip from `u0` to `u1` along the cut, `far` deep, the marks in them, and the faces of everything else there. */
  const cutAround = (u0: number, u1: number, far: number): { readonly bodies: CutBodies; readonly marks: readonly Box[]; readonly faces: readonly Face[] } => {
    const bodies = new CutBodies(projector);
    const marks: Box[] = [];
    const faces: Face[] = [];
    for (const x of nearStrip(u0, u1, far, true)) {
      let round = roundRead.get(x.id);
      if (!round) roundRead.set(x.id, (round = readRound(x)));
      if (round.cuts.length > 0) bodies.add(x.id, round.cuts, round.solid);
      marks.push(...round.marks);
      for (const f of round.faces) if (f.maxU > u0 && f.minU < u1) faces.push(f);
    }
    return { bodies, marks, faces };
  };
  /** The embedded candidates a view outlines past the cut, inside what it cuts (`embeddedBeyond`), where every other body leaves some of them in sight. */
  const readInside = (): ReadonlySet<BimElement> => {
    const edges = new Map<BimElement, readonly Segment[]>();
    for (const el of candidates) {
      if (embeddedOf(el) !== "beyond") continue;
      const solid = solidOf(el);
      const lines = solid ? projectSolid(solid, projector).edges.map((e) => [e.a, e.b] as const) : [];
      if (lines.length > 0) edges.set(el, lines);
    }
    if (edges.size === 0) return new Set();
    let u0 = Infinity;
    let u1 = -Infinity;
    let far = 0;
    for (const q of [...edges.values()].flat(2)) {
      u0 = Math.min(u0, q.u);
      u1 = Math.max(u1, q.u);
      far = Math.max(far, -q.near);
    }
    const { bodies, marks, faces } = cutAround(u0, u1, far);
    const others = new FaceIndex();
    for (const f of faces) others.add(f);
    return new Set([...edges].filter(([, lines]) => !drawnByMark(lines.flat(), marks) && lines.some(([a, b]) => bodies.split(a, b).inside.some((line) => lineShows(line, others)))).map(([el]) => el));
  };

  /** What `overAt` reads of one element: its cut, its faces past the cut, and, once a place is on one of them, what is round it. */
  interface Over { readonly cuts: readonly (readonly Vec2[])[]; readonly past: readonly Face[]; readonly round: () => OverRound }
  interface OverRound { readonly bodies: CutBodies; readonly faces: readonly Face[]; readonly inside: readonly (readonly Vec2[])[]; readonly marked: boolean }
  const overRead = new Map<string, Over | null>();
  const readOver = (el: BimElement): Over | null => {
    const shown = embeddedOf(el);
    const solid = shown === "none" ? null : solidOf(el);
    if (!solid) return null;
    const seen = projectSolid(solid, projector);
    const past = shown === "beyond" ? seen.faces : [];
    const shapes = [...seen.cuts, ...seen.cutFills];
    const points = [...shapes, ...past.map((f) => f.poly)].flat();
    let round: OverRound | undefined;
    return {
      past, cuts: shapes.map(flat),
      round: () => {
        if (round) return round;
        const { bodies, marks, faces } = cutAround(Math.min(...points.map((q) => q.u)), Math.max(...points.map((q) => q.u)), Math.max(0, ...points.map((q) => -q.near)));
        const cutInside = embeddedCut(seen, bodies, marks)?.solid;
        const inside = cutInside ? [...cutInside.cuts, ...cutInside.cutFills].map(flat) : [];
        return (round = { bodies, faces, inside, marked: drawnByMark(seen.edges.flatMap((e) => [e.a, e.b]), marks) });
      },
    };
  };

  let insideShown: ReadonlySet<BimElement> | undefined;
  let scene: ReturnType<typeof read> | undefined;
  return {
    covered(el) {
      if (hidesNothing) return false;
      scene ??= read();
      const body = scene.own.get(el.id);
      if (!body || body.dashed || (body.faces.length === 0 && body.lines.length === 0)) return false;
      const { front } = scene;
      return !body.faces.some((f) => faceShows(f, front)) && !body.lines.some((line) => lineShows(line, front)) && !(insideShown ??= readInside()).has(el);
    },
    nearest(el, toward) {
      scene ??= read();
      const body = scene.own.get(el.id);
      if (!body) return undefined;
      // An element wholly behind others still has a place: a tag can point at what a wall hides.
      return nearestOn(body, scene.front, toward) ?? nearestOn(body, new FaceIndex(), toward);
    },
    inside(el) {
      const body = ownBodies().get(el.id);
      return body ? nearestOn(body, new FaceIndex(), min) !== null : undefined;
    },
    overAt(el, at) {
      let own = overRead.get(el.id);
      if (own === undefined) overRead.set(el.id, (own = readOver(el)));
      if (!own) return false;
      const here = (shape: readonly Vec2[]) => pointInPolygon(at, shape);
      if (own.cuts.some(here) && own.round().inside.some(here)) return true;
      const on = (f: Face) => at.x >= f.minU && at.x <= f.maxU && at.y >= f.minV && at.y <= f.maxV && here(flat(f.poly));
      const near = Math.max(...own.past.filter(on).map((f) => nearOn(f, at.x, at.y)));
      if (!Number.isFinite(near) || own.round().marked || !own.round().bodies.contains({ u: at.x, v: at.y, near })) return false;
      return !own.round().faces.some((f) => f.owner !== el.id && on(f) && nearOn(f, at.x, at.y) > near + SLIVER_MM);
    },
  };
}

interface OverView {
  readonly view: ViewElement;
  readonly scale: number | undefined;
  readonly shown: ShownInSection | null;
}
/** Per model revision: what each section draws over the bodies it cuts, read an element at a time as it is asked about. */
const overViews = new WeakMap<object, Map<string, OverView>>();

/**
 * Whether a section draws an embedded element (`ObjectClass.embedded`) at a place over the cut bodies it is inside: its
 * cut there, or what `embeddedBeyond` outlines past the cut. `at` is on the cut, as `CutBodies` reads it. Picking asks
 * this, so a click finds what the drawing shows. Read from the model as it stands, so nothing keeps an old answer. `scale` is a sheet viewport's own, where it isn't the view's.
 */
export function drawnOverAt(model: ModelState, view: ViewElement, el: BimElement, at: Vec2, scale?: number): boolean {
  return withDefaultModelStatePacks(model, () => {
    if (view.viewType !== "section" || !elementIsEmbedded(model.elements, el)) return false;
    let byView = overViews.get(model.elements);
    if (!byView) overViews.set(model.elements, (byView = new Map<string, OverView>()));
    let hit = byView.get(view.id);
    if (hit?.view !== view || hit.scale !== scale) byView.set(view.id, (hit = { view, scale, shown: shownInSection(model, resolveViewElement(model.elements, view), [], undefined, scale) }));
    return hit.shown?.overAt(el, at) ?? false;
  });
}

interface TagTargets {
  readonly view: ViewElement;
  readonly packs: ReturnType<typeof activePackSet>;
  readonly categories: ReturnType<typeof activeCategoryRegistry>;
  readonly connections: ModelState["connections"];
  readonly ids: ReadonlySet<string>;
  readonly shown: ShownInSection | null;
}
/** Per model revision: what each section shows of its tagged elements, so a drag or a redraw doesn't read the model again. */
const tagTargets = new WeakMap<object, Map<string, TagTargets>>();

/** A view's own settings, whichever copy of it (its template filled in or not) is asked about. */
function sameSettings(a: ViewElement, b: ViewElement): boolean {
  if (a === b) return true;
  const [p, q]: Readonly<Record<string, unknown>>[] = [{ ...a.props, cropMin: a.cropMin, cropMax: a.cropMax }, { ...b.props, cropMin: b.cropMin, cropMax: b.cropMax }];
  return [...new Set([...Object.keys(p ?? {}), ...Object.keys(q ?? {})])].every((k) => p?.[k] === q?.[k]);
}

/** What a view shows of its tagged elements and `elementId`. `drawn` is what the drawing found hiding things, when it has just drawn. */
function tagTargetsOf(model: ModelState, view: ViewElement, elementId?: string, drawn?: FaceIndex): TagTargets {
  const packs = activePackSet();
  const categories = activeCategoryRegistry();
  let byView = tagTargets.get(model.elements);
  if (!byView) tagTargets.set(model.elements, (byView = new Map<string, TagTargets>()));
  const hit = byView.get(view.id);
  if (hit && (elementId === undefined || hit.ids.has(elementId)) && hit.packs === packs && hit.categories === categories && hit.connections === model.connections && sameSettings(hit.view, view)) return hit;
  // All the view's tags at once: what stands in front is read once for them.
  const ids = new Set<string>(elementId === undefined ? [] : [elementId]);
  for (const item of documentIndex(model).itemsByOwner.get(view.id) ?? []) if (item.tag) ids.add(item.tag.elementId);
  const els = [...ids].map((id) => model.elements[id]).filter(isLiveElement).filter(landsOnBody);
  const next: TagTargets = { view, packs, categories, connections: model.connections, ids, shown: els.length > 0 ? shownInSection(model, view, els, drawn) : null };
  byView.set(view.id, next);
  return next;
}

/** Called by a section's drawing with the faces it hid lines behind, so the view's leaders are placed without reading them again. */
export function keepDrawnFaces(model: ModelState, view: ViewElement, drawn: FaceIndex): void {
  tagTargetsOf(model, view, undefined, drawn);
}

registerDrawnTarget((model, view, elementId, toward) => {
  const el = model.elements[elementId];
  return isLiveElement(el) ? tagTargetsOf(model, view, elementId).shown?.nearest(el, toward) : undefined;
});

/** Whether a section or elevation shows any of a tagged element, hidden by others or not. Undefined: it draws no body for it. Reads that element alone. */
export function tagHostInside(model: ModelState, view: ViewElement, el: BimElement): boolean | undefined {
  return landsOnBody(el) ? tagTargetsOf(model, view, el.id).shown?.inside(el) : undefined;
}

/** One face in front of the whole of another, however the two slope. Both are convex. */
function coversWhole(front: Face, face: Face): boolean {
  return face.poly.every((p) => nearOn(front, p.u, p.v) > p.near + SLIVER_MM && front.poly.every((a, i) => {
    const b = front.poly[(i + 1) % front.poly.length] ?? a;
    return (b.u - a.u) * (p.v - a.v) - (b.v - a.v) * (p.u - a.u) >= -1e-6;
  }));
}
