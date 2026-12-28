// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { passes, type Check } from "../aci-concrete";
import { measure, say } from "../calc-words";
import { nds, temperatureFactors } from "../wood-beam";
import { issuesOf } from "./header-design";
import { citedTo, type NdsEdition } from "./nds-cite";
import { ndsBasisSchema, ndsRuleFor } from "./nds-edition";
import { sizesOf, sourceLine, woodValueSetSchema, type WoodSize, type WoodValueSet } from "./wood-materials";

/**
 * `struct.wood_stud`: allowable stress design of a wood stud, or a group of
 * studs side by side (jacks under a header), in concentric axial compression
 * only, to the NDS:
 *
 * - compression parallel to grain on the gross area, fc = P/A ≤ Fc' (3.6.3,
 *   3.7.1), with the column stability factor CP (Eq. 3.7-1);
 * - slenderness, le/d ≤ 50 (3.7.1.4);
 * - bearing of the stud ends on the plates, perpendicular to the plates'
 *   grain (3.10.2), with the bearing area factor (3.10.4) only where stated.
 *   The bearing length along the plate is the whole group's: the studs are
 *   taken as tight side by side, each bearing over its full thickness, so the
 *   plate sees one contiguous area. Studs with gaps between them are not one
 *   bearing and are checked one at a time (plies 1, with its share of load);
 *
 * What is not checked is refused, not ignored: bending from wind or an
 * eccentric load with the axial load (3.9) is outside this calc, so its input
 * must say there is none; a group of studs is checked only when sheathing or
 * blocking holds its weak axis, since a group free to buckle on its weak axis
 * is a built-up column (15.3) with its own factor; glulam is not designed.
 * Loads, end fixity, bracing and every factor are stated. Inches, pounds, psi.
 */

export const WOOD_STUD_CALC_ID = "struct.wood_stud";
/** 1.0.1: Cb takes the bearing length of the whole group, not one stud's. */
export const WOOD_STUD_VERSION = "1.0.1";
/** Below this bearing length along the grain, in inches, the bearing area factor applies (NDS 3.10.4). */
const CB_LENGTH_LIMIT_IN = 6;

/**
 * The bearing area factor Cb (NDS Eq. 3.10-2) for one contiguous bearing of
 * `lengthIn` along the plate's grain: (lb + 0.375)/lb under 6 in., when the
 * bearing is at least 3 in. from the plate's end; otherwise 1.
 */
export function bearingAreaFactor(lengthIn: number, clearOfEnd: boolean): number {
  return clearOfEnd && lengthIn < CB_LENGTH_LIMIT_IN ? (lengthIn + 0.375) / lengthIn : 1;
}

const needed = (what: string) => ({ error: `State ${what}` });
const wetFactor = z.number().finite().positive().max(1).optional();
const CD_PERMANENT = 0.9;
const SLENDERNESS_MAX = 50;

