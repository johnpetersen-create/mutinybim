// SPDX-License-Identifier: Apache-2.0
import { ceilingsAt } from "../ceilings/ceiling-index";
import { asCeiling, isOpenToStructure } from "../ceilings/read";
import { lineJoinsOf } from "../joins/solve";
import { organizationOf, phasesCoexist } from "../organization/model";
import { phasePairKey } from "../organization/standing";
import { segmentsTouch } from "../placement/area-holes";
import { inSlabOpening } from "../placement/slab-top";
import { sampleWallProfileMm } from "../placement/wall-span";
import { elementsOfKind } from "../store";
import { elementLevel, surfaceFaceRow } from "../surfaces/faces";
import { structureAboveAt, type StructureAbove } from "../surfaces/surfaces-at";
import type { BimElement, ElementId, Level, Slab, Vec2 } from "../types";
import { boundarySegmentsNear } from "./boundaries/boundary-index";
import { pointInside } from "./boundaries/face-walk";
import { roomAt } from "./boundaries/room-at";
import { boxOf, containsPoint } from "./space-geometry";
import { spaceAt } from "./space-index";

/**
 * What is over a slab that has no room drawn on it.
 *
 * No room there does not make it outdoors. A platform over the toilets in a
 * tall hall, or a deck under a gable roof, stands inside the building. Three
 * answers, from the roof overhead and the walls that run up to it:
 *
 * - `outside`: sky over any of it, or a roof with no walls closing in the air
 *   under it (a canopy, an open-sided shelter);
 * - `space`: closed in under a roof, and open to a room that runs up to that
 *   roof beside it. Both faces are in that room's air;
 * - `unroomed`: closed in under a roof, but no room is open to it (an attic).
 *   Nobody has said if that space is conditioned. Energy codes count the
 *   ceiling under an unconditioned attic as building envelope, so a caller
 *   must not read this as an interior floor.
 *
 * Roofs, walls, rooms and ceilings count only if they ever stand at the same
 * time as the slab: a roof demolished before it is built never covers it.
 */
export type SlabOverhead = { readonly kind: "outside" } | { readonly kind: "space"; readonly spaceId: ElementId } | { readonly kind: "unroomed" };

type Elements = Readonly<Record<string, BimElement>>;

/** A wall whose top stops within this of the roof closes against it: purlins and plates are seldom drawn. */
const CLOSES_MM = 305;
/** How far in from the slab's edges to look. */
const INSET_MM = 100;
/** Places across the enclosed region, each way, to look for a room that runs up to the roof. */
const REGION_STEPS = 16;
/** Covers over one place to try, lowest first: another deck, then the roof. */
const MAX_COVERS = 4;

const OUTSIDE: SlabOverhead = { kind: "outside" };
const UNROOMED: SlabOverhead = { kind: "unroomed" };

const isRoof = (el: BimElement): boolean => surfaceFaceRow(el.kind)?.role === "roof";

/** Places on a slab: near each edge's ends and middle, and one well inside. */
function placesOn(slab: Slab): Vec2[] {
  const out: Vec2[] = [];
  const add = (p: Vec2 | null) => {
    if (p && containsPoint(slab.outline, p) && !inSlabOpening(slab, p)) out.push(p);
  };
  add(pointInside(slab.outline));
  for (let i = 0; i < slab.outline.length; i++) {
    const a = slab.outline[i] as Vec2;
    const b = slab.outline[(i + 1) % slab.outline.length] as Vec2;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 2 * INSET_MM) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    for (const s of [INSET_MM, len / 2, len - INSET_MM]) {
      for (const side of [INSET_MM, -INSET_MM]) add({ x: a.x + ux * s - uy * side, y: a.y + uy * s + ux * side });
    }
  }
  return out;
}

interface Region {
  /** The place it was traced from. */
  readonly seed: Vec2;
  readonly outline: readonly Vec2[];
  readonly answer: SlabOverhead;
}

const sameOutline = (a: readonly Vec2[], b: readonly Vec2[]): boolean => a.length === b.length && a.every((p, i) => p.x === b[i]?.x && p.y === b[i]?.y);

/** One roof (all roofs together, or one slab standing in for a roof) seen from one height, and the walls that close against it. */
class Cover {
  private readonly closes = new Map<string, boolean>();
  readonly regions: Region[] = [];

  constructor(
    private readonly elements: Elements,
    /** The slab over the place, or null for the model's roofs. */
    private readonly slabId: ElementId | null,
    private readonly fromMm: number,
    readonly coexists: (el: BimElement) => boolean,
  ) {}

