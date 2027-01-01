// SPDX-License-Identifier: Apache-2.0
import { clipPolygonToConvex, coveredStretchLength, hostSolidBlocks, hostVoidsOf, organizationOf, phaseCoversOverlap, phasesCoexist, signedPolygonArea, unloadedMeshBoundsMm, wallBaseAtMm, wallBodyProfile, type BimElement, type ModelState, type Tilt, type Vec2, type Wall } from "@permitzip/bim-kernel";
import { aabbOfPoints, loftConvex, measuredOnOutline, p3, penetration, visitClippedEdges, type Aabb, type Convex, type P3 } from "@permitzip/bim-lint";
import { overlaps, type CodeScene, type CodeSolid } from "./building-code-geometry";
import type { StairFlightLayout, StairLandingLayout } from "./kinds";

/**
 * Walls and columns standing in the space a person walks through on a stair.
 * Headroom leaves both out (they stand on the floor, they don't hang over it),
 * so a wall across a flight needs this check of its own.
 */

/** Material this close to the walking surface is resting under it, not standing in it. */
const SURFACE_GAP_MM = 25;
/** An overlap this shallow is rounding. */
const TOUCH_MM = 1;

type Elements = ModelState["elements"];

/** The space over one flight or landing that has to be free of walls and columns. */
interface WalkingZone {
  readonly solid: Convex;
  /** Height of the walking surface under a point: the nosing line, or a landing's top. */
  walk(p: Vec2): number;
  /** Across a flight: a point's distance from the centre line, and the space at its full width. A landing has none. */
  readonly across?: { at(p: Vec2): number; readonly widthMm: number; readonly full: Convex };
  /** True for a point that is only the edge of the floor the flight arrives at: over its last tread, no higher than that floor. */
  floorEdge?(p: P3): boolean;
}

export function flightZone(f: StairFlightLayout, edgeMm: number, heightMm: number): WalkingZone | null {
  if (!(f.runMm > 0) || !(f.widthMm > 0)) return null;
  const inset = Math.min(edgeMm, f.widthMm / 4, f.runMm / 4);
  const slope = f.treadMm > 0 ? f.riserMm / f.treadMm : 0;
  const nosing = (d: number) => f.z0 + f.riserMm + d * slope;
  const along = (p: Vec2) => (p.x - f.start.x) * f.u.x + (p.y - f.start.y) * f.u.y;
  const ring = (d: number, half: number): P3[] => ([[1, SURFACE_GAP_MM], [-1, SURFACE_GAP_MM], [-1, heightMm], [1, heightMm]] as const)
    .map(([side, up]) => p3(f.start.x + f.u.x * d + f.n.x * half * side, f.start.y + f.u.y * d + f.n.y * half * side, nosing(d) + up));
  const space = (half: number) => loftConvex(ring(inset, half), ring(f.runMm - inset, half));
  return {
    solid: space(f.widthMm / 2 - inset),
    walk: (p) => nosing(along(p)),
    across: { at: (p) => (p.x - f.start.x) * f.n.x + (p.y - f.start.y) * f.n.y, widthMm: f.widthMm, full: space(f.widthMm / 2) },
    floorEdge: (p) => p.z <= f.z1 + SURFACE_GAP_MM && along(p) >= f.runMm - f.treadMm - TOUCH_MM,
  };
}

export function landingZone(l: StairLandingLayout, edgeMm: number, heightMm: number): WalkingZone | null {
  const ring = signedPolygonArea(l.outline) < 0 ? [...l.outline].reverse() : l.outline;
  const inner = clipPolygonToConvex(ring, ring, edgeMm);
  if (inner.length < 3 || Math.abs(signedPolygonArea(inner)) < 1) return null;
  const at = (up: number) => inner.map((q) => p3(q.x, q.y, l.zTop + up));
  return { solid: loftConvex(at(SURFACE_GAP_MM), at(heightMm)), walk: () => l.zTop };
}

