import { clipPolygonToConvex } from "../drawing/polygon-clip";
import { cross, dot, sub, unit } from "../geometry";
import { lineNameOf, openingNameOf } from "../joins/hosted-openings";
import { hasCuts } from "../joins/keep-recesses";
import { lineMeetingsOf } from "../joins/solve";
import { wallBaseAtMm, wallBodyProfile, wallProfileCoversBand, wallProfileStretch, wallSpan } from "../placement/wall-span";
import { hostedIds } from "../qto/hosted";
import { elementsOfKind } from "../store";
import type { BimElement, ElementId, ModelState, Opening, Wall, WallBodyPoint, WallRecess } from "../types";
import { intersectsWallProfile, recessProfile, storedCuts, WALL_CUTS_MAX, wallCutsOf, type CutRecess, type UnfitCut, type WallCutsRead } from "./wall-cuts";
import { hostVoidsOf } from "./voids";

/** What is wrong with a wall's recesses, for the model check, and what an edit did to them, for its answer. */

type Elements = Readonly<Record<string, BimElement>>;

/** Less than this in either direction is rounding, mm. */
const TOUCHING_MM = 0.1;
/** An overlap no wider than this is rounding: a dragged wall's doors go to the whole millimetre and its recesses don't, mm. */
const DOOR_ROUNDING_MM = 1;
/** A strip of a recess past a step in the wall's height that is no wider than this is rounding, mm. */
const PAST_STEP_MM = 1;
/** An overlap that grew by less is the same one, worked out again, mm2. */
const SAME_AREA_MM2 = 1e-3;
/** Most recesses an answer names one by one: a type edit can reach hundreds of walls. */
const NAMED_MAX = 5;

const WHY: Readonly<Record<UnfitCut["reason"], string>> = {
  unreadable: "it can't be read",
  framed: "the wall is a curtain or glazed wall",
  unknown_kind: "this version doesn't know that kind of cut",
  not_straight: "the wall is curved",
  too_many: `a wall takes at most ${WALL_CUTS_MAX} cuts`,
  too_small: "it is too small or too shallow",
  outside_wall: "it is past the edge of the wall",
  no_wall_left: "it would leave almost no wall behind it",
};

/** Whether the wall ends before the recess does: only part of what is stored is cut. */
export function cutOff(wall: Wall, r: CutRecess): boolean {
  const stored = storedCuts(wall).find((c): c is WallRecess => c.id === r.id && c.kind === "recess");
  if (!stored) return false;
  if (r.a - (stored.fromMm ?? r.a) > TOUCHING_MM || (stored.toMm ?? r.b) - r.b > TOUCHING_MM || stored.topMm - stored.bottomMm - (r.hi - r.lo) > TOUCHING_MM) return true;
  return wallBodyProfile(wall) !== null && !wallProfileCoversBand(wallBesideRecess(wall, r.a, r.b), r.footMm + r.lo, r.footMm + r.hi);
}

/** The wall's base and top along a recess. One that stops a hair past a step in the wall's height is beside it. */
export function wallBesideRecess(wall: Wall, a: number, b: number): readonly WallBodyPoint[] {
  const corners = wallBodyProfile(wall) ?? [];
  const past = (from: number, to: number): boolean => from < to && to - from <= PAST_STEP_MM;
  const from = corners.find((p) => past(a, p.atMm))?.atMm ?? a, to = corners.find((p) => past(p.atMm, b))?.atMm ?? b;
  return wallProfileStretch(wall, from, to, wall.height);
}

interface RecessOverlap {
  readonly ids: readonly [string, string];
  readonly areaMm2: number;
}

