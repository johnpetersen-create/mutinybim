// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import { MEDGAS_PIPE_SIZING_CALC_ID } from "../calc/plumbing/medgas-pipe-sizing-id";
import {
  MEDGAS_SCOPE_NOTE,
  MEDGAS_SPACE_LABELS,
  medgasPipeSizingInputSchema,
  runMedgasPipeSizing,
  type MedgasPipeSizingInput,
} from "../calc/plumbing/medgas-pipe-sizing";

/**
 * `plumbing.medgas_pipe_sizing` as a live calculation block on a sheet (NFPA 99-2024).
 * Accepts flat scalar options so placed blocks store deterministic parameters
 * (including optional JSON-encoded clinical zones in `zones_json`).
 */

export const MEDGAS_PIPE_SIZING_SHEET_ID = MEDGAS_PIPE_SIZING_CALC_ID;

const SCALAR_NUMBER_KEYS = [
  "design_flow_scfm",
  "actual_length_ft",
  "fitting_allowance_factor",
  "equiv_length_ft",
  "operating_pressure_psig",
  "operating_vacuum_in_hg",
  "allowable_loss_psi",
  "allowable_loss_in_hg",
  "max_velocity_fpm",
  "provided_nominal_in",
  "temperature_f",
  "barometric_in_hg",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  "mark",
  "service",
  "tube_type",
  "segment_role",
  "zones_json",
  ...SCALAR_NUMBER_KEYS,
  "useBuiltinFallback",
]);

