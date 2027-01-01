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
  WATER_HEATER_SIZING_CALC_ID,
  runWaterHeaterSizing,
  waterHeaterSizingInputSchema,
  type WaterHeaterSizingInput,
} from "../calc/plumbing/water-heater-sizing";

/**
 * `plumbing.water_heater_sizing` as a live calculation block on a sheet (#822).
 * Stores all sizing parameters as flat block options (chunking `fixtures_json`
 * and `demand_profile_json` via kernel `optionPieces` when longer than
 * `CALC_OPTION_LENGTH`). Validates and solves through the exact same Zod schema
 * and solver as `CALC_POINT`, so script and sheet outputs can never diverge.
 */

export const WATER_HEATER_SIZING_SHEET_ID = WATER_HEATER_SIZING_CALC_ID;

const SCALAR_KEYS = [
  "building_type",
  "peak_demand_gph",
  "duration_hours",
  "demand_factor",
  "storage_factor",
  "usable_storage_fraction",
  "storage_tank_gal",
  "heater_recovery_gph",
  "cold_water_temp_f",
  "storage_temp_f",
  "delivery_temp_f",
  "recirculation_loss_btuh",
  "standby_loss_btuh",
  "standby_loss_pct",
  "fuel_type",
  "efficiency",
  "cop",
  "gas_heating_value_btu_per_cf",
  "voltage_v",
  "phase",
  "power_factor",
  "redundancy",
  "active_units",
] as const;

const PROPOSED_KEYS = [
  "proposed_storage_gal",
  "proposed_recovery_gph",
  "proposed_input_mbh",
  "proposed_input_kw",
] as const;

const KNOWN = new Set<string>([
  ...SCALAR_KEYS,
  ...PROPOSED_KEYS,
  "fixtures_json",
  "demand_profile_json",
  "mark",
  "useBuiltinFallback",
]);

/** Sanitize user-provided strings so pipe-delimited calc sheet rows cannot be corrupted. */
export function sanitizeSheetText(raw: string): string {
  return raw
    .replace(/\|/g, "/")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/≥/g, ">=")
    .replace(/≤/g, "<=")
    .replace(/§/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

const fmt = (v: number, places = 2): string =>
  round(v, places).toLocaleString("en-US", { maximumFractionDigits: places });

const typed = (
  key: string,
  label: string,
  unit: string,
  value: number,
  basis: string,
  maximumFractionDigits = 3,
): CalcSheetInput => ({
  key,
  label: sanitizeSheetText(label),
  unit,
  bind: { from: "typed", value },
  basis: sanitizeSheetText(basis),
  maximumFractionDigits,
});

/** Build flat `CalcBlockSpec` options for `plumbing.water_heater_sizing`, chunking JSON arrays as needed. */
export function waterHeaterSizingSheetOptions(
  inputs: WaterHeaterSizingInput,
  mark?: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const k of SCALAR_KEYS) {
    const v = inputs[k];
    if (v !== undefined) out[k] = v;
  }
  if (inputs.fixtures !== undefined) {
    const encoded = JSON.stringify(inputs.fixtures);
    if (encoded.length <= CALC_OPTION_LENGTH) out.fixtures_json = encoded;
    else Object.assign(out, optionPieces("fixtures_json_", encoded));
  }
  if (inputs.demand_profile !== undefined) {
    const encoded = JSON.stringify(inputs.demand_profile);
    if (encoded.length <= CALC_OPTION_LENGTH) out.demand_profile_json = encoded;
    else Object.assign(out, optionPieces("demand_profile_json_", encoded));
  }
  if (inputs.proposed !== undefined) {
    if (inputs.proposed.storage_gal !== undefined) out.proposed_storage_gal = inputs.proposed.storage_gal;
    if (inputs.proposed.recovery_gph !== undefined) out.proposed_recovery_gph = inputs.proposed.recovery_gph;
    if (inputs.proposed.input_mbh !== undefined) out.proposed_input_mbh = inputs.proposed.input_mbh;
    if (inputs.proposed.input_kw !== undefined) out.proposed_input_kw = inputs.proposed.input_kw;
  }
  if (mark !== undefined) out.mark = mark;
  return out;
}

