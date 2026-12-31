// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { SEISMIC_DRIFT_CALC_ID, SEISMIC_DRIFT_CALC_VERSION } from "./seismic-drift-id";
import { SEISMIC_DRIFT_REFERENCES } from "./seismic-drift-references";

/**
 * `struct.asce7_seismic_drift`: story drift amplification and allowable drift
 * check (ASCE/SEI 7-22 §12.8.6, Eq. 12.8-15 & Table 12.12-1) plus P-Delta
 * stability coefficient and drift amplification check (§12.8.7, Eq. 12.8-16 &
 * Eq. 12.8-17) (#76, #2318).
 *
 * Every code/table coefficient (`cd`, `ie`, optional `allowable_drift_ratio`
 * and optional `beta`) comes in with its explicit `{ value, source }`: none
 * are hardcoded from tables silently. When `beta` is omitted, it defaults
 * explicitly to `1.0` per §12.8.7 with citation `"ASCE 7-22 §12.8.7 conservative
 * default (β = 1.0)"`. When `allowable_drift_ratio` or per-story P-Delta inputs
 * (`gravity_load_px_kip`, `story_shear_vx_kip`) are omitted, the unchecked
 * results are returned as `null` / `"not_checked"` with explicit `"Not checked"`
 * warnings — never silent zero or a false pass.
 */

export { SEISMIC_DRIFT_CALC_ID, SEISMIC_DRIFT_CALC_VERSION } from "./seismic-drift-id";

const asce = (clause: string, detail: string): CalcCitation => ({
  source: "code",
  code: "ASCE/SEI 7",
  edition: "7-22",
  clause,
  detail,
  text: `ASCE 7-22 ${clause}: ${detail}`,
});

/** Said on every run: what the calc takes on trust and what to compare it with. */
export const SEISMIC_DRIFT_INPUTS_NOTE =
  "Inputs taken as given: C_d, I_e, optional allowable_drift_ratio, optional β, story heights h_sx, elastic deflections δ_xe, and optional P_x and V_x come from the project's structural analysis, vertical distribution calc and ASCE 7-22 tables; no table lookup is built in. Check each against its source, and compare the result with a hand calculation from the same inputs (the calc's reference cases show four).";

/** ASCE 7-22 equation & table identifiers cited by this calc, in one table. */
export const ASCE7_22_DRIFT_EQ = {
  /** Amplified level deflection: δ_x = C_d · δ_xe / I_e. */
  deltaX: "12.8-15",
  /** Stability coefficient: θ = P_x · Δ · I_e / (V_x · h_sx · C_d). */
  theta: "12.8-16",
  /** Upper stability limit: θ_max = min(0.5 / (β · C_d), 0.25). */
  thetaMax: "12.8-17",
  /** Allowable story drift limit table. */
  allowableDrift: "Table 12.12-1",
} as const;
const EQ = ASCE7_22_DRIFT_EQ;

export const DRIFT_DELTA_X = asce(`§12.8.6, Eq. ${EQ.deltaX}`, "amplified deflection δ_x = C_d·δ_xe / I_e and story drift Δ_x = δ_x - δ_(x-1)");
export const DRIFT_ALLOWABLE = asce(`§12.12.1, ${EQ.allowableDrift}`, "allowable story drift Δ_a = allowable_drift_ratio · h_sx");
export const PDELTA_THETA = asce(`§12.8.7, Eq. ${EQ.theta}`, "stability coefficient θ_x = P_x·Δ_x·I_e / (V_x·h_sx·C_d)");
export const PDELTA_THETA_MAX = asce(`§12.8.7, Eq. ${EQ.thetaMax}`, "upper stability limit θ_max = min(0.5 / (β·C_d), 0.25)");
export const PDELTA_AMPLIFY = asce("§12.8.7", "for 0.10 < θ_x <= θ_max, multiply story drifts and member forces by a_d = 1 / (1 - θ_x)");
export const PDELTA_UNSTABLE = asce("§12.8.7", "for θ_x > θ_max, structure is potentially unstable and must be redesigned");
export const PDELTA_BETA_DEFAULT: CalcCitation = {
  source: "code",
  code: "ASCE/SEI 7",
  edition: "7-22",
  clause: "§12.8.7",
  detail: "β = 1.0",
  text: "ASCE 7-22 §12.8.7 conservative default (β = 1.0)",
};

