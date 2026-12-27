// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * Wood structural panel shear walls and diaphragms by the 2021 Special Design
 * Provisions for Wind and Seismic (ANSI/AWC SDPWS-2021): the pure part.
 *
 * What is computed here and what is not:
 *
 * - The nominal unit shear capacity (vn) and the apparent shear stiffness (Ga)
 *   are the engineer's, read from SDPWS Tables 4.3A, 4.2A or 4.2C for the
 *   assembly they state, each with its source. The tables are AWC's; they are
 *   not reproduced here, so nothing here can fill one in.
 * - The adjustments the standard makes to them are computed: the ASD and LRFD
 *   factors, the specific gravity adjustment, the unblocked factor, the aspect
 *   ratio factors and the 10d nail and inside hold-down factor.
 * - The aspect ratio limits and the construction conditions the standard puts
 *   on the assembly are checked against what is stated.
 * - The three-term deflection equations are worked out where every input they
 *   need is stated. A missing one is named, never taken as zero.
 *
 * Every rule names its section. Units are the standard's own: pounds, feet,
 * inches, plf, psi, kips/in.
 *
 * Perforated walls and force transfer around openings are in
 * `shear-wall-methods.ts`; cantilevered diaphragms, torsional irregularity,
 * story strength and story drift are here and in `lateral-stories.ts`.
 *
 * Not covered, and refused or left out: sheathing on both faces, other
 * sheathing materials, panels over gypsum, high-load diaphragms.
 */

export const SDPWS_RULE = "struct.sdpws_wood_structural_panels";
export const SDPWS_RULES = [{ family: "sdpws", edition: "2021", rule: SDPWS_RULE }] as const;

const source = z.string().trim().min(3).max(160);
const positive = (max: number) => z.number().finite().positive().max(max);

const nail = z.strictObject({
  /** As the table names it: "8d common", "10d common", "6d common". */
  size: z.string().trim().regex(/^(6|8|10)d (common|galvanized box|box)$/, "is a nail the wood structural panel tables name, such as \"8d common\""),
  edgeIn: positive(12),
  fieldIn: positive(24),
});
const chord = z.strictObject({ areaIn2: positive(500), ePsi: positive(5_000_000), source });
/** Specific gravity of the framing, NDS Table 12.3.3A. */
const g = z.strictObject({ value: z.number().finite().min(0.3).max(0.8), source });

export const sdpwsWallSchema = z.strictObject({
  panel: z.string().trim().min(2).max(60),
  thicknessIn: positive(1.5),
  nail,
  blocked: z.boolean(),
  studSpacingIn: positive(48),
  /** Nominal width of the framing at adjoining panel edges, inches: 2, 3, or two 2x (stated as 4). */
  edgeFramingIn: z.number().finite().min(1).max(8),
  g,
  /**
   * Nominal unit shear capacity vn from Table 4.3A. Where the wall is unblocked, Eq. 4.3-2 starts from the blocked
   * wall's vn for studs at 24 in and nails at 6 in along panel edges, whatever its own studs are.
   */
  nominal: z.strictObject({ plf: positive(5000), source }),
  /** Which face of the end post the hold-down is on. Table 4.3A footnote 10 needs it for 10d common nails. */
  holdDownFace: z.enum(["inside", "outside", "centered"]).optional(),
  /** Apparent shear stiffness Ga, with any footnote adjustment already in it. */
  ga: z.strictObject({ kipsPerIn: positive(500), source }).optional(),
  chord: chord.optional(),
  /** Eq. 4.3-1's Δa: the overturning anchorage's vertical deformation (slip, elongation, shrinkage) plus the compression deformation at the other end, at the induced unit shear. */
  anchorSlip: z.strictObject({ in: z.number().finite().nonnegative().max(4), source }).optional(),
});
export type SdpwsWall = z.infer<typeof sdpwsWallSchema>;

