// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { fmt, passes, ratio, round, type CalcIssue, type CalcStep, type CalcValue, type Check } from "../aci-concrete";
import { nds } from "../wood-beam";
import { citedTo } from "../wood-design/nds-cite";
import { ndsBasisSchema, ndsRuleFor } from "../wood-design/nds-edition";
import { combinedValue, dowelBearingStrength, geometryFactor, groupActionFactor, headPullThrough, SMALL_DOWEL_IN, withdrawalPerInch, yieldValues, type YieldMode } from "./dowel";

/**
 * `struct.wood_connection`: a group of nails, wood screws, lag screws or
 * bolts joining two wood members, or a steel side plate to wood, by the 2018
 * NDS (allowable stress design): lateral yield limit, withdrawal, head
 * pull-through and the two together.
 *
 * The engineer states every property with its source: specific gravity,
 * bending yield strength, dimensions, distances and the load duration
 * factor. What the method cannot cover is refused, not approximated: wet or
 * unseasoned service without the wet service factors, structural composite
 * lumber without the maker's dowel bearing strength, distances under the
 * least the NDS allows, short penetration, nails withdrawn from end grain.
 */

export const WOOD_CONNECTION_CALC_ID = "struct.wood_connection";
export const WOOD_CONNECTION_VERSION = "1.1.0";

const needed = (what: string) => ({ error: `State ${what}` });
const pos = (what: string, max: number) => z.number(needed(what)).finite().positive().max(max);
const opt = (max: number) => z.number().finite().positive().max(max).optional();
const source = (what: string) => z.string(needed(what)).trim().min(3, `State ${what}`).max(300);

const wood = z.strictObject({
  material: z.enum(["sawn_or_glulam", "structural_composite_lumber", "steel"], needed("the member's material: sawn_or_glulam, structural_composite_lumber or steel (side member only)")),
  thickness_in: pos("the member's thickness along the fastener, in inches", 36),
  /** Specific gravity of sawn lumber or glulam, Table 12.3.3A. */
  specific_gravity: z.number().finite().min(0.3).max(0.75).optional(),
  /** The maker's equivalent (composite lumber) or the steel's dowel bearing strength. */
  dowel_bearing_psi: z.number().finite().min(500).max(150_000).optional(),
  property_source: source("where the member's specific gravity or dowel bearing strength comes from"),
  /** Between the load and the member's grain. */
  load_to_grain_deg: z.number(needed("the angle between the load and this member's grain, 0 to 90")).finite().min(0).max(90),
  /** For the group action factor. */
  e_psi: opt(31_000_000),
  gross_area_in2: opt(5_000),
});