export const seismicDriftStorySchema = z
  .object({
    /** Story or level label (e.g. "Story 1", "Level 2", "Roof"). Must be unique across stories. */
    name: z.string().trim().min(1).max(80),
    /** Story height h_sx below level x, ft (strictly positive). */
    story_height_ft: z.number().finite().positive().max(500),
    /** Total elastic deflection δ_xe at level x under strength-level seismic forces, in (>= 0). Ordered non-decreasing from lowest story to roof. */
    elastic_displacement_in: z.number().finite().min(0).max(500),
    /** Optional cumulative unfactored vertical design load P_x at and above level x, kip (§12.8.7). Supply with story_shear_vx_kip. */
    gravity_load_px_kip: z.number().finite().positive().max(1e9).optional(),
    /** Optional seismic design story shear V_x acting between levels x and x-1, kip (§12.8.7). Supply with gravity_load_px_kip. */
    story_shear_vx_kip: z.number().finite().positive().max(1e9).optional(),
  })
  .strict();

export const seismicDriftInputSchema = z
  .object({
    /** Deflection amplification factor C_d from ASCE 7-22 Table 12.2-1. */
    cd: sourced(z.number().finite().positive().max(20)),
    /** Seismic importance factor I_e from ASCE 7-22 Table 1.5-2. */
    ie: sourced(z.number().finite().positive().max(3)),
    /** Optional allowable story drift ratio Δ_a / h_sx from ASCE 7-22 Table 12.12-1 (e.g. 0.020 for 0.020 h_sx). Omit to leave allowable drift unchecked. */
    allowable_drift_ratio: sourced(z.number().finite().positive().max(0.25)).optional(),
    /** Optional ratio of shear demand to shear capacity β (§12.8.7, 0 < β <= 1). Defaults explicitly to 1.0 when omitted. */
    beta: sourced(z.number().finite().positive().max(1)).optional(),
    /** Ordered list of stories from lowest story (above base) to roof (1 to 100 stories). */
    stories: z.array(seismicDriftStorySchema).min(1).max(100),
  })
  .strict()
  .superRefine((i, ctx) => {
    const seenNames = new Set<string>();
    let prevDisp = 0;
    let prevName = "Base";
    i.stories.forEach((story, idx) => {
      const normName = story.name.toLowerCase();
      if (seenNames.has(normName)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["stories", idx, "name"],
          message: `Duplicate story name "${story.name}". Each story must have a distinct name.`,
        });
      }
      seenNames.add(normName);

      if ((story.gravity_load_px_kip === undefined) !== (story.story_shear_vx_kip === undefined)) {
        const missing = story.gravity_load_px_kip === undefined ? "gravity_load_px_kip" : "story_shear_vx_kip";
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["stories", idx, missing],
          message: `P-Delta stability check (§12.8.7) on story "${story.name}" requires both gravity_load_px_kip and story_shear_vx_kip; supply both, or omit both to leave P-Delta unchecked on that story.`,
        });
      }

      if (story.elastic_displacement_in < prevDisp) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["stories", idx, "elastic_displacement_in"],
          message: `Non-monotonic elastic displacement at story "${story.name}" (${story.elastic_displacement_in} in < ${prevDisp} in at "${prevName}"). Order stories ascending from lowest story to roof with non-decreasing elastic_displacement_in.`,
        });
      }
      prevDisp = story.elastic_displacement_in;
      prevName = story.name;
    });
  });

export type SeismicDriftStoryInput = z.input<typeof seismicDriftStorySchema>;
export type SeismicDriftInput = z.input<typeof seismicDriftInputSchema>;

export type PDeltaStatus = "not_required" | "amplify" | "potentially_unstable" | "not_checked";

