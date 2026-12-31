// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, hostState, hostVoidsOf, isStudSpaceLayer, isWallEndSide, layerBandsMm, lengthText, lineJoinsOf, materialIn, organizationOf, phasesCoexist, sizeWidth, wallBodyProfile, wallCutsOf, wallRecessOf, wallSpan, type BimElement, type LayerBand, type ModelState, type PortRef, type RunSize, type UnitSystem } from "@permitzip/bim-kernel";
import type { Aabb, Convex } from "./geometry/convex";
import { middleBase, voidBase, voidBox } from "./geometry/wall-cuts";
import { clashSize, convexHull2, wallHeightsAt } from "./shapes";

/**
 * The stud space of a layered wall, and whether something stands wholly in it.
 *
 * A wall's body is checked as one solid, but between its studs it is hollow: a
 * post, a header, a riser or a device box belongs there. Both clash rules
 * (`clash-hard` and the Structural add-on's `struct.member_clash`) ask here,
 * so they agree on what fits.
 *
 * A layer is stud space only when it says so (the kernel's
 * `isStudSpaceLayer`). When none does, or the layers can't be placed across
 * the wall (`layerBandsMm`), the wall is solid as before.
 *
 * A pipe may also come in: a trap arm or a supply stub runs square through the
 * boards on one face and ends in the studs, where it turns or meets its riser
 * (`comesIn`). Its fittings there are read the same way.
 *
 * This is geometry alone. Holes and notches in the studs and plates
 * themselves aren't checked, so a fit says nothing about whether the framing
 * may be cut there.
 */

/** Wall axes, wall thicknesses and what stands in a wall are each stored to the whole mm, so a member as deep as its studs, or a box seated on a face, can read this much over (1/16 in.). */
export const FIT_SLACK_MM = 25.4 / 16;
/** Boards on a face that a device mounted on it is let through. Anything thicker, such as a brick veneer, isn't a board. */
const MAX_BOARDS_MM = 2 * 25.4;

type Wall = Extract<BimElement, { kind: "wall" }>;

/** Something that stands in a wall's studs but is too deep for them, or off their centre. */
export interface StudOverrun {
  /** How far it stands past the studs, on the side where that is most, mm. */
  readonly overMm: number;
  /** The layers it stands into there, nearest the studs first, by name. */
  readonly into: readonly string[];
  /** It also comes out of the wall's face there. */
  readonly outOfFace: boolean;
  /** The depth it takes up and the depth the studs have, mm. */
  readonly needsMm: number;
  readonly studsMm: number;
  /** `mounted` on this wall's face, `loose` for a part or fitting that isn't, else a `line` along or up the wall. */
  readonly how: "mounted" | "loose" | "line";
}

/** Where a pipe that fits between the studs' sides leaves the wall all the same: into an opening, or out of its free end. */
export interface StudExit {
  /** The opening it reaches into; absent when it is the wall's end. */
  readonly openingId?: string;
  /** How far along the wall, mm. Absent when it runs right across the opening. */
  readonly byMm?: number;
}

/** `fits`: wholly in the stud space. `over`: in it, but not wholly. `leaves`: a pipe that comes out of it along the wall. Null: none of these, so it meets the wall as a solid. */
export type StudSpaceFit = { readonly fits: true } | { readonly over: StudOverrun } | { readonly leaves: StudExit } | null;

interface StudBand {
  /** Offsets from the wall's centre line, positive to its left, mm. */
  readonly lo: number;
  readonly hi: number;
}

function layerName(model: ModelState, band: LayerBand): string {
  const id = band.layer.materialId;
  return materialIn(model.elements, id)?.name ?? id.slice(id.lastIndexOf(".") + 1).replace(/_/g, " ");
}

/**
 * The wall's stud layers, neighbours joined, and its other layers, each cut off at the wall's own faces: layers may
 * add up to a little more than the wall (`layerToleranceMm`), and what is past a face isn't in the wall. Null when it
 * states no studs, they lie outside it, or their side is a guess.
 */
