// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * Concrete masonry units. A unit's actual size is its nominal size less one
 * mortar joint, which is arithmetic; its shells, webs, density and strength
 * belong to a maker or a unit specification, so the engineer states them with
 * a source. Bars are the ASTM A615 inch-pound sizes. All lengths in inches.
 */

export const COURSE_IN = 8;
/** A half-high unit with its joint. */
export const HALF_COURSE_IN = 4;
export const CELL_IN = 8;
export const MASONRY_THICKNESSES = [6, 8, 10, 12] as const;

export const masonryUnitSchema = z.strictObject({
  nominalThicknessIn: z.union([z.literal(6), z.literal(8), z.literal(10), z.literal(12)]),
  /** Least thickness of each face shell, and of each of a unit's three webs. */
  faceShellIn: z.number().finite().min(0.75).max(3),
  webIn: z.number().finite().min(0.5).max(3),
  /** Oven-dry density of the unit's concrete. Leave out and no weight is worked out. */
  densityPcf: z.number().finite().min(70).max(160).optional(),
  maker: z.string().trim().max(80).optional(),
  productId: z.string().trim().max(80).optional(),
  source: z.string().trim().min(3).max(200),
  revision: z.string().trim().max(60).optional(),
  status: z.enum(["verified", "unverified"]),
});
export type MasonryUnit = z.output<typeof masonryUnitSchema>;

export type MasonryUnitKind = "stretcher" | "corner" | "half" | "lintel" | "bond_beam" | "half_high" | "cut" | "precast_lintel";
export interface MasonryUnitSize {
  readonly kind: Exclude<MasonryUnitKind, "cut" | "precast_lintel">;
  readonly label: string;
  readonly nominalIn: readonly [thickness: number, height: number, length: number];
  readonly actualIn: readonly [thickness: number, height: number, length: number];
  readonly cells: number;
}

/** The shapes a wall of one thickness is laid in, nominal and actual. */
export function masonryUnitSizes(nominalThicknessIn: number, jointIn = 0.375): readonly MasonryUnitSize[] {
  const size = (kind: MasonryUnitSize["kind"], label: string, lengthIn: number, highIn = COURSE_IN): MasonryUnitSize => ({
    kind, label, cells: lengthIn / CELL_IN,
    nominalIn: [nominalThicknessIn, highIn, lengthIn], actualIn: [nominalThicknessIn - 0.375, highIn - jointIn, lengthIn - jointIn],
  });
  return [
    size("stretcher", "Standard unit", 16), size("corner", "Corner unit, plain end", 16), size("half", "Half unit", 8),
    size("lintel", "Lintel unit, U-shaped", 8), size("bond_beam", "Bond beam unit, webs cut down", 16), size("half_high", "Half-high unit", 16, HALF_COURSE_IN),
  ];
}

export interface Rebar { readonly size: number; readonly diameterIn: number; readonly areaIn2: number; readonly weightLbPerFt: number }
const BARS: readonly Rebar[] = ([[3, 0.375, 0.11, 0.376], [4, 0.5, 0.2, 0.668], [5, 0.625, 0.31, 1.043], [6, 0.75, 0.44, 1.502], [7, 0.875, 0.6, 2.044], [8, 1, 0.79, 2.67], [9, 1.128, 1, 3.4], [10, 1.27, 1.27, 4.303], [11, 1.41, 1.56, 5.313]] as const)
  .map(([size, diameterIn, areaIn2, weightLbPerFt]) => ({ size, diameterIn, areaIn2, weightLbPerFt }));
export const rebarOf = (size: number): Rebar | null => BARS.find((b) => b.size === size) ?? null;
/** Length a standard hook adds to a bar, along its centre line: the bend and the straight past it. Bend diameters of 6 db to No. 8 and 8 db over it. */
export function hookLengthIn(bar: Rebar, turnDeg: 90 | 180): number {
  const bend = ((bar.size <= 8 ? 6 : 8) + 1) * bar.diameterIn;
  return (Math.PI * bend * turnDeg) / 360 + (turnDeg === 90 ? 12 * bar.diameterIn : Math.max(4 * bar.diameterIn, 2.5));
}

