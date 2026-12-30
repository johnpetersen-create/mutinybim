import { refuse } from "../command-core";
import { fineLengthText, lengthText, unitSystemOf, type UnitSystem } from "../display-units";
import { elementTypeOf } from "../elements/types";
import { round } from "../geometry";
import { isReadonlyArray } from "../is-readonly-array";
import { lineNameOf, openingNameOf } from "../joins/hosted-openings";
import { wallBaseAtMm } from "../placement/wall-span";
import { readSuffixedValue } from "../spatial-occlusion";
import type { ModelState, Wall, WallCut, WallRecess } from "../types";
import { cutOff, openingsInRecess, recessInTheWay, wallBesideRecess } from "./recess-problems";
import { isCut, RECESS_MIN_DEPTH_MM, RECESS_MIN_SIZE_MM, RECESS_MIN_WALL_MM, solidAcross, storedCuts, WALL_CUTS_MAX, wallCutsOf, type UnfitCut } from "./wall-cuts";

/** A recess as `set_wall_cut` takes it: a stored one without its id. */
export type WallCutInput = Omit<WallRecess, "id">;

/** Where a recess is and how deep, as it is stored: `5.5" into its left face, from 8'-0" to 10'-0" along it, 3'-0" to 5'-6" above its foot`. */
function recessText(cut: WallRecess, units: UnitSystem): string {
  const from = cut.fromMm === undefined ? "its start" : lengthText(cut.fromMm, units);
  const to = cut.toMm === undefined ? "its end" : `${lengthText(cut.toMm, units)} along it`;
  return `${fineLengthText(cut.depthMm, units)} into its ${cut.face} face, from ${from} to ${to}, ${lengthText(cut.bottomMm, units)} to ${lengthText(cut.topMm, units)} above its foot`;
}

/** What makes a wall a curtain or glazed one, so what to change: its own function, its type or its material. */
function framedBy(model: ModelState, wall: Wall): string {
  const own = readSuffixedValue(wall.values, "wall_function");
  if (own === "CURTAIN") return "its wall function";
  return (own ?? null) === null && readSuffixedValue(elementTypeOf(model.elements, wall)?.values, "wall_function") === "CURTAIN" ? "its type" : "its glass material";
}

/** Why a recess that runs past the wall's edge is refused, and what would fit. */
function pastEdge(wall: Wall, cut: WallRecess, recess: string, units: UnitSystem): string {
  const atMost = (mm: number): string => lengthText(mm, units, { round: "down" });
  const long = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
  const [from, to] = [cut.fromMm ?? 0, cut.toMm ?? long];
  const [a, b] = [Math.max(0, from), Math.min(long, to)];
  const past = `${recess} would run past the edge of the wall`;
  const inside = "keep it inside, or leave out its from or to and it runs to that end of the wall";
  if (b <= a) return `${past}, which is ${atMost(long)} long; ${inside}`;
  // Heights are measured from the foot under the recess's middle. It fits between the highest foot and the lowest top along it.
  const footMm = wallBaseAtMm(wall, (from + to) / 2);
  const beside = wallBesideRecess(wall, a, b);
  const lowest = Math.max(...beside.map((p) => p.baseMm)) - footMm;
  const highest = Math.min(...beside.map((p) => p.topMm)) - footMm;
  if (highest - lowest < RECESS_MIN_SIZE_MM) return `${past}, which slopes or steps too much for a recess that long; make it shorter along the wall`;
  if (cut.bottomMm < lowest && cut.topMm <= highest) {
    return `${past} at its foot; start it ${lowest > 0 ? `at least ${lengthText(lowest, units, { round: "up" })} above the wall's foot, or make it shorter along the wall` : "at the wall's foot or higher"}`;
  }
  return `${past}, which is ${atMost(long)} long and ${atMost(highest)} high there; ${inside}`;
}

/**
 * `set_wall_cut`: the wall with one cut set or removed, or a refusal that says what to do.
 *
 * What is stored may stop fitting later, and then it is kept and reported. What is asked for has to fit: a recess that
 * would be trimmed or not cut is refused, and so is one that switches another off, or meets another recess on its face, a
 * door, a window or a wall.
 */