/** Each same-face pair once, comparing absolute heights even on a sloping foot. */
function overlappingRecesses(wall: Wall, { recesses }: WallCutsRead): ReadonlyMap<string, RecessOverlap> {
  const pairs = new Map<string, RecessOverlap>();
  for (const [i, first] of recesses.entries()) {
    for (let j = i + 1; j < recesses.length; j++) {
      const second = recesses[j];
      if (!second || first.side !== second.side) continue;
      const a = Math.max(first.a, second.a), b = Math.min(first.b, second.b);
      const lo = Math.max(first.footMm + first.lo, second.footMm + second.lo);
      const hi = Math.min(first.footMm + first.hi, second.footMm + second.hi);
      if (b - a <= TOUCHING_MM || hi - lo <= TOUCHING_MM || !intersectsWallProfile(wall, a, b, lo, hi)) continue;
      const ids: readonly [string, string] = first.id < second.id ? [first.id, second.id] : [second.id, first.id];
      pairs.set(JSON.stringify(ids), { ids, areaMm2: (b - a) * (hi - lo) });
    }
  }
  return pairs;
}

interface OpeningOverlap {
  readonly recess: CutRecess;
  readonly openingId: ElementId;
  readonly areaMm2: number;
}

/**
 * Whether a recess takes an opening's hole in whole: past both its jambs and its head, and down to its foot. The wall
 * behind the recess then goes all round the opening and holds it, so the two aren't in each other's way. One that
 * crosses a jamb, a head or a sill leaves the opening half in thick wall and half in thin, and is.
 */
function takesInWhole(recess: CutRecess, hole: readonly { readonly x: number; readonly y: number }[]): boolean {
  return hole.every((p) => p.x >= recess.a - TOUCHING_MM && p.x <= recess.b + TOUCHING_MM && p.y >= recess.lo - TOUCHING_MM && p.y <= recess.hi + TOUCHING_MM);
}

/** The doors, windows and openings that stand whole inside one recess (`takesInWhole`), in id order. */
export function openingsInRecess(elements: Elements, wall: Wall, recess: CutRecess): readonly Opening[] {
  return hostVoidsOf(elements, wall.id).flatMap((hole) => {
    const el = elements[hole.elementId];
    if (el?.kind !== "opening") return [];
    const footMm = wallBaseAtMm(wall, el.offset);
    return takesInWhole(recess, hole.profile.map((p) => ({ x: p.x, y: p.y + footMm - recess.footMm }))) ? [el] : [];
  });
}

/** The openings whose hole runs into one of the wall's recesses by more than rounding, and by how much of its face. One a recess takes in whole isn't in its way. */
function openingOverlaps(elements: Elements, wall: Wall, { recesses }: WallCutsRead): ReadonlyMap<string, OpeningOverlap> {
  const out = new Map<string, OpeningOverlap>();
  if (recesses.length === 0) return out;
  for (const hole of hostVoidsOf(elements, wall.id)) {
    const el = elements[hole.elementId];
    // Both are measured up from the wall's foot, each at its own place along it.
    const footMm = wallBaseAtMm(wall, el?.kind === "opening" ? el.offset : 0);
    for (const recess of recesses) {
      const profile = hole.profile.map((p) => ({ x: p.x, y: p.y + footMm - recess.footMm }));
      if (takesInWhole(recess, profile)) continue;
      const shared = clipPolygonToConvex(profile, recessProfile(recess));
      const size = (axis: "x" | "y"): number => Math.max(...shared.map((p) => p[axis])) - Math.min(...shared.map((p) => p[axis]));
      if (shared.length < 3) continue;
      const [x, y] = [size("x"), size("y")];
      if (Math.min(x, y) <= DOOR_ROUNDING_MM) continue;
      const doubled = shared.reduce((sum, p, i) => sum + cross(p, shared[(i + 1) % shared.length] ?? p), 0);
      out.set(`${recess.id}\u0000${hole.elementId}`, { recess, openingId: hole.elementId, areaMm2: Math.abs(doubled) / 2 });
    }
  }
  return out;
}

