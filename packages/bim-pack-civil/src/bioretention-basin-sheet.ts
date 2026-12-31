// SPDX-License-Identifier: Apache-2.0
import type { CalcSheetBuildRequest, CalcSheetInput, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  BIORETENTION_BASIN_INPUTS_NOTE,
  BIORETENTION_BASIN_SCOPE_NOTE,
  bioretentionBasinInputSchema,
  runBioretentionBasin,
  type BioretentionBasinInput,
} from "./bioretention-basin";
import { BIORETENTION_BASIN_CALC_ID } from "./bioretention-basin-id";

/**
 * `civil.bioretention_basin` as a live calculation block on a civil sheet
 * (`CALC_SHEET_POINT`). All block options are flat scalars so saved sheet
 * blocks render deterministically with zero external state.
 */

export const BIORETENTION_BASIN_SHEET_ID = BIORETENTION_BASIN_CALC_ID;

export const BIORETENTION_BASIN_NUMBER_FIELDS = [
  "drainage_area_acres",
  "drainage_area_sf",
  "impervious_pct",
  "water_quality_rainfall_in",
  "required_wqv_ft3",
  "basin_bottom_area_sf",
  "side_slope_h_to_v",
  "ponding_depth_ft",
  "max_ponding_depth_ft",
  "media_depth_ft",
  "media_porosity",
  "stone_depth_ft",
  "stone_porosity",
  "freeboard_ft",
  "excavation_depth_ft",
  "media_k_in_per_hr",
  "media_k_ft_per_day",
  "subsoil_infiltration_in_per_hr",
  "infiltration_safety_factor",
  "target_media_drain_hr",
  "max_surface_drain_hr",
  "max_total_drain_hr",
  "underdrain_dia_in",
  "underdrain_slope_pct",
  "underdrain_manning_n",
  "underdrain_count",
  "overflow_weir_length_ft",
  "peak_inflow_cfs",
  "overflow_head_ft",
  "weir_coefficient",
  "water_table_depth_ft",
  "min_groundwater_separation_ft",
] as const;

export const BIORETENTION_BASIN_STRING_FIELDS = ["mark", "facility_mode"] as const;

const KNOWN_FIELDS = new Set<string>([
  ...BIORETENTION_BASIN_NUMBER_FIELDS,
  ...BIORETENTION_BASIN_STRING_FIELDS,
  "useBuiltinFallback",
]);

function roundTo(v: number, digits: number): number {
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

function fmt(v: number, places = 2): string {
  return roundTo(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
}

/** Clean sheet text: printable single-line glyphs and never a pipe character (`|`) in cell text. */
function cleanText(s: string): string {
  return s
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, ";")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/·/g, "x")
    .replace(/×/g, "x")
    .replace(/—/g, "-")
    .replace(/–/g, "-")
    .replace(/§/g, "");
}

function modeLabel(mode: string): string {
  if (mode === "bioretention_full_infiltration") return "Bioretention (Full Infiltration)";
  if (mode === "bioretention_underdrain") return "Bioretention (Perforated Underdrain)";
  return "Infiltration Basin";
}

/** Convert typed `BioretentionBasinInput` into flat scalar block options for `documents.placeCalcBlock`. */
export function bioretentionBasinSheetOptions(
  input: BioretentionBasinInput,
): { readonly options: Record<string, string | number | boolean> } | { readonly refused: string } {
  const parsed = bioretentionBasinInputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The bioretention basin block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const options: Record<string, string | number | boolean> = {};
  const raw = input as Record<string, unknown>;
  for (const field of [...BIORETENTION_BASIN_STRING_FIELDS, ...BIORETENTION_BASIN_NUMBER_FIELDS]) {
    const val = raw[field];
    if (typeof val === "string" || typeof val === "number") options[field] = val;
  }
  if (options.facility_mode === undefined) options.facility_mode = parsed.data.facility_mode;
  return { options };
}

