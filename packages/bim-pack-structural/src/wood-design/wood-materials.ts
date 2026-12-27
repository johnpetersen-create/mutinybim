// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { lumberOf } from "../wood-framing/wall-framing-members";

/**
 * The wood material library: sets of reference design values that an engineer
 * states, each with the document it comes from.
 *
 * Nothing here is a built-in species, grade or product table, as with
 * `struct.wood_beam`. The NDS Supplement's tables are the American Wood
 * Council's publication, and a manufacturer's values are its own and change
 * with its evaluation report: neither is copied into this code. What is built
 * in is what can be checked without either of them:
 *
 * - the actual (dressed) sizes of sawn dimension lumber, from the American
 *   Softwood Lumber Standard (DOC PS 20) as the framing reads them
 *   ({@link lumberOf});
 * - which adjustment factors apply to which family, and the NDS formulas.
 *
 * General material properties (a species and grade under a grading agency's
 * rules) and manufacturer-specific ones (an LVL, PSL or LSL product, or a
 * proprietary glulam layup) are different set families: a manufacturer's set
 * must name the manufacturer, the product and its evaluation report or
 * literature, and carries its own sizes and volume factors.
 */

const psi = (symbol: string, what: string, min: number, max: number) =>
  z.number({ error: `State ${symbol}, ${what}, in psi` }).finite().min(min, `${symbol} is in psi: this looks too small`).max(max, `${symbol} is in psi: this looks too large`);

const text = (what: string, max = 200) => z.string({ error: `State ${what}` }).trim().min(1, `State ${what}`).max(max);

/** Where a set's values come from. A set with no source is refused. */
export const woodValueSourceSchema = z.looseObject({
  /** The document: for example a design value table's title, or an evaluation report's number. */
  document: text("the document the design values come from"),
  /** Its edition, revision or date. */
  edition: text("the edition, revision or date of that document", 80),
  /** The table, page or section within it. */
  table: text("the table, page or section the values are read from", 120),
  /** Anything the engineer wants on the calculation: a grading agency, a licence note, who checked the transcription. */
  note: z.string().trim().max(300).optional(),
});
export type WoodValueSource = z.output<typeof woodValueSourceSchema>;

/** Reference design values common to the families this library designs with, in psi. */
const referenceValues = {
  fb_psi: psi("Fb", "the reference bending design value", 100, 10_000),
  fv_psi: psi("Fv", "the reference shear design value parallel to grain", 20, 1_000),
  fc_psi: psi("Fc", "the reference compression design value parallel to grain", 100, 10_000),
  fc_perp_psi: psi("Fc-perp", "the reference compression design value perpendicular to grain", 50, 3_000),
  e_psi: psi("E", "the reference modulus of elasticity", 300_000, 4_000_000),
  emin_psi: psi("Emin", "the reference modulus of elasticity for beam and column stability", 100_000, 2_000_000),
};

/** Size factors for one sawn size, from the same table as the values: CF on Fb, and on Fc for columns. */
const sizeFactorRow = z.looseObject({ fb: z.number().finite().min(0.4).max(2).optional(), fc: z.number().finite().min(0.4).max(2).optional() });

const id = text("an id for this set of design values", 80);

/**
 * Visually or machine graded sawn dimension lumber (2 to 4 in. nominal thick)
 * of one species or species group and one grade. The size factors are keyed by
 * nominal size, "2x10", as the design value table gives them.
 */
export const sawnValueSetSchema = z.looseObject({
  id,
  family: z.literal("sawn_lumber"),
  species: text("the species or species group"),
  grade: text("the grade"),
  /** The grading rules agency, where the source names one. */
  grading_rules: z.string().trim().max(120).optional(),
  ...referenceValues,
  size_factors: z.record(z.string(), sizeFactorRow, { error: "State the size factors CF for each nominal size, from the same table as the values" }),
  source: woodValueSourceSchema,
});

/** A manufacturer's structural composite lumber product. Its sizes and volume factors are the manufacturer's. */
export const sclValueSetSchema = z.looseObject({
  id,
  family: z.enum(["lvl", "psl", "lsl"]),
  manufacturer: text("the manufacturer"),
  product: text("the product name and grade (for example its E rating)"),
  ...referenceValues,
  /** Thicknesses one ply is made in, in inches. */
  thicknesses_in: z.array(z.number().finite().min(0.75).max(8)).min(1, "State at least one thickness the product is made in"),
  /** Volume factor CV for each depth the product is made in, keyed by depth in inches ("11.875"). */
  volume_factors: z.record(z.string(), z.number().finite().min(0.4).max(1.5), { error: "State the volume factor CV for each depth, from the manufacturer" }),
  source: woodValueSourceSchema,
});

/**
 * Structural glued laminated timber of one stress class or combination. It is
 * recorded so a project can keep its values with their source; neither the
 * header nor the stud design here can use it yet (see `glulamNotDesigned`).
 */