export const woodStudInputSchema = z.object({
  mark: z.string().trim().min(1).max(80).optional(),
  /** The project's NDS Code of Record. The design runs only for an edition it implements (2018 or 2024). */
  nds: ndsBasisSchema,
  values: woodValueSetSchema,
  /** Sawn lumber: the nominal size ("2x6"), dressed per PS 20. Composite lumber: give thickness_in and depth_in. */
  nominal: z.string().trim().max(20).optional(),
  thickness_in: z.number().finite().min(0.75).max(8).optional(),
  depth_in: z.number().finite().min(1.5).max(24).optional(),
  /** Studs side by side sharing the load (jacks under a header): 1 for a single stud. */
  plies: z.number().int().min(1).max(6).default(1),
  /** The stud's length between the plates, in inches. */
  length_in: z.number(needed("the stud's length between the plates, in inches")).finite().positive().max(480),
  /** Buckling length coefficient Ke for the strong axis (NDS Appendix G): 1.0 for ends held in place and free to rotate. */
  ke: z.number(needed("the buckling length coefficient Ke for the strong axis, NDS Appendix G (1.0 for pinned ends)")).finite().min(0.5).max(2.5),
  /** How the weak axis is held: by sheathing or blocking along its length, or at points a stated distance apart. */
  weak_axis: z.union([
    z.literal("braced_by_sheathing"),
    z.object({ unbraced_length_in: z.number().finite().positive().max(480), ke: z.number().finite().min(0.5).max(2.5) }).strict(),
  ], needed("how the weak axis is held: \"braced_by_sheathing\", or { unbraced_length_in, ke }")),

  dead_lbf: z.number(needed("the dead load on the stud (or the group), in lbf")).finite().min(0).max(1_000_000),
  live_lbf: z.number(needed("the live, roof live or snow load on the stud (or the group), in lbf (0 for none)")).finite().min(0).max(1_000_000),
  load_duration_factor: z.number(needed("the load duration factor CD for dead plus live (NDS Table 2.3.2)")).finite().min(0.9).max(1.6),
  /** Bending with the axial load is not designed here (NDS 3.9): state that there is none, or check 3.9 separately. */
  bending: z.literal("none", { error: "This calc checks axial compression only. Bending from wind, eccentricity or a side load with the axial load (NDS 3.9) is not designed here: check it separately and state bending: \"none\" only where there is none" }),

  /** The plates' design values, or "same_as_stud". */
  plate_values: z.union([z.literal("same_as_stud"), woodValueSetSchema], needed("the plates' design values, or \"same_as_stud\"")),
  /** Whether the bearing (the whole group's, for studs side by side) is at least 3 in. from the end of the plate (NDS 3.10.4): then Cb applies when it is under 6 in. long. */
  bearing_clear_of_plate_end: z.boolean(needed("whether the studs bear at least 3 in. from a plate end (bearing_clear_of_plate_end)")),

  wet_service: z.boolean().default(false),
  cm_fc: wetFactor,
  cm_fc_perp: wetFactor,
  cm_e: wetFactor,
  sustained_temperature_f: z.number().finite().max(150, "The temperature factors stop at 150 °F").default(100),
  incised: z.boolean().default(false),
}).strict().superRefine((v, ctx) => {
  const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  if (v.values.family === "glulam") bad("values", "Glulam columns are not designed here");
  if (typeof v.plate_values === "object" && v.plate_values.family === "glulam") bad("plate_values", "Glulam plates are not designed here");
  if (v.values.family === "sawn_lumber") {
    if (!v.nominal) bad("nominal", "State the stud's nominal size, for example 2x6");
    if (v.thickness_in !== undefined || v.depth_in !== undefined) bad("thickness_in", "Sawn studs take their dressed size from the nominal size: leave thickness_in and depth_in out");
  } else if (v.values.family !== "glulam") {
    if (v.nominal !== undefined) bad("nominal", "Composite lumber has no nominal size: give thickness_in and depth_in");
    if (v.thickness_in === undefined || v.depth_in === undefined) bad("thickness_in", "State the product's thickness_in and depth_in");
  }
  if (v.plies > 1 && v.weak_axis !== "braced_by_sheathing") bad("weak_axis", "A group of studs free to buckle on its weak axis is a built-up column (NDS 15.3), which this calc does not design. Brace the weak axis, or check it by hand");
  for (const key of ["cm_fc", "cm_fc_perp", "cm_e"] as const) {
    if (v.wet_service && v[key] === undefined) bad(key, "Wet service needs this CM from the source of the design values (1.0 when it gives no reduction)");
    if (!v.wet_service && v[key] !== undefined) bad(key, "Set wet_service to true to use a wet service factor");
  }
  if (v.incised && v.values.family !== "sawn_lumber") bad("incised", "The incising factors are for sawn dimension lumber");
  if (!(v.dead_lbf > 0 || v.live_lbf > 0)) bad("dead_lbf", "Give the stud some load");
});
export type WoodStudInput = z.input<typeof woodStudInputSchema>;
export type WoodStudParsed = z.output<typeof woodStudInputSchema>;

export interface WoodStudCase {
  readonly name: "D + L" | "D alone";
  readonly cd: number;
  readonly loadLb: number;
  readonly fc: number;
  /** Fc with every factor except CP. */
  readonly fcStar: number;
  readonly cp: number;
  readonly fcAllow: number;
}

