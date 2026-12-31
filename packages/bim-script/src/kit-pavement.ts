// SPDX-License-Identifier: Apache-2.0
import { optionPieces } from "@permitzip/bim-kernel";
import type { RunResult } from "@permitzip/bim-calc";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/**
 * Script-kit helpers for AASHTO 1993 flexible (HMA) and rigid (JPCP) pavement
 * thickness design (`civil.aashto_pavement_design`). Keeps `@permitzip/bim-script`
 * strictly free of direct `@permitzip/bim-pack-civil` imports.
 */

export type CivilPavementType = "flexible" | "rigid";
export type CivilPavementLayerRole = "surface" | "base" | "subbase";
export type CivilPavementDesignStatus = "PASS" | "FAIL";

export interface CivilPavementLayerSpec {
  readonly name: string;
  readonly role: CivilPavementLayerRole;
  readonly thickness_in: number;
  readonly layer_coeff_a: number;
  readonly drainage_coeff_m?: number;
}

export interface CivilAashtoPavementSpec {
  readonly mark?: string;
  readonly pavement_type: CivilPavementType;
  readonly design_esal_w18?: number;
  readonly initial_aadt?: number;
  readonly truck_pct?: number;
  readonly truck_factor?: number;
  readonly directional_distribution?: number;
  readonly lane_distribution?: number;
  readonly annual_growth_rate_pct?: number;
  readonly design_life_years?: number;
  readonly reliability_pct: number;
  readonly overall_std_dev_s0?: number;
  readonly initial_serviceability_p0?: number;
  readonly terminal_serviceability_pt?: number;
  readonly subgrade_mr_psi?: number;
  readonly base_mr_psi?: number;
  readonly subbase_mr_psi?: number;
  readonly layers?: readonly CivilPavementLayerSpec[];
  readonly pcc_modulus_rupture_sc_psi?: number;
  readonly pcc_elastic_modulus_ec_psi?: number;
  readonly subgrade_k_pci?: number;
  readonly load_transfer_j?: number;
  readonly drainage_coeff_cd?: number;
  readonly slab_thickness_in?: number;
}

export interface CivilAashtoTrafficSummary {
  readonly mode: "direct_esal" | "traffic_growth";
  readonly designEsalW18: number;
  readonly log10W18: number;
  readonly initialAadt: number | null;
  readonly truckPct: number | null;
  readonly truckFactor: number | null;
  readonly directionalDistribution: number | null;
  readonly laneDistribution: number | null;
  readonly annualGrowthRatePct: number | null;
  readonly designLifeYears: number | null;
  readonly firstYearEsal: number | null;
  readonly growthFactor: number | null;
}

export interface CivilAashtoFlexibleLayerResult {
  readonly name: string;
  readonly role: CivilPavementLayerRole;
  readonly thicknessIn: number;
  readonly layerCoeffA: number;
  readonly drainageCoeffM: number;
  readonly snContribution: number;
}

export interface CivilAashtoFlexibleDetail {
  readonly subgradeMrPsi: number;
  readonly baseMrPsi: number | null;
  readonly subbaseMrPsi: number | null;
  readonly snRequired: number;
  readonly layers: readonly CivilAashtoFlexibleLayerResult[];
  readonly layersSupplied: boolean;
  readonly snSurfaceProvided: number;
  readonly snBaseProvided: number;
  readonly snSubbaseProvided: number;
  readonly snProvided: number;
  readonly snMargin: number;
  readonly snUtilization: number;
  readonly capacityW18: number;
  readonly esalDemandCapacityRatio: number;
  readonly totalThicknessIn: number;
  readonly surfaceThicknessIn: number;
  readonly baseThicknessIn: number;
  readonly minThicknessTier: string;
  readonly minSurfaceThicknessIn: number;
  readonly minBaseThicknessIn: number;
  readonly minSurfaceOk: boolean;
  readonly minBaseOk: boolean;
  readonly sn1RequiredOverBase: number | null;
  readonly baseProtectionOk: boolean | null;
  readonly sn2RequiredOverSubbase: number | null;
  readonly subbaseProtectionOk: boolean | null;
  readonly overallSnOk: boolean;
  readonly recommendedSurfaceIn: number;
  readonly recommendedBaseIn: number | null;
}