export const glulamValueSetSchema = z.looseObject({
  id,
  family: z.literal("glulam"),
  /** The stress class or combination symbol. */
  combination: text("the stress class or combination symbol"),
  species: text("the species of the laminations"),
  /** Present for a proprietary layup. */
  manufacturer: z.string().trim().max(120).optional(),
  fbx_pos_psi: psi("Fbx+", "the reference bending design value, tension zone stressed in tension", 500, 5_000),
  fvx_psi: psi("Fvx", "the reference shear design value", 100, 500),
  fc_perp_x_psi: psi("Fc-perp,x", "the reference compression perpendicular to grain on the wide face of the laminations", 200, 1_500),
  ex_psi: psi("Ex", "the reference modulus of elasticity", 800_000, 2_600_000),
  ex_min_psi: psi("Ex,min", "the reference modulus of elasticity for stability", 400_000, 1_400_000),
  source: woodValueSourceSchema,
});

export const woodValueSetSchema = z.discriminatedUnion("family", [sawnValueSetSchema, sclValueSetSchema, glulamValueSetSchema], { error: "State the family: sawn_lumber, lvl, psl, lsl or glulam" });
export type WoodValueSet = z.output<typeof woodValueSetSchema>;
export type SawnValueSet = z.output<typeof sawnValueSetSchema>;
export type SclValueSet = z.output<typeof sclValueSetSchema>;

export const glulamNotDesigned =
  "Glued laminated timber is recorded but not designed here: struct.wood_beam has no glulam path (NDS chapter 5 factors, the glulam volume factor and its own citations). Check glulam by hand or with the manufacturer's software.";

/** The source as one line for a calculation sheet. */
export function sourceLine(set: WoodValueSet): string {
  const s = set.source;
  const what = set.family === "sawn_lumber" ? `${set.species} ${set.grade}` : set.family === "glulam" ? `${set.combination} ${set.species}${set.manufacturer ? `, ${set.manufacturer}` : ""}` : `${set.manufacturer} ${set.product}`;
  return `${what}: ${s.document}, ${s.edition}, ${s.table}${s.note ? ` (${s.note})` : ""}`;
}

/** One size a member can be made in, before any check. */
export interface WoodSize {
  /** "2-2x10" for plies of sawn lumber, "1.75x11.875 LVL" for composite lumber. */
  readonly label: string;
  readonly setId: string;
  readonly family: WoodValueSet["family"];
  readonly plies: number;
  readonly thicknessIn: number;
  readonly depthIn: number;
  /** The nominal size of sawn lumber. */
  readonly nominal?: string;
  /** CF on Fb, from the set. */
  readonly sizeFactorFb?: number;
  /** CF on Fc, from the set. */
  readonly sizeFactorFc?: number;
  readonly volumeFactor?: number;
}

const IN_PER_MM = 1 / 25.4;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Every size a set can be made in with the given ply counts: each nominal size
 * the set gives size factors for, or each thickness and depth of the product.
 * A nominal size this library has no dressed size for is left out, and named.
 */
export function sizesOf(set: WoodValueSet, plies: readonly number[]): { readonly sizes: readonly WoodSize[]; readonly skipped: readonly string[] } {
  const sizes: WoodSize[] = [];
  const skipped: string[] = [];
  if (set.family === "glulam") return { sizes, skipped: [glulamNotDesigned] };
  if (set.family === "sawn_lumber") {
    for (const [nominal, cf] of Object.entries(set.size_factors)) {
      const lumber = lumberOf(nominal);
      if (!lumber) { skipped.push(`${set.id}: "${nominal}" is not a sawn size this library knows the dressed size of (2x3 to 2x12, 3x and 4x)`); continue; }
      for (const n of plies) {
        sizes.push({
          label: n === 1 ? lumber.label : `${n}-${lumber.label}`, setId: set.id, family: set.family, plies: n, nominal: lumber.label,
          thicknessIn: r3(lumber.thicknessMm * IN_PER_MM), depthIn: r3(lumber.depthMm * IN_PER_MM),
          ...(cf.fb !== undefined ? { sizeFactorFb: cf.fb } : {}), ...(cf.fc !== undefined ? { sizeFactorFc: cf.fc } : {}),
        });
      }
    }
    return { sizes, skipped };
  }
  const name = set.family.toUpperCase();
  for (const t of set.thicknesses_in) {
    for (const [depthText, cv] of Object.entries(set.volume_factors)) {
      const depth = Number(depthText);
      if (!Number.isFinite(depth) || depth <= 0) { skipped.push(`${set.id}: the volume factor key "${depthText}" is not a depth in inches`); continue; }
      for (const n of plies) sizes.push({ label: `${n > 1 ? `${n}-` : ""}${t}x${depth} ${name}`, setId: set.id, family: set.family, plies: n, thicknessIn: t, depthIn: depth, volumeFactor: cv });
    }
  }
  return { sizes, skipped };
}