const directional = z.strictObject({
  plf: positive(5000),
  ga: positive(500).optional(),
  source,
  /** The table row's "minimum nominal width of nailed face" the vn was read for, inches: 2 or 3. */
  faceIn: z.union([z.literal(2), z.literal(3)]).optional(),
});
export const sdpwsDiaphragmSchema = z.strictObject({
  panel: z.string().trim().min(2).max(60),
  thicknessIn: positive(1.5),
  nail,
  blocked: z.boolean(),
  framingSpacingIn: positive(48),
  /** Nominal width of the framing and blocking at adjoining panel edges, inches. Close edge nailing needs 3 (4.2.8.1.1(3)). */
  edgeFramingIn: z.number().finite().min(1).max(8).optional(),
  /**
   * The same at the continuous adjoining panel edges (Figure 4B) where it is wider than at the staggered ones, which
   * edgeFramingIn then gives. 0 says that the layout has no continuous adjoining edge.
   */
  continuousEdgeFramingIn: z.number().finite().min(0).max(8).optional(),
  g,
  /** vn (and Ga) for load in each direction: the layout case depends on the direction (Tables 4.2A and 4.2C, footnote 6). */
  nominal: z.strictObject({ x: directional.optional(), y: directional.optional() }),
  chord: chord.optional(),
  /** Chord splices along the span: distance to the nearest support, and slip at the induced unit shear. An empty list says there are none. */
  splices: z.array(z.strictObject({ xFt: z.number().finite().nonnegative().max(500), slipIn: z.number().finite().nonnegative().max(2) })).max(12).optional(),
  maxDeflection: z.strictObject({ in: positive(24), source }).optional(),
});
export type SdpwsDiaphragm = z.infer<typeof sdpwsDiaphragmSchema>;

export type SdpwsBasis = "asd" | "strength";
export type SdpwsKind = "wind" | "seismic";

export interface Factor { readonly name: string; readonly value: number; readonly section: string }
export type Capacity =
  | { readonly ok: true; readonly plf: number; readonly factors: readonly Factor[]; readonly how: string }
  | { readonly ok: false; readonly why: string };

const round = (v: number, n = 3) => Number(v.toFixed(n));

/** §4.1.4: from nominal to ASD allowable (divide by 2.8 or 2.0) or LRFD resistance (times 0.50 or 0.80). */
export function designFactor(basis: SdpwsBasis, kind: SdpwsKind): Factor {
  if (basis === "asd") return kind === "seismic" ? { name: "ASD seismic 1/2.8", value: 1 / 2.8, section: "4.1.4" } : { name: "ASD wind 1/2.0", value: 1 / 2, section: "4.1.4" };
  return kind === "seismic" ? { name: "LRFD seismic 0.50", value: 0.5, section: "4.1.4" } : { name: "LRFD wind 0.80", value: 0.8, section: "4.1.4" };
}

/** Tables 4.3A, 4.2A and 4.2C, the specific gravity footnote: 1 − (0.5 − G), never more than 1. */
export const gravityFactor = (gv: number, table: string): Factor => ({ name: `specific gravity ${round(Math.min(1, 1 - (0.5 - gv)), 2)}`, value: Math.min(1, 1 - (0.5 - gv)), section: `${table} footnote on G` });

/** Table 4.3.3: the greatest height to width of a wood structural panel wall. */
export const wallAspectLimit = (blocked: boolean): number => (blocked ? 3.5 : 2);
/** §4.3.2.3: the most a perforated wall's sheathing may be counted for, and its greatest height. */
export const SDPWS_PERFORATED = { maxNominalPlf: 2435, maxHeightFt: 20 } as const;
/** §4.3.2.2(2). */
export const SDPWS_FTAO_MIN_PIER_FT = 2;
/** §4.2.6.1: a diaphragm edge no farther than this past its outer line is not held to the open front rules. */
export const OPEN_FRONT_EXEMPT_FT = 6;
/** Table 4.2.2: the greatest length to width of a wood structural panel diaphragm. */
export const diaphragmAspectLimit = (blocked: boolean): number => (blocked ? 4 : 3);