export const woodConnectionInputSchema = z.strictObject({
  nds: ndsBasisSchema,
  mark: z.string().trim().min(1).max(80).optional(),
  fastener: z.strictObject({
    type: z.enum(["nail", "wood_screw", "lag_screw", "bolt"], needed("the fastener type: nail, wood_screw, lag_screw or bolt")),
    diameter_in: pos("the fastener's diameter, in inches", 1.0),
    /** Root diameter: used for wood and lag screws, and for a bolt with threads in the bearing. */
    root_diameter_in: opt(1.0),
    length_in: pos("the fastener's length under the head, in inches", 36),
    head_diameter_in: opt(3),
    /** Lag screws: the tapered tip, Appendix Table L2. */
    tip_length_in: opt(2),
    thread_length_in: opt(24),
    bending_yield_psi: z.number(needed("the fastener's bending yield strength Fyb, in psi")).finite().min(20_000).max(250_000),
    source: source("where the fastener's sizes and bending yield strength come from"),
  }),
  main: wood,
  side: wood,
  shear: z.enum(["single", "double"], needed("single or double shear")),
  installation: z.enum(["face", "end_grain", "toe_nail"], needed("how the fasteners go into the main member: face, end_grain or toe_nail")),
  rows: z.number(needed("the number of rows of fasteners")).int().min(1).max(20),
  per_row: z.number(needed("the number of fasteners in each row")).int().min(1).max(40),
  /** 1/4 in. and larger: the layout, along and across the load. */
  layout: z.strictObject({
    end_distance_in: pos("the end distance, in inches", 120),
    end_loading: z.enum(["tension", "compression"], needed("whether the fasteners bear toward the end (tension) or away from it (compression)")),
    spacing_in_row_in: opt(60),
    row_spacing_in: opt(60),
    /** Uneven rows: the largest spacing in a row, for sharing the load (11.3.6). Absent: spacing_in_row_in. */
    largest_spacing_in_row_in: opt(240),
    /** Uneven rows: how far apart the outermost fasteners are across the grain (12.5.1.3). Absent: from the spacings. */
    outer_across_grain_in: opt(240),
    loaded_edge_in: pos("the edge distance on the side the load acts toward, in inches", 60),
    unloaded_edge_in: pos("the other edge distance, in inches", 60),
    softwood: z.boolean(needed("whether the wood is a softwood")),
  }).optional(),
  /** Under 1/4 in.: the engineer's word that spacings keep the wood from splitting (12.1.6.5). */
  splitting_prevented: z.boolean().optional(),
  lateral_lb: z.number(needed("the lateral load on the whole connection, in pounds (0 for none)")).finite().min(0).max(1_000_000),
  withdrawal_lb: z.number(needed("the withdrawal load on the whole connection, in pounds (0 for none)")).finite().min(0).max(1_000_000),
  load_source: source("where the loads come from"),
  load_duration_factor: z.number(needed("the load duration factor CD, at most 1.6 for connections (11.3.2)")).finite().min(0.9).max(1.6, "CD is at most 1.6 for connections (11.3.2)"),
  service: z.enum(["dry", "other"], needed("the moisture service: dry (19 percent or less when made and in use) or other")),
  /** From Table 11.3.3, when service is other. */
  wet_factor_lateral: z.number().finite().positive().max(1).optional(),
  wet_factor_withdrawal: z.number().finite().positive().max(1).optional(),
}).superRefine((v, ctx) => {
  const bad = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const f = v.fastener;
  const threaded = f.type === "wood_screw" || f.type === "lag_screw";
  if (threaded && f.root_diameter_in === undefined) bad(["fastener", "root_diameter_in"], "State the root diameter: threaded fasteners bear on it (12.3.7)");
  if (f.root_diameter_in !== undefined && f.root_diameter_in > f.diameter_in) bad(["fastener", "root_diameter_in"], "The root is not larger than the diameter");
  if (f.type === "lag_screw" && f.tip_length_in === undefined) bad(["fastener", "tip_length_in"], "State the lag screw's tapered tip length (Appendix Table L2)");
  if (threaded && v.withdrawal_lb > 0 && f.thread_length_in === undefined) bad(["fastener", "thread_length_in"], "State the thread length without its tip: only threads in the main member hold in withdrawal");
  if ((f.type === "bolt" || f.type === "lag_screw") && f.diameter_in < SMALL_DOWEL_IN) bad(["fastener", "diameter_in"], "Bolts and lag screws are 1/4 in. and larger");
  if (f.type === "nail" && f.diameter_in >= SMALL_DOWEL_IN + 0.02) bad(["fastener", "diameter_in"], "This is larger than a nail the NDS tabulates");
  if (f.type === "bolt" && v.withdrawal_lb > 0) bad(["withdrawal_lb"], "A bolt is not a withdrawal fastener: check it in tension with its washer's bearing (struct.wood_bearing)");
  if (v.main.material === "steel") bad(["main", "material"], "The main member holds the fastener's point and is wood: put the steel plate as the side member");
  for (const who of ["main", "side"] as const) {
    const m = v[who];
    if (m.material === "sawn_or_glulam" && m.specific_gravity === undefined) bad([who, "specific_gravity"], "State the specific gravity (Table 12.3.3A) and its source");
    if (m.material !== "sawn_or_glulam" && m.dowel_bearing_psi === undefined) bad([who, "dowel_bearing_psi"], m.material === "steel" ? "State the steel's dowel bearing strength and its source" : "Composite lumber takes its maker's dowel bearing strength (12.3.3.3): state it with its source");
    if (m.material === "sawn_or_glulam" && m.dowel_bearing_psi !== undefined) bad([who, "dowel_bearing_psi"], "Leave this out for sawn lumber and glulam: it is worked out from the specific gravity");
  }
  if (v.main.material !== "steel" && v.withdrawal_lb > 0 && v.main.specific_gravity === undefined) bad(["main", "specific_gravity"], "Withdrawal needs the main member's specific gravity (for composite lumber, the maker's equivalent)");
  if (v.withdrawal_lb > 0 && v.side.material !== "steel" && (f.head_diameter_in === undefined || v.side.specific_gravity === undefined)) bad(["fastener", "head_diameter_in"], "With withdrawal, state the head diameter and the side member's specific gravity: the head can pull through first (12.2.5)");
  if (v.installation === "toe_nail" && (f.type !== "nail" || v.shear !== "single" || v.side.material === "steel")) bad(["installation"], "A toe-nail is a nail in single shear through a wood side member");
  if (v.installation === "end_grain" && v.withdrawal_lb > 0 && f.type !== "lag_screw") bad(["withdrawal_lb"], "Nails and wood screws are not loaded in withdrawal from end grain (12.2.2, 12.2.3)");
  if (f.diameter_in >= SMALL_DOWEL_IN) {
    if (!v.layout) bad(["layout"], "Fasteners 1/4 in. and larger need their end, edge and row distances (12.5.1)");
    else {
      if (v.per_row > 1 && v.layout.spacing_in_row_in === undefined) bad(["layout", "spacing_in_row_in"], "State the spacing between fasteners in a row");
      if (v.rows > 1 && v.layout.row_spacing_in === undefined) bad(["layout", "row_spacing_in"], "State the spacing between rows");
    }
    if (v.per_row > 1) for (const who of ["main", "side"] as const) if (v[who].e_psi === undefined || v[who].gross_area_in2 === undefined) bad([who, "e_psi"], "More than one fastener in a row shares load by the members' stiffness (11.3.6): state E and the gross area");
  } else if (v.splitting_prevented !== true) bad(["splitting_prevented"], "Under 1/4 in. the NDS sets no spacing table: confirm the edge, end and spacing distances keep the wood from splitting (12.1.5.7, 12.1.6.5)");
  if (v.service === "other" && (v.wet_factor_lateral === undefined || v.wet_factor_withdrawal === undefined)) bad(["wet_factor_lateral"], "State both wet service factors from Table 11.3.3");
  if (v.service === "dry" && (v.wet_factor_lateral !== undefined || v.wet_factor_withdrawal !== undefined)) bad(["service"], "Set service to other to use wet service factors");
  if (v.lateral_lb + v.withdrawal_lb <= 0) bad(["lateral_lb"], "Give the connection some load");
});
export type WoodConnectionInput = z.input<typeof woodConnectionInputSchema>;
export type WoodConnectionParsed = z.output<typeof woodConnectionInputSchema>;