export interface CivilAashtoRigidDetail {
  readonly pccModulusRuptureScPsi: number;
  readonly pccElasticModulusEcPsi: number;
  readonly subgradeKPci: number;
  readonly loadTransferJ: number;
  readonly drainageCoeffCd: number;
  readonly domainPoleIn: number;
  readonly branchFloorIn: number;
  readonly minimumGoverned: boolean;
  readonly dRequiredIn: number;
  readonly slabThicknessSupplied: boolean;
  readonly dEvaluatedIn: number;
  readonly dRecommendedIn: number;
  readonly dMarginIn: number;
  readonly thicknessUtilization: number;
  readonly capacityW18: number;
  readonly esalDemandCapacityRatio: number;
  readonly slabThicknessOk: boolean;
  readonly maxJointSpacingFt: number;
  readonly jointSpacingFormula: string;
  readonly dowelBarsRecommended: boolean;
  readonly dowelBarReason: string;
  readonly recommendedDowelDiameterIn: number | null;
  readonly recommendedDowelLengthIn: number | null;
  readonly recommendedDowelSpacingIn: number | null;
}

export interface CivilAashtoPavementDetail {
  readonly mark: string | null;
  readonly pavementType: CivilPavementType;
  readonly status: CivilPavementDesignStatus;
  readonly failedChecks: readonly string[];
  readonly traffic: CivilAashtoTrafficSummary;
  readonly reliabilityPct: number;
  readonly zr: number;
  readonly s0: number;
  readonly p0: number;
  readonly pt: number;
  readonly deltaPsi: number;
  readonly flexible: CivilAashtoFlexibleDetail | null;
  readonly rigid: CivilAashtoRigidDetail | null;
  readonly disclaimer: string;
}

export interface CivilAashtoPavementResult {
  readonly calc: "civil.aashto_pavement_design";
  readonly status: CivilPavementDesignStatus;
  readonly detail: CivilAashtoPavementDetail;
  readonly calculation: RunResult;
}

export interface CivilAashtoPavementBlockResult {
  readonly template: "civil.aashto_pavement_design";
  readonly options: Readonly<Record<string, string | number>>;
}

const PAVEMENT_CALC_ID = "civil.aashto_pavement_design" as const;

const ALLOWED_OPTIONS = knownOptionKeys<CivilAashtoPavementSpec>({
  mark: true,
  pavement_type: true,
  design_esal_w18: true,
  initial_aadt: true,
  truck_pct: true,
  truck_factor: true,
  directional_distribution: true,
  lane_distribution: true,
  annual_growth_rate_pct: true,
  design_life_years: true,
  reliability_pct: true,
  overall_std_dev_s0: true,
  initial_serviceability_p0: true,
  terminal_serviceability_pt: true,
  subgrade_mr_psi: true,
  base_mr_psi: true,
  subbase_mr_psi: true,
  layers: true,
  pcc_modulus_rupture_sc_psi: true,
  pcc_elastic_modulus_ec_psi: true,
  subgrade_k_pci: true,
  load_transfer_j: true,
  drainage_coeff_cd: true,
  slab_thickness_in: true,
});

const LAYER_ALLOWED_OPTIONS = knownOptionKeys<CivilPavementLayerSpec>({
  name: true,
  role: true,
  thickness_in: true,
  layer_coeff_a: true,
  drainage_coeff_m: true,
});

