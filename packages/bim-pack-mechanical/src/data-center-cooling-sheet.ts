// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetStep,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { DATA_CENTER_COOLING_SHEET_ID } from "./data-center-cooling-id";
import {
  ASHRAE_TC99_ENVELOPES,
  BTUH_PER_KW,
  BTUH_PER_TON,
  dataCenterCoolingInputSchema,
  solveDataCenterCooling,
  type DataCenterCoolingInput,
} from "./data-center-cooling";

/**
 * Live calculation sheet block for `mech.data_center_cooling` (ASHRAE TC 9.9
 * Thermal Envelope, CRAC/CRAH & Containment Cooling, Uptime Redundancy &
 * ASHRAE 90.4 Partial PUE), contributed to `CALC_SHEET_POINT`.
 *
 * Reads nothing from the model: flat options carry every input directly so
 * script and sheet outputs share the exact same Zod schema and solver.
 */

export const DATA_CENTER_COOLING_OPTION_KEYS = [
  "hall_name",
  "basis",
  "it_load_kw",
  "ups_loss_pct",
  "pdu_loss_pct",
  "hall_area_sf",
  "rack_count",
  "lighting_w_per_sf",
  "occupant_count",
  "misc_sensible_kw",
  "thermal_class",
  "supply_air_temp_f",
  "supply_rh_pct",
  "silver_corrosion_a_per_month",
  "copper_corrosion_a_per_month",
  "supply_dewpoint_f",
  "containment_type",
  "bypass_fraction",
  "server_delta_t_f",
  "altitude_ft",
  "raised_floor",
  "tile_open_area_pct",
  "max_tile_cfm",
  "installed_tile_count",
  "cooling_system_type",
  "unit_sensible_kw",
  "unit_sensible_tons",
  "unit_airflow_cfm",
  "redundancy_mode",
  "installed_units",
  "chw_delta_t_f",
  "cooling_kw_per_ton",
  "fan_kw",
  "chiller_or_dx_kw",
  "pump_tower_kw",
  "misc_facility_kw",
  "target_pue",
  "target_mlc",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...DATA_CENTER_COOLING_OPTION_KEYS,
  "mark",
  "useBuiltinFallback",
]);

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function fmt(v: number, digits = 2): string {
  return roundTo(v, digits).toLocaleString("en-US", { maximumFractionDigits: digits });
}

/** Never embed pipe characters inside sheet table cells (use comma or semicolon). */
function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, ";").trim();
}

function containmentLabel(kind: string): string {
  switch (kind) {
    case "hot_aisle_containment":
      return "Hot Aisle Containment";
    case "cold_aisle_containment":
      return "Cold Aisle Containment";
    case "open_aisle":
      return "Open Aisle";
    case "in_row":
      return "In-Row Close-Coupled";
    default:
      return cleanText(kind);
  }
}

function coolingTypeLabel(kind: string): string {
  switch (kind) {
    case "crah_chw":
      return "CRAH Chilled Water";
    case "crac_dx":
      return "CRAC Direct Expansion";
    case "in_row_chw":
      return "In-Row Chilled Water";
    default:
      return cleanText(kind);
  }
}

/** Build flat `CalcBlockSpec` options for `mech.data_center_cooling`. */
export function dataCenterCoolingSheetOptions(
  inputs: DataCenterCoolingInput,
  mark?: string,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {
    it_load_kw: inputs.it_load_kw,
  };
  for (const key of DATA_CENTER_COOLING_OPTION_KEYS) {
    if (key === "it_load_kw") continue;
    const val = inputs[key];
    if (val !== undefined) out[key] = val;
  }
  if (mark !== undefined) out.mark = mark;
  return out;
}

/** Parse flat sheet options back into the `mech.data_center_cooling` input shape. */
export function dataCenterCoolingInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The data center cooling block doesn't take ${unknown.join(", ")}: pass it_load_kw, unit_sensible_kw or unit_sensible_tons, and optional ASHRAE TC 9.9, airflow, redundancy, and PUE options.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of DATA_CENTER_COOLING_OPTION_KEYS) {
    if (opts[key] !== undefined) inputs[key] = opts[key];
  }
  return { inputs };
}

function typed(
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 2,
): CalcSheetInput {
  return {
    key,
    label: cleanText(label),
    unit,
    bind: { from: "typed", value },
    basis: cleanText(basis),
    maximumFractionDigits,
  };
}

