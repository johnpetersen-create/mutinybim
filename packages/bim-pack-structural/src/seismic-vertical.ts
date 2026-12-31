// SPDX-License-Identifier: Apache-2.0
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CalcRangeError, givenCite, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";
import { SEISMIC_VERTICAL_DISTRIBUTION_CALC_ID, SEISMIC_VERTICAL_DISTRIBUTION_CALC_VERSION } from "./seismic-vertical-id";
import { SEISMIC_VERTICAL_DISTRIBUTION_REFERENCES } from "./seismic-vertical-references";

/**
 * `struct.asce7_seismic_vertical_distribution`: vertical distribution of
 * equivalent lateral seismic forces, cumulative story shear, overturning
 * moment, and optional diaphragm design force F_px per ASCE/SEI 7-22 §12.8.3,
 * §12.8.4, §12.8.5 and §12.10.1.1 (#2318).
 *
 * Every seismic parameter (base shear V, period T, optional SDS and Ie) and
 * every story weight (w_x, optional w_px) comes in with its explicit
 * `{ value, source }`: none are built in or defaulted. When SDS and Ie are
 * omitted, diaphragm design forces `f_px_kip` are returned as `null` with an
 * explicit "Not checked" warning, never fabricated.
 */

export { SEISMIC_VERTICAL_DISTRIBUTION_CALC_ID, SEISMIC_VERTICAL_DISTRIBUTION_CALC_VERSION } from "./seismic-vertical-id";

const asce = (clause: string, detail: string): CalcCitation => ({
  source: "code",
  code: "ASCE/SEI 7",
  edition: "7-22",
  clause,
  detail,
  text: `ASCE 7-22 ${clause}: ${detail}`,
});

/** Said on every run: what the calc takes on trust and what to compare it with. */
export const SEISMIC_VERTICAL_INPUTS_NOTE =
  "Inputs taken as given: base shear V, period T, story seismic weights w_x (and optional w_px, SDS and Ie) come from the project's base shear calculation, gravity weight takeoff, hazard report or ASCE 7-22 tables; none are built in. Check each against its source, and compare the result with a hand calculation from the same inputs (the calc's reference cases show three).";

/** Shared by the calculation receipt and printed sheet. */
export const DIAPHRAGM_LIMITS =
  "F_px uses 12.10.1.1 only. Check whether 12.10.3 is required. This calculation omits 12.10.3, 12.10.4 and transfer forces from offset vertical elements.";
export const DIAPHRAGM_WEIGHT_BASIS =
  "Where no separate diaphragm weight is given, this calculation assumes w_px = w_x. Verify the tributary weight and supply w_px_kip where it differs.";

/** ASCE 7-22 equation numbers cited by this calc, in one table. */
export const ASCE7_22_VERTICAL_EQ = {
  /** Lateral seismic force at level x: F_x = C_vx · V. */
  fx: "12.8-11",
  /** Vertical distribution factor: C_vx = w_x · h_x^k / sum(w_i · h_i^k). */
  cvx: "12.8-12",
  /** Seismic design story shear: V_x = sum_{i=x}^n F_i. */
  vx: "12.8-13",
  /** Diaphragm design force: F_px = (sum_{i=x}^n F_i / sum_{i=x}^n w_i) · w_px. */
  fpx: "12.10-1",
  /** Minimum diaphragm design force: 0.2 · S_DS · I_e · w_px. */
  fpxMin: "12.10-2",
  /** Maximum diaphragm design force: 0.4 · S_DS · I_e · w_px. */
  fpxMax: "12.10-3",
} as const;
const EQ = ASCE7_22_VERTICAL_EQ;