/** Rebuild structured `civil.bioretention_basin` calc inputs from flat sheet block options. */
export function bioretentionBasinInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((f) => !KNOWN_FIELDS.has(f))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The bioretention basin block doesn't take ${unknown.join(", ")}: give subsoil_infiltration_in_per_hr, drainage_area_acres (or drainage_area_sf) + impervious_pct (or required_wqv_ft3), and optional facility_mode, water_quality_rainfall_in, basin_bottom_area_sf, side_slope_h_to_v, ponding_depth_ft, max_ponding_depth_ft, media_depth_ft, media_porosity, stone_depth_ft, stone_porosity, freeboard_ft, excavation_depth_ft, media_k_in_per_hr, media_k_ft_per_day, infiltration_safety_factor, target_media_drain_hr, max_surface_drain_hr, max_total_drain_hr, underdrain_dia_in, underdrain_slope_pct, underdrain_manning_n, underdrain_count, overflow_weir_length_ft, peak_inflow_cfs, overflow_head_ft, weir_coefficient, water_table_depth_ft, min_groundwater_separation_ft, mark`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const field of [...BIORETENTION_BASIN_STRING_FIELDS, ...BIORETENTION_BASIN_NUMBER_FIELDS]) {
    if (opts[field] !== undefined) inputs[field] = opts[field];
  }
  return { inputs };
}