export interface WoodConnectionResult {
  readonly count: number;
  readonly penetrationIn: number;
  readonly mainBearingIn: number;
  readonly sideBearingIn: number;
  readonly femPsi: number;
  readonly fesPsi: number;
  readonly z: number;
  readonly mode: YieldMode;
  readonly factors: { readonly cd: number; readonly cm: number; readonly cg: number; readonly cDelta: number; readonly ceg: number; readonly ctn: number };
  readonly zAdjusted: number;
  readonly withdrawalAdjusted: number | null;
  readonly pullThroughAdjusted: number | null;
  readonly checks: readonly Check[];
}
export type WoodConnectionOutcome = { readonly ok: true; readonly result: WoodConnectionResult } | { readonly ok: false; readonly refusals: readonly { readonly message: string; readonly clause: string }[] };

/** Group geometry is measured in each wood member’s axes before solving. */
export interface MeasuredLayout {
  readonly member: "main" | "side";
  readonly widestGap: number;
  readonly staggered: readonly { readonly count: number; readonly spacing: number }[];
}

/** The 12.5.1 geometry factor for a stated layout, or the distances that are under the least allowed. */
function geometryOf(i: WoodConnectionParsed, mainBearing: number, sideBearing: number, measured?: MeasuredLayout): { readonly factor: number; readonly refusals: { message: string; clause: string }[] } {
  const refusals: { message: string; clause: string }[] = [];
  const l = i.layout;
  const d = i.fastener.diameter_in;
  if (d < SMALL_DOWEL_IN || !l) return { factor: 1, refusals };
  // Each wood member has its own direction of load to grain; the layout is held to the stricter of the two.
  const members = measured ? [i[measured.member]] : [i.main, i.side].filter((m) => m.material !== "steel");
  const perp = members.some((m) => m.load_to_grain_deg > 0);
  const par = members.some((m) => m.load_to_grain_deg < 90);
  const bearing = i.side.material === "steel" ? mainBearing : Math.min(mainBearing, sideBearing * (i.shear === "double" ? 2 : 1));
  const slender = bearing / d;
  let factor = 1;
  const rate = (what: string, actual: number, least: number, full: number, clause: string) => {
    const v = geometryFactor(actual, least, full);
    if (v === null) refusals.push({ message: `The ${what} is ${fmt(actual)} in., under the least allowed ${fmt(least)} in.`, clause });
    else factor = Math.min(factor, v);
  };
  const ends = [
    ...(perp ? [{ least: 2, full: 4 }] : []),
    ...(par ? [l.end_loading === "compression" ? { least: 2, full: 4 } : l.softwood ? { least: 3.5, full: 7 } : { least: 2.5, full: 5 }] : []),
  ];
  for (const e of ends) rate("end distance", l.end_distance_in, e.least * d, e.full * d, "Table 12.5.1A");
  if (i.per_row > 1 && l.spacing_in_row_in !== undefined) rate("spacing in a row", l.spacing_in_row_in, 3 * d, 4 * d, "Table 12.5.1B");
  const least = (what: string, actual: number, need: number, clause: string) => { if (actual < need - 1e-9) refusals.push({ message: `The ${what} is ${fmt(actual)} in., under the least allowed ${fmt(need)} in.`, clause }); };
  const rowGap = l.row_spacing_in ?? 0;
  // Table 12.5.1C sets the edge minimum from the wider gap. For a
  // rectangular group parallel to the grain, any unexplained extra width
  // could be in just one gap. Measured layouts have the real maximum.
  const extra = members.some((m) => m.load_to_grain_deg === 0)
    ? Math.max(0, (l.outer_across_grain_in ?? 0) - rowGap * (i.rows - 1)) : 0;
  const edgeGap = measured?.widestGap ?? rowGap + extra;
  if (par) for (const [what, a] of [["loaded edge distance", l.loaded_edge_in], ["unloaded edge distance", l.unloaded_edge_in]] as const) least(what, a, slender <= 6 ? 1.5 * d : Math.max(1.5 * d, i.rows > 1 ? edgeGap / 2 : 0), "Table 12.5.1C");
  if (perp) { least("loaded edge distance", l.loaded_edge_in, 4 * d, "Table 12.5.1C"); least("unloaded edge distance", l.unloaded_edge_in, 1.5 * d, "Table 12.5.1C"); }
  if (i.rows > 1) {
    if (par) least("spacing between rows", rowGap, 1.5 * d, "Table 12.5.1D");
    if (perp) least("spacing between rows", rowGap, slender <= 2 ? 2.5 * d : slender >= 6 ? 5 * d : (5 * bearing + 10 * d) / 8, "Table 12.5.1D");
  }
  const spacing = l.spacing_in_row_in ?? 0;
  const largest = l.largest_spacing_in_row_in ?? spacing;
  if (largest < spacing) refusals.push({ message: "The largest spacing in a row cannot be less than the least spacing. Check the fastener layout.", clause: "11.3.6" });
  // The direct input describes a rectangular layout in axes along and across the load.
  // At least one gap is as large as the stated maximum. Project its width and the
  // distance between outer rows onto each wood member's own cross-grain axis.
  const along = i.per_row > 1 ? largest + (i.per_row - 2) * spacing : 0;
  const across = rowGap * (i.rows - 1);
  const inferred = measured ? 0 : Math.max(...members.map((m) => {
    const radians = m.load_to_grain_deg * Math.PI / 180;
    return along * Math.sin(radians) + across * Math.cos(radians);
  }));
  const outer = l.outer_across_grain_in ?? inferred;
  if (outer < inferred - 1e-9) refusals.push({ message: `The stated distance across the grain is ${fmt(outer)} in. but the row spacings require at least ${fmt(inferred)} in. Check the layout.`, clause: "12.5.1.3" });
  if (outer > 5 + 1e-9) refusals.push({ message: `The outer fasteners are ${fmt(outer)} in. apart across the grain: over 5 in. needs detailing for cross-grain shrinkage this calc does not check.`, clause: "12.5.1.3" });
  return { factor, refusals };
}

