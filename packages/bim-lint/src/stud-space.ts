// SPDX-License-Identifier: Apache-2.0
import { fineLengthText, hostState, hostVoidsOf, isStudSpaceLayer, layerBandsMm, lengthText, lineJoinsOf, materialIn, organizationOf, phasesCoexist, sizeWidth, wallBodyProfile, wallRecessOf, type BimElement, type LayerBand, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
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

/** `fits`: wholly in the stud space. `over`: in it, but not wholly. Null: neither, so it meets the wall as a solid. */
export type StudSpaceFit = { readonly fits: true } | { readonly over: StudOverrun } | null;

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
 * pass through the boards on that face. It is `over` when it stands in the
 * studs without fitting them: a line whose axis stays between their sides, or
 * anything partly in them that stays within the wall's faces.
 *
 * Null, so the clash stays as it was, for anything else: what crosses or
 * leaves through a face, what comes out of the wall's end where no other wall
 * meets it, or lies half in its top or base (a steep line may pass through
 * those), and what meets one of the wall's openings. Null too for a part that
 * declares its own pocket, which decides for it. `pastPocket` says the caller
 * read that pocket and the part only sits too deep for it, so the studs decide.
 */
export function fitInStudSpace(model: ModelState, el: BimElement, pieces: readonly Convex[], wall: Wall, wallBox: Aabb, pastPocket = false): StudSpaceFit {
  const layers = studBands(model, wall);
  if (!layers) return null;
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const length = Math.hypot(dx, dy);
  if (!length) return null;
  const across = (p: { readonly x: number; readonly y: number }) => ((p.x - wall.start.x) * -dy + (p.y - wall.start.y) * dx) / length;

  let mount: 1 | -1 | 0 = 0;
  if (el.kind === "part" && el.host?.kind === "wall_face" && el.host.elementId === wall.id) {
    const type = model.elements[el.typeId];
    if (type?.kind !== "part_type" || (!pastPocket && wallRecessOf(type.definition)) || hostState(model, el).status !== "seated") return null;
    mount = el.host.side;
  }

  let lo = Infinity, hi = -Infinity;
  const seen: { x: number; y: number }[] = [];
  for (const piece of pieces) {
    for (const p of piece.points) {
      const d = across(p);
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
      seen.push({ x: ((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / length, y: p.z });
    }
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
  if (!fits) {
    const along = axis && Math.abs(middle - (band.lo + band.hi) / 2) + axis.driftMm / 2 <= (band.hi - band.lo) / 2 + FIT_SLACK_MM;
    const inFaces = (mount === 1 || hi <= half + FIT_SLACK_MM) && (mount === -1 || lo >= -half - FIT_SLACK_MM);
    const acrossWall = hi >= half - FIT_SLACK_MM && lo <= -half + FIT_SLACK_MM;
    const meetsStuds = hi > band.lo + FIT_SLACK_MM && lo < band.hi - FIT_SLACK_MM;
    if (!along && !(inFaces && meetsStuds && (mount || !acrossWall))) return null;
  }
  if (!staysIn(model, el, wall, wallBox, length, convexHull2(seen), axis?.steep ?? false)) return null;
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

/** Whether it leaves the wall only where the framing carries on, and meets none of the wall's openings. `outline` is its outline on the wall's face, in stations and elevations. */
function staysIn(model: ModelState, el: BimElement, wall: Wall, wallBox: Aabb, length: number, outline: readonly { readonly x: number; readonly y: number }[], steep: boolean): boolean {
  if (outline.length < 3) return false;
  const reach = voidBox({ profile: outline });
  if (reach.x0 < -FIT_SLACK_MM || reach.x1 > length + FIT_SLACK_MM) {
    const ends = lineJoinsOf(model.elements, wall.id)?.cleanups;
    if (reach.x0 < -FIT_SLACK_MM && (ends?.[0].style ?? "free") === "free") return false;
    if (reach.x1 > length + FIT_SLACK_MM && (ends?.[1].style ?? "free") === "free") return false;
  }
  if (!steep && !withinWallHeights(wall, wallBox, length, outline, FIT_SLACK_MM)) return false;
  const org = organizationOf(model);
  for (const v of hostVoidsOf(model.elements, wall.id)) {
    const cut = model.elements[v.elementId];
    if (v.profile.length < 3 || (cut && (!phasesCoexist(org, cut, el) || !phasesCoexist(org, cut, wall)))) continue;
    const box = voidBox(v), base = voidBase(wall, middleBase(wall, wallBox), length, v.profile);
    if (reach.x1 > box.x0 + FIT_SLACK_MM && reach.x0 < box.x1 - FIT_SLACK_MM && reach.y1 > base + box.y0 + FIT_SLACK_MM && reach.y0 < base + box.y1 - FIT_SLACK_MM) return false;
  }
  return true;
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
