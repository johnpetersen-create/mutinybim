// SPDX-License-Identifier: Apache-2.0
/**
 * What a layout in one room has to work round (#2289): the room's outline, its doors with the leaf
 * swings the plan draws and a clear path in from each, its windows, what already stands on its floor,
 * and the zones new furniture must keep out of. One read, so an assistant writing a layout script
 * starts from typed geometry instead of tracing the plan.
 *
 * Every body comes from `planObstaclesInBand`, the outlines the drawings, the 3D view and
 * `building.pathOfTravel` use, cut to a band of heights above the floor. Door swings are
 * `doorLeafSweeps`, the arcs the plan draws and the door clearance rule tests. A placed part's
 * service and working clearances are `partClearances`. Nothing is stored and nothing is decided:
 * a zone says what stands in it, never whether that is allowed. It knows no code.
 */
import {
  clipPolygonToConvex,
  convexHull2D,
  elementMarkText,
  elementsOfKind,
  levelOf,
  openingBottomOffsetMm,
  outlineAreaMm2,
  partClearances,
  planAreaCoverage,
  planObstaclesInBand,
  pointInOutline,
  pointSegmentDistanceMm,
  spaceOutlines,
  type BimElement,
  type ModelState,
  type Opening,
  type PlanObstacle,
  type Vec2,
} from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { doorLeafSweeps, resolveDoorOperation } from "./graphics";

/** What `roomConstraints` reads. */
export interface RoomConstraintsQuery {
  /** The space. */
  readonly spaceId: string;
  /** Heights above the level's floor a body must reach into to count. Default 50 mm to 2000 mm, as `pathOfTravel`. */
  readonly band?: { readonly bottomMm: number; readonly topMm: number };
  /** Heights a part's clearance zone must reach into to be listed. Default: the same as `band`. A layout check gives every height it reviews, which can be above the door band. */
  readonly clearanceBandMm?: { readonly bottomMm: number; readonly topMm: number };
  /** How deep each door's clear path reaches into the room from the wall face. Default 48 in. (1219.2 mm), a layout default, not a code value. */
  readonly approachMm?: number;
  /** Optional furniture setback beside each jamb, in addition to clear width. */
  readonly jambSetbackMm?: number;
}

/** One swinging leaf, as the plan draws it. */
export interface RoomDoorLeaf {
  readonly hinge: Vec2;
  /** The leaf's free end when closed, and when open 90 degrees. */
  readonly closed: Vec2;
  readonly open: Vec2;
  readonly radiusMm: number;
  /** The quarter disc it sweeps, counter-clockwise. */
  readonly outline: readonly Vec2[];
  /** Whether it swings into this room. */
  readonly intoRoom: boolean;
}

export interface RoomDoor {
  readonly id: string;
  readonly mark: string;
  readonly wallId: string;
  /** The middle of the gap on the wall's line. */
  readonly center: Vec2;
  /** Unit vector along the wall, and the one square to it pointing into the room. */
  readonly along: Vec2;
  readonly into: Vec2;
  /** As stored: a nominal width, not a measured clear width. */
  readonly widthMm: number;
  readonly operation: string;
  /**
   * in / out: every leaf swings into or out of the room. both: a double-acting door, or leaves either way.
   * none: it slides, folds, rolls or revolves. unknown: its swing could not be read (no host line).
   */
  readonly swing: "in" | "out" | "both" | "none" | "unknown";
  readonly leaves: readonly RoomDoorLeaf[];
  /** The door's width plus any requested jamb setbacks, from the wall face into the room `approachMm` deep, counter-clockwise. */
  readonly clearPath: readonly Vec2[];
}

export interface RoomWindow {
  readonly id: string;
  readonly mark: string;
  readonly wallId: string;
  readonly center: Vec2;
  readonly along: Vec2;
  readonly into: Vec2;
  readonly widthMm: number;
  /** Above the level's floor. */
  readonly sillMm: number;
  readonly headMm: number;
}

export interface RoomObstruction {
  readonly id: string;
  /** The element's kind, or a component's category (furniture, casework, …). */
  readonly kind: string;
  readonly label: string;
  /** Each convex piece of its body inside the band that overlaps the room. */
  readonly outlines: readonly (readonly Vec2[])[];
  /** Floor inside the room covered by the union of the projected pieces, mm². */
  readonly insideMm2: number;
  /** "outer" when a piece is a hull that can be larger than the body (a sloped or open body, one with no height of its own). */
  readonly grade: "exact" | "outer";
}