/** The checks on parsed inputs. Pure. */
export function woodConnection(i: WoodConnectionParsed): WoodConnectionOutcome {
  return solveConnection(i);
}

/**
 * Internal to the coordinate-based group solver. A longest row and a count of
 * rows need not form a rectangle. The group measured the actual outer distance
 * in this member's axes, even when it is zero. It checks each member in turn.
 */
export function woodConnectionFromPoints(i: WoodConnectionParsed, layout: MeasuredLayout): WoodConnectionOutcome {
  return solveConnection(i, layout);
}

function solveConnection(i: WoodConnectionParsed, measured?: MeasuredLayout): WoodConnectionOutcome {
  const f = i.fastener;
  const refusals: { message: string; clause: string }[] = [];
  const threaded = f.type === "wood_screw" || f.type === "lag_screw";
  const dBearing = threaded || (f.type === "bolt" && f.root_diameter_in !== undefined) ? f.root_diameter_in ?? f.diameter_in : f.diameter_in;
  const plies = i.shear === "double" ? 2 : 1;
  const cos30 = Math.cos(Math.PI / 6);
  // A toe-nail starts a third of its length up the side member and leans 30 degrees to it (12.1.6.3).
  const inSide = i.installation === "toe_nail" ? f.length_in / 3 : i.side.thickness_in;
  const reach = i.installation === "toe_nail" ? f.length_in * cos30 - f.length_in / 3 : f.length_in - i.side.thickness_in;
  const penetration = f.type === "bolt" ? i.main.thickness_in : i.shear === "double" ? i.main.thickness_in : Math.min(reach, i.main.thickness_in);
  const farSide = i.shear === "double" && f.type !== "bolt" ? f.length_in - i.side.thickness_in - i.main.thickness_in : i.side.thickness_in;
  if (f.type === "bolt" && f.length_in < i.main.thickness_in + plies * i.side.thickness_in) refusals.push({ message: `The bolt is ${fmt(f.length_in)} in. long and the members are ${fmt(i.main.thickness_in + plies * i.side.thickness_in)} in. thick.`, clause: "12.1.3" });
  const least = f.type === "lag_screw" ? 4 * f.diameter_in : 6 * f.diameter_in;
  if (f.type !== "bolt") {
    const through = i.shear === "double" ? Math.min(farSide, i.side.thickness_in) : penetration;
    // A lag screw's tapered tip does not count toward its least penetration.
    const held = f.type === "lag_screw" ? Math.min(through, (i.shear === "double" ? farSide : reach) - (f.tip_length_in ?? 0)) : through;
    if (held < least - 1e-9) refusals.push({ message: `The point goes ${fmt(Math.max(0, held))} in. into the member that holds it, under the least allowed ${fmt(least)} in. (${f.type === "lag_screw" ? 4 : 6} diameters).`, clause: f.type === "lag_screw" ? "12.1.4.6" : f.type === "wood_screw" ? "12.1.5.6" : "12.1.6.4" });
  }
  // The tapered tip bears half its length where the point stays inside the wood (12.3.5.3).
  const tip = f.type === "bolt" ? 0 : f.type === "lag_screw" ? f.tip_length_in ?? 0 : 2 * f.diameter_in;
  const pointInside = f.type !== "bolt" && i.shear === "single" && reach < i.main.thickness_in + tip;
  const mainBearing = f.type === "bolt" || i.shear === "double" ? i.main.thickness_in : pointInside ? Math.min(i.main.thickness_in, reach - tip / 2) : i.main.thickness_in;
  const sideBearing = i.shear === "double" && f.type !== "bolt" ? Math.min(i.side.thickness_in, farSide - tip / 2) : inSide;
  if (!(mainBearing > 0) || !(sideBearing > 0)) refusals.push({ message: "The fastener does not reach through the side member into the main member.", clause: "12.3.5" });
  const feOf = (m: WoodConnectionParsed["main"], endGrain: boolean) => m.dowel_bearing_psi ?? dowelBearingStrength(m.specific_gravity ?? 0, f.diameter_in, endGrain ? 90 : m.load_to_grain_deg);
  const femPsi = feOf(i.main, i.installation === "end_grain");
  const fesPsi = feOf(i.side, false);
  const geometry = geometryOf(i, Math.max(mainBearing, 0), Math.max(sideBearing, 0), measured);
  refusals.push(...geometry.refusals);
  if (refusals.length) return { ok: false, refusals };

  const thetaMax = Math.max(i.installation === "end_grain" ? 90 : i.main.load_to_grain_deg, i.side.material === "steel" ? 0 : i.side.load_to_grain_deg);
  const y = yieldValues({ shear: i.shear, diameterIn: dBearing, nominalIn: f.diameter_in, fybPsi: f.bending_yield_psi, mainBearingIn: mainBearing, sideBearingIn: sideBearing, femPsi, fesPsi, thetaMaxDeg: thetaMax });
  const sharing = (n: number, spacingIn: number) => groupActionFactor({
    n, spacingIn, diameterIn: f.diameter_in, metalSide: i.side.material === "steel",
    mainStiffness: (i.main.e_psi ?? 0) * (i.main.gross_area_in2 ?? 0),
    sideStiffness: (i.side.e_psi ?? 0) * (i.side.gross_area_in2 ?? 0),
  });
  let cg = sharing(i.per_row, i.layout?.largest_spacing_in_row_in ?? i.layout?.spacing_in_row_in ?? 0);
  // Adjacent staggered rows can act as one for Cg only. Keep the actual
  // row count and gaps for the spacing, edge and fastener-count checks.
  if (measured?.staggered.length) {
    for (const m of [i.main, i.side]) {
      if (!m.e_psi || !m.gross_area_in2) return { ok: false, refusals: [{ message: "Staggered rows acting together need E and the gross area of each member.", clause: "11.3.6" }] };
    }
    for (const pair of measured.staggered) cg = Math.min(cg, sharing(pair.count, pair.spacing));
  }
  const toe = i.installation === "toe_nail";
  const factors = {
    cd: i.load_duration_factor, cm: i.wet_factor_lateral ?? 1, cg, cDelta: geometry.factor,
    ceg: i.installation === "end_grain" ? 0.67 : 1, ctn: toe ? 0.83 : 1,
  };
  const zAdjusted = y.z * factors.cd * factors.cm * factors.cg * factors.cDelta * factors.ceg * factors.ctn;
  const count = i.rows * i.per_row;
  let withdrawalAdjusted: number | null = null;
  let pullThroughAdjusted: number | null = null;
  if (i.withdrawal_lb > 0) {
    const perInch = withdrawalPerInch(f.type, i.main.specific_gravity ?? 0, f.diameter_in) ?? 0;
    // Threads hold a screw; the whole penetration holds a nail, its tip included (12.2.3.1).
    const held = f.type === "nail" ? (toe ? f.length_in - f.length_in / 3 / cos30 : penetration) : Math.min(f.thread_length_in ?? 0, penetration - (f.type === "lag_screw" && pointInside ? tip : 0));
    withdrawalAdjusted = perInch * held * factors.cd * (toe ? 0.67 : i.wet_factor_withdrawal ?? 1) * (i.installation === "end_grain" ? 0.75 : 1);
    if (i.side.material !== "steel" && f.head_diameter_in !== undefined) pullThroughAdjusted = headPullThrough(i.side.specific_gravity ?? 0, f.head_diameter_in, i.side.thickness_in) * factors.cd * (i.wet_factor_withdrawal ?? 1);
  }

  const each = { lateral: i.lateral_lb / count, withdrawal: i.withdrawal_lb / count };
  const lb = (v: number) => `${fmt(v, 0)} lb`;
  const row = (key: string, label: string, demand: number, limit: number, words: string, cite: Check["cite"]): Check => ({ key, label, utilisation: demand / limit, words, cite });
  const checks: Check[] = [];
  if (i.lateral_lb > 0) checks.push(row("lateral", "Lateral load", each.lateral, zAdjusted, `${lb(each.lateral)} on each fastener vs Z' ${lb(zAdjusted)} (mode ${y.mode})`, [nds("12.3.1", "yield limit equations"), nds("Table 11.3.1", "connection adjustment factors")]));
  if (withdrawalAdjusted !== null) checks.push(row("withdrawal", "Withdrawal", each.withdrawal, withdrawalAdjusted, `${lb(each.withdrawal)} on each fastener vs W'p ${lb(withdrawalAdjusted)}`, [nds("12.2", "withdrawal design values")]));
  if (pullThroughAdjusted !== null) checks.push(row("pull_through", "Head pull-through", each.withdrawal, pullThroughAdjusted, `${lb(each.withdrawal)} on each head vs W'H ${lb(pullThroughAdjusted)}`, [nds("12.2.5", "fastener head pull-through")]));
  if (i.lateral_lb > 0 && withdrawalAdjusted !== null) {
    const alpha = (Math.atan2(each.withdrawal, each.lateral) * 180) / Math.PI;
    const limit = combinedValue(f.type, withdrawalAdjusted, zAdjusted, alpha);
    const demand = Math.hypot(each.lateral, each.withdrawal);
    checks.push(row("combined", "Lateral and withdrawal together", demand, limit, `${lb(demand)} at ${fmt(alpha, 0)} degrees to the surface vs ${lb(limit)}`, [nds("12.4", "combined lateral and withdrawal loads")]));
  }
  return { ok: true, result: { count, penetrationIn: penetration, mainBearingIn: mainBearing, sideBearingIn: sideBearing, femPsi, fesPsi, z: y.z, mode: y.mode, factors, zAdjusted, withdrawalAdjusted, pullThroughAdjusted, checks } };
}

