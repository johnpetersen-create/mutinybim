// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf, type ModelState } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetStep, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  ARC_FLASH_IEEE1584_CALC_ID,
  arcFlashIeee1584InputSchema,
  runArcFlashIeee1584,
  type ArcFlashIeee1584Input,
} from "./arc-flash-ieee1584";

/**
 * `electrical.arc_flash_ieee1584` as a live calculation block on a sheet
 * (`CALC_SHEET_POINT`). Reads nothing from the model: its flat scalar options
 * carry the IEEE Std 1584-2018 inputs and run through the exact same Zod
 * schema and deterministic solver as `CALC_POINT` so script, MCP, and sheet
 * outputs cannot diverge.
 */

export const ARC_FLASH_IEEE1584_SHEET_ID = ARC_FLASH_IEEE1584_CALC_ID;

const KNOWN_OPTIONS = new Set<string>([
  "equipment_label",
  "v_oc_kv",
  "i_bf_ka",
  "electrode_config",
  "equipment_class",
  "gap_mm",
  "working_distance_mm",
  "enclosure_height_mm",
  "enclosure_width_mm",
  "enclosure_depth_mm",
  "arc_duration_ms",
  "reduced_arc_duration_ms",
  "transformer_kva",
  "max_incident_energy_cal_cm2",
  "mark",
  "useBuiltinFallback",
]);

/** Sanitize text for SVG/PDF sheet tables (strip pipe delimiters and non-ASCII typography). */
function printable(raw: string): string {
  return raw
    .replace(/\|/g, "/")
    .replace(/…/g, "...")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/²/g, "2")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "Sec. ");
}

const fmt = (value: number, places: number): string =>
  round(value, places).toLocaleString("en-US", { maximumFractionDigits: places });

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

/** Build flat scalar `CalcBlockSpec` options for `electrical.arc_flash_ieee1584`. */
export function arcFlashIeee1584SheetOptions(
  inputs: ArcFlashIeee1584Input,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {
    v_oc_kv: inputs.v_oc_kv,
    i_bf_ka: inputs.i_bf_ka,
    electrode_config: inputs.electrode_config,
    arc_duration_ms: inputs.arc_duration_ms,
  };
  if (inputs.equipment_label !== undefined) out.equipment_label = printable(inputs.equipment_label);
  if (inputs.equipment_class !== undefined) out.equipment_class = inputs.equipment_class;
  if (inputs.gap_mm !== undefined) out.gap_mm = inputs.gap_mm;
  if (inputs.working_distance_mm !== undefined) out.working_distance_mm = inputs.working_distance_mm;
  if (inputs.enclosure_height_mm !== undefined) out.enclosure_height_mm = inputs.enclosure_height_mm;
  if (inputs.enclosure_width_mm !== undefined) out.enclosure_width_mm = inputs.enclosure_width_mm;
  if (inputs.enclosure_depth_mm !== undefined) out.enclosure_depth_mm = inputs.enclosure_depth_mm;
  if (inputs.reduced_arc_duration_ms !== undefined) out.reduced_arc_duration_ms = inputs.reduced_arc_duration_ms;
  if (inputs.transformer_kva !== undefined) out.transformer_kva = inputs.transformer_kva;
  if (inputs.max_incident_energy_cal_cm2 !== undefined) out.max_incident_energy_cal_cm2 = inputs.max_incident_energy_cal_cm2;
  if (mark !== undefined) out.mark = printable(mark);
  return out;
}

/** Parse flat sheet options back into the calc's Zod input object; refuse unknown options. */
export function arcFlashIeee1584InputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The IEEE 1584-2018 arc-flash block does not accept unknown option(s): ${unknown.join(", ")}.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of [
    "equipment_label",
    "v_oc_kv",
    "i_bf_ka",
    "electrode_config",
    "equipment_class",
    "gap_mm",
    "working_distance_mm",
    "enclosure_height_mm",
    "enclosure_width_mm",
    "enclosure_depth_mm",
    "arc_duration_ms",
    "reduced_arc_duration_ms",
    "transformer_kva",
    "max_incident_energy_cal_cm2",
  ]) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