/** Walls that stop on the wall's face where a recess is open: the end stands clear of the back of the recess. */
export function wallsMeetingRecess(elements: Elements, wall: Wall): ReadonlyArray<{ readonly recess: CutRecess; readonly wallId: ElementId; readonly areaMm2: number }> {
  const { recesses } = wallCutsOf(elements, wall);
  if (recesses.length === 0) return [];
  const along = unit(sub(wall.end, wall.start));
  return (lineMeetingsOf(elements, wall.id)?.onFace ?? []).flatMap(({ otherId, otherEnd }) => {
    const other = elements[otherId];
    if (other?.kind !== "wall") return [];
    const at = other[otherEnd];
    const away = unit(sub(other[otherEnd === "start" ? "end" : "start"], at));
    const lean = cross(along, away);
    if (Math.abs(lean) < 1e-6) return [];
    const side = lean > 0 ? 1 : -1;
    // Where its two sides reach this face.
    const middle = dot(sub(at, wall.start), along) + (dot(along, away) / Math.abs(lean)) * (wall.thickness / 2 - side * cross(along, sub(at, wall.start)));
    const half = other.thickness / 2 / Math.abs(lean);
    const span = wallSpan(other, at);
    return recesses.flatMap((recess) => {
      const wide = Math.min(recess.b, middle + half) - Math.max(recess.a, middle - half);
      const high = Math.min(recess.footMm + recess.hi, span.top) - Math.max(recess.footMm + recess.lo, span.base);
      return recess.side === side && wide > TOUCHING_MM && high > TOUCHING_MM ? [{ recess, wallId: otherId, areaMm2: wide * high }] : [];
    });
  });
}

export interface RecessProblem {
  /** Null for a cut that can't be read. */
  readonly cutId: string | null;
  readonly problem: "not_cut" | "cut_off" | "opening" | "wall" | "recess";
  /** A second cut is local to this wall, not another element in the model. */
  readonly otherCutId?: string;
  /** Follows "Recess <id>". */
  readonly words: string;
  /** The opening or wall in its way. */
  readonly otherId?: ElementId;
}

/** Everything about a wall's recesses a person should know: empty when each is cut whole and clear of the rest. */
export function recessProblems(elements: Elements, wall: Wall): readonly RecessProblem[] {
  const read = wallCutsOf(elements, wall);
  return [
    ...read.unfit.map((u): RecessProblem => ({ cutId: u.id, problem: "not_cut", words: `isn't cut, because ${WHY[u.reason]}` })),
    ...read.recesses.filter((r) => cutOff(wall, r)).map((r): RecessProblem => ({ cutId: r.id, problem: "cut_off", words: "runs past the edge of the wall, so only part of it is cut" })),
    ...[...overlappingRecesses(wall, read).values()].map(({ ids: [cutId, otherCutId] }): RecessProblem => ({
      cutId, otherCutId, problem: "recess", words: `overlaps recess ${otherCutId} on the same face`,
    })),
    ...[...openingOverlaps(elements, wall, read).values()].map(({ recess, openingId }): RecessProblem => {
      const o = elements[openingId];
      return { cutId: recess.id, problem: "opening", otherId: openingId, words: `overlaps ${o?.kind === "opening" ? openingNameOf(o) : openingId}` };
    }),
    ...wallsMeetingRecess(elements, wall).map(({ recess, wallId }): RecessProblem => ({ cutId: recess.id, problem: "wall", otherId: wallId, words: `is where Wall ${wallId} meets this wall, so there is a gap between them` })),
  ];
}

/**
 * Whether an edit changed the wall itself, beyond what comes along with an edit to one of its doors. Any edit may bring
 * an older record up to date, and a wall that follows a floor or roof has its height and shape worked out again.
 */
function wallEdited(before: BimElement | undefined, after: Wall): boolean {
  if (before === after) return false;
  if (before?.kind !== "wall") return true;
  const shape = (w: Wall): string => JSON.stringify([w.start.x, w.start.y, w.end.x, w.end.y, w.thickness, w.cuts]);
  return shape(before) !== shape(after);
}

