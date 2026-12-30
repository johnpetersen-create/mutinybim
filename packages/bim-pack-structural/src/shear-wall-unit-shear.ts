import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { SHEAR_WALL_UNIT_SHEAR_CALC_ID, SHEAR_WALL_UNIT_SHEAR_CALC_VERSION } from "./shear-wall-unit-shear-id";
import { SHEAR_WALL_UNIT_SHEAR_REFERENCES } from "./shear-wall-unit-shear-references";

/**
 * `struct.shear_wall_unit_shear`: segmented shear wall-line unit shear,
 * overturning moment, dead-load counter-moment, and net hold-down tension.
 *
 * Across full-height shear wall segments of lengths L_i and heights h_i along
 * one wall line carrying total shear V (kip):
 *   v     = 1000 · V / Σ(L_i)                       (plf, uniform unit shear)
 *   V_i   = v · L_i / 1000                          (kip, segment shear)
 *   M_ot  = V_i · h_i = v · L_i · h_i / 1000        (kip·ft, overturning moment)
 *   M_r   = γ_D · w_D · L_i² / 2000                 (kip·ft, dead-load counter-moment when w_D and γ_D are given)
 *   T_hd  = max(0, (M_ot - M_r) / L_i)              (kip, net hold-down tension)
 *
 * No code factor or capacity is built in: dead_load_factor, unit_shear_cap_plf
 * and hold_down_cap_kip are sourced inputs. Missing optional capacities or dead
 * loads produce null with a "Not checked" warning, never a silent zero.
 */

export { SHEAR_WALL_UNIT_SHEAR_CALC_ID, SHEAR_WALL_UNIT_SHEAR_CALC_VERSION } from "./shear-wall-unit-shear-id";

const statics = (clause: string, detail: string): CalcCitation => ({
  source: "method",
  code: "Segmented shear wall statics",
  edition: null,
  clause,
  detail,
  text: `Segmented shear wall statics (${clause}): ${detail}`,
});

export const SHEAR_WALL_UNIT_SHEAR_CITE = statics("unit shear", "v = V / Σ(L_i) for segmented equal-unit-shear distribution along a wall line");
export const SHEAR_WALL_OVERTURNING_CITE = statics("overturning moment", "M_ot = v · L_i · h_i about the compression toe");
export const SHEAR_WALL_RESISTING_CITE = statics("dead-load counter-moment", "M_r = γ_D · w_D · L_i² / 2 for uniform dead load centered at L_i / 2");
export const SHEAR_WALL_HOLD_DOWN_CITE = statics("hold-down tension", "T_hd = max(0, (M_ot - M_r) / L_i) using full segment length L_i");

export const SHEAR_WALL_INPUTS_NOTE =
  "Inputs taken as given: story shear, segment dimensions, dead loads, dead-load factor and any capacities are supplied by the engineer; none are built in. Verify that loads, dead-load factor and capacities share the same basis (ASD or LRFD), and compare the result with a hand calculation from the same inputs (the calc's reference cases show three).";

export const SHEAR_WALL_SCOPE_NOTE =
  "Segmented shear wall unit shear and single-story hold-down tension only (lever arm = full segment length L_i): hold-down centerline inset, aspect-ratio capacity reduction, perforated/FTAO methods, anchor bolt spacing, compression chord checks, deflection, and multi-story cumulative overturning are not checked.";

const shearWallSegmentSchema = z
  .object({
    /** Segment mark or identifier (e.g. "SW-1"). */
    id: z.string().trim().min(1, "Give each shear wall segment a non-empty id").max(60),
    /** Full-height shear wall segment length L_i, ft. */
    length_ft: z.number().finite().positive().max(2000),
    /** Shear wall segment height h_i, ft. */
    height_ft: z.number().finite().positive().max(500),
    /** Optional service uniform dead load on top of the segment, plf. Requires dead_load_factor when > 0. */
    dead_load_plf: z.number().finite().min(0).max(1e6).optional(),
    /** Optional per-segment unit shear capacity, plf (overrides wall-line unit_shear_cap_plf if both given). */
    unit_shear_cap_plf: sourced(z.number().finite().positive().max(1e6)).optional(),
    /** Optional per-segment hold-down tension capacity, kip (overrides wall-line hold_down_cap_kip if both given). */
    hold_down_cap_kip: sourced(z.number().finite().positive().max(1e8)).optional(),
  })
  .strict();

