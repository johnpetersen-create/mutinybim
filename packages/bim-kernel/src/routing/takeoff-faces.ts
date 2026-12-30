import type { BimElement, ElementId } from "../types";
import { takeoffRimSpan } from "./fittings/geometry";
import { dir3, dist3, dot3, hostHalfWidth, p3, round3, scale3, segmentAxis, sub3, unit3 } from "./geometry";
import { sizeHeight, sizeWidth } from "./rules";
import type { RunFitting, RunPoint, RunSegment } from "./types";

type Elements = Readonly<Record<string, BimElement>>;

/**
 * How two takeoffs on one trunk sit to each other.
 * - `same_face`: they leave through the same face (or, on a round trunk, within 45° of each other).
 * - `opposite`: they leave through opposite faces (back to back).
 * - `adjacent`: they leave through faces at an angle (two faces that share a corner).
 */
export type TakeoffRelation = "same_face" | "opposite" | "adjacent";

export interface TakeoffPair {
  readonly a: ElementId;
  readonly b: ElementId;
  /** Distance between the two takeoffs' stations along the trunk, mm. */
  readonly gapMm: number;
  readonly relation: TakeoffRelation;
  /** Aligned openings overlap on one face, or adjacent openings meet at a corner. Always false for `opposite`. */
  readonly bodiesOverlap: boolean;
  /** Extra separation along the run needed for overlapping rims on the same face. */
  readonly rimAdvanceMm?: number;
}

/** One takeoff's opening on its trunk: where it is and how big, in the trunk's frame. */
interface Opening {
  readonly id: ElementId;
  readonly s: number;
  /** The opening's centre, from the trunk's centre line at its station. */
  readonly centre: RunPoint;
  /** How far the face it leaves through sits from the trunk's centre line, mm. */
  readonly faceOff: number;
  /** Unit normal of the face it leaves through (its leaving direction, square to the trunk). */
  readonly normal: RunPoint;
  /** Half the opening's extent along the trunk, mm. */
  readonly alongHalf: number;
  /** Rim of a perpendicular takeoff, in stations along the trunk. Includes any flare. */
  readonly rim: { start: number; end: number; centre: RunPoint } | null;
  /** The opening's two in-face axes and half extents (to measure how far it reaches toward another face). */
  readonly u: RunPoint;
  readonly hu: number;
  readonly v: RunPoint;
  readonly hv: number;
}

/** Faces at more than 45° apart are different faces (a rectangular trunk's faces are 90° apart). */
const SAME_FACE_DOT = Math.SQRT1_2;
/** Openings that reach to within this of the shared corner touch there (mm). */
const TOUCH_MM = 0.5;

const cross3 = (a: RunPoint, b: RunPoint): RunPoint => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);

function openingOf(elements: Elements, trunk: RunSegment, axis: RunPoint, f: RunFitting): Opening | null {
  // Single-line runs connect at the centreline and have no separate faces.
  if (!f.host || hostHalfWidth(trunk.size) === 0) return null;
  const port = f.ports.find((p) => p.id === "branch") ?? (f.ports.length === 1 ? f.ports[0] : undefined);
  if (!port) return null;
  const n = unit3(port.direction);
  // The face: the leaving direction square to the trunk (a lateral's tilt along the trunk doesn't change its face).
  const normal = unit3(sub3(n, scale3(axis, dot3(n, axis))));
  if (normal.x === 0 && normal.y === 0 && normal.z === 0) return null;
  // The branch's width is level where it leaves level (along a level trunk, across a riser's face);
  // where it leaves straight up or down, its width is across the trunk's face (`branchFitsTrunk`).
  const levelLeaving = Math.abs(n.z) < Math.SQRT1_2;
  const u = levelLeaving ? unit3(p3(-n.y, n.x, 0)) : unit3(cross3(normal, axis));
  const v = unit3(cross3(n, u));
  const hu = sizeWidth(port.size) / 2;
  const hv = sizeHeight(port.size) / 2;
  // An angled branch cuts a longer opening along the trunk.
  const slant = Math.max(0.25, dot3(n, normal));
  const alongHalf = (Math.abs(dot3(u, axis)) * hu + Math.abs(dot3(v, axis)) * hv) / slant;
  const onAxis = p3(trunk.start.x + axis.x * f.host.s, trunk.start.y + axis.y * f.host.s, trunk.start.z + axis.z * f.host.s);
  const centre = sub3(port.position, onAxis);
  const faceOff = dot3(normal, centre) / slant;
  // hostedPoints stores a rounded unit direction and seats the tap relative to
  // a rounded axis point. Compare in that same frame on rotated level runs.
  // route_run also normalises that stored direction when constructing a port.
  const storedNormal = dir3(normal);
  const square = Math.abs(dot3(n, axis)) < 1e-7 || dist3(port.direction, storedNormal) === 0 || dist3(port.direction, dir3(storedNormal)) === 0;
  const span = square ? takeoffRimSpan(elements, trunk, f) : null;
  const rim = span ? { ...span, centre: sub3(port.position, round3(onAxis)) } : null;
  return { id: f.id, s: f.host.s, centre, faceOff, normal, alongHalf, rim, u, hu, v, hv };
}