/** The nearest sizes that land on the 8 in module, at or under and at or over the one asked for: a height in courses, a length face to face, or an opening between two faces. */
export function masonryModule(kind: "height" | "length" | "opening", sizeIn: number, jointIn = 0.375): { readonly underIn: number | null; readonly overIn: number; readonly modules: number; readonly onModule: boolean } {
  const add = kind === "height" ? 0 : kind === "length" ? -jointIn : jointIn;
  const n = (sizeIn - add) / CELL_IN;
  const [lo, hi] = [Math.floor(n + 1e-3), Math.max(1, Math.ceil(n - 1e-3))];
  return { underIn: lo < 1 ? null : lo * CELL_IN + add, overIn: hi * CELL_IN + add, modules: Math.max(1, Math.round(n)), onModule: Math.abs(n - Math.round(n)) * CELL_IN < 0.05 };
}
export const barSizeSchema = z.number().int().min(3).max(11);

/** A cell's clear length along the wall and across it, for a 16 in unit with three webs. */
export function cellSize(unit: Pick<MasonryUnit, "nominalThicknessIn" | "faceShellIn" | "webIn">, jointIn = 0.375): { readonly alongIn: number; readonly acrossIn: number } {
  return { alongIn: (16 - jointIn - 3 * unit.webIn) / 2, acrossIn: unit.nominalThicknessIn - 0.375 - 2 * unit.faceShellIn };
}

export interface MasonrySection {
  /** Per foot of wall. Net: mortared face shells and grouted cells with their webs. */
  readonly netAreaIn2: number;
  readonly netInertiaIn4: number;
  readonly netModulusIn3: number;
  /** From the average section, webs counted through the wall: what slenderness uses. */
  readonly radiusIn: number;
  readonly averageAreaIn2: number;
  readonly thicknessIn: number;
  /** Width of one grouted cell with the webs either side of it. */
  readonly groutedWidthIn: number;
}

/** Section properties per foot of wall. `groutedEveryIn`: spacing of single grouted cells; null for none; "solid" for every cell. */
export function masonrySection(unit: Pick<MasonryUnit, "nominalThicknessIn" | "faceShellIn" | "webIn">, groutedEveryIn: number | null | "solid", jointIn = 0.375): MasonrySection {
  const t = unit.nominalThicknessIn - 0.375;
  const cell = cellSize(unit, jointIn);
  const groutedWidthIn = cell.alongIn + 2 * unit.webIn;
  if (groutedEveryIn === "solid" || (groutedEveryIn !== null && groutedEveryIn <= CELL_IN)) {
    const a = 12 * t;
    return { netAreaIn2: a, netInertiaIn4: t ** 3, netModulusIn3: 2 * t * t, radiusIn: t / Math.sqrt(12), averageAreaIn2: a, thicknessIn: t, groutedWidthIn: CELL_IN };
  }
  const core = cell.acrossIn;
  const per = groutedEveryIn === null ? 0 : 12 / groutedEveryIn;
  const netAreaIn2 = 24 * unit.faceShellIn + groutedWidthIn * core * per;
  const shellI = (12 * (t ** 3 - core ** 3)) / 12;
  const netInertiaIn4 = shellI + (groutedWidthIn * core ** 3 * per) / 12;
  const webs = (3 * unit.webIn * 12) / 16;
  const averageAreaIn2 = 24 * unit.faceShellIn + (webs + cell.alongIn * per) * core;
  const avgI = shellI + ((webs + cell.alongIn * per) * core ** 3) / 12;
  return { netAreaIn2, netInertiaIn4, netModulusIn3: netInertiaIn4 / (t / 2), radiusIn: Math.sqrt(avgI / averageAreaIn2), averageAreaIn2, thicknessIn: t, groutedWidthIn };
}