function studBands(model: ModelState, wall: Wall): { readonly studs: readonly StudBand[]; readonly others: readonly (StudBand & { readonly name: string | null })[] } | null {
  if (wall.placement?.kind === "path") return null;
  const placed = layerBandsMm(model.elements, wall, wall.thickness);
  if (!placed) return null;
  const { bands, sided } = placed;
  const isStuds = bands.map((b) => isStudSpaceLayer(model.elements, b.layer));
  if (!isStuds.includes(true)) return null;
  // With no side stated, the studs must read the same from both faces.
  if (!sided && isStuds.some((s, i) => s !== isStuds[isStuds.length - 1 - i])) return null;
  const studs: { lo: number; hi: number }[] = [];
  const others: (StudBand & { readonly name: string | null })[] = [];
  let joins = false;
  const half = wall.thickness / 2;
  for (const [i, b] of bands.entries()) {
    const lo = Math.max(-half, Math.min(b.outerMm, b.innerMm)), hi = Math.min(half, Math.max(b.outerMm, b.innerMm));
    if (hi <= lo) continue;
    const last = studs[studs.length - 1];
    if (!isStuds[i]) others.push({ lo, hi, name: sided || b.layer.materialId === bands[bands.length - 1 - i]?.layer.materialId ? layerName(model, b) : null });
    else if (joins && last) {
      last.lo = Math.min(last.lo, lo);
      last.hi = Math.max(last.hi, hi);
    } else studs.push({ lo, hi });
    joins = isStuds[i] === true;
  }
  return studs.length ? { studs, others } : null;
}

/** What runs straight has an axis: how far that axis crosses the wall, whether it is steep, and a round section's true radius. */
function axisOf(el: BimElement, across: (p: { readonly x: number; readonly y: number }) => number): { readonly driftMm: number; readonly steep: boolean; readonly radiusMm: number } | null {
  if (el.kind === "column") return { driftMm: 0, steep: true, radiusMm: 0 };
  if (el.kind !== "beam" && (el.kind !== "run_segment" || el.flex)) return null;
  const driftMm = Math.abs(across(el.end) - across(el.start));
  if (el.kind === "beam") return { driftMm, steep: false, radiusMm: 0 };
  const level = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y), rise = Math.abs(el.end.z - el.start.z);
  const round = el.size.shape === "pipe" || el.size.shape === "round";
  const square = Math.sqrt(Math.max(0, 1 - (driftMm / Math.max(Math.hypot(level, rise), 1e-9)) ** 2));
  return { driftMm, steep: rise > level, radiusMm: round ? (sizeWidth(clashSize(el.size, el.insulation)) / 2) * square : 0 };
}

type Across = (p: { readonly x: number; readonly y: number }) => number;
/** A line at most this far off square to the wall (45 degrees) comes in through its face. One nearer the wall's own direction cuts a slot along it. */
const SQUARE = Math.SQRT1_2 - 1e-3;

/** Whether a straight run is square enough to the wall to come in through its face. `drift`: how far it travels across the wall. */
const isSquare = (run: Extract<BimElement, { kind: "run_segment" }>, drift: number) =>
  Math.abs(drift) >= SQUARE * Math.hypot(run.end.x - run.start.x, run.end.y - run.start.y, run.end.z - run.start.z);

/** The same, for a run and a wall. */
export function squareToWall(run: Extract<BimElement, { kind: "run_segment" }>, wall: Wall): boolean {
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y, length = Math.hypot(dx, dy);
  return length > 0 && isSquare(run, ((run.end.x - run.start.x) * -dy + (run.end.y - run.start.y) * dx) / length);
}

/** A pipe's or conduit's radius where it may touch something; null for a duct, whose sides don't pass between studs like a pipe's. */
function roundRadius(size: RunSize, insulation: Parameters<typeof clashSize>[1]): number | null {
  const outer = clashSize(size, insulation);
  return outer.shape === "pipe" || outer.shape === "round" ? sizeWidth(outer) / 2 : null;
}