/** Table 4.3.5.3, by greatest stud spacing: nails at 6 in, and at 12 in, along intermediate framing. */
const C_UB: readonly { readonly stud: number; readonly at6: number; readonly at12: number }[] = [
  { stud: 12, at6: 1, at12: 0.8 },
  { stud: 16, at6: 0.8, at12: 0.6 },
  { stud: 20, at6: 0.6, at12: 0.5 },
  { stud: 24, at6: 0.5, at12: 0.4 },
];
export function unblockedFactor(studSpacingIn: number, fieldIn: number): Factor | null {
  const row = C_UB.find((r) => studSpacingIn <= r.stud + 1e-9);
  if (!row || fieldIn > 12 + 1e-9) return null;
  const value = fieldIn <= 6 + 1e-9 ? row.at6 : row.at12;
  return { name: `unblocked Cub ${value} on vn for studs at 24 in, nails at 6 in`, value, section: "4.3.5.3" };
}

/**
 * The factor for a wall steeper than 2:1. Alone in its line it takes §4.3.3.2's 1.25 − 0.125 h/b. Sharing a line, its
 * force is shared in proportion to capacity, which §4.3.5.5.1 exception 1 allows only with 2b/h in place of that.
 */
export function aspectFactor(aspect: number, sharesLine: boolean): Factor | null {
  if (aspect <= 2 + 1e-9) return null;
  return sharesLine
    ? { name: `2b/h ${round(2 / aspect)}`, value: 2 / aspect, section: "4.3.5.5.1 exception 1" }
    : { name: `aspect ratio ${round(1.25 - 0.125 * aspect)}`, value: 1.25 - 0.125 * aspect, section: "4.3.3.2" };
}

/** The factors on vn that don't depend on the load: what a line's force is shared by. */
export function wallAdjustments(w: SdpwsWall, aspect: number, sharesLine: boolean): { readonly ok: true; readonly factors: readonly Factor[]; readonly nominal: number } | { readonly ok: false; readonly why: string } {
  const factors: Factor[] = [];
  const sg = gravityFactor(w.g.value, "Table 4.3A");
  if (sg.value < 1) factors.push(sg);
  if (/^10d common$/.test(w.nail.size)) {
    if (!w.holdDownFace) return { ok: false, why: "state holdDownFace: Table 4.3A footnote 10 multiplies vn by 0.92 where 10d common nails meet a hold-down on the inside face of the end post" };
    if (w.holdDownFace === "inside") factors.push({ name: "inside hold-down 0.92", value: 0.92, section: "Table 4.3A footnote 10" });
  }
  if (!w.blocked) {
    const ub = unblockedFactor(w.studSpacingIn, w.nail.fieldIn);
    if (!ub) return { ok: false, why: "Table 4.3.5.3 has no factor for an unblocked wall with studs over 24 in or intermediate nails over 12 in on centre" };
    factors.push(ub);
  }
  if (aspect > wallAspectLimit(w.blocked) + 1e-9) return { ok: false, why: `its aspect ratio ${round(aspect, 2)} is over the ${wallAspectLimit(w.blocked)}:1 of Table 4.3.3 for ${w.blocked ? "a blocked" : "an unblocked"} wall` };
  const af = aspectFactor(aspect, sharesLine);
  if (af) factors.push(af);
  return { ok: true, factors, nominal: factors.reduce((v, f) => v * f.value, w.nominal.plf) };
}

const howText = (vn: number, factors: readonly Factor[]) => `vn ${vn} plf${factors.map((f) => ` x ${f.name} (${f.section})`).join("")}`;

export function wallCapacity(w: SdpwsWall, at: { readonly basis: SdpwsBasis; readonly kind: SdpwsKind; readonly aspect: number; readonly sharesLine: boolean }): Capacity {
  const adj = wallAdjustments(w, at.aspect, at.sharesLine);
  if (!adj.ok) return adj;
  const factors = [...adj.factors, designFactor(at.basis, at.kind)];
  return { ok: true, plf: factors.reduce((v, f) => v * f.value, w.nominal.plf), factors, how: howText(w.nominal.plf, factors) };
}

