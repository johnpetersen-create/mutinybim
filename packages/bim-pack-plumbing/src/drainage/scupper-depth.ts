// SPDX-License-Identifier: Apache-2.0
import { add, elementsOfKind, elementTypeValue, hostLineOf, openingBottomOffsetMm, OPENING_SHAPE_KEY, openingRunsPastTop, partBaseMm, scale, sub, unit, wallPointTopMm, wallProfileStretch, type ModelState, type Opening, type PartInstance, type UnitSystem, type Vec2, type Wall } from "@permitzip/bim-kernel";
import { round } from "@permitzip/bim-calc";
import { measure, type Measure } from "@permitzip/bim-units";

/**
 * How deep water stands when every drain is blocked and the scuppers take the whole roof.
 *
 * FM Property Loss Prevention Data Sheet 1-54, Roof Loads and Drainage (April 2021, interim revision October 2024),
 * Table 2.4.4.1-2, in gpm and inches, with H the water above the scupper's sill:
 * - 2.9 b H^1.5 while the water is no deeper than the opening (a weir);
 * - 4.3 b h (H - h / 2)^0.5 once it is (an orifice).
 * Its smallest scupper is 6 × 4 in. (150 × 100 mm).
 */
const IN = 25.4;
const MIN_WIDTH_MM = 150;
const MIN_HEIGHT_MM = 100;
/** Water, 1,000 kg/m³: 9.81 Pa for each millimetre, or 5.2 psf for each inch. */
const PA_PER_MM = 9.80665;

export interface ScupperStand {
  readonly id: string;
  /** What gave its clear size: the scupper part that lines the opening, or the opening itself. */
  readonly sizedBy: string;
  /** Water above its sill, or above the roof there when that is higher. Zero when the water is below it. */
  readonly aboveSill: Measure;
  /** weir: the water is no deeper than the opening. orifice: it covers the opening. dry: it doesn't reach it. */
  readonly runs: "weir" | "orifice" | "dry";
}

/** Water on the roof with every drain blocked. A null depth is unknown, and `unknown` says why. */
export interface StandingWater {
  /** The rain on the whole roof and the added area. */
  readonly flow: Measure | null;
  readonly rainfallInPerHr: number | null;
  /** At the roof's lowest point. */
  readonly depth: Measure | null;
  /** The weight of that depth of water. It leaves out the extra water a roof holds as it bends. */
  readonly load: Measure | null;
  readonly heldBy: "scuppers" | "parapet" | null;
  readonly scuppers: readonly ScupperStand[];
  readonly unknown: string | null;
}

export interface ScupperOpening {
  readonly id: string;
  readonly mark: string;
  readonly sizedBy: string;
  readonly sillMm: number;
  readonly widthMm: number;
  readonly heightMm: number;
  /** The roof's surface at the scupper. */
  readonly roofMm: number;
  /** The lowest top of the wall it is cut through, along this roof. Water any higher goes over the wall. Null when no edge of the roof lies on the wall, so it can't be told. */
  readonly wallTopMm: number | null;
  /** A plain rectangular hole. A round one, a door or a window isn't one, so these formulas don't fit it. */
  readonly plain: boolean;
}

/** The scupper part that lines this opening: it is on the same wall, stands inside the cut and gives a clear size. */
function liningOf(model: ModelState, opening: Opening, wall: Wall, sillMm: number, sizeOf: (part: PartInstance, key: string) => unknown): { id: string; sillMm: number; widthMm: number; heightMm: number } | null {
  const line = hostLineOf(wall, model.elements);
  if (!line) return null;
  const along = unit(sub(line.end, line.start));
  const middle = add(line.start, scale(along, opening.offset));
  for (const part of elementsOfKind(model.elements, "part")) {
    if (part.host?.kind !== "wall_face" || part.host.elementId !== wall.id) continue;
    const [widthMm, heightMm] = [sizeOf(part, "opening_width"), sizeOf(part, "opening_height")];
    if (typeof widthMm !== "number" || typeof heightMm !== "number") continue;
    const away = sub(part.position, middle);
    const base = partBaseMm(model, part);
    if (Math.abs(away.x * along.x + away.y * along.y) + widthMm / 2 > opening.width / 2 + 1) continue;
    if (base < sillMm - 1 || base + heightMm > sillMm + opening.height + 1) continue;
    return { id: part.id, sillMm: base, widthMm, heightMm };
  }
  return null;
}