export interface SeismicDriftStoryResult {
  /** 1-based story index ordered ascending from lowest story (1) to roof (n). */
  readonly index: number;
  readonly name: string;
  readonly storyHeightFt: number;
  readonly storyHeightIn: number;
  readonly elasticDisplacementIn: number;
  /** Amplified level deflection δ_x = C_d · δ_xe / I_e, in (Eq. 12.8-15). */
  readonly amplifiedDisplacementIn: number;
  /** Unamplified design story drift Δ_x = δ_x - δ_(x-1), in (§12.8.6). */
  readonly driftIn: number;
  /** Unamplified story drift ratio Δ_x / h_sx. */
  readonly driftRatio: number;
  readonly gravityLoadPxKip: number | null;
  readonly storyShearVxKip: number | null;
  /** Stability coefficient θ_x = P_x · Δ_x · I_e / (V_x · h_sx · C_d) (Eq. 12.8-16), or null when P_x/V_x omitted. */
  readonly theta: number | null;
  readonly pdeltaStatus: PDeltaStatus;
  /** Drift/force amplification factor a_d = 1 / (1 - θ_x) in `amplify` regime, 1.0 in `not_required`, null when `not_checked` or `potentially_unstable`. */
  readonly amplificationFactor: number | null;
  /** P-Delta amplified story drift Δ_x,amp = Δ_x / (1 - θ_x) in `amplify` regime, Δ_x in `not_required`, null when `not_checked` or `potentially_unstable`. */
  readonly amplifiedDriftIn: number | null;
  /** Governing design story drift checked against Δ_a: Δ_x,amp when `amplify`, else Δ_x. */
  readonly designDriftIn: number;
  /** Governing design story drift ratio Δ_design / h_sx. */
  readonly designDriftRatio: number;
  /** Allowable story drift Δ_a = allowable_drift_ratio · h_sx, in (Table 12.12-1), or null when allowable_drift_ratio omitted. */
  readonly allowableDriftIn: number | null;
  /** Drift utilization Δ_design / Δ_a, or null when allowable_drift_ratio omitted. */
  readonly driftUtilization: number | null;
  /** True when Δ_design <= Δ_a, false when exceeded, null when allowable_drift_ratio omitted. */
  readonly driftPass: boolean | null;
}

export interface SeismicDriftResult {
  readonly cd: number;
  readonly ie: number;
  readonly beta: number;
  readonly betaDefaulted: boolean;
  readonly allowableDriftRatio: number | null;
  /** Uncapped 0.5 / (β · C_d) from Eq. 12.8-17. */
  readonly thetaMaxUncapped: number;
  /** Upper stability limit θ_max = min(0.5 / (β · C_d), 0.25) (Eq. 12.8-17). */
  readonly thetaMax: number;
  /** True when the 0.25 cap governs θ_max. */
  readonly thetaMaxCapped: boolean;
  readonly driftChecked: boolean;
  readonly pdeltaCheckedCount: number;
  readonly pdeltaUncheckedCount: number;
  /** Maximum design story drift Δ_design across all stories, in. */
  readonly maxDriftIn: number;
  /** Maximum design story drift ratio Δ_design / h_sx across all stories. */
  readonly maxDriftRatio: number;
  readonly maxDriftUtilization: number | null;
  readonly maxTheta: number | null;
  readonly maxAmplificationFactor: number | null;
  /** Worst P-Delta regime across stories: potentially_unstable > amplify > not_required > not_checked. */
  readonly governingPDeltaStatus: PDeltaStatus;
  readonly driftPasses: boolean | null;
  readonly pdeltaPasses: boolean | null;
  /** Overall pass flag: false if any checked story fails drift or stability, true only when all stories checked and pass, null when incomplete. */
  readonly passes: boolean | null;
  readonly stories: readonly SeismicDriftStoryResult[];
}

const PDELTA_SEVERITY: Readonly<Record<PDeltaStatus, number>> = {
  not_checked: 0,
  not_required: 1,
  amplify: 2,
  potentially_unstable: 3,
};

