// SPDX-License-Identifier: Apache-2.0
import { CALC_OPTION_LENGTH, optionPieces, readOptionPieces, type CalcSheetBuildRequest, type CalcSheetInput, type CalcSheetSpec, type CalcSheetStep, type CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { CalcRangeError, roundTo, type Sourced } from "./calc-inputs";
import { printableCalcText } from "./calc-words";
import {
  GEO_BEARING_CAPACITY_CALC_ID,
  GEO_BEARING_CAPACITY_INPUTS_NOTE,
  WATER_UNIT_WEIGHT_PCF,
  geoBearingCapacityInputSchema,
  runGeoBearingCapacity,
} from "./geo-bearing-capacity";
import {
  GEO_CONSOLIDATION_SETTLEMENT_CALC_ID,
  GEO_CONSOLIDATION_SETTLEMENT_INPUTS_NOTE,
  geoConsolidationSettlementInputSchema,
  runGeoConsolidationSettlement,
  type GeoConsolidationSettlementInput,
} from "./geo-consolidation-settlement";
import {
  GEO_IMMEDIATE_SETTLEMENT_CALC_ID,
  GEO_IMMEDIATE_SETTLEMENT_INPUTS_NOTE,
  geoImmediateSettlementInputSchema,
  runGeoImmediateSettlement,
} from "./geo-immediate-settlement";

/**
 * Live calculation sheet blocks for the three geotechnical calcs (#2318).
 * Each block reads nothing from the model: its options carry the calc's inputs
 * (sourced parameters as `<key>` and `<key>_source`; consolidation layers as
 * `layers_json` or chunked `layers_json_0`, `layers_json_1`, ... via kernel
 * `optionPieces`), and each calls the exact same schema and solver as
 * `CALC_POINT` so script and sheet outputs cannot diverge.
 */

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
  typed(key, label, unit, value, roundTo(value, 3) === value ? source : `Given ${value} (${source})`);

// ---------------------------------------------------------------------------
// 1. General bearing capacity (`struct.geo_bearing_capacity_general`)
// ---------------------------------------------------------------------------

export const GEO_BEARING_CAPACITY_SHEET_ID = GEO_BEARING_CAPACITY_CALC_ID;
export const GEO_BEARING_CAPACITY_SOURCED_KEYS = ["c_psf", "phi_deg", "gamma_above_pcf", "gamma_below_pcf", "zw_ft", "fs"] as const;
export const GEO_BEARING_CAPACITY_PLAIN_KEYS = ["b_ft", "l_ft", "df_ft", "q_applied_psf", "method", "e_b_ft", "e_l_ft", "beta_deg"] as const;
const BEARING_KNOWN = new Set<string>([
  ...GEO_BEARING_CAPACITY_SOURCED_KEYS,
  ...GEO_BEARING_CAPACITY_SOURCED_KEYS.map((k) => `${k}_source`),
  ...GEO_BEARING_CAPACITY_PLAIN_KEYS,
  "mark",
  "useBuiltinFallback",
]);

export function geoBearingCapacityInputsFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !BEARING_KNOWN.has(k)).sort();
  if (unknown.length > 0) {
    return {
      refused: `The general bearing capacity block doesn't take ${unknown.join(", ")}: give ${GEO_BEARING_CAPACITY_SOURCED_KEYS.join(", ")} each with a <key>_source, and ${GEO_BEARING_CAPACITY_PLAIN_KEYS.join(", ")}`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of GEO_BEARING_CAPACITY_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  for (const key of GEO_BEARING_CAPACITY_PLAIN_KEYS) if (opts[key] !== undefined) inputs[key] = opts[key];
  return { inputs };
}

export function geoBearingCapacitySheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = geoBearingCapacityInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = geoBearingCapacityInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { refused: `The general bearing capacity block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}` };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runGeoBearingCapacity>["detail"];
  try {
    r = runGeoBearingCapacity(i).detail;
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }

  const mark = request.options?.mark;
  const inputs: CalcSheetInput[] = [
    typed("b", "Footing width B", "ft", i.b_ft, "Typed on the block"),
    typed("l", "Footing length L", "ft", i.l_ft, "Typed on the block"),
    typed("df", "Embedment depth Df", "ft", i.df_ft, "Typed on the block"),
    ...(i.e_b_ft > 0 || i.e_l_ft > 0 ? [
      typed("b_eff", "Effective width B'", "ft", r.bEffFt, `min(B - 2 eB, L - 2 eL) with eB = ${i.e_b_ft} ft and eL = ${i.e_l_ft} ft`, 4),
      typed("l_eff", "Effective length L'", "ft", r.lEffFt, "max(B - 2 eB, L - 2 eL)", 4),
    ] : []),
    ...(i.beta_deg > 0 ? [typed("beta", "Load inclination from vertical", "deg", i.beta_deg, "Typed on the block")] : []),
    given("c", "Cohesion c", "psf", i.c_psf),
    given("phi", "Friction angle phi", "deg", i.phi_deg),
    given("gamma_above", "Unit weight above base", "lb/ft3", i.gamma_above_pcf),
    given("gamma_below", "Unit weight below base", "lb/ft3", i.gamma_below_pcf),
    ...(i.zw_ft ? [given("zw", "Groundwater depth zw", "ft", i.zw_ft)] : []),
    i.phi_deg.value === 0
      ? typed("q_eff", "Total overburden q", "psf", r.qOverburdenPsf, "Undrained clay uses total stress, gamma_above x Df", 2)
      : typed("q_eff", "Effective overburden q", "psf", r.qOverburdenPsf, i.zw_ft ? `Adjusted for zw = ${i.zw_ft.value} ft (gamma_w = ${WATER_UNIT_WEIGHT_PCF} pcf)` : "No water-table reduction (zw not given)", 2),
    typed("gamma_eff", "Effective unit weight below base", "lb/ft3", r.gammaEffPcf, i.zw_ft ? `Groundwater case: ${r.waterTableCase.replace(/_/g, " ")}` : "No water-table reduction (zw not given)", 2),
    given("fs", "Factor of safety FS", "1", i.fs),
    typed("term_c", "Cohesion term c Nc sc dc ic", "psf", r.cohesionTermPsf, `${i.c_psf.value} x ${fmt(r.nc, 4)} x ${fmt(r.sc, 4)} x ${fmt(r.dc, 4)} x ${fmt(r.ic, 4)}`, 2),
    typed("term_q", "Overburden term q Nq sq dq iq", "psf", r.overburdenTermPsf, `${fmt(r.qOverburdenPsf, 2)} x ${fmt(r.nq, 4)} x ${fmt(r.sq, 4)} x ${fmt(r.dq, 4)} x ${fmt(r.iq, 4)}`, 2),
    typed("term_g", "Unit-weight term 0.5 gamma_eff B' Ngamma sgamma dgamma igamma", "psf", r.unitWeightTermPsf, `0.5 x ${fmt(r.gammaEffPcf, 2)} x ${fmt(r.bEffFt, 4)} x ${fmt(r.ngamma, 4)} x ${fmt(r.sgamma, 4)} x ${fmt(r.dgamma, 4)} x ${fmt(r.igamma, 4)}`, 2),
    ...(i.q_applied_psf !== undefined ? [typed("q_applied", "Applied gross bearing pressure", "psf", i.q_applied_psf, "Typed on the block")] : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "q_ult", label: "Ultimate bearing capacity q_ult", formula: "{term_c} + {term_q} + {term_g}", unit: "psf" },
    { key: "q_allow", label: "Allowable gross bearing capacity q_allow = q_ult / FS", formula: "{q_ult} / {fs}", unit: "psf" },
    { key: "q_net_allow", label: "Allowable net bearing capacity q_net_allow = (q_ult - q) / FS", formula: "({q_ult} - {q_eff}) / {fs}", unit: "psf" },
    ...(i.q_applied_psf !== undefined ? [{ key: "utilization", label: "Gross bearing utilization q_applied / q_allow", formula: "{q_applied} / {q_allow}", unit: "1" }] : []),
  ];

  return {
    template: GEO_BEARING_CAPACITY_SHEET_ID,
    title: text(`General bearing capacity (${i.method === "vesic" ? "Vesic" : "Meyerhof"})${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: i.method === "vesic" ? "Vesic (1973) / Hansen (1970) / De Beer (1970)" : "Meyerhof (1963)", note: "General bearing capacity equation with shape, depth and inclination factors" },
      { section: "Groundwater", note: i.zw_ft ? `Water table at zw = ${i.zw_ft.value} ft (gamma_w = ${WATER_UNIT_WEIGHT_PCF} pcf)` : "Not checked: zw_ft not given (no buoyancy reduction applied)" },
      { section: "Utilization", note: i.q_applied_psf !== undefined ? `Applied gross pressure ${i.q_applied_psf} psf compared to q_allow` : "Not checked: q_applied_psf not given" },
      { section: "Basis", note: text(GEO_BEARING_CAPACITY_INPUTS_NOTE) },
    ],
    sections: [
      {
        title: "Bearing capacity factors",
        headers: ["Term", "N", "Shape s", "Depth d", "Inclination i", "Contribution (psf)"],
        rows: [
          ["Cohesion (c)", fmt(r.nc, 4), fmt(r.sc, 4), fmt(r.dc, 4), fmt(r.ic, 4), fmt(r.cohesionTermPsf, 2)],
          ["Overburden (q)", fmt(r.nq, 4), fmt(r.sq, 4), fmt(r.dq, 4), fmt(r.iq, 4), fmt(r.overburdenTermPsf, 2)],
          ["Unit weight (gamma)", fmt(r.ngamma, 4), fmt(r.sgamma, 4), fmt(r.dgamma, 4), fmt(r.igamma, 4), fmt(r.unitWeightTermPsf, 2)],
        ],
      },
    ],
    result: { key: "q_allow", label: "Allowable gross bearing capacity q_allow" },
  };
}

export const GEO_BEARING_CAPACITY_SHEET: CalcSheetTemplateRow = {
  id: GEO_BEARING_CAPACITY_SHEET_ID,
  label: "General bearing capacity (Vesic / Meyerhof)",
  discipline: "structure",
  build: (_model, request) => geoBearingCapacitySheetSpec(request),
  additionalReads: () => () => false,
};

// ---------------------------------------------------------------------------
// 2. Primary consolidation settlement (`struct.geo_consolidation_settlement`)
// ---------------------------------------------------------------------------

export const GEO_CONSOLIDATION_SETTLEMENT_SHEET_ID = GEO_CONSOLIDATION_SETTLEMENT_CALC_ID;
const CONSOL_PLAIN_KEYS = ["b_ft", "l_ft", "df_ft", "delta_q_psf", "stress_method", "influence_depth_ft", "s_allow_in"] as const;
const CONSOL_KNOWN = new Set<string>([...CONSOL_PLAIN_KEYS, "layers_json", "mark", "useBuiltinFallback"]);

/** Build flat `CalcBlockSpec` options for `struct.geo_consolidation_settlement`, chunking `layers_json` if longer than `CALC_OPTION_LENGTH`. */
export function geoConsolidationSettlementSheetOptions(inputs: GeoConsolidationSettlementInput, mark?: string): Record<string, string | number> {
  const out: Record<string, string | number> = {
    b_ft: inputs.b_ft,
    l_ft: inputs.l_ft,
    df_ft: inputs.df_ft,
    delta_q_psf: inputs.delta_q_psf,
    ...(inputs.stress_method !== undefined ? { stress_method: inputs.stress_method } : {}),
    ...(inputs.influence_depth_ft !== undefined ? { influence_depth_ft: inputs.influence_depth_ft } : {}),
    ...(inputs.s_allow_in !== undefined ? { s_allow_in: inputs.s_allow_in } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  const encoded = JSON.stringify(inputs.layers);
  if (encoded.length <= CALC_OPTION_LENGTH) out.layers_json = encoded;
  else Object.assign(out, optionPieces("layers_json_", encoded));
  return out;
}

export function geoConsolidationSettlementInputsFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !CONSOL_KNOWN.has(k) && !/^layers_json_\d+$/.test(k)).sort();
  if (unknown.length > 0) {
    return { refused: `The consolidation settlement block doesn't take ${unknown.join(", ")}: give ${CONSOL_PLAIN_KEYS.join(", ")} and layers_json (or layers_json_0, ...)` };
  }
  const pieces = readOptionPieces(opts, "layers_json_");
  if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
  if (pieces !== null && opts.layers_json !== undefined) return { refused: "Provide either layers_json or its numbered pieces, not both." };
  const rawLayers = pieces ?? (typeof opts.layers_json === "string" ? opts.layers_json : null);
  if (rawLayers === null) return { refused: "The consolidation settlement block requires layers_json (or layers_json_0, ...)" };
  let layers: unknown;
  try {
    layers = JSON.parse(rawLayers);
  } catch {
    return { refused: "The consolidation settlement block's layers_json is not valid JSON" };
  }
  const inputs: Record<string, unknown> = { layers };
  for (const key of CONSOL_PLAIN_KEYS) if (opts[key] !== undefined) inputs[key] = opts[key];
  return { inputs };
}

export function geoConsolidationSettlementSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = geoConsolidationSettlementInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = geoConsolidationSettlementInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { refused: `The consolidation settlement block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}` };
  }
  const i = parsed.data;
  let output: ReturnType<typeof runGeoConsolidationSettlement>;
  try {
    output = runGeoConsolidationSettlement(i);
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }

  const r = output.detail;
  const soilSources = output.values.find((row) => row.key === "total_settlement")?.cite.filter((c) => c.source === "design_criteria") ?? [];
  const mark = request.options?.mark;
  const inputs: CalcSheetInput[] = [
    typed("b", "Footing width B", "ft", i.b_ft, "Typed on the block"),
    typed("l", "Footing length L", "ft", i.l_ft, "Typed on the block"),
    typed("df", "Embedment depth Df", "ft", i.df_ft, "Typed on the block"),
    ...(i.influence_depth_ft !== undefined ? [typed("influence_depth", "Influence depth below base", "ft", i.influence_depth_ft, "Typed on the block")] : []),
    typed("delta_q", "Net applied pressure delta_q", "psf", i.delta_q_psf, "Typed on the block"),
    ...r.layers.map((layer, idx) =>
      typed(
        `s_${idx + 1}`,
        `Layer ${idx + 1} (${layer.name}) settlement`,
        "in",
        layer.settlementIn,
        `z_mid = ${fmt(layer.zMidFt, 2)} ft, delta_sigma_v = ${fmt(layer.deltaSigmaVPsf, 2)} psf, ${layer.regime.replace(/_/g, " ")}`,
        4,
      ),
    ),
    ...(i.s_allow_in !== undefined ? [typed("s_allow", "Allowable settlement limit s_allow", "in", i.s_allow_in, "Typed on the block")] : []),
  ];

  const sumFormula = r.layers.map((_, idx) => `{s_${idx + 1}}`).join(" + ");
  const steps: CalcSheetStep[] = [
    { key: "total_settlement", label: "Total primary consolidation settlement S_c", formula: sumFormula, unit: "in" },
    ...(i.s_allow_in !== undefined ? [{ key: "utilization", label: "Consolidation settlement utilization S_c / s_allow", formula: "{total_settlement} / {s_allow}", unit: "1" }] : []),
  ];

  return {
    template: GEO_CONSOLIDATION_SETTLEMENT_SHEET_ID,
    title: text(`Primary consolidation settlement (1D Terzaghi)${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "Terzaghi (1943)", note: "1D primary consolidation across clay layers (NC, OC below pc' and OC crossing pc')" },
      { section: "Stress distribution", note: i.stress_method === "two_to_one" ? "2:1 approximate trapezoidal spread" : "Boussinesq center of rectangle (Newmark 1935)" },
      { section: "Utilization", note: i.s_allow_in !== undefined ? `Compared against s_allow = ${i.s_allow_in} in` : "Not checked: s_allow_in not given" },
      { section: "Basis", note: text(GEO_CONSOLIDATION_SETTLEMENT_INPUTS_NOTE) },
      ...soilSources.map((c) => ({ section: "Soil data", note: text(c.text) })),
    ],
    sections: [
      {
        title: "Clay layers",
        headers: ["Layer", "z_mid (ft)", "sigma_v0' (psf)", "pc' (psf)", "delta_sigma_v (psf)", "Regime", "s_i (in)"],
        rows: r.layers.map((l) => [
          text(l.name),
          fmt(l.zMidFt, 2),
          fmt(l.sigmaV0Psf, 1),
          fmt(l.pcPsf, 1),
          fmt(l.deltaSigmaVPsf, 2),
          l.regime.replace(/_/g, " "),
          fmt(l.settlementIn, 4),
        ]),
      },
    ],
    result: { key: "total_settlement", label: "Total primary consolidation settlement S_c" },
  };
}

export const GEO_CONSOLIDATION_SETTLEMENT_SHEET: CalcSheetTemplateRow = {
  id: GEO_CONSOLIDATION_SETTLEMENT_SHEET_ID,
  label: "Primary consolidation settlement (1D Terzaghi)",
  discipline: "structure",
  build: (_model, request) => geoConsolidationSettlementSheetSpec(request),
  additionalReads: () => () => false,
};

// ---------------------------------------------------------------------------
// 3. Immediate elastic settlement (`struct.geo_immediate_settlement`)
// ---------------------------------------------------------------------------

export const GEO_IMMEDIATE_SETTLEMENT_SHEET_ID = GEO_IMMEDIATE_SETTLEMENT_CALC_ID;
export const GEO_IMMEDIATE_SETTLEMENT_SOURCED_KEYS = ["es_ksf", "nu", "is_factor", "if_factor"] as const;
export const GEO_IMMEDIATE_SETTLEMENT_PLAIN_KEYS = ["b_ft", "l_ft", "delta_q_psf", "footing_rigidity", "s_allow_in"] as const;
const IMMED_KNOWN = new Set<string>([
  ...GEO_IMMEDIATE_SETTLEMENT_SOURCED_KEYS,
  ...GEO_IMMEDIATE_SETTLEMENT_SOURCED_KEYS.map((k) => `${k}_source`),
  ...GEO_IMMEDIATE_SETTLEMENT_PLAIN_KEYS,
  "mark",
  "useBuiltinFallback",
]);

export function geoImmediateSettlementInputsFromOptions(options: Readonly<Record<string, unknown>> | undefined): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts).filter((k) => !IMMED_KNOWN.has(k)).sort();
  if (unknown.length > 0) {
    return {
      refused: `The immediate settlement block doesn't take ${unknown.join(", ")}: give ${GEO_IMMEDIATE_SETTLEMENT_SOURCED_KEYS.join(", ")} each with a <key>_source, and ${GEO_IMMEDIATE_SETTLEMENT_PLAIN_KEYS.join(", ")}`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of GEO_IMMEDIATE_SETTLEMENT_SOURCED_KEYS) {
    const value = opts[key];
    const source = opts[`${key}_source`];
    if (value === undefined && source === undefined) continue;
    inputs[key] = { value, source };
  }
  for (const key of GEO_IMMEDIATE_SETTLEMENT_PLAIN_KEYS) if (opts[key] !== undefined) inputs[key] = opts[key];
  return { inputs };
}