export interface RoomKeepOut {
  /** Stable within a read: "door-swing:<door>:<n>", "door-path:<door>", "part-clearance:<part>:<zone>". */
  readonly id: string;
  readonly source: "door_swing" | "door_path" | "part_clearance";
  /** The door or part it belongs to. */
  readonly of: string;
  readonly label: string;
  /** Convex, counter-clockwise. */
  readonly outline: readonly Vec2[];
  /** A part clearance's own vertical extent, above the model's origin. Door zones have none: they are kept clear across the band read. */
  readonly zMm?: { readonly bottom: number; readonly top: number };
  /** Bodies in the band that stand in it, by id (the door's own wall and the part itself are not counted). */
  readonly standing: readonly string[];
}

export interface RoomConstraints {
  readonly spaceId: string;
  readonly number: string;
  readonly name: string;
  readonly levelId: string;
  /** The band read, above the level's floor. */
  readonly bandMm: { readonly bottom: number; readonly top: number };
  readonly approachMm: number;
  /** Each ring of the room's floor, counter-clockwise (a space made of several rooms has several). */
  readonly outlines: readonly (readonly Vec2[])[];
  readonly areaMm2: number;
  readonly doors: readonly RoomDoor[];
  readonly windows: readonly RoomWindow[];
  readonly obstructions: readonly RoomObstruction[];
  readonly keepOut: readonly RoomKeepOut[];
  /** Elements on the level that should have a body this read could not take. While any is listed, nothing is called clear. */
  readonly unread: readonly string[];
  /** True when nothing on the level went unread and no obstruction is an outer hull. */
  readonly complete: boolean;
}

const DEFAULT_BAND = { bottomMm: 50, topMm: 2000 } as const;
const DEFAULT_APPROACH_MM = 48 * 25.4;
/** Overlap below this is a touch, not standing in something, mm². */
const TOUCH_MM2 = 100;
/** A door or window counts as the room's when its centre is within half its wall's thickness of the room's edge plus this, mm. */
const ON_EDGE_MM = 50;
/** Points per quarter arc. */
const ARC_STEPS = 12;

const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const ORIGIN: Vec2 = { x: 0, y: 0 };
const mul = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
const ccw = (ring: readonly Vec2[]): Vec2[] => (outlineSigned(ring) < 0 ? [...ring].reverse() : [...ring]);
function outlineSigned(ring: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i] ?? ORIGIN, b = ring[(i + 1) % ring.length] ?? ORIGIN;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

const live = (el: BimElement | undefined): el is BimElement => !!el && !("deleted" in el && el.deleted === true);

/** A name for a report: its mark, label, name or type name, else its id. */
export function roomConstraintName(model: ModelState, id: string): string {
  const el = model.elements[id] as (BimElement & { label?: unknown; name?: unknown; typeName?: unknown }) | undefined;
  for (const v of [el ? elementMarkText(el) : "", el?.label, el?.name, el?.typeName]) if (typeof v === "string" && v.trim() !== "") return v.trim();
  return id;
}

function kindOf(el: BimElement | undefined): string {
  if (!el) return "unknown";
  if (el.kind === "component" && typeof el.category === "string") return el.category;
  return el.kind;
}

/** Floor of `ring` the convex `piece` covers, mm². */
function overlapMm2(ring: readonly Vec2[], piece: readonly Vec2[]): number {
  const clip = convexHull2D(piece);
  if (clip.length < 3 || ring.length < 3) return 0;
  const cut = clipPolygonToConvex(ring, clip);
  return cut.length >= 3 ? outlineAreaMm2(cut) : 0;
}

function inRoom(rings: readonly (readonly Vec2[])[], p: Vec2): boolean {
  return rings.some((r) => pointInOutline(p, r));
}

function edgeDistance(rings: readonly (readonly Vec2[])[], p: Vec2): number {
  let d = Infinity;
  for (const r of rings) for (let i = 0; i < r.length; i++) d = Math.min(d, pointSegmentDistanceMm(p, r[i] ?? ORIGIN, r[(i + 1) % r.length] ?? ORIGIN));
  return d;
}

/** Which way into the room from a gap at `center` in a wall `depthMm` thick along `along`; null when the gap isn't on the room's edge. */
function intoRoomFrom(rings: readonly (readonly Vec2[])[], center: Vec2, along: Vec2, depthMm: number): Vec2 | null {
  if (edgeDistance(rings, center) > depthMm / 2 + ON_EDGE_MM) return null;
  const n = { x: -along.y, y: along.x };
  const reach = depthMm / 2 + 2 * ON_EDGE_MM;
  const left = inRoom(rings, add(center, mul(n, reach)));
  const right = inRoom(rings, add(center, mul(n, -reach)));
  if (left === right) return null;
  return left ? n : mul(n, -1);
}

