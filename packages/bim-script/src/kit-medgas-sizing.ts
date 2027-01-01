// SPDX-License-Identifier: Apache-2.0
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * Pack-decoupled script-kit helpers for NFPA 99-2024 medical gas & vacuum pipe
 * sizing (`plumbing.medgas_pipe_sizing`). Zero `@permitzip/bim-pack-plumbing`
 * imports: invokes the registered calculation via `ctx.calc` and builds flat
 * scalar options for `documents.placeCalcBlock`.
 */

const MEDGAS_CALC_ID = "plumbing.medgas_pipe_sizing" as const;

export type MedgasServiceId =
  | "oxygen"
  | "medical_air"
  | "nitrous_oxide"
  | "carbon_dioxide"
  | "nitrogen"
  | "instrument_air"
  | "medical_vacuum"
  | "wagd";

export type MedgasTubeType = "type_l" | "type_k";
export type MedgasSegmentRole = "main_or_branch" | "drop";
export type MedgasSpaceType =
  | "operating_room"
  | "icu_ccu"
  | "recovery_pacu"
  | "patient_room"
  | "emergency_trauma"
  | "exam_treatment";

export type AstmB819NominalIn = 0.5 | 0.75 | 1 | 1.25 | 1.5 | 2 | 2.5 | 3 | 4;
export type MedgasServiceMode = "pressure" | "vacuum";
export type MedgasStatus = "PASS" | "FAIL";

export interface MedgasZoneSpec {
  readonly label?: string;
  readonly space_type: MedgasSpaceType;
  readonly outlet_count: number;
  readonly flow_per_outlet_lpm?: number;
  readonly flow_per_outlet_scfm?: number;
  readonly diversity_factor?: number;
}

export interface MedgasPipeSizingSpec {
  readonly mark?: string;
  readonly service: MedgasServiceId;
  readonly tube_type?: MedgasTubeType;
  readonly segment_role?: MedgasSegmentRole;
  readonly design_flow_scfm?: number;
  readonly zones?: readonly MedgasZoneSpec[];
  readonly actual_length_ft?: number;
  readonly fitting_allowance_factor?: number;
  readonly equiv_length_ft?: number;
  readonly operating_pressure_psig?: number;
  readonly operating_vacuum_in_hg?: number;
  readonly allowable_loss_psi?: number;
  readonly allowable_loss_in_hg?: number;
  readonly max_velocity_fpm?: number;
  readonly provided_nominal_in?: AstmB819NominalIn;
  readonly temperature_f?: number;
  readonly barometric_in_hg?: number;
}

export interface MedgasZoneSummary {
  readonly label: string;
  readonly spaceType: MedgasSpaceType;
  readonly outletCount: number;
  readonly flowPerOutletScfm: number;
  readonly flowPerOutletLpm: number;
  readonly connectedScfm: number;
  readonly diversityFactor: number;
  readonly diversitySource: "override" | "aspe_schedule";
  readonly designScfm: number;
}

export interface MedgasTubeCandidate {
  readonly nominalIn: AstmB819NominalIn;
  readonly nominalLabel: string;
  readonly insideDiameterIn: number;
  readonly velocityFpm: number;
  readonly reynolds: number;
  readonly frictionFactor: number;
  readonly lossPsi: number;
  readonly lossInHg: number;
  readonly lossPrimary: number;
  readonly lossUtilization: number;
  readonly velocityUtilization: number;
  readonly choked: boolean;
  readonly meetsMinSize: boolean;
  readonly meetsLoss: boolean;
  readonly meetsVelocity: boolean;
  readonly compliant: boolean;
}