/** Pure arithmetic for ASCE 7-22 §12.8.6, Table 12.12-1 and §12.8.7 (US units: ft, in, kip). */
export function seismicDrift(i: z.output<typeof seismicDriftInputSchema>): SeismicDriftResult {
  const cd = i.cd.value;
  const ie = i.ie.value;
  const betaDefaulted = i.beta === undefined;
  const beta = i.beta ? i.beta.value : 1.0;
  const allowableDriftRatio = i.allowable_drift_ratio ? i.allowable_drift_ratio.value : null;
  const driftChecked = allowableDriftRatio !== null;

  const thetaMaxUncapped = 0.5 / (beta * cd);
  const thetaMax = Math.min(thetaMaxUncapped, 0.25);
  const thetaMaxCapped = thetaMaxUncapped > 0.25;
  if (!Number.isFinite(thetaMaxUncapped) || !Number.isFinite(thetaMax) || thetaMax <= 0) {
    throw new CalcRangeError();
  }

  let prevDeltaX = 0;
  let maxDriftIn = 0;
  let maxDriftRatio = 0;
  let maxDriftUtilization: number | null = null;
  let maxTheta: number | null = null;
  let maxAmplificationFactor: number | null = null;
  let governingPDeltaStatus: PDeltaStatus = "not_checked";
  let pdeltaCheckedCount = 0;
  let pdeltaUncheckedCount = 0;

  const stories: SeismicDriftStoryResult[] = i.stories.map((story, idx) => {
    const storyHeightIn = story.story_height_ft * 12;
    const amplifiedDisplacementIn = (cd * story.elastic_displacement_in) / ie;
    const driftIn = amplifiedDisplacementIn - prevDeltaX;
    prevDeltaX = amplifiedDisplacementIn;
    const driftRatio = driftIn / storyHeightIn;

    if (![storyHeightIn, amplifiedDisplacementIn, driftIn, driftRatio].every((n) => Number.isFinite(n) && n >= 0)) {
      throw new CalcRangeError();
    }

    const gravityLoadPxKip = story.gravity_load_px_kip ?? null;
    const storyShearVxKip = story.story_shear_vx_kip ?? null;

    let theta: number | null = null;
    let pdeltaStatus: PDeltaStatus = "not_checked";
    let amplificationFactor: number | null = null;
    let amplifiedDriftIn: number | null = null;

    if (gravityLoadPxKip !== null && storyShearVxKip !== null) {
      pdeltaCheckedCount += 1;
      theta = (gravityLoadPxKip * driftIn * ie) / (storyShearVxKip * storyHeightIn * cd);
      if (!Number.isFinite(theta) || theta < 0) throw new CalcRangeError();

      // Check stability cap θ_max first (important when C_d > 5.0 and β = 1.0 gives θ_max < 0.10).
      if (theta > thetaMax) {
        pdeltaStatus = "potentially_unstable";
        amplificationFactor = null;
        amplifiedDriftIn = null;
      } else if (theta <= 0.1) {
        pdeltaStatus = "not_required";
        amplificationFactor = 1.0;
        amplifiedDriftIn = driftIn;
      } else {
        pdeltaStatus = "amplify";
        amplificationFactor = 1 / (1 - theta);
        amplifiedDriftIn = driftIn * amplificationFactor;
        if (!Number.isFinite(amplificationFactor) || !Number.isFinite(amplifiedDriftIn)) {
          throw new CalcRangeError();
        }
      }
      maxTheta = maxTheta === null ? theta : Math.max(maxTheta, theta);
      if (amplificationFactor !== null) {
        maxAmplificationFactor = maxAmplificationFactor === null ? amplificationFactor : Math.max(maxAmplificationFactor, amplificationFactor);
      }
    } else {
      pdeltaUncheckedCount += 1;
    }

    if (PDELTA_SEVERITY[pdeltaStatus] > PDELTA_SEVERITY[governingPDeltaStatus]) {
      governingPDeltaStatus = pdeltaStatus;
    }

    const designDriftIn = pdeltaStatus === "amplify" && amplifiedDriftIn !== null ? amplifiedDriftIn : driftIn;
    const designDriftRatio = designDriftIn / storyHeightIn;
    if (!Number.isFinite(designDriftIn) || !Number.isFinite(designDriftRatio)) {
      throw new CalcRangeError();
    }

    let allowableDriftIn: number | null = null;
    let driftUtilization: number | null = null;
    let driftPass: boolean | null = null;
    if (allowableDriftRatio !== null) {
      allowableDriftIn = allowableDriftRatio * storyHeightIn;
      driftUtilization = designDriftIn / allowableDriftIn;
      if (!Number.isFinite(allowableDriftIn) || !Number.isFinite(driftUtilization)) {
        throw new CalcRangeError();
      }
      driftPass = designDriftIn <= allowableDriftIn + 1e-12;
      maxDriftUtilization = maxDriftUtilization === null ? driftUtilization : Math.max(maxDriftUtilization, driftUtilization);
    }

    maxDriftIn = Math.max(maxDriftIn, designDriftIn);
    maxDriftRatio = Math.max(maxDriftRatio, designDriftRatio);

    return {
      index: idx + 1,
      name: story.name,
      storyHeightFt: story.story_height_ft,
      storyHeightIn,
      elasticDisplacementIn: story.elastic_displacement_in,
      amplifiedDisplacementIn,
      driftIn,
      driftRatio,
      gravityLoadPxKip,
      storyShearVxKip,
      theta,
      pdeltaStatus,
      amplificationFactor,
      amplifiedDriftIn,
      designDriftIn,
      designDriftRatio,
      allowableDriftIn,
      driftUtilization,
      driftPass,
    };
  });

  const driftPasses: boolean | null = driftChecked ? stories.every((s) => s.driftPass === true) : null;
  const anyUnstable = stories.some((s) => s.pdeltaStatus === "potentially_unstable");
  const pdeltaPasses: boolean | null = anyUnstable ? false : pdeltaUncheckedCount === 0 ? true : null;

  let passes: boolean | null;
  if (driftPasses === false || pdeltaPasses === false) {
    passes = false;
  } else if (driftPasses === true && pdeltaPasses === true) {
    passes = true;
  } else {
    passes = null;
  }

  return {
    cd,
    ie,
    beta,
    betaDefaulted,
    allowableDriftRatio,
    thetaMaxUncapped,
    thetaMax,
    thetaMaxCapped,
    driftChecked,
    pdeltaCheckedCount,
    pdeltaUncheckedCount,
    maxDriftIn,
    maxDriftRatio,
    maxDriftUtilization,
    maxTheta,
    maxAmplificationFactor,
    governingPDeltaStatus,
    driftPasses,
    pdeltaPasses,
    passes,
    stories,
  };
}