export const shearWallUnitShearInputSchema = z
  .object({
    /** Total lateral shear force V delivered to the wall line, kip. */
    story_shear_kip: z.number().finite().positive().max(1e8),
    /** Dead-load overturning resistance factor γ_D (e.g. 0.6 per ASCE 7-22 §2.4.1 ASD or 0.9 per §2.3.1 LRFD). Required whenever any segment gives dead_load_plf > 0. */
    dead_load_factor: sourced(z.number().finite().min(0).max(2)).optional(),
    /** Optional wall-line default unit shear capacity, plf (overridden by a segment's own unit_shear_cap_plf). */
    unit_shear_cap_plf: sourced(z.number().finite().positive().max(1e6)).optional(),
    /** Optional wall-line default hold-down tension capacity, kip (overridden by a segment's own hold_down_cap_kip). */
    hold_down_cap_kip: sourced(z.number().finite().positive().max(1e8)).optional(),
    /** Optional label recording whether loads and capacities are on an ASD or LRFD basis (informational; no load scaling is applied). */
    load_basis: z.enum(["ASD", "LRFD"]).optional(),
    /** Full-height shear wall segments along the wall line (1 to 30). */
    segments: z.array(shearWallSegmentSchema).min(1, "Give at least one shear wall segment").max(30),
  })
  .strict()
  .superRefine((i, ctx) => {
    const seen = new Set<string>();
    let needsDeadFactor = false;
    i.segments.forEach((seg, idx) => {
      const norm = seg.id.toLowerCase();
      if (seen.has(norm)) {
        ctx.addIssue({ code: "custom", path: ["segments", idx, "id"], message: `Duplicate segment id "${seg.id}": give each segment a distinct id` });
      }
      seen.add(norm);
      if (seg.dead_load_plf !== undefined && seg.dead_load_plf > 0) needsDeadFactor = true;
    });
    if (needsDeadFactor && i.dead_load_factor === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["dead_load_factor"],
        message: "dead_load_factor (with its source, e.g. 0.6 from ASCE 7-22 §2.4.1 ASD or 0.9 from §2.3.1 LRFD) is required when any segment has dead_load_plf > 0",
      });
    }
  });

export type ShearWallUnitShearInput = z.input<typeof shearWallUnitShearInputSchema>;

export interface ShearWallSegmentResult {
  readonly index: number;
  readonly id: string;
  readonly lengthFt: number;
  readonly heightFt: number;
  readonly aspectRatio: number;
  readonly shearKip: number;
  readonly overturningMomentKipFt: number;
  /** Resisting dead-load counter-moment (kip·ft), or null when dead_load_plf was omitted for this segment. */
  readonly resistingMomentKipFt: number | null;
  /** Net hold-down tension (kip); unreduced M_ot/L when dead_load_plf was omitted, clamped at 0 when M_r ≥ M_ot. */
  readonly holdDownTensionKip: number;
  readonly deadLoadCredited: boolean;
  readonly shearUtilization: number | null;
  readonly holdDownUtilization: number | null;
}

export interface ShearWallUnitShearResult {
  readonly totalLengthFt: number;
  readonly unitShearPlf: number;
  readonly segments: readonly ShearWallSegmentResult[];
  readonly maxOverturningMomentKipFt: number;
  readonly maxHoldDownTensionKip: number;
  readonly governingSegment: string;
  /** Maximum shear utilization across all segments, or null if any segment lacks a shear capacity. */
  readonly maxShearUtilization: number | null;
  /** Maximum hold-down utilization across all segments, or null if any segment lacks a hold-down capacity. */
  readonly maxHoldDownUtilization: number | null;
}