export interface MedgasPipeSizingDetail {
  readonly mark: string | null;
  readonly service: MedgasServiceId;
  readonly serviceSymbol: string;
  readonly serviceLabel: string;
  readonly mode: MedgasServiceMode;
  readonly colorCode: string;
  readonly operatingBandLabel: string;
  readonly tubeType: MedgasTubeType;
  readonly segmentRole: MedgasSegmentRole;
  readonly specificGravity: number;
  readonly dynamicViscosityCp: number;
  readonly temperatureF: number;
  readonly barometricInHg: number;
  readonly operatingPressurePsig: number | null;
  readonly operatingVacuumInHg: number | null;
  readonly operatingAbsPsia: number;
  readonly operatingAbsInHg: number;
  readonly operatingDensityLbFt3: number;
  readonly allowableLossPsi: number | null;
  readonly allowableLossInHg: number | null;
  readonly allowableLossPrimary: number;
  readonly lossUnit: "psi" | "inHg";
  readonly maxVelocityFpm: number;
  readonly minCodeNominalIn: AstmB819NominalIn;
  readonly minCodeNominalLabel: string;
  readonly actualLengthFt: number | null;
  readonly fittingAllowanceFactor: number | null;
  readonly equivLengthFt: number;
  readonly zones: readonly MedgasZoneSummary[];
  readonly totalOutlets: number;
  readonly connectedFlowScfm: number;
  readonly designFlowScfm: number;
  readonly effectiveDiversity: number;
  readonly designFlowAcfm: number;
  readonly providedNominalIn: AstmB819NominalIn | null;
  readonly recommendedNominalIn: AstmB819NominalIn | null;
  readonly recommendedNominalLabel: string | null;
  readonly evaluatedNominalIn: AstmB819NominalIn;
  readonly evaluatedNominalLabel: string;
  readonly insideDiameterIn: number;
  readonly velocityFpm: number;
  readonly reynolds: number;
  readonly frictionFactor: number;
  readonly lossPsi: number;
  readonly lossInHg: number;
  readonly lossPrimary: number;
  readonly lossUtilization: number;
  readonly velocityUtilization: number;
  readonly terminalPressurePsig: number | null;
  readonly terminalVacuumInHg: number | null;
  readonly choked: boolean;
  readonly tubePressureRatingOk: boolean;
  readonly meetsMinSize: boolean;
  readonly meetsLoss: boolean;
  readonly meetsVelocity: boolean;
  readonly status: MedgasStatus;
  readonly failedChecks: readonly string[];
  readonly candidates: readonly MedgasTubeCandidate[];
}

export interface MedgasPipeSizingResult {
  readonly calc: "plumbing.medgas_pipe_sizing";
  readonly status: MedgasStatus;
  readonly detail: MedgasPipeSizingDetail;
  readonly calculation: ReturnType<ScriptContext["calc"]>;
}

export interface MedgasPipeSizingBlockResult {
  readonly template: "plumbing.medgas_pipe_sizing";
  readonly options: Readonly<Record<string, string | number>>;
}

const ALLOWED_OPTIONS = knownOptionKeys<MedgasPipeSizingSpec>({
  mark: true,
  service: true,
  tube_type: true,
  segment_role: true,
  design_flow_scfm: true,
  zones: true,
  actual_length_ft: true,
  fitting_allowance_factor: true,
  equiv_length_ft: true,
  operating_pressure_psig: true,
  operating_vacuum_in_hg: true,
  allowable_loss_psi: true,
  allowable_loss_in_hg: true,
  max_velocity_fpm: true,
  provided_nominal_in: true,
  temperature_f: true,
  barometric_in_hg: true,
});

const ALLOWED_ZONE_OPTIONS = knownOptionKeys<MedgasZoneSpec>({
  label: true,
  space_type: true,
  outlet_count: true,
  flow_per_outlet_lpm: true,
  flow_per_outlet_scfm: true,
  diversity_factor: true,
});

const VALID_SERVICES = new Set<string>([
  "oxygen",
  "medical_air",
  "nitrous_oxide",
  "carbon_dioxide",
  "nitrogen",
  "instrument_air",
  "medical_vacuum",
  "wagd",
]);

