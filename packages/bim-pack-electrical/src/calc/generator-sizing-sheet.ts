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
  GENERATOR_SIZING_CALC_ID,
  generatorSizingInputSchema,
  runGeneratorSizing,
  type GeneratorGoverningCriterion,
  type GeneratorSizingInput,
} from "./generator-sizing";

/**
 * `electrical.generator_sizing` as a live calculation block on a sheet (#822).
 * Flat scalar options carry site, rating, selected generator and fuel parameters,
 * while `steps_json` (or chunked `steps_json_0`, ... via kernel `optionPieces`)
 * carries the ordered step-loading schedule. Validates and solves through the
 * exact same schema and solver as `CALC_POINT` so script and sheet outputs
 * cannot diverge.
 */

export const GENERATOR_SIZING_SHEET_ID = GENERATOR_SIZING_CALC_ID;

const SCALAR_KEYS = [
  "voltage_v",
  "phases",
  "duty",
  "fuel",
  "aspiration",
  "rated_pf",
  "max_voltage_dip_pct",
  "max_freq_dip_pct",
  "xd_double_prime_pu",
  "xd_double_prime_pu_source",
  "altitude_ft",
  "ambient_temp_f",
  "spare_capacity_pct",
  "selected_gen_kw",
  "selected_gen_skva",
  "runtime_hours",
  "fuel_load_basis",
  "tank_unusable_margin_pct",
  "selected_tank_gal",
] as const;

const KNOWN = new Set<string>([
  ...SCALAR_KEYS,
  "steps_json",
  "mark",
  "useBuiltinFallback",
]);

/** Plain ASCII-safe text for printed sheet fonts (no pipe characters, em-dashes, or missing glyphs). */
const printable = (s: string): string =>
  s
    .replace(/\|/g, "/")
    .replace(/…/g, "...")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "");

const fmt = (v: number, places: number): string =>
  round(v, places).toLocaleString("en-US", { maximumFractionDigits: places });

const typed = (
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 4,
): CalcSheetInput => ({
  key,
  label: printable(label),
  unit,
  bind: { from: "typed", value },
  basis: printable(basis),
  maximumFractionDigits,
});

const CRITERION_LABEL: Readonly<Record<GeneratorGoverningCriterion, string>> = {
  running_kw: "Steady-state running kW",
  peak_starting_kw: "Peak step starting kW",
  harmonic_kva: "Alternator harmonic kVA",
  voltage_dip: "Transient voltage dip",
};

/** Build flat `CalcBlockSpec` options for `electrical.generator_sizing`, chunking `steps_json` over 400 chars. */
export function generatorSizingSheetOptions(
  inputs: GeneratorSizingInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    voltage_v: inputs.voltage_v,
    ...(inputs.phases !== undefined ? { phases: inputs.phases } : {}),
    ...(inputs.duty !== undefined ? { duty: inputs.duty } : {}),
    ...(inputs.fuel !== undefined ? { fuel: inputs.fuel } : {}),
    ...(inputs.aspiration !== undefined ? { aspiration: inputs.aspiration } : {}),
    ...(inputs.rated_pf !== undefined ? { rated_pf: inputs.rated_pf } : {}),
    ...(inputs.max_voltage_dip_pct !== undefined ? { max_voltage_dip_pct: inputs.max_voltage_dip_pct } : {}),
    ...(inputs.max_freq_dip_pct !== undefined ? { max_freq_dip_pct: inputs.max_freq_dip_pct } : {}),
    ...(inputs.altitude_ft !== undefined ? { altitude_ft: inputs.altitude_ft } : {}),
    ...(inputs.ambient_temp_f !== undefined ? { ambient_temp_f: inputs.ambient_temp_f } : {}),
    ...(inputs.spare_capacity_pct !== undefined ? { spare_capacity_pct: inputs.spare_capacity_pct } : {}),
    ...(inputs.selected_gen_kw !== undefined ? { selected_gen_kw: inputs.selected_gen_kw } : {}),
    ...(inputs.selected_gen_skva !== undefined ? { selected_gen_skva: inputs.selected_gen_skva } : {}),
    ...(inputs.runtime_hours !== undefined ? { runtime_hours: inputs.runtime_hours } : {}),
    ...(inputs.fuel_load_basis !== undefined ? { fuel_load_basis: inputs.fuel_load_basis } : {}),
    ...(inputs.tank_unusable_margin_pct !== undefined ? { tank_unusable_margin_pct: inputs.tank_unusable_margin_pct } : {}),
    ...(inputs.selected_tank_gal !== undefined ? { selected_tank_gal: inputs.selected_tank_gal } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };

  if (inputs.xd_double_prime_pu !== undefined) {
    if (typeof inputs.xd_double_prime_pu === "number") {
      out.xd_double_prime_pu = inputs.xd_double_prime_pu;
    } else {
      out.xd_double_prime_pu = inputs.xd_double_prime_pu.value;
      out.xd_double_prime_pu_source = inputs.xd_double_prime_pu.source;
    }
  }

  const encoded = JSON.stringify(inputs.steps);
  if (encoded.length <= CALC_OPTION_LENGTH) out.steps_json = encoded;
  else Object.assign(out, optionPieces("steps_json_", encoded));
  return out;
}

