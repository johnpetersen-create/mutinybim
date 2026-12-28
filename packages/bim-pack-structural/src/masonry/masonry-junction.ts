// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { EDITION_RULES, editionOf, inEdition, masonryEditionSchema } from "./masonry-edition";
import { done, f0, f2, masonryDevelopmentIn, masonryMaterialSchema, non, open, pos, upTo, words, type MasonryCheck, type MasonryResult } from "./masonry-strength";
import { barSizeSchema, masonryUnitSchema, rebarOf } from "./masonry-units";

/**
 * Two masonry walls that meet and work together, TMS 402 5.1.1.2: bond beams
 * that cross the junction, with bars developed on both sides, and the shear
 * along it. The rule reads the same in the 2013 edition and the 2022 public
 * draft; the 2016 edition's own clause numbers were not compared.
 */
export const masonryJunctionSchema = z.strictObject({
  edition: masonryEditionSchema.optional(),
  unit: masonryUnitSchema, material: masonryMaterialSchema,
  /** The thinner of the two walls where they join, both grouted solid at the junction or only in their bond beams. */
  grout: z.enum(["solid", "partial"]),
  bond: z.enum(["running", "stack"]).default("running"),
  /** Height the two walls share. */
  heightIn: pos.max(720),
  /** Middles of the bond beams both walls have there, from the base. */
  beamsAtIn: z.array(non).max(90),
  bar: barSizeSchema, count: z.number().int().min(1).max(4),
  /** Straight past the junction, and whether a standard hook ends it, on the shorter side. */
  legIn: pos.max(240), hooked: z.boolean().default(false),
  /** Factored shear along the whole junction, up the wall. */
  shearLb: non,
  combination: words, loadSource: words,
});
export type MasonryJunctionInput = z.input<typeof masonryJunctionSchema>;

export function checkMasonryJunction(i: z.output<typeof masonryJunctionSchema>): MasonryResult | { readonly refused: string } {
  const edition = editionOf(i.edition), rules = EDITION_RULES[edition], bar = rebarOf(i.bar), m = i.material;
  if (!bar) return { refused: `No. ${i.bar} is not a bar size.` };
  if (i.bond !== "running") return { refused: "Walls that work together across a junction are in running bond, 5.1.1.2.1. Keep these apart, or lay them in running bond." };
  const at = [...i.beamsAtIn].filter((z) => z < i.heightIn).sort((a, b) => a - b);
  if (!at.length) return { refused: "No bond beam runs in both walls at the junction, so nothing crosses it." };
  // The base and the top count as ends with no bar, as they do for the wall's own shear bars.
  const stops = [0, ...at, i.heightIn], spacing = Math.max(...stops.slice(1).map((z, k) => z - (stops[k] ?? 0)));
  const area = i.count * bar.areaIn2, t = i.unit.nominalThicknessIn - 0.375;
  const cover = (t - bar.diameterIn) / 2, need = masonryDevelopmentIn(bar, m.fyPsi, m.fmPsi, cover), hook = i.hooked ? rules.hookDb(i.bar) * bar.diameterIn : 0;
  const width = i.grout === "solid" ? t : 2 * i.unit.faceShellIn, an = width * i.heightIn, root = Math.sqrt(m.fmPsi), g = i.grout === "solid" ? 1 : rules.partGrouted;
  const vnm = 2.25 * an * root, vns = 0.5 * at.length * area * m.fyPsi, most = 4 * an * root;
  const checks: MasonryCheck[] = [
    upTo("junction_spacing", "Bond beams across the junction: spacing", "detailing", spacing, 48, "in", "5.1.1.2.5", "The greatest height with none, the base and the top of the junction counted."),
    upTo("junction_area", "Bond beams across the junction: bars", "detailing", (0.1 * spacing) / 12, area, "in2", "5.1.1.2.5", `At least 0.1 in2 to each foot of height, in each beam, for ${f2(spacing)} in.`),
    upTo("junction_development", "Bars past the junction on each side", "detailing", need, i.legIn + hook, "in", "5.1.1.2.5", `Developed on both sides, with ${f2(cover)} in of cover${i.hooked ? ` and a hook counted as ${rules.hookDb(i.bar)} bar diameters` : ""}.`),
    upTo("junction_shear", "Shear along the junction", "strength", i.shearLb, 0.8 * Math.min(vnm + vns, most) * g, "lbf", "9.3.4.1.2", `Masonry ${f0(vnm)} lb and ${at.length} beams' bars ${f0(vns)} lb, times ${g}, capped at ${f0(most * g)} lb, with Mu/(Vu dv) taken as 1.0.${i.grout === "partial" ? " Only the face shells count." : ""}`),
  ];
  return inEdition(done(checks, { spacingIn: spacing, vnmLb: vnm, vnsLb: vns }), edition);
}

/** What stack bond asks of a wall, 4.5 (4.6 from 2022), 5.1.2 and 7.3.2, from the horizontal bars it is laid with. */
export interface StackBondInput {
  readonly edition?: string;
  /** Least horizontal steel over the wall's gross vertical section, and the greatest height with none. */
  readonly horizontalRatio: number; readonly spacingIn: number;
  /** Of the bond beams alone: joint reinforcement doesn't widen the compression zone of a bar. */
  readonly beamSpacingIn: number | null;
  readonly unitLengthIn: number; readonly thicknessIn: number;
  readonly openEnds: boolean; readonly grouted: boolean;
  /** The seismic wall type declared, when it is a shear wall. */
  readonly type?: "ordinary" | "intermediate" | "special";
}
export interface StackBondRead extends MasonryResult {
  /** The most wall one vertical bar may count in compression. */
  readonly widthPerBarIn: number;
  /** Unreinforced shear: psi of net area and the part of the axial load added to it, nominal strength and allowable stress. Null where the standard gives none. */
  readonly plainShear: { readonly nominalPsi: number; readonly allowablePsi: number; readonly axialPart: number } | null;
}
export function checkStackBond(i: StackBondInput): StackBondRead {
  const edition = editionOf(i.edition), special = i.type === "special";
  const checks: MasonryCheck[] = [
    upTo("stack_ratio", "Stack bond: horizontal steel", "detailing", special ? 0.0015 : 0.00028, i.horizontalRatio, "1", special ? "7.3.2.6" : "4.5", `Over the gross vertical section${special ? ", for a special shear wall" : ""}.`),
    upTo("stack_spacing", "Stack bond: horizontal steel spacing", "detailing", i.spacingIn, special ? 24 : 48, "in", special ? "7.3.2.6" : "4.5", "In bed joints or bond beams."),
  ];
  if (special) checks.push(i.openEnds && i.grouted ? upTo("stack_units", "Stack bond: units of a special shear wall", "detailing", 0, 1, "1", "7.3.2.6", "Open-end units, grouted solid.") : { ...open("stack_units", "Stack bond: units of a special shear wall", "detailing", "1", "7.3.2.6", "A special shear wall in stack bond is built of open-end units and grouted solid."), status: "over" });
  const base = inEdition(done(checks, {}), edition);
  const close = i.beamSpacingIn !== null && i.beamSpacingIn <= 48;
  return {
    ...base, widthPerBarIn: close ? Math.min(6 * i.thicknessIn, 72) : i.unitLengthIn,
    plainShear: !i.grouted ? null : i.openEnds ? { nominalPsi: 56, allowablePsi: 37, axialPart: 0.45 } : { nominalPsi: 23, allowablePsi: 15, axialPart: 0 },
  };
}