export const VERTICAL_EXPONENT_K = asce("§12.8.3", "distribution exponent k = 1.0 (T <= 0.5 s), 2.0 (T >= 2.5 s), or linearly interpolated for 0.5 s < T < 2.5 s");
export const VERTICAL_CVX = asce(`§12.8.3, Eq. ${EQ.cvx}`, "vertical distribution factor C_vx = w_x·h_x^k / sum(w_i·h_i^k)");
export const VERTICAL_FX = asce(`§12.8.3, Eq. ${EQ.fx}`, "lateral seismic force at level x, F_x = C_vx·V");
export const VERTICAL_STORY_SHEAR = asce(`§12.8.4, Eq. ${EQ.vx}`, "cumulative seismic design story shear V_x = sum_{i=x}^n F_i");
export const VERTICAL_OVERTURNING = asce("§12.8.5", "story overturning moment M_x = sum_{i=x}^n F_i·(h_i - h_x) and base overturning moment M_base = sum_{i=1}^n F_i·h_i");
export const DIAPHRAGM_FPX = asce(`§12.10.1.1, Eq. ${EQ.fpx}`, "diaphragm design force F_px = (sum_{i=x}^n F_i / sum_{i=x}^n w_i)·w_px");
export const DIAPHRAGM_FPX_MIN = asce(`§12.10.1.1, Eq. ${EQ.fpxMin}`, "diaphragm design force lower bound F_px >= 0.2·S_DS·I_e·w_px");
export const DIAPHRAGM_FPX_MAX = asce(`§12.10.1.1, Eq. ${EQ.fpxMax}`, "diaphragm design force upper bound F_px <= 0.4·S_DS·I_e·w_px");

export const seismicStoryLevelSchema = z
  .object({
    /** Level label (e.g. "Level 2", "Roof"). Must be unique across levels. */
    name: z.string().trim().min(1).max(80),
    /** Height h_x from the base to level x, ft (strictly positive). Must be unique across levels. */
    height_ft: z.number().finite().positive().max(3000),
    /** Effective seismic weight w_x assigned to level x, kip. */
    weight_kip: sourced(z.number().finite().positive().max(1e8)),
    /** Optional tributary diaphragm weight w_px at level x, kip (§12.10.1.1). Defaults to weight_kip when omitted. */
    w_px_kip: sourced(z.number().finite().positive().max(1e8)).optional(),
  })
  .strict();

export const seismicVerticalDistributionInputSchema = z
  .object({
    /** Seismic base shear V, kip (from ASCE 7-22 §12.8.1 or struct.asce7_seismic_base_shear). */
    base_shear_kip: sourced(z.number().finite().positive().max(1e8)),
    /** Fundamental period T used for distribution exponent k (§12.8.3), s. */
    period_s: sourced(z.number().finite().positive().max(100)),
    /** Elevated story levels above the base (1 to 100 levels). Sorted ascending by height_ft internally. */
    levels: z.array(seismicStoryLevelSchema).min(1).max(100),
    /** Optional design spectral acceleration at short periods S_DS, in g. Supply with ie to check diaphragm forces F_px (§12.10.1.1). */
    sds_g: sourced(z.number().finite().positive().max(10)).optional(),
    /** Optional seismic importance factor I_e. Supply with sds_g to check diaphragm forces F_px (§12.10.1.1). */
    ie: sourced(z.number().finite().positive().max(3)).optional(),
  })
  .strict()
  .superRefine((i, ctx) => {
    if ((i.sds_g === undefined) !== (i.ie === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [i.sds_g === undefined ? "sds_g" : "ie"],
        message: "Diaphragm design force F_px (§12.10.1.1) requires both sds_g and ie with their sources; give both, or omit both to leave F_px unchecked",
      });
    }
    const seenNames = new Set<string>();
    const seenHeights = new Set<number>();
    i.levels.forEach((lvl, idx) => {
      const normName = lvl.name.toLowerCase();
      if (seenNames.has(normName)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["levels", idx, "name"],
          message: `Duplicate level name "${lvl.name}". Each story level must have a distinct name.`,
        });
      }
      seenNames.add(normName);
      if (seenHeights.has(lvl.height_ft)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["levels", idx, "height_ft"],
          message: `Duplicate height ${lvl.height_ft} ft at level "${lvl.name}". Each level must have a distinct height above the base.`,
        });
      }
      seenHeights.add(lvl.height_ft);
    });
  });

export type SeismicVerticalDistributionInput = z.input<typeof seismicVerticalDistributionInputSchema>;

export type DiaphragmForceGoverns = "fpx" | "fpxMin" | "fpxMax";