export function dataCenterCoolingSheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = dataCenterCoolingInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = dataCenterCoolingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The data center cooling block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solveDataCenterCooling(parsed.data).detail;
  const mark =
    typeof request.options?.mark === "string" && request.options.mark.trim()
      ? request.options.mark.trim()
      : null;
  const titleSuffix = mark ?? r.hallName;
  const envLimits = ASHRAE_TC99_ENVELOPES[r.thermalEnvelope.targetClass];

  const inputs: CalcSheetInput[] = [
    typed(
      "it_load_kw",
      "IT equipment load",
      "kW",
      r.loads.itLoadKw,
      [
        r.loads.rackCount !== null && r.loads.rackDensityKw !== null
          ? `${r.loads.rackCount} racks at ${fmt(r.loads.rackDensityKw, 2)} kW/rack`
          : null,
        r.loads.hallAreaSf !== null && r.loads.areaDensityWPerSf !== null
          ? `${fmt(r.loads.hallAreaSf, 0)} sf (${fmt(r.loads.areaDensityWPerSf, 0)} W/sf)`
          : null,
      ]
        .filter((x): x is string => x !== null)
        .join("; ") || "100% sensible IT load",
      1,
    ),
    typed(
      "elec_loss_kw",
      "UPS and PDU electrical losses",
      "kW",
      r.loads.electricalLossKw,
      `UPS ${fmt(r.loads.upsLossPct, 1)}% (${fmt(r.loads.upsLossKw, 1)} kW), PDU ${fmt(r.loads.pduLossPct, 1)}% (${fmt(r.loads.pduLossKw, 1)} kW)`,
      2,
    ),
    typed(
      "other_sensible_kw",
      "Lighting, people and misc sensible",
      "kW",
      r.loads.lightingKw + r.loads.peopleKw + r.loads.miscSensibleKw,
      `Lighting ${fmt(r.loads.lightingKw, 2)} kW, ${r.loads.occupantCount} occupants (${fmt(r.loads.peopleKw, 2)} kW), misc ${fmt(r.loads.miscSensibleKw, 2)} kW`,
      2,
    ),
    typed(
      "supply_temp_f",
      "Supply air temperature",
      "degF",
      r.thermalEnvelope.supplyAirTempF,
      `RH ${fmt(r.thermalEnvelope.supplyRhPct, 1)}%, DP ${r.thermalEnvelope.supplyDewPointF !== null ? `${fmt(r.thermalEnvelope.supplyDewPointF, 1)} degF` : "none"}; ${envLimits.label}`,
      1,
    ),
    typed(
      "total_airflow_cfm",
      "Total CRAC/CRAH supply airflow",
      "cfm",
      r.airflow.totalAirflowCfm,
      `${containmentLabel(r.airflow.containmentType)}, bypass ${fmt(r.airflow.bypassFraction * 100, 1)}%, server dT ${fmt(r.airflow.serverDeltaTF, 1)} degF, alt ${fmt(r.airflow.altitudeFt, 0)} ft (rho ratio ${fmt(r.airflow.airDensityRatio, 4)})`,
      0,
    ),
    typed(
      "cooling_power_kw",
      "Cooling system electrical power",
      "kW",
      r.efficiency.coolingPowerKw,
      `${coolingTypeLabel(r.equipment.coolingSystemType)}, ${fmt(r.efficiency.coolingKwPerTon, 3)} kW/ton; MLC ${fmt(r.efficiency.designMlc, 3)}`,
      2,
    ),
    typed(
      "misc_facility_kw",
      "Miscellaneous facility power",
      "kW",
      r.efficiency.miscFacilityKw,
      "Lighting and non-cooling facility overhead for PUE",
      2,
    ),
  ];

  const steps: CalcSheetStep[] = [
    {
      key: "total_sensible_kw",
      label: "Total sensible cooling load Q_total",
      formula: "{it_load_kw} + {elec_loss_kw} + {other_sensible_kw}",
      unit: "kW",
    },
    {
      key: "total_sensible_tons",
      label: "Total sensible cooling load (tons)",
      formula: `{total_sensible_kw} * ${BTUH_PER_KW} / ${BTUH_PER_TON}`,
      unit: "ton_r",
    },
    {
      key: "estimated_pue",
      label: "Estimated design PUE (ASHRAE 90.4)",
      formula: "({it_load_kw} + {elec_loss_kw} + {cooling_power_kw} + {misc_facility_kw}) / {it_load_kw}",
      unit: "1",
    },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "Sensible Cooling Load & ASHRAE TC 9.9 Envelope",
      headers: ["Parameter", "Value", "Basis"],
      rows: [
        ["IT Equipment Load", `${fmt(r.loads.itLoadKw, 1)} kW`, r.loads.rackDensityKw !== null ? `${r.loads.rackCount} racks, ${fmt(r.loads.rackDensityKw, 2)} kW/rack` : "100% sensible"],
        ["Electrical Losses (UPS + PDU)", `${fmt(r.loads.electricalLossKw, 2)} kW`, `UPS ${fmt(r.loads.upsLossPct, 1)}% + PDU ${fmt(r.loads.pduLossPct, 1)}% (ELC ${fmt(r.efficiency.designElc, 3)})`],
        ["Lighting, People & Misc", `${fmt(r.loads.lightingKw + r.loads.peopleKw + r.loads.miscSensibleKw, 2)} kW`, `Lighting ${fmt(r.loads.lightingKw, 2)} kW, People ${fmt(r.loads.peopleKw, 2)} kW, Misc ${fmt(r.loads.miscSensibleKw, 2)} kW`],
        ["Total Sensible Cooling Load", `${fmt(r.loads.totalSensibleKw, 2)} kW (${fmt(r.loads.totalSensibleTons, 1)} tons)`, `${fmt(r.loads.totalSensibleBtuh, 0)} Btu/hr`],
        ["Supply Air Condition", `${fmt(r.thermalEnvelope.supplyAirTempF, 1)} degF, ${fmt(r.thermalEnvelope.supplyRhPct, 1)}% RH`, `DP ${r.thermalEnvelope.supplyDewPointF !== null ? `${fmt(r.thermalEnvelope.supplyDewPointF, 1)} degF` : "none"}; target ${r.thermalEnvelope.targetClass}`],
        ["Return Air / Server Exhaust", `${fmt(r.airflow.returnAirTempF, 1)} degF / ${fmt(r.airflow.serverExhaustTempF, 1)} degF`, `Unit dT ${fmt(r.airflow.unitDeltaTF, 1)} degF, Server dT ${fmt(r.airflow.serverDeltaTF, 1)} degF`],
      ],
    },
    {
      title: "Airflow, CRAC/CRAH Sizing & Redundancy",
      headers: ["Item", "Design Value", "Redundancy / Detail"],
      rows: [
        ["IT / Total Supply Airflow", `${fmt(r.airflow.itAirflowCfm, 0)} / ${fmt(r.airflow.totalAirflowCfm, 0)} CFM`, `${containmentLabel(r.airflow.containmentType)}, ${fmt(r.airflow.bypassFraction * 100, 1)}% bypass, C_s = ${fmt(r.airflow.sensibleAirFactor, 3)}`],
        ...(r.airflow.raisedFloor && r.airflow.requiredTileCount !== null && r.airflow.tileFaceVelocityFpm !== null
          ? [["Raised-Floor Perforated Tiles", `${r.airflow.activeTileCount} tiles (req ${r.airflow.requiredTileCount})`, `${fmt(r.airflow.cfmPerTile ?? 0, 0)} CFM/tile, ${fmt(r.airflow.tileFaceVelocityFpm, 0)} fpm at ${fmt(r.airflow.tileOpenAreaPct ?? 25, 0)}% open`]]
          : []),
        ["Cooling Unit Selection", `${coolingTypeLabel(r.equipment.coolingSystemType)}, ${fmt(r.equipment.unitSensibleKw, 1)} kW/unit`, `${r.equipment.activeUnits} active (N), ${r.equipment.installedUnits} installed (${r.equipment.redundancyMode} req ${r.equipment.requiredTotalUnits})`],
        ["Installed / Surviving Capacity", `${fmt(r.equipment.totalInstalledCapacityKw, 1)} / ${fmt(r.equipment.modeFailureCapacityKw, 1)} kW`, `N-1 capacity ${fmt(r.equipment.singleFailureCapacityKw, 1)} kW (margin ${r.equipment.singleFailureMarginKw >= 0 ? "+" : ""}${fmt(r.equipment.singleFailureMarginKw, 1)} kW)`],
        ...(r.equipment.chwFlowGpm !== null && r.equipment.chwDeltaTF !== null
          ? [["Chilled-Water Flow", `${fmt(r.equipment.chwFlowGpm, 1)} GPM`, `At ${fmt(r.equipment.chwDeltaTF, 1)} degF CHW delta-T`]]
          : [["DX Condenser Heat Rejection", `${fmt(r.equipment.condenserRejectionKw ?? 0, 1)} kW`, `Sensible load + DX compressor/cooling power`]]),
      ],
    },
    {
      title: "Design Checks & Efficiency Summary",
      headers: ["Check", "Status", "Basis"],
      rows: [
        ["Specified Design Checks", r.status.toUpperCase(), r.basis ? cleanText(r.basis) : "ASHRAE TC 9.9, Uptime Redundancy and ASHRAE 90.4 design check"],
        ["ASHRAE TC 9.9 Envelope", r.checks.thermalEnvelopeOk ? "PASS" : "FAIL", r.checks.thermalEnvelopeOk ? `${envLimits.label}: max ${fmt(r.thermalEnvelope.allowable.maxTempF, 1)} degF, ${r.thermalEnvelope.allowable.maxRhPct}% RH` : cleanText(r.thermalEnvelope.allowable.violations.join("; "))],
        ["CRAC/CRAH Redundancy", r.checks.redundancyOk ? "PASS" : "FAIL", `${r.equipment.redundancyMode}: ${r.equipment.installedUnits} installed vs ${r.equipment.requiredTotalUnits} required, surviving ${fmt(r.equipment.modeFailureCapacityKw, 1)} kW`],
        ["Supply Airflow Adequacy", r.checks.airflowOk === null ? "VERIFY" : r.checks.airflowOk ? "PASS" : "FAIL", r.equipment.survivingAirflowCfm !== null ? `Surviving ${fmt(r.equipment.survivingAirflowCfm, 0)} CFM vs ${fmt(r.airflow.totalAirflowCfm, 0)} CFM required` : `Min ${fmt(Math.ceil(r.equipment.requiredAirflowPerActiveUnitCfm), 0)} CFM/active unit`],
        ["Raised-Floor Tile Capacity", r.airflow.raisedFloor ? (r.checks.tileCapacityOk ? "PASS" : "FAIL") : "N/A", r.airflow.raisedFloor ? `${fmt(r.airflow.cfmPerTile ?? 0, 0)} vs ${fmt(r.airflow.maxTileCfm ?? 750, 0)} CFM/tile max` : "Overhead / non-raised floor distribution"],
        ["ASHRAE 90.4 MLC & Design PUE", r.checks.pueTargetOk === null ? "NO TARGET" : r.checks.pueTargetOk ? "PASS" : "FAIL", `PUE ${fmt(r.efficiency.estimatedPue, 3)}${r.efficiency.targetPue !== null ? ` (target <= ${fmt(r.efficiency.targetPue, 2)})` : ""}, MLC ${fmt(r.efficiency.designMlc, 3)}${r.efficiency.targetMlc !== null ? ` (target <= ${fmt(r.efficiency.targetMlc, 3)})` : ""}, ELC ${fmt(r.efficiency.designElc, 3)}`],
      ],
    },
  ];

  return {
    template: DATA_CENTER_COOLING_SHEET_ID,
    title: cleanText(`Data Center Cooling & PUE Sizing (ASHRAE TC 9.9)${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "ASHRAE TC 9.9", edition: "5th Ed.", note: "Thermal Guidelines for Data Processing Environments: Recommended (64.4-80.6 degF, 15.8-59.0 degF DP, 50% RH or 70% with low coupon corrosion per Table 2.1 note n) and A1-A4 allowable envelopes" },
      { section: "ASHRAE 90.4", edition: "2022", note: "Energy Standard for Data Centers: Mechanical Load Component (MLC) and Electrical Loss Component (ELC) design efficiency" },
      { section: "Uptime Institute", edition: "Tier Standard", note: "Topology redundancy sizing for N, N+1, N+2, and 2N cooling capacity and surviving airflow" },
      { section: "ASHRAE Fundamentals", edition: "Ch. 1", note: "Hyland-Wexler saturation vapor pressure and ISA barometric air density correction at site elevation" },
    ],
    result: { key: "estimated_pue", label: "Estimated design PUE (ASHRAE 90.4)" },
  };
}

export const DATA_CENTER_COOLING_SHEET: CalcSheetTemplateRow = {
  id: DATA_CENTER_COOLING_SHEET_ID,
  label: "Data Center Cooling & PUE Sizing (ASHRAE TC 9.9)",
  discipline: "mechanical",
  build: (model, request) => dataCenterCoolingSheetSpec(request, model),
  // Every input is stored on the block: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