/** Parse flat sheet options back into the calc's raw input shape. Refuses unknown or conflicting keys. */
export function waterHeaterSizingInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN.has(k) && !/^fixtures_json_\d+$/.test(k) && !/^demand_profile_json_\d+$/.test(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The water heater sizing block doesn't take ${unknown.join(", ")}.`,
    };
  }

  const readJsonField = (singleKey: string, prefix: string): { readonly value: unknown } | { readonly refused: string } | null => {
    const pieces = readOptionPieces(opts, prefix);
    if (pieces !== null && typeof pieces === "object" && "refused" in pieces) return pieces;
    if (pieces !== null && opts[singleKey] !== undefined) {
      return { refused: `Provide either ${singleKey} or its numbered pieces, not both.` };
    }
    const raw = pieces ?? (typeof opts[singleKey] === "string" ? opts[singleKey] : null);
    if (raw === null) return null;
    try {
      return { value: JSON.parse(raw) };
    } catch {
      return { refused: `The water heater sizing block's ${singleKey} is not valid JSON.` };
    }
  };

  const fixturesRead = readJsonField("fixtures_json", "fixtures_json_");
  if (fixturesRead && "refused" in fixturesRead) return fixturesRead;
  const profileRead = readJsonField("demand_profile_json", "demand_profile_json_");
  if (profileRead && "refused" in profileRead) return profileRead;

  const inputs: Record<string, unknown> = {};
  for (const k of SCALAR_KEYS) {
    if (opts[k] !== undefined) inputs[k] = opts[k];
  }
  if (fixturesRead) inputs.fixtures = fixturesRead.value;
  if (profileRead) inputs.demand_profile = profileRead.value;

  const proposed: Record<string, unknown> = {};
  if (opts.proposed_storage_gal !== undefined) proposed.storage_gal = opts.proposed_storage_gal;
  if (opts.proposed_recovery_gph !== undefined) proposed.recovery_gph = opts.proposed_recovery_gph;
  if (opts.proposed_input_mbh !== undefined) proposed.input_mbh = opts.proposed_input_mbh;
  if (opts.proposed_input_kw !== undefined) proposed.input_kw = opts.proposed_input_kw;
  if (Object.keys(proposed).length > 0) inputs.proposed = proposed;

  return { inputs };
}