/** Parse flat sheet options into the calc's input shape. Unknown or conflicting options are refused. */
export function generatorSizingInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !KNOWN.has(k) && !/^steps_json_\d+$/.test(k)).sort();
  if (unknown.length > 0) {
    return {
      refused: `The generator sizing block does not accept ${unknown.join(", ")}. Supply site/generator options and steps_json (or steps_json_0, ...).`,
    };
  }
  const pieces = readOptionPieces(opts, "steps_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.steps_json !== undefined) {
    return { refused: "Provide either steps_json or numbered steps_json_0... pieces, not both." };
  }
  const rawSteps = pieces ?? (typeof opts.steps_json === "string" ? opts.steps_json : null);
  if (rawSteps === null) {
    return { refused: "The generator sizing block requires steps_json (or steps_json_0, ...)." };
  }
  let steps: unknown;
  try {
    steps = JSON.parse(rawSteps);
  } catch {
    return { refused: "The generator sizing block's steps_json is not valid JSON." };
  }

  const inputs: Record<string, unknown> = { steps };
  for (const key of SCALAR_KEYS) {
    if (key === "xd_double_prime_pu" || key === "xd_double_prime_pu_source") continue;
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  if (opts.xd_double_prime_pu !== undefined || opts.xd_double_prime_pu_source !== undefined) {
    if (opts.xd_double_prime_pu_source !== undefined) {
      inputs.xd_double_prime_pu = {
        value: opts.xd_double_prime_pu,
        source: opts.xd_double_prime_pu_source,
      };
    } else {
      inputs.xd_double_prime_pu = opts.xd_double_prime_pu;
    }
  }
  return { inputs };
}