const overlapWords = (wall: Wall, cutId: string, opening: Opening): string =>
  `Recess ${cutId} in ${lineNameOf(wall)} and ${openingNameOf(opening)} would overlap; keep them clear of each other, or move or resize one of them first`;

/**
 * Why setting one recess is refused for what is in its way: another recess, an opening or a wall it would newly meet, or
 * meet more of. Null when it lands: one that is in the way already may still be made smaller, step by step.
 */
export function recessInTheWay(elements: Elements, was: Wall, now: Wall, cutId: string): { readonly message: string; readonly elementIds: readonly ElementId[] } | null {
  const after: Elements = { ...elements, [now.id]: now };
  const [readWas, readNow] = [wallCutsOf(elements, was), wallCutsOf(after, now)];
  const grew = (areaMm2: number, before: number | undefined): boolean => areaMm2 > (before ?? 0) + SAME_AREA_MM2;
  const pairs = overlappingRecesses(was, readWas);
  for (const [key, { ids, areaMm2 }] of overlappingRecesses(now, readNow)) {
    if (!ids.includes(cutId) || !grew(areaMm2, pairs.get(key)?.areaMm2)) continue;
    const other = ids[0] === cutId ? ids[1] : ids[0];
    return { message: `Recess ${cutId} in ${lineNameOf(now)} and recess ${other} would overlap on the same face; keep them clear of each other, or move or resize one of them first`, elementIds: [now.id] };
  }
  const covered = openingOverlaps(elements, was, readWas);
  for (const [key, { recess, openingId, areaMm2 }] of openingOverlaps(after, now, readNow)) {
    const opening = elements[openingId];
    if (recess.id !== cutId || opening?.kind !== "opening" || !grew(areaMm2, covered.get(key)?.areaMm2)) continue;
    return { message: overlapWords(now, cutId, opening), elementIds: [now.id, openingId] };
  }
  const met = wallsMeetingRecess(elements, was);
  for (const { recess, wallId, areaMm2 } of wallsMeetingRecess(after, now)) {
    if (recess.id !== cutId || !grew(areaMm2, met.find((m) => m.recess.id === cutId && m.wallId === wallId)?.areaMm2)) continue;
    return { message: `Recess ${cutId} in ${lineNameOf(now)} would leave a gap where Wall ${wallId} meets it; move the recess clear of that wall`, elementIds: [now.id, wallId] };
  }
  return null;
}

/**
 * Why a command is refused for putting an opening over a recess, or making such an overlap larger. Null when it lands.
 *
 * Decided from the records themselves: the opening's own changed, and its wall's line, thickness and cuts didn't. An edit to the wall lands, with
 * the doors it carries, and so does one to a type, which can reach hundreds of walls. Those are told in `recessNotes`.
 */
export function openingOverRecess(before: ModelState, after: ModelState, changedIds: readonly ElementId[]): { readonly message: string; readonly elementIds: readonly ElementId[] } | null {
  for (const id of changedIds) {
    const opening = after.elements[id];
    if (opening?.kind !== "opening") continue;
    const wall = after.elements[opening.hostId];
    // Not the list of changed ids: moving a door lists its wall too.
    if (!hasCuts(wall) || before.elements[id] === opening || wallEdited(before.elements[wall.id], wall)) continue;
    const read = wallCutsOf(after.elements, wall);
    const earlier = openingOverlaps(before.elements, wall, read);
    for (const [key, { recess, openingId, areaMm2 }] of openingOverlaps(after.elements, wall, read)) {
      if (openingId !== id || areaMm2 <= (earlier.get(key)?.areaMm2 ?? 0) + SAME_AREA_MM2) continue;
      return { message: overlapWords(wall, recess.id, opening), elementIds: [wall.id, id] };
    }
  }
  return null;
}