export interface Blocker {
  readonly id: string;
  readonly what: "wall" | "column";
  /** False: something is there, but its shape can't be read, so it may or may not block the way. */
  readonly read: boolean;
  readonly p: Vec2;
  /** Walking height at `p`, mm. */
  readonly z: number;
  /** Clear height under it, mm. 0 when it stands on or through the walking surface. */
  readonly underMm: number;
  /** How much of a flight's width it takes, mm. */
  readonly takesMm?: number;
}

/** A wall or a column of ours, an imported part that stands for one included. A linked model's are not read. */
function standingKind(elements: Elements, el: BimElement | undefined): Blocker["what"] | null {
  if (el?.kind === "wall" || el?.kind === "column") return el.kind;
  if (el?.kind !== "part") return null;
  const type = elements[el.typeId];
  const source = type?.kind === "part_type" ? type.definition.source : undefined;
  if (source?.kind !== "ifc") return null;
  return /^IfcWall/i.test(source.entity) ? "wall" : /^IfcColumn/i.test(source.entity) ? "column" : null;
}

const tilted = (z: number, tilt: Tilt | undefined, q: Vec2) => (tilt ? z + tilt.rise.x * (q.x - tilt.at.x) + tilt.rise.y * (q.y - tilt.at.y) : z);

/**
 * A wall's solids round its openings. A door or a plain opening is a way
 * through; a window is not, nor is an opening that isn't there for as long as
 * the stair and the wall both are. Null when the wall can't be read.
 */
function wallPieces(model: ModelState, stair: BimElement, wall: Wall, solid: CodeSolid): readonly Convex[] | null {
  const { elements } = model;
  const voids = hostVoidsOf(elements, wall.id);
  if (voids.length === 0) return solid.pieces();
  const profile = wallBodyProfile(wall);
  const blocks = hostSolidBlocks(elements, wall, wall.height, profile);
  if (!blocks || !(wall.height > 0)) return null;
  const floor = solid.box.min.z - (profile ? Math.min(...profile.map((q) => q.baseMm)) : 0);
  const out = blocks.map((b) => loftConvex(b.outline.map((q) => p3(q.x, q.y, tilted(floor + b.z0, b.tilt0, q))), b.outline.map((q) => p3(q.x, q.y, tilted(floor + b.z1, b.tilt1, q)))));
  const org = organizationOf(model);
  const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
  const u = { x: (wall.end.x - wall.start.x) / length, y: (wall.end.y - wall.start.y) / length };
  for (const v of voids) {
    const cut = elements[v.elementId];
    if (cut && v.depthMm === undefined && !(cut.kind === "opening" && cut.openingType === "window") && phaseCoversOverlap(org, cut, stair, wall)) continue;
    const xs = v.profile.map((q) => q.x), ys = v.profile.map((q) => q.y);
    const base = floor + wallBaseAtMm(wall, (Math.min(...xs) + Math.max(...xs)) / 2);
    const ring = (z: number) => ([[Math.min(...xs), 1], [Math.max(...xs), 1], [Math.max(...xs), -1], [Math.min(...xs), -1]] as const)
      .map(([s, side]) => p3(wall.start.x + u.x * s - (u.y * side * wall.thickness) / 2, wall.start.y + u.y * s + (u.x * side * wall.thickness) / 2, z));
    out.push(loftConvex(ring(base + Math.min(...ys)), ring(base + Math.max(...ys))));
  }
  return out;
}

/** The corners of what a solid's pieces fill of a space; empty when they are clear of it, null when a piece can't be read. */
function overlapCorners(pieces: readonly Convex[], space: Convex, floorEdge?: WalkingZone["floorEdge"]): readonly P3[][] | null {
  const out: P3[][] = [];
  for (const piece of pieces) {
    if (!(penetration(space, piece, "intersection", TOUCH_MM) > TOUCH_MM)) continue;
    const corners: P3[] = [];
    const add = (p: P3) => { corners.push(p); };
    // Both ways round: a wall narrower than the flight can enter it without crossing an edge of it.
    if (!visitClippedEdges(piece, space, 0, add) || !visitClippedEdges(space, piece, 0, add) || corners.length === 0) return null;
    // A wall that holds up the floor at the head of the flight ends level with it: that is where a person steps off.
    if (floorEdge && corners.every(floorEdge)) continue;
    out.push(corners);
  }
  return out;
}