export interface WoodStudResult {
  readonly mark: string;
  readonly size: WoodSize;
  readonly areaIn2: number;
  readonly factors: { readonly cmFc: number; readonly cmFcPerp: number; readonly cmE: number; readonly ctStrength: number; readonly ctE: number; readonly cf: number; readonly ciStrength: number; readonly ciE: number; readonly cb: number; readonly c: number };
  /** The axis that governs buckling: the larger of le1/d1 and le2/d2. */
  readonly axis: "strong" | "weak_braced" | "weak";
  readonly leIn: number;
  readonly dIn: number;
  readonly slenderness: number;
  readonly eminAdjusted: number;
  readonly fcE: number;
  readonly cases: readonly WoodStudCase[];
  readonly compression: WoodStudCase;
  readonly fcPerp: number;
  readonly fcPerpAllow: number;
  readonly checks: readonly Check[];
  readonly source: string;
  readonly plateSource: string;
  /** The NDS edition the design ran under, and its Code of Record source. */
  readonly nds: { readonly edition: NdsEdition; readonly source: string };
}

/** Column stability factor, Eq. 3.7-1. `c` is 0.8 for sawn lumber, 0.9 for structural composite lumber and glulam. */
export function columnStabilityFactor(fcE: number, fcStar: number, c: number): number {
  const a = fcE / fcStar;
  const half = (1 + a) / (2 * c);
  return half - Math.sqrt(half * half - a / c);
}

function sizeOf(i: WoodStudParsed): WoodSize | string {
  if (i.values.family === "sawn_lumber") {
    const { sizes, skipped } = sizesOf({ ...i.values, size_factors: { [i.nominal ?? ""]: i.values.size_factors[i.nominal ?? ""] ?? {} } }, [i.plies]);
    const size = sizes[0];
    if (!size) return skipped[0] ?? `"${i.nominal}" is not a sawn size this library knows`;
    if (size.sizeFactorFc === undefined) return `set ${i.values.id} gives no size factor CF on Fc for ${size.nominal}: state it, 1.0 where the table already includes it`;
    return size;
  }
  if (i.values.family === "glulam" || i.thickness_in === undefined || i.depth_in === undefined) return "glulam is not designed here";
  return { label: `${i.plies > 1 ? `${i.plies}-` : ""}${i.thickness_in}x${i.depth_in} ${i.values.family.toUpperCase()}`, setId: i.values.id, family: i.values.family, plies: i.plies, thicknessIn: i.thickness_in, depthIn: i.depth_in };
}

