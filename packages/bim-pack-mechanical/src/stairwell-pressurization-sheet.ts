// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import type {
  CalcSheetBuildRequest,
  CalcSheetInput,
  CalcSheetSpec,
  CalcSheetStep,
  CalcSheetTemplateRow,
} from "@permitzip/bim-kernel/calc-sheets";
import { STAIRWELL_PRESSURIZATION_SHEET_ID } from "./stairwell-pressurization-id";
import {
  solveStairwellPressurization,
  stairwellPressurizationInputSchema,
  type StairwellFloorProfileRow,
  type StairwellPressurizationInput,
} from "./stairwell-pressurization";

/**
 * Live calculation sheet block for `mech.stairwell_pressurization_nfpa92`
 * (NFPA 92-2024 / IBC 2021 §909.20 / ASHRAE Handbook of Smoke Control
 * Engineering), contributed to `CALC_SHEET_POINT`.
 *
 * Reads nothing from the model: its flat options carry all stairwell geometry,
 * climate, door hardware, leakage, and fan inputs. Validates and solves through
 * the exact same Zod schema and pure solver as `CALC_POINT` so script runs and
 * sheet blocks cannot diverge.
 */

export const STAIRWELL_PRESSURIZATION_SCALAR_KEYS = [
  "stair_name",
  "basis",
  "stories",
  "floor_to_floor_ft",
  "pressure_basis",
  "sprinklered",
  "stair_doors_per_floor",
  "door_width_in",
  "door_height_in",
  "door_closer_force_lbf",
  "door_handle_setback_in",
  "crack_gap_in",
  "wall_leakage_class",
  "wall_leakage_ratio",
  "stair_wall_perimeter_ft",
  "open_doors_count",
  "outdoor_temp_f",
  "indoor_temp_f",
  "target_min_dp_inwc",
  "max_door_force_lbf",
  "provided_supply_cfm",
  "multiple_injection",
  "open_door_velocity_min_fpm",
  "safety_factor_pct",
] as const;