type Output = CalcOutput<SeismicDriftResult>;

export function runSeismicDrift(i: z.output<typeof seismicDriftInputSchema>): Output {
  const r = seismicDrift(i);
  const givenCd = givenCite("C_d", i.cd, "code");
  const givenIe = givenCite("I_e", i.ie, "code");
  const givenAllow = i.allowable_drift_ratio ? givenCite("Δ_a/h_sx", i.allowable_drift_ratio, "code") : null;
  const betaCite = i.beta ? givenCite("β", i.beta, "design_criteria") : PDELTA_BETA_DEFAULT;

  const pdeltaBaseCites: CalcCitation[] = [PDELTA_THETA, PDELTA_THETA_MAX, givenCd, givenIe, betaCite];
  const driftBaseCites: CalcCitation[] = [DRIFT_DELTA_X, givenCd, givenIe];

  const values: CalcValueRow[] = [
    { key: "beta_used", label: "Shear demand-to-capacity ratio β", value: roundTo(r.beta, 4), unit: "ratio", cite: [PDELTA_THETA_MAX, betaCite] },
    { key: "theta_max", label: "Upper P-Delta stability limit θ_max", value: roundTo(r.thetaMax, 4), unit: "ratio", cite: [PDELTA_THETA_MAX, givenCd, betaCite] },
    { key: "max_drift_in", label: "Peak design story drift Δ_design", value: roundTo(r.maxDriftIn, 4), unit: "in", cite: [...driftBaseCites, ...(r.governingPDeltaStatus === "amplify" ? [PDELTA_AMPLIFY] : [])] },
    { key: "max_drift_ratio", label: "Peak design story drift ratio Δ_design / h_sx", value: roundTo(r.maxDriftRatio, 6), unit: "ratio", cite: [...driftBaseCites, ...(r.governingPDeltaStatus === "amplify" ? [PDELTA_AMPLIFY] : [])] },
    {
      key: "max_drift_utilization",
      label: "Peak story drift utilization Δ_design / Δ_a",
      value: r.maxDriftUtilization !== null ? roundTo(r.maxDriftUtilization, 4) : null,
      unit: r.maxDriftUtilization !== null ? "ratio" : null,
      cite: [DRIFT_ALLOWABLE, ...driftBaseCites, ...(givenAllow ? [givenAllow] : [])],
    },
    {
      key: "max_theta",
      label: "Peak stability coefficient θ",
      value: r.maxTheta !== null ? roundTo(r.maxTheta, 4) : null,
      unit: r.maxTheta !== null ? "ratio" : null,
      cite: pdeltaBaseCites,
    },
    {
      key: "max_amplification_factor",
      label: "Peak P-Delta amplification factor a_d",
      value: r.maxAmplificationFactor !== null ? roundTo(r.maxAmplificationFactor, 4) : null,
      unit: r.maxAmplificationFactor !== null ? "ratio" : null,
      cite: [PDELTA_AMPLIFY, ...pdeltaBaseCites],
    },
    {
      key: "governing_pdelta_status",
      label: "Governing P-Delta stability regime",
      value: r.governingPDeltaStatus,
      unit: null,
      cite: [
        ...pdeltaBaseCites,
        ...(r.governingPDeltaStatus === "amplify" ? [PDELTA_AMPLIFY] : []),
        ...(r.governingPDeltaStatus === "potentially_unstable" ? [PDELTA_UNSTABLE] : []),
      ],
    },
    {
      key: "drift_passes",
      label: "Story drift within allowable limit",
      value: r.driftPasses,
      unit: null,
      cite: [DRIFT_ALLOWABLE, ...driftBaseCites, ...(givenAllow ? [givenAllow] : [])],
    },
    {
      key: "pdelta_passes",
      label: "P-Delta stability within θ_max",
      value: r.pdeltaPasses,
      unit: null,
      cite: pdeltaBaseCites,
    },
    {
      key: "passes",
      label: "Overall drift and P-Delta check passes",
      value: r.passes,
      unit: null,
      cite: [DRIFT_DELTA_X, DRIFT_ALLOWABLE, PDELTA_THETA, PDELTA_THETA_MAX, givenCd, givenIe, betaCite, ...(givenAllow ? [givenAllow] : [])],
    },
  ];

  const steps: CalcStepRow[] = [
    {
      label: "P-Delta stability limit θ_max",
      detail: `ASCE 7-22 §12.8.7 Eq. ${EQ.thetaMax}: 0.5 / (β·C_d) = 0.5 / (${roundTo(r.beta, 4)}×${r.cd}) = ${roundTo(r.thetaMaxUncapped, 4)}${r.thetaMaxCapped ? " > 0.25 => capped at θ_max = 0.2500" : ` <= 0.25 => θ_max = ${roundTo(r.thetaMax, 4)}`}${r.betaDefaulted ? " (β = 1.0 conservative default)" : ""}`,
      cite: [PDELTA_THETA_MAX, givenCd, betaCite],
    },
  ];

  const issues: CalcIssueRow[] = [];

  for (const st of r.stories) {
    const prefix = `story_${st.index}`;
    const storyPDeltaCites: CalcCitation[] = [
      ...pdeltaBaseCites,
      ...(st.pdeltaStatus === "amplify" ? [PDELTA_AMPLIFY] : []),
      ...(st.pdeltaStatus === "potentially_unstable" ? [PDELTA_UNSTABLE] : []),
    ];
    const storyDriftCites: CalcCitation[] = [
      ...driftBaseCites,
      ...(st.pdeltaStatus === "amplify" ? [PDELTA_AMPLIFY] : []),
    ];

    values.push(
      { key: `${prefix}_delta_x_in`, label: `Story ${st.index} (${st.name}) amplified deflection δ_x`, value: roundTo(st.amplifiedDisplacementIn, 4), unit: "in", cite: driftBaseCites },
      { key: `${prefix}_drift_in`, label: `Story ${st.index} (${st.name}) story drift Δ_x`, value: roundTo(st.driftIn, 4), unit: "in", cite: driftBaseCites },
      { key: `${prefix}_drift_ratio`, label: `Story ${st.index} (${st.name}) drift ratio Δ_x / h_sx`, value: roundTo(st.driftRatio, 6), unit: "ratio", cite: driftBaseCites },
      { key: `${prefix}_theta`, label: `Story ${st.index} (${st.name}) stability coefficient θ_x`, value: st.theta !== null ? roundTo(st.theta, 4) : null, unit: st.theta !== null ? "ratio" : null, cite: storyPDeltaCites },
      { key: `${prefix}_pdelta_status`, label: `Story ${st.index} (${st.name}) P-Delta status`, value: st.pdeltaStatus, unit: null, cite: storyPDeltaCites },
      { key: `${prefix}_amplification_factor`, label: `Story ${st.index} (${st.name}) P-Delta factor a_d`, value: st.amplificationFactor !== null ? roundTo(st.amplificationFactor, 4) : null, unit: st.amplificationFactor !== null ? "ratio" : null, cite: storyPDeltaCites },
      { key: `${prefix}_design_drift_in`, label: `Story ${st.index} (${st.name}) design story drift Δ_design`, value: roundTo(st.designDriftIn, 4), unit: "in", cite: storyDriftCites },
      { key: `${prefix}_design_drift_ratio`, label: `Story ${st.index} (${st.name}) design drift ratio Δ_design / h_sx`, value: roundTo(st.designDriftRatio, 6), unit: "ratio", cite: storyDriftCites },
      { key: `${prefix}_allowable_drift_in`, label: `Story ${st.index} (${st.name}) allowable drift Δ_a`, value: st.allowableDriftIn !== null ? roundTo(st.allowableDriftIn, 4) : null, unit: st.allowableDriftIn !== null ? "in" : null, cite: [DRIFT_ALLOWABLE, ...(givenAllow ? [givenAllow] : [])] },
      { key: `${prefix}_drift_utilization`, label: `Story ${st.index} (${st.name}) drift utilization Δ_design / Δ_a`, value: st.driftUtilization !== null ? roundTo(st.driftUtilization, 4) : null, unit: st.driftUtilization !== null ? "ratio" : null, cite: [DRIFT_ALLOWABLE, ...storyDriftCites, ...(givenAllow ? [givenAllow] : [])] },
      { key: `${prefix}_drift_pass`, label: `Story ${st.index} (${st.name}) drift passes`, value: st.driftPass, unit: null, cite: [DRIFT_ALLOWABLE, ...storyDriftCites, ...(givenAllow ? [givenAllow] : [])] },
    );

    const pdeltaDetail =
      st.pdeltaStatus === "not_checked" || st.theta === null
        ? "P-Delta not checked (P_x/V_x omitted)"
        : st.pdeltaStatus === "not_required"
          ? `θ = ${roundTo(st.theta, 4)} <= 0.10 (P-Delta not required, a_d = 1.0)`
          : st.pdeltaStatus === "amplify" && st.amplificationFactor !== null && st.amplifiedDriftIn !== null
            ? `θ = ${roundTo(st.theta, 4)} in (0.10, ${roundTo(r.thetaMax, 4)}] => amplify by a_d = 1/(1-θ) = ${roundTo(st.amplificationFactor, 4)}, Δ_amp = ${roundTo(st.amplifiedDriftIn, 4)} in`
            : `θ = ${roundTo(st.theta, 4)} > θ_max = ${roundTo(r.thetaMax, 4)} => POTENTIALLY UNSTABLE (redesign required)`;

    const allowDetail =
      st.allowableDriftIn !== null && st.driftUtilization !== null
        ? `; Δ_design = ${roundTo(st.designDriftIn, 4)} in vs Δ_a = ${roundTo(st.allowableDriftIn, 4)} in (util = ${roundTo(st.driftUtilization, 4)}, ${st.driftPass ? "PASS" : "FAIL"})`
        : "; allowable drift not checked";

    steps.push({
      label: `Story ${st.index}: ${st.name} (h_sx = ${st.storyHeightFt} ft = ${st.storyHeightIn} in)`,
      detail: `δ_xe = ${st.elasticDisplacementIn} in => δ_x = ${roundTo(st.amplifiedDisplacementIn, 4)} in, Δ_x = ${roundTo(st.driftIn, 4)} in (Δ_x/h_sx = ${roundTo(st.driftRatio, 6)}); ${pdeltaDetail}${allowDetail}`,
      cite: [...storyDriftCites, ...storyPDeltaCites, ...(givenAllow ? [DRIFT_ALLOWABLE, givenAllow] : [])],
    });

    if (st.pdeltaStatus === "potentially_unstable" && st.theta !== null) {
      issues.push({
        severity: "error",
        message: `Story "${st.name}" stability coefficient θ = ${roundTo(st.theta, 4)} exceeds θ_max = ${roundTo(r.thetaMax, 4)} (ASCE 7-22 §12.8.7): structure is potentially unstable and must be redesigned.`,
        cite: [PDELTA_UNSTABLE, PDELTA_THETA, PDELTA_THETA_MAX],
      });
    } else if (st.pdeltaStatus === "amplify" && st.theta !== null && st.amplificationFactor !== null && st.amplifiedDriftIn !== null) {
      issues.push({
        severity: "warning",
        message: `Story "${st.name}" has 0.10 < θ = ${roundTo(st.theta, 4)} <= θ_max = ${roundTo(r.thetaMax, 4)} (ASCE 7-22 §12.8.7): story drifts and member forces must be multiplied by a_d = ${roundTo(st.amplificationFactor, 4)} (Δ_amp = ${roundTo(st.amplifiedDriftIn, 4)} in).`,
        cite: [PDELTA_AMPLIFY, PDELTA_THETA],
      });
    }

    if (st.driftPass === false && st.allowableDriftIn !== null && r.allowableDriftRatio !== null && st.driftUtilization !== null) {
      issues.push({
        severity: "error",
        message: `Story "${st.name}" design drift Δ_design = ${roundTo(st.designDriftIn, 4)} in (${roundTo(st.designDriftRatio, 6)} h_sx) exceeds allowable drift Δ_a = ${roundTo(st.allowableDriftIn, 4)} in (${roundTo(r.allowableDriftRatio, 4)} h_sx; utilization = ${roundTo(st.driftUtilization, 4)}).`,
        cite: [DRIFT_ALLOWABLE, DRIFT_DELTA_X],
      });
    }
  }

  if (!r.driftChecked) {
    issues.push(
      notChecked(
        `allowable_drift_ratio was not given, so ASCE 7-22 ${EQ.allowableDrift} allowable story drift limits Δ_a were not checked (drift_utilization and drift_pass are null). Supply allowable_drift_ratio with its source to evaluate compliance.`,
      ),
    );
  }
  if (r.pdeltaUncheckedCount > 0) {
    const uncheckedNames = r.stories.filter((s) => s.pdeltaStatus === "not_checked").map((s) => s.name);
    issues.push(
      notChecked(
        `gravity_load_px_kip and story_shear_vx_kip were omitted on ${uncheckedNames.length === r.stories.length ? "all stories" : `story(ies) ${uncheckedNames.join(", ")}`}, so ASCE 7-22 §12.8.7 P-Delta stability (Eq. ${EQ.theta} & ${EQ.thetaMax}) was not checked there (theta is null, status is "not_checked").`,
      ),
    );
  }
  if (r.betaDefaulted && r.pdeltaCheckedCount > 0) {
    issues.push({
      severity: "info",
      message: "β was omitted and defaulted conservatively to 1.0 per ASCE 7-22 §12.8.7. Supply β with its source if shear demand-to-capacity ratio is justified below 1.0.",
      cite: [PDELTA_BETA_DEFAULT],
    });
  }
  issues.push({
    severity: "info",
    message:
      "ASCE 7-22 §12.8.6 story drift and §12.8.7 P-Delta stability only: torsional irregularity and accidental torsion amplification A_x (§12.8.4.3), orthogonal load combinations (§12.5.3), seismic separation / building pounding (§12.12.3), redundancy (ρ), and nonlinear P-Delta analysis are not checked here.",
    cite: [],
  });
  issues.push({ severity: "info", message: SEISMIC_DRIFT_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

export const SEISMIC_DRIFT_EXAMPLE: SeismicDriftInput = {
  cd: { value: 4.0, source: "ASCE 7-22 Table 12.2-1 (example C_d = 4.0)" },
  ie: { value: 1.0, source: "ASCE 7-22 Table 1.5-2, Risk Category II (example value)" },
  allowable_drift_ratio: { value: 0.02, source: "ASCE 7-22 Table 12.12-1, Risk Category II other structures (example 0.020 h_sx)" },
  stories: [
    { name: "Story 1", story_height_ft: 15, elastic_displacement_in: 0.45, gravity_load_px_kip: 1500, story_shear_vx_kip: 300 },
    { name: "Story 2", story_height_ft: 12, elastic_displacement_in: 0.9, gravity_load_px_kip: 1000, story_shear_vx_kip: 240 },
    { name: "Story 3 (Roof)", story_height_ft: 12, elastic_displacement_in: 1.26, gravity_load_px_kip: 500, story_shear_vx_kip: 120 },
  ],
};

export const SEISMIC_DRIFT_CALC = defineCalc({
  id: SEISMIC_DRIFT_CALC_ID,
  version: SEISMIC_DRIFT_CALC_VERSION,
  domain: "struct",
  title: "Seismic story drift and P-Delta stability (ASCE 7-22 §12.8.6 & §12.8.7)",
  summary:
    "ASCE 7-22 §12.8.6 amplified deflections δ_x = C_d·δ_xe/I_e (Eq. 12.8-15), story drifts Δ_x and drift ratios Δ_x/h_sx against Table 12.12-1 allowable drift limits, plus §12.8.7 P-Delta stability coefficient θ = P_x·Δ_x·I_e/(V_x·h_sx·C_d) (Eq. 12.8-16), upper limit θ_max = min(0.5/(β·C_d), 0.25) (Eq. 12.8-17), regime classification (not_required / amplify / potentially_unstable), and amplified drift check a_d = 1/(1-θ). Every code coefficient carries its explicit source; omitted allowable_drift_ratio or P_x/V_x returns null with Not checked warnings.",
  codeFamily: null,
  needsModel: false,
  input: seismicDriftInputSchema,
  example: SEISMIC_DRIFT_EXAMPLE,
  references: SEISMIC_DRIFT_REFERENCES,
  run: (input) => runSeismicDrift(input),
});
