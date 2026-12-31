// SPDX-License-Identifier: Apache-2.0
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetStep, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo, type Sourced } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import {
  ASCE7_22_DRIFT_EQ as EQ,
  SEISMIC_DRIFT_CALC_ID,
  SEISMIC_DRIFT_INPUTS_NOTE,
  runSeismicDrift,
  seismicDriftInputSchema,
  type PDeltaStatus,
  type SeismicDriftInput,
} from "./seismic-drift";

/**
 * `struct.asce7_seismic_drift` as a live calculation block on a sheet (#76,
 * #2318). Reads nothing from the model: its flat options carry `cd`, `ie`,
 * optional `allowable_drift_ratio` and `beta` (each with `<key>_source`), and
 * `stories_json` (or chunked `stories_json_0`, ... via kernel `optionPieces`).
 * Validates and solves through the exact same schema and solver as `CALC_POINT`
 * so script and sheet outputs cannot diverge.
 */

export const SEISMIC_DRIFT_SHEET_ID = SEISMIC_DRIFT_CALC_ID;
export const SEISMIC_DRIFT_SOURCED_KEYS = ["cd", "ie", "allowable_drift_ratio", "beta"] as const;
const KNOWN = new Set<string>([
  ...SEISMIC_DRIFT_SOURCED_KEYS,
  ...SEISMIC_DRIFT_SOURCED_KEYS.map((k) => `${k}_source`),
  "stories_json",
  "mark",
  "useBuiltinFallback",
]);

const fmt = (v: number, places: number) => roundTo(v, places).toLocaleString("en-US", { maximumFractionDigits: places });
const text = (s: string) => printableCalcText(s).replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/§/g, "");
const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 20): CalcSheetInput => ({
  key,
  label: text(label),
  unit,
  bind: { from: "typed", value },
  basis: text(basis),
  maximumFractionDigits,
});
const given = (key: string, label: string, unit: string, { value, source }: Sourced) =>
  typed(key, label, unit, value, roundTo(value, 4) === value ? source : `Given ${value} (${source})`);

