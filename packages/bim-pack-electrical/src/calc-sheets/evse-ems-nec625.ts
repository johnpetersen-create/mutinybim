// SPDX-License-Identifier: Apache-2.0
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { round } from "@permitzip/bim-calc";
import {
  EVSE_EMS_INPUTS_NOTE,
  EVSE_EMS_NEC625_CALC_ID,
  EVSE_EMS_SCOPE_NOTE,
  evseEmsNec625InputSchema,
  runEvseEmsNec625,
  type EvseEmsNec625Input,
} from "../calc/evse-ems-nec625";

/**
 * `electrical.evse_ems_nec625` as a live calculation sheet block (`CALC_SHEET_POINT`).
 * All options are flat scalars so saved sheet blocks round-trip deterministically.
 */

export const EVSE_EMS_NEC625_SHEET_ID = EVSE_EMS_NEC625_CALC_ID;

export const EVSE_EMS_NEC625_NUMBER_KEYS = [
  "service_voltage_v",
  "phase",
  "charger_count",
  "charger_output_amps",
  "charger_power_kw",
  "efficiency_pct",
  "power_factor",
  "power_sharing_ratio",
  "ems_setpoint_amps",
  "min_guaranteed_amps",
  "existing_service_amps",
  "existing_peak_demand_amps",
  "service_reserve_pct",
  "feeder_length_ft",
  "branch_length_ft",
  "dwell_hours",
  "ev_efficiency_mi_per_kwh",
] as const;

export const EVSE_EMS_NEC625_STRING_KEYS = [
  "mark",
  "level",
  "ems_mode",
  "conduit",
] as const;

const KNOWN = new Set<string>([
  ...EVSE_EMS_NEC625_NUMBER_KEYS,
  ...EVSE_EMS_NEC625_STRING_KEYS,
]);

const fmt = (v: number, places = 1) =>
  round(v, places).toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });

/** Clean sheet text: printable glyphs and never a pipe character (`|`) in cell text. */
const text = (s: string) =>
  s
    .replace(/\|/g, "/")
    .replace(/…/g, "...")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "Sec. ")
    .replace(/\r?\n+/g, " ");

/** Convert typed `EvseEmsNec625Input` into flat scalar block options for `documents.placeCalcBlock`. */
export function evseEmsNec625SheetOptions(
  input: EvseEmsNec625Input,
): { readonly options: Record<string, string | number | boolean> } | { readonly refused: string } {
  const parsed = evseEmsNec625InputSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The NEC 625 EVSE EMS block's inputs aren't valid: ${first ? `${first.path.join(".") || "inputs"}: ${first.message}` : "check them"}`,
    };
  }
  const i = parsed.data;
  const options: Record<string, string | number | boolean> = {
    service_voltage_v: i.service_voltage_v,
    phase: i.phase,
    level: i.level,
    charger_count: i.charger_count,
    efficiency_pct: i.efficiency_pct,
    power_factor: i.power_factor,
    power_sharing_ratio: i.power_sharing_ratio,
    ems_mode: i.ems_mode,
    min_guaranteed_amps: i.min_guaranteed_amps,
    service_reserve_pct: i.service_reserve_pct,
    feeder_length_ft: i.feeder_length_ft,
    branch_length_ft: i.branch_length_ft,
    conduit: i.conduit,
    dwell_hours: i.dwell_hours,
    ev_efficiency_mi_per_kwh: i.ev_efficiency_mi_per_kwh,
  };
  if (i.mark !== undefined) options.mark = i.mark;
  if (i.charger_output_amps !== undefined) options.charger_output_amps = i.charger_output_amps;
  if (i.charger_power_kw !== undefined) options.charger_power_kw = i.charger_power_kw;
  if (i.ems_setpoint_amps !== undefined) options.ems_setpoint_amps = i.ems_setpoint_amps;
  if (i.existing_service_amps !== undefined) options.existing_service_amps = i.existing_service_amps;
  if (i.existing_peak_demand_amps !== undefined) options.existing_peak_demand_amps = i.existing_peak_demand_amps;
  return { options };
}

/** Rebuild structured `electrical.evse_ems_nec625` calc inputs from flat sheet block options. */
export function evseEmsNec625InputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The NEC 625 EVSE EMS block doesn't take ${unknown.join(", ")}: give service_voltage_v, phase, level, charger_count, charger_output_amps or charger_power_kw, and optional mark, efficiency_pct, power_factor, power_sharing_ratio, ems_mode, ems_setpoint_amps, min_guaranteed_amps, existing_service_amps, existing_peak_demand_amps, service_reserve_pct, feeder_length_ft, branch_length_ft, conduit, dwell_hours, ev_efficiency_mi_per_kwh`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const field of [...EVSE_EMS_NEC625_STRING_KEYS, ...EVSE_EMS_NEC625_NUMBER_KEYS]) {
    if (opts[field] !== undefined) inputs[field] = opts[field];
  }
  return { inputs };
}

