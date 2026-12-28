// SPDX-License-Identifier: Apache-2.0
import { activeClassRegistry, elementClass, isAnalyticalStandIn } from "@permitzip/bim-kernel";
import type { BimElement } from "@permitzip/bim-kernel/types";
import { aabbOfPoints, aabbOverlap, growAabb, partApproximation, piecesBetween, piecesTouch, type BodyRecord, type Convex, type MemberFrame, type RuleContext } from "@permitzip/bim-pack/runtime";
import { ANCHOR_ASSEMBLY_CLASS } from "./anchorage";
import { FRAMING_PART_CLASS_ID } from "./catalog";
import { extendChain, type SupportChain } from "./support-chain";

/**
 * Following a steel beam's end through the framing parts it meets: a clip to the next member, a gusset or a frame's web
 * to the ground.
 *
 * Everything on the way must stand at the same time and belong to one structure, not just each two that touch: a
 * rafter taken down before the post under it goes up carries nothing. A `SupportChain` holds that along each path.
 *
 * Only contact counts, measured between the solids at each step, so small gaps never add up. What isn't known to touch
 * isn't followed: a part drawn from boxes round its features or a mesh, or a wall, whose solid also holds the framing it encloses. Contact says nothing about bolts, welds, strength
 * or restraint.
 */

/** Two solids this close touch, mm. Coordinates saved to the millimetre need some room; the thinnest cold-formed sheet (about 1.4 mm) must not fit in it. */
const PART_CONTACT_MM = 1;
/** A part no longer than this on any side joins the members it touches, mm. A longer one (a rafter, a bridging line) must itself stand on something. */
const CLIP_LONGEST_MM = 24 * 25.4;
/** A part at least this tall whose foot is on its own level stands there as a column does, mm. No clip or splice plate is. */
const POST_SHORTEST_MM = 4 * 12 * 25.4;

/** Rounding in a stored coordinate, mm: a foot exactly at the seat gap still counts. */
const ROUNDING_MM = 0.05;

const GROUND_CLASSES = new Set(["struct.footing", "struct.pedestal", ANCHOR_ASSEMBLY_CLASS]);

/** A clip, a gusset, or a piece of a supplier's frame that somebody classed as framing. */
function isFramingPart(ctx: RuleContext, id: string): boolean {
  const el = ctx.model.elements[id];
  return el?.kind === "part" && elementClass(ctx.model.elements, el) === FRAMING_PART_CLASS_ID;
}

/** A framing part's own solid, or null when only an outline round it is known. */
function solidOf(ctx: RuleContext, id: string): BodyRecord | null {
  const body = ctx.body(id);
  return body && partApproximation(body.pieces()) === undefined ? body : null;
}

const layersMeet = (a: BodyRecord, b: BodyRecord) => a.layer === null || b.layer === null || a.layer === b.layer;

export interface EndMember {
  readonly id: string;
  readonly frame: MemberFrame;
  readonly pieces: readonly Convex[];
}

/** The last `zoneMm` of a member, as its real section. */
export const endPieces = (m: Pick<EndMember, "frame" | "pieces">, end: "start" | "end", zoneMm: number) => {
  const [lo, hi] = m.frame.ranges[0];
  const zone = Math.min(zoneMm, (hi - lo) / 2);
  return piecesBetween(m.frame, 0, m.pieces, end === "start" ? [lo, lo + zone] : [hi - zone, hi]);
};

export interface PartSupportQuery {
  readonly beam: EndMember;
  readonly end: "start" | "end";
  /** How much of a member's length counts as its end, mm. */
  readonly endZoneMm: number;
  /** A framing part this far above its footing or slab still stands on it (grout, a leveling nut), mm. */
  readonly seatGapMm: number;
  /** The framing parts near the beam. */
  readonly parts: readonly BodyRecord[];
  /** Another member's solid, when it is a kind that can support this beam; null for a wall or a slab. */
  readonly member: (id: string) => (EndMember & { readonly kind: "beam" | "column" }) | null;
  /** Whether a beam's end is said to be free: the tip of a cantilever can carry what is clipped to it. */
  readonly freeTip: (id: string, end: "start" | "end") => boolean;
}

/** What a beam's end meets through a framing part: the next member, a column that touching parts lead to, or the part itself where they lead only to the ground. */
export interface PartSupport {
  readonly partId: string;
  readonly supportId: string;
}

/**
 * Every support this end reaches through a part it touches. What that part itself joins comes first, then the columns
 * that touching parts lead to, then a frame that stands on the ground; each by name, so the order things were added in
 * never matters. Empty when the parts it touches hold on to nothing else.
 */