/** Build flat `CalcBlockSpec` options for `struct.asce7_seismic_drift`, chunking `stories_json` when longer than `CALC_OPTION_LENGTH`. */
export function seismicDriftSheetOptions(inputs: SeismicDriftInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    cd: inputs.cd.value,
    cd_source: inputs.cd.source,
    ie: inputs.ie.value,
    ie_source: inputs.ie.source,
    ...(inputs.allowable_drift_ratio
      ? { allowable_drift_ratio: inputs.allowable_drift_ratio.value, allowable_drift_ratio_source: inputs.allowable_drift_ratio.source }
      : {}),
    ...(inputs.beta ? { beta: inputs.beta.value, beta_source: inputs.beta.source } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  const encoded = JSON.stringify(inputs.stories);
  if (encoded.length <= CALC_OPTION_LENGTH) out.stories_json = encoded;
  else Object.assign(out, optionPieces("stories_json_", encoded));
  return out;
}

/** Parse flat sheet options into the calc's input shape. Unknown or conflicting options are refused, never dropped. */
export function seismicDriftInputsFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !KNOWN.has(k) && !/^stories_json_\d+$/.test(k)).sort();
  if (unknown.length > 0) {
    return {
      refused: `The seismic drift block doesn't take ${unknown.join(", ")}: give ${SEISMIC_DRIFT_SOURCED_KEYS.join(", ")} each with a <key>_source, and stories_json (or stories_json_0, ...)`,
    };
  }
  const pieces = readOptionPieces(opts, "stories_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.stories_json !== undefined) return { refused: "Provide either stories_json or its numbered pieces, not both." };
  const rawStories = pieces ?? (typeof opts.stories_json === "string" ? opts.stories_json : null);
  if (rawStories === null) return { refused: "The seismic drift block requires stories_json (or stories_json_0, ...)" };
  let stories: unknown;
  try {
    stories = JSON.parse(rawStories);
  } catch {
    return { refused: "The seismic drift block's stories_json is not valid JSON" };
  }
  const inputs: Record<string, unknown> = { stories };
  for (const key of SEISMIC_DRIFT_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  return { inputs };
}

const PDELTA_STATUS_LABEL: Readonly<Record<PDeltaStatus, string>> = {
  not_required: "Not required (theta <= 0.10)",
  amplify: "AMPLIFY (0.10 < theta <= theta_max)",
  potentially_unstable: "UNSTABLE (theta > theta_max)",
  not_checked: "Not checked",
};

export function seismicDriftSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = seismicDriftInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = seismicDriftInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { refused: `The seismic drift block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}` };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runSeismicDrift>["detail"];
  try {
    r = runSeismicDrift(i).detail;
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }

  const mark = request.options?.mark;
  const inputs: CalcSheetInput[] = [
    given("cd", "Deflection amplification factor Cd", "1", i.cd),
    given("ie", "Seismic importance factor Ie", "1", i.ie),
    i.beta
      ? given("beta", "Shear demand-to-capacity ratio beta", "1", i.beta)
      : typed("beta", "Shear demand-to-capacity ratio beta", "1", 1.0, "ASCE 7-22 12.8.7 conservative default (beta = 1.0)", 4),
    ...(i.allowable_drift_ratio ? [given("allowable_drift_ratio", "Allowable drift ratio Delta_a / h_sx", "1", i.allowable_drift_ratio)] : []),
    typed(
      "theta_max",
      "Upper stability limit theta_max",
      "1",
      r.thetaMax,
      r.thetaMaxCapped
        ? `Eq. ${EQ.thetaMax}: 0.5 / (${fmt(r.beta, 4)} x ${r.cd}) = ${fmt(r.thetaMaxUncapped, 4)} > 0.25 => capped at 0.25`
        : `Eq. ${EQ.thetaMax}: 0.5 / (${fmt(r.beta, 4)} x ${r.cd}) = ${fmt(r.thetaMax, 4)} <= 0.25`,
      4,
    ),
    typed("max_drift_in", "Peak design story drift Delta_design", "in", r.maxDriftIn, `Maximum across ${r.stories.length} story(ies)`, 4),
    typed("max_drift_ratio", "Peak design drift ratio Delta_design / h_sx", "1", r.maxDriftRatio, `Maximum across ${r.stories.length} story(ies)`, 6),
    ...(r.maxTheta !== null ? [typed("max_theta", "Peak stability coefficient theta", "1", r.maxTheta, `Governing regime: ${PDELTA_STATUS_LABEL[r.governingPDeltaStatus]}`, 4)] : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "theta_max_uncapped", label: "Eq. 12.8-17 uncapped limit 0.5 / (beta x Cd)", formula: "0.5 / ({beta} * {cd})", unit: "1" },
    ...(i.allowable_drift_ratio
      ? [{ key: "peak_drift_utilization", label: "Peak drift utilization (Delta_design / h_sx) / (Delta_a / h_sx)", formula: "{max_drift_ratio} / {allowable_drift_ratio}", unit: "1" }]
      : []),
    { key: "peak_drift_ratio", label: "Governing design story drift ratio Delta_design / h_sx", formula: "{max_drift_ratio}", unit: "1" },
    { key: "peak_drift_pct", label: "Peak design story drift (% of story height)", formula: "{max_drift_ratio} * 100", unit: "%" },
  ];

  // Structural seismic tables display Roof at top down to Story 1 at bottom.
  const topDown = [...r.stories].reverse();
  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: `Story drift check (ASCE 7-22 12.8.6, Eq. ${EQ.deltaX} & ${EQ.allowableDrift})`,
      headers: ["Story", "h_sx (ft)", "d_xe (in)", "d_x (in)", "Delta (in)", "Ratio", "Allow (in)", "Check"],
      rows: topDown.map((st) => [
        text(st.name),
        fmt(st.storyHeightFt, 2),
        fmt(st.elasticDisplacementIn, 3),
        fmt(st.amplifiedDisplacementIn, 3),
        st.pdeltaStatus === "amplify" ? `${fmt(st.designDriftIn, 3)}*` : fmt(st.designDriftIn, 3),
        fmt(st.designDriftRatio, 4),
        st.allowableDriftIn !== null ? fmt(st.allowableDriftIn, 2) : "N/C",
        st.driftPass === null || st.driftUtilization === null
          ? "Not checked"
          : `${fmt(st.driftUtilization, 3)} ${st.driftPass ? "PASS" : "FAIL"}`,
      ]),
    },
    {
      title: `P-Delta stability check (ASCE 7-22 12.8.7, Eq. ${EQ.theta} & ${EQ.thetaMax})`,
      headers: ["Story", "P_x (kip)", "V_x (kip)", "theta_x", "theta_max", "a_d", "P-Delta status"],
      rows: topDown.map((st) => [
        text(st.name),
        st.gravityLoadPxKip !== null ? fmt(st.gravityLoadPxKip, 1) : "N/C",
        st.storyShearVxKip !== null ? fmt(st.storyShearVxKip, 1) : "N/C",
        st.theta !== null ? fmt(st.theta, 4) : "N/C",
        fmt(r.thetaMax, 4),
        st.amplificationFactor !== null ? fmt(st.amplificationFactor, 4) : "—",
        PDELTA_STATUS_LABEL[st.pdeltaStatus],
      ]),
    },
  ];

  const overallWord =
    r.passes === true
      ? "PASS (all stories within allowable drift and P-Delta limits)"
      : r.passes === false
        ? "FAIL (one or more stories exceed allowable drift or P-Delta stability limit)"
        : "INCOMPLETE (allowable drift and/or P-Delta inputs omitted on one or more stories)";

  return {
    template: SEISMIC_DRIFT_SHEET_ID,
    title: text(`Seismic story drift and P-Delta stability (ASCE 7-22 12.8.6 & 12.8.7)${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: `ASCE/SEI 7 12.8.6, Eq. ${EQ.deltaX}`, edition: "7-22", note: "Amplified deflection delta_x = Cd delta_xe / Ie; story drift Delta_x = delta_x - delta_(x-1)" },
      {
        section: `ASCE/SEI 7 12.12.1, ${EQ.allowableDrift}`,
        edition: "7-22",
        note: r.allowableDriftRatio !== null
          ? `Allowable drift Delta_a = ${fmt(r.allowableDriftRatio, 4)} h_sx; peak utilization = ${fmt(r.maxDriftUtilization ?? 0, 4)} (${r.driftPasses ? "PASS" : "FAIL"})`
          : "Not checked: allowable_drift_ratio was not given (drift utilization and pass/fail are null)",
      },
      {
        section: `ASCE/SEI 7 12.8.7, Eq. ${EQ.theta} and ${EQ.thetaMax}`,
        edition: "7-22",
        note:
          r.pdeltaCheckedCount > 0
            ? `theta_max = min(0.5 / (beta Cd), 0.25) = ${fmt(r.thetaMax, 4)}; peak theta = ${fmt(r.maxTheta ?? 0, 4)}; governing regime: ${PDELTA_STATUS_LABEL[r.governingPDeltaStatus]}${r.pdeltaUncheckedCount > 0 ? ` (${r.pdeltaUncheckedCount} story(ies) not checked)` : ""}`
            : "Not checked: gravity_load_px_kip and story_shear_vx_kip were not given (theta is null)",
      },
      { section: "Summary", note: overallWord },
      { section: "Basis", note: text(SEISMIC_DRIFT_INPUTS_NOTE) },
      { section: "Not checked here", note: "torsional irregularity and amplification Ax (12.8.4.3), orthogonal combinations (12.5.3), seismic separation (12.12.3), redundancy (rho), and nonlinear P-Delta analysis" },
    ],
    sections,
    result: { key: "peak_drift_pct", label: "Peak design story drift (% of h_sx)" },
  };
}

export const SEISMIC_DRIFT_SHEET: CalcSheetTemplateRow = {
  id: SEISMIC_DRIFT_SHEET_ID,
  label: "Seismic story drift and P-Delta (ASCE 7-22 12.8.6 & 12.8.7)",
  discipline: "structure",
  build: (_model, request) => seismicDriftSheetSpec(request),
  // Every input is on the block: no element edit changes what it prints.
  additionalReads: () => () => false,
};
