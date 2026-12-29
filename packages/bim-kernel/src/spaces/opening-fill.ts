// SPDX-License-Identifier: Apache-2.0
import { hostLineOf, openingBore, openingSillMm, PLAIN_OPENING_TYPES } from "../hosting/rows";
import { hostVoidsOf } from "../hosting/voids";
import { joinLinesInBox } from "../joins/solve";
import { wallBaseAtMm, wallBodyProfile } from "../placement/wall-span";
import { elementsOfKind } from "../store";
import { elementLevel } from "../surfaces/faces";
import type { BimElement, ElementId, Opening, Vec2, Wall } from "../types";

/**
 * What stands in a plain opening of a wall (permitzip/mutinybim#304 surfaces).
 *
 * A storefront is a wall of its own. Set in a framed hole of another wall it has no host, so the hole on its own says
 * nothing about the glass in it. This reads the two together, in the elevation of the wall the hole is cut in: the
 * doors and windows of the storefront, then its glass, then whatever part of the hole is left with nothing in it. The
 * parts are rectangles that never overlap and never reach past the hole, so every reader counts each area once.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** The type a storefront's glass has as a sub-surface of the wall it is set in. */
export const CURTAIN_WALL_OPENING_TYPE = "curtain_wall";

/** A strip of the hole no wider than this between a storefront and its jamb, head or sill is the joint, not a gap to outdoors. */
const JOINT_MM = 50;
/** Nearly parallel in plan: the sine of about 2 degrees. */
const PARALLEL_SIN = 0.035;
const TOL_MM = 1;

/** One rectangle of a wall opening, in the elevation of the wall the opening is cut in. */
export interface OpeningPart {
  /** What fills it: a door or window of the storefront, the storefront itself, or the opening when nothing does. */
  readonly element: BimElement;
  readonly openingType: string;
  readonly role: "fill" | "open";
  /** The glass wall, on the parts that are its glass. */
  readonly glassWall?: Wall;
  /** Which rectangle of the same element this is, from 0: the glass around a door is several. */
  readonly part: number;
  /** Along the wall from its start, mm. */
  readonly a: number;
  readonly b: number;
  /** Above the wall's base at the opening, mm. */
  readonly sillMm: number;
  readonly heightMm: number;
}

export interface OpeningFills {
  /** The parts of each plain opening that has a storefront in it. An opening with none is absent. */
  readonly partsOf: ReadonlyMap<ElementId, readonly OpeningPart[]>;
  /** Each storefront that stands in an opening, and the wall that opening is cut in. */
  readonly wallAround: ReadonlyMap<ElementId, Wall>;
}

interface Rect {
  readonly a: number;
  readonly b: number;
  readonly lo: number;
  readonly hi: number;
}

function overlapOf(p: Rect, q: Rect): Rect | null {
  const r = { a: Math.max(p.a, q.a), b: Math.min(p.b, q.b), lo: Math.max(p.lo, q.lo), hi: Math.min(p.hi, q.hi) };
  return r.b - r.a > TOL_MM && r.hi - r.lo > TOL_MM ? r : null;
}

/** `free` less `taken`: the full-height strips beside it, then what is under and over it. */
function without(free: Rect, taken: Rect): Rect[] {
  return [
    { ...free, b: taken.a },
    { ...free, a: taken.b },
    { a: taken.a, b: taken.b, lo: free.lo, hi: taken.lo },
    { a: taken.a, b: taken.b, lo: taken.hi, hi: free.hi },
  ].filter((r) => r.b - r.a > TOL_MM && r.hi - r.lo > TOL_MM);
}

/** The box a wall fills between its ends, above its level. A sloped or stepped wall gives the part it fills all the way along, so its glass is never overstated. */
function wallHeights(wall: Wall): { readonly base: number; readonly top: number } {
  const profile = wallBodyProfile(wall);
  if (!profile) return { base: 0, top: wall.height };
  return { base: Math.max(...profile.map((p) => p.baseMm)), top: Math.min(...profile.map((p) => p.topMm)) };
}

