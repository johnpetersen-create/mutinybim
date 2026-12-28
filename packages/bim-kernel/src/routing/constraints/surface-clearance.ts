import { ceilingsAlong } from "../../ceilings/ceiling-index";
import { ceilingHeightAtPoint, ceilingPlanPieces, ceilingSlope, isOpenToStructure } from "../../ceilings/read";
import type { Ceiling } from "../../ceilings/types";
import { clipConvexHalfPlane, type PlanPoint } from "../../placement/area-pieces";
import type { ElementId, ModelState, Vec2 } from "../../types";
import { flatOvalSection } from "../geometry";
import type { RouteSpan } from "./point";

/**
 * How a straight run stands to the ceilings over and under it, measured over
 * its whole length and width.
 *
 * A ceiling is one plane (a step is a ceiling of its own), a run's top and
 * bottom are flat across a rectangular section and curved across a round or
 * oval one. The curve is cut into strips along the run. Over the part of the
 * ceiling above one strip every height is linear, so the extremes are at that
 * part's corners: nothing is sampled, and nothing falls between two samples.
 */

/** A ceiling and a run that share less than this at an edge only touch there, mm. */
const EDGE_MM = 1;
/** Rounding when heights are subtracted, mm. */
const SAME_HEIGHT_MM = 1e-6;
/** Strips across half a turn of a round section: a strip lies at most 0.5% of the radius inside the curve. */
const ARC_STRIPS = 16;

/** One place on the run, and the heights there, mm above the level. */
export interface RunPlace {
  readonly at: Vec2;
  /** From the run's start in plan, mm. */
  readonly stationMm: number;
  readonly ceilingMm: number;
  /** The highest and lowest the run's section reaches at that station. */
  readonly runTopMm: number;
  readonly runBottomMm: number;
  /** How much lower than that top the run's own surface is at the place: 0 on a flat top. */
  readonly belowTopMm: number;
  /** From the run's surface at that very place up to the ceiling: negative when the ceiling is lower. */
  readonly roomMm: number;
  /** How far the ceiling is above the run's underside there: 0 or less when the run is over the ceiling. */
  readonly intoMm: number;
}

export interface RunCeilingClearance {
  readonly ceiling: Ceiling;
  /** The least room between the run's top and the ceiling. */
  readonly least: RunPlace;
  /** Set for a run that lies over part of this ceiling and is nearer to clearing it above than below: where the ceiling reaches furthest into it. */
  readonly fromBelow?: RunPlace;
  /** The room is the same all along: a flat ceiling and a level run. */
  readonly even: boolean;
}

/** The upper half of a section from side to side: across the run, and up from its axis. */
function sectionTop(span: RouteSpan, halfWidth: number, halfHeight: number, sideways: number, upright: number): readonly PlanPoint[] {
  if (span.section !== "round" && span.section !== "oval") return [{ x: -halfWidth, y: halfHeight }, { x: halfWidth, y: halfHeight }];
  const { wide, radius, halfStraight } = flatOvalSection(halfWidth, halfHeight);
  const out: PlanPoint[] = [];
  for (let i = 0; i <= ARC_STRIPS; i++) {
    const turn = Math.PI * (1 - i / ARC_STRIPS);
    const x = radius * Math.cos(turn), y = radius * Math.sin(turn);
    if (!wide) out.push({ x, y: y + halfStraight });
    // The crown is level between the two arcs of a wide oval.
    else if (i * 2 === ARC_STRIPS) out.push({ x: -halfStraight, y: radius }, { x: halfStraight, y: radius });
    else out.push({ x: x + (i * 2 < ARC_STRIPS ? -halfStraight : halfStraight), y });
  }
  // Inscribed chords can miss a clearance breach between vertices. Include the
  // plane's exact transverse tangencies at the crown and underside. The run's
  // middle and its level ends use different vertical scales when it rises.
  if (sideways && radius > 0) {
    for (const scale of upright === 1 ? [1] : [1, upright]) {
      const length = Math.hypot(sideways, scale);
      const x = (wide ? halfStraight : 0) + radius * Math.abs(sideways) / length;
      const y = (wide ? 0 : halfStraight) + radius * scale / length;
      out.push({ x: -x, y }, { x, y });
    }
    out.sort((a, b) => a.x - b.x);
  }
  return out;
}