export const WOOD_CONNECTION_NOTICE = "A design aid, not a finding of NDS compliance. Compare the loads, every stated property and each result with the project's own calculations before relying on it.";
export const WOOD_CONNECTION_NOT_CHECKED =
  "Not checked: the wood member itself (its net section, tear-out and shear at the fasteners, struct.wood_connected_member), tension across the grain (3.8.2), the steel plate, bolt tension and washers, sustained heat over 100 °F, fire, and movement of the joint. Sample or stated properties are not looked up: the engineer confirms them.";

type Citation = CalcValue["cite"][number];
const stated = (code: string, detail: string): Citation => ({ source: "design_criteria", code, edition: null, clause: "stated", detail, text: `${code}: ${detail}` });

/** The status a calc gives when it can't run: every reason, no number. */
export function refusedOutput(notice: string, status: "incomplete" | "refused", messages: readonly { readonly message: string; readonly cite?: readonly Citation[] }[]): CalcOutput<null> {
  return {
    values: [{ key: "passes", label: "Every check listed is within its limit", value: false, unit: null, cite: [] }, { key: "status", label: "Design status", value: status, unit: null, cite: [] }],
    steps: [],
    issues: [{ severity: "info", message: notice, cite: [] }, ...messages.map((m): CalcIssue => ({ severity: "error", message: m.message, cite: m.cite ?? [] }))],
    detail: null,
  };
}