/**
 * The lowest place along this roof where water could go over the wall, or null when no edge of the roof lies on it.
 * An edge at an angle to the wall counts where it is on the wall.
 * A wall can step or slope, so its top at the scupper isn't enough. Where the roof stands higher than the wall, the roof holds the water.
 * Where the wall's base is above the roof, water runs out under it, so the wall holds none there and only the roof does.
 */
export function lowestRimMm(wall: Wall, levelMm: number, outline: readonly Vec2[], roofTopAt: (p: Vec2) => number | undefined, facets: readonly (readonly Vec2[])[] = []): number | null {
  const along = unit(sub(wall.end, wall.start));
  const station = (p: Vec2) => (p.x - wall.start.x) * along.x + (p.y - wall.start.y) * along.y;
  const aside = (p: Vec2) => (p.y - wall.start.y) * along.x - (p.x - wall.start.x) * along.y;
  const reach = wall.thickness / 2 + 1;
  /** The stations between which the edge from p to q is on the wall. */
  const onWall = (p: Vec2, q: Vec2): readonly [number, number] | null => {
    const [a, b] = [aside(p), aside(q)];
    if (Math.abs(b - a) < 1e-9) return Math.abs(a) <= reach ? [station(p), station(q)] : null;
    const cuts = [(-reach - a) / (b - a), (reach - a) / (b - a)].sort((x, y) => x - y);
    const from = Math.max(0, cuts[0] ?? 0), to = Math.min(1, cuts[1] ?? 1);
    const at = (t: number) => station(p) + (station(q) - station(p)) * t;
    return from < to ? [at(from), at(to)] : null;
  };
  const lengthMm = station(wall.end);
  let least = Infinity;
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length];
    const on = q ? onWall(p, q) : null;
    if (!q || !on) return;
    const lo = Math.max(0, Math.min(...on)), hi = Math.min(lengthMm, Math.max(...on));
    if (hi - lo <= 1) return;
    const roofAt = (s: number) => roofTopAt(add(p, scale(sub(q, p), (s - station(p)) / (station(q) - station(p))))) ?? -Infinity;
    const bends = facets.flatMap((facet) => crossings(p, q, facet).map(station));
    const corners = wallProfileStretch(wall, lo, hi, wall.height);
    corners.slice(1).forEach((end, k) => {
      const start = corners[k];
      // A step in the wall has no length. The stretch on each side of it has its own top there.
      if (!start || end.atMm <= start.atMm) return;
      const at = (s: number, from: number, to: number) => from + ((to - from) * (s - start.atMm)) / (end.atMm - start.atMm);
      const stops = [start.atMm, ...bends.filter((s) => s > start.atMm && s < end.atMm).sort((x, y) => x - y), end.atMm];
      stops.slice(1).forEach((b, n) => {
        const a = stops[n] ?? b;
        if (b <= a) return;
        const tops = (["left", "center", "right"] as const).map((side): Line => {
          const [from, to] = [wallPointTopMm(start, side), wallPointTopMm(end, side)];
          return [levelMm + at(a, from, to), levelMm + at(b, from, to)];
        });
        // Read inside the stretch, so a bend at its end can't give the next plane's height.
        const [near, far] = [roofAt(a + (b - a) / 4), roofAt(b - (b - a) / 4)];
        if (Number.isFinite(near) && Number.isFinite(far)) {
          const roof: Line = [near - (far - near) / 2, far + (far - near) / 2];
          tops.push(roof);
          const base: Line = [levelMm + at(a, start.baseMm, end.baseMm), levelMm + at(b, start.baseMm, end.baseMm)];
          least = Math.min(least, lowestUnderBase(roof, base));
        }
        least = Math.min(least, lowestOfHighest(tops));
      });
    });
  });
  return Number.isFinite(least) ? least : null;
}

/** Heights at the two ends of a stretch, straight between them. */
type Line = readonly [number, number];