export function geoImmediateSettlementSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = geoImmediateSettlementInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = geoImmediateSettlementInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { refused: `The immediate settlement block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}` };
  }
  const i = parsed.data;
  let r: ReturnType<typeof runGeoImmediateSettlement>["detail"];
  try {
    r = runGeoImmediateSettlement(i).detail;
  } catch (error) {
    if (error instanceof CalcRangeError) return { refused: error.message };
    throw error;
  }

  const mark = request.options?.mark;
  const inputs: CalcSheetInput[] = [
    typed("b", "Footing width B", "ft", i.b_ft, "Typed on the block"),
    typed("l", "Footing length L", "ft", i.l_ft, "Typed on the block"),
    typed("delta_q", "Net applied pressure delta_q", "psf", i.delta_q_psf, "Typed on the block"),
    given("es_ksf", "Soil elastic modulus E_s", "ksf", i.es_ksf),
    given("nu", "Poisson's ratio nu", "1", i.nu),
    i.is_factor
      ? given("is_factor", "Influence factor I_s", "1", i.is_factor)
      : typed("is_factor", "Influence factor I_s", "1", r.isFactor, `Computed for ${i.footing_rigidity === "rigid" ? "rigid (approx. 0.93 x flexible average)" : i.footing_rigidity.replace(/_/g, " ")}, L/B = ${fmt(r.aspectRatio, 3)}`, 6),
    i.if_factor
      ? given("if_factor", "Embedment depth factor I_f", "1", i.if_factor)
      : typed("if_factor", "Embedment depth factor I_f", "1", r.ifFactor, "Surface half-space default (no embedment factor given)", 4),
    ...(i.s_allow_in !== undefined ? [typed("s_allow", "Allowable settlement limit s_allow", "in", i.s_allow_in, "Typed on the block")] : []),
  ];

  const steps: CalcSheetStep[] = [
    { key: "immediate_settlement", label: "S_e = (delta_q x 12 B x (1 - nu^2) / (1000 E_s)) x I_s x I_f", formula: "({delta_q} * 12 * {b} * (1 - {nu} * {nu}) / ({es_ksf} * 1000)) * {is_factor} * {if_factor}", unit: "in" },
    ...(i.s_allow_in !== undefined ? [{ key: "utilization", label: "Immediate settlement utilization S_e / s_allow", formula: "{immediate_settlement} / {s_allow}", unit: "1" }] : []),
  ];

  return {
    template: GEO_IMMEDIATE_SETTLEMENT_SHEET_ID,
    title: text(`Immediate elastic settlement${typeof mark === "string" && mark.trim() ? ` — ${mark.trim()}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "Timoshenko & Goodier (1951) / Steinbrenner (1934) / Giroud (1968)", note: "Elastic settlement on a semi-infinite half-space" },
      { section: "Utilization", note: i.s_allow_in !== undefined ? `Compared against s_allow = ${i.s_allow_in} in` : "Not checked: s_allow_in not given" },
      { section: "Basis", note: text(GEO_IMMEDIATE_SETTLEMENT_INPUTS_NOTE) },
    ],
    result: { key: "immediate_settlement", label: "Immediate elastic settlement S_e" },
  };
}

export const GEO_IMMEDIATE_SETTLEMENT_SHEET: CalcSheetTemplateRow = {
  id: GEO_IMMEDIATE_SETTLEMENT_SHEET_ID,
  label: "Immediate elastic settlement",
  discipline: "structure",
  build: (_model, request) => geoImmediateSettlementSheetSpec(request),
  additionalReads: () => () => false,
};
