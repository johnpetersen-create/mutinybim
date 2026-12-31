import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { DIAPHRAGM_SHEAR_CALC_ID, DIAPHRAGM_SHEAR_CALC_VERSION } from "./diaphragm-shear-id";
import { DIAPHRAGM_SHEAR_REFERENCES } from "./diaphragm-shear-references";

/**
 * `struct.diaphragm_shear`: simple-span flexible horizontal diaphragm shear
 * and chord force calculation between two shear-resisting wall/frame lines.
 *
 * Given either uniform lateral load w (plf) OR total diaphragm force F (kip)
 * over the entire loaded length, with depth B (ft). For supports at both ends:
 *   R = w·L / 2000 = F / 2                  (kip, end reaction at each support line)
 *   v = (1000·R) / B = w·L / (2·B)          (plf, unit shear at ends)
 *   M = w·L² / 8000 = F·L / 8               (kip·ft, maximum midspan moment)
 *   T = C = M / B                           (kip, maximum chord force)
 *
 * Capacities (v_cap_plf, chord_cap_kip) are optional sourced inputs. When
 * omitted, utilization is reported as null with a "Not checked" warning,
 * never as zero or a pass.
 */

export { DIAPHRAGM_SHEAR_CALC_ID, DIAPHRAGM_SHEAR_CALC_VERSION } from "./diaphragm-shear-id";

const statics = (clause: string, detail: string): CalcCitation => ({
  source: "method",
  code: "Two-support flexible diaphragm statics",
  edition: null,
  clause,
  detail,
  text: `Two-support flexible diaphragm statics (${clause}): ${detail}`,
});

export const DIAPHRAGM_REACTION_CITE = statics("end reaction", "R = w·L / 2 = F / 2 for a uniformly loaded simple-span diaphragm");
export const DIAPHRAGM_UNIT_SHEAR_CITE = statics("unit shear", "v = R / B = w·L / (2·B) across diaphragm depth B");
export const DIAPHRAGM_MOMENT_CITE = statics("midspan moment", "M = w·L² / 8 = F·L / 8 for a uniformly loaded simple-span diaphragm");
export const DIAPHRAGM_CHORD_CITE = statics("chord force", "T = C = M / B assuming chords at the diaphragm edges");
export const DIAPHRAGM_ASPECT_CITE = statics("aspect ratio", "span-to-depth ratio L / B");

export const DIAPHRAGM_SHEAR_INPUTS_NOTE =
  "Inputs taken as given: loads, span, depth and any allowable/factored capacities are supplied by the engineer; none are built in. Verify that loads and capacities share the same basis (ASD or LRFD), and compare the result with a hand calculation from the same inputs (the calc's reference cases show four).";

export const DIAPHRAGM_SHEAR_SCOPE_NOTE =
  "Span is the distance between supports. Enter the loaded overhang beyond each support (zero if omitted). Two supports with uniform load only. Outside this check: rigid-diaphragm torsion, multi-span continuity, collector/drag forces, diaphragm openings, diaphragm deflection, and code aspect-ratio limits are not checked.";