export function wallWithCut(model: ModelState, wall: Wall, cutId: string, input: WallCutInput | null): { readonly next: Wall; readonly cut: WallRecess | null; readonly summary: string } {
  const name = lineNameOf(wall);
  const stop = (why: string): never => refuse("invalid_value", why, [wall.id]);
  const list: readonly WallCut[] = wall.cuts ?? [];
  if (!isReadonlyArray(list)) stop(`${name}'s recesses can't be read, so they can't be changed`);
  const others = storedCuts(wall);
  const stored = others.find((c) => c.id === cutId);
  const named = (c: unknown): boolean => isCut(c) && c.id === cutId;
  const { cuts: _cuts, ...bare } = wall;
  if (input === null) {
    if (!stored) stop(`${name} has no recess ${cutId} to remove; ${others.length > 0 ? `it has ${others.map((c) => c.id).join(", ")}` : "it has none"}`);
    const left = list.filter((c) => !named(c));
    return { next: left.length > 0 ? { ...bare, cuts: left } : bare, cut: null, summary: `Removed recess ${cutId} from ${name}` };
  }
  if (stored && stored.kind !== "recess") stop(`${name} already has a cut ${cutId} of a kind this version doesn't know; give the recess another id`);

  const cut: WallRecess = {
    id: cutId, kind: "recess", face: input.face,
    ...(input.fromMm === undefined ? {} : { fromMm: round(input.fromMm) }), ...(input.toMm === undefined ? {} : { toMm: round(input.toMm) }),
    bottomMm: round(input.bottomMm), topMm: round(input.topMm), depthMm: round(input.depthMm),
  };
  // A merge can leave two by one id: setting it leaves one.
  const next: Wall = { ...bare, cuts: stored ? list.flatMap((c) => (c === stored ? [cut] : named(c) ? [] : [c])) : [...list, cut] };
  const units = unitSystemOf(model);
  const recess = `Recess ${cutId} in ${name}`;
  if (cut.fromMm !== undefined && cut.toMm !== undefined && cut.toMm <= cut.fromMm) stop(`${recess} has to stop further along the wall than it starts: its to must be more than its from`);
  if (cut.topMm <= cut.bottomMm) stop(`${recess} needs its top above its bottom`);
  const why = (reason: UnfitCut["reason"]): string => {
    switch (reason) {
      case "framed": return `${name} is a curtain or glazed wall, so there is no solid wall to cut a recess into; change ${framedBy(model, wall)} first`;
      case "not_straight": return `${name} is curved, and only a straight wall can have a recess`;
      case "too_many": return `${name} already has ${WALL_CUTS_MAX} cuts, the most a wall can have; remove one first`;
      case "too_small": return cut.depthMm < RECESS_MIN_DEPTH_MM
        ? `${recess} is too shallow: it has to be at least ${fineLengthText(RECESS_MIN_DEPTH_MM, units)} deep`
        : `${recess} is too ${cut.topMm - cut.bottomMm < RECESS_MIN_SIZE_MM ? "low" : "narrow"}: it has to be at least ${fineLengthText(RECESS_MIN_SIZE_MM, units)} high and as long along the wall`;
      case "outside_wall": return pastEdge(wall, cut, recess, units);
      case "no_wall_left": return `${recess} would leave almost no wall behind it: make it at most ${lengthText(wall.thickness - RECESS_MIN_WALL_MM, units, { round: "down" })} deep, less the depth of any recess behind it in the other face`;
      case "unreadable": case "unknown_kind": return `${recess} can't be read`;
    }
  };
  const was = wallCutsOf(model.elements, wall);
  const now = wallCutsOf(model.elements, next);
  const unfit = now.unfit.find((u) => u.id === cutId);
  if (unfit) stop(why(unfit.reason));
  const placed = now.recesses.find((r) => r.id === cutId);
  if (!placed || cutOff(next, placed)) return stop(pastEdge(wall, cut, recess, units));
  const lost = was.recesses.find((r) => !now.recesses.some((n) => n.id === r.id));
  if (lost) stop(`${recess} would leave almost no wall between it and recess ${lost.id} in the other face; make one of them shallower, or move them apart`);
  const way = recessInTheWay(model.elements, wall, next, cutId);
  if (way) refuse("invalid_value", way.message, way.elementIds);

  // A door inside the recess keeps its place, size and frame. Say what it stands in now: nobody else will.
  const inside = openingsInRecess({ ...model.elements, [next.id]: next }, next, placed);
  const behind = Math.min(...solidAcross(next, now.recesses.filter((r) => r === placed || (r.side !== placed.side && r.a < placed.b && placed.a < r.b && r.lo < placed.hi && placed.lo < r.hi))).map((s) => s.to - s.from));
  const holds = inside.length > 0 && Number.isFinite(behind)
    ? `. It takes in ${inside.slice(0, 5).map(openingNameOf).join(", ")}${inside.length > 5 ? ` and ${inside.length - 5} more` : ""}, unchanged, in ${fineLengthText(behind, units)} of wall; check the frame depth and its place across the wall` : "";
  return { next, cut, summary: `${stored ? "Changed" : "Added"} recess ${cutId} in ${name}: ${recessText(cut, units)}${holds}` };
}