export interface SeismicStoryResult {
  /** 1-based level index ordered ascending from lowest elevated level (1) to roof (n). */
  readonly index: number;
  readonly name: string;
  readonly heightFt: number;
  readonly weightKip: number;
  readonly weightSource: string;
  readonly wPxKip: number;
  readonly wPxSource: string;
  readonly wPxExplicit: boolean;
  readonly wHk: number;
  readonly cvx: number;
  readonly fxKip: number;
  /** Cumulative story shear V_x = sum_{i=x}^n F_i (shear in the story directly below level x). */
  readonly storyShearKip: number;
  /** Overturning moment at level x: M_x = sum_{i=x}^n F_i · (h_i - h_x). */
  readonly overturningMomentKipFt: number;
  /** Cumulative seismic weight at and above level x: sum_{i=x}^n w_i. */
  readonly cumulativeWeightKip: number;
  readonly fpxRawKip: number | null;
  readonly fpxMinKip: number | null;
  readonly fpxMaxKip: number | null;
  readonly fpxKip: number | null;
  readonly fpxGoverns: DiaphragmForceGoverns | null;
}

export interface SeismicVerticalDistributionResult {
  readonly baseShearKip: number;
  readonly periodS: number;
  readonly exponentK: number;
  readonly exponentBasis: "short_period" | "interpolated" | "long_period";
  readonly totalWeightKip: number;
  readonly sumWHk: number;
  readonly sumCvx: number;
  readonly sumFxKip: number;
  readonly baseOverturningMomentKipFt: number;
  readonly effectiveHeightFt: number;
  readonly diaphragmChecked: boolean;
  readonly maxFpxKip: number | null;
  /** Story results ordered ascending by height h_x above the base (level 1 = lowest, level n = roof). */
  readonly levels: readonly SeismicStoryResult[];
}

/** ASCE 7-22 §12.8.3 distribution exponent k: 1.0 for T <= 0.5 s, 2.0 for T >= 2.5 s, linearly interpolated between. */
export function verticalDistributionExponent(periodS: number): { readonly k: number; readonly basis: SeismicVerticalDistributionResult["exponentBasis"] } {
  if (periodS <= 0.5) return { k: 1.0, basis: "short_period" };
  if (periodS >= 2.5) return { k: 2.0, basis: "long_period" };
  return { k: 1.0 + 0.5 * (periodS - 0.5), basis: "interpolated" };
}