export const diaphragmShearInputSchema = z
  .object({
    /** Uniform distributed lateral load along span L, plf. Give either w_plf or f_kip, not both. */
    w_plf: z.number().finite().positive().max(1e6).optional(),
    /** Total lateral force on diaphragm span L, kip (equivalent w = 1,000 × F / loaded length plf). Give either w_plf or f_kip, not both. */
    f_kip: z.number().finite().positive().max(1e8).optional(),
    /** Diaphragm span L between lateral-resisting lines, ft. */
    span_ft: z.number().finite().positive().max(5000),
    /** Uniformly loaded length beyond each support, additional to span_ft. */
    left_overhang_ft: z.number().finite().nonnegative().max(5000).optional(),
    right_overhang_ft: z.number().finite().nonnegative().max(5000).optional(),
    /** Diaphragm depth B parallel to the lateral load, ft. */
    depth_ft: z.number().finite().positive().max(5000),
    /** Optional unit shear capacity (allowable or factored, matching the load basis), plf. */
    v_cap_plf: sourced(z.number().finite().positive().max(1e6)).optional(),
    /** Optional chord tension/compression capacity (allowable or factored, matching the load basis), kip. */
    chord_cap_kip: sourced(z.number().finite().positive().max(1e8)).optional(),
    /** Optional label recording whether loads and capacities are on an ASD or LRFD basis (informational; no load scaling is applied). */
    load_basis: z.enum(["ASD", "LRFD"]).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    const hasW = i.w_plf !== undefined;
    const hasF = i.f_kip !== undefined;
    if (!hasW && !hasF) {
      ctx.addIssue({ code: "custom", path: ["w_plf"], message: "Give either w_plf (plf) or f_kip (kip) for the diaphragm lateral load" });
    }
    if (hasW && hasF) {
      ctx.addIssue({ code: "custom", path: ["f_kip"], message: "Give either w_plf or f_kip, not both" });
    }
  });

export type DiaphragmShearInput = z.input<typeof diaphragmShearInputSchema>;

/** Two simple supports, with a uniform load over both projections and the central span.
 * x is measured from the left support. Cut just inside and outside each
 * support for shear. Between supports M reaches its peak where V = 0.
 * Keep reactions signed even if the resultant lies outside the supports.
 */
function uniformSpan(span: number, a: number, b: number, total: number) {
  const loaded = span + a + b;
  const q = total / loaded;
  const left = total * (span + a - b) / (2 * span);
  const right = total * (span + b - a) / (2 * span);
  const x = Math.max(0, Math.min(span, (span + a - b) * loaded / (2 * span) - a));
  const peak = left * x - q * (x + a) ** 2 / 2;
  const leftMoment = -q * a ** 2 / 2;
  const rightMoment = -q * b ** 2 / 2;
  const absMoment = Math.max(peak, -leftMoment, -rightMoment);
  const cuts = { outerLeft: q * a, outerRight: q * b, innerLeft: left - q * a, innerRight: right - q * b };
  // The two inner shears have opposite cut conventions and sum to qL.
  // The larger therefore also bounds the magnitude of either inner shear.
  const shear = Math.max(...Object.values(cuts));
  const governingCut = cuts.outerLeft === shear ? "outerLeft" : cuts.outerRight === shear ? "outerRight"
    : cuts.innerLeft === shear ? "innerLeft" : "innerRight";
  return { loaded, left, right, x, peak, leftMoment, rightMoment, absMoment, shear, governingCut } as const;
}

const OVERHANG = statics("loaded projections", "From equilibrium, RA = F(L+a-b)/(2L), RB = F-RA. Cut both sides of each support for peak |V|. Between supports M(x) = RA x - w(x+a)²/2. Compare the span peak with both negative support moments.");
export interface DiaphragmShearResult {
  readonly supportActions: ReturnType<typeof uniformSpan> | null;
  readonly loadInputKind: "w_plf" | "f_kip";
  readonly uniformLoadPlf: number;
  readonly totalForceKip: number;
  readonly endReactionKip: number;
  readonly unitShearPlf: number;
  readonly maxMomentKipFt: number;
  readonly chordForceKip: number;
  readonly aspectRatio: number;
  readonly shearUtilization: number | null;
  readonly chordUtilization: number | null;
}