export function evseEmsNec625SheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = evseEmsNec625InputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = evseEmsNec625InputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The NEC 625 EVSE EMS block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }
  const r = runEvseEmsNec625(parsed.data).detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : r.mark;

  const typed = (
    key: string,
    label: string,
    unit: string,
    value: number,
    basis: string,
    maximumFractionDigits = 2,
  ): CalcSheetInput => ({
    key,
    label: text(label),
    unit,
    bind: { from: "typed", value },
    basis: text(basis),
    maximumFractionDigits,
  });

  const levelLabel = r.level === "dc_fast" ? "DC Fast Charger (DCFC)" : "Level 2 AC (SAE J1772)";
  const emsLabel =
    r.emsMode === "static_setpoint"
      ? "Static EMS setpoint (NEC 625.42(A))"
      : r.emsMode === "dynamic_load_management"
        ? "Dynamic load management (NEC 750.30)"
        : "Unmanaged (NEC 220.57)";

  // All CalcSheetInput keys and step keys are strictly alphabetical snake_case (no digits).
  const inputs: CalcSheetInput[] = [
    typed("sys_v", "Nominal system voltage", "V", r.serviceVoltageV, `${r.phase}-phase (${r.voltageToGroundV} V to ground); ${levelLabel}`, 0),
    typed("evse_qty", "Charger count", "ea", r.chargerCount, `${r.branchCircuitCount} branch circuit(s) at ${r.powerSharingRatio}:1 sharing`, 0),
    typed("unit_amps", "Charger continuous current", "A", r.chargerInputAmps, `${fmt(r.chargerNameplateKva, 2)} kVA each; PF ${fmt(r.powerFactor, 2)}${r.level === "dc_fast" ? `; Eff ${fmt(r.efficiencyPct, 0)}%` : ""}`, 2),
    typed("unmanaged_amps", "Unmanaged feeder current", "A", r.unmanagedFeederAmps, `${fmt(r.unmanagedFeederKva, 2)} kVA; ${r.unmanagedOcpdA} A OCPD (NEC 220.57)`, 2),
    typed("managed_amps", "Managed EMS feeder current", "A", r.managedFeederAmps, `${fmt(r.managedFeederKva, 2)} kVA; ${emsLabel}`, 2),
    typed("feeder_len", "One-way feeder length", "ft", r.feederLengthFt, `${r.conduit.toUpperCase()} raceway; branch ${r.branchLengthFt} ft`, 0),
    typed("dwell_hr", "Vehicle dwell duration", "h", r.dwellHours, `${fmt(r.evEfficiencyMiPerKwh, 1)} mi/kWh passenger EV basis`, 1),
  ];

  const branchRows: string[][] = [
    [
      "Branch circuit (625.40 / 625.41)",
      `${fmt(r.chargerInputAmps, 1)} A rated; ${fmt(r.branchMinAmpacityA, 1)} A @ 125%`,
      `${r.branchOcpdA} A OCPD; ${r.branchConductor.sets}x ${r.branchConductor.label} Cu (${r.branchConductor.totalAmpacityA} A); EGC ${r.branchConductor.egcLabel}`,
      r.branchOcpdOk ? "PASS" : "FAIL",
    ],
    [
      "Disconnecting means (625.43)",
      `${r.branchOcpdA} A OCPD; ${r.voltageToGroundV} V to ground`,
      "Required when > 60 A or > 150 V to ground",
      r.disconnectRequired ? "REQUIRED" : "NOT REQ",
    ],
  ];

  const feederRows: string[][] = [
    [
      "Unmanaged peak line (220.57)",
      `${fmt(r.unmanagedFeederKva, 1)} kVA; ${fmt(r.unmanagedFeederAmps, 1)} A`,
      `125% = ${fmt(r.unmanagedMinAmpacityA, 1)} A -> ${r.unmanagedOcpdA} A OCPD`,
      "Baseline",
    ],
    [
      `Managed feeder (${r.emsMode})`,
      `${fmt(r.managedFeederKva, 1)} kVA; ${fmt(r.managedFeederAmps, 1)} A`,
      `125% = ${fmt(r.managedMinAmpacityA, 1)} A -> ${r.managedOcpdA} A OCPD (${r.feederConductor.sets}x ${r.feederConductor.label} Cu, ${r.feederConductor.totalAmpacityA} A, EGC ${r.feederConductor.egcLabel})`,
      r.feederAmpacityOk ? `PASS (-${fmt(r.feederCapacitySavingsPct, 1)}%)` : "FAIL",
    ],
    [
      "Service headroom (220.87 / 750.30)",
      r.existingServiceAmps !== null
        ? `${r.existingServiceAmps} A svc (${fmt(r.serviceReservePct, 0)}% rsv) - 125% x ${fmt(r.existingPeakDemandAmps ?? 0, 1)} A peak`
        : "Not constrained by existing service",
      r.availableEvseAmpacityA !== null
        ? `Avail ${fmt(r.availableEvseAmpacityA, 1)} A; Rec EMS <= ${fmt(r.recommendedEmsSetpointA ?? 0, 1)} A`
        : "Dedicated / new service basis",
      r.serviceHeadroomOk === null ? "NOT CHECKED" : r.serviceHeadroomOk ? "PASS" : "FAIL",
    ],
  ];

  const perfRows: string[][] = [
    [
      "Voltage drop (Ch. 9 Table 9)",
      `Feeder ${fmt(r.feederVoltageDropPct, 2)}% (${fmt(r.feederVoltageDropV, 2)} V); Branch ${fmt(r.branchVoltageDropPct, 2)}%`,
      `Combined ${fmt(r.totalVoltageDropPct, 2)}% (Limits: <= 3.0% fdr, <= 5.0% tot)`,
      r.voltageDropOk ? "PASS" : "FAIL",
    ],
    [
      "Peak per-charger current (J1772 / EMS)",
      `${fmt(r.minAmpsPerCharger, 2)} A / charger (${r.chargerCount} active)`,
      `Floor >= 6.0 A SAE J1772; Target >= ${fmt(r.minGuaranteedAmps, 1)} A`,
      r.j1772MinCurrentOk && r.minGuaranteedCurrentOk ? "PASS" : "FAIL",
    ],
    [
      "Dwell-time energy & range added",
      `${fmt(r.effectiveKwPerChargerAtPeak, 2)} kW / charger at peak`,
      `${fmt(r.milesPerHourAdded, 1)} mi/hr; ${fmt(r.kwhDeliveredInDwell, 1)} kWh in ${fmt(r.dwellHours, 1)} hr`,
      "INFO",
    ],
  ];

  const governingRows: string[][] = [
    [
      text(mark ?? "EVSE Group"),
      text(`${r.chargerCount}x ${levelLabel} @ ${r.serviceVoltageV} V ${r.phase}-ph`),
      text(`${r.managedOcpdA} A fdr (${r.feederConductor.sets}x ${r.feederConductor.label} Cu); ${fmt(r.minAmpsPerCharger, 1)} A/EV`),
      r.failedChecks.length === 0
        ? text(`All checks pass; saves ${fmt(r.feederCapacitySavingsPct, 1)}% feeder demand`)
        : text(`Failed: ${r.failedChecks.join(", ")}`),
      r.status,
    ],
  ];

  return {
    template: EVSE_EMS_NEC625_SHEET_ID,
    title: text(`NEC 625 / 750 EVSE EMS sizing${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps: [
      { key: "branch_amp", label: "Branch 125% continuous ampacity", formula: "{unit_amps} * 1.25", unit: "A" },
      { key: "unmanaged_amp", label: "Unmanaged feeder 125% ampacity", formula: "{unmanaged_amps} * 1.25", unit: "A" },
      { key: "managed_amp", label: "Managed EMS feeder 125% ampacity", formula: "{managed_amps} * 1.25", unit: "A" },
      { key: "demand_ratio", label: "Managed to unmanaged feeder ratio", formula: "{managed_amps} / {unmanaged_amps}", unit: "1" },
    ],
    checks: [],
    citations: [
      { section: "NFPA 70 (NEC 2023) Art. 625 (625.40, 625.41, 625.42, 625.43)", edition: "2023", note: text("EVSE continuous 125% branch/feeder sizing, EMS load control, and > 60 A / > 150 V disconnecting means") },
      { section: "NFPA 70 (NEC 2023) Art. 750 (750.30) & Sec. 220.57 / 220.87", edition: "2023", note: text("Energy Management System load setpoints, 7,200 VA / nameplate EVSE demand, and service headroom") },
      { section: "NFPA 70 (NEC 2023) 240.6(A), Table 310.16, 310.10(G), Table 250.122, Ch. 9 Table 9", edition: "2023", note: text("Standard OCPD, 75 C Cu parallel conductors, EGC, and AC voltage drop") },
      { section: "Basis", note: text(EVSE_EMS_INPUTS_NOTE) },
      { section: "Scope limits", note: text(EVSE_EMS_SCOPE_NOTE) },
    ],
    sections: [
      {
        title: "Branch circuit and disconnecting means (NEC 625.40 / 625.41 / 625.43)",
        headers: ["Item", "Computed Demand", "Sizing / Code Requirement", "Status"],
        rows: branchRows.map((row) => row.map(text)),
      },
      {
        title: "Feeder sizing: unmanaged vs EMS managed and service headroom",
        headers: ["Mode / Check", "Load / Service Basis", "OCPD & Conductor Sizing", "Status"],
        rows: feederRows.map((row) => row.map(text)),
      },
      {
        title: "Voltage drop and peak simultaneous charging performance",
        headers: ["Metric", "Computed Value", "Limit / Performance", "Status"],
        rows: perfRows.map((row) => row.map(text)),
      },
      {
        title: "Governing NEC 625 / 750 EVSE EMS status",
        headers: ["Mark", "System & Chargers", "Feeder & Delivery", "Summary", "Status"],
        rows: governingRows.map((row) => row.map(text)),
      },
    ],
    result: {
      key: "managed_amp",
      label: text(`Governing status: ${r.status} (${r.managedOcpdA} A feeder, ${fmt(r.minAmpsPerCharger, 1)} A/EV, VD ${fmt(r.totalVoltageDropPct, 2)}%)`),
    },
  };
}

export const EVSE_EMS_NEC625_SHEET: CalcSheetTemplateRow = {
  id: EVSE_EMS_NEC625_SHEET_ID,
  label: "NEC 625 / 750 EVSE EMS branch, feeder & service headroom",
  discipline: "electrical",
  build: (_model, request) => evseEmsNec625SheetSpec(request),
  additionalReads: () => () => false,
};
