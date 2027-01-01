// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetStep,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { CLEANROOM_ISO14644_SHEET_ID } from "./cleanroom-iso14644-id";
import {
  cleanroomIso14644InputSchema,
  solveCleanroomIso14644,
  type CleanroomIso14644Input,
} from "./cleanroom-iso14644";

/**
 * Live calculation sheet block for `mech.cleanroom_iso14644` (ISO 14644-1 /
 * IEST-RP-CC012 / ASHRAE Applications Ch. 19 cleanroom ACH, HEPA/ULPA FFU
 * ceiling coverage, pressurization exfiltration, makeup air, and 100:1
 * particle recovery time), contributed to `CALC_SHEET_POINT`.
 *
 * Reads nothing from the model: its flat options carry room parameters and
 * optional provided values, validated and solved through the exact same schema
 * and solver as `CALC_POINT` so script and sheet outputs cannot diverge.
 */

export const CLEANROOM_ISO14644_SCALAR_KEYS = [
  "room_name",
  "basis",
  "iso_class",
  "floor_area_sf",
  "ceiling_height_ft",
  "target_ach",
  "process_exhaust_cfm",
  "occupants",
  "oa_per_person_cfm",
  "target_pressure_diff_inwc",
  "door_count",
  "door_perimeter_crack_ft",
  "door_crack_width_in",
  "filter_face_velocity_fpm",
  "ffu_module_area_sf",
  "provided_supply_cfm",
  "provided_ffu_count",
  "provided_makeup_air_cfm",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...CLEANROOM_ISO14644_SCALAR_KEYS,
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

function cleanText(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

/**
 * Build flat `CalcBlockSpec` options for `mech.cleanroom_iso14644`.
 */
export function cleanroomIso14644SheetOptions(
  inputs: CleanroomIso14644Input,
  mark?: string,
): Record<string, string | number> {
  return {
    iso_class: inputs.iso_class,
    floor_area_sf: inputs.floor_area_sf,
    ceiling_height_ft: inputs.ceiling_height_ft,
    ...(inputs.room_name !== undefined ? { room_name: inputs.room_name } : {}),
    ...(inputs.basis !== undefined ? { basis: inputs.basis } : {}),
    ...(inputs.target_ach !== undefined ? { target_ach: inputs.target_ach } : {}),
    ...(inputs.process_exhaust_cfm !== undefined ? { process_exhaust_cfm: inputs.process_exhaust_cfm } : {}),
    ...(inputs.occupants !== undefined ? { occupants: inputs.occupants } : {}),
    ...(inputs.oa_per_person_cfm !== undefined ? { oa_per_person_cfm: inputs.oa_per_person_cfm } : {}),
    ...(inputs.target_pressure_diff_inwc !== undefined
      ? { target_pressure_diff_inwc: inputs.target_pressure_diff_inwc }
      : {}),
    ...(inputs.door_count !== undefined ? { door_count: inputs.door_count } : {}),
    ...(inputs.door_perimeter_crack_ft !== undefined ? { door_perimeter_crack_ft: inputs.door_perimeter_crack_ft } : {}),
    ...(inputs.door_crack_width_in !== undefined ? { door_crack_width_in: inputs.door_crack_width_in } : {}),
    ...(inputs.filter_face_velocity_fpm !== undefined ? { filter_face_velocity_fpm: inputs.filter_face_velocity_fpm } : {}),
    ...(inputs.ffu_module_area_sf !== undefined ? { ffu_module_area_sf: inputs.ffu_module_area_sf } : {}),
    ...(inputs.provided_supply_cfm !== undefined ? { provided_supply_cfm: inputs.provided_supply_cfm } : {}),
    ...(inputs.provided_ffu_count !== undefined ? { provided_ffu_count: inputs.provided_ffu_count } : {}),
    ...(inputs.provided_makeup_air_cfm !== undefined ? { provided_makeup_air_cfm: inputs.provided_makeup_air_cfm } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
}

/**
 * Parse flat sheet options back into the `mech.cleanroom_iso14644` input shape.
 * Unknown options are refused, never silently dropped.
 */
export function cleanroomIso14644InputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The cleanroom ISO 14644 block doesn't take ${unknown.join(", ")}: give iso_class (5|6|7|8), floor_area_sf, ceiling_height_ft, and optional exhaust/pressurization/FFU parameters.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of CLEANROOM_ISO14644_SCALAR_KEYS) {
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

export function cleanroomIso14644SheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = cleanroomIso14644InputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = cleanroomIso14644InputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The cleanroom ISO 14644 block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const solved = solveCleanroomIso14644(parsed.data);
  const r = solved.detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : null;
  const titleSuffix = mark ?? r.roomName;

  const inputs: CalcSheetInput[] = [
    typed("floor_area", "Cleanroom floor area A_floor", "ft2", r.geometry.floorAreaSf, `ISO Class ${r.criteria.isoClass} (${r.criteria.flowRegime === "unidirectional" ? "unidirectional" : "non-unidirectional"}; max ${r.criteria.maxParticles05UmPerM3.toLocaleString("en-US")} particles/m3 >= 0.5 um)`, 1),
    typed("ceiling_h", "Ceiling height H", "ft", r.geometry.ceilingHeightFt, `Room volume V = ${fmt(r.geometry.roomVolumeCf, 0)} ft3`, 2),
    typed("design_ach", "Design target air change rate (ACH)", "1", r.airflow.designAch, `Class ${r.criteria.isoClass} design range ${r.criteria.minAch}-${r.criteria.maxAch} ACH; actual = ${fmt(r.airflow.actualAch, 1)} ACH`, 1),
    typed("supply_cfm", "Actual supply airflow Q_supply", "cfm", r.airflow.actualSupplyCfm, r.airflow.providedSupplyCfm !== null ? `Provided ${fmt(r.airflow.providedSupplyCfm, 0)} cfm vs required ${fmt(r.airflow.requiredSupplyCfm, 0)} cfm` : `Auto-sized to ${fmt(r.airflow.designAch, 1)} ACH`, 1),
    typed("dp_inwc", "Target cascade pressure differential", "in_wc", r.pressurization.targetPressureDiffInwc, `${fmt(r.pressurization.targetPressureDiffPa, 2)} Pa; ${r.pressurization.doorForceWarning ? "ADA DOOR FORCE WARNING (> 0.10 in. w.g.)" : r.pressurization.lowDifferentialWarning ? "LOW DIFFERENTIAL WARNING (< 0.02 in. w.g.)" : "Within 0.02-0.10 in. w.g. cascade band"}`, 3),
    typed("exfil_cfm", "Door-crack exfiltration Q_exfil", "cfm", r.pressurization.exfiltrationCfm, `A_crack = ${fmt(r.pressurization.crackAreaSf, 4)} ft2 (${r.pressurization.doorPerimeterSource}, gap ${fmt(r.pressurization.doorCrackWidthIn, 3)} in); C_d = ${r.pressurization.dischargeCoeffCd}`, 2),
    typed("mua_req_cfm", "Required outdoor makeup air Q_mua,req", "cfm", r.pressurization.requiredMakeupAirCfm, `Process exhaust ${fmt(r.pressurization.processExhaustCfm, 0)} + exfil ${fmt(r.pressurization.exfiltrationCfm, 1)} vs OA vent ${fmt(r.pressurization.ventilationOaCfm, 0)} cfm (${r.pressurization.occupants} occ x ${r.pressurization.oaPerPersonCfm} cfm)`, 2),
    typed("ffu_count", "Actual HEPA/ULPA FFU count", "ea", r.filtration.actualFfuCount, `${fmt(r.filtration.actualCeilingCoveragePct, 1)}% ceiling coverage (min ${r.criteria.minCeilingCoveragePct}%, min ${r.filtration.minFfuCount} FFUs @ ${fmt(r.filtration.ffuModuleAreaSf, 1)} ft2); face vel ${fmt(r.filtration.actualFaceVelocityFpm, 1)} fpm`, 0),
    typed("recovery_min", "Ideal 100:1 particle recovery time", "min", r.recovery.cleanUpTime100to1Min, r.recovery.withinBenchmark ? `<= ${r.recovery.benchmarkMin} min ISO 14644-3 benchmark` : `> ${r.recovery.benchmarkMin} min ISO 14644-3 benchmark`, 2),
  ];

  const steps: CalcSheetStep[] = [
    { key: "room_vol", label: "Room volume V = A_floor * H", formula: "{floor_area} * {ceiling_h}", unit: "ft3" },
    { key: "req_supply", label: "Required supply airflow Q_req = ACH * V / 60", formula: "{design_ach} * {room_vol} / 60", unit: "cfm" },
  ];

  const warnings = solved.issues.filter((i) => i.severity === "warning");

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: "ISO 14644-1 Airflow & HEPA/ULPA FFU Coverage Summary",
      headers: ["Parameter", "Required / Target", "Actual / Design", "Status"],
      rows: [
        ["ISO Class & Regime", `ISO Class ${r.criteria.isoClass} (${r.criteria.flowRegime === "unidirectional" ? "Unidirectional" : "Non-unidirectional"})`, r.criteria.recommendedFilterGrade, r.status.toUpperCase()],
        ["Air Change Rate (ACH)", `${r.criteria.minAch} min / ${fmt(r.airflow.designAch, 1)} design`, `${fmt(r.airflow.actualAch, 1)} ACH`, r.airflow.achPass ? "PASS" : "FAIL"],
        ["Supply Airflow", `${fmt(r.airflow.requiredSupplyCfm, 0)} cfm (min ${fmt(r.airflow.minRequiredSupplyCfm, 0)})`, `${fmt(r.airflow.actualSupplyCfm, 0)} cfm`, r.airflow.achPass ? "PASS" : "FAIL"],
        ["HEPA/ULPA FFU Count", `${r.filtration.minFfuCount} ea (${fmt(r.filtration.requiredFilterAreaSf, 1)} ft2)`, `${r.filtration.actualFfuCount} ea (${fmt(r.filtration.actualFilterAreaSf, 1)} ft2)`, r.filtration.coveragePass ? "PASS" : "FAIL"],
        ["Ceiling Coverage", `${r.criteria.minCeilingCoveragePct}%-${r.criteria.maxCeilingCoveragePct}%`, `${fmt(r.filtration.actualCeilingCoveragePct, 1)}%`, r.filtration.coveragePass ? "PASS" : "FAIL"],
        ["Filter Face Velocity", `${fmt(r.filtration.designFaceVelocityFpm, 1)} fpm design (50-110 fpm)`, `${fmt(r.filtration.actualFaceVelocityFpm, 1)} fpm`, r.filtration.actualFaceVelocityFpm >= 50 && r.filtration.actualFaceVelocityFpm <= 110 ? "OK" : "CHECK"],
        ["100:1 Particle Recovery", `<= ${r.recovery.benchmarkMin} min (ISO 14644-3)`, `${fmt(r.recovery.cleanUpTime100to1Min, 2)} min`, r.recovery.withinBenchmark ? "PASS" : "WARNING"],
      ],
    },
    {
      title: "Cascade Pressurization & Makeup Air Balance (ASHRAE Crack Method)",
      headers: ["Component", "Value", "Basis"],
      rows: [
        ["Cascade differential", `${fmt(r.pressurization.targetPressureDiffInwc, 3)} in. w.g. (${fmt(r.pressurization.targetPressureDiffPa, 2)} Pa)`, r.pressurization.doorForceWarning ? "Exceeds 0.10 in. w.g. (~25 Pa) ADA door force advisory" : r.pressurization.lowDifferentialWarning ? "Below 0.02 in. w.g. (~5 Pa) ISO 14644-4 cascade minimum" : "Within 0.02-0.10 in. w.g. (5-25 Pa) cascade range"],
        ["Door crack area", `${fmt(r.pressurization.crackAreaSf, 4)} ft2`, `${fmt(r.pressurization.doorPerimeterCrackFt, 1)} ft (${r.pressurization.doorPerimeterSource}) x ${fmt(r.pressurization.doorCrackWidthIn, 3)} in gap`],
        ["Crack exfiltration", `${fmt(r.pressurization.exfiltrationCfm, 2)} cfm`, `Q = 4005 x 0.65 x A_crack x sqrt(dP) (coeff 2603.25 ~ 2610)`],
        ["Process exhaust", `${fmt(r.pressurization.processExhaustCfm, 1)} cfm`, "Dedicated process / hood / BSC exhaust"],
        ["Occupant ventilation OA", `${fmt(r.pressurization.ventilationOaCfm, 1)} cfm`, `${r.pressurization.occupants} occupant(s) x ${fmt(r.pressurization.oaPerPersonCfm, 1)} cfm/person`],
        ["Makeup air (MUA)", `${fmt(r.pressurization.actualMakeupAirCfm, 1)} cfm (req ${fmt(r.pressurization.requiredMakeupAirCfm, 1)} cfm)`, `${r.pressurization.makeupAirPass ? "PASS" : "FAIL"} - governed by ${r.pressurization.makeupAirGoverningBasis === "exhaust_plus_exfiltration" ? "exhaust + exfiltration" : "occupant ventilation"}`],
        ["Recirculation return", `${fmt(r.pressurization.recirculationCfm, 1)} cfm (${fmt(r.pressurization.recirculationRatio * 100, 1)}%)`, `Outdoor air fraction ${fmt(r.pressurization.outdoorAirFraction * 100, 1)}% of supply`],
      ],
    },
    ...(warnings.length > 0
      ? [
          {
            title: "Engineering Advisories",
            headers: ["Severity", "Advisory"],
            rows: warnings.map((w) => [w.severity.toUpperCase(), cleanText(w.message)]),
          },
        ]
      : []),
  ];

  return {
    template: CLEANROOM_ISO14644_SHEET_ID,
    title: cleanText(`Cleanroom ACH, HEPA FFU & Pressurization (ISO 14644-1)${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "ISO 14644-1", edition: "2015", note: `Table 1 particle concentration limit for ISO Class ${r.criteria.isoClass} (<= ${r.criteria.maxParticles05UmPerM3.toLocaleString("en-US")} particles/m3 at 0.5 um)` },
      { section: "IEST-RP-CC012.3 / ASHRAE Applications", edition: "Ch. 19", note: "Cleanroom air change rates (ACH), HEPA/ULPA FFU ceiling coverage, and positive cascade pressurization" },
      { section: "ASHRAE Fundamentals", edition: "Ch. 16", note: "Sharp-edged door-crack orifice exfiltration Q = 4005 * C_d * A * sqrt(dP) with C_d = 0.65 (2603.25 ~ 2610)" },
      { section: "ISO 14644-3 / ISO 14644-4", edition: "2019 / 2022", note: "Ideal mixed-flow 100:1 particle recovery time (<= 20 min benchmark) and 5-25 Pa cascade differential guidance" },
    ],
    result: { key: "supply_cfm", label: `Actual cleanroom supply airflow (${r.status.toUpperCase()})` },
  };
}

export const CLEANROOM_ISO14644_SHEET: CalcSheetTemplateRow = {
  id: CLEANROOM_ISO14644_SHEET_ID,
  label: "Cleanroom ACH, HEPA FFU & Pressurization (ISO 14644-1)",
  discipline: "mechanical",
  build: (model, request) => cleanroomIso14644SheetSpec(request, model),
  // Every input is stored on the block: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