/** Simple-span flexible diaphragm arithmetic on plain numbers (plf, kip, ft). */
export function diaphragmShear(i: z.output<typeof diaphragmShearInputSchema>): DiaphragmShearResult {
  const a = i.left_overhang_ft ?? 0;
  const b = i.right_overhang_ft ?? 0;
  const L = i.span_ft + a + b;
  const B = i.depth_ft;
  const loadInputKind: "w_plf" | "f_kip" = i.w_plf !== undefined ? "w_plf" : "f_kip";
  const uniformLoadPlf = i.w_plf !== undefined ? i.w_plf : ((i.f_kip ?? 0) * 1000) / L;
  const totalForceKip = i.f_kip !== undefined ? i.f_kip : ((i.w_plf ?? 0) * L) / 1000;
  const supportActions = a || b ? uniformSpan(i.span_ft, a, b, totalForceKip) : null;
  if (supportActions && !Object.values(supportActions).every((v) => typeof v === "string" || Number.isFinite(v))) throw new CalcRangeError();
  const endReactionKip = supportActions ? Math.max(supportActions.left, supportActions.right) : totalForceKip / 2;
  const unitShearPlf = ((supportActions?.shear ?? endReactionKip) * 1000) / B;
  const maxMomentKipFt = supportActions?.absMoment ?? (totalForceKip * L) / 8;
  const chordForceKip = maxMomentKipFt / B;
  const aspectRatio = i.span_ft / B;
  const shearUtilization = i.v_cap_plf ? unitShearPlf / i.v_cap_plf.value : null;
  const chordUtilization = i.chord_cap_kip ? chordForceKip / i.chord_cap_kip.value : null;

  const requiredPositive = [uniformLoadPlf, totalForceKip, endReactionKip, unitShearPlf, maxMomentKipFt, chordForceKip, aspectRatio];
  if (shearUtilization !== null) requiredPositive.push(shearUtilization);
  if (chordUtilization !== null) requiredPositive.push(chordUtilization);
  if (!requiredPositive.every((n) => Number.isFinite(n) && n > 0)) throw new CalcRangeError();

  return {
    supportActions,
    loadInputKind,
    uniformLoadPlf,
    totalForceKip,
    endReactionKip,
    unitShearPlf,
    maxMomentKipFt,
    chordForceKip,
    aspectRatio,
    shearUtilization,
    chordUtilization,
  };
}

type Output = CalcOutput<DiaphragmShearResult>;

