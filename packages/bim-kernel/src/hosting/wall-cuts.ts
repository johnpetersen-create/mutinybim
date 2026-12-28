import { wallBaseAtMm, wallBodyProfile, wallProfileStretch } from "../placement/wall-span";
import type { BimElement, Vec2, Wall, WallCut, WallRecess } from "../types";
import { isFramedWall } from "./framed-wall";

/**
 * What a wall's cuts leave of it: the one place that says where a recess is and which ones can be cut. Bodies, plans,
 * quantities and checks all read this, so they can't disagree.
 *
 * A stored recess is never trusted to fit. A roof can lower the wall over it, and a merge can thin the wall under it.
 * One that runs past the wall is clipped. One that leaves no wall behind it isn't cut at all, and is reported in `unfit`.
 */

/** The shallowest recess, and the least wall left behind one, mm. Drawings match lines to 4 mm, so less could be drawn wrong. */
export const RECESS_MIN_DEPTH_MM = 5;
export const RECESS_MIN_WALL_MM = 5;
export const RECESS_MIN_SIZE_MM = 1;
/** A recess this close to an edge of the wall runs to it, mm. Stored wall ends are rounded, so a slanted wall is a hair longer or shorter than asked. */
const RECESS_SNAP_MM = 0.05;
/**
 * Backs this close share a boundary where a wall's outline is looked for, mm. The search takes points within a
 * hair of each other as one, and a slice about that thin gains or loses lines. The body keeps every back.
 */
export const OUTLINE_SAME_BACK_MM = 0.05;
/** Most cuts one wall keeps. */
export const WALL_CUTS_MAX = 64;

type Elements = Readonly<Record<string, BimElement>>;

/** A recess as it is cut: within the wall, mm. */
export interface CutRecess {
  readonly id: string;
  readonly side: 1 | -1;
  /** Along the wall from its start. */
  readonly a: number;
  readonly b: number;
  /** Above the wall's foot at the middle of what is cut, as a void is. */
  readonly lo: number;
  readonly hi: number;
  readonly depthMm: number;
  /** That foot, above the wall's level. */
  readonly footMm: number;
}

export interface UnfitCut {
  /** Null for a cut that can't be read, or has no id. */
  readonly id: string | null;
  /** `unreadable`: the stored value isn't a cut, or isn't a list of them. `framed`: bars and glass, with no solid wall to cut. */
  readonly reason: "unreadable" | "framed" | "unknown_kind" | "not_straight" | "too_many" | "too_small" | "outside_wall" | "no_wall_left";
}

export interface WallCutsRead {
  readonly recesses: readonly CutRecess[];
  /** Kept on the wall but not cut, and why. */
  readonly unfit: readonly UnfitCut[];
}

/** A slice of the wall between two offsets from its centre line (positive to its left), and the recesses that reach it. */
export interface DepthLayer {
  readonly from: number;
  readonly to: number;
  readonly recesses: readonly CutRecess[];
}

const NO_CUTS: WallCutsRead = Object.freeze({ recesses: Object.freeze([]), unfit: Object.freeze([]) });

// A known but shallow recess leaves the wall whole. Missing data cannot
// establish that, so check every dimension before testing whether it fits.
// Only the two ends along the wall can be left out: the recess runs to that end. A null or a text is a damaged number.
export function isRecess(cut: WallCut): cut is WallRecess {
  const end = (mm: unknown): boolean => mm === undefined || Number.isFinite(mm);
  return cut.kind === "recess" && "face" in cut && (cut.face === "left" || cut.face === "right") &&
    "bottomMm" in cut && "topMm" in cut && "depthMm" in cut && [cut.bottomMm, cut.topMm, cut.depthMm].every(Number.isFinite) &&
    end("fromMm" in cut ? cut.fromMm : undefined) && end("toMm" in cut ? cut.toMm : undefined);
}

/** A stored list can hold anything. */
export const isCut = (cut: unknown): cut is WallCut => typeof cut === "object" && cut !== null && "id" in cut && typeof cut.id === "string" && cut.id.length > 0 && "kind" in cut && typeof cut.kind === "string" && cut.kind.length > 0;

/** The cuts stored on a wall that can be told apart, in order. The list can hold anything: a neighbour of one may be null. */
export function storedCuts(wall: Wall): readonly WallCut[] {
  return Array.isArray(wall.cuts) ? wall.cuts.filter(isCut) : [];
}

export function wallCutsOf(elements: Elements, wall: Wall): WallCutsRead {
  const cuts: unknown = wall.cuts;
  if (cuts === undefined || (Array.isArray(cuts) && cuts.length === 0)) return NO_CUTS;
  if (!Array.isArray(cuts)) return { recesses: [], unfit: [{ id: null, reason: "unreadable" }] };
  const framed = isFramedWall(elements, wall);
  const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
  const profile = wallBodyProfile(wall);
  const base = profile ? Math.min(...profile.map((p) => p.baseMm)) : 0;
  const top = profile ? Math.max(...profile.map((p) => p.topMm)) : wall.height;
  const recesses: CutRecess[] = [];
  const unfit: UnfitCut[] = [];
  cuts.forEach((cut: unknown, i) => {
    if (!isCut(cut)) { unfit.push({ id: null, reason: "unreadable" }); return; }
    if (!isRecess(cut)) { unfit.push({ id: cut.id, reason: cut.kind === "recess" ? "unreadable" : "unknown_kind" }); return; }
    const got = framed ? "framed" : i >= WALL_CUTS_MAX ? "too_many" : fitted(wall, cut, length, base, top, recesses);
    if (typeof got === "string") unfit.push({ id: cut.id, reason: got });
    else recesses.push(got);
  });
  return { recesses, unfit };
}

