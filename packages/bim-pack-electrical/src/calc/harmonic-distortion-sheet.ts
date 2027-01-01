// SPDX-License-Identifier: Apache-2.0
import {
  CALC_OPTION_LENGTH,
  optionPieces,
  readOptionPieces,
  type CalcSheetBuildRequest,
  type CalcSheetInput,
  type CalcSheetSpec,
  type CalcSheetStep,
  type CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  HARMONIC_DISTORTION_CALC_ID,
  HARMONIC_LOAD_PRESET_SPECTRA,
  harmonicDistortionInputSchema,
  runHarmonicDistortionIeee519,
  type HarmonicDistortionInput,
} from "./harmonic-distortion";

/**
 * `electrical.harmonic_distortion_ieee519` as a live calculation block on a
 * sheet. Validates and solves through the exact same Zod schema and solver as
 * `CALC_POINT` so script and sheet outputs cannot diverge.
 */
export const HARMONIC_DISTORTION_SHEET_ID = HARMONIC_DISTORTION_CALC_ID;

const SCALAR_OPTION_NAMES = [
  "bus_voltage_v",
  "max_demand_load_current_a",
  "short_circuit_current_a",
  "fundamental_current_a",
  "fundamental_voltage_v",
  "system_type",
  "load_preset",
  "eddy_current_loss_factor",
  "transformer_kva",
] as const;

const KNOWN_SHEET_OPTIONS = new Set<string>([
  ...SCALAR_OPTION_NAMES,
  "current_harmonics_json",
  "voltage_harmonics_json",
  "mark",
  "useBuiltinFallback",
]);

const fmt = (v: number, places: number) => round(v, places).toLocaleString("en-US", { maximumFractionDigits: places });
const printable = (s: string) => s.replace(/…/g, "...").replace(/[–—]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/§/g, "");
const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 4): CalcSheetInput => ({
  key,
  label: printable(label),
  unit,
  bind: { from: "typed", value },
  basis: printable(basis),
  maximumFractionDigits,
});

function writeChunkedJson(out: Record<string, string | number>, key: string, value: unknown): void {
  const encoded = JSON.stringify(value);
  if (encoded.length <= CALC_OPTION_LENGTH) out[key] = encoded;
  else Object.assign(out, optionPieces(`${key}_`, encoded));
}

function readChunkedJson(
  opts: Readonly<Record<string, unknown>>,
  key: string,
  label: string,
): { readonly present: false } | { readonly present: true; readonly value: unknown } | { readonly refused: string } {
  const pieces = readOptionPieces(opts, `${key}_`);
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts[key] !== undefined) return { refused: `Provide either ${key} or its numbered pieces, not both.` };
  const raw = pieces ?? (typeof opts[key] === "string" ? opts[key] : null);
  if (raw === null) {
    if (opts[key] !== undefined) return { refused: `${label} option ${key} must be a JSON string.` };
    return { present: false };
  }
  try {
    return { present: true, value: JSON.parse(raw) };
  } catch {
    return { refused: `${label} option ${key} is not valid JSON.` };
  }
}