const KNOWN_OPTIONS = new Set<string>([
  ...STAIRWELL_PRESSURIZATION_SCALAR_KEYS,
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
 * Build flat `CalcBlockSpec` options for `mech.stairwell_pressurization_nfpa92`.
 */
export function stairwellPressurizationSheetOptions(
  inputs: StairwellPressurizationInput,
  mark?: string,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {
    stories: inputs.stories,
    ...(inputs.stair_name !== undefined ? { stair_name: inputs.stair_name } : {}),
    ...(inputs.basis !== undefined ? { basis: inputs.basis } : {}),
    ...(inputs.floor_to_floor_ft !== undefined ? { floor_to_floor_ft: inputs.floor_to_floor_ft } : {}),
    ...(inputs.pressure_basis !== undefined ? { pressure_basis: inputs.pressure_basis } : {}),
    ...(inputs.sprinklered !== undefined ? { sprinklered: inputs.sprinklered } : {}),
    ...(inputs.stair_doors_per_floor !== undefined ? { stair_doors_per_floor: inputs.stair_doors_per_floor } : {}),
    ...(inputs.door_width_in !== undefined ? { door_width_in: inputs.door_width_in } : {}),
    ...(inputs.door_height_in !== undefined ? { door_height_in: inputs.door_height_in } : {}),
    ...(inputs.door_closer_force_lbf !== undefined ? { door_closer_force_lbf: inputs.door_closer_force_lbf } : {}),
    ...(inputs.door_handle_setback_in !== undefined ? { door_handle_setback_in: inputs.door_handle_setback_in } : {}),
    ...(inputs.crack_gap_in !== undefined ? { crack_gap_in: inputs.crack_gap_in } : {}),
    ...(inputs.wall_leakage_class !== undefined ? { wall_leakage_class: inputs.wall_leakage_class } : {}),
    ...(inputs.wall_leakage_ratio !== undefined ? { wall_leakage_ratio: inputs.wall_leakage_ratio } : {}),
    ...(inputs.stair_wall_perimeter_ft !== undefined ? { stair_wall_perimeter_ft: inputs.stair_wall_perimeter_ft } : {}),
    ...(inputs.open_doors_count !== undefined ? { open_doors_count: inputs.open_doors_count } : {}),
    ...(inputs.outdoor_temp_f !== undefined ? { outdoor_temp_f: inputs.outdoor_temp_f } : {}),
    ...(inputs.indoor_temp_f !== undefined ? { indoor_temp_f: inputs.indoor_temp_f } : {}),
    ...(inputs.target_min_dp_inwc !== undefined ? { target_min_dp_inwc: inputs.target_min_dp_inwc } : {}),
    ...(inputs.max_door_force_lbf !== undefined ? { max_door_force_lbf: inputs.max_door_force_lbf } : {}),
    ...(inputs.provided_supply_cfm !== undefined ? { provided_supply_cfm: inputs.provided_supply_cfm } : {}),
    ...(inputs.multiple_injection !== undefined ? { multiple_injection: inputs.multiple_injection } : {}),
    ...(inputs.open_door_velocity_min_fpm !== undefined ? { open_door_velocity_min_fpm: inputs.open_door_velocity_min_fpm } : {}),
    ...(inputs.safety_factor_pct !== undefined ? { safety_factor_pct: inputs.safety_factor_pct } : {}),
    ...(mark !== undefined ? { mark } : {}),
  };
  return out;
}

/**
 * Parse flat sheet options back into the `mech.stairwell_pressurization_nfpa92`
 * input shape. Unknown options are refused, never silently dropped.
 */
export function stairwellPressurizationInputsFromOptions(
  options: Readonly<Record<string, unknown>> | undefined,
): { readonly inputs: Record<string, unknown> } | { readonly refused: string } {
  const opts = options ?? {};
  const unknown = Object.keys(opts)
    .filter((k) => !KNOWN_OPTIONS.has(k))
    .sort();
  if (unknown.length > 0) {
    return {
      refused: `The stairwell pressurization block doesn't take ${unknown.join(", ")}: give stories and optional NFPA 92 geometry, climate, door, leakage, and fan options.`,
    };
  }
  const inputs: Record<string, unknown> = {};
  for (const key of STAIRWELL_PRESSURIZATION_SCALAR_KEYS) {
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
  maximumFractionDigits = 3,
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

/** Keep tall-building floor tables compact on sheet paper (at most 10 sampled floors). */
function displayFloors(floors: readonly StairwellFloorProfileRow[]): readonly StairwellFloorProfileRow[] {
  if (floors.length <= 10) return floors;
  const keep = new Set<number>([0, floors.length - 1]);
  let peakIdx = 0;
  for (let i = 1; i < floors.length; i++) {
    if ((floors[i]?.dpInWc ?? 0) > (floors[peakIdx]?.dpInWc ?? 0)) peakIdx = i;
  }
  keep.add(peakIdx);
  const step = Math.max(1, Math.ceil((floors.length - 1) / 8));
  for (let i = step; i < floors.length - 1; i += step) keep.add(i);
  return [...keep]
    .sort((a, b) => a - b)
    .flatMap((idx) => {
      const row = floors[idx];
      return row ? [row] : [];
    });
}

export function stairwellPressurizationSheetSpec(
  request: CalcSheetBuildRequest,
  _model?: ModelState,
): CalcSheetSpec | { readonly refused: string } {
  const read = stairwellPressurizationInputsFromOptions(request.options);
  if ("refused" in read) return read;
  const parsed = stairwellPressurizationInputSchema.safeParse(read.inputs);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      refused: `The stairwell pressurization block's options aren't valid: ${first ? `${first.path.join(".") || "options"}: ${first.message}` : "check inputs"}`,
    };
  }

  const r = solveStairwellPressurization(parsed.data).detail;
  const mark = typeof request.options?.mark === "string" && request.options.mark.trim() ? request.options.mark.trim() : null;
  const titleSuffix = mark ?? r.stairName;
  const shownFloors = displayFloors(r.floors);

  const inputs: CalcSheetInput[] = [
    typed("stories", "Stories served", "ea", r.geometry.stories, `${fmt(r.geometry.floorToFloorFt, 1)} ft floor-to-floor, ${r.geometry.sprinklered ? "sprinklered" : "unsprinklered"}, ${r.pressures.multipleInjection ? `multi-injection (${r.pressures.injectionZones} zones)` : "single-point injection"}`, 0),
    typed("floor_to_floor_ft", "Floor-to-floor height", "ft", r.geometry.floorToFloorFt, `Total shaft height H = ${fmt(r.geometry.shaftHeightFt, 1)} ft; wall perimeter ${fmt(r.geometry.stairWallPerimeterFt, 1)} ft (${r.geometry.wallLeakageClass}, ratio ${r.geometry.wallLeakageRatio})`, 2),
    typed("door_width_in", "Door leaf width W_d", "in", r.geometry.doorWidthIn, `Door ${fmt(r.geometry.doorWidthIn, 1)} x ${fmt(r.geometry.doorHeightIn, 1)} in (A_d = ${fmt(r.geometry.doorAreaSf, 2)} ft2), ${r.geometry.stairDoorsPerFloor} door(s)/flr, crack ${fmt(r.geometry.crackGapIn, 3)} in`, 1),
    typed("door_height_in", "Door leaf height H_d", "in", r.geometry.doorHeightIn, `Handle setback ${fmt(r.geometry.doorHandleSetbackIn, 1)} in; ${r.geometry.openDoorsCount} open door(s) at >= ${fmt(r.airflow.openDoorVelocityMinFpm, 0)} fpm`, 1),
    typed("door_closer_force_lbf", "Door closer force F_dc", "lbf", r.geometry.doorCloserForceLbf, `Max door opening force F_max = ${fmt(r.doorForce.maxDoorForceLbf, 1)} lbf (IBC 1010.1.3 / NFPA 92 4.4.2.2)`, 1),
    typed("door_handle_setback_in", "Door handle setback d_handle", "in", r.geometry.doorHandleSetbackIn, "Distance from handle/pull bar to latch edge", 2),
    typed("max_door_force_lbf", "Max allowable door force F_max", "lbf", r.doorForce.maxDoorForceLbf, "IBC 1010.1.3 / NFPA 92 Eq. 4.4.2.2 opening force limit", 1),
    typed("peak_dp", "Effective peak shaft pressure difference", "in_wc", r.pressures.peakDpInWc, `Min ${fmt(r.pressures.minDesignDpInWc, 3)} in. w.g., stack ${r.pressures.stackDpInWc >= 0 ? "+" : ""}${fmt(r.pressures.stackDpInWc, 4)} in. w.g. (${fmt(r.climate.outdoorTempF, 0)} F out / ${fmt(r.climate.indoorTempF, 0)} F in)`, 4),
    typed("closed_leakage_cfm", "Integrated closed-door & wall leakage", "cfm", r.airflow.closedDoorLeakageCfm, `Orifice Q = 2610 * A * sqrt(dP), A_floor = ${fmt(r.geometry.totalClosedLeakageAreaPerFloorSf, 4)} ft2/flr`, 1),
    typed("open_door_cfm", "Open-door smoke-control airflow", "cfm", r.airflow.openDoorAirflowCfm, `${r.geometry.openDoorsCount} open door(s) x ${fmt(r.geometry.doorAreaSf, 2)} ft2 x ${fmt(r.airflow.openDoorVelocityMinFpm, 0)} fpm`, 1),
    typed("safety_factor_pct", "ASHRAE duct-leakage safety factor", "%", r.airflow.safetyFactorPct, "ASHRAE Handbook of Smoke Control Engineering design tolerance", 1),
  ];

  const steps: CalcSheetStep[] = [
    { key: "shaft_height", label: "Total shaft height H = stories * floor_to_floor", formula: "{stories} * {floor_to_floor_ft}", unit: "ft" },
    { key: "door_area", label: "Single door area A_d = (W_d / 12) * (H_d / 12)", formula: "({door_width_in} / 12) * ({door_height_in} / 12)", unit: "ft2" },
    { key: "max_dp_door", label: "NFPA 92 Eq. 4.4.2.2 door-force max dP", formula: "2 * ({max_door_force_lbf} - {door_closer_force_lbf}) * (({door_width_in} - {door_handle_setback_in}) / 12) / (5.20 * ({door_width_in} / 12) * {door_area})", unit: "in_wc" },
    { key: "actual_force", label: "Peak door opening force F_peak at peak dP", formula: "{door_closer_force_lbf} + (5.20 * ({door_width_in} / 12) * {door_area} * {peak_dp}) / (2 * (({door_width_in} - {door_handle_setback_in}) / 12))", unit: "lbf" },
    { key: "required_supply", label: "Required pressurization fan supply airflow", formula: "({closed_leakage_cfm} + {open_door_cfm}) * (1 + {safety_factor_pct} / 100)", unit: "cfm" },
  ];

  const sections: NonNullable<CalcSheetSpec["sections"]>[number][] = [
    {
      title: r.geometry.pressureBasis === "ibc_stair" ? "IBC 909.20.5 Stair Pressure and Airflow" : "NFPA 92 Barrier Pressure and Airflow",
      headers: ["Criterion", "Design / Actual", "Limit / Requirement", "Status"],
      rows: [
        ["Design comparison", r.airflow.supplyAutoSized ? "Fan auto-sized" : "Supplied fan", r.geometry.pressureBasis === "ibc_stair" ? "IBC stair, 0.10-0.35 in. w.g." : "Barrier only. Check ceiling height and stair criteria.", r.status.toUpperCase()],
        ["Pressure window (min / max)", `${fmt(r.pressures.minDesignDpInWc, 3)} to ${fmt(r.pressures.maxAllowableDpInWc, 4)} in. w.g.`, `Code min ${fmt(r.pressures.codeMinDpInWc, 2)} in. w.g. (${r.geometry.sprinklered ? "sprinklered" : "unsprinklered"})`, r.pressures.pressureWindowValid ? "PASS" : "FAIL"],
        ["Stack effect & peak shaft dP", `Stack ${r.pressures.stackDpInWc >= 0 ? "+" : ""}${fmt(r.pressures.stackDpInWc, 4)}, peak ${fmt(r.pressures.peakDpInWc, 4)} in. w.g.`, `<= ${fmt(r.pressures.maxAllowableDpInWc, 4)} in. w.g. (${r.pressures.multipleInjection ? `${r.pressures.injectionZones} zones` : "single injection"})`, r.doorForce.doorForceOk ? "PASS" : "FAIL"],
        ["Peak door opening force", `${fmt(r.doorForce.actualDoorForceLbf, 2)} lbf`, `<= ${fmt(r.doorForce.maxDoorForceLbf, 1)} lbf (IBC 1010.1.3)`, r.doorForce.doorForceOk ? "PASS" : "FAIL"],
        ["Fan supply airflow", `${fmt(r.airflow.providedSupplyCfm, 0)} CFM (${r.airflow.supplyAutoSized ? "auto-sized" : "provided"})`, `>= ${fmt(r.airflow.requiredSupplyCfm, 0)} CFM required`, r.airflow.supplyAutoSized ? "SIZED" : r.airflow.supplyAdequate ? "PASS" : "FAIL"],
        ["Open-door air velocity", r.airflow.openDoorVelocityFpm !== null ? `${fmt(r.airflow.openDoorVelocityFpm, 1)} fpm` : "N/A (0 open doors)", r.geometry.openDoorsCount > 0 ? `>= ${fmt(r.airflow.openDoorVelocityMinFpm, 0)} fpm (${r.geometry.openDoorsCount} open)` : "Closed-door mode", r.airflow.openDoorVelocityOk ? "PASS" : "FAIL"],
        ["Overpressurization relief", r.relief.reliefDamperOrMultiInjectionRequired ? `${fmt(r.relief.reliefDamperAreaSf, 2)} ft2 (${fmt(r.relief.reliefDamperAirflowCfm, 0)} CFM)` : "0 ft2 (peak dP within limit)", r.relief.multiInjectionAdvisory ? "ADVISORY: > 100 ft or > 8 stories (use multi-injection)" : "Within single/staged envelope", r.relief.reliefDamperOrMultiInjectionRequired ? "REQUIRED" : "OK"],
      ],
    },
    {
      title: shownFloors.length < r.floors.length
        ? `Stairwell Floor Pressure & Leakage Profile (${shownFloors.length} sampled of ${r.floors.length} floors)`
        : `Stairwell Floor Pressure & Leakage Profile (${r.floors.length} floors)`,
      headers: ["Floor", "Elev (ft)", "Zone", "dP (in. w.g.)", "Door Force (lbf)", "Closed Leakage (CFM)", "Check"],
      rows: shownFloors.map((f) => [
        `Flr ${f.floor}`,
        fmt(f.elevationFt, 0),
        String(f.injectionZone),
        fmt(f.dpInWc, 4),
        fmt(f.doorOpeningForceLbf, 2),
        fmt(f.closedLeakageCfm, 1),
        f.exceedsMaxDp ? "OVER dP_max" : "OK",
      ]),
    },
  ];

  return {
    template: STAIRWELL_PRESSURIZATION_SHEET_ID,
    title: cleanText(`Stairwell Pressurization (NFPA 92 / IBC 909.20)${titleSuffix ? ` - ${titleSuffix}` : ""}`),
    inputs,
    lookups: [],
    steps,
    checks: [],
    sections,
    citations: [
      { section: "NFPA 92", edition: "2024", note: "Table 4.4.2.1.1 min pressure difference (0.05/0.10 in. w.g.), Eq. 4.4.2.2 door force (K = 5.20, 0.35 in. w.g. cap), 4.4.3 stack effect, 4.4.4 open-door velocity" },
      { section: "IBC", edition: "2021", note: "Section 909.20 smokeproof enclosures / stairwell pressurization and Section 1010.1.3 maximum 30 lbf door opening force" },
      { section: "ASHRAE Handbook of Smoke Control Engineering", edition: "Ch. 4 & Ch. 10", note: "Orifice flow Q = 2610 * A * sqrt(dP) (C_d = 0.65, 4005*0.65 = 2603.25), Table 4.1 wall leakage ratios, 15% safety factor, and barometric relief damper sizing" },
      { section: "Method limits", note: "Analytical hydrostatic stack screening; shaft friction loss and exterior wind are neglected. Verify shafts > 100 ft or > 8 stories with a multi-zone network model (CONTAM)." },
    ],
    result: { key: "required_supply", label: "Required pressurization fan supply (CFM)" },
  };
}

export const STAIRWELL_PRESSURIZATION_SHEET: CalcSheetTemplateRow = {
  id: STAIRWELL_PRESSURIZATION_SHEET_ID,
  label: "Stairwell Pressurization (NFPA 92 / IBC 909.20)",
  discipline: "mechanical",
  build: (model, request) => stairwellPressurizationSheetSpec(request, model),
  // Every input is stored on the block: no model element edit changes what it prints.
  additionalReads: () => () => false,
};