/** Segmented shear wall arithmetic on plain numbers (kip, plf, ft). */
export function shearWallUnitShear(i: z.output<typeof shearWallUnitShearInputSchema>): ShearWallUnitShearResult {
  const totalLengthFt = i.segments.reduce((acc, s) => acc + s.length_ft, 0);
  const unitShearPlf = (i.story_shear_kip * 1000) / totalLengthFt;
  if (![totalLengthFt, unitShearPlf].every((n) => Number.isFinite(n) && n > 0)) throw new CalcRangeError();

  const gammaD = i.dead_load_factor?.value ?? 0;

  const segments: ShearWallSegmentResult[] = i.segments.map((seg, idx) => {
    const shearKip = (unitShearPlf * seg.length_ft) / 1000;
    const overturningMomentKipFt = shearKip * seg.height_ft;
    const aspectRatio = seg.height_ft / seg.length_ft;
    const deadLoadCredited = seg.dead_load_plf !== undefined;
    const resistingMomentKipFt = seg.dead_load_plf !== undefined ? (gammaD * seg.dead_load_plf * seg.length_ft * seg.length_ft) / 2000 : null;
    const netMoment = resistingMomentKipFt !== null ? overturningMomentKipFt - resistingMomentKipFt : overturningMomentKipFt;
    const holdDownTensionKip = Math.max(0, netMoment / seg.length_ft);

    const shearCap = seg.unit_shear_cap_plf ?? i.unit_shear_cap_plf;
    const hdCap = seg.hold_down_cap_kip ?? i.hold_down_cap_kip;
    const shearUtilization = shearCap ? unitShearPlf / shearCap.value : null;
    const holdDownUtilization = hdCap ? holdDownTensionKip / hdCap.value : null;

    const finiteCheck = [shearKip, overturningMomentKipFt, aspectRatio, holdDownTensionKip];
    if (resistingMomentKipFt !== null) finiteCheck.push(resistingMomentKipFt);
    if (shearUtilization !== null) finiteCheck.push(shearUtilization);
    if (holdDownUtilization !== null) finiteCheck.push(holdDownUtilization);
    if (!finiteCheck.every((n) => Number.isFinite(n)) || shearKip <= 0) throw new CalcRangeError();

    return {
      index: idx + 1,
      id: seg.id,
      lengthFt: seg.length_ft,
      heightFt: seg.height_ft,
      aspectRatio,
      shearKip,
      overturningMomentKipFt,
      resistingMomentKipFt,
      holdDownTensionKip,
      deadLoadCredited,
      shearUtilization,
      holdDownUtilization,
    };
  });

  const firstSeg = segments[0];
  if (!firstSeg) throw new CalcRangeError();
  let maxOverturningMomentKipFt = firstSeg.overturningMomentKipFt;
  let gov = firstSeg;
  for (const seg of segments) {
    if (seg.overturningMomentKipFt > maxOverturningMomentKipFt) maxOverturningMomentKipFt = seg.overturningMomentKipFt;
    if (seg.holdDownTensionKip > gov.holdDownTensionKip) gov = seg;
  }

  const shearUtils = segments.map((s) => s.shearUtilization);
  const hdUtils = segments.map((s) => s.holdDownUtilization);
  const maxShearUtilization = shearUtils.every((u): u is number => u !== null) ? Math.max(...shearUtils) : null;
  const maxHoldDownUtilization = hdUtils.every((u): u is number => u !== null) ? Math.max(...hdUtils) : null;

  return {
    totalLengthFt,
    unitShearPlf,
    segments,
    maxOverturningMomentKipFt,
    maxHoldDownTensionKip: gov.holdDownTensionKip,
    governingSegment: gov.id,
    maxShearUtilization,
    maxHoldDownUtilization,
  };
}

type Output = CalcOutput<ShearWallUnitShearResult>;