export function runDiaphragmShear(i: z.output<typeof diaphragmShearInputSchema>): Output {
  const r = diaphragmShear(i);
  const actions = r.supportActions;
  const vCapCite = i.v_cap_plf ? givenCite("v_cap", i.v_cap_plf, "design_criteria") : null;
  const chordCapCite = i.chord_cap_kip ? givenCite("T_cap", i.chord_cap_kip, "design_criteria") : null;

  const sectionValues: CalcValueRow[] = actions ? [
    { key: "reaction_left", label: "Left reaction", value: roundTo(actions.left, 3), unit: "kip", cite: [OVERHANG] },
    { key: "reaction_right", label: "Right reaction", value: roundTo(actions.right, 3), unit: "kip", cite: [OVERHANG] },
    { key: "end_reaction", label: "Greater reaction", value: roundTo(r.endReactionKip, 3), unit: "kip", cite: [OVERHANG] },
    { key: "unit_shear", label: "Peak section shear per unit depth", value: roundTo(r.unitShearPlf, 2), unit: "plf", cite: [OVERHANG] },
    { key: "left_moment", label: "Left support moment", value: roundTo(actions.leftMoment, 3), unit: "kip.ft", cite: [OVERHANG] },
    { key: "right_moment", label: "Right support moment", value: roundTo(actions.rightMoment, 3), unit: "kip.ft", cite: [OVERHANG] },
    { key: "span_peak", label: "Maximum signed moment between supports", value: roundTo(actions.peak, 3), unit: "kip.ft", cite: [OVERHANG] },
    { key: "max_moment", label: "Governing absolute moment", value: roundTo(r.maxMomentKipFt, 3), unit: "kip.ft", cite: [OVERHANG] },
  ] : [
    { key: "end_reaction", label: "End reaction R = w·L / 2", value: roundTo(r.endReactionKip, 2), unit: "kip", cite: [DIAPHRAGM_REACTION_CITE] },
    { key: "unit_shear", label: "End unit shear v = R / B", value: roundTo(r.unitShearPlf, 2), unit: "plf", cite: [DIAPHRAGM_UNIT_SHEAR_CITE] },
    { key: "max_moment", label: "Maximum diaphragm moment M = w·L² / 8", value: roundTo(r.maxMomentKipFt, 2), unit: "kip.ft", cite: [DIAPHRAGM_MOMENT_CITE] },
  ];
  const values: CalcValueRow[] = [
    { key: "uniform_load", label: "Uniform lateral load w", value: roundTo(r.uniformLoadPlf, 2), unit: "plf", cite: [actions ? OVERHANG : DIAPHRAGM_REACTION_CITE] },
    { key: "total_force", label: "Total diaphragm force F", value: roundTo(r.totalForceKip, 2), unit: "kip", cite: [actions ? OVERHANG : DIAPHRAGM_REACTION_CITE] },
    ...sectionValues,
    { key: "chord_force", label: "Maximum chord force T = C = M / B", value: roundTo(r.chordForceKip, 2), unit: "kip", cite: [DIAPHRAGM_CHORD_CITE] },
    { key: "aspect_ratio", label: "Diaphragm aspect ratio L / B", value: roundTo(r.aspectRatio, 3), unit: "ratio", cite: [DIAPHRAGM_ASPECT_CITE] },
    {
      key: "shear_utilization",
      label: "Unit shear utilization v / v_cap",
      value: r.shearUtilization !== null ? roundTo(r.shearUtilization, 3) : null,
      unit: r.shearUtilization !== null ? "ratio" : null,
      cite: [actions ? OVERHANG : DIAPHRAGM_UNIT_SHEAR_CITE, ...(vCapCite ? [vCapCite] : [])],
    },
    {
      key: "chord_utilization",
      label: "Chord force utilization T / T_cap",
      value: r.chordUtilization !== null ? roundTo(r.chordUtilization, 3) : null,
      unit: r.chordUtilization !== null ? "ratio" : null,
      cite: chordCapCite ? [DIAPHRAGM_CHORD_CITE, chordCapCite] : [DIAPHRAGM_CHORD_CITE],
    },
  ];

  const loadLine =
    r.loadInputKind === "w_plf"
      ? `Given w = ${i.w_plf} plf over loaded length = ${actions?.loaded ?? i.span_ft} ft → F = w × loaded length / 1,000 = ${roundTo(r.totalForceKip, 2)} kip`
      : `Given F = ${i.f_kip} kip over loaded length = ${actions?.loaded ?? i.span_ft} ft → equivalent w = 1,000 × F / loaded length = ${roundTo(r.uniformLoadPlf, 2)} plf`;

  const steps: CalcStepRow[] = actions ? [
    { label: "Lateral load", detail: loadLine, cite: [OVERHANG] },
    { label: "Support lines", detail: `Span ${i.span_ft} ft, left projection ${i.left_overhang_ft ?? 0} ft, right projection ${i.right_overhang_ft ?? 0} ft`, cite: [OVERHANG] },
    { label: "Section envelope", detail: `Peak |V| = ${roundTo(actions.shear, 3)} kip. Maximum span moment at ${roundTo(actions.x, 3)} ft from left support. Chord force uses the greatest absolute moment.`, cite: [OVERHANG] },
  ] : [
    { label: "Lateral load", detail: loadLine, cite: [DIAPHRAGM_REACTION_CITE] },
    { label: "End reaction", detail: `R = F / 2 = ${roundTo(r.totalForceKip, 2)} / 2 = ${roundTo(r.endReactionKip, 2)} kip`, cite: [DIAPHRAGM_REACTION_CITE] },
    { label: "Unit shear", detail: `v = 1,000·R / B = ${roundTo(r.endReactionKip * 1000, 1)} lbf / ${i.depth_ft} ft = ${roundTo(r.unitShearPlf, 2)} plf`, cite: [DIAPHRAGM_UNIT_SHEAR_CITE] },
    { label: "Moment & chord", detail: `M = F·L / 8 = ${roundTo(r.maxMomentKipFt, 2)} kip·ft; T = C = M / B = ${roundTo(r.maxMomentKipFt, 2)} / ${i.depth_ft} = ${roundTo(r.chordForceKip, 2)} kip`, cite: [DIAPHRAGM_MOMENT_CITE, DIAPHRAGM_CHORD_CITE] },
  ];
  if (i.v_cap_plf && r.shearUtilization !== null && vCapCite) {
    steps.push({ label: "Shear utilization", detail: `v / v_cap = ${roundTo(r.unitShearPlf, 2)} / ${i.v_cap_plf.value} = ${roundTo(r.shearUtilization, 3)}`, cite: [actions ? OVERHANG : DIAPHRAGM_UNIT_SHEAR_CITE, vCapCite] });
  }
  if (i.chord_cap_kip && r.chordUtilization !== null && chordCapCite) {
    steps.push({ label: "Chord utilization", detail: `T / T_cap = ${roundTo(r.chordForceKip, 2)} / ${i.chord_cap_kip.value} = ${roundTo(r.chordUtilization, 3)}`, cite: [DIAPHRAGM_CHORD_CITE, chordCapCite] });
  }

  const issues: CalcIssueRow[] = [];
  if (actions && Math.min(actions.left, actions.right) < 0) {
    issues.push(notChecked("A support reaction reverses direction. Verify the load path and connection for reversal."));
  }
  if (r.shearUtilization === null) {
    issues.push(notChecked("Unit shear capacity (v_cap_plf) was not given, so diaphragm shear utilization is not checked. Give v_cap_plf with its source on the same load basis as the demand."));
  }
  if (r.chordUtilization === null) {
    issues.push(notChecked("Chord capacity (chord_cap_kip) was not given, so chord force utilization is not checked. Give chord_cap_kip with its source on the same load basis as the demand."));
  }
  if (i.load_basis) {
    issues.push({ severity: "info", message: `Load basis recorded as ${i.load_basis} (inputs are used as entered; no load-factor conversion is applied).`, cite: [] });
  }
  issues.push({ severity: "info", message: DIAPHRAGM_SHEAR_SCOPE_NOTE, cite: [actions ? OVERHANG : DIAPHRAGM_UNIT_SHEAR_CITE, DIAPHRAGM_CHORD_CITE] });
  issues.push({ severity: "info", message: DIAPHRAGM_SHEAR_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

export const DIAPHRAGM_SHEAR_EXAMPLE: DiaphragmShearInput = {
  w_plf: 400,
  span_ft: 60,
  depth_ft: 30,
  v_cap_plf: { value: 500, source: "AWC SDPWS Table 4.2A, blocked wood structural panel diaphragm (example value)" },
  chord_cap_kip: { value: 10, source: "Project chord splice calculation (example value)" },
  load_basis: "ASD",
};

export const DIAPHRAGM_SHEAR_CALC = defineCalc({
  id: DIAPHRAGM_SHEAR_CALC_ID,
  version: DIAPHRAGM_SHEAR_CALC_VERSION,
  domain: "struct",
  title: "Diaphragm unit shear and chord force",
  summary:
    "Flexible diaphragm with two supports and optional loaded overhangs: reactions, peak section shear per unit depth, maximum absolute moment, chord force T = C = M/B, aspect ratio L/B, and optional utilization against sourced shear and chord capacities (null with a Not checked warning when omitted).",
  codeFamily: null,
  needsModel: false,
  input: diaphragmShearInputSchema,
  example: DIAPHRAGM_SHEAR_EXAMPLE,
  references: DIAPHRAGM_SHEAR_REFERENCES,
  run: (input) => runDiaphragmShear(input),
});