export function runWoodConnection(raw: unknown): CalcOutput<WoodConnectionResult | null> {
  const p = woodConnectionInputSchema.safeParse(raw);
  if (!p.success) return refusedOutput(WOOD_CONNECTION_NOTICE, "incomplete", p.error.issues.map((x) => ({ message: `${x.path.join(".") || "input"}: ${x.message}` })));
  const i = p.data;
  const rule = ndsRuleFor(i.nds, WOOD_CONNECTION_CALC_ID);
  if (!rule.ok) return refusedOutput(WOOD_CONNECTION_NOTICE, "refused", [{ message: `nds: ${rule.reason}` }]);
  const o = woodConnection(i);
  if (!o.ok) return citedTo(rule.edition, refusedOutput(WOOD_CONNECTION_NOTICE, "refused", o.refusals.map((r) => ({ message: r.message, cite: [nds(r.clause, "fastener placement and penetration")] }))));
  const r = o.result;
  const worst = r.checks.reduce((a, c) => (c.utilisation > a.utilisation ? c : a));
  const failed = r.checks.filter((c) => !passes(c));
  const cites = [...new Map(r.checks.flatMap((c) => c.cite).map((c) => [c.text, c] as const)).values()];
  const props = [stated("Fastener", i.fastener.source), stated("Main member", i.main.property_source), stated("Side member", i.side.property_source)];
  const v = (key: string, label: string, value: CalcValue["value"], unit: CalcValue["unit"], cite: CalcValue["cite"]): CalcValue => ({ key, label, value, unit, cite });
  const F = r.factors;
  const values: CalcValue[] = [
    v("status", "Design status", failed.length ? "fails" : "passes", null, cites),
    v("nds_edition", "NDS edition (the project's Code of Record)", rule.edition, null, [stated("NDS Code of Record", rule.source)]),
    v("fasteners", "Fasteners", r.count, "1", [stated("Stated layout", `${i.rows} x ${i.per_row}`)]),
    v("penetration", "Penetration into the main member", round(r.penetrationIn, 3), "in", [nds("12.1", "fastener penetration")]),
    v("z_reference", "Reference lateral value Z, one fastener", round(r.z, 1), "lbf", [nds("12.3.1", "yield limit equations"), ...props]),
    v("yield_mode", "Yield mode that governs", r.mode, null, [nds("Table 12.3.1A", "yield limit equations")]),
    v("z_adjusted", "Adjusted lateral value Z', one fastener", round(r.zAdjusted, 1), "lbf", [nds("Table 11.3.1", "connection adjustment factors"), ...props]),
    ...(r.withdrawalAdjusted === null ? [] : [v("withdrawal_adjusted", "Adjusted withdrawal value, one fastener", round(r.withdrawalAdjusted, 1), "lbf", [nds("12.2", "withdrawal design values"), ...props])]),
    ...(r.pullThroughAdjusted === null ? [] : [v("pull_through_adjusted", "Adjusted head pull-through value, one fastener", round(r.pullThroughAdjusted, 1), "lbf", [nds("12.2.5", "fastener head pull-through"), ...props])]),
    ...r.checks.map((c) => v(`utilisation_${c.key}`, `${c.label}: demand ÷ limit`, ratio(c.utilisation), "1", c.cite)),
    v("governing", "Governing check", worst.label, null, worst.cite),
    v("max_utilisation", "Largest demand ÷ limit", ratio(worst.utilisation), "1", worst.cite),
    v("passes", "Every check listed here is within its limit", failed.length === 0, null, cites),
  ];
  const steps: CalcStep[] = [
    { label: "Loads", detail: `${fmt(i.lateral_lb, 0)} lb lateral and ${fmt(i.withdrawal_lb, 0)} lb withdrawal on ${r.count} fasteners, from ${i.load_source}`, cite: [stated("Stated loads", i.load_source)] },
    { label: "Dowel bearing", detail: `Fem ${fmt(r.femPsi, 0)} psi over ${fmt(r.mainBearingIn, 3)} in.; Fes ${fmt(r.fesPsi, 0)} psi over ${fmt(r.sideBearingIn, 3)} in.; Fyb ${fmt(i.fastener.bending_yield_psi, 0)} psi`, cite: [nds("Table 12.3.3", "dowel bearing strengths"), ...props] },
    { label: "Lateral value", detail: `Z = ${fmt(r.z, 1)} lb in mode ${r.mode}; CD ${fmt(F.cd)}, CM ${fmt(F.cm)}, Cg ${fmt(F.cg, 3)}, geometry ${fmt(F.cDelta, 3)}, end grain ${fmt(F.ceg)}, toe-nail ${fmt(F.ctn)}: Z' = ${fmt(r.zAdjusted, 1)} lb`, cite: [nds("12.3.1", "yield limit equations"), nds("Table 11.3.1", "connection adjustment factors")] },
    ...r.checks.map((c): CalcStep => ({ label: c.label, detail: c.words, cite: c.cite })),
  ];
  const issues: CalcIssue[] = [
    { severity: "info", message: WOOD_CONNECTION_NOTICE, cite: [] },
    { severity: "info", message: WOOD_CONNECTION_NOT_CHECKED, cite: [] },
    ...failed.map((c): CalcIssue => ({ severity: "error", message: `${i.mark ?? "Connection"}: ${c.label} is over its limit, ${c.words} (${fmt(c.utilisation * 100, 1)}%)`, cite: c.cite })),
  ];
  return citedTo(rule.edition, { values, steps, issues, detail: r });
}