/** Design one stud or stud group. Returns the refusal reasons instead when the inputs are incomplete. */
export function woodStud(input: unknown): { readonly ok: true; readonly result: WoodStudResult } | { readonly ok: false; readonly missing: readonly string[] } {
  const parsed = woodStudInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, missing: issuesOf(parsed.error) };
  const i = parsed.data;
  const edition = ndsRuleFor(i.nds, WOOD_STUD_CALC_ID);
  if (!edition.ok) return { ok: false, missing: [`nds: ${edition.reason}`] };
  const size = sizeOf(i);
  if (typeof size === "string") return { ok: false, missing: [`values: ${size}`] };
  const set: WoodValueSet = i.values;
  if (set.family === "glulam") return { ok: false, missing: ["values: glulam is not designed here"] };
  const plate = i.plate_values === "same_as_stud" ? set : i.plate_values;
  if (plate.family === "glulam") return { ok: false, missing: ["plate_values: glulam is not designed here"] };

  const sawn = set.family === "sawn_lumber";
  const b = size.plies * size.thicknessIn;
  const d = size.depthIn;
  const area = b * d;
  const ct = temperatureFactors(i.sustained_temperature_f, i.wet_service);
  // The studs' thicknesses lie along the plate's grain, so b, all plies together, is the bearing length.
  const cb = bearingAreaFactor(b, i.bearing_clear_of_plate_end);
  const factors = {
    cmFc: i.cm_fc ?? 1, cmFcPerp: i.cm_fc_perp ?? 1, cmE: i.cm_e ?? 1,
    ctStrength: ct.strength, ctE: ct.e,
    cf: sawn ? size.sizeFactorFc ?? 1 : 1,
    ciStrength: i.incised ? 0.8 : 1, ciE: i.incised ? 0.95 : 1,
    cb,
    c: sawn ? 0.8 : 0.9,
  };
  const f = factors;
  const eminAdjusted = set.emin_psi * f.cmE * f.ctE * f.ciE;

  // Strong axis: buckling in the plane of the wall, across the depth d. Weak axis: across one stud's thickness, unless braced.
  const strong = { le: i.ke * i.length_in, d };
  const weak = i.weak_axis === "braced_by_sheathing" ? null : { le: i.weak_axis.ke * i.weak_axis.unbraced_length_in, d: size.thicknessIn };
  const governs = weak && weak.le / weak.d > strong.le / strong.d ? weak : strong;
  const axis: WoodStudResult["axis"] = governs === weak ? "weak" : weak ? "strong" : "weak_braced";
  const slenderness = governs.le / governs.d;
  const fcE = (0.822 * eminAdjusted) / slenderness ** 2;

  const caseOf = (name: WoodStudCase["name"], cd: number, loadLb: number): WoodStudCase => {
    const fcStar = set.fc_psi * cd * f.cmFc * f.ctStrength * f.cf * f.ciStrength;
    const cp = columnStabilityFactor(fcE, fcStar, f.c);
    return { name, cd, loadLb, fc: loadLb / area, fcStar, cp, fcAllow: fcStar * cp };
  };
  const cases = [
    caseOf("D + L", i.load_duration_factor, i.dead_lbf + i.live_lbf),
    ...(i.dead_lbf > 0 && i.load_duration_factor > CD_PERMANENT ? [caseOf("D alone", CD_PERMANENT, i.dead_lbf)] : []),
  ];
  const compression = cases.reduce((a, c) => (c.fc / c.fcAllow > a.fc / a.fcAllow ? c : a));
  const fcPerp = (i.dead_lbf + i.live_lbf) / area;
  // Fc-perp takes no load duration factor, and incising leaves it at 1.0 (Tables 4.3.1 and 4.3.8). The plates share the studs' service conditions.
  const fcPerpAllow = plate.fc_perp_psi * f.cmFcPerp * f.ctStrength * f.cb;

  const psi = (v: number) => measure(v, "psi", 0);
  const checks: Check[] = [
    { key: "compression", label: "Compression parallel to grain", utilisation: compression.fc / compression.fcAllow, cite: [nds("3.6.3", "compression stress on the gross section"), nds("3.7.1", "column stability factor CP, Eq. 3.7-1")], ...say((w) => w`fc ${psi(compression.fc)} psi vs Fc' ${psi(compression.fcAllow)} psi (${compression.name}, CD ${compression.cd}, CP ${compression.cp.toFixed(3)})`) },
    { key: "slenderness", label: "Column slenderness", utilisation: slenderness / SLENDERNESS_MAX, cite: [nds("3.7.1.4", "le/d at most 50")], ...say(() => `le/d ${slenderness.toFixed(1)} vs ${SLENDERNESS_MAX} (${axis === "weak" ? "weak axis" : "strong axis"})`) },
    { key: "plate_bearing", label: "Bearing on the plates", utilisation: fcPerp / fcPerpAllow, cite: [nds("3.10.2", "bearing perpendicular to grain on the net bearing area"), ...(f.cb > 1 ? [nds("3.10.4", "bearing area factor")] : [])], ...say((w) => w`fc-perp ${psi(fcPerp)} psi vs plate Fc-perp' ${psi(fcPerpAllow)} psi (Cb ${f.cb.toFixed(3)})`) },
  ];
  return citedTo(edition.edition, {
    ok: true as const,
    result: {
      mark: i.mark ?? "Stud", size, areaIn2: area, factors, axis, leIn: governs.le, dIn: governs.d, slenderness, eminAdjusted, fcE,
      cases, compression, fcPerp, fcPerpAllow, checks,
      source: sourceLine(set), plateSource: i.plate_values === "same_as_stud" ? "same as the studs" : sourceLine(plate),
      nds: { edition: edition.edition, source: edition.source },
    },
  });
}

export const studPasses = (r: WoodStudResult): boolean => r.checks.every(passes);

export const WOOD_STUD_NOT_CHECKED =
  "Not checked: bending with axial load (NDS 3.9), so out-of-plane wind on exterior studs needs its own check; built-up columns free to buckle on their weak axis (15.3); notches and bored holes (3.2.3, 4.4.3); the wall's racking and the plates in bending between studs; fasteners; fire design. Ft and tension uplift are not checked.";
