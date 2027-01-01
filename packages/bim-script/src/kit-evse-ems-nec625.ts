// SPDX-License-Identifier: Apache-2.0
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * Pack-decoupled script-kit helpers for `electrical.evse_ems_nec625`
 * (NFPA 70 / NEC 2023 Article 625 & Article 750 EVSE load management,
 * Level 2 AC & DC Fast Charger branch/feeder sizing, and service headroom).
 *
 * Imports zero symbols from `@permitzip/bim-pack-electrical`: runs through
 * `ctx.calc` and emits flat scalar block options for `documents.placeCalcBlock`.
 */

const EVSE_EMS_CALC_ID = "electrical.evse_ems_nec625" as const;

export type EvseServiceVoltage = 208 | 240 | 480;
export type EvsePhase = 1 | 3;
export type EvseChargerLevel = "level_2_ac" | "dc_fast";
export type EvseEmsMode = "none" | "static_setpoint" | "dynamic_load_management";
export type EvseConduitType = "emt" | "pvc40" | "pvc80";
export type EvseComplianceStatus = "PASS" | "FAIL";

export interface EvseEmsNec625Spec {
  readonly mark?: string;
  readonly service_voltage_v: EvseServiceVoltage;
  readonly phase: EvsePhase;
  readonly level: EvseChargerLevel;
  readonly charger_count: number;
  readonly charger_output_amps?: number;
  readonly charger_power_kw?: number;
  readonly efficiency_pct?: number;
  readonly power_factor?: number;
  readonly power_sharing_ratio?: number;
  readonly ems_mode?: EvseEmsMode;
  readonly ems_setpoint_amps?: number;
  readonly min_guaranteed_amps?: number;
  readonly existing_service_amps?: number;
  readonly existing_peak_demand_amps?: number;
  readonly service_reserve_pct?: number;
  readonly feeder_length_ft?: number;
  readonly branch_length_ft?: number;
  readonly conduit?: EvseConduitType;
  readonly dwell_hours?: number;
  readonly ev_efficiency_mi_per_kwh?: number;
}

export interface EvseEmsNec625BlockSpec extends EvseEmsNec625Spec {
  readonly title?: string;
}

export interface EvseConductorSelection {
  readonly sets: number;
  readonly size: string;
  readonly label: string;
  readonly ampacityPerSetA: number;
  readonly totalAmpacityA: number;
  readonly egcSize: string;
  readonly egcLabel: string;
  readonly ampacityOk: boolean;
}

export interface EvseEmsNec625Result {
  readonly status: EvseComplianceStatus;
  readonly overallPass: boolean;
  readonly failedChecks: readonly string[];
  readonly mark: string | null;
  readonly serviceVoltageV: EvseServiceVoltage;
  readonly voltageToGroundV: number;
  readonly phase: EvsePhase;
  readonly level: EvseChargerLevel;
  readonly emsMode: EvseEmsMode;
  readonly conduit: EvseConduitType;
  readonly chargerCount: number;
  readonly powerSharingRatio: number;
  readonly branchCircuitCount: number;
  readonly efficiencyPct: number;
  readonly powerFactor: number;
  readonly chargerInputAmps: number;
  readonly chargerNameplateKva: number;
  readonly chargerNecDemandVa: number;
  readonly branchMinAmpacityA: number;
  readonly branchOcpdA: number;
  readonly branchConductor: EvseConductorSelection;
  readonly branchVoltageDropV: number;
  readonly branchVoltageDropPct: number;
  readonly unmanagedFeederKva: number;
  readonly unmanagedFeederAmps: number;
  readonly unmanagedMinAmpacityA: number;
  readonly unmanagedOcpdA: number;
  readonly managedFeederKva: number;
  readonly managedFeederAmps: number;
  readonly managedMinAmpacityA: number;
  readonly managedOcpdA: number;
  readonly feederCapacitySavingsPct: number;
  readonly feederOcpdSavingsPct: number;
  readonly feederConductor: EvseConductorSelection;
  readonly feederVoltageDropV: number;
  readonly feederVoltageDropPct: number;
  readonly totalVoltageDropPct: number;
  readonly existingServiceAmps: number | null;
  readonly existingPeakDemandAmps: number | null;
  readonly serviceReservePct: number;
  readonly usableServiceAmps: number | null;
  readonly availableEvseAmpacityA: number | null;
  readonly recommendedEmsSetpointA: number | null;
  readonly minGuaranteedAmps: number;
  readonly minAmpsPerCharger: number;
  readonly effectiveKwPerChargerAtPeak: number;
  readonly milesPerHourAdded: number;
  readonly kwhDeliveredInDwell: number;
  readonly dwellHours: number;
  readonly evEfficiencyMiPerKwh: number;
  readonly feederLengthFt: number;
  readonly branchLengthFt: number;
  readonly branchOcpdOk: boolean;
  readonly feederAmpacityOk: boolean;
  readonly serviceHeadroomOk: boolean | null;
  readonly j1772MinCurrentOk: boolean;
  readonly minGuaranteedCurrentOk: boolean;
  readonly voltageDropOk: boolean;
  readonly disconnectRequired: boolean;
  readonly emsRequired: boolean;
  readonly serviceUpgradeRequired: boolean;
}