export function runShearWallUnitShear(i: z.output<typeof shearWallUnitShearInputSchema>): Output {
  const r = shearWallUnitShear(i);
  const deadFactorCite = i.dead_load_factor ? givenCite("γ_D", i.dead_load_factor, "code") : null;
  const lineShearCapCite = i.unit_shear_cap_plf ? givenCite("v_cap", i.unit_shear_cap_plf, "design_criteria") : null;
  const lineHdCapCite = i.hold_down_cap_kip ? givenCite("T_hd_cap", i.hold_down_cap_kip, "design_criteria") : null;

  const values: CalcValueRow[] = [
    { key: "total_length", label: "Total shear wall length ΣL", value: roundTo(r.totalLengthFt, 2), unit: "ft", cite: [SHEAR_WALL_UNIT_SHEAR_CITE] },
    { key: "unit_shear", label: "Wall-line unit shear v = V / ΣL", value: roundTo(r.unitShearPlf, 2), unit: "plf", cite: [SHEAR_WALL_UNIT_SHEAR_CITE] },
  ];

  const steps: CalcStepRow[] = [
    {
      label: "Wall-line unit shear",
      detail: `ΣL = ${roundTo(r.totalLengthFt, 2)} ft across ${r.segments.length} segment(s); v = 1,000 × ${i.story_shear_kip} kip / ${roundTo(r.totalLengthFt, 2)} ft = ${roundTo(r.unitShearPlf, 2)} plf`,
      cite: [SHEAR_WALL_UNIT_SHEAR_CITE],
    },
  ];

  const missingDead: string[] = [];
  const missingShearCap: string[] = [];
  const missingHdCap: string[] = [];
  const allCapCites: CalcCitation[] = [];

  i.segments.forEach((inputSeg, idx) => {
    const s = r.segments[idx];
    if (!s) return;
    const segShearCapCite = inputSeg.unit_shear_cap_plf ? givenCite(`v_cap (${s.id})`, inputSeg.unit_shear_cap_plf, "design_criteria") : lineShearCapCite;
    const segHdCapCite = inputSeg.hold_down_cap_kip ? givenCite(`T_hd_cap (${s.id})`, inputSeg.hold_down_cap_kip, "design_criteria") : lineHdCapCite;
    if (segShearCapCite) allCapCites.push(segShearCapCite);
    if (segHdCapCite) allCapCites.push(segHdCapCite);

    if (!s.deadLoadCredited) missingDead.push(s.id);
    if (s.shearUtilization === null) missingShearCap.push(s.id);
    if (s.holdDownUtilization === null) missingHdCap.push(s.id);

    const p = `seg_${s.index}`;
    const resistingCites = deadFactorCite ? [SHEAR_WALL_RESISTING_CITE, deadFactorCite] : [SHEAR_WALL_RESISTING_CITE];
    const hdCites = deadFactorCite ? [SHEAR_WALL_HOLD_DOWN_CITE, deadFactorCite] : [SHEAR_WALL_HOLD_DOWN_CITE];

    values.push(
      { key: `${p}_shear`, label: `${s.id} segment shear V`, value: roundTo(s.shearKip, 2), unit: "kip", cite: [SHEAR_WALL_UNIT_SHEAR_CITE] },
      { key: `${p}_overturning_moment`, label: `${s.id} overturning moment M_ot`, value: roundTo(s.overturningMomentKipFt, 2), unit: "kip.ft", cite: [SHEAR_WALL_OVERTURNING_CITE] },
      {
        key: `${p}_resisting_moment`,
        label: `${s.id} dead-load counter-moment M_r`,
        value: s.resistingMomentKipFt !== null ? roundTo(s.resistingMomentKipFt, 2) : null,
        unit: s.resistingMomentKipFt !== null ? "kip.ft" : null,
        cite: resistingCites,
      },
      { key: `${p}_hold_down_tension`, label: `${s.id} net hold-down tension T_hd`, value: roundTo(s.holdDownTensionKip, 2), unit: "kip", cite: hdCites },
      {
        key: `${p}_shear_utilization`,
        label: `${s.id} shear utilization`,
        value: s.shearUtilization !== null ? roundTo(s.shearUtilization, 3) : null,
        unit: s.shearUtilization !== null ? "ratio" : null,
        cite: segShearCapCite ? [SHEAR_WALL_UNIT_SHEAR_CITE, segShearCapCite] : [SHEAR_WALL_UNIT_SHEAR_CITE],
      },
      {
        key: `${p}_hold_down_utilization`,
        label: `${s.id} hold-down utilization`,
        value: s.holdDownUtilization !== null ? roundTo(s.holdDownUtilization, 3) : null,
        unit: s.holdDownUtilization !== null ? "ratio" : null,
        cite: segHdCapCite ? [SHEAR_WALL_HOLD_DOWN_CITE, segHdCapCite] : [SHEAR_WALL_HOLD_DOWN_CITE],
      },
    );

    const mrDetail =
      s.resistingMomentKipFt !== null
        ? `M_r = ${i.dead_load_factor?.value ?? 0} × ${inputSeg.dead_load_plf} × ${s.lengthFt}² / 2,000 = ${roundTo(s.resistingMomentKipFt, 2)} kip·ft`
        : "M_r not checked (no dead_load_plf)";
    steps.push({
      label: `Segment ${s.id} (L = ${s.lengthFt} ft, h = ${s.heightFt} ft)`,
      detail: `V = ${roundTo(s.shearKip, 2)} kip, M_ot = ${roundTo(s.overturningMomentKipFt, 2)} kip·ft, ${mrDetail} → T_hd = ${roundTo(s.holdDownTensionKip, 2)} kip`,
      cite: [SHEAR_WALL_OVERTURNING_CITE, ...hdCites],
    });
  });

  values.push(
    { key: "max_overturning_moment", label: "Maximum segment overturning moment", value: roundTo(r.maxOverturningMomentKipFt, 2), unit: "kip.ft", cite: [SHEAR_WALL_OVERTURNING_CITE] },
    { key: "max_hold_down_tension", label: "Governing hold-down tension T_hd", value: roundTo(r.maxHoldDownTensionKip, 2), unit: "kip", cite: deadFactorCite ? [SHEAR_WALL_HOLD_DOWN_CITE, deadFactorCite] : [SHEAR_WALL_HOLD_DOWN_CITE] },
    { key: "governing_segment", label: "Governing hold-down segment", value: r.governingSegment, unit: null, cite: [SHEAR_WALL_HOLD_DOWN_CITE] },
    {
      key: "max_shear_utilization",
      label: "Maximum wall-line shear utilization",
      value: r.maxShearUtilization !== null ? roundTo(r.maxShearUtilization, 3) : null,
      unit: r.maxShearUtilization !== null ? "ratio" : null,
      cite: [SHEAR_WALL_UNIT_SHEAR_CITE, ...allCapCites],
    },
    {
      key: "max_hold_down_utilization",
      label: "Maximum wall-line hold-down utilization",
      value: r.maxHoldDownUtilization !== null ? roundTo(r.maxHoldDownUtilization, 3) : null,
      unit: r.maxHoldDownUtilization !== null ? "ratio" : null,
      cite: [SHEAR_WALL_HOLD_DOWN_CITE, ...allCapCites],
    },
  );

  const issues: CalcIssueRow[] = [];
  if (missingDead.length > 0) {
    issues.push(
      notChecked(
        `dead_load_plf was not given for segment(s) ${missingDead.join(", ")}, so dead-load counter-moment M_r is not credited and hold-down tension is unreduced (M_ot / L).`,
      ),
    );
  }
  if (missingShearCap.length > 0) {
    issues.push(
      notChecked(
        `Unit shear capacity (unit_shear_cap_plf) was not given for segment(s) ${missingShearCap.join(", ")}, so wall-line shear utilization is not checked. Give unit_shear_cap_plf with its source.`,
      ),
    );
  }
  if (missingHdCap.length > 0) {
    issues.push(
      notChecked(
        `Hold-down capacity (hold_down_cap_kip) was not given for segment(s) ${missingHdCap.join(", ")}, so hold-down utilization is not checked. Give hold_down_cap_kip with its source.`,
      ),
    );
  }
  if (i.load_basis) {
    issues.push({ severity: "info", message: `Load basis recorded as ${i.load_basis} (inputs are used as entered; no load-factor conversion is applied).`, cite: [] });
  }
  issues.push({ severity: "info", message: SHEAR_WALL_SCOPE_NOTE, cite: [SHEAR_WALL_UNIT_SHEAR_CITE, SHEAR_WALL_HOLD_DOWN_CITE] });
  issues.push({ severity: "info", message: SHEAR_WALL_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

export const SHEAR_WALL_UNIT_SHEAR_EXAMPLE: ShearWallUnitShearInput = {
  story_shear_kip: 12,
  dead_load_factor: { value: 0.6, source: "ASCE 7-22 §2.4.1, ASD load combination 0.6D + 0.6W (example value)" },
  unit_shear_cap_plf: { value: 600, source: "AWC SDPWS Table 4.3A, wood structural panel shear wall (example value)" },
  hold_down_cap_kip: { value: 5.0, source: "Hold-down manufacturer catalog allowable tension (example value)" },
  load_basis: "ASD",
  segments: [
    { id: "SW-1", length_ft: 8, height_ft: 10, dead_load_plf: 500 },
    { id: "SW-2", length_ft: 16, height_ft: 10, dead_load_plf: 500 },
  ],
};

export const SHEAR_WALL_UNIT_SHEAR_CALC = defineCalc({
  id: SHEAR_WALL_UNIT_SHEAR_CALC_ID,
  version: SHEAR_WALL_UNIT_SHEAR_CALC_VERSION,
  domain: "struct",
  title: "Shear wall unit shear and hold-down tension",
  summary:
    "Segmented shear wall line statics: unit shear v = V/ΣL, overturning moment M_ot = v·L_i·h_i, dead-load counter-moment M_r = γ_D·w_D·L_i²/2, net hold-down tension T_hd = max(0, (M_ot - M_r)/L_i), and optional shear and hold-down utilization against sourced capacities (null with a Not checked warning when omitted).",
  codeFamily: null,
  needsModel: false,
  input: shearWallUnitShearInputSchema,
  example: SHEAR_WALL_UNIT_SHEAR_EXAMPLE,
  references: SHEAR_WALL_UNIT_SHEAR_REFERENCES,
  run: (input) => runShearWallUnitShear(input),
});