export function diaphragmCapacity(d: SdpwsDiaphragm, at: { readonly basis: SdpwsBasis; readonly kind: SdpwsKind; readonly dir: "x" | "y" }): Capacity {
  const n = d.nominal[at.dir];
  if (!n) return { ok: false, why: `no nominal unit shear is stated for load in ${at.dir}` };
  const sg = gravityFactor(d.g.value, d.blocked ? "Table 4.2A" : "Table 4.2C");
  const factors = [...(sg.value < 1 ? [sg] : []), designFactor(at.basis, at.kind)];
  return { ok: true, plf: factors.reduce((v, f) => v * f.value, n.plf), factors, how: howText(n.plf, factors) };
}

/** A condition of the assembly that isn't met (error) or can't be told from what is stated (warning). Either way the table's vn and Ga don't apply. */
export interface Condition { readonly code: string; readonly severity: "error" | "warning"; readonly message: string; readonly section: string }

/** Why a capacity or a stiffness read from the tables can't be used for this assembly, or null. */
export const conditionsRefusal = (cs: readonly Condition[]): string | null => (cs.length ? cs.map((c) => `${c.message} (SDPWS ${c.section})`).join("; ") : null);

/** §4.3.5.3, §4.3.6.1 and §4.3.7.1: what the standard asks of the assembly, against what is stated. */
export function wallConditions(w: SdpwsWall, at: { readonly heightFt: number; readonly sdc: string | null }): Condition[] {
  const out: Condition[] = [];
  const add = (code: string, severity: Condition["severity"], section: string, message: string) => out.push({ code, severity, section, message });
  if (w.nail.edgeIn > 6 + 1e-9) add("edge-nailing", "error", "4.3.7.1(2)", `panel edge nails at ${w.nail.edgeIn} in are over the 6 in maximum`);
  const field = w.thicknessIn > 7 / 16 + 1e-9 || w.studSpacingIn < 24 - 1e-9 ? 12 : 6;
  if (w.nail.fieldIn > field + 1e-9) add("field-nailing", "error", "4.3.7.1(3)", `intermediate nails at ${w.nail.fieldIn} in are over the ${field} in maximum for a ${w.thicknessIn} in panel on studs at ${w.studSpacingIn} in`);
  if (w.studSpacingIn > 24 + 1e-9) add("stud-spacing", "error", "4.3.7.1(6)", `studs at ${w.studSpacingIn} in are over the 24 in maximum`);
  if (w.edgeFramingIn < 2) add("edge-framing", "error", "4.3.6.1", "framing under 2 in nominal is not permitted");
  if (!w.blocked) {
    if (Math.abs(w.nail.edgeIn - 6) > 1e-9) add("unblocked-nailing", "error", "4.3.7.1(1)", `an unblocked wall is nailed at 6 in along supported edges, not ${w.nail.edgeIn} in`);
    if (at.heightFt > 16 + 1e-6) add("unblocked-height", "error", "4.3.5.3", `an unblocked wall may be at most 16 ft high; this one is ${round(at.heightFt, 1)} ft`);
  }
  if (w.edgeFramingIn < 3) {
    const why = w.nail.edgeIn <= 2 + 1e-9 ? "edge nails at 2 in" : /^10d common$/.test(w.nail.size) && w.nail.edgeIn <= 3 + 1e-9 ? "10d common edge nails at 3 in or less" : null;
    if (why) add("edge-framing", "error", "4.3.7.1(5)", `${why} needs 3 in nominal framing (or two fastened 2x members) at adjoining panel edges, and ${w.edgeFramingIn} in is stated`);
    else if (w.nominal.plf > 980) {
      if (at.sdc === null) add("sdc-unstated", "warning", "4.3.7.1(5)", `vn of ${w.nominal.plf} plf is over 980 plf: state the Seismic Design Category, since D, E and F need 3 in nominal framing at adjoining panel edges`);
      else if (/^[DEF]/.test(at.sdc)) add("edge-framing", "error", "4.3.7.1(5)", `vn of ${w.nominal.plf} plf is over 980 plf in Seismic Design Category ${at.sdc}: it needs 3 in nominal framing at adjoining panel edges, and ${w.edgeFramingIn} in is stated`);
    }
  }
  return out;
}