export function generatorSizingSheetSpec(
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const read = generatorSizingInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = generatorSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The generator sizing block options are invalid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }
  const r = runGeneratorSizing(parsed.data).detail;
  const mark = request.options?.mark;

  const inputs: CalcSheetInput[] = [
    typed("voltage_v", "Nominal system voltage", "V", r.voltageV, `${r.phases}-phase, ${r.duty} ${r.fuel} (${r.aspiration})`, 0),
    typed("site_derate_factor", "ISO 8528 combined site derate factor", "1", r.siteDerateFactor, `Alt ${fmt(r.altitudeFt, 0)} ft (-${fmt(r.altitudeDeratePct, 2)}%), Amb ${fmt(r.ambientTempF, 1)} F (-${fmt(r.ambientDeratePct, 2)}%)`, 4),
    typed("xd_pu", "Alternator subtransient reactance X''d", "1", r.xdDoublePrimePu, r.xdSource, 3),
    typed("total_running_kw", "Total cumulative running load", "kW", r.totalRunningKw, `${fmt(r.totalRunningKva, 1)} kVA at PF ${fmt(r.overallRunningPf, 3)} (${fmt(r.runningAmps, 1)} A)`, 2),
    typed("required_site_kw", "Required site-rated power", "kW", r.requiredSiteKw, `Includes ${fmt(r.spareCapacityPct, 1)}% spare; thermal ${fmt(r.requiredSiteKva, 1)} kVA`, 2),
    typed("required_nameplate_kw", "Required standard nameplate rating", "kW", r.requiredNameplateKw, `Governed by ${CRITERION_LABEL[r.governingCriterion]}`, 2),
    ...(r.selectedGenKw !== null
      ? [typed("selected_gen_kw", "Selected generator nameplate", "kW", r.selectedGenKw, `Site-derated ${fmt(r.selectedGenSiteDeratedKw as number, 1)} kW; ${fmt(r.selectedGenEffectiveSkva as number, 1)} skVA`, 1)]
      : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "required_nameplate_kva", label: "Required standard nameplate kVA (kW / rated PF)", formula: `{required_nameplate_kw} / ${r.ratedPf}`, unit: "kVA" },
    { key: "peak_voltage_dip_pct", label: "Worst-step transient voltage dip (%)", formula: String(round(r.maxVoltageDipActualPct, 2)), unit: "%" },
    { key: "required_kw_out", label: "Governing required standard nameplate kW", formula: "{required_nameplate_kw}", unit: "kW" },
  ];

  const statusText = (pass: boolean | null): string => (pass === true ? "PASS" : pass === false ? "FAIL" : "N/C");

  const summaryRows: string[][] = [
    [
      "Service / Duty",
      `${fmt(r.voltageV, 0)} V ${r.phases}ph / ${r.duty}`,
      "Fuel / Aspiration",
      `${r.fuel} (${r.aspiration})`,
    ],
    [
      "Altitude / Ambient",
      `${fmt(r.altitudeFt, 0)} ft / ${fmt(r.ambientTempF, 1)} F`,
      "Combined Derate",
      `${fmt(r.siteDerateFactor, 4)} (-${fmt((1 - r.siteDerateFactor) * 100, 2)}%)`,
    ],
    [
      "Rated PF / X''d",
      `PF ${fmt(r.ratedPf, 2)} / X''d ${fmt(r.xdDoublePrimePu, 3)} pu`,
      "Dip Limits (V / f)",
      `${fmt(r.maxVoltageDipPct, 1)}% V / ${fmt(r.maxFreqDipPct, 1)}% f`,
    ],
  ];

  const stepRows: string[][] = r.steps.map((st) => [
    `S${st.stepNumber}`,
    printable(st.label.replace(/^Step \d+:\s*/i, "")).slice(0, 28),
    fmt(st.cumulativeRunningKw, 1),
    fmt(st.cumulativeRunningKva, 1),
    fmt(st.stepAddedStartKva, 1),
    fmt(st.stepPeakSkva, 1),
    `${fmt(st.voltageDipPct, 1)}% ${st.voltageDipPass ? "OK" : "FAIL"}`,
    `${fmt(st.estFreqDipPct, 1)}%`,
  ]);

  const verifyRows: string[][] = [
    [
      "Site Real Power (kW)",
      fmt(r.requiredSiteKw, 1),
      r.selectedGenSiteDeratedKw !== null ? fmt(r.selectedGenSiteDeratedKw, 1) : "N/C",
      statusText(r.kwPass),
    ],
    [
      "Site Thermal / Harmonic (kVA)",
      fmt(r.requiredSiteKva, 1),
      r.selectedGenSiteDeratedKva !== null ? fmt(r.selectedGenSiteDeratedKva, 1) : "N/C",
      statusText(r.kvaPass),
    ],
    [
      "Standard Nameplate (kW)",
      fmt(r.requiredNameplateKw, 1),
      r.selectedGenKw !== null ? fmt(r.selectedGenKw, 1) : "N/C",
      statusText(r.selectedGenPass),
    ],
    [
      "Transient Voltage Dip (%)",
      `<= ${fmt(r.maxVoltageDipPct, 1)}%`,
      `${fmt(r.maxVoltageDipActualPct, 2)}%`,
      statusText(r.voltageDipPass),
    ],
    [
      "Est. Frequency Dip (%)",
      `<= ${fmt(r.maxFreqDipPct, 1)}%`,
      `${fmt(r.maxFreqDipActualPct, 2)}%`,
      statusText(r.freqDipPass),
    ],
  ];

  if (r.fuel === "diesel") {
    verifyRows.push([
      `Diesel Fuel Rate (${r.fuelSizing.fuelLoadBasis})`,
      `${fmt(r.fuelSizing.operatingFuelRateGph as number, 2)} gph run`,
      `${fmt(r.fuelSizing.fullLoadFuelRateGph as number, 2)} gph full`,
      "INFO",
    ]);
    if (r.fuelSizing.runtimeHours !== null) {
      verifyRows.push([
        `Diesel Tank (${fmt(r.fuelSizing.runtimeHours, 0)} hr gross)`,
        `${fmt(r.fuelSizing.requiredGrossTankGal as number, 1)} gal`,
        r.fuelSizing.selectedTankGal !== null ? `${fmt(r.fuelSizing.selectedTankGal, 1)} gal` : "N/C",
        statusText(r.fuelSizing.fuelTankPass),
      ]);
    }
  } else {
    verifyRows.push([
      "Natural Gas Flow (scfh)",
      `${fmt(r.fuelSizing.operatingFuelRateScfh as number, 1)} run`,
      `${fmt(r.fuelSizing.fullLoadFuelRateScfh as number, 1)} full`,
      "INFO",
    ]);
  }

  const overallWord =
    r.passes === true
      ? "PASS (selected generator and fuel sizing meet all checked criteria)"
      : r.passes === false
        ? "FAIL (selected generator or fuel tank fails one or more limits)"
        : "SIZE ONLY (no selected_gen_kw supplied; verify against manufacturer datasheet)";

  return {
    template: GENERATOR_SIZING_SHEET_ID,
    title: printable(
      `Standby & Emergency Generator Sizing (NFPA 110 / IEEE 446 / ISO 8528)${typeof mark === "string" && mark.trim() ? ` - ${mark.trim()}` : ""}`,
    ),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "ISO 8528-1", edition: "2018", note: "Site altitude (>3,300 ft) and ambient (>104 F) derating applied to prime mover and alternator capacity" },
      { section: "NFPA 110 / NEC 700-702", edition: "2022 / 2023", note: `Ordered step-loading schedule (${r.steps.length} steps); governing criterion: ${CRITERION_LABEL[r.governingCriterion]}` },
      { section: "IEEE Std 446 / NEMA MG 1", edition: "1995", note: "Motor LRA per NEC Table 430.7(B) upper bound; DeltaV = (DeltaS_start x X''d) / (S_gen + DeltaS_start x X''d)" },
      { section: "NFPA 110 5.5.3", edition: "2022", note: r.fuel === "diesel" ? `Diesel at 0.072 gal/kW-hr with ${r.fuelSizing.tankUnusableMarginPct ?? 10}% unusable bottom/headspace margin` : "Natural gas at 10.5 scfh/kW" },
      { section: "Summary", note: overallWord },
    ],
    sections: [
      {
        title: "Site Conditions & Alternator Basis",
        headers: ["Parameter", "Value", "Parameter", "Value"],
        rows: summaryRows,
      },
      {
        title: "Step-by-Step Load Sequencing Schedule",
        headers: ["Step", "Description", "Run kW", "Run kVA", "Start skVA", "Peak skVA", "Volt Dip", "Freq Dip"],
        rows: stepRows,
      },
      {
        title: "Governing Capacity & Fuel Verification",
        headers: ["Check", "Required / Limit", "Selected / Actual", "Status"],
        rows: verifyRows,
      },
    ],
    result: { key: "required_kw_out", label: "Required standard nameplate rating (kW)" },
  };
}

export const GENERATOR_SIZING_SHEET: CalcSheetTemplateRow = {
  id: GENERATOR_SIZING_SHEET_ID,
  label: "Standby & emergency generator sizing (NFPA 110 / IEEE 446 / ISO 8528)",
  discipline: "electrical",
  build: (_model, request) => generatorSizingSheetSpec(request),
  // All inputs live on the block options: no model edit changes its printout.
  additionalReads: () => () => false,
};