export function waterHeaterSizingSheetSpec(request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const read = waterHeaterSizingInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = waterHeaterSizingInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The water heater sizing block's options aren't complete: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check them"}`,
    };
  }

  const out = runWaterHeaterSizing(parsed.data);
  const r = out.detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? sanitizeSheetText(request.options.mark) : null;

  const inputs: CalcSheetInput[] = [
    typed("gross_gph", "Gross hot-water demand", "gph", round(r.grossDemandGph, 2), r.buildingLabel ? `${r.buildingLabel} (ASHRAE Ch. 50 Table 7)` : "Direct schedule", 2),
    typed("df", "Demand factor (DF)", "1", round(r.demandFactor, 4), r.demandFactorSource, 4),
    typed("t_cold", "Cold-water inlet temperature", "degF", round(r.coldWaterTempF, 1), "Design cold inlet", 1),
    typed("t_stor", "Storage / supply temperature", "degF", round(r.storageTempF, 1), r.deliveryTempF !== null ? `Tempered to ${fmt(r.deliveryTempF, 1)} degF (f_hot = ${fmt(r.hotWaterFraction, 4)})` : "Direct at storage temperature", 1),
    typed("u_stor", "Usable storage fraction", "1", round(r.usableStorageFraction, 3), "ASHRAE Ch. 50 / ASPE Vol. 2 tank stratification factor", 3),
    typed("req_storage", "Required nominal storage tank", "gal", round(r.requiredStorageGal, 4), r.storageFactor !== null ? `SF = ${fmt(r.storageFactor, 2)} (${r.storageFactorSource ?? ""})` : `Sizing mode: ${r.sizingMode}`, 2),
    typed("req_recovery", "Required heater recovery", "gph", round(r.requiredRecoveryGph, 4), `Mode: ${r.sizingMode}; window: ${r.governingWindowLabel}`, 2),
    ...(r.recirculationLossBtuh > 0 ? [typed("recirc_loss", "Recirculation piping heat loss", "Btu/h", round(r.recirculationLossBtuh, 0), "Added to heater thermal output", 0)] : []),
    ...(r.standbyLossBtuh > 0 ? [typed("standby_loss", "Tank standby heat loss", "Btu/h", round(r.standbyLossBtuh, 0), r.standbyLossPct !== null ? `${fmt(r.standbyLossPct, 1)}% of recovery output` : "Explicit standby loss", 0)] : []),
    typed("eff_cop", r.isHeatPumpCop ? "Heat pump COP" : "Thermal efficiency / effectiveness", "1", round(r.efficiencyOrCop, 3), r.factorSource, 3),
  ];

  const steps: CalcSheetStep[] = [
    { key: "delta_t", label: "Temperature rise (T_stor - T_cold)", formula: "{t_stor} - {t_cold}", unit: "degF" },
    { key: "usable_gal", label: "Net usable tank storage", formula: "{req_storage} * {u_stor}", unit: "gal" },
    { key: "fhr_gal", label: "Sized first-hour delivery (FHR)", formula: "{usable_gal} + {req_recovery}", unit: "gal" },
    { key: "rec_btuh", label: "Recovery output (8.33 x GPH x dT)", formula: "8.33 * {req_recovery} * {delta_t}", unit: "Btu/h" },
    {
      key: "total_out_btuh",
      label: "Total heater thermal output",
      formula: [
        "{rec_btuh}",
        ...(r.recirculationLossBtuh > 0 ? ["{recirc_loss}"] : []),
        ...(r.standbyLossBtuh > 0 ? ["{standby_loss}"] : []),
      ].join(" + "),
      unit: "Btu/h",
    },
    { key: "total_in_mbh", label: "Total heater input (MBH)", formula: "{total_out_btuh} / {eff_cop} / 1000", unit: "MBH" },
    { key: "total_in_kw", label: "Total heater input (kW)", formula: "{total_out_btuh} / {eff_cop} / 3412.14", unit: "kW" },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [];

  if (r.fixtures.length > 0) {
    sections.push({
      title: sanitizeSheetText(`Fixture demand schedule (${r.buildingLabel ?? ""})`),
      headers: ["Fixture", "Qty", "GPH ea", "Total GPH", "Basis"],
      rows: [
        ...r.fixtures.map((f) => [
          sanitizeSheetText(f.label),
          String(f.quantity),
          fmt(f.gphEach, 1),
          fmt(f.gphTotal, 1),
          f.source === "user_override" ? "Override" : "ASHRAE Table 7",
        ]),
        ["Total gross / probable max", "", `DF ${fmt(r.demandFactor, 2)}`, `${fmt(r.grossDemandGph, 1)} / ${fmt(r.probableMaxDemandGph, 1)}`, r.deliveryTempF !== null ? `Diluted: ${fmt(r.storageDemandGph, 1)} GPH` : "At storage temp"],
      ],
    });
  } else if (r.demandProfile.length > 0) {
    sections.push({
      title: "Multi-hour demand schedule",
      headers: ["Interval", "Duration (h)", "Raw GPH", "Storage GPH", "Volume (gal)"],
      rows: r.demandProfile.map((p) => [
        sanitizeSheetText(p.label),
        fmt(p.durationHours, 2),
        fmt(p.rawDemandGph, 1),
        fmt(p.storageDemandGph, 1),
        fmt(p.storageVolumeGal, 1),
      ]),
    });
  }

  const equipRows: string[][] = [
    ["Equipment type", sanitizeSheetText(r.fuelLabel)],
    ["Total output", `${fmt(r.totalOutputMbh, 2)} MBH (${fmt(r.totalOutputKw, 2)} kW)`],
    ["Total input", `${fmt(r.totalInputMbh, 2)} MBH (${fmt(r.totalInputKw, 2)} kW)`],
    ...(r.gasInputCfh !== null ? [["Natural gas demand", `${fmt(r.gasInputCfh, 1)} CFH at ${r.gasHeatingValueBtuPerCf} BTU/ft3`]] : []),
    ...(r.electricAmps !== null && r.voltageV !== null && r.phase !== null ? [["Electric current", `${fmt(r.electricAmps, 1)} A at ${r.voltageV} V ${r.phase}-ph (PF ${r.powerFactor})`]] : []),
    [
      `Redundancy (${r.redundancy.arrangement})`,
      `${r.redundancy.totalUnits} unit(s) x ${fmt(r.redundancy.perUnitInputMbh, 2)} MBH / ${fmt(r.redundancy.perUnitInputKw, 2)} kW (${fmt(r.redundancy.perUnitRecoveryGph, 1)} GPH ea; firm ${fmt(r.redundancy.firmCapacityPct, 0)}%)`,
    ],
  ];
  sections.push({
    title: "Heater thermal duty & redundancy",
    headers: ["Parameter", "Sized value"],
    rows: equipRows,
  });

  if (r.proposedCheck) {
    const p = r.proposedCheck;
    const checkRows: string[][] = [];
    if (p.proposedFirstHourGal !== null) {
      checkRows.push([
        "First-hour delivery",
        `${fmt(p.proposedFirstHourGal, 1)} gal`,
        `${fmt(r.storageDemandGph, 1)} gal`,
        p.firstHourUtilization !== null ? fmt(p.firstHourUtilization, 3) : "—",
        p.firstHourPass ? "PASS" : "FAIL",
      ]);
    }
    if (p.proposedRecoveryGph !== null) {
      checkRows.push([
        p.proposedRecoveryDerivedFromInput ? "Recovery (from input)" : "Recovery rate",
        `${fmt(p.proposedRecoveryGph, 1)} GPH`,
        `${fmt(r.requiredRecoveryGph, 1)} GPH`,
        p.recoveryUtilization !== null ? fmt(p.recoveryUtilization, 3) : "—",
        p.recoveryPass ? "PASS" : "FAIL",
      ]);
    }
    if (p.proposedStorageGal !== null) {
      checkRows.push([
        "Storage tank volume",
        `${fmt(p.proposedStorageGal, 1)} gal`,
        `${fmt(r.requiredStorageGal, 1)} gal`,
        p.storageUtilization !== null ? fmt(p.storageUtilization, 3) : "—",
        p.storagePass ? "PASS" : "FAIL",
      ]);
    }
    if (p.proposedInputMbh !== null) {
      checkRows.push([
        "Heater input",
        `${fmt(p.proposedInputMbh, 2)} MBH`,
        `${fmt(r.totalInputMbh, 2)} MBH`,
        p.inputUtilization !== null ? fmt(p.inputUtilization, 3) : "—",
        p.inputPass ? "PASS" : "FAIL",
      ]);
    }
    sections.push({
      title: `Proposed equipment check (${p.pass ? "PASS" : "FAIL"})`,
      headers: ["Check", "Proposed", "Required", "Util", "Status"],
      rows: checkRows,
    });
  }

  const warningNotes = out.issues
    .filter((i) => i.severity === "warning" || i.severity === "error")
    .map((i) => ({ section: i.severity === "error" ? "FAIL" : "Safety / Advisory", note: sanitizeSheetText(i.message) }));

  return {
    template: WATER_HEATER_SIZING_SHEET_ID,
    title: sanitizeSheetText(`DHW water heater & storage sizing${mark ? ` - ${mark}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "ASHRAE Applications Ch. 50", note: "Table 7 fixture hot-water demand, Demand Factor (DF), Storage Capacity Factor (SF), and thermal energy balance Q = 8.33 x GPH x dT" },
      { section: "ASPE PEDH Vol. 2", note: `Domestic Water Heating Systems; usable tank storage fraction = ${fmt(r.usableStorageFraction, 2)}; first-hour delivery = usable storage + recovery` },
      ...warningNotes,
      { section: "Status", note: r.pass === true ? "PASS (proposed equipment satisfies peak delivery and capacity)" : r.pass === false ? "FAIL (proposed equipment is undersized; see check table)" : "SIZING ONLY (no proposed equipment checked)" },
    ],
    result: { key: "total_in_mbh", label: "Total required heater input (MBH)" },
  };
}

export const WATER_HEATER_SIZING_TEMPLATE: CalcSheetTemplateRow = {
  id: WATER_HEATER_SIZING_SHEET_ID,
  label: "Water heater & storage sizing",
  discipline: "plumbing",
  build: (_model, request) => waterHeaterSizingSheetSpec(request),
  // Every input is stored on the block: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