/** Three 16d common nails, 2x to 2x. AWC tabulates 141 lb for each at G 0.50 with 10 diameters of penetration. */
export const WOOD_CONNECTION_EXAMPLE: WoodConnectionInput = {
  nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" },
  mark: "Rafter heel",
  fastener: { type: "nail", diameter_in: 0.162, length_in: 3.5, bending_yield_psi: 90_000, source: "SAMPLE: 16d common nail, NDS Appendix Table L4 and Table 12N" },
  main: { material: "sawn_or_glulam", thickness_in: 3.5, specific_gravity: 0.5, property_source: "SAMPLE: NDS Table 12.3.3A", load_to_grain_deg: 0 },
  side: { material: "sawn_or_glulam", thickness_in: 1.5, specific_gravity: 0.5, property_source: "SAMPLE: NDS Table 12.3.3A", load_to_grain_deg: 0 },
  shear: "single",
  installation: "face",
  rows: 1,
  per_row: 3,
  splitting_prevented: true,
  lateral_lb: 400,
  withdrawal_lb: 0,
  load_source: "SAMPLE load",
  load_duration_factor: 1.15,
  service: "dry",
};

export const WOOD_CONNECTION_CALC = defineCalc({
  id: WOOD_CONNECTION_CALC_ID,
  version: WOOD_CONNECTION_VERSION,
  domain: "struct",
  title: "Wood connection (NDS 2018 or 2024, ASD)",
  summary:
    "Nails, wood screws, lag screws or bolts joining wood to wood, or a steel side plate to wood, by the NDS, 2018 or 2024: the yield limit equations in single or double shear, withdrawal, head pull-through and the combined load, with the duration, wet service, group action, geometry, end grain and toe-nail factors. The engineer states the loads, specific gravities, bending yield strength, sizes and distances with their sources. Too little penetration, distances under the least allowed, end-grain withdrawal of nails and an edition this calc has no rules for are refused.",
  codeFamily: null,
  needsModel: false,
  input: woodConnectionInputSchema,
  example: WOOD_CONNECTION_EXAMPLE,
  run: (input) => runWoodConnection(input),
});