interface FittingAcross {
  /** Its ports that look at a face of the wall: which way each looks, and what it is joined to. */
  readonly facing: readonly { readonly way: 1 | -1; readonly radiusMm: number; readonly link: PortRef | undefined }[];
  /** Its other ports: where each stands across the wall. */
  readonly others: readonly { readonly offMm: number; readonly radiusMm: number }[];
}

/** A fitting's ports as the wall sees them; null when one isn't round. `turn` gives a direction's share across the wall. */
function fittingAcross(el: Extract<BimElement, { kind: "run_fitting" }>, across: Across, turn: Across): FittingAcross | null {
  const facing: FittingAcross["facing"][number][] = [], others: FittingAcross["others"][number][] = [];
  for (const port of el.ports) {
    const radiusMm = roundRadius(port.size, el.insulation), way = turn(port.direction);
    if (radiusMm === null) return null;
    if (Math.abs(way) >= SQUARE) facing.push({ way: way > 0 ? 1 : -1, radiusMm, link: port.link });
    else others.push({ offMm: across(port.position), radiusMm: radiusMm * Math.sqrt(1 - way * way) });
  }
  return { facing, others };
}

/** A stack's double branch: fixtures on both sides of the wall drain into it, so a line that comes in on one side ends there. */
const endsLine = (f: FittingAcross) => f.others.length >= 2;

/** Whether the line that goes on from `link`, straight through its fittings, comes out of the wall on that side. */
function comesOut(model: ModelState, link: PortRef | undefined, way: 1 | -1, half: number, across: Across, turn: Across): boolean {
  const seen = new Set<string>();
  for (let next = link; next && !seen.has(next.elementId); ) {
    seen.add(next.elementId);
    const el = model.elements[next.elementId];
    if (el?.kind === "run_segment") {
      const end = next.port === "start" ? "end" : "start", far = across(el[end]);
      if (far * way > half + FIT_SLACK_MM) return true;
      if ((far - across(el[next.port === "start" ? "start" : "end"])) * way <= 0) return false;
      next = el.links[end];
    } else if (el?.kind === "run_fitting") {
      const ports = fittingAcross(el, across, turn);
      if (!ports || endsLine(ports)) return false;
      next = ports.facing.find((p) => p.way === way)?.link;
    } else return false;
  }
  return false;
}

/**
 * Whether a pipe, or a fitting on one, comes into the wall through a face of it and stays in the studs at `band`:
 * square to the wall, no wider than the studs are deep, through boards alone, and not part of a line that goes on out
 * of the other face.
 */
function comesIn(model: ModelState, el: BimElement, band: StudBand, lo: number, hi: number, half: number, across: Across, turn: Across): boolean {
  const depth = band.hi - band.lo + FIT_SLACK_MM;
  const past = { left: hi > band.hi + FIT_SLACK_MM, right: lo < band.lo - FIT_SLACK_MM };
  if ((past.left && half - band.hi > MAX_BOARDS_MM) || (past.right && band.lo + half > MAX_BOARDS_MM)) return false;
  if (el.kind === "run_segment") {
    if (el.flex || past.left === past.right) return false;
    const radius = roundRadius(el.size, el.insulation);
    const drift = turn({ x: el.end.x - el.start.x, y: el.end.y - el.start.y });
    if (radius === null || radius * 2 > depth || !isSquare(el, drift)) return false;
    const way = past.left ? -1 : 1;
    return !comesOut(model, drift * way > 0 ? el.links.end : el.links.start, way, half, across, turn);
  }
  if (el.kind !== "run_fitting") return false;
  const ports = fittingAcross(el, across, turn);
  if (!ports?.facing.length || ports.facing.some((p) => p.radiusMm * 2 > depth)) return false;
  // A leg up or along the wall must fit the studs, or stand wholly outside the wall (the outlet of a stop at its face).
  if (ports.others.some((o) => (o.offMm + o.radiusMm > band.hi + FIT_SLACK_MM || o.offMm - o.radiusMm < band.lo - FIT_SLACK_MM) && Math.abs(o.offMm) - o.radiusMm < half - FIT_SLACK_MM)) return false;
  const middle = across(el.position);
  return ([[past.left, 1], [past.right, -1]] as const).every(([out, side]) => !out ||
    ((middle * side >= half - FIT_SLACK_MM || ports.facing.some((p) => p.way === side)) &&
      (endsLine(ports) || !ports.facing.some((p) => p.way === -side && comesOut(model, p.link, p.way, half, across, turn)))));
}