export function arcFlashIeee1584SheetSpec(
  request: CalcSheetBuildRequest,
  model?: Pick<ModelState, "settings">,
): CalcSheetSpec | { readonly refused: string } {
  const read = arcFlashIeee1584InputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = arcFlashIeee1584InputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The IEEE 1584-2018 arc-flash block options are invalid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }
  const out = runArcFlashIeee1584(parsed.data);
  const d = out.detail;
  const mark =
    typeof request.options?.mark === "string" && request.options.mark.trim()
      ? request.options.mark.trim()
      : d.equipmentLabel;

  const inputs: CalcSheetInput[] = [
    typed("v_oc_kv", "Nominal open-circuit voltage V_oc", "kV", d.vOcKv, `IEEE 1584-2018 Sec. 4.2 (${d.vOcKv <= 0.6 ? "LV <= 0.6 kV" : "MV 0.6-15 kV"})`, 3),
    typed("i_bf_ka", "3-phase bolted fault current I_bf", "kA", d.iBfKa, `Electrode config ${d.electrodeConfig}`, 3),
    typed("gap_mm", "Conductor gap G", "mm", d.gapMm, d.gapSource === "table_8_default" ? `Table 8 default (${d.equipmentClass})` : "Explicit input", 2),
    typed("working_distance_mm", "Working distance D", "mm", d.workingDistanceMm, d.workingDistanceSource === "table_8_default" ? `Table 8 default (${d.equipmentClass})` : "Explicit input", 1),
    typed("enclosure_cf", "Enclosure correction factor CF", "1", round(d.enclosure.cf, 4), d.enclosure.type === "open_air" ? "Open air (CF = 1.0)" : `${d.enclosure.type} box, EES = ${fmt(d.enclosure.eesIn ?? 0, 2)} in`, 4),
    typed("arc_duration_ms", "Nominal arc duration T", "ms", d.nominal.arcDurationMs, "Clearing time at 100% I_arc", 1),
    typed(
      "reduced_arc_duration_ms",
      "Reduced-current arc duration T_min",
      "ms",
      d.reduced.arcDurationMs,
      d.reducedDurationAssumedSame ? "Assumed equal to T (verify TCC at I_arc_min)" : "Clearing time at I_arc_min",
      1,
    ),
    typed("i_arc_ka", "Nominal arcing current I_arc", "kA", round(d.nominal.arcingCurrentKa, 3), "IEEE 1584-2018 Table 1", 3),
    typed("i_arc_min_ka", "Reduced arcing current I_arc_min", "kA", round(d.reduced.arcingCurrentKa, 3), `VarCf = ${fmt(d.varCf, 5)} (Table 2, Eq. 2)`, 3),
    typed("governing_energy_j_cm2", "Governing incident energy (J/cm2)", "J/cm2", d.governing.incidentEnergyJCm2, `${d.governingCase === "reduced" ? "Reduced I_arc_min" : "Nominal I_arc"} governs`, 2),
    typed("governing_afb_mm", "Governing arc-flash boundary", "mm", Math.ceil(d.boundary.afbMm), `Largest at 1.2 cal/cm2 (${d.boundaryCase})`, 0),
  ];

  const steps: CalcSheetStep[] = [
    { key: "incident_energy_cal_cm2", label: "Governing incident energy (cal/cm2 = J/cm2 / 4.184)", formula: "{governing_energy_j_cm2} / 4.184", unit: "cal/cm2" },
    { key: "afb_in", label: "Governing arc-flash boundary (in)", formula: "{governing_afb_mm} / 25.4", unit: "in" },
    { key: "afb_ft", label: "Governing arc-flash boundary (ft)", formula: "{governing_afb_mm} / 304.8", unit: "ft" },
  ];

  const unitSystem = model ? unitSystemOf(model) : "metric";
  const enclosureSummary =
    d.enclosure.type === "open_air"
      ? "Open air (no enclosure)"
      : `${lengthText(d.enclosure.heightMm ?? 0, unitSystem)} x ${lengthText(d.enclosure.widthMm ?? 0, unitSystem)} x ${lengthText(d.enclosure.depthMm ?? 0, unitSystem)} (${d.enclosure.type})`;

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Nominal vs Reduced Arcing Current Comparison (IEEE 1584-2018 Sec. 4.5-4.7)",
      headers: ["Case", "I_arc (kA)", "Duration (ms)", "E (J/cm2)", "E (cal/cm2)", "AFB (mm)", "AFB (ft)", "Energy case"],
      rows: [
        [
          "100% Nominal I_arc",
          fmt(d.nominal.arcingCurrentKa, 3),
          fmt(d.nominal.arcDurationMs, 1),
          fmt(d.nominal.incidentEnergyJCm2, 2),
          fmt(d.nominal.incidentEnergyCalCm2, 2),
          String(Math.ceil(d.nominal.afbMm)),
          fmt(Math.ceil(d.nominal.afbFt * 100) / 100, 2),
          d.governingCase === "nominal" ? "GOVERNING" : "Non-governing",
        ],
        [
          "Reduced I_arc_min",
          fmt(d.reduced.arcingCurrentKa, 3),
          fmt(d.reduced.arcDurationMs, 1),
          fmt(d.reduced.incidentEnergyJCm2, 2),
          fmt(d.reduced.incidentEnergyCalCm2, 2),
          String(Math.ceil(d.reduced.afbMm)),
          fmt(Math.ceil(d.reduced.afbFt * 100) / 100, 2),
          d.governingCase === "reduced" ? "GOVERNING" : "Non-governing",
        ],
      ],
    },
    {
      title: "Equipment Geometry & Incident Energy at Working Distance",
      headers: ["Parameter", "Value", "Basis / Status"],
      rows: [
        ["Equipment / Config", `${mark ? printable(mark) : "Bus"} / ${d.electrodeConfig}`, d.equipmentClass ? `Table 8 class: ${d.equipmentClass}` : "Explicit geometry"],
        ["Enclosure (H x W x D)", enclosureSummary, d.enclosure.type === "open_air" ? "CF = 1.0000" : `H1 = ${fmt(d.enclosure.height1In ?? 0, 2)} in, W1 = ${fmt(d.enclosure.width1In ?? 0, 2)} in, EES = ${fmt(d.enclosure.eesIn ?? 0, 2)} in, CF = ${fmt(d.enclosure.cf, 4)}`],
        ["Minimum arc rating", d.minimumArcRatingCalCm2 === null ? "Review required" : `>= ${d.minimumArcRatingCalCm2} cal/cm2`,
          d.ratingDecision === "verify_reduced_duration" ? "Verify reduced clearing time" :
            d.ratingDecision === "assess_task" ? "Below 1.2 cal/cm2. Assess task hazards." : `At ${lengthText(d.workingDistanceMm, unitSystem)} working distance`],
        ["Project limit", d.limitCalCm2 === null ? "Not specified" : `${d.limitCalCm2} cal/cm2`,
          d.projectLimitStatus === "not_set" ? "No comparison" : d.projectLimitStatus === "verify_reduced_duration" ? "Verify clearing time" :
            d.projectLimitStatus === "within" ? "Within limit" : "Exceeds limit"],
      ],
    },
  ];

  const warningNotes = out.issues.map((issue) => ({
    section: issue.severity === "warning" ? "Warning" : "Note",
    note: printable(issue.message),
  }));

  return {
    template: ARC_FLASH_IEEE1584_SHEET_ID,
    title: printable(`Arc-Flash Hazard Analysis (IEEE 1584-2018 / NFPA 70E-2024)${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    citations: [
      { section: "IEEE Std 1584-2018 Sec. 4.2-4.8", edition: "2018", note: "Empirical arcing current, VarCf reduced current, enclosure CF, incident energy, and AFB equations" },
      { section: "NFPA 70E-2024 130.5(E)-(G), Table 130.5(G)", edition: "2024", note: "Assess task, arc and shock hazards. A thermal rating alone does not authorize energized work." },
      ...warningNotes,
    ],
    sections,
    result: { key: "incident_energy_cal_cm2", label: "Governing incident energy (cal/cm2)" },
  };
}

export const ARC_FLASH_IEEE1584_SHEET: CalcSheetTemplateRow = {
  id: ARC_FLASH_IEEE1584_SHEET_ID,
  label: "Arc-flash hazard analysis (IEEE 1584-2018 / NFPA 70E-2024)",
  discipline: "electrical",
  build: (model, request) => arcFlashIeee1584SheetSpec(request, model),
  additionalReads: () => () => false,
};