/** Build flat `CalcBlockSpec` options for `electrical.harmonic_distortion_ieee519`, chunking JSON arrays when longer than `CALC_OPTION_LENGTH`. */
export function harmonicDistortionSheetOptions(inputs: HarmonicDistortionInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    bus_voltage_v: inputs.bus_voltage_v,
    max_demand_load_current_a: inputs.max_demand_load_current_a,
    short_circuit_current_a: inputs.short_circuit_current_a,
    ...(inputs.fundamental_current_a !== undefined ? { fundamental_current_a: inputs.fundamental_current_a } : {}),
    ...(inputs.fundamental_voltage_v !== undefined ? { fundamental_voltage_v: inputs.fundamental_voltage_v } : {}),
    ...(inputs.system_type !== undefined ? { system_type: inputs.system_type } : {}),
    ...(inputs.load_preset !== undefined ? { load_preset: inputs.load_preset } : {}),
    ...(inputs.eddy_current_loss_factor !== undefined ? { eddy_current_loss_factor: inputs.eddy_current_loss_factor } : {}),
    ...(inputs.transformer_kva !== undefined ? { transformer_kva: inputs.transformer_kva } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  if (inputs.current_harmonics !== undefined) writeChunkedJson(out, "current_harmonics_json", inputs.current_harmonics);
  if (inputs.voltage_harmonics !== undefined) writeChunkedJson(out, "voltage_harmonics_json", inputs.voltage_harmonics);
  return out;
}

/** Parse flat sheet options into the calc's input shape. Unknown or conflicting options are refused, never dropped. */
export function harmonicDistortionInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_SHEET_OPTIONS.has(k) && !/^(current|voltage)_harmonics_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The harmonic distortion block does not take ${unknown.join(", ")}: use ${SCALAR_OPTION_NAMES.join(", ")}, current_harmonics_json, voltage_harmonics_json, or mark.`,
    };
  }

  const inputs: Record<string, unknown> = {};
  for (const key of SCALAR_OPTION_NAMES) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }

  const cur = readChunkedJson(opts, "current_harmonics_json", "The harmonic distortion block");
  if ("refused" in cur) return cur;
  if (cur.present) inputs.current_harmonics = cur.value;

  const volt = readChunkedJson(opts, "voltage_harmonics_json", "The harmonic distortion block");
  if ("refused" in volt) return volt;
  if (volt.present) inputs.voltage_harmonics = volt.value;

  return { inputs };
}

export function harmonicDistortionSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = harmonicDistortionInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = harmonicDistortionInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The harmonic distortion block's options are invalid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }

  const r = runHarmonicDistortionIeee519(parsed.data).detail;
  const mark = request.options?.mark;

  const inputs: CalcSheetInput[] = [
    typed("bus_voltage_v", "Nominal PCC bus voltage", "V", r.busVoltageV, `IEEE 519-2022 Table 1 tier: ${r.voltageTier.label}`, 2),
    typed("i_l", "Max demand load current I_L", "A", r.maxDemandLoadCurrentA, r.fundamentalDefaultedToIl ? "I_1 = I_L (max demand)" : `Fundamental I_1 = ${fmt(r.fundamentalCurrentA, 2)} A`, 2),
    typed("i_sc", "Available short-circuit current I_SC", "A", r.shortCircuitCurrentA, `I_SC / I_L = ${fmt(r.iscIlRatio, 2)} (${r.currentTier.label})`, 2),
    typed("tdd_pct", "Total Demand Distortion (TDD)", "%", r.tddPct, r.currentTable2Applicable ? `Table 2 limit ${r.currentTier.tddLimitPct}% (${r.tddPass ? "PASS" : "FAIL"})` : "Outside 120 V - 69 kV Table 2 scope", 2),
    typed("thd_i_pct", "Current THD (THD_I)", "%", r.thdIPct, `Referenced to fundamental I_1 = ${fmt(r.fundamentalCurrentA, 2)} A`, 2),
    ...(r.thdVPct !== null
      ? [typed("thd_v_pct", "Voltage THD (THD_V)", "%", r.thdVPct, `Table 1 limit ${r.voltageTier.thdLimitPct}% (${r.voltageThdPass ? "PASS" : "FAIL"})`, 2)]
      : []),
    typed("k_factor", "Transformer K-factor", "1", r.kFactor, `Recommended tier: ${r.recommendedKRating}; F_HL = ${fmt(r.harmonicLossFactorFhl, 4)}`, 4),
    typed("p_ec_r", "Rated eddy-current loss factor P_EC_R", "1", r.eddyCurrentLossFactor, "IEEE C57.110-2018", 4),
    typed("i_max_pu", "IEEE C57.110 derating factor I_max_pu", "1", r.iMaxPu, r.transformerDeratedKva !== null && r.transformerRatedKva !== null ? `Derated ${fmt(r.transformerDeratedKva, 1)} kVA of ${fmt(r.transformerRatedKva, 1)} kVA` : "Per-unit permissible load", 4),
    ...(r.triplenNeutralCurrentA !== null && r.neutralToPhasePct !== null
      ? [typed("i_n", "3ph-4w wye triplen neutral current I_N", "A", r.triplenNeutralCurrentA, `${fmt(r.neutralToPhasePct, 1)}% of phase RMS${r.neutralOversizingRequired ? " (200%-rated neutral required)" : ""}`, 2)]
      : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "isc_il", label: "Short-circuit ratio I_SC / I_L", formula: "{i_sc} / {i_l}", unit: "1" },
    { key: "tdd_result", label: "Total Demand Distortion (TDD)", formula: "{tdd_pct}", unit: "%" },
    { key: "c57_derating", label: "Transformer derating factor sqrt((1 + P_EC_R) / (1 + K * P_EC_R))", formula: "sqrt((1 + {p_ec_r}) / (1 + {k_factor} * {p_ec_r}))", unit: "1" },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: `Current harmonics (IEEE 519-2022 Table 2, ${r.currentTier.label})`,
      headers: ["Order h", "Parity", "I_h (A)", "% of I_1", "% of I_L", "Limit (%)", "Check"],
      rows:
        r.currentHarmonics.length > 0
          ? r.currentHarmonics.map((h) => [
              String(h.order),
              h.triplen ? "odd (triplen)" : h.parity,
              fmt(h.amps, 2),
              fmt(h.pctOfFundamental, 2),
              fmt(h.pctOfIl, 2),
              h.limitPct !== null ? fmt(h.limitPct, 2) : "N/A",
              h.pass === null ? "N/A" : h.pass ? "PASS" : "FAIL",
            ])
          : [["(none)", "-", "0.00", "0.00", "0.00", "-", "PASS (linear)"]],
    },
    ...(r.voltageChecked
      ? [
          {
            title: `Voltage harmonics (IEEE 519-2022 Table 1, ${r.voltageTier.label})`,
            headers: ["Order h", "V_h (V)", "% of V_1", "Limit (%)", "Check"],
            rows:
              r.voltageHarmonics.length > 0
                ? r.voltageHarmonics.map((v) => [
                    String(v.order),
                    fmt(v.volts, 2),
                    fmt(v.pctOfFundamental, 2),
                    fmt(v.limitPct, 2),
                    v.pass ? "PASS" : "FAIL",
                  ])
                : [["(none)", "0.00", "0.00", fmt(r.voltageTier.individualLimitPct, 2), "PASS"]],
          },
        ]
      : []),
    {
      title: "Transformer K-factor, IEEE C57.110-2018 derating & neutral summary",
      headers: ["Metric", "Value", "Basis / Status"],
      rows: [
        ["Phase RMS current (I_rms)", `${fmt(r.phaseRmsCurrentA, 2)} A`, `Fundamental I_1 = ${fmt(r.fundamentalCurrentA, 2)} A`],
        ["K-factor / F_HL", `${fmt(r.kFactor, 4)} / ${fmt(r.harmonicLossFactorFhl, 4)}`, `Recommended tier: ${r.recommendedKRating}`],
        ["Derating factor (I_max_pu)", fmt(r.iMaxPu, 4), `P_EC_R = ${fmt(r.eddyCurrentLossFactor, 4)}`],
        [
          "Transformer capacity",
          r.transformerDeratedKva !== null && r.transformerRatedKva !== null
            ? `${fmt(r.transformerDeratedKva, 1)} kVA (of ${fmt(r.transformerRatedKva, 1)} kVA)`
            : "Not specified",
          r.transformerLoadingPctOfDerated !== null
            ? `Load ${fmt(r.loadApparentKva, 1)} kVA (${fmt(r.transformerLoadingPctOfDerated, 1)}% of derated - ${r.transformerStatus.toUpperCase()})`
            : `Load apparent power = ${fmt(r.loadApparentKva, 1)} kVA`,
        ],
        [
          "Triplen neutral current (I_N)",
          r.triplenNeutralCurrentA !== null ? `${fmt(r.triplenNeutralCurrentA, 2)} A` : "N/A",
          r.neutralToPhasePct !== null
            ? `${fmt(r.neutralToPhasePct, 1)}% of phase RMS${r.neutralOversizingRequired ? " - OVERSIZE NEUTRAL (200%)" : " (within 100%)"}`
            : `System ${r.systemType}`,
        ],
      ],
    },
  ];

  return {
    template: HARMONIC_DISTORTION_SHEET_ID,
    title: printable(
      `Harmonic distortion & K-factor derating (IEEE 519-2022 / C57.110-2018)${typeof mark === "string" && mark.trim() ? ` - ${mark.trim()}` : ""}`,
    ),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      {
        section: "IEEE Std 519-2022 Table 1",
        edition: "2022",
        note: r.voltageChecked && r.thdVPct !== null
          ? `${r.voltageTier.label}: THD_V = ${fmt(r.thdVPct, 2)}% (limit ${r.voltageTier.thdLimitPct}%), max ind = ${fmt(r.maxIndividualVoltagePct ?? 0, 2)}% (limit ${r.voltageTier.individualLimitPct}%) -> ${r.voltageStatus.toUpperCase()}`
          : `${r.voltageTier.label}: voltage_harmonics omitted (not checked)`,
      },
      {
        section: "IEEE Std 519-2022 Table 2",
        edition: "2022",
        note: r.currentTable2Applicable
          ? `${r.currentTier.label}: TDD = ${fmt(r.tddPct, 2)}% (limit ${r.currentTier.tddLimitPct}%), even harmonics at 25% of odd -> ${r.currentStatus.toUpperCase()}`
          : `Bus voltage ${r.busVoltageV} V outside Table 2 (120 V - 69 kV) scope`,
      },
      {
        section: "IEEE Std C57.110-2018",
        edition: "2018",
        note: `K = ${fmt(r.kFactor, 4)} (${r.recommendedKRating}), F_HL = ${fmt(r.harmonicLossFactorFhl, 4)}, I_max_pu = ${fmt(r.iMaxPu, 4)} at P_EC_R = ${r.eddyCurrentLossFactor}`,
      },
      ...(r.loadPreset !== null ? [{ section: "Spectrum basis", note: printable(HARMONIC_LOAD_PRESET_SPECTRA[r.loadPreset].note) }] : []),
      { section: "Status", note: printable(`${r.status.toUpperCase()} - ${r.governingLimit}`) },
    ],
    sections,
    result: { key: "tdd_result", label: "Total Demand Distortion (TDD %)" },
  };
}

export const HARMONIC_DISTORTION_SHEET: CalcSheetTemplateRow = {
  id: HARMONIC_DISTORTION_SHEET_ID,
  label: "Harmonic distortion & K-factor (IEEE 519-2022 / C57.110)",
  discipline: "electrical",
  build: (_model, request) => harmonicDistortionSheetSpec(request),
  additionalReads: () => () => false,
};