/** Does a band, in level heights, actually meet the wall? A vertical step alone has no area to cut. */
export function intersectsWallProfile(wall: Wall, a: number, b: number, bottomMm: number, topMm: number): boolean {
  if (!wallBodyProfile(wall)) return bottomMm < wall.height && topMm > 0;
  const stretch = wallProfileStretch(wall, a, b, wall.height);
  return stretch.some((p, i) => {
    const q = stretch[i + 1];
    return q && q.atMm > p.atMm && Math.max(p.topMm, q.topMm) > bottomMm && Math.min(p.baseMm, q.baseMm) < topMm;
  });
}

function fitted(wall: Wall, cut: WallRecess, length: number, base: number, top: number, before: readonly CutRecess[]): CutRecess | UnfitCut["reason"] {
  if (wall.placement?.kind === "path") return "not_straight";
  const { face, bottomMm, topMm, depthMm } = cut;
  const fromMm = cut.fromMm ?? 0, toMm = cut.toMm ?? length;
  const a = fromMm < RECESS_SNAP_MM ? 0 : fromMm, b = toMm > length - RECESS_SNAP_MM ? length : toMm;
  const footMm = wallBaseAtMm(wall, (a + b) / 2);
  // On a sloping foot, clipping one end moves the middle. The recess stays at the height it is stored at.
  const up = wallBaseAtMm(wall, (fromMm + toMm) / 2) - footMm;
  // One that runs to an end the wall no longer reaches is past its edge, not small.
  const passed = cut.fromMm === undefined || cut.toMm === undefined;
  if (!((passed || toMm - fromMm >= RECESS_MIN_SIZE_MM) && topMm - bottomMm >= RECESS_MIN_SIZE_MM && depthMm >= RECESS_MIN_DEPTH_MM)) return "too_small";
  const box: CutRecess = {
    id: cut.id, side: face === "left" ? 1 : -1, footMm, depthMm,
    a, b, lo: Math.max(base - footMm, bottomMm + up), hi: Math.min(top - footMm, topMm + up),
  };
  if (!(box.b - box.a >= RECESS_MIN_SIZE_MM && box.hi - box.lo >= RECESS_MIN_SIZE_MM)) return "outside_wall";
  if (!intersectsWallProfile(wall, a, b, footMm + box.lo, footMm + box.hi)) return "outside_wall";
  // Back to back with one on the other face, both take from the same wall.
  const behind = before.filter((o) => o.side !== box.side && o.a < box.b && o.b > box.a && o.footMm + o.lo < footMm + box.hi && o.footMm + o.hi > footMm + box.lo);
  const deepest = behind.reduce((max, o) => Math.max(max, o.depthMm), 0);
  return depthMm + deepest <= wall.thickness - RECESS_MIN_WALL_MM ? box : "no_wall_left";
}

/**
 * Why a reader that only knows whole walls has to refuse this one: it has a recess, or a cut that can't be read, so its
 * shape isn't known. Null for a wall that stands whole, whatever else is stored on it.
 */
export function cutWallReason(elements: Elements, wall: Wall): "recess" | "unread" | null {
  const { recesses, unfit } = wallCutsOf(elements, wall);
  if (recesses.length > 0) return "recess";
  return unfit.some((u) => u.reason === "unreadable" || u.reason === "unknown_kind") ? "unread" : null;
}

/** A recess as the stretch of the face it takes out: x along the wall, y above its foot, as a hosted opening's void is given. */
export function recessProfile(r: CutRecess): readonly Vec2[] {
  return [{ x: r.a, y: r.lo }, { x: r.b, y: r.lo }, { x: r.b, y: r.hi }, { x: r.a, y: r.hi }];
}

/**
 * The wall in layers from its right face to its left, split at the back of each recess. Null when it has none to cut.
 * `sameBackMm` is only for finding lines: it moves a back by up to that much.
 */
export function wallDepthLayers(elements: Elements, wall: Wall, sameBackMm = 0): readonly DepthLayer[] | null {
  const { recesses } = wallCutsOf(elements, wall);
  if (recesses.length === 0) return null;
  const half = wall.thickness / 2;
  const backs = recesses.map((r) => r.side * (half - r.depthMm));
  // Only identical back planes share a boundary. A nearby plane may belong
  // to a different part of the wall and mustn't change this recess's depth.
  const at: number[] = [];
  for (const y of [-half, ...backs, half].sort((p, q) => p - q)) if (at.length === 0 || y - (at[at.length - 1] as number) > sameBackMm) at.push(y);
  return at.slice(1).map((to, i) => {
    const from = at[i] as number;
    return { from, to, recesses: recesses.filter((r) => r.side === 1 ? from >= half - r.depthMm - sameBackMm : to <= r.depthMm - half) };
  });
}

/** The recesses open at a height above the wall's level: what a plan cut there passes through. */
export function recessesAt(elements: Elements, wall: Wall, zMm: number): readonly CutRecess[] {
  return wallCutsOf(elements, wall).recesses.filter((r) => zMm >= r.footMm + r.lo && zMm <= r.footMm + r.hi);
}

/** Solid wall between two offsets from the centre line, positive to its left, mm. */
export interface SolidStretch {
  readonly from: number;
  readonly to: number;
}

/**
 * What these recesses leave across the wall, right to left. A list, because a cut inside the wall would leave a
 * stretch on each side of it: never read only the first.
 */
export function solidAcross(wall: Wall, recesses: readonly CutRecess[]): readonly SolidStretch[] {
  const half = wall.thickness / 2;
  const deepest = (side: 1 | -1): number => recesses.reduce((max, r) => (r.side === side ? Math.max(max, r.depthMm) : max), 0);
  const [from, to] = [deepest(-1) - half, half - deepest(1)];
  return to > from ? [{ from, to }] : [];
}