type Seen = readonly { readonly x: number; readonly y: number; readonly d: number }[];

/** The outline on the wall's face of what lies from `back` to `front` across it, from points that say how far across the wall they are. */
function betweenFaces(solids: readonly Seen[], back: number, front: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (const points of solids) for (const [i, p] of points.entries()) {
    if (p.d >= back && p.d <= front) out.push({ x: p.x, y: p.y });
    // A line between two of a convex solid's points stays in it, so it meets each face inside the solid.
    for (const q of points.slice(i + 1)) for (const face of [front, back]) {
      if ((p.d - face) * (q.d - face) >= 0) continue;
      const t = (face - p.d) / (q.d - p.d);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return out;
}

/** Lowest and highest point of a convex outline at a station within it. */
function heightsOf(outline: readonly { readonly x: number; readonly y: number }[], s: number): readonly [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const [i, a] of outline.entries()) {
    const b = outline[(i + 1) % outline.length] ?? a;
    if (s < Math.min(a.x, b.x) || s > Math.max(a.x, b.x)) continue;
    for (const y of a.x === b.x ? [a.y, b.y] : [a.y + ((b.y - a.y) * (s - a.x)) / (b.x - a.x)]) {
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
  }
  return [lo, hi];
}

/**
 * Whether a solid that overlaps `wall` stands in its stud space. `wallBox` is
 * the wall's indexed box.
 *
 * It fits when its whole body lies between the two sides of the stud layer,
 * wherever the wall's top and base run. A part mounted on a face may also
 * pass through the boards on that face, and a pipe through those it comes in
 * by (`comesIn`). It is `over` when it stands in the
 * studs without fitting them: a line whose axis stays between their sides, or
 * anything partly in them that stays within the wall's faces.
 *
 * Null, so the clash stays as it was, for anything else: what crosses or
 * leaves through a face, what comes out of the wall's end where no other wall
 * meets it, or lies half in its top or base (a steep line may pass through
 * those), what meets one of the wall's openings, and what stands partly in one
 * of its recesses. Null too for a part that
 * declares its own pocket, which decides for it. `pastPocket` says the caller
 * read that pocket and the part only sits too deep for it, so the studs decide.
 */
export function fitInStudSpace(model: ModelState, el: BimElement, pieces: readonly Convex[], wall: Wall, wallBox: Aabb, pastPocket = false): StudSpaceFit {
  const layers = studBands(model, wall);
  if (!layers) return null;
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const length = Math.hypot(dx, dy);
  if (!length) return null;
  const turn: Across = (d) => (d.x * -dy + d.y * dx) / length;
  const across: Across = (p) => turn({ x: p.x - wall.start.x, y: p.y - wall.start.y });

  let mount: 1 | -1 | 0 = 0;
  if (el.kind === "part" && el.host?.kind === "wall_face" && el.host.elementId === wall.id) {
    if (isWallEndSide(el.host.side)) return null;
    const type = model.elements[el.typeId];
    if (type?.kind !== "part_type" || (!pastPocket && wallRecessOf(type.definition)) || hostState(model, el).status !== "seated") return null;
    mount = el.host.side;
  }

  let lo = Infinity, hi = -Infinity;
  const seen: { x: number; y: number; d: number }[] = [];
  const solids: (typeof seen)[] = [];
  for (const piece of pieces) {
    const from = seen.length;
    for (const p of piece.points) {
      const d = across(p);
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
      seen.push({ x: ((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / length, y: p.z, d });
    }
    solids.push(seen.slice(from));
  }
  if (!(hi > lo)) return null;
  const middle = (lo + hi) / 2, half = wall.thickness / 2;
  const axis = axisOf(el, across);
  if (axis) {
    // A round section is sampled at corners on its circle, so turned to the wall it can read narrower than it is.
    lo = Math.min(lo, middle - axis.driftMm / 2 - axis.radiusMm);
    hi = Math.max(hi, middle + axis.driftMm / 2 + axis.radiusMm);
  }

  let best: { band: StudBand; over: number; side: 1 | -1 } | null = null;
  for (const band of layers.studs) {
    if (mount && (mount === 1 ? half - band.hi : band.lo + half) > MAX_BOARDS_MM) continue;
    const left = mount === 1 ? -Infinity : hi - band.hi, right = mount === -1 ? -Infinity : band.lo - lo;
    const over = Math.max(left, right);
    if (!best || over < best.over) best = { band, over, side: left >= right ? 1 : -1 };
  }
  if (!best) return null;
  const { band, over, side } = best;
  const fits = over <= FIT_SLACK_MM;
  if (!fits && !mount && layers.studs.some((b) => comesIn(model, el, b, lo, hi, half, across, turn))) {
    if (wall.cuts && !comesInClearOfRecesses(model, wall, wallBox, solids, { left: hi > band.hi + FIT_SLACK_MM, right: lo < band.lo - FIT_SLACK_MM })) return null;
    const exit = exitOf(model, el, wall, wallBox, length, convexHull2(betweenFaces(solids, -half, half)), false);
    return exit === "none" ? { fits: true } : exit === "solid" ? null : { leaves: exit };
  }
  if (!fits) {
    const along = axis && Math.abs(middle - (band.lo + band.hi) / 2) + axis.driftMm / 2 <= (band.hi - band.lo) / 2 + FIT_SLACK_MM;
    const inFaces = (mount === 1 || hi <= half + FIT_SLACK_MM) && (mount === -1 || lo >= -half - FIT_SLACK_MM);
    const acrossWall = hi >= half - FIT_SLACK_MM && lo <= -half + FIT_SLACK_MM;
    const meetsStuds = hi > band.lo + FIT_SLACK_MM && lo < band.hi - FIT_SLACK_MM;
    if (!along && !(inFaces && meetsStuds && (mount || !acrossWall))) return null;
  }
  const outline = convexHull2(seen);
  if (wall.cuts && partlyInRecess(model, wall, wallBox, outline, lo, hi, axis)) return null;
  const exit = exitOf(model, el, wall, wallBox, length, outline, axis?.steep ?? false);
  if (exit !== "none") return exit !== "solid" && fits && (el.kind === "run_segment" || el.kind === "run_fitting") ? { leaves: exit } : null;
  if (fits) return { fits: true };

  const edge = side === 1 ? band.hi : -band.lo;
  const into = layers.others
    .map((o) => ({ from: side === 1 ? o.lo : -o.hi, name: o.name }))
    .filter((o) => o.from >= edge - 1e-6 && o.from < edge + over - FIT_SLACK_MM)
    .sort((a, b) => a.from - b.from);
  return {
    over: {
      overMm: over,
      into: into.flatMap((o) => (o.name === null ? [] : [o.name])),
      outOfFace: edge + over > half + FIT_SLACK_MM,
      needsMm: mount === 1 ? band.hi - lo : mount === -1 ? hi - band.lo : hi - lo,
      studsMm: band.hi - band.lo,
      how: mount ? "mounted" : axis ? "line" : "loose",
    },
  };
}

/**
 * Whether a convex outline on a wall's face (stations and elevations) stays between the wall's base and its top all
 * along, give or take `slackMm`: under a slope, and on both sides of a step. What is past the wall's ends isn't read.
 */
export function withinWallHeights(wall: Wall, wallBox: Aabb, length: number, outline: readonly { readonly x: number; readonly y: number }[], slackMm: number): boolean {
  const xs = outline.map((q) => q.x), from = Math.max(0, Math.min(...xs)), to = Math.min(length, Math.max(...xs));
  // Read each slope change exactly, including peaks and valleys, and sample both sides of steps.
  const steps = (wallBodyProfile(wall) ?? []).flatMap((q) => [q.atMm - 0.5, q.atMm, q.atMm + 0.5]);
  return [...xs, ...steps].every((s) => {
    if (s < from || s > to) return true;
    const own = wallHeightsAt(wall, { box: wallBox }, s);
    const [low, high] = heightsOf(outline, s);
    return low >= own.baseMm - slackMm && high <= own.topMm + slackMm;
  });
}

/** The lowest and highest `y` of a convex outline between two values of `x`. Null when it doesn't reach there. */
function spanBetween(outline: readonly { readonly x: number; readonly y: number }[], from: number, to: number): readonly [number, number] | null {
  const xs = outline.map((q) => q.x), a = Math.max(from, Math.min(...xs)), b = Math.min(to, Math.max(...xs));
  if (!(b > a)) return null;
  const ys = [a, b, ...xs.filter((x) => x > a && x < b)].flatMap((x) => heightsOf(outline, x));
  return [Math.min(...ys), Math.max(...ys)];
}

/**
 * Whether part of its section stands in one of the wall's recesses and part doesn't: there the wall as it is left
 * decides, not its layers. What runs up or along the wall may pass with its whole section through an edge it crosses.
 */
function partlyInRecess(model: ModelState, wall: Wall, wallBox: Aabb, outline: readonly { readonly x: number; readonly y: number }[], lo: number, hi: number, axis: { readonly steep: boolean } | null): boolean {
  const half = wall.thickness / 2, floor = wallBox.min.z - wallSpan(wall).base, turned = outline.map((q) => ({ x: q.y, y: q.x }));
  const past = (span: readonly [number, number], from: number, to: number) => span[0] < from - FIT_SLACK_MM || span[1] > to + FIT_SLACK_MM;
  return wallCutsOf(model.elements, wall).recesses.some((r) => {
    const back = half - r.depthMm, low = floor + r.footMm + r.lo, high = floor + r.footMm + r.hi;
    const front = r.side === 1 ? hi : -lo, rear = r.side === 1 ? lo : -hi;
    if (front <= back + FIT_SLACK_MM) return false;
    const heights = spanBetween(outline, r.a + FIT_SLACK_MM, r.b - FIT_SLACK_MM), stations = spanBetween(turned, low + FIT_SLACK_MM, high - FIT_SLACK_MM);
    if (!heights || !stations || heights[1] <= low + FIT_SLACK_MM || heights[0] >= high - FIT_SLACK_MM) return false;
    return rear < back - FIT_SLACK_MM || (axis?.steep !== true && past(heights, low, high)) || (axis?.steep !== false && past(stations, r.a, r.b));
  });
}

/**
 * Whether a pipe that comes in through a face meets the wall's recesses only by coming in through one with its whole
 * section. One that comes out through the back of a recess, or half over its edge, meets the wall as it is left.
 */
function comesInClearOfRecesses(model: ModelState, wall: Wall, wallBox: Aabb, solids: readonly Seen[], from: { readonly left: boolean; readonly right: boolean }): boolean {
  const half = wall.thickness / 2, floor = wallBox.min.z - wallSpan(wall).base;
  return wallCutsOf(model.elements, wall).recesses.every((r) => {
    const back = half - r.depthMm + FIT_SLACK_MM, low = floor + r.footMm + r.lo, high = floor + r.footMm + r.hi;
    const inside = convexHull2(r.side === 1 ? betweenFaces(solids, back, half) : betweenFaces(solids, -half, -back));
    const heights = inside.length < 3 ? null : spanBetween(inside, r.a + FIT_SLACK_MM, r.b - FIT_SLACK_MM);
    if (!heights || heights[1] <= low + FIT_SLACK_MM || heights[0] >= high - FIT_SLACK_MM) return true;
    return (r.side === 1 ? from.left : from.right) && inside.every((q) => q.x >= r.a - FIT_SLACK_MM && q.x <= r.b + FIT_SLACK_MM && q.y >= low - FIT_SLACK_MM && q.y <= high + FIT_SLACK_MM);
  });
}

/**
 * Whether it leaves the wall only where the framing carries on, and meets none of the wall's openings: "none". Else where
 * it comes out along the wall, or "solid" when it is over its top or under its base. `outline` is its outline on the
 * wall's face, in stations and elevations.
 */
function exitOf(model: ModelState, el: BimElement, wall: Wall, wallBox: Aabb, length: number, outline: readonly { readonly x: number; readonly y: number }[], steep: boolean): StudExit | "none" | "solid" {
  if (outline.length < 3) return "solid";
  const reach = voidBox({ profile: outline });
  const past = Math.max(-reach.x0, reach.x1 - length);
  if (past > FIT_SLACK_MM) {
    const ends = lineJoinsOf(model.elements, wall.id)?.cleanups;
    if ((reach.x0 < -FIT_SLACK_MM && (ends?.[0].style ?? "free") === "free") || (reach.x1 > length + FIT_SLACK_MM && (ends?.[1].style ?? "free") === "free")) return { byMm: past };
  }
  if (!steep && !withinWallHeights(wall, wallBox, length, outline, FIT_SLACK_MM)) return "solid";
  const org = organizationOf(model);
  for (const v of hostVoidsOf(model.elements, wall.id)) {
    const cut = model.elements[v.elementId];
    if (v.profile.length < 3 || (cut && (!phasesCoexist(org, cut, el) || !phasesCoexist(org, cut, wall)))) continue;
    const box = voidBox(v), base = voidBase(wall, middleBase(wall, wallBox), length, v.profile);
    if (reach.x1 > box.x0 + FIT_SLACK_MM && reach.x0 < box.x1 - FIT_SLACK_MM && reach.y1 > base + box.y0 + FIT_SLACK_MM && reach.y0 < base + box.y1 - FIT_SLACK_MM) {
      const across = reach.x0 <= box.x0 && reach.x1 >= box.x1;
      return { openingId: v.elementId, ...(across ? {} : { byMm: Math.min(reach.x1 - box.x0, box.x1 - reach.x0) }) };
    }
  }
  return "none";
}

/** What to say of a pipe that is between the studs but comes out of the wall along it, and what to do. `opening`: what it reaches into, in words. */
export function studExitWords(exit: StudExit, name: string, wallName: string, opening: string | null, units: UnitSystem): { readonly message: string; readonly hint: string } {
  if (exit.byMm === undefined) return { message: `${name} runs across ${opening ?? "an opening"} in ${wallName}`, hint: "take it over or under the opening, in the studs beside it" };
  const by = exit.byMm < 25.4 ? fineLengthText(exit.byMm, units) : lengthText(exit.byMm, units);
  const away = `move it at least ${lengthText(exit.byMm, units, { round: "up" })} along the wall`;
  return opening === null
    ? { message: `${name} comes ${by} out of the end of ${wallName}`, hint: `${away}, clear of its end stud` }
    : { message: `${name} reaches ${by} into ${opening} in ${wallName}`, hint: `${away}, clear of the opening and the studs beside it` };
}

/** What to say of something too deep for the studs it stands in, or off their centre, and what to do: the same words in every clash rule. */
export function studOverrunWords(over: StudOverrun, name: string, wallName: string, units: UnitSystem): { readonly message: string; readonly hint: string } {
  const depth = (mm: number) => (mm < 25.4 ? fineLengthText(mm, units) : lengthText(mm, units));
  const where = [...(over.into.length ? [`into ${over.into.join(" and ")}`] : []), ...(over.outOfFace ? ["out of the wall's face"] : [])];
  const message = `${name} doesn't fit in the studs of ${wallName}: it stands ${depth(over.overMm)} ${where.join(" and ") || "past them"}`;
  if (over.how === "loose") return { message, hint: "move it between the studs' sides, or mount it on the wall's face if it is recessed there" };
  return over.needsMm > over.studsMm + FIT_SLACK_MM || over.how === "mounted"
    ? { message, hint: `it needs ${lengthText(over.needsMm, units, { round: "up" })} and the studs are ${lengthText(over.studsMm, units)} deep: use a smaller one or deeper studs` }
    : { message, hint: `move it ${lengthText(over.overMm, units, { round: "up" })} toward the middle of the studs` };
}