const fmt = (v: number, places = 2): string =>
  round(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Clean ASCII cell text with no pipe delimiters. */
const text = (s: string): string => s.replace(/\|/g, "/").replace(/\s+/g, " ").trim();

/** Convert typed `MedgasPipeSizingInput` into flat scalar options for `documents.placeCalcBlock`. */
export function medgasPipeSizingSheetOptions(
  input: MedgasPipeSizingInput,
): { readonly options: Record<string, string | number> } | { readonly refused: string } {
  const parsed = medgasPipeSizingInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Medical gas pipe sizing block inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const d = parsed.data;
  const options: Record<string, string | number> = {
    service: d.service,
    tube_type: d.tube_type,
    segment_role: d.segment_role,
    temperature_f: d.temperature_f,
    barometric_in_hg: d.barometric_in_hg,
  };
  if (d.mark !== undefined) options.mark = d.mark;
  if (d.design_flow_scfm !== undefined) options.design_flow_scfm = d.design_flow_scfm;
  if (d.zones !== undefined) options.zones_json = JSON.stringify(d.zones);
  if (d.actual_length_ft !== undefined) options.actual_length_ft = d.actual_length_ft;
  if (d.fitting_allowance_factor !== undefined) options.fitting_allowance_factor = d.fitting_allowance_factor;
  if (d.equiv_length_ft !== undefined) options.equiv_length_ft = d.equiv_length_ft;
  if (d.operating_pressure_psig !== undefined) options.operating_pressure_psig = d.operating_pressure_psig;
  if (d.operating_vacuum_in_hg !== undefined) options.operating_vacuum_in_hg = d.operating_vacuum_in_hg;
  if (d.allowable_loss_psi !== undefined) options.allowable_loss_psi = d.allowable_loss_psi;
  if (d.allowable_loss_in_hg !== undefined) options.allowable_loss_in_hg = d.allowable_loss_in_hg;
  if (d.max_velocity_fpm !== undefined) options.max_velocity_fpm = d.max_velocity_fpm;
  if (d.provided_nominal_in !== undefined) options.provided_nominal_in = d.provided_nominal_in;
  return { options };
}

/** Rebuild structured `plumbing.medgas_pipe_sizing` calc inputs from flat sheet block options. */
export function medgasPipeSizingInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `Medical gas pipe sizing block doesn't take ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  if (opts.mark !== undefined) inputs.mark = opts.mark;
  if (opts.service !== undefined) inputs.service = opts.service;
  if (opts.tube_type !== undefined) inputs.tube_type = opts.tube_type;
  if (opts.segment_role !== undefined) inputs.segment_role = opts.segment_role;
  for (const key of SCALAR_NUMBER_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  if (opts.zones_json !== undefined) {
    if (typeof opts.zones_json !== "string") {
      return { refused: "Medical gas pipe sizing block option zones_json must be a JSON string." };
    }
    try {
      inputs.zones = JSON.parse(opts.zones_json);
    } catch {
      return { refused: "Medical gas pipe sizing block option zones_json is not valid JSON." };
    }
  }
  return { inputs };
}

export function medgasPipeSizingSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = medgasPipeSizingInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = medgasPipeSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `Medical gas pipe sizing block options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }

  const r = runMedgasPipeSizing(parsed.data).detail;
  const tubeLabel = r.tubeType === "type_k" ? "ASTM B819 Type K" : "ASTM B819 Type L";
  const lossUnitLabel = r.mode === "pressure" ? "psi" : "in. Hg";
  const lossTitle = r.mode === "pressure" ? "Friction loss" : "Vacuum loss";

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 4): CalcSheetInput => ({
    key,
    label: text(label),
    unit,
    bind: { from: "typed", value },
    basis: text(basis),
    maximumFractionDigits,
  });

  const opBasis =
    r.mode === "pressure"
      ? `${r.serviceLabel} (${r.colorCode}, ${r.operatingBandLabel}); ${fmt(r.operatingAbsPsia, 2)} psia`
      : `${r.serviceLabel} (${r.colorCode}, ${r.operatingBandLabel}); ${fmt(r.operatingAbsInHg, 2)} in. Hg abs`;

  const opConditionValue =
    r.mode === "pressure" ? (r.operatingPressurePsig ?? 0) : (r.operatingVacuumInHg ?? 0);

  const inputs: CalcSheetInput[] = [
    typed(
      "op_cond",
      r.mode === "pressure" ? "Operating pressure" : "Operating vacuum",
      r.mode === "pressure" ? "psig" : "in. Hg",
      opConditionValue,
      opBasis,
      1,
    ),
    typed(
      "design_scfm",
      "Design flow (SCFM)",
      "SCFM",
      round(r.designFlowScfm, 3),
      r.zones.length > 0
        ? `${r.totalOutlets} outlets, ${fmt(r.connectedFlowScfm, 2)} SCFM connected x ${fmt(r.effectiveDiversity, 3)} diversity`
        : "Direct design demand",
      3,
    ),
    typed(
      "design_acfm",
      "Actual line flow (ACFM)",
      "ACFM",
      round(r.designFlowAcfm, 3),
      `Ideal gas line conversion at ${fmt(r.temperatureF, 0)} degF (rho = ${fmt(r.operatingDensityLbFt3, 4)} lb/ft3)`,
      3,
    ),
    typed(
      "equiv_len",
      "Equivalent length",
      "ft",
      round(r.equivLengthFt, 1),
      r.actualLengthFt !== null ? `${fmt(r.actualLengthFt, 1)} ft actual x ${fmt(r.fittingAllowanceFactor ?? 1.5, 2)} fitting factor` : "Explicit equivalent length",
      1,
    ),
    typed(
      "tube_id",
      `Evaluated ${r.evaluatedNominalLabel} bore`,
      "in",
      r.insideDiameterIn,
      `${tubeLabel} (${r.providedNominalIn !== null ? "provided" : "auto-selected"}; min code ${r.minCodeNominalLabel})`,
      3,
    ),
    typed(
      "line_loss",
      lossTitle,
      lossUnitLabel,
      round(r.lossPrimary, 3),
      `Darcy-Weisbach isothermal (Re = ${Math.round(r.reynolds).toLocaleString("en-US")}, f = ${fmt(r.frictionFactor, 5)})`,
      3,
    ),
    typed(
      "allow_loss",
      `Allowable ${lossTitle.toLowerCase()}`,
      lossUnitLabel,
      round(r.allowableLossPrimary, 2),
      r.mode === "pressure" ? "NFPA 99 / ASPE distribution limit" : "NFPA 99 / ASPE vacuum line limit",
      2,
    ),
    typed(
      "velocity",
      "Line velocity",
      "fpm",
      round(r.velocityFpm, 1),
      `ACFM / bore area (cap ${r.maxVelocityFpm.toLocaleString("en-US")} fpm)`,
      1,
    ),
    typed("vel_cap", "Advisory velocity cap", "fpm", r.maxVelocityFpm, "ASPE / NFPA 99 noise & impingement cap", 0),
  ];

  // Compact comparison window of 4 relevant ASTM B819 tube sizes around evaluated & recommended
  const evalIdx = r.candidates.findIndex((c) => c.nominalIn === r.evaluatedNominalIn);
  const recIdx = r.recommendedNominalIn !== null ? r.candidates.findIndex((c) => c.nominalIn === r.recommendedNominalIn) : evalIdx;
  const lo = Math.max(0, Math.min(evalIdx, recIdx) - 1);
  const hi = Math.min(r.candidates.length - 1, Math.max(evalIdx, recIdx) + 1);
  const windowCandidates = r.candidates.slice(lo, Math.max(lo + 3, hi + 1));

  const sections: { readonly title: string; readonly headers: readonly string[]; readonly rows: readonly (readonly string[])[] }[] = [];

  if (r.zones.length > 0) {
    sections.push({
      title: "Clinical zone demand & ASPE diversity",
      headers: ["Zone", "Space type", "Outlets", "Connected SCFM", "Diversity", "Design SCFM"],
      rows: r.zones.map((z) => [
        text(z.label),
        text(MEDGAS_SPACE_LABELS[z.spaceType]),
        String(z.outletCount),
        fmt(z.connectedScfm, 2),
        fmt(z.diversityFactor, 2),
        fmt(z.designScfm, 2),
      ]),
    });
  }

  sections.push({
    title: `ASTM B819 ${r.tubeType === "type_k" ? "Type K" : "Type L"} tube comparison`,
    headers: ["Nominal", "ID (in)", "Velocity (fpm)", `${lossTitle} (${lossUnitLabel})`, "Check"],
    rows: windowCandidates.map((c) => {
      const marker =
        c.nominalIn === r.evaluatedNominalIn && c.nominalIn === r.recommendedNominalIn
          ? " (Eval/Rec)"
          : c.nominalIn === r.evaluatedNominalIn
            ? " (Eval)"
            : c.nominalIn === r.recommendedNominalIn
              ? " (Rec)"
              : "";
      const note = c.compliant
        ? "PASS"
        : !c.meetsMinSize
          ? "Below min size"
          : c.choked
            ? "FAIL (choked)"
            : !c.meetsLoss && !c.meetsVelocity
              ? "FAIL (loss+vel)"
              : !c.meetsLoss
                ? "FAIL (loss)"
                : "FAIL (vel)";
      return [
        text(`${c.nominalLabel}${marker}`),
        fmt(c.insideDiameterIn, 3),
        fmt(c.velocityFpm, 1),
        c.choked ? "CHOKED" : fmt(c.lossPrimary, 3),
        note,
      ];
    }),
  });

  sections.push({
    title: "NFPA 99-2024 governing checks",
    headers: ["Check", "Evaluated", "Limit", "Status"],
    rows: [
      ["Min tube size (5.1.10.11.1)", r.evaluatedNominalLabel, `${r.minCodeNominalLabel} (${r.segmentRole === "drop" ? "drop" : "main/branch"})`, r.meetsMinSize ? "PASS" : "FAIL"],
      [lossTitle, `${fmt(r.lossPrimary, 3)} ${lossUnitLabel}`, `${fmt(r.allowableLossPrimary, 2)} ${lossUnitLabel}`, r.meetsLoss ? "PASS" : "FAIL"],
      ["Advisory line velocity", `${fmt(r.velocityFpm, 1)} fpm`, `${r.maxVelocityFpm.toLocaleString("en-US")} fpm`, r.meetsVelocity ? "PASS" : "FAIL"],
      [
        "Governing status",
        r.recommendedNominalLabel ? `Rec: ${r.recommendedNominalLabel} ${r.tubeType === "type_k" ? "Type K" : "Type L"}` : "Exceeds 4 in",
        r.failedChecks.length === 0 ? "All checks satisfied" : text(`Failed: ${r.failedChecks.join(", ")}`),
        r.status,
      ],
    ],
  });

  return {
    template: MEDGAS_PIPE_SIZING_SHEET_ID,
    title: text(`NFPA 99-2024 ${r.serviceSymbol} pipe sizing${r.mark ? ` - ${r.mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "loss_util", label: `${lossTitle} utilization (loss / allowable)`, formula: "{line_loss} / {allow_loss}", unit: "1" },
      { key: "vel_util", label: "Velocity utilization (velocity / cap)", formula: "{velocity} / {vel_cap}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "NFPA 99-2024 5.1.10.11.1 & Table 5.1.11", edition: "2024", note: text(`${r.serviceLabel} (${r.colorCode}), minimum tube sizes and allowable line loss`) },
      { section: "ASTM B819 / ASPE PEDH Vol. 3", note: text(`${tubeLabel} bores, clinical diversity, and isothermal compressible Darcy-Weisbach friction loss`) },
      { section: "Scope", note: text(MEDGAS_SCOPE_NOTE) },
    ],
    sections,
    result: { key: "loss_util", label: `Status: ${r.status} (${lossTitle} utilization)` },
  };
}

export const MEDGAS_PIPE_SIZING_TEMPLATE: CalcSheetTemplateRow = {
  id: MEDGAS_PIPE_SIZING_SHEET_ID,
  label: "Medical gas & vacuum pipe sizing",
  discipline: "plumbing",
  build: (_model, request) => medgasPipeSizingSheetSpec(request),
  additionalReads: () => () => false,
};