/**
 * §4.2.8.1.1: what the standard asks of the diaphragm's nailing, for load in one direction (vn is stated by direction).
 *
 * Item 3: 3 in nominal framing at adjoining panel edges under edge nails at 2-1/2 in or less, or 10d common at 3 in.
 * Its exception is for 10d common at 3 in only: 2 in framing may stay at the adjoining edges that are not continuous
 * where vn is held to the table's values for a 2 in nailed face. So both have to be stated: what is at the continuous
 * edges, and which row vn was read for.
 */
export function diaphragmConditions(d: SdpwsDiaphragm, dir: "x" | "y"): Condition[] {
  const out: Condition[] = [];
  const add = (code: string, severity: Condition["severity"], section: string, message: string) => out.push({ code, severity, section, message });
  if (d.nail.edgeIn > 6 + 1e-9) add("edge-nailing", "error", "4.2.8.1.1(2)", `panel edge nails at ${d.nail.edgeIn} in are over the 6 in maximum`);
  const field = d.framingSpacingIn >= 48 - 1e-9 ? 6 : 12;
  if (d.nail.fieldIn > field + 1e-9) add("field-nailing", "error", "4.2.8.1.1(2)", `intermediate nails at ${d.nail.fieldIn} in are over the ${field} in maximum for framing at ${d.framingSpacingIn} in`);

  const edge = d.edgeFramingIn;
  const continuous = d.continuousEdgeFramingIn;
  const face = d.nominal[dir]?.faceIn;
  const ITEM = "4.2.8.1.1(3)";
  if ((edge !== undefined && edge < 2) || (continuous !== undefined && continuous > 0 && continuous < 2)) {
    add("edge-framing", "error", ITEM, "framing under 2 in nominal is not permitted");
    return out;
  }
  const tight = d.nail.edgeIn <= 2.5 + 1e-9;
  const tenD = !tight && /^10d common$/.test(d.nail.size) && d.nail.edgeIn <= 3 + 1e-9;
  if (tight || tenD) {
    const need = `${tight ? "edge nails at 2-1/2 in or less" : "10d common edge nails at 3 in"} need 3 in nominal framing and staggered nails at adjoining panel edges`;
    if (edge === undefined) {
      add("edge-framing-unstated", "warning", ITEM, `${need}: state edgeFramingIn`);
      return out;
    }
    if (continuous !== undefined && continuous > 0 && continuous < 3) add("edge-framing", "error", ITEM, `${need}, and ${continuous} in is stated at the continuous edges`);
    else if (edge < 3 && tight) add("edge-framing", "error", ITEM, `${need}, and ${edge} in is stated`);
    else if (edge < 3) {
      if (continuous === undefined) add("edge-continuity-unstated", "warning", `${ITEM} exception`, `${need}; ${edge} in is allowed only at edges that are not continuous. State continuousEdgeFramingIn, the framing at the continuous adjoining edges (0 where there are none)`);
      if (face === undefined) add("nominal-face-unstated", "warning", `${ITEM} exception`, `with ${edge} in framing vn is limited to the table's values for a 2 in nailed face: state faceIn, the nailed face the vn for load in ${dir} was read for`);
    }
  }
  // Whatever the nailing, a vn read for a 3 in face is not this assembly's where a 2 in face is nailed.
  if (edge !== undefined && edge < 3 && face === 3) add("nominal-face", "error", tenD ? `${ITEM} exception` : "Table 4.2A", `the vn stated for load in ${dir} is for a 3 in nominal nailed face, and ${edge} in is stated at panel edges: use the table's value for 2 in`);
  return out;
}