/** Pure arithmetic for ASCE 7-22 §12.8.3, §12.8.4, §12.8.5 and §12.10.1.1 (US units: ft, kip, kip.ft, s, g). */
export function seismicVerticalDistribution(i: z.output<typeof seismicVerticalDistributionInputSchema>): SeismicVerticalDistributionResult {
  const v = i.base_shear_kip.value;
  const periodS = i.period_s.value;
  const { k: exponentK, basis: exponentBasis } = verticalDistributionExponent(periodS);

  // Order levels strictly ascending by height above the base (1 = lowest, n = roof).
  const sorted = [...i.levels].sort((a, b) => a.height_ft - b.height_ft);

  const prepared = sorted.map((lvl) => {
    const wHk = lvl.weight_kip.value * lvl.height_ft ** exponentK;
    if (!Number.isFinite(wHk) || wHk <= 0) throw new CalcRangeError();
    return { lvl, wHk };
  });
  const sumWHk = prepared.reduce((acc, item) => acc + item.wHk, 0);
  const totalWeightKip = prepared.reduce((acc, item) => acc + item.lvl.weight_kip.value, 0);
  if (!Number.isFinite(sumWHk) || sumWHk <= 0 || !Number.isFinite(totalWeightKip) || totalWeightKip <= 0) {
    throw new CalcRangeError();
  }

  const distributed = prepared.map(({ lvl, wHk }) => {
    const cvx = wHk / sumWHk;
    const fxKip = cvx * v;
    return { lvl, wHk, cvx, fxKip };
  });
  const sumCvx = distributed.reduce((acc, item) => acc + item.cvx, 0);
  const sumFxKip = distributed.reduce((acc, item) => acc + item.fxKip, 0);

  const sdsIe = i.sds_g !== undefined && i.ie !== undefined ? i.sds_g.value * i.ie.value : null;
  const diaphragmChecked = sdsIe !== null;

  const levels: SeismicStoryResult[] = [];
  let baseOverturningMomentKipFt = 0;
  let maxFpxKip: number | null = diaphragmChecked ? 0 : null;

  // Walk down from the roof. Only the shear above the current level
  // contributes to its moment. This avoids copying and summing each suffix.
  let storyShearKip = 0;
  let overturningMomentKipFt = 0;
  let cumulativeWeightKip = 0;
  let aboveFt: number | undefined;
  for (let idx = distributed.length - 1; idx >= 0; idx--) {
    const row = distributed[idx];
    if (!row) throw new CalcRangeError();
    const { lvl, wHk, cvx, fxKip } = row;
    if (aboveFt !== undefined) overturningMomentKipFt += storyShearKip * (aboveFt - lvl.height_ft);
    aboveFt = lvl.height_ft;
    storyShearKip += fxKip;
    cumulativeWeightKip += lvl.weight_kip.value;
    baseOverturningMomentKipFt += fxKip * lvl.height_ft;

    const wPxExplicit = lvl.w_px_kip !== undefined;
    const wPxKip = lvl.w_px_kip ? lvl.w_px_kip.value : lvl.weight_kip.value;
    const wPxSource = lvl.w_px_kip ? lvl.w_px_kip.source : lvl.weight_kip.source;

    let fpxRawKip: number | null = null;
    let fpxMinKip: number | null = null;
    let fpxMaxKip: number | null = null;
    let fpxKip: number | null = null;
    let fpxGoverns: DiaphragmForceGoverns | null = null;

    if (sdsIe !== null) {
      fpxRawKip = (storyShearKip / cumulativeWeightKip) * wPxKip;
      fpxMinKip = 0.2 * sdsIe * wPxKip;
      fpxMaxKip = 0.4 * sdsIe * wPxKip;
      if (fpxRawKip < fpxMinKip) {
        fpxKip = fpxMinKip;
        fpxGoverns = "fpxMin";
      } else if (fpxRawKip > fpxMaxKip) {
        fpxKip = fpxMaxKip;
        fpxGoverns = "fpxMax";
      } else {
        fpxKip = fpxRawKip;
        fpxGoverns = "fpx";
      }
      if (![fpxRawKip, fpxMinKip, fpxMaxKip, fpxKip].every((n) => Number.isFinite(n) && n >= 0)) {
        throw new CalcRangeError();
      }
      maxFpxKip = maxFpxKip === null ? fpxKip : Math.max(maxFpxKip, fpxKip);
    }

    if (![cvx, fxKip, storyShearKip, overturningMomentKipFt, cumulativeWeightKip].every((n) => Number.isFinite(n) && n >= 0)) {
      throw new CalcRangeError();
    }

    levels.push({
      index: idx + 1,
      name: lvl.name,
      heightFt: lvl.height_ft,
      weightKip: lvl.weight_kip.value,
      weightSource: lvl.weight_kip.source,
      wPxKip,
      wPxSource,
      wPxExplicit,
      wHk,
      cvx,
      fxKip,
      storyShearKip,
      overturningMomentKipFt,
      cumulativeWeightKip,
      fpxRawKip,
      fpxMinKip,
      fpxMaxKip,
      fpxKip,
      fpxGoverns,
    });
  }
  levels.reverse();

  const effectiveHeightFt = baseOverturningMomentKipFt / v;
  if (![sumCvx, sumFxKip, baseOverturningMomentKipFt, effectiveHeightFt].every((n) => Number.isFinite(n) && n > 0)) {
    throw new CalcRangeError();
  }

  return {
    baseShearKip: v,
    periodS,
    exponentK,
    exponentBasis,
    totalWeightKip,
    sumWHk,
    sumCvx,
    sumFxKip,
    baseOverturningMomentKipFt,
    effectiveHeightFt,
    diaphragmChecked,
    maxFpxKip,
    levels,
  };
}