  /** Its underside over a place. A slab's plane carries on past its edge, for a wall just outside it. */
  undersideAt(p: Vec2): number | null {
    if (this.slabId === null) return structureAboveAt({ elements: this.elements }, p, this.fromMm, (el) => isRoof(el) && this.coexists(el))?.elevationMm ?? null;
    const el = this.elements[this.slabId];
    return el ? (surfaceFaceRow(el.kind)?.faceAt(el, this.elements, p)?.underside ?? null) : null;
  }

  is(found: StructureAbove): boolean {
    return this.slabId === null ? found.role === "roof" : found.element.id === this.slabId;
  }

  /** The wall runs up to this cover, so air over the slab can't pass it. A separation line stops none. */
  readonly closedBy = (id: ElementId): boolean => {
    let closes = this.closes.get(id);
    if (closes === undefined) {
      closes = this.reads(id);
      this.closes.set(id, closes);
    }
    return closes;
  };

  private reads(id: ElementId): boolean {
    const wall = this.elements[id];
    if (!wall || wall.kind === "space_separator" || !this.coexists(wall)) return false;
    // An add-on's bounding element states no height: take it as full height.
    if (wall.kind !== "wall") return true;
    const level = elementLevel(this.elements, wall);
    const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
    if (!level || length === 0) return false;
    // Reaching it anywhere counts: a flat-topped gable end meets a sloped roof only at its eaves.
    return [0, 0.25, 0.5, 0.75, 1].some((t) => {
      const p = { x: wall.start.x + (wall.end.x - wall.start.x) * t, y: wall.start.y + (wall.end.y - wall.start.y) * t };
      const top = level.elevationMm + sampleWallProfileMm(wall, length * t, 0).topMm;
      const underside = this.undersideAt(p);
      return top > this.fromMm && (underside === null || top >= underside - CLOSES_MM);
    });
  }
}

/** Reads what is over slabs of one model revision. Make one per read of the model: it keeps the regions it has traced. */
export class OverheadReader {
  private readonly covers = new Map<string, Cover>();
  private levels: readonly Level[] | null = null;

  constructor(private readonly elements: Elements) {}

  over(slab: Slab): SlabOverhead {
    const row = surfaceFaceRow(slab.kind);
    const org = organizationOf({ elements: this.elements, connections: [] });
    const coexists = (el: BimElement) => phasesCoexist(org, slab, el);
    let answer: SlabOverhead | null = null;
    for (const p of placesOn(slab)) {
      const face = row?.faceAt(slab, this.elements, p);
      if (!face) return OUTSIDE;
      const at = this.overPlace(slab, p, face.top, coexists);
      if (at?.kind === "outside") return OUTSIDE;
      // Part of it under an attic: the slab is still that attic's floor.
      if (at && (!answer || at.kind === "unroomed")) answer = at;
    }
    return answer ?? OUTSIDE;
  }

  /** Null for a place inside a wall that runs up past the slab: the slab bears there. */
  private overPlace(slab: Slab, p: Vec2, topMm: number, coexists: (el: BimElement) => boolean): SlabOverhead | null {
    let answer: SlabOverhead = OUTSIDE;
    let from = topMm;
    for (let i = 0; i < MAX_COVERS; i++) {
      const found = structureAboveAt({ elements: this.elements }, p, from, (el) => el.id !== slab.id && coexists(el));
      if (!found) return answer;
      const cover = this.cover(found, topMm, slab, coexists);
      const under = this.under(cover, p, found.elevationMm);
      if (under === null || under.kind === "space") return under;
      if (under.kind === "unroomed") answer = under;
      const top = surfaceFaceRow(found.element.kind)?.faceAt(found.element, this.elements, p)?.top;
      if (top === undefined) return answer;
      from = Math.max(top, found.elevationMm + 1);
    }
    return answer;
  }

  private cover(found: StructureAbove, topMm: number, slab: Slab, coexists: (el: BimElement) => boolean): Cover {
    const slabId = found.role === "roof" ? null : found.element.id;
    // Two decks at the same height can have different roofs and enclosing walls.
    const key = `${slabId ?? ""}|${Math.round(topMm)}|${phasePairKey(slab)}`;
    let cover = this.covers.get(key);
    if (!cover) {
      cover = new Cover(this.elements, slabId, topMm, coexists);
      this.covers.set(key, cover);
    }
    return cover;
  }