/** The least that the highest of these lines gets to. It is at an end, or where two of them cross. */
function lowestOfHighest(lines: readonly Line[]): number {
  const highest = (t: number) => Math.max(...lines.map(([from, to]) => from + (to - from) * t));
  const crossed = lines.flatMap((a, i) => lines.slice(i + 1).flatMap((b) => {
    const [before, after] = [a[0] - b[0], a[1] - b[1]];
    return before * after < 0 ? [before / (before - after)] : [];
  }));
  return Math.min(...[0, 1, ...crossed].map(highest));
}

/** A wall's base this close to the roof stands on it, mm. */
const STANDS_ON_MM = 1;

/** The lowest the roof gets where the wall's base is clear above it, or Infinity when the wall stands on the roof all along. */
function lowestUnderBase(roof: Line, base: Line): number {
  const gaps = [base[0] - roof[0] - STANDS_ON_MM, base[1] - roof[1] - STANDS_ON_MM] as const;
  const open = [0, 1].filter((t) => (gaps[t] ?? 0) > 0);
  if (open.length === 0) return Infinity;
  if (open.length === 1) open.push(gaps[0] / (gaps[0] - gaps[1]));
  return Math.min(...open.map((t) => roof[0] + (roof[1] - roof[0]) * t));
}

/** Where the line p to q meets the sides of a facet, so the roof's plane can change there. */
function crossings(p: Vec2, q: Vec2, facet: readonly Vec2[]): Vec2[] {
  const d = unit(sub(q, p));
  const off = (v: Vec2) => (v.x - p.x) * d.y - (v.y - p.y) * d.x;
  return facet.flatMap((u, i) => {
    const v = facet[(i + 1) % facet.length] ?? u;
    const [a, b] = [off(u), off(v)];
    if (Math.abs(a) <= 1) return [u];
    return a * b < 0 ? [add(u, scale(sub(v, u), a / (a - b)))] : [];
  });
}

/** A named scupper's clear opening. The cut is a little larger than the part that lines it, so the part's own size wins. */
export function scupperOpening(model: ModelState, opening: Opening, wall: Wall, wallTopMm: number | null, levelMm: number, roofMm: number, mark: string, sizeOf: (part: PartInstance, key: string) => unknown): ScupperOpening {
  const { elements } = model;
  const bottom = openingBottomOffsetMm(opening, elements);
  const sillMm = levelMm + bottom;
  const lining = liningOf(model, opening, wall, sillMm, sizeOf);
  // Permission to cut above a parapet can survive a change in its height. The cut must
  // actually reach the top at both faces and along its full width to be an open notch.
  const half = opening.width / 2;
  const notch = !lining && openingRunsPastTop(opening) &&
    wallProfileStretch(wall, opening.offset - half, opening.offset + half, wall.height)
      .every((point) => wallPointTopMm(point, "max") <= bottom + opening.height);
  return {
    id: opening.id, mark, roofMm, sizedBy: lining?.id ?? opening.id, sillMm: lining?.sillMm ?? sillMm, widthMm: lining?.widthMm ?? opening.width,
    // A notch cut through the top of the wall never fills, so it stays a weir.
    heightMm: lining?.heightMm ?? (notch ? Infinity : opening.height),
    wallTopMm,
    plain: opening.openingType === "opening" && elementTypeValue(elements, opening, OPENING_SHAPE_KEY) !== "round",
  };
}

/** Flow in gpm through one opening with the water `headMm` above its sill. */
function scupperGpm(widthMm: number, heightMm: number, headMm: number): number {
  const [b, h, head] = [widthMm / IN, heightMm / IN, headMm / IN];
  if (head <= 0 || h <= 0) return 0;
  return head <= h ? 2.9 * b * head ** 1.5 : 4.3 * b * h * Math.sqrt(head - h / 2);
}