const DIAPHRAGM_GOVERNS_CITE: Readonly<Record<DiaphragmForceGoverns, CalcCitation>> = {
  fpx: DIAPHRAGM_FPX,
  fpxMin: DIAPHRAGM_FPX_MIN,
  fpxMax: DIAPHRAGM_FPX_MAX,
};

type Output = CalcOutput<SeismicVerticalDistributionResult>;

export function runSeismicVerticalDistribution(i: z.output<typeof seismicVerticalDistributionInputSchema>): Output {
  const r = seismicVerticalDistribution(i);
  const givenV = givenCite("V", i.base_shear_kip, "design_criteria");
  const givenT = givenCite("T", i.period_s, "design_criteria");
  const givenSds = i.sds_g ? givenCite("S_DS", i.sds_g, "design_criteria") : null;
  const givenIe = i.ie ? givenCite("I_e", i.ie, "code") : null;
  const weightCites: CalcCitation[] = r.levels.map((lvl) => givenCite(`w_${lvl.index} (${lvl.name})`, { value: lvl.weightKip, source: lvl.weightSource }, "design_criteria"));
  const explicitWpxCites: CalcCitation[] = r.levels
    .filter((lvl) => lvl.wPxExplicit)
    .map((lvl) => givenCite(`w_p${lvl.index} (${lvl.name})`, { value: lvl.wPxKip, source: lvl.wPxSource }, "design_criteria"));

  const values: CalcValueRow[] = [
    { key: "k", label: "Vertical distribution exponent k", value: roundTo(r.exponentK, 4), unit: "ratio", cite: [VERTICAL_EXPONENT_K, givenT] },
    { key: "total_weight", label: "Total effective seismic weight W", value: roundTo(r.totalWeightKip, 2), unit: "kip", cite: [VERTICAL_CVX, ...weightCites] },
    { key: "sum_w_h_k", label: "Sum of w_i·h_i^k", value: roundTo(r.sumWHk, 2), unit: null, cite: [VERTICAL_CVX, VERTICAL_EXPONENT_K, ...weightCites] },
    { key: "base_shear", label: "Seismic base shear V (sum of F_x)", value: roundTo(r.sumFxKip, 2), unit: "kip", cite: [VERTICAL_FX, givenV] },
    { key: "base_overturning_moment", label: "Base overturning moment M_base", value: roundTo(r.baseOverturningMomentKipFt, 2), unit: "kip.ft", cite: [VERTICAL_OVERTURNING, VERTICAL_FX, givenV] },
    { key: "effective_height", label: "Resultant seismic force height h_eff = M_base / V", value: roundTo(r.effectiveHeightFt, 2), unit: "ft", cite: [VERTICAL_OVERTURNING, givenV] },
  ];

  const kWords =
    r.exponentBasis === "short_period"
      ? `T = ${r.periodS} s <= 0.5 s => k = 1.0`
      : r.exponentBasis === "long_period"
        ? `T = ${r.periodS} s >= 2.5 s => k = 2.0`
        : `0.5 s < T = ${r.periodS} s < 2.5 s => k = 1 + 0.5×(${r.periodS} - 0.5) = ${roundTo(r.exponentK, 4)}`;

  const steps: CalcStepRow[] = [
    { label: "Distribution exponent k", detail: `ASCE 7-22 §12.8.3: ${kWords}`, cite: [VERTICAL_EXPONENT_K, givenT] },
    { label: "Sum of w_i·h_i^k", detail: `Eq. ${EQ.cvx} denominator across ${r.levels.length} level(s): sum(w_i·h_i^k) = ${roundTo(r.sumWHk, 2)} (total W = ${roundTo(r.totalWeightKip, 2)} kip)`, cite: [VERTICAL_CVX, ...weightCites] },
  ];

  for (const lvl of r.levels) {
    const prefix = `level_${lvl.index}`;
    const wCite = givenCite(`w_${lvl.index} (${lvl.name})`, { value: lvl.weightKip, source: lvl.weightSource }, "design_criteria");
    const fpxCites: CalcCitation[] =
      lvl.fpxGoverns !== null
        ? [
            DIAPHRAGM_FPX,
            DIAPHRAGM_GOVERNS_CITE[lvl.fpxGoverns],
            ...(givenSds ? [givenSds] : []),
            ...(givenIe ? [givenIe] : []),
            ...(lvl.wPxExplicit ? [givenCite(`w_p${lvl.index} (${lvl.name})`, { value: lvl.wPxKip, source: lvl.wPxSource }, "design_criteria")] : [wCite]),
          ]
        : [DIAPHRAGM_FPX];

    values.push(
      { key: `${prefix}_cvx`, label: `Level ${lvl.index} (${lvl.name}) distribution factor C_vx`, value: roundTo(lvl.cvx, 6), unit: "ratio", cite: [VERTICAL_CVX, VERTICAL_EXPONENT_K, wCite] },
      { key: `${prefix}_fx`, label: `Level ${lvl.index} (${lvl.name}) lateral force F_x`, value: roundTo(lvl.fxKip, 2), unit: "kip", cite: [VERTICAL_FX, VERTICAL_CVX, givenV, wCite] },
      { key: `${prefix}_vx`, label: `Level ${lvl.index} (${lvl.name}) story shear V_x`, value: roundTo(lvl.storyShearKip, 2), unit: "kip", cite: [VERTICAL_STORY_SHEAR, VERTICAL_FX, givenV] },
      { key: `${prefix}_mx`, label: `Level ${lvl.index} (${lvl.name}) overturning moment M_x`, value: roundTo(lvl.overturningMomentKipFt, 2), unit: "kip.ft", cite: [VERTICAL_OVERTURNING, VERTICAL_FX, givenV] },
      {
        key: `${prefix}_f_px_kip`,
        label: `Level ${lvl.index} (${lvl.name}) diaphragm design force F_px`,
        value: lvl.fpxKip !== null ? roundTo(lvl.fpxKip, 2) : null,
        unit: lvl.fpxKip !== null ? "kip" : null,
        cite: fpxCites,
      },
    );

    const fpxStep =
      lvl.fpxKip !== null && lvl.fpxRawKip !== null && lvl.fpxMinKip !== null && lvl.fpxMaxKip !== null && lvl.fpxGoverns !== null
        ? `; F_px raw = ${roundTo(lvl.fpxRawKip, 2)} kip, bounds [${roundTo(lvl.fpxMinKip, 2)}, ${roundTo(lvl.fpxMaxKip, 2)}] kip => F_px = ${roundTo(lvl.fpxKip, 2)} kip (Eq. ${EQ[lvl.fpxGoverns]})`
        : "";
    steps.push({
      label: `Level ${lvl.index}: ${lvl.name} (h = ${lvl.heightFt} ft)`,
      detail: `w_x = ${lvl.weightKip} kip, w_x·h_x^k = ${roundTo(lvl.wHk, 2)}, C_vx = ${roundTo(lvl.cvx, 6)}, F_x = ${roundTo(lvl.fxKip, 2)} kip, V_x = ${roundTo(lvl.storyShearKip, 2)} kip, M_x = ${roundTo(lvl.overturningMomentKipFt, 2)} kip.ft${fpxStep}`,
      cite: [VERTICAL_CVX, VERTICAL_FX, VERTICAL_STORY_SHEAR, VERTICAL_OVERTURNING, wCite, ...(lvl.fpxGoverns ? [DIAPHRAGM_GOVERNS_CITE[lvl.fpxGoverns]] : [])],
    });
  }

  values.push({
    key: "f_px_kip",
    label: "Maximum diaphragm design force max(F_px)",
    value: r.maxFpxKip !== null ? roundTo(r.maxFpxKip, 2) : null,
    unit: r.maxFpxKip !== null ? "kip" : null,
    cite: [
      DIAPHRAGM_FPX,
      ...(r.diaphragmChecked ? [DIAPHRAGM_FPX_MIN, DIAPHRAGM_FPX_MAX] : []),
      ...(givenSds ? [givenSds] : []),
      ...(givenIe ? [givenIe] : []),
      ...explicitWpxCites,
    ],
  });

  steps.push({
    label: "Base overturning moment",
    detail: `M_base = sum(F_i·h_i) = ${roundTo(r.baseOverturningMomentKipFt, 2)} kip.ft (resultant height h_eff = M_base / V = ${roundTo(r.effectiveHeightFt, 2)} ft)`,
    cite: [VERTICAL_OVERTURNING, givenV],
  });

  const issues: CalcIssueRow[] = [];
  if (r.diaphragmChecked) issues.push({ severity: "info", message: DIAPHRAGM_LIMITS, cite: [DIAPHRAGM_FPX] });
  if (!r.diaphragmChecked) {
    issues.push(
      notChecked(
        `SDS and Ie were not given, so ASCE 7-22 §12.10.1.1 diaphragm design forces F_px (Eq. ${EQ.fpx} to ${EQ.fpxMax}) were not checked. Give sds_g and ie with their sources to evaluate F_px.`,
      ),
    );
  } else if (r.levels.some((lvl) => !lvl.wPxExplicit)) {
    issues.push({
      severity: "info",
      message: DIAPHRAGM_WEIGHT_BASIS,
      cite: [DIAPHRAGM_FPX],
    });
  }
  issues.push({
    severity: "info",
    message:
      "Equivalent lateral force vertical distribution, story shear, overturning and optional diaphragm F_px only: horizontal distribution to vertical elements and torsion (§12.8.4.2), story drift (§12.8.6), P-delta (§12.8.7), redundancy (ρ), collector forces (§12.10.2) and foundation overturning reduction (§12.13.4) are not checked here.",
    cite: [],
  });
  issues.push({ severity: "info", message: SEISMIC_VERTICAL_INPUTS_NOTE, cite: [] });

  return { values, steps, issues, detail: r };
}