const SCALAR_NUMBER_FIELDS = [
  "design_esal_w18",
  "initial_aadt",
  "truck_pct",
  "truck_factor",
  "directional_distribution",
  "lane_distribution",
  "annual_growth_rate_pct",
  "design_life_years",
  "reliability_pct",
  "overall_std_dev_s0",
  "initial_serviceability_p0",
  "terminal_serviceability_pt",
  "subgrade_mr_psi",
  "base_mr_psi",
  "subbase_mr_psi",
  "pcc_modulus_rupture_sc_psi",
  "pcc_elastic_modulus_ec_psi",
  "subgrade_k_pci",
  "load_transfer_j",
  "drainage_coeff_cd",
  "slab_thickness_in",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertPavementSpec(spec: CivilAashtoPavementSpec, label: string): void {
  if (!isRecord(spec)) throw new ScriptRunError(`${label} requires a specification object.`);
  assertKnownOptions(spec, ALLOWED_OPTIONS, label);
  if (spec.layers !== undefined) {
    if (!Array.isArray(spec.layers) || spec.layers.length === 0) {
      throw new ScriptRunError(`${label}: layers must be a non-empty array of pavement layers.`);
    }
    const layers: readonly unknown[] = spec.layers;
    for (let i = 0; i < layers.length; i++) {
      const layer: unknown = layers[i];
      if (!isRecord(layer)) throw new ScriptRunError(`${label}: layers[${i}] must be an object.`);
      assertKnownOptions(layer, LAYER_ALLOWED_OPTIONS, `${label} layers[${i}]`);
    }
  }
}

function validateBlockSpec(spec: CivilAashtoPavementSpec, label: string): void {
  if (spec.pavement_type !== "flexible" && spec.pavement_type !== "rigid") {
    throw new ScriptRunError(`${label}: pavement_type must be "flexible" or "rigid".`);
  }
  if (typeof spec.reliability_pct !== "number" || !Number.isFinite(spec.reliability_pct) || spec.reliability_pct < 50 || spec.reliability_pct > 99.9) {
    throw new ScriptRunError(`${label}: reliability_pct must be between 50 and 99.9.`);
  }
  const hasDirect = spec.design_esal_w18 !== undefined;
  const hasGrowth =
    spec.initial_aadt !== undefined ||
    spec.truck_pct !== undefined ||
    spec.truck_factor !== undefined ||
    spec.directional_distribution !== undefined ||
    spec.lane_distribution !== undefined ||
    spec.annual_growth_rate_pct !== undefined ||
    spec.design_life_years !== undefined;
  if (hasDirect === hasGrowth) {
    throw new ScriptRunError(`${label}: provide either design_esal_w18 or traffic growth inputs (initial_aadt, truck_pct, truck_factor), not both or neither.`);
  }
  if (hasGrowth && (spec.initial_aadt === undefined || spec.truck_pct === undefined || spec.truck_factor === undefined)) {
    throw new ScriptRunError(`${label}: initial_aadt, truck_pct, and truck_factor are required for traffic growth mode.`);
  }
  if (spec.pavement_type === "flexible") {
    if (spec.subgrade_mr_psi === undefined || !Number.isFinite(spec.subgrade_mr_psi) || spec.subgrade_mr_psi <= 0) {
      throw new ScriptRunError(`${label}: subgrade_mr_psi (positive psi) is required for flexible pavement design.`);
    }
    if (
      spec.pcc_modulus_rupture_sc_psi !== undefined ||
      spec.pcc_elastic_modulus_ec_psi !== undefined ||
      spec.subgrade_k_pci !== undefined ||
      spec.load_transfer_j !== undefined ||
      spec.drainage_coeff_cd !== undefined ||
      spec.slab_thickness_in !== undefined
    ) {
      throw new ScriptRunError(`${label}: rigid pavement options cannot be used when pavement_type is "flexible".`);
    }
  } else {
    if (
      spec.pcc_modulus_rupture_sc_psi === undefined ||
      spec.pcc_elastic_modulus_ec_psi === undefined ||
      spec.subgrade_k_pci === undefined ||
      spec.load_transfer_j === undefined
    ) {
      throw new ScriptRunError(`${label}: pcc_modulus_rupture_sc_psi, pcc_elastic_modulus_ec_psi, subgrade_k_pci, and load_transfer_j are required for rigid pavement design.`);
    }
    if (
      spec.subgrade_mr_psi !== undefined ||
      spec.base_mr_psi !== undefined ||
      spec.subbase_mr_psi !== undefined ||
      spec.layers !== undefined
    ) {
      throw new ScriptRunError(`${label}: flexible pavement options cannot be used when pavement_type is "rigid".`);
    }
  }
}

/**
 * Run the AASHTO 1993 flexible (HMA) or rigid (JPCP) pavement thickness design calculation
 * (`civil.aashto_pavement_design`). Read-only.
 */
export function aashtoPavementDesign(ctx: ScriptContext, spec: CivilAashtoPavementSpec): CivilAashtoPavementResult {
  assertPavementSpec(spec, "civil.aashtoPavementDesign");
  const calculation = ctx.calc({ calc: PAVEMENT_CALC_ID, inputs: spec });
  if (!calculation.ok) throw new ScriptRunError(`civil.aashto_pavement_design did not run: ${calculation.reason}`);
  const detail = calculation.run.detail as CivilAashtoPavementDetail;
  return { calc: PAVEMENT_CALC_ID, status: detail.status, detail, calculation };
}

/**
 * Build a live `civil.aashto_pavement_design` calculation sheet block spec (`{ template, options }`)
 * ready for `documents.placeCalcBlock(ctx, sheet, block.template, at, { options: block.options })`.
 */
export function aashtoPavementDesignBlock(spec: CivilAashtoPavementSpec): CivilAashtoPavementBlockResult {
  assertPavementSpec(spec, "civil.aashtoPavementDesignBlock");
  validateBlockSpec(spec, "civil.aashtoPavementDesignBlock");
  const options: Record<string, string | number> = {
    pavement_type: spec.pavement_type,
  };
  if (spec.mark !== undefined) options.mark = spec.mark;
  for (const field of SCALAR_NUMBER_FIELDS) {
    const val = spec[field];
    if (val !== undefined) {
      if (typeof val !== "number" || !Number.isFinite(val)) {
        throw new ScriptRunError(`civil.aashtoPavementDesignBlock: ${field} must be a finite number.`);
      }
      options[field] = val;
    }
  }
  if (spec.layers !== undefined) {
    Object.assign(options, optionPieces("layers", JSON.stringify(spec.layers)));
  }
  return { template: PAVEMENT_CALC_ID, options };
}