/** Eq. 4.2-2 (Table 4.2.3), the free end of a uniformly loaded cantilever: 3vL'³/(EAW') + 0.5vL'/(1000Ga) + Σ(x'Δc)/W'. */
export function cantileverDeflection(d: SdpwsDiaphragm, at: { readonly dir: "x" | "y"; readonly vPlf: number; readonly lFt: number; readonly wFt: number }): DeflectionResult {
  const ga = d.nominal[at.dir]?.ga;
  const missing = [...(ga ? [] : [`ga for load in ${at.dir}`]), ...(d.chord ? [] : ["chord"]), ...(!d.splices ? ["splices (an empty list says there are none)"] : d.splices.length ? ["each splice's distance to the free end, which is not stated"] : [])];
  if (!ga || !d.chord || missing.length) return { ok: false, missing };
  const bending = (3 * at.vPlf * at.lFt ** 3) / (d.chord.ePsi * d.chord.areaIn2 * at.wFt);
  const shear = (0.5 * at.vPlf * at.lFt) / (1000 * ga);
  return { ok: true, bending, shear, slip: 0, total: bending + shear };
}

export interface Deflection {
  readonly ok: true;
  /** Inches, each term of the equation. */
  readonly bending: number;
  readonly shear: number;
  readonly slip: number;
  readonly total: number;
}
export type DeflectionResult = Deflection | { readonly ok: false; readonly missing: readonly string[] };

/**
 * Eq. 4.3-1: 8vh³/(EAb) + vh/(1000Ga) + hΔa/b. An unblocked wall's v is divided by Cub (§4.3.4.3), and its Ga is the
 * table's for studs at 24 in with nails at 6 and 12 in, which the stated source must say.
 */
export function wallDeflection(w: SdpwsWall, at: { readonly vPlf: number; readonly hFt: number; readonly bFt: number }): DeflectionResult {
  const missing = [...(w.ga ? [] : ["ga"]), ...(w.chord ? [] : ["chord"]), ...(w.anchorSlip ? [] : ["anchorSlip"])];
  const ub = w.blocked ? null : unblockedFactor(w.studSpacingIn, w.nail.fieldIn);
  if (!w.blocked && !ub) missing.push("an unblocked factor");
  if (!w.ga || !w.chord || !w.anchorSlip || missing.length) return { ok: false, missing };
  const v = at.vPlf / (ub?.value ?? 1);
  const bending = (8 * v * at.hFt ** 3) / (w.chord.ePsi * w.chord.areaIn2 * at.bFt);
  const shear = (v * at.hFt) / (1000 * w.ga.kipsPerIn);
  const slip = (at.hFt * w.anchorSlip.in) / at.bFt;
  return { ok: true, bending, shear, slip, total: bending + shear + slip };
}

/** Eq. 4.2-1 (Table 4.2.3), a uniformly loaded simple span: 5vL³/(8EAW) + 0.25vL/(1000Ga) + Σ(xΔc)/(2W). */
export function diaphragmDeflection(d: SdpwsDiaphragm, at: { readonly dir: "x" | "y"; readonly vPlf: number; readonly lFt: number; readonly wFt: number }): DeflectionResult {
  const ga = d.nominal[at.dir]?.ga;
  const missing = [...(ga ? [] : [`ga for load in ${at.dir}`]), ...(d.chord ? [] : ["chord"]), ...(d.splices ? [] : ["splices (an empty list says there are none)"])];
  if (!ga || !d.chord || !d.splices) return { ok: false, missing };
  const bending = (5 * at.vPlf * at.lFt ** 3) / (8 * d.chord.ePsi * d.chord.areaIn2 * at.wFt);
  const shear = (0.25 * at.vPlf * at.lFt) / (1000 * ga);
  const slip = d.splices.reduce((t, s) => t + s.xFt * s.slipIn, 0) / (2 * at.wFt);
  return { ok: true, bending, shear, slip, total: bending + shear + slip };
}