function partsOfOpening(
  elements: Elements, host: Wall, opening: Opening, levels: readonly { readonly id: ElementId; readonly z: number }[],
  isGlass: (wall: Wall) => boolean, wallAround: Map<ElementId, Wall>, counts: Map<ElementId, number>,
): readonly OpeningPart[] | null {
  const line = hostLineOf(host, elements);
  const len = line ? Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y) : 0;
  if (!line || len < TOL_MM) return null;
  const u: Vec2 = { x: (line.end.x - line.start.x) / len, y: (line.end.y - line.start.y) / len };
  const along = (p: Vec2): number => (p.x - line.start.x) * u.x + (p.y - line.start.y) * u.y;
  const off = (p: Vec2): number => (p.x - line.start.x) * u.y - (p.y - line.start.y) * u.x;

  const hostZ = elementLevel(elements, host)?.elevationMm ?? 0;
  const baseZ = hostZ + wallBaseAtMm(host, opening.offset);
  const bore = openingBore(opening, elements);
  const halfWidth = bore?.radiusMm ?? opening.width / 2;
  const sill = bore ? bore.center.y - bore.radiusMm : openingSillMm(opening, elements);
  const hole: Rect = { a: opening.offset - halfWidth, b: opening.offset + halfWidth, lo: baseZ + sill, hi: baseZ + sill + (bore ? 2 * bore.radiusMm : opening.height) };
  // A pane touching only a corner of the bounding square does not stand in the bore.
  const inHole = (r: Rect): boolean => {
    if (!bore) return true;
    const x = bore.center.x;
    const z = baseZ + bore.center.y;
    return Math.hypot(Math.max(0, r.a - x, x - r.b), Math.max(0, r.lo - z, z - r.hi)) < bore.radiusMm;
  };
  const jambs = [hole.a, hole.b].map((s): Vec2 => ({ x: line.start.x + u.x * s, y: line.start.y + u.y * s }));
  const box = {
    minX: Math.min(...jambs.map((p) => p.x)) - line.widthMm, maxX: Math.max(...jambs.map((p) => p.x)) + line.widthMm,
    minY: Math.min(...jambs.map((p) => p.y)) - line.widthMm, maxY: Math.max(...jambs.map((p) => p.y)) + line.widthMm,
  };

  const near = new Set(levels.filter((l) => l.z < hole.hi).flatMap((l) => joinLinesInBox(elements, l.id, box)));
  let free: Rect[] = [hole];
  const parts: OpeningPart[] = [];
  const add = (element: BimElement, openingType: string, role: "fill" | "open", r: Rect, glassWall?: Wall): void => {
    const part = counts.get(element.id) ?? 0;
    counts.set(element.id, part + 1);
    parts.push({ element, openingType, role, part, a: r.a, b: r.b, sillMm: r.lo - baseZ, heightMm: r.hi - r.lo, ...(glassWall ? { glassWall } : {}) });
  };
  /** Take what is still free of `rect`, and say whether any was. */
  const take = (element: BimElement, openingType: string, role: "fill" | "open", rect: Rect, glassWall?: Wall): boolean => {
    let any = false;
    free = free.flatMap((f) => {
      const r = overlapOf(f, rect);
      if (!r || !inHole(r)) return [f];
      any = true;
      add(element, openingType, role, r, glassWall);
      return without(f, r);
    });
    return any;
  };

  for (const id of [...near].sort()) {
    const wall = elements[id];
    if (wall?.kind !== "wall" || wall.id === host.id) continue;
    const own = hostLineOf(wall, elements);
    if (!own) continue;
    const s0 = along(own.start);
    const s1 = along(own.end);
    const o0 = off(own.start);
    const o1 = off(own.end);
    const ownLen = Math.hypot(own.end.x - own.start.x, own.end.y - own.start.y);
    // In the hole: in line with the wall, and in or against its thickness.
    if (ownLen < TOL_MM || Math.abs(o1 - o0) > ownLen * PARALLEL_SIN) continue;
    if (Math.abs(o0 + o1) / 2 > (line.widthMm + own.widthMm) / 2 + TOL_MM) continue;
    const ownZ = elementLevel(elements, wall)?.elevationMm ?? 0;
    const { base, top } = wallHeights(wall);
    const glass: Rect = { a: Math.min(s0, s1), b: Math.max(s0, s1), lo: ownZ + base, hi: ownZ + top };
    if (!overlapOf(hole, glass) || !isGlass(wall)) continue;

    let stands = false;
    for (const v of hostVoidsOf(elements, wall.id)) {
      const el = elements[v.elementId];
      if (!el) continue;
      // A door is its own size, as it is on any wall: the hole cut for it can be larger.
      const [p0, p1] = el.kind === "opening" ? [el.offset - el.width / 2, el.offset + el.width / 2] : [Math.min(...v.profile.map((p) => p.x)), Math.max(...v.profile.map((p) => p.x))];
      const [y0, y1] = el.kind === "opening" ? [openingSillMm(el, elements), openingSillMm(el, elements) + el.height] : [Math.min(...v.profile.map((p) => p.y)), Math.max(...v.profile.map((p) => p.y))];
      const xs = [p0, p1].map((x) => s0 + ((s1 - s0) * x) / ownLen);
      const z = ownZ + wallBaseAtMm(wall, (p0 + p1) / 2);
      const cut = overlapOf(glass, { a: Math.min(...xs), b: Math.max(...xs), lo: z + y0, hi: z + y1 });
      const type = "openingType" in el && typeof el.openingType === "string" ? el.openingType : el.kind;
      if (cut) stands = take(el, type, v.role, cut) || stands;
    }
    stands = take(wall, CURTAIN_WALL_OPENING_TYPE, "fill", glass, wall) || stands;
    // One that runs on past the ends of the wall is a face of its own, and can bound the room. One that rises through
    // several floors stands in a hole on each: its own level's wall is the one around it.
    const known = wallAround.has(wall.id) && elementLevel(elements, wall)?.id !== elementLevel(elements, host)?.id;
    if (stands && !known && glass.a >= -own.widthMm && glass.b <= len + own.widthMm) wallAround.set(wall.id, host);
  }
  if (parts.length === 0) return null;
  for (const r of free) if (inHole(r) && Math.min(r.b - r.a, r.hi - r.lo) > JOINT_MM) add(opening, opening.openingType, "open", r);
  return parts;
}

/** Every plain opening with a storefront in it. One pass over the openings, each reading only the walls near it. */
export function openingFills(elements: Elements, isGlass: (wall: Wall) => boolean): OpeningFills {
  const partsOf = new Map<ElementId, readonly OpeningPart[]>();
  const wallAround = new Map<ElementId, Wall>();
  const plain = elementsOfKind(elements, "opening").filter((o) => PLAIN_OPENING_TYPES.includes(o.openingType) && o.width > 0 && o.height > 0);
  if (plain.length === 0) return { partsOf, wallAround };
  const levels = elementsOfKind(elements, "level").map((l) => ({ id: l.id, z: l.elevationMm }));
  // One wall can fill several holes. Number its rectangles across all holes in stable opening order
  // so analytical faces and exports never drop a second pane as a duplicate of the first.
  const counts = new Map<ElementId, number>();
  for (const opening of plain.sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0))) {
    const host = elements[opening.hostId];
    // A passage in a storefront is part of that storefront, read with it.
    if (host?.kind !== "wall" || isGlass(host)) continue;
    const parts = partsOfOpening(elements, host, opening, levels, isGlass, wallAround, counts);
    if (parts) partsOf.set(opening.id, parts);
  }
  return { partsOf, wallAround };
}