export interface EvseEmsNec625CheckResult {
  readonly calc: "electrical.evse_ems_nec625";
  readonly status: EvseComplianceStatus;
  readonly detail: EvseEmsNec625Result;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface EvseEmsNec625BlockResult {
  readonly template: "electrical.evse_ems_nec625";
  readonly title: string;
  readonly options: Readonly<Record<string, string | number | boolean>>;
}

const EVSE_SPEC_FIELDS = knownOptionKeys<EvseEmsNec625Spec>({
  mark: true,
  service_voltage_v: true,
  phase: true,
  level: true,
  charger_count: true,
  charger_output_amps: true,
  charger_power_kw: true,
  efficiency_pct: true,
  power_factor: true,
  power_sharing_ratio: true,
  ems_mode: true,
  ems_setpoint_amps: true,
  min_guaranteed_amps: true,
  existing_service_amps: true,
  existing_peak_demand_amps: true,
  service_reserve_pct: true,
  feeder_length_ft: true,
  branch_length_ft: true,
  conduit: true,
  dwell_hours: true,
  ev_efficiency_mi_per_kwh: true,
});

const EVSE_BLOCK_KEYS = knownOptionKeys<EvseEmsNec625BlockSpec>({
  mark: true,
  service_voltage_v: true,
  phase: true,
  level: true,
  charger_count: true,
  charger_output_amps: true,
  charger_power_kw: true,
  efficiency_pct: true,
  power_factor: true,
  power_sharing_ratio: true,
  ems_mode: true,
  ems_setpoint_amps: true,
  min_guaranteed_amps: true,
  existing_service_amps: true,
  existing_peak_demand_amps: true,
  service_reserve_pct: true,
  feeder_length_ft: true,
  branch_length_ft: true,
  conduit: true,
  dwell_hours: true,
  ev_efficiency_mi_per_kwh: true,
  title: true,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateBlockOptions(spec: EvseEmsNec625Spec): Record<string, string | number | boolean> {
  if (spec.service_voltage_v !== 208 && spec.service_voltage_v !== 240 && spec.service_voltage_v !== 480) {
    throw new ScriptRunError("electrical.evseEmsNec625Block: service_voltage_v must be 208, 240, or 480.");
  }
  if (spec.phase !== 1 && spec.phase !== 3) {
    throw new ScriptRunError("electrical.evseEmsNec625Block: phase must be 1 or 3.");
  }
  if (spec.level !== "level_2_ac" && spec.level !== "dc_fast") {
    throw new ScriptRunError('electrical.evseEmsNec625Block: level must be "level_2_ac" or "dc_fast".');
  }
  if (!Number.isInteger(spec.charger_count) || spec.charger_count < 1 || spec.charger_count > 500) {
    throw new ScriptRunError("electrical.evseEmsNec625Block: charger_count must be an integer from 1 to 500.");
  }
  if (spec.charger_output_amps === undefined && spec.charger_power_kw === undefined) {
    throw new ScriptRunError("electrical.evseEmsNec625Block: provide charger_output_amps or charger_power_kw.");
  }
  if (spec.level === "level_2_ac" && spec.service_voltage_v === 480) {
    throw new ScriptRunError("electrical.evseEmsNec625Block: Level 2 AC chargers require 208 V or 240 V service.");
  }
  if (spec.service_voltage_v === 240 && spec.phase === 3) {
    throw new ScriptRunError("electrical.evseEmsNec625Block: 240 V EVSE service must use phase: 1.");
  }
  const emsMode: EvseEmsMode = spec.ems_mode ?? "none";
  if (emsMode !== "none" && emsMode !== "static_setpoint" && emsMode !== "dynamic_load_management") {
    throw new ScriptRunError('electrical.evseEmsNec625Block: ems_mode must be "none", "static_setpoint", or "dynamic_load_management".');
  }
  if (emsMode === "static_setpoint" && (typeof spec.ems_setpoint_amps !== "number" || !Number.isFinite(spec.ems_setpoint_amps) || spec.ems_setpoint_amps <= 0)) {
    throw new ScriptRunError("electrical.evseEmsNec625Block: ems_setpoint_amps (> 0) is required for static_setpoint mode.");
  }
  if (emsMode === "dynamic_load_management" && (typeof spec.existing_service_amps !== "number" || typeof spec.existing_peak_demand_amps !== "number")) {
    throw new ScriptRunError("electrical.evseEmsNec625Block: existing_service_amps and existing_peak_demand_amps are required for dynamic_load_management.");
  }

  if (spec.existing_service_amps !== undefined && spec.existing_peak_demand_amps === undefined) {
    throw new ScriptRunError("electrical.evseEmsNec625Block: existing_peak_demand_amps is required for existing service.");
  }
  const options: Record<string, string | number | boolean> = {
    service_voltage_v: spec.service_voltage_v,
    phase: spec.phase,
    level: spec.level,
    charger_count: spec.charger_count,
    efficiency_pct: spec.efficiency_pct ?? 94,
    power_factor: spec.power_factor ?? 0.98,
    power_sharing_ratio: spec.power_sharing_ratio ?? 1,
    ems_mode: emsMode,
    min_guaranteed_amps: spec.min_guaranteed_amps ?? 12,
    service_reserve_pct: spec.service_reserve_pct ?? 10,
    feeder_length_ft: spec.feeder_length_ft ?? 100,
    branch_length_ft: spec.branch_length_ft ?? 50,
    conduit: spec.conduit ?? "emt",
    dwell_hours: spec.dwell_hours ?? 8,
    ev_efficiency_mi_per_kwh: spec.ev_efficiency_mi_per_kwh ?? 3.2,
  };
  if (typeof spec.mark === "string" && spec.mark.trim()) options.mark = spec.mark.trim();
  if (spec.charger_output_amps !== undefined) options.charger_output_amps = spec.charger_output_amps;
  if (spec.charger_power_kw !== undefined) options.charger_power_kw = spec.charger_power_kw;
  if (spec.ems_setpoint_amps !== undefined) options.ems_setpoint_amps = spec.ems_setpoint_amps;
  if (spec.existing_service_amps !== undefined) options.existing_service_amps = spec.existing_service_amps;
  if (spec.existing_peak_demand_amps !== undefined) options.existing_peak_demand_amps = spec.existing_peak_demand_amps;
  return options;
}

/**
 * Run the NFPA 70 (NEC 2023) Article 625 & Article 750 EVSE load management
 * (EMS), Level 2 AC / DC Fast Charger branch & feeder sizing, voltage drop,
 * and existing service headroom calculation (`electrical.evse_ems_nec625`).
 * Read-only.
 */
export function evseEmsNec625(ctx: ScriptContext, spec: EvseEmsNec625Spec): EvseEmsNec625CheckResult {
  if (!isRecord(spec)) throw new ScriptRunError("electrical.evseEmsNec625 requires a specification object.");
  assertKnownOptions(spec, EVSE_SPEC_FIELDS, "electrical.evseEmsNec625");
  const calculation = ctx.calc({ calc: EVSE_EMS_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`electrical.evse_ems_nec625 did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as EvseEmsNec625Result;
  return { calc: EVSE_EMS_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `electrical.evse_ems_nec625` calculation sheet block spec
 * (`{ template, title, options }`) ready to pass directly into
 * `documents.placeCalcBlock(ctx, sheet, block.template, at, { title: block.title, options: block.options })`.
 */
export function evseEmsNec625Block(spec: EvseEmsNec625BlockSpec): EvseEmsNec625BlockResult {
  if (!isRecord(spec)) throw new ScriptRunError("electrical.evseEmsNec625Block requires a specification object.");
  assertKnownOptions(spec, EVSE_BLOCK_KEYS, "electrical.evseEmsNec625Block");
  const { title, ...rawInputs } = spec;
  const options = validateBlockOptions(rawInputs);
  const cleanMark = typeof rawInputs.mark === "string" && rawInputs.mark.trim() ? rawInputs.mark.trim() : undefined;
  const resolvedTitle =
    typeof title === "string" && title.trim()
      ? title.trim()
      : cleanMark
        ? `NEC 625 / 750 EVSE EMS SIZING - ${cleanMark.toUpperCase()}`
        : "NEC 625 / 750 EVSE LOAD MANAGEMENT & FEEDER SIZING";
  return { template: EVSE_EMS_CALC_ID, title: resolvedTitle, options };
}