/** True when an element with no readable body is placed well away from a box. One with no clear place never is. */
function isAway(model: ModelState, el: BimElement, box: Aabb): boolean {
  if (el.kind === "part") {
    // The box recorded round a file that isn't loaded can rule the part out, never in.
    try {
      const bounds = unloadedMeshBoundsMm(model, el);
      return bounds !== null && !overlaps(bounds, box);
    } catch {
      // not skipped: a part too damaged to place is listed as unread beside every stair
      return false;
    }
  }
  const placed = el.kind === "wall" ? [el.start, el.end] : el.kind === "column" ? [el.position] : [];
  const reach = el.kind === "wall" ? el.thickness : el.kind === "column" ? Math.max(el.size.x, el.size.y) : NaN;
  if (placed.length === 0 || !placed.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)) || !Number.isFinite(reach)) return false;
  const xs = placed.map((q) => q.x), ys = placed.map((q) => q.y);
  return Math.min(...xs) - reach > box.max.x || Math.max(...xs) + reach < box.min.x || Math.min(...ys) - reach > box.max.y || Math.max(...ys) + reach < box.min.y;
}

/** Every wall and column of this model in a zone while the stair stands, by id. */
export function blockersIn(scene: CodeScene, stair: BimElement, zone: WalkingZone): Blocker[] {
  const { model } = scene;
  const box = aabbOfPoints(zone.solid.points);
  const centre = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2 };
  const org = organizationOf(model);
  const out = new Map<string, Blocker>();
  const unread = (id: string, what: Blocker["what"]) => out.set(id, { id, what, read: false, p: centre, z: zone.walk(centre), underMm: 0 });
  for (const el of scene.unread ?? []) {
    const what = standingKind(model.elements, el);
    if (what && !isAway(model, el, box) && phasesCoexist(org, stair, el)) unread(el.id, what);
  }
  for (const solid of scene.near(box)) {
    const el = model.elements[solid.id];
    const what = standingKind(model.elements, el);
    if (!el || !what || !phasesCoexist(org, stair, el)) continue;
    const whole = solid.pieces();
    let pieces: readonly Convex[] | null = whole;
    let corners = overlapCorners(whole, zone.solid, zone.floorEdge);
    if (corners?.length === 0 && whole.length > 0) continue;
    if (measuredOnOutline(whole)) corners = null;
    else if (el.kind === "wall") {
      pieces = wallPieces(model, stair, el, solid);
      corners = pieces && overlapCorners(pieces, zone.solid, zone.floorEdge);
    }
    if (!corners || whole.length === 0) {
      unread(el.id, what);
      continue;
    }
    // Clear through an opening.
    if (corners.length === 0) continue;
    let p: Vec2 = centre, underMm = Infinity;
    for (const q of corners.flat()) {
      const under = q.z - zone.walk(q);
      if (under < underMm) [p, underMm] = [{ x: q.x, y: q.y }, under];
    }
    const { across } = zone;
    // Measured at the flight's full width: the edge allowance decides what is reported, not how much it takes.
    const ranges = across && ((pieces && overlapCorners(pieces, across.full, zone.floorEdge)) ?? corners).map((piece) => {
      const at = piece.map((q) => across.at(q));
      return [Math.min(...at), Math.max(...at)] as const;
    });
    out.set(el.id, { id: el.id, what, read: true, p, z: zone.walk(p), underMm: underMm <= SURFACE_GAP_MM + TOUCH_MM ? 0 : underMm, ...(ranges ? { takesMm: coveredStretchLength(ranges) } : {}) });
  }
  return [...out.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}