export function bioretentionBasinSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = bioretentionBasinInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = bioretentionBasinInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The bioretention basin block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }

  const r = runBioretentionBasin(parsed.data).detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : r.mark;

  const typed = (key: string, label: string, unit: string, value: number, basis: string, maximumFractionDigits = 2): CalcSheetInput => ({
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits,
  });

  const inputs: CalcSheetInput[] = [
    typed(
      "req_wqv",
      "Required water quality volume (WQv)",
      "ft3",
      roundTo(r.requiredWqvFt3, 1),
      r.wqvSource === "override"
        ? "Explicit required WQv override"
        : `P = ${fmt(r.waterQualityRainfallIn, 2)} in, Rv = ${fmt(r.runoffCoefficientRv ?? 0, 3)} (${fmt(r.imperviousPct ?? 0, 1)}% imp), A = ${fmt(r.drainageAreaAcres ?? 0, 2)} ac`,
      1,
    ),
    typed(
      "basin_area",
      "Basin bottom surface area (Ab)",
      "ft2",
      roundTo(r.basinBottomAreaSf, 1),
      `${r.autoSized ? "Auto-sized" : "Specified"}; top At = ${fmt(r.basinTopAreaSf, 0)} ft2 (${r.sideSlopeHToV === 0 ? "vertical walls" : `${r.sideSlopeHToV}:1 slopes`})`,
      1,
    ),
    typed(
      "v_pond",
      "Surface ponding storage",
      "ft3",
      roundTo(r.surfacePondingStorageFt3, 1),
      `dp = ${fmt(r.pondingDepthFt, 2)} ft (max ${fmt(r.maxPondingDepthFt, 2)} ft), freeboard = ${fmt(r.freeboardFt, 2)} ft`,
      1,
    ),
    typed(
      "v_media",
      "Engineered media pore storage",
      "ft3",
      roundTo(r.mediaPoreStorageFt3, 1),
      `df = ${fmt(r.mediaDepthFt, 2)} ft, porosity = ${fmt(r.mediaPorosity, 2)}, k = ${fmt(r.mediaKInPerHr, 2)} in/h (${fmt(r.mediaKFtPerDay, 1)} ft/d)`,
      1,
    ),
    typed(
      "v_stone",
      "Stone reservoir void storage",
      "ft3",
      roundTo(r.stoneReservoirStorageFt3, 1),
      `ds = ${fmt(r.stoneDepthFt, 2)} ft, void ratio = ${fmt(r.stonePorosity, 2)}`,
      1,
    ),
    typed(
      "design_fd",
      "Design subsoil infiltration (fd)",
      "in/h",
      roundTo(r.designSubsoilInfiltrationInPerHr, 3),
      `Native fc = ${fmt(r.subsoilInfiltrationInPerHr, 2)} in/h / FS ${fmt(r.infiltrationSafetyFactor, 1)}${r.underdrainRequired ? "; underdrain required (< 0.50 in/h)" : "; full infiltration viable"}`,
      3,
    ),
  ];

  const storageRows: string[][] = [
    [
      "Water Quality Volume (WQv)",
      `${fmt(r.requiredWqvFt3, 1)} ft3`,
      `${fmt(r.totalProvidedStorageFt3, 1)} ft3 provided`,
      `Ratio ${fmt(r.storageRatio, 3)}`,
      r.checks.storageOk ? "PASS" : "FAIL",
    ],
    [
      "Surface Ponding Depth",
      `${fmt(r.pondingDepthFt, 2)} ft`,
      `Max ${fmt(r.maxPondingDepthFt, 2)} ft`,
      `${fmt(r.surfacePondingStorageFt3, 0)} ft3`,
      r.checks.pondingDepthOk ? "PASS" : "FAIL",
    ],
    [
      "Modified Darcy Filter Area (Af)",
      Number.isFinite(r.darcyRequiredAreaSf) ? `${fmt(r.darcyRequiredAreaSf, 0)} ft2 req` : "Unbounded",
      `${fmt(r.basinBottomAreaSf, 0)} ft2 bottom`,
      `k = ${fmt(r.mediaKInPerHr, 2)} in/h`,
      Number.isFinite(r.darcyRequiredAreaSf) && r.basinBottomAreaSf >= r.darcyRequiredAreaSf ? "PASS" : "CHECK",
    ],
  ];

  const hydraulicRows: string[][] = [
    [
      "Surface Ponding Draindown",
      r.surfaceDraindownHr !== null ? `${fmt(r.surfaceDraindownHr, 2)} h` : "No exfiltration",
      `Max ${fmt(r.maxSurfaceDrainHr, 1)} h`,
      r.surfaceDraindownHr !== null ? fmt(r.surfaceDraindownHr / r.maxSurfaceDrainHr, 3) : "n/a",
      r.checks.surfaceDraindownOk ? "PASS" : "FAIL",
    ],
    [
      "Full Basin Draindown",
      r.totalDraindownHr !== null ? `${fmt(r.totalDraindownHr, 2)} h` : "No exfiltration",
      `Max ${fmt(r.maxTotalDrainHr, 1)} h`,
      r.totalDraindownHr !== null ? fmt(r.totalDraindownHr / r.maxTotalDrainHr, 3) : "n/a",
      r.checks.totalDraindownOk ? "PASS" : "FAIL",
    ],
    [
      "Perforated Underdrain (Manning)",
      r.underdrainProvided
        ? `${r.underdrainCount}x ${r.underdrainDiaIn} in @ ${fmt(r.underdrainSlopePct ?? 0, 2)}% (Q_f = ${fmt(r.peakFilterFlowCfs, 4)} cfs)`
        : r.underdrainRequired
          ? `Omitted (fd = ${fmt(r.designSubsoilInfiltrationInPerHr, 2)} < 0.50 in/h)`
          : "Not required (full infiltration)",
      r.underdrainCapacityCfs !== null ? `Q_cap = ${fmt(r.underdrainCapacityCfs, 4)} cfs` : "Min fd >= 0.50 in/h",
      r.underdrainUtilization !== null ? fmt(r.underdrainUtilization, 3) : r.underdrainRequired ? "REQ" : "n/a",
      r.checks.underdrainCapacityOk ? "PASS" : "FAIL",
    ],
    [
      "Groundwater / Bedrock Separation",
      r.groundwaterSeparationFt !== null
        ? `${fmt(r.groundwaterSeparationFt, 2)} ft (GWT ${fmt(r.waterTableDepthFt ?? 0, 2)} - Exc ${fmt(r.excavationDepthFt, 2)} ft)`
        : `Not checked (Exc ${fmt(r.excavationDepthFt, 2)} ft)`,
      `Min ${fmt(r.minGroundwaterSeparationFt, 2)} ft`,
      r.groundwaterSeparationFt !== null ? `${fmt(r.groundwaterSeparationFt, 2)} ft` : "n/a",
      r.checks.groundwaterSeparationOk === null ? "NOT CHECKED" : r.checks.groundwaterSeparationOk ? "PASS" : "FAIL",
    ],
    ...(r.overflowChecked && r.overflowCapacityCfs !== null
      ? [
          [
            "Emergency Overflow Weir",
            r.peakInflowCfs !== null
              ? `Q_in = ${fmt(r.peakInflowCfs, 2)} cfs (L=${fmt(r.overflowWeirLengthFt ?? 0, 1)} ft, H=${fmt(r.overflowHeadFt ?? 0, 2)} ft)`
              : `L = ${fmt(r.overflowWeirLengthFt ?? 0, 1)} ft, H = ${fmt(r.overflowHeadFt ?? 0, 2)} ft`,
            `Q_weir = ${fmt(r.overflowCapacityCfs, 3)} cfs`,
            r.overflowUtilization !== null ? fmt(r.overflowUtilization, 3) : "INFO",
            r.checks.overflowOk ? "PASS" : "FAIL",
          ],
        ]
      : []),
  ];

  const summaryRows: string[][] = [
    [
      cleanText(mark ?? "BMP Basin"),
      cleanText(modeLabel(r.facilityMode)),
      `WQv ${fmt(r.totalProvidedStorageFt3, 0)} / ${fmt(r.requiredWqvFt3, 0)} ft3; Drain ${r.totalDraindownHr !== null ? `${fmt(r.totalDraindownHr, 1)} h` : "n/a"}`,
      r.failedChecks.length === 0 ? "All BMP criteria satisfied" : cleanText(`Failed: ${r.failedChecks.join(", ")}`),
      r.status,
    ],
  ];

  return {
    template: BIORETENTION_BASIN_SHEET_ID,
    title: cleanText(`Stormwater bioretention & infiltration basin${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "total_storage", label: "Total provided storage = V_pond + V_media + V_stone", formula: "{v_pond} + {v_media} + {v_stone}", unit: "ft3" },
      { key: "storage_ratio", label: "WQv storage ratio = Total provided / Required WQv", formula: "{total_storage} / {req_wqv}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "CWP / MD & VA Stormwater Manual", edition: "2009", note: cleanText("Simple Method WQv = P x Rv x A / 12, Rv = 0.05 + 0.009 I") },
      { section: "Modified Darcy Filter Bed & FHWA HEC-22", edition: "4th ed.", note: cleanText("Af = WQv x df / [k(hf + df)tf], underdrain Manning capacity, sharp-crested overflow weir Q = 3.33 L H^1.5") },
      { section: "EPA / CWP BMP Design Criteria", edition: "2009", note: cleanText("FS >= 2.0, full infiltration fd >= 0.50 in/h, 24 h surface / 48 h total draindown, >= 2.0 ft GWT separation") },
      { section: "Basis", note: cleanText(BIORETENTION_BASIN_INPUTS_NOTE) },
      { section: "Not checked here", note: cleanText(BIORETENTION_BASIN_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Water quality volume and multi-layer storage",
        headers: ["Criterion", "Demand / Required", "Provided / Limit", "Ratio / Value", "Status"],
        rows: storageRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Draindown, underdrain, groundwater and overflow checks",
        headers: ["Check", "Demand / Computed", "Capacity / Limit", "Ratio / Margin", "Status"],
        rows: hydraulicRows.map((row) => row.map(cleanText)),
      },
      {
        title: "Governing BMP compliance summary",
        headers: ["Facility", "Mode", "Storage & Draindown", "Summary", "Status"],
        rows: summaryRows.map((row) => row.map(cleanText)),
      },
    ],
    result: {
      key: "storage_ratio",
      label: `Governing status: ${r.status} (WQv ratio ${fmt(r.storageRatio, 2)}, total drain ${r.totalDraindownHr !== null ? `${fmt(r.totalDraindownHr, 1)} h` : "n/a"})`,
    },
  };
}

export const BIORETENTION_BASIN_SHEET: CalcSheetTemplateRow = {
  id: BIORETENTION_BASIN_SHEET_ID,
  label: "Stormwater bioretention & infiltration basin (WQv & Darcy)",
  discipline: "civil",
  build: (_model, request) => bioretentionBasinSheetSpec(request),
  additionalReads: () => () => false,
};