  /** The region the walls close around a place, up to a cover, and what shares its air. */
  private under(cover: Cover, p: Vec2, coverMm: number): SlabOverhead | null {
    // The walls that carry the roof can stand on any storey under it: the nearest first.
    const levels = this.levelsBelow(coverMm);
    const same = cover.regions.find((r) => containsPoint(r.outline, p) && this.inTheOpen(cover, levels, r, p));
    for (const level of levels) {
      const near = boundarySegmentsNear(this.elements, level.id, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y });
      for (const id of new Set(near.map((s) => s.elementId))) {
        const body = lineJoinsOf(this.elements, id)?.outline;
        if (body && body.length >= 3 && containsPoint(body, p) && cover.closedBy(id)) return null;
      }
      if (same) continue;
      const region = roomAt(this.elements, level.id, p, undefined, cover.closedBy);
      if (!region.ok) continue;
      const known = cover.regions.find((r) => sameOutline(r.outline, region.outline));
      if (known) return known.answer;
      const answer = this.openRoom(cover, level.id, region.outline) ?? UNROOMED;
      cover.regions.push({ seed: p, outline: region.outline, answer });
      return answer;
    }
    return same ? same.answer : OUTSIDE;
  }

  /** Nothing that closes stands between a place and the one the region was traced from, so they share its air. */
  private inTheOpen(cover: Cover, levels: readonly Level[], region: Region, p: Vec2): boolean {
    const q = region.seed;
    const box = { minX: Math.min(p.x, q.x), minY: Math.min(p.y, q.y), maxX: Math.max(p.x, q.x), maxY: Math.max(p.y, q.y) };
    return levels.every((level) => boundarySegmentsNear(this.elements, level.id, box).every((s) => !cover.closedBy(s.elementId) || !segmentsTouch(p, q, s.start, s.end)));
  }

  /** A room in the region with nothing between its floor and the cover. */
  private openRoom(cover: Cover, levelId: ElementId, region: readonly Vec2[]): SlabOverhead | null {
    const eave = Math.min(...region.map((p) => cover.undersideAt(p) ?? Infinity));
    const box = boxOf(region);
    for (let i = 0; i < REGION_STEPS; i++) {
      for (let j = 0; j < REGION_STEPS; j++) {
        const p = { x: box.minX + ((i + 0.5) / REGION_STEPS) * (box.maxX - box.minX), y: box.minY + ((j + 0.5) / REGION_STEPS) * (box.maxY - box.minY) };
        if (!containsPoint(region, p)) continue;
        const underside = cover.undersideAt(p);
        if (underside === null) continue;
        const room = this.roomUnder(cover, p, underside);
        if (!room || !this.runsUpTo(cover, room, p, underside, eave)) continue;
        // A shaft walled up to the roof inside the region has its own air.
        const own = roomAt(this.elements, levelId, p, undefined, cover.closedBy);
        if (own.ok && sameOutline(own.outline, region)) return { kind: "space", spaceId: room.spaceId };
      }
    }
    return null;
  }

  private roomUnder(cover: Cover, p: Vec2, underMm: number): { readonly spaceId: ElementId; readonly level: Level; readonly statedMm: number | undefined } | null {
    for (const level of this.levelsBelow(underMm)) {
      // Filtered before the smallest is chosen, so a demolished room can't hide the one that replaces it.
      const space = spaceAt(this.elements, level.id, p, cover.coexists);
      if (space) return { spaceId: space.id, level, statedMm: space.ceilingHeightMm };
    }
    return null;
  }

  private runsUpTo(cover: Cover, room: { readonly level: Level; readonly statedMm: number | undefined }, p: Vec2, underside: number, eave: number): boolean {
    const floor = room.level.elevationMm;
    const first = structureAboveAt({ elements: this.elements }, p, floor, cover.coexists);
    if (!first || !cover.is(first)) return false;
    const ceiling = ceilingsAt(this.elements, room.level.id, p).find((c) => {
      const el = this.elements[c.ceilingId];
      return el !== undefined && cover.coexists(el);
    }) ?? null;
    const drawn = asCeiling(ceiling ? this.elements[ceiling.ceilingId] : undefined);
    if (ceiling && drawn && !isOpenToStructure(drawn) && floor + ceiling.heightMm < underside - CLOSES_MM) return false;
    // A room open to a sloped roof often states the height at its eave.
    return ceiling !== null || room.statedMm === undefined || !(room.statedMm > 0) || floor + room.statedMm >= Math.min(eave, underside) - CLOSES_MM;
  }

  private levelsBelow(mm: number): readonly Level[] {
    this.levels ??= elementsOfKind(this.elements, "level").sort((a, b) => b.elevationMm - a.elevationMm || (a.id < b.id ? -1 : 1));
    return this.levels.filter((l) => l.elevationMm < mm);
  }
}