/** The walls with cuts that an edit can have changed. Reads the changed records; only a type edit looks at the other walls. */
function wallsReached(before: Elements, after: Elements, changedIds: readonly string[]): ReadonlyMap<ElementId, Wall> {
  const out = new Map<ElementId, Wall>();
  const types = new Set<string>();
  for (const id of changedIds) {
    const el = after[id];
    // A deleted type counts too: what had it falls back to its own values.
    if ((el ?? before[id])?.kind === "element_type") types.add(id);
    const wall = el?.kind === "opening" ? after[el.hostId] : el;
    if (hasCuts(wall)) out.set(wall.id, wall);
  }
  if (types.size > 0) {
    const typed = (el: BimElement | undefined): boolean => el !== undefined && "typeId" in el && typeof el.typeId === "string" && types.has(el.typeId);
    for (const wall of elementsOfKind(after, "wall")) if (hasCuts(wall) && (typed(wall) || hostedIds(after, wall.id).some((id) => typed(after[id])))) out.set(wall.id, wall);
  }
  return out;
}

/**
 * What an edit did to recesses beyond moving them, in words: compares what is cut before and after it. One the wall
 * didn't have before is named only when it ends up uncut, cut off or in the way: made and spoiled in one batch, or put back by an undo.
 * `changedIds` takes the removed ones too. Costs one read per changed record when no wall has a cut.
 */
export function recessNotes(before: ModelState, after: ModelState, changedIds: readonly string[]): readonly string[] {
  // What was lost comes first, so a long list never pushes it out behind better news.
  const lost: string[] = [], overlapping: string[] = [], back: string[] = [];
  for (const wall of wallsReached(before.elements, after.elements, changedIds).values()) {
    const old = before.elements[wall.id];
    const now = wallCutsOf(after.elements, wall);
    const was: WallCutsRead = old?.kind === "wall" ? wallCutsOf(before.elements, old) : { recesses: [], unfit: [] };
    const cutBefore = new Map(was.recesses.map((r) => [r.id, r]));
    const uncutBefore = new Set(was.unfit.map((u) => u.id));
    const name = lineNameOf(wall);
    for (const u of now.unfit) {
      if (u.id === null || uncutBefore.has(u.id)) continue;
      lost.push(`Recess ${u.id} in ${name} ${cutBefore.has(u.id) ? "is no longer" : "isn't"} cut, because ${WHY[u.reason]}; it is kept, and comes back if it fits again`);
    }
    for (const r of now.recesses) {
      const prior = cutBefore.get(r.id);
      const partly = cutOff(wall, r);
      if (uncutBefore.has(r.id)) (partly ? lost : back).push(`Recess ${r.id} in ${name} is cut again${partly ? ", but only part of it, because it runs past the edge of the wall" : ""}`);
      else if (partly && !(prior && old?.kind === "wall" && cutOff(old, prior))) lost.push(`Recess ${r.id} in ${name} ${prior ? "now runs" : "runs"} past the edge of the wall, so only part of it is cut`);
    }
    const pairs = overlappingRecesses(wall, now);
    if (pairs.size) {
      const prior = old?.kind === "wall" ? overlappingRecesses(old, was) : null;
      for (const [key, { ids: [first, second] }] of pairs) {
        if (!prior?.has(key)) overlapping.push(`Recess ${first} in ${name} now overlaps recess ${second} on the same face`);
      }
    }
    const overlaps = openingOverlaps(after.elements, wall, now);
    if (overlaps.size === 0) continue;
    const earlier = old?.kind === "wall" ? openingOverlaps(before.elements, old, was) : null;
    for (const [key, { recess, openingId }] of overlaps) {
      const o = after.elements[openingId];
      if (!earlier?.has(key)) overlapping.push(`Recess ${recess.id} in ${name} now overlaps ${o?.kind === "opening" ? openingNameOf(o) : openingId}`);
    }
  }
  const notes = [...lost, ...overlapping, ...back];
  const more = notes.length - NAMED_MAX;
  return more > 0 ? [...notes.slice(0, NAMED_MAX), `${more} more ${more === 1 ? "change" : "changes"} to recesses; run the model checks to see which don't fit`] : notes;
}