function quarterDisc(hinge: Vec2, toward: Vec2, out: Vec2, r: number): Vec2[] {
  const pts: Vec2[] = [hinge];
  for (let i = 0; i <= ARC_STEPS; i++) {
    const t = (i / ARC_STEPS) * (Math.PI / 2);
    pts.push(add(hinge, add(mul(toward, r * Math.cos(t)), mul(out, r * Math.sin(t)))));
  }
  return convexHull2D(pts);
}

function rect(center: Vec2, along: Vec2, into: Vec2, halfWidth: number, from: number, to: number): Vec2[] {
  const at = (u: number, v: number) => add(center, add(mul(along, u), mul(into, v)));
  return convexHull2D([at(-halfWidth, from), at(halfWidth, from), at(halfWidth, to), at(-halfWidth, to)]);
}

/**
 * The constraints a layout in one room works round. Throws when the space is missing, deleted, has no outline,
 * or the band or approach is not a finite positive range: an empty answer would look like an empty room.
 */
export function roomConstraints(model: ModelState, query: RoomConstraintsQuery): RoomConstraints {
  const space = model.elements[query.spaceId];
  if (!live(space) || space.kind !== "space") throw new Error(`No space ${query.spaceId} in the model.`);
  const band = query.band ?? DEFAULT_BAND;
  const clearanceBand = query.clearanceBandMm ?? band;
  if (!(Number.isFinite(band.bottomMm) && Number.isFinite(band.topMm) && band.bottomMm >= 0 && band.topMm > band.bottomMm)) {
    throw new Error("The band needs a bottom of at least 0 below a finite top.");
  }
  const jambSetbackMm = query.jambSetbackMm ?? 0;
  if (!Number.isFinite(jambSetbackMm) || jambSetbackMm < 0) throw new Error("The jamb setback must be finite and nonnegative.");
  const approachMm = query.approachMm ?? DEFAULT_APPROACH_MM;
  if (!(Number.isFinite(approachMm) && approachMm > 0)) throw new Error("The approach depth must be a finite length above zero.");
  const level = space.levelId ? model.elements[space.levelId] : undefined;
  if (!live(level) || level.kind !== "level") throw new Error(`Space ${space.number || space.id} is on no level in the model.`);
  if (space.bounds.kind === "bounded" && space.bounds.open) {
    throw new Error(`Space ${space.number || space.id} is no longer closed. Repair its boundary before checking the layout.`);
  }
  const rings = spaceOutlines(model.elements, space).filter((r) => r.length >= 3 && Math.abs(outlineSigned(r)) > 0).map(ccw);
  if (rings.length === 0) throw new Error(`Space ${space.number || space.id} has no outline. Draw its outline, or trace it from its walls.`);

  const read = planObstaclesInBand(model, level.id, band);

  const doors: RoomDoor[] = [];
  for (const o of read.openings) {
    const door = model.elements[o.id];
    if (!live(door) || door.kind !== "opening") continue;
    const into = intoRoomFrom(rings, o.center, o.along, o.depthMm);
    if (!into) continue;
    const sweeps = doorLeafSweeps(door, model.elements);
    const leaves: RoomDoorLeaf[] = (sweeps ?? []).map((s) => {
      const mid = add(s.hinge, mul(add(s.toward, s.out), s.r * 0.5));
      return {
        hinge: s.hinge, closed: add(s.hinge, mul(s.toward, s.r)), open: add(s.hinge, mul(s.out, s.r)), radiusMm: s.r,
        outline: quarterDisc(s.hinge, s.toward, s.out, s.r), intoRoom: inRoom(rings, mid),
      };
    });
    const ins = leaves.filter((l) => l.intoRoom).length;
    const swing: RoomDoor["swing"] = sweeps === null ? "unknown" : leaves.length === 0 ? "none" : ins === leaves.length ? "in" : ins === 0 ? "out" : "both";
    doors.push({
      id: o.id, mark: o.mark, wallId: door.hostId, center: o.center, along: o.along, into, widthMm: o.widthMm,
      operation: resolveDoorOperation(door, model.elements), swing, leaves,
      clearPath: rect(o.center, o.along, into, o.widthMm / 2 + jambSetbackMm, o.depthMm / 2, o.depthMm / 2 + approachMm),
    });
  }

  const windows: RoomWindow[] = [];
  for (const w of elementsOfKind(model.elements, "opening") as Opening[]) {
    if (!live(w) || w.openingType !== "window") continue;
    const host = model.elements[w.hostId];
    if (!live(host) || host.kind !== "wall" || levelOf(model.elements, host)?.id !== level.id) continue;
    const L = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y);
    if (!(L > 0)) continue;
    const along = { x: (host.end.x - host.start.x) / L, y: (host.end.y - host.start.y) / L };
    const center = add(host.start, mul(along, w.offset));
    const into = intoRoomFrom(rings, center, along, host.thickness);
    if (!into) continue;
    const sill = openingBottomOffsetMm(w, model.elements);
    windows.push({ id: w.id, mark: w.mark, wallId: host.id, center, along, into, widthMm: w.width, sillMm: sill, headMm: sill + w.height });
  }

  // By mark, then id, so a report reads in the order a person names them.
  const byMark = (a: { mark: string; id: string }, b: { mark: string; id: string }) => a.mark.localeCompare(b.mark, "en", { numeric: true }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  doors.sort(byMark);
  windows.sort(byMark);
  const byId = new Map<string, { pieces: (readonly Vec2[])[]; inside: number; outer: boolean }>();
  for (const ob of read.obstacles) {
    const inside = rings.reduce((s, r) => s + overlapMm2(r, ob.outline), 0);
    if (inside <= TOUCH_MM2) continue;
    const got = byId.get(ob.id) ?? { pieces: [], inside: 0, outer: false };
    got.pieces.push(ob.outline);
    got.inside += inside;
    got.outer ||= ob.grade === "outer";
    byId.set(ob.id, got);
  }
  const unread = new Set(read.unread);
  const obstructions: RoomObstruction[] = [];
  const floors = rings.map(outline => ({ outline }));
  for (const [id, g] of [...byId.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    let inside = g.inside;
    // Different heights of one body can project to the same patch of floor.
    // Count each patch once even when a space combines overlapping room rings.
    if (g.pieces.length > 1 || floors.length > 1) {
      const projections = g.pieces.map(outline => ({ outline }));
      inside = 0;
      for (const [index, floor] of floors.entries()) {
        const coverage = planAreaCoverage(floor, floors.slice(0, index), projections);
        if (typeof coverage === "string") {
          unread.add(id);
          // Keep the body for layout avoidance. A sum is only a conservative upper bound.
          inside = g.inside;
          g.outer = true;
          break;
        }
        inside += measureIn(coverage.coveredArea, "mm2");
      }
    }
    obstructions.push({
      id, kind: kindOf(model.elements[id]), label: roomConstraintName(model, id), outlines: g.pieces, insideMm2: Math.round(inside), grade: g.outer ? "outer" : "exact",
    });
  }

  const standingIn = (zone: readonly Vec2[], skip: ReadonlySet<string>): string[] => {
    const hit = new Set<string>();
    for (const ob of read.obstacles as readonly PlanObstacle[]) {
      if (skip.has(ob.id) || hit.has(ob.id)) continue;
      if (overlapMm2(ob.outline, zone) > TOUCH_MM2) hit.add(ob.id);
    }
    return [...hit].sort();
  };
  const keepOut: RoomKeepOut[] = [];
  for (const d of doors) {
    const skip = new Set([d.id, d.wallId]);
    const name = d.mark || d.id;
    d.leaves.forEach((l, i) => {
      if (!l.intoRoom) return;
      keepOut.push({ id: `door-swing:${d.id}:${i + 1}`, source: "door_swing", of: d.id, label: `${name} swing${d.leaves.length > 1 ? ` ${i + 1}` : ""}`, outline: l.outline, standing: standingIn(l.outline, skip) });
    });
    keepOut.push({ id: `door-path:${d.id}`, source: "door_path", of: d.id, label: `${name} clear path`, outline: d.clearPath, standing: standingIn(d.clearPath, skip) });
  }
  const floor = level.elevationMm;
  for (const part of elementsOfKind(model.elements, "part")) {
    if (!live(part) || levelOf(model.elements, part)?.id !== level.id) continue;
    for (const z of partClearances(model, part)) {
      if (!(z.topMm > floor + clearanceBand.bottomMm && z.bottomMm < floor + clearanceBand.topMm)) continue;
      const outline = convexHull2D(z.corners);
      if (outline.length < 3 || rings.reduce((s, r) => s + overlapMm2(r, outline), 0) <= TOUCH_MM2) continue;
      keepOut.push({
        id: `part-clearance:${part.id}:${z.id}`, source: "part_clearance", of: part.id, label: `${roomConstraintName(model, part.id)} ${z.name}`.trim(),
        outline, zMm: { bottom: z.bottomMm, top: z.topMm }, standing: standingIn(outline, new Set([part.id])),
      });
    }
  }

  return {
    spaceId: space.id, number: space.number, name: space.name, levelId: level.id,
    bandMm: { bottom: band.bottomMm, top: band.topMm }, approachMm,
    outlines: rings, areaMm2: Math.round(rings.reduce((s, r) => s + outlineAreaMm2(r), 0)),
    doors, windows, obstructions, keepOut,
    unread: [...unread].sort(),
    complete: unread.size === 0 && obstructions.every((o) => o.grade === "exact"),
  };
}