type Height = (p: PlanPoint) => number;
interface Extreme { readonly p: PlanPoint; readonly value: number }

/** Where `value`, linear over the ring, is greatest: the middle of the corners that share it, an edge or a whole strip as often as one corner. */
function furthest(ring: readonly PlanPoint[], value: Height): Extreme | null {
  if (ring.length < 3) return null;
  let most = -Infinity;
  for (const p of ring) most = Math.max(most, value(p));
  const there = ring.filter((p) => value(p) >= most - 1e-3);
  return { p: { x: there.reduce((s, p) => s + p.x, 0) / there.length, y: there.reduce((s, p) => s + p.y, 0) / there.length }, value: most };
}

/** Where the lower of two linear heights is greatest: each is read on its own side of the line where they cross. */
function furthestOfLower(ring: readonly PlanPoint[], a: Height, b: Height): Extreme | null {
  const first = furthest(clipConvexHalfPlane(ring, (p) => b(p) - a(p)), a);
  const second = furthest(clipConvexHalfPlane(ring, (p) => a(p) - b(p)), b);
  return !first || (second && second.value > first.value) ? second : first;
}

/**
 * The ceilings on the run's level that come within `clearanceOf` of its top,
 * each at its worst place, in order along the run. A ceiling the run lies
 * wholly over, and one outside the run's own width, isn't one of them.
 */