const EX_SITE = "Synthetic value for the example (use the project's base shear calc, hazard report and gravity takeoff)";
export const SEISMIC_VERTICAL_DISTRIBUTION_EXAMPLE: SeismicVerticalDistributionInput = {
  base_shear_kip: { value: 396, source: `${EX_SITE}: ASCE 7-22 §12.8.1 base shear V` },
  period_s: { value: 1.5, source: `${EX_SITE}: ASCE 7-22 §12.8.2 period T` },
  sds_g: { value: 0.8, source: `${EX_SITE}: site hazard report S_DS` },
  ie: { value: 1.0, source: "ASCE 7-22 Table 1.5-2, Risk Category II (example value)" },
  levels: [
    { name: "Level 2", height_ft: 16, weight_kip: { value: 500, source: `${EX_SITE}: floor seismic weight` } },
    { name: "Level 3", height_ft: 36, weight_kip: { value: 500, source: `${EX_SITE}: floor seismic weight` } },
    { name: "Roof", height_ft: 64, weight_kip: { value: 500, source: `${EX_SITE}: roof seismic weight` } },
  ],
};

export const SEISMIC_VERTICAL_DISTRIBUTION_CALC = defineCalc({
  id: SEISMIC_VERTICAL_DISTRIBUTION_CALC_ID,
  version: SEISMIC_VERTICAL_DISTRIBUTION_CALC_VERSION,
  domain: "struct",
  title: "Seismic vertical force distribution, story shear and overturning (ASCE 7-22 §12.8.3)",
  summary:
    "ASCE 7-22 §12.8.3 vertical distribution of seismic forces (exponent k interpolated between 1.0 and 2.0, Eq. 12.8-12 C_vx, Eq. 12.8-11 F_x), §12.8.4 story shear V_x, §12.8.5 story and base overturning moments M_x and M_base, and optional §12.10.1.1 diaphragm design forces F_px bounded by [0.2 S_DS I_e w_px, 0.4 S_DS I_e w_px]. Every seismic parameter and story weight carries its explicit source; omitted S_DS/I_e returns null with a Not checked warning.",
  codeFamily: null,
  needsModel: false,
  input: seismicVerticalDistributionInputSchema,
  example: SEISMIC_VERTICAL_DISTRIBUTION_EXAMPLE,
  references: SEISMIC_VERTICAL_DISTRIBUTION_REFERENCES,
  run: (input) => runSeismicVerticalDistribution(input),
});