export function standingWater(input: {
  readonly gpm: number | null;
  readonly rainfallInPerHr: number | null;
  readonly scuppers: readonly ScupperOpening[];
  readonly overflowDrains: number;
  /** The roof's lowest point, or null when its planes aren't known. */
  readonly lowMm: number | null;
  /** The top of the parapet above that point. */
  readonly parapetMm: number | null;
  /** The units the reasons are written in. */
  readonly units: UnitSystem;
}): StandingWater & { readonly overParapet: number | null } {
  const { gpm, scuppers, lowMm, parapetMm } = input;
  const metric = input.units === "metric";
  const mm = (value: number): Measure => measure("length", round(value, 1), "mm");
  const base = { flow: gpm === null ? null : measure("flow_liquid", round(gpm, 2), "gpm"), rainfallInPerHr: input.rainfallInPerHr, overParapet: null };
  const unknown = (why: string, stands: readonly ScupperStand[] = []) => ({ ...base, depth: null, load: null, heldBy: null, scuppers: stands, unknown: why });
  const known = (depthMm: number, heldBy: "scuppers" | "parapet", stands: readonly ScupperStand[], overParapet: number | null = null) =>
    ({ ...base, depth: mm(depthMm), load: measure("area_load", round(depthMm * PA_PER_MM, 0), "Pa"), heldBy, scuppers: stands, unknown: null, overParapet });

  if (scuppers.length === 0) {
    if (input.overflowDrains > 0) return unknown("The overflow is by drain. The depth over a drain comes from its maker's rating.");
    return parapetMm === null ? unknown("There is no overflow, and no parapet height is given.") : known(parapetMm, "parapet", []);
  }
  if (gpm === null) return unknown("No design rainfall is set.");
  const odd = scuppers.filter((s) => !s.plain);
  if (odd.length > 0) return unknown(`${odd.map((s) => s.mark).join(", ")}: only a plain rectangular opening can be worked out.`);
  const small = scuppers.filter((s) => s.widthMm < MIN_WIDTH_MM || s.heightMm < MIN_HEIGHT_MM);
  if (small.length > 0) return unknown(`${small.map((s) => s.mark).join(", ")}: the opening is smaller than ${metric ? "150 × 100 mm" : "6 × 4 in."}, the least FM 1-54 covers.`);
  // Where the roof stands above the sill, water has to clear the roof first.
  const open = scuppers.map((s) => ({ ...s, from: Math.max(s.sillMm, s.roofMm), clear: s.heightMm - Math.max(0, s.roofMm - s.sillMm) }));
  const buried = open.filter((s) => s.clear <= 0);
  if (buried.length > 0) return unknown(`${buried.map((s) => s.mark).join(", ")}: the roof covers the opening.`);
  const low = open.filter((s) => s.clear < MIN_HEIGHT_MM);
  if (low.length > 0) return unknown(`${low.map((s) => s.mark).join(", ")}: the roof covers part of the opening, and less than ${metric ? "100 mm" : "4 in."} is left clear, the least FM 1-54 covers.`);

  const apart = scuppers.filter((s) => s.wallTopMm === null);
  if (apart.length > 0) return unknown(`${apart.map((s) => s.mark).join(", ")}: no edge of the roof lies on that wall, so the lowest place water could go over it isn't known.`);

  // One level pool: find the water level at which the scuppers together take the rain.
  const takes = (levelMm: number): number => open.reduce((t, s) => t + scupperGpm(s.widthMm, s.clear, levelMm - s.from), 0);
  let below = Math.min(...open.map((s) => s.from)), above = below + 1;
  while (takes(above) < gpm) above = below + (above - below) * 2;
  for (let i = 0; i < 60; i++) {
    const half = (below + above) / 2;
    if (takes(half) < gpm) below = half;
    else above = half;
  }
  // The wall behind a scupper, or the parapet the caller gives, holds no more than its own height.
  const rimMm = Math.min(...open.map((s) => s.wallTopMm ?? Infinity), lowMm === null || parapetMm === null ? Infinity : lowMm + parapetMm);
  if (lowMm !== null && rimMm <= lowMm) return unknown("The wall holds no water above the roof's lowest point: its top is no higher, or its base is above the roof. Check the wall's height and base.");
  const levelMm = Math.min(above, rimMm);
  const stands = open.map((s): ScupperStand => {
    const head = Math.max(0, levelMm - s.from);
    return { id: s.id, sizedBy: s.sizedBy, aboveSill: mm(head), runs: head === 0 ? "dry" : head <= s.clear + 1e-6 ? "weir" : "orifice" };
  });
  if (lowMm === null) return unknown("The roof's lowest point isn't known.", stands);
  return above > rimMm ? known(rimMm - lowMm, "parapet", stands, above - lowMm) : known(above - lowMm, "scuppers", stands);
}