export function supportsThroughParts(ctx: RuleContext, q: PartSupportQuery): readonly PartSupport[] {
  const own = q.parts.length ? extendChain(ctx.model, q.beam.id) : null;
  if (!own) return [];
  const mine = endPieces(q.beam, q.end, q.endZoneMm);
  const reach = growAabb(aabbOfPoints(mine.flatMap((p) => p.points)), PART_CONTACT_MM);
  const joined: PartSupport[] = [], led: PartSupport[] = [], grounded: PartSupport[] = [];
  for (const near of q.parts) {
    const partId = near.elementId;
    if (!partId || !aabbOverlap(reach, near.box) || !isFramingPart(ctx, partId)) continue;
    const chain = extendChain(ctx.model, partId, own);
    const part = chain && solidOf(ctx, partId);
    if (!part || !piecesTouch(mine, part.pieces(), PART_CONTACT_MM)) continue;
    joined.push(...heldBy(ctx, q, chain, part).map((supportId) => ({ partId, supportId })));
    const { columns, ground } = standingOn(ctx, q.seatGapMm, partId, chain);
    led.push(...columns.map((supportId) => ({ partId, supportId })));
    if (ground) grounded.push({ partId, supportId: partId });
  }
  const byName = (a: PartSupport, b: PartSupport) => compare(a.supportId, b.supportId) || compare(a.partId, b.partId);
  return [joined, led, grounded].flatMap((some) => some.sort(byName));
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The members a clip joins the beam to: a column, or a beam it touches away from that beam's own ends. Two ends on one loose clip hold nothing up. */
function heldBy(ctx: RuleContext, q: PartSupportQuery, chain: SupportChain, part: BodyRecord): string[] {
  const { min, max } = part.box;
  if (Math.max(max.x - min.x, max.y - min.y, max.z - min.z) > CLIP_LONGEST_MM) return [];
  const held = new Set<string>();
  for (const near of ctx.obstaclesNear(growAabb(part.box, PART_CONTACT_MM))) {
    const id = near.elementId;
    if (!id || id === q.beam.id || held.has(id) || !layersMeet(part, near)) continue;
    const m = q.member(id);
    if (!m || !extendChain(ctx.model, id, chain) || !piecesTouch(part.pieces(), m.pieces, PART_CONTACT_MM)) continue;
    const atEnd = m.kind === "beam" && (["start", "end"] as const).some((end) => !q.freeTip(id, end) && piecesTouch(part.pieces(), endPieces(m, end, q.endZoneMm), PART_CONTACT_MM));
    if (!atEnd) held.add(id);
  }
  return [...held].sort(compare);
}

/** What a group of touching parts stands on: the native columns it touches, by name, and whether any of it is on the ground. */
interface Standing {
  readonly columns: readonly string[];
  readonly ground: boolean;
}

/**
 * What a part's frame stands on. From part to touching part, all of it standing together with `chain`: every native
 * column that one of them touches, and whether one is on a footing or a floor, or rises from its own level as a post.
 * The whole group is read, and its answer is kept for each part with what its path so far allows, so a group is walked
 * once per check run where phases and structures don't differ.
 */
function standingOn(ctx: RuleContext, seatGapMm: number, partId: string, chain: SupportChain): Standing {
  const known = ctx.once(`struct.standing_parts:${seatGapMm}`, () => new Map<string, Standing>());
  const keyOf = (id: string, at: SupportChain) => `${id}\n${at.key}`;
  const start = keyOf(partId, chain);
  const answer = known.get(start);
  if (answer) return answer;
  const seen = new Map([[start, chain]]);
  const queue = [{ id: partId, chain }];
  const columns = new Set<string>();
  let ground = false;
  for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
    const { id, chain: path } = at;
    const part = solidOf(ctx, id);
    if (!part) continue;
    ground ||= onItsLevel(ctx, id, part, seatGapMm);
    for (const near of ctx.obstaclesNear(growAabb(part.box, Math.max(PART_CONTACT_MM, seatGapMm)))) {
      const other = near.elementId;
      if (!other || columns.has(other) || !layersMeet(part, near)) continue;
      const el = ctx.model.elements[other];
      const framing = isFramingPart(ctx, other);
      if (!framing && (ground && el?.kind !== "column")) continue;
      const next = extendChain(ctx.model, other, path);
      if (!next) continue;
      if (framing) {
        const key = keyOf(other, next);
        const body = seen.has(key) ? null : solidOf(ctx, other);
        if (!body || !piecesTouch(part.pieces(), body.pieces(), PART_CONTACT_MM)) continue;
        seen.set(key, next);
        const kept = known.get(key);
        if (!kept) queue.push({ id: other, chain: next });
        for (const column of kept?.columns ?? []) columns.add(column);
        ground ||= kept?.ground ?? false;
      } else if (carriesFrame(ctx, el, part, near, seatGapMm)) {
        if (el?.kind === "column") columns.add(other);
        else ground = true;
      }
    }
  }
  const standing: Standing = { columns: [...columns].sort(compare), ground };
  // Parts reached with nothing more to allow for have the same answer, since touching runs both ways. One reached
  // through a phase may lead to less, so it keeps its own, unless there is nothing to lead to at all.
  for (const [key, path] of seen) if (path.key === chain.key || (!ground && columns.size === 0)) known.set(key, standing);
  return standing;
}

/** What a frame stands on: a native column it touches, or a footing, pedestal, base plate or floor under its foot. */
function carriesFrame(ctx: RuleContext, el: BimElement | undefined, part: BodyRecord, body: BodyRecord, seatGapMm: number): boolean {
  if (!el || isAnalyticalStandIn(el)) return false;
  if (el.kind === "column") return piecesTouch(part.pieces(), body.pieces(), PART_CONTACT_MM);
  if (el.kind === "slab") return part.box.min.z >= body.box.max.z - seatGapMm - ROUNDING_MM && piecesTouch(part.pieces(), body.pieces(), seatGapMm + ROUNDING_MM);
  if (el.kind !== "component") return false;
  const cls = elementClass(ctx.model.elements, el);
  return cls !== null && activeClassRegistry().ancestors(cls).some((id) => GROUND_CLASSES.has(id)) && piecesTouch(part.pieces(), body.pieces(), seatGapMm + ROUNDING_MM);
}

/** A tall part whose foot is on its own level, as a native column stands with nothing drawn under it. */
function onItsLevel(ctx: RuleContext, id: string, part: BodyRecord, seatGapMm: number): boolean {
  const el = ctx.model.elements[id];
  const level = el?.kind === "part" ? ctx.model.elements[el.levelId] : undefined;
  const { min, max } = part.box;
  return level?.kind === "level" && max.z - min.z >= POST_SHORTEST_MM && Math.abs(min.z - level.elevationMm) <= seatGapMm + ROUNDING_MM;
}