export function ceilingsTooClose(model: ModelState, span: RouteSpan, levelId: ElementId, clearanceOf: (c: Ceiling) => number | null): RunCeilingClearance[] {
  const dx = span.end.x - span.start.x, dy = span.end.y - span.start.y;
  const plan = Math.hypot(dx, dy);
  if (!plan) return [];
  const ux = dx / plan, uy = dy / plan;
  const rise = span.riseMm ?? 0;
  const halfWidth = Math.max(span.widthMm / 2, EDGE_MM);
  const halfHeight = (span.topMm - span.bottomMm - Math.abs(rise)) / 2;
  // The section is square to the run, so a sloped run is this much taller measured straight up. Past the level of
  // its higher or lower end it carries on level: a fitting turns it there.
  const upright = Math.hypot(plan, rise) / plan;
  const startMm = (span.topMm + span.bottomMm - rise) / 2;
  const axisAt = (p: PlanPoint) => startMm + (p.x / plan) * rise;
  const highMm = span.topMm - halfHeight, lowMm = span.bottomMm + halfHeight;
  // A level run keeps the exact heights it was given.
  const crownAt = (p: PlanPoint) => (rise ? Math.min(axisAt(p) + halfHeight * upright, span.topMm) : span.topMm);
  const footAt = (p: PlanPoint) => (rise ? Math.max(axisAt(p) - halfHeight * upright, span.bottomMm) : span.bottomMm);
  const levelTop = sectionTop(span, halfWidth, halfHeight, 0, upright);
  const inEnds = Math.min(EDGE_MM, plan / 4), inSides = Math.min(EDGE_MM, halfWidth / 2);

  const minX = Math.min(span.start.x, span.end.x) - halfWidth, maxX = Math.max(span.start.x, span.end.x) + halfWidth;
  const minY = Math.min(span.start.y, span.end.y) - halfWidth, maxY = Math.max(span.start.y, span.end.y) + halfWidth;

  const out: RunCeilingClearance[] = [];
  for (const ceiling of ceilingsAlong(model.elements, levelId, span.start, span.end, halfWidth)) {
    // An exposed area marks the ceiling plan but has no physical surface to clear.
    if (isOpenToStructure(ceiling)) continue;
    const clearance = clearanceOf(ceiling);
    if (clearance === null) continue;
    const slope = ceilingSlope(ceiling);
    const turn = slope ? (slope.directionDeg * Math.PI) / 180 : 0;
    const gx = slope ? slope.pitch * Math.cos(turn) : 0, gy = slope ? slope.pitch * Math.sin(turn) : 0;
    const startHeight = ceilingHeightAtPoint(ceiling, span.start);
    const along = gx * ux + gy * uy, sideways = gy * ux - gx * uy;
    const heightAt = (p: PlanPoint) => (slope ? startHeight + along * p.x + sideways * p.y : ceiling.heightMm);

    const top = slope && levelTop.length > 2 ? sectionTop(span, halfWidth, halfHeight, sideways, upright) : levelTop;
    const even = !slope && !rise;
    let bears = false, over = false;
    let least: { place: RunPlace; value: number } | null = null, into: { place: RunPlace; value: number } | null = null;
    for (const piece of ceilingPlanPieces(ceiling)) {
      if (piece.min.x > maxX || piece.max.x < minX || piece.min.y > maxY || piece.max.y < minY) continue;
      // In the run's own frame: x along it, y to its left.
      let ring: PlanPoint[] = piece.ring.map((p) => {
        const rx = p.x - span.start.x, ry = p.y - span.start.y;
        return { x: rx * ux + ry * uy, y: ry * ux - rx * uy };
      });
      ring = clipConvexHalfPlane(ring, (p) => p.x - inEnds);
      ring = clipConvexHalfPlane(ring, (p) => plan - inEnds - p.x);
      ring = clipConvexHalfPlane(ring, (p) => p.y + halfWidth - inSides);
      ring = clipConvexHalfPlane(ring, (p) => halfWidth - inSides - p.y);
      if (ring.length < 3) continue;
      for (let i = 1; i < top.length; i++) {
        const a = top[i - 1], b = top[i];
        if (!a || !b || b.x - a.x < SAME_HEIGHT_MM) continue;
        const strip = top.length === 2 ? ring : clipConvexHalfPlane(clipConvexHalfPlane(ring, (p) => p.y - a.x), (p) => b.x - p.y);
        if (strip.length < 3) continue;
        // From the axis up (and, underneath, down) to the surface, square to the run.
        const half = (p: PlanPoint) => a.y + ((b.y - a.y) * (p.y - a.x)) / (b.x - a.x);
        // Up to the ceiling from the top and from the underside: along the run, and past the level of its ends.
        const room: Height = (p) => heightAt(p) - axisAt(p) - half(p) * upright, roomHigh: Height = (p) => heightAt(p) - highMm - half(p);
        const reach: Height = (p) => heightAt(p) - axisAt(p) + half(p) * upright, reachLow: Height = (p) => heightAt(p) - lowMm + half(p);
        const place = (p: PlanPoint): RunPlace => {
          const roomMm = Math.max(room(p), roomHigh(p)), ceilingMm = heightAt(p), runTopMm = crownAt(p);
          return {
            at: { x: span.start.x + p.x * ux - p.y * uy, y: span.start.y + p.x * uy + p.y * ux },
            stationMm: p.x, ceilingMm, runTopMm, runBottomMm: footAt(p), belowTopMm: runTopMm - (ceilingMm - roomMm), roomMm, intoMm: Math.min(reach(p), reachLow(p)),
          };
        };
        // Where the ceiling is lower than the run, the run lies over it and that says nothing of the room under it.
        let close = strip;
        for (const side of [reach, reachLow, (p: PlanPoint) => clearance - room(p), (p: PlanPoint) => clearance - roomHigh(p)]) close = clipConvexHalfPlane(close, (p) => side(p) - SAME_HEIGHT_MM);
        if (close.length >= 3) bears = true;
        if (!even && strip.some((p) => heightAt(p) < footAt(p) - SAME_HEIGHT_MM)) over = true;
        const low = furthestOfLower(strip, (p) => -room(p), (p) => -roomHigh(p));
        if (low && (!least || low.value > least.value + SAME_HEIGHT_MM)) least = { place: place(low.p), value: low.value };
        const high = furthestOfLower(strip, reach, reachLow);
        if (high && (!into || high.value > into.value + SAME_HEIGHT_MM)) into = { place: place(high.p), value: high.value };
      }
    }
    if (!bears || !least || !into) continue;
    const drop = clearance + least.value;
    out.push({ ceiling, least: least.place, ...(over && into.value < drop ? { fromBelow: into.place } : {}), even });
  }
  const station = (c: RunCeilingClearance) => (c.fromBelow ?? c.least).stationMm;
  return out.sort((a, b) => station(a) - station(b) || (a.ceiling.id < b.ceiling.id ? -1 : 1));
}