/** The 45° spacing group alone cannot prove contact. Require the same line
 * of centres on the face and a positive intersection of the actual rims. */
function rimAdvance(a: Opening, b: Opening): number {
  if (!a.rim || !b.rim || dist3(a.rim.centre, b.rim.centre) >= 1e-6) return 0;
  const overlap = Math.min(a.rim.end, b.rim.end) - Math.max(a.rim.start, b.rim.start);
  // For a contained opening, the intersection length alone would be too short.
  return overlap > 1e-6 ? a.rim.end - b.rim.start : 0;
}

/** How far `o`'s opening reaches out along `normal`, from the trunk's centre line. */
function reach(o: Opening, normal: RunPoint): number {
  return dot3(normal, o.centre) + Math.abs(dot3(normal, o.u)) * o.hu + Math.abs(dot3(normal, o.v)) * o.hv;
}

function relationOf(a: Opening, b: Opening): TakeoffRelation {
  const d = dot3(a.normal, b.normal);
  return d > SAME_FACE_DOT ? "same_face" : d < -SAME_FACE_DOT ? "opposite" : "adjacent";
}

/**
 * Pairs of takeoffs on `trunk` that sit within `windowMm` of each other
 * along it, or whose openings overlap. Same-face spacing looks only at
 * nearest neighbours. A nearer takeoff cannot hide an overlapping rim.
 * Takeoffs without a readable opening are treated as on the same face as
 * every other takeoff, as before faces were read.
 */
export function takeoffPairs(elements: Elements, trunk: RunSegment, windowMm: number): TakeoffPair[] {
  if (trunk.branches.length < 2) return [];
  const axis = segmentAxis(trunk);
  const items: Array<{ id: ElementId; s: number; opening: Opening | null }> = [];
  for (const id of trunk.branches) {
    const f = elements[id];
    if (!f || f.kind !== "run_fitting" || f.host?.segmentId !== trunk.id) continue;
    items.push({ id: f.id, s: f.host.s, opening: openingOf(elements, trunk, axis, f) });
  }
  items.sort((x, y) => x.s - y.s);
  const maxAlong = items.reduce((m, { s, opening }) => {
    const rim = opening?.rim;
    return Math.max(m, opening?.alongHalf ?? 0, rim ? s - rim.start : 0, rim ? rim.end - s : 0);
  }, 0);
  // Include the contact tolerance here too, even if the spacing window is shorter than an opening.
  const limit = Math.max(windowMm, 2 * maxAlong + TOUCH_MM);
  const pairs: TakeoffPair[] = [];
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    if (!a) continue;
    const facesSeen: RunPoint[] = [];
    let legacySeen = false;
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      if (!b) continue;
      const gapMm = b.s - a.s;
      if (gapMm > limit) break;
      if (!a.opening || !b.opening) {
        // Unknown face: the old rule, nearest neighbour only.
        if (!legacySeen && gapMm < windowMm) pairs.push({ a: a.id, b: b.id, gapMm, relation: "same_face", bodiesOverlap: false });
        legacySeen = true;
        continue;
      }
      const relation = relationOf(a.opening, b.opening);
      if (relation === "same_face") {
        const bn = b.opening.normal;
        const nearest = !facesSeen.some((n) => dot3(n, bn) > SAME_FACE_DOT);
        if (nearest) facesSeen.push(bn);
        const rimAdvanceMm = rimAdvance(a.opening, b.opening);
        if (rimAdvanceMm > 0) pairs.push({ a: a.id, b: b.id, gapMm, relation, bodiesOverlap: true, rimAdvanceMm });
        else if (nearest && gapMm < windowMm) pairs.push({ a: a.id, b: b.id, gapMm, relation, bodiesOverlap: false });
        continue;
      }
      const alongOverlap = gapMm <= a.opening.alongHalf + b.opening.alongHalf + TOUCH_MM;
      // Openings on two faces meet only if each reaches the other's face plane (at their shared corner).
      const bodiesOverlap =
        relation === "adjacent" &&
        alongOverlap &&
        reach(a.opening, b.opening.normal) >= b.opening.faceOff - TOUCH_MM &&
        reach(b.opening, a.opening.normal) >= a.opening.faceOff - TOUCH_MM;
      if (gapMm < windowMm || bodiesOverlap) pairs.push({ a: a.id, b: b.id, gapMm, relation, bodiesOverlap });
    }
  }
  return pairs;
}