const VACUUM_SERVICES = new Set<string>(["medical_vacuum", "wagd"]);
const VALID_TUBE_TYPES = new Set<string>(["type_l", "type_k"]);
const VALID_ROLES = new Set<string>(["main_or_branch", "drop"]);
const VALID_SPACE_TYPES = new Set<string>([
  "operating_room",
  "icu_ccu",
  "recovery_pacu",
  "patient_room",
  "emergency_trauma",
  "exam_treatment",
]);
const VALID_NOMINALS = new Set<number>([0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertZones(zones: readonly MedgasZoneSpec[] | undefined, label: string): void {
  if (zones === undefined) return;
  if (!Array.isArray(zones)) throw new ScriptRunError(`${label}: zones must be an array.`);
  const items: readonly unknown[] = zones;
  for (let i = 0; i < items.length; i++) {
    const z: unknown = items[i];
    if (!isRecord(z)) throw new ScriptRunError(`${label}: zones[${i}] must be an object.`);
    assertKnownOptions(z, ALLOWED_ZONE_OPTIONS, `${label} zones[${i}]`);
  }
}

function assertBlockInputs(spec: MedgasPipeSizingSpec, label: string): void {
  if (!VALID_SERVICES.has(spec.service)) {
    throw new ScriptRunError(`${label}: unknown medical gas service "${String(spec.service)}".`);
  }
  if (spec.tube_type !== undefined && !VALID_TUBE_TYPES.has(spec.tube_type)) {
    throw new ScriptRunError(`${label}: tube_type must be "type_l" or "type_k".`);
  }
  if (spec.segment_role !== undefined && !VALID_ROLES.has(spec.segment_role)) {
    throw new ScriptRunError(`${label}: segment_role must be "main_or_branch" or "drop".`);
  }
  if (spec.design_flow_scfm === undefined && spec.zones === undefined) {
    throw new ScriptRunError(`${label}: provide either design_flow_scfm or zones.`);
  }
  if (spec.design_flow_scfm !== undefined && spec.zones !== undefined) {
    throw new ScriptRunError(`${label}: provide either design_flow_scfm or zones, not both.`);
  }
  if (spec.design_flow_scfm !== undefined && (!Number.isFinite(spec.design_flow_scfm) || spec.design_flow_scfm <= 0)) {
    throw new ScriptRunError(`${label}: design_flow_scfm must be a positive number.`);
  }
  if (spec.zones !== undefined) {
    if (spec.zones.length === 0) throw new ScriptRunError(`${label}: zones must contain at least one clinical zone.`);
    for (let i = 0; i < spec.zones.length; i++) {
      const z = spec.zones[i];
      if (!z) continue;
      if (!VALID_SPACE_TYPES.has(z.space_type)) {
        throw new ScriptRunError(`${label}: zones[${i}].space_type "${String(z.space_type)}" is not valid.`);
      }
      if (!Number.isInteger(z.outlet_count) || z.outlet_count < 1) {
        throw new ScriptRunError(`${label}: zones[${i}].outlet_count must be a positive integer.`);
      }
      if (z.flow_per_outlet_lpm !== undefined && z.flow_per_outlet_scfm !== undefined) {
        throw new ScriptRunError(`${label}: zones[${i}] cannot specify both flow_per_outlet_lpm and flow_per_outlet_scfm.`);
      }
    }
  }
  if (spec.actual_length_ft === undefined && spec.equiv_length_ft === undefined) {
    throw new ScriptRunError(`${label}: provide either actual_length_ft or equiv_length_ft.`);
  }
  if (spec.actual_length_ft !== undefined && spec.equiv_length_ft !== undefined) {
    throw new ScriptRunError(`${label}: provide either actual_length_ft or equiv_length_ft, not both.`);
  }
  if (spec.equiv_length_ft !== undefined && spec.fitting_allowance_factor !== undefined) {
    throw new ScriptRunError(`${label}: fitting_allowance_factor applies only with actual_length_ft.`);
  }
  if (spec.provided_nominal_in !== undefined && !VALID_NOMINALS.has(spec.provided_nominal_in)) {
    throw new ScriptRunError(`${label}: provided_nominal_in must be a standard ASTM B819 nominal size (0.5..4 in).`);
  }
  const isVac = VACUUM_SERVICES.has(spec.service);
  if (isVac && (spec.operating_pressure_psig !== undefined || spec.allowable_loss_psi !== undefined)) {
    throw new ScriptRunError(`${label}: vacuum services accept operating_vacuum_in_hg and allowable_loss_in_hg, not positive-pressure options.`);
  }
  if (!isVac && (spec.operating_vacuum_in_hg !== undefined || spec.allowable_loss_in_hg !== undefined)) {
    throw new ScriptRunError(`${label}: positive-pressure services accept operating_pressure_psig and allowable_loss_psi, not vacuum options.`);
  }
}

/**
 * Size or check NFPA 99-2024 medical gas (O2, MA, N2O, CO2, N2, IA) and vacuum
 * (MedVac, WAGD) ASTM B819 copper tube piping (`plumbing.medgas_pipe_sizing`),
 * including ASPE clinical zone simultaneous-use diversity, LPM/SCFM to ACFM
 * conversion, isothermal Darcy-Weisbach friction loss / vacuum loss, line
 * velocity check, and NFPA 99 minimum tube size floors. Read-only.
 */
function medgasPipeSizing(ctx: ScriptContext, spec: MedgasPipeSizingSpec): MedgasPipeSizingResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "plumbing.medgasPipeSizing");
  assertZones(spec.zones, "plumbing.medgasPipeSizing");
  const calculation = ctx.calc({ calc: MEDGAS_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`plumbing.medgas_pipe_sizing did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as MedgasPipeSizingDetail;
  return { calc: MEDGAS_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `plumbing.medgas_pipe_sizing` NFPA 99-2024 calculation sheet
 * block (`{ template, options }`) ready for `documents.placeCalcBlock`.
 */
function medgasPipeSizingBlock(spec: MedgasPipeSizingSpec): MedgasPipeSizingBlockResult {
  assertKnownOptions(spec, ALLOWED_OPTIONS, "plumbing.medgasPipeSizingBlock");
  assertZones(spec.zones, "plumbing.medgasPipeSizingBlock");
  assertBlockInputs(spec, "plumbing.medgasPipeSizingBlock");

  const options: Record<string, string | number> = {
    service: spec.service,
    tube_type: spec.tube_type ?? "type_l",
    segment_role: spec.segment_role ?? "main_or_branch",
    temperature_f: spec.temperature_f ?? 68,
    barometric_in_hg: spec.barometric_in_hg ?? 29.92,
  };
  if (spec.mark !== undefined) options.mark = spec.mark;
  if (spec.design_flow_scfm !== undefined) options.design_flow_scfm = spec.design_flow_scfm;
  if (spec.zones !== undefined) options.zones_json = JSON.stringify(spec.zones);
  if (spec.actual_length_ft !== undefined) options.actual_length_ft = spec.actual_length_ft;
  if (spec.fitting_allowance_factor !== undefined) options.fitting_allowance_factor = spec.fitting_allowance_factor;
  if (spec.equiv_length_ft !== undefined) options.equiv_length_ft = spec.equiv_length_ft;
  if (spec.operating_pressure_psig !== undefined) options.operating_pressure_psig = spec.operating_pressure_psig;
  if (spec.operating_vacuum_in_hg !== undefined) options.operating_vacuum_in_hg = spec.operating_vacuum_in_hg;
  if (spec.allowable_loss_psi !== undefined) options.allowable_loss_psi = spec.allowable_loss_psi;
  if (spec.allowable_loss_in_hg !== undefined) options.allowable_loss_in_hg = spec.allowable_loss_in_hg;
  if (spec.max_velocity_fpm !== undefined) options.max_velocity_fpm = spec.max_velocity_fpm;
  if (spec.provided_nominal_in !== undefined) options.provided_nominal_in = spec.provided_nominal_in;

  return { template: MEDGAS_CALC_ID, options };
}

export const medgasSizing = Object.freeze({ medgasPipeSizing, medgasPipeSizingBlock });
