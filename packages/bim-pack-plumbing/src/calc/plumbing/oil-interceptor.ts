// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, round, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { OIL_INTERCEPTOR_CALC_ID, OIL_INTERCEPTOR_CALC_VERSION } from "./oil-interceptor-id";
import { OIL_INTERCEPTOR_REFERENCES } from "./oil-interceptor-references";

/**
 * `plumbing.oil_interceptor`: IPC §1003.4, ASPE Plumbing Engineering Design
 * Handbook Vol. 2, and API Publication 421 sand & oil separator / interceptor
 * sizing calculator.
 *
 * Implements:
 * - IPC §1003.4.2.2 static liquid volume by drained floor area:
 *     6 ft³ (44.88 gal) for the first 100 ft² + 1 ft³ (7.48 gal) per additional 100 ft²
 * - IPC §1003.4.2.1 geometric & venting minimums:
 *     minimum liquid depth >= 24 in (2.0 ft), outlet water seal >= 18 in, vent >= 2 in
 * - IPC §1003.4.1 / ASME A17.1 hydraulic elevator pit oil holding capacity >= reservoir volume
 * - API Publication 421 Stokes' Law gravity oil droplet rise velocity:
 *     v_t = g * (rho_w - rho_o) * d^2 / (18 * mu)
 *   with temperature-dependent water density/viscosity, turbulence/short-circuiting factor F,
 *   optional coalescing plate pack (CPI) projected area multiplier, horizontal flow velocity
 *   limit v_h <= min(15 * v_t, 3.0 fpm), hydraulic retention time (HRT) net of sand/sediment
 *   storage, oil holding compartment check, and standard commercial separator selection.
 */

export { OIL_INTERCEPTOR_CALC_ID, OIL_INTERCEPTOR_CALC_VERSION, OIL_INTERCEPTOR_SHEET_ID } from "./oil-interceptor-id";

export const GAL_PER_FT3 = 1728 / 231; // 7.4805194805...
const GRAVITY_SI = 9.80665;
const FPM_PER_MPS = 60 / 0.3048; // 196.8503937...

export const IPC_MIN_LIQUID_DEPTH_IN = 24;
export const IPC_MIN_WATER_SEAL_IN = 18;
export const IPC_MIN_VENT_DIAMETER_IN = 2;
export const API421_MAX_HORIZONTAL_VELOCITY_FPM = 3.0;
export const API421_VELOCITY_RATIO_LIMIT = 15;
export const DEFAULT_FLOOR_DRAIN_GPM = 5;
export const DEFAULT_HOSE_STATION_GPM = 15;
export const DEFAULT_COALESCING_AREA_FACTOR = 3.0;

export const STANDARD_OIL_SEPARATOR_SIZES_GAL = [
  50, 75, 100, 150, 250, 350, 500, 750, 1000, 1500, 2000, 3000, 5000,
] as const;

export const OIL_INTERCEPTOR_SERVICE_MODES = [
  "parking_garage",
  "repair_garage",
  "car_wash",
  "hydraulic_elevator",
  "industrial_wash_bay",
  "custom",
] as const;
export type OilInterceptorServiceMode = (typeof OIL_INTERCEPTOR_SERVICE_MODES)[number];

export interface OilServiceModePreset {
  readonly label: string;
  readonly defaultOilSg: number;
  readonly defaultMinRetentionMin: number;
  readonly defaultSedimentStoragePct: number;
  readonly defaultTurbulenceFactor: number;
  readonly defaultMinOilStoragePct: number;
  readonly ipcAreaRuleApplies: boolean;
}

export const OIL_SERVICE_MODE_PRESETS: Readonly<Record<OilInterceptorServiceMode, OilServiceModePreset>> = {
  parking_garage: {
    label: "Parking Garage",
    defaultOilSg: 0.85,
    defaultMinRetentionMin: 15,
    defaultSedimentStoragePct: 15,
    defaultTurbulenceFactor: 1.3,
    defaultMinOilStoragePct: 20,
    ipcAreaRuleApplies: true,
  },
  repair_garage: {
    label: "Auto Repair Garage / Service Station",
    defaultOilSg: 0.85,
    defaultMinRetentionMin: 15,
    defaultSedimentStoragePct: 15,
    defaultTurbulenceFactor: 1.3,
    defaultMinOilStoragePct: 20,
    ipcAreaRuleApplies: true,
  },
  car_wash: {
    label: "Automated / Manual Car Wash Bay",
    defaultOilSg: 0.85,
    defaultMinRetentionMin: 25,
    defaultSedimentStoragePct: 25,
    defaultTurbulenceFactor: 1.4,
    defaultMinOilStoragePct: 20,
    ipcAreaRuleApplies: true,
  },
  hydraulic_elevator: {
    label: "Hydraulic Elevator Pit",
    defaultOilSg: 0.87,
    defaultMinRetentionMin: 15,
    defaultSedimentStoragePct: 10,
    defaultTurbulenceFactor: 1.2,
    defaultMinOilStoragePct: 20,
    ipcAreaRuleApplies: false,
  },
  industrial_wash_bay: {
    label: "Industrial Equipment Wash Bay",
    defaultOilSg: 0.85,
    defaultMinRetentionMin: 30,
    defaultSedimentStoragePct: 25,
    defaultTurbulenceFactor: 1.5,
    defaultMinOilStoragePct: 20,
    ipcAreaRuleApplies: true,
  },
  custom: {
    label: "Custom Oil-Water Separator",
    defaultOilSg: 0.85,
    defaultMinRetentionMin: 15,
    defaultSedimentStoragePct: 15,
    defaultTurbulenceFactor: 1.3,
    defaultMinOilStoragePct: 20,
    ipcAreaRuleApplies: false,
  },
};

const ipc = (clause: string, detail: string): Citation => ({
  source: "code",
  code: "IPC",
  edition: "2021",
  clause,
  detail,
  text: `IPC (2021) ${clause}: ${detail}`,
});

const api421 = (clause: string, detail: string): Citation => ({
  source: "method",
  code: "API Publication 421",
  edition: null,
  clause,
  detail,
  text: `API Publication 421 ${clause}: ${detail}`,
});

const aspeVol2 = (clause: string, detail: string): Citation => ({
  source: "method",
  code: "ASPE PEDH Vol. 2",
  edition: null,
  clause,
  detail,
  text: `ASPE PEDH Vol. 2 ${clause}: ${detail}`,
});

const asmeA171: Citation = {
  source: "code",
  code: "ASME A17.1",
  edition: null,
  clause: "§2.2.2.5",
  detail: "Hydraulic elevator sump/pit oil containment capacity >= hydraulic fluid reservoir volume",
  text: "ASME A17.1 §2.2.2.5: Hydraulic elevator oil holding capacity >= hydraulic fluid reservoir volume",
};

const CITE_IPC_AREA = ipc("§1003.4.2.2", "Minimum 6 cu ft for first 100 sq ft drained floor area plus 1 cu ft per additional 100 sq ft");
const CITE_IPC_DEPTH = ipc("§1003.4.2.1", "Minimum 24 in (2.0 ft) liquid depth below discharge drain invert and 18 in outlet water seal");
const CITE_IPC_VENT = ipc("§1003.4.2.1 / §905", "Oil separator vent pipe minimum 2 in nominal diameter");
const CITE_IPC_ELEV = ipc("§1003.4.1", "Separation of liquids and oil holding capacity for hydraulic elevator pits");
const CITE_STOKES = api421("Stokes' Law", "Oil droplet rise velocity v_t = g (rho_w - rho_o) d^2 / (18 mu) and minimum surface area A = F * Q / v_t");
const CITE_VH = api421("Horizontal Velocity", "Mean horizontal flow velocity v_h <= min(15 * v_t, 3.0 fpm) across active separation cross section");
const CITE_HRT = aspeVol2("Sand & Oil Interceptors", "Hydraulic retention time HRT = V_eff / Q net of sediment storage allowance");
const CITE_OIL_STORAGE = aspeVol2("Oil Holding Chamber", "Minimum oil storage compartment >= 20% of liquid volume (or hydraulic elevator reservoir volume)");
const CITE_COALESCING = api421("Coalescing Media (CPI)", "Effective projected plate separation area reduces required plan surface area");

/**
 * NIST standard liquid water density (kg/m³) and dynamic viscosity (Pa·s)
 * across 35 °F – 180 °F for Stokes' Law calculation.
 */
const WATER_PROPERTY_TABLE: readonly { readonly tempF: number; readonly densityKgM3: number; readonly viscosityPaS: number }[] = [
  { tempF: 35, densityKgM3: 999.95, viscosityPaS: 0.001692 },
  { tempF: 40, densityKgM3: 999.97, viscosityPaS: 0.001546 },
  { tempF: 50, densityKgM3: 999.70, viscosityPaS: 0.001307 },
  { tempF: 60, densityKgM3: 999.01, viscosityPaS: 0.001122 },
  { tempF: 70, densityKgM3: 997.97, viscosityPaS: 0.000976 },
  { tempF: 80, densityKgM3: 996.60, viscosityPaS: 0.000858 },
  { tempF: 100, densityKgM3: 993.05, viscosityPaS: 0.000682 },
  { tempF: 120, densityKgM3: 988.55, viscosityPaS: 0.000558 },
  { tempF: 140, densityKgM3: 983.20, viscosityPaS: 0.000467 },
  { tempF: 160, densityKgM3: 977.10, viscosityPaS: 0.000398 },
  { tempF: 180, densityKgM3: 970.40, viscosityPaS: 0.000345 },
];

export function waterPropertiesAtF(tempF: number): { readonly densityKgM3: number; readonly viscosityPaS: number } {
  const first = WATER_PROPERTY_TABLE[0] ?? { tempF: 35, densityKgM3: 999.95, viscosityPaS: 0.001692 };
  const last = WATER_PROPERTY_TABLE[WATER_PROPERTY_TABLE.length - 1] ?? { tempF: 180, densityKgM3: 970.4, viscosityPaS: 0.000345 };
  if (tempF <= first.tempF) return { densityKgM3: first.densityKgM3, viscosityPaS: first.viscosityPaS };
  if (tempF >= last.tempF) return { densityKgM3: last.densityKgM3, viscosityPaS: last.viscosityPaS };
  for (let i = 0; i < WATER_PROPERTY_TABLE.length - 1; i++) {
    const lo = WATER_PROPERTY_TABLE[i];
    const hi = WATER_PROPERTY_TABLE[i + 1];
    if (lo && hi && tempF >= lo.tempF && tempF <= hi.tempF) {
      const t = (tempF - lo.tempF) / (hi.tempF - lo.tempF);
      return {
        densityKgM3: lo.densityKgM3 + t * (hi.densityKgM3 - lo.densityKgM3),
        viscosityPaS: lo.viscosityPaS + t * (hi.viscosityPaS - lo.viscosityPaS),
      };
    }
  }
  return { densityKgM3: last.densityKgM3, viscosityPaS: last.viscosityPaS };
}

export class OilInterceptorInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OilInterceptorInputError";
  }
}

export const oilInterceptorInputSchema = z
  .object({
    service_mode: z.enum(OIL_INTERCEPTOR_SERVICE_MODES).default("repair_garage").describe("Facility or service mode preset."),
    drained_area_sqft: z.number().min(0).max(500_000).optional().describe("Drained floor area (sq ft) per IPC §1003.4.2.2."),
    design_flow_gpm: z.number().positive().max(10_000).optional().describe("Peak design inflow rate (gpm). Overrides derived drain/hose flow if provided."),
    floor_drain_count: z.number().int().min(0).max(500).optional().describe("Number of floor drains contributing when deriving flow."),
    floor_drain_gpm_each: z.number().positive().max(200).optional().describe("Flow allowance per floor drain (gpm, default 5)."),
    hose_station_count: z.number().int().min(0).max(100).optional().describe("Number of wash-bay hose stations contributing when deriving flow."),
    hose_station_gpm_each: z.number().positive().max(200).optional().describe("Flow allowance per hose station (gpm, default 15)."),
    additional_flow_gpm: z.number().min(0).max(10_000).optional().describe("Additional sump, DFU, or runoff inflow (gpm) when deriving flow."),
    elevator_oil_reservoir_gal: z.number().min(0).max(10_000).optional().describe("Hydraulic elevator oil reservoir volume (gal) per IPC §1003.4.1 / ASME A17.1."),
    oil_sg: z.number().min(0.6).max(0.98).optional().describe("Oil specific gravity (default 0.85 motor oil, 0.87 hydraulic fluid, 0.82 diesel, 0.74 gasoline)."),
    water_temp_f: z.number().min(35).max(180).optional().describe("Operating wastewater temperature in °F (default 60 °F)."),
    droplet_diameter_microns: z.number().min(20).max(500).optional().describe("Target oil droplet diameter in microns (default 150 µm per API 421)."),
    turbulence_factor: z.number().min(1.0).max(2.5).optional().describe("API 421 turbulence and short-circuiting factor F (default 1.2–1.5 by service mode)."),
    min_retention_min: z.number().min(5).max(180).optional().describe("Minimum hydraulic retention time (min, default 15–30 by service mode)."),
    sediment_storage_pct: z.number().min(0).max(50).optional().describe("Sand and sediment storage volume share (% of total liquid volume, default 10–25%)."),
    min_oil_storage_pct: z.number().min(5).max(50).optional().describe("Minimum oil holding compartment share (% of liquid volume, default 20%)."),
    provided_volume_gal: z.number().positive().max(50_000).optional().describe("Evaluated separator total liquid volume (gal). Auto-selected from standard sizes when omitted."),
    provided_oil_storage_gal: z.number().min(0).max(25_000).optional().describe("Provided oil holding compartment capacity (gal). Defaults to 20% of evaluated liquid volume."),
    liquid_depth_in: z.number().positive().max(240).optional().describe("Separator liquid depth below outlet invert (in, IPC §1003.4.2.1 min 24 in, default 36 in)."),
    water_seal_in: z.number().positive().max(120).optional().describe("Outlet water seal depth (in, IPC §1003.4.2.1 min 18 in, default 18 in)."),
    vent_diameter_in: z.number().positive().max(24).optional().describe("Separator vent pipe nominal diameter (in, IPC §1003.4.2.1 / §905 min 2 in, default 2 in)."),
    length_ft: z.number().positive().max(100).optional().describe("Optional explicit separation chamber length (ft)."),
    width_ft: z.number().positive().max(50).optional().describe("Optional explicit separation chamber width (ft)."),
    surface_area_ft2: z.number().positive().max(5_000).optional().describe("Optional explicit horizontal separation surface area (ft²)."),
    aspect_ratio_l_to_w: z.number().min(1.0).max(6.0).optional().describe("Assumed length-to-width ratio when width_ft is omitted (default 2.0)."),
    coalescing_plate_pack: z.boolean().optional().describe("Enable corrugated coalescing plate interceptor (CPI) media (default false)."),
    coalescing_area_factor: z.number().min(1.5).max(8.0).optional().describe("Effective projected plate area multiplier when coalescing_plate_pack is true (default 3.0)."),
  })
  .strict();

export type OilInterceptorInput = z.input<typeof oilInterceptorInputSchema>;
export type OilInterceptorParsedInput = z.output<typeof oilInterceptorInputSchema>;

export interface OilInterceptorCheckRow {
  readonly key: string;
  readonly label: string;
  readonly provided: string;
  readonly required: string;
  readonly pass: boolean;
  readonly basis: string;
}

export interface OilInterceptorDetail {
  readonly serviceMode: OilInterceptorServiceMode;
  readonly serviceLabel: string;
  readonly flowSource: "explicit" | "derived";
  readonly designFlowGpm: number;
  readonly designFlowCfm: number;
  readonly drainedAreaSqft: number;
  readonly ipcMinVolumeFt3: number;
  readonly ipcMinVolumeGal: number;
  readonly waterTempF: number;
  readonly waterDensityKgM3: number;
  readonly waterViscosityPaS: number;
  readonly oilSg: number;
  readonly oilDensityKgM3: number;
  readonly dropletDiameterMicrons: number;
  readonly turbulenceFactor: number;
  readonly coalescingPlatePack: boolean;
  readonly coalescingAreaFactor: number;
  readonly stokesRiseVelocityMps: number;
  readonly stokesRiseVelocityFpm: number;
  readonly gravityRequiredSurfaceAreaFt2: number;
  readonly requiredSurfaceAreaFt2: number;
  readonly providedSurfaceAreaFt2: number;
  readonly basinWidthFt: number;
  readonly basinLengthFt: number;
  readonly liquidDepthIn: number;
  readonly liquidDepthFt: number;
  readonly effectiveDepthFt: number;
  readonly waterSealIn: number;
  readonly ventDiameterIn: number;
  readonly crossSectionAreaFt2: number;
  readonly horizontalVelocityFpm: number;
  readonly maxHorizontalVelocityFpm: number;
  readonly sedimentStoragePct: number;
  readonly minRetentionMin: number;
  readonly effectiveLiquidVolumeGal: number;
  readonly actualRetentionMin: number;
  readonly requiredVolumeForHrtGal: number;
  readonly requiredVolumeForStokesGal: number;
  readonly requiredVolumeForOilGal: number;
  readonly requiredVolumeGal: number;
  readonly governingVolumeBasis: "ipc_area" | "retention_time" | "stokes_surface" | "elevator_oil_reservoir";
  readonly recommendedStandardSizeGal: number;
  readonly volumeAutoSelected: boolean;
  readonly evaluatedVolumeGal: number;
  readonly evaluatedVolumeFt3: number;
  readonly minOilStoragePct: number;
  readonly elevatorOilReservoirGal: number;
  readonly requiredOilStorageGal: number;
  readonly providedOilStorageGal: number;
  readonly checks: {
    readonly volumeOk: boolean;
    readonly depthOk: boolean;
    readonly waterSealOk: boolean;
    readonly retentionOk: boolean;
    readonly stokesSurfaceOk: boolean;
    readonly horizontalVelocityOk: boolean;
    readonly oilStorageOk: boolean;
    readonly ventOk: boolean;
    readonly overallPass: boolean;
  };
  readonly checkRows: readonly OilInterceptorCheckRow[];
  readonly status: "PASS" | "FAIL";
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
}

function selectStandardSize(
  requiredVolumeGal: number,
  designFlowCfm: number,
  liquidDepthFt: number,
  sedimentStoragePct: number,
  maxHorizontalVelocityFpm: number,
  aspectRatio: number,
): number {
  const stdDepthFt = Math.max(liquidDepthFt, IPC_MIN_LIQUID_DEPTH_IN / 12);
  const effectiveDepthFt = stdDepthFt * (1 - sedimentStoragePct / 100);
  for (const candidate of STANDARD_OIL_SEPARATOR_SIZES_GAL) {
    if (candidate < requiredVolumeGal) continue;
    const volFt3 = candidate / GAL_PER_FT3;
    const areaFt2 = volFt3 / stdDepthFt;
    const widthFt = Math.sqrt(areaFt2 / aspectRatio);
    const crossAreaFt2 = widthFt * effectiveDepthFt;
    const vh = crossAreaFt2 > 0 ? designFlowCfm / crossAreaFt2 : Number.POSITIVE_INFINITY;
    if (vh <= maxHorizontalVelocityFpm) return candidate;
  }
  const largestStandard = STANDARD_OIL_SEPARATOR_SIZES_GAL[STANDARD_OIL_SEPARATOR_SIZES_GAL.length - 1] ?? 5000;
  const aboveMax = Math.max(requiredVolumeGal, largestStandard);
  return Math.ceil(aboveMax / 500) * 500;
}

export function runOilInterceptor(rawInput: OilInterceptorInput): CalcOutput<OilInterceptorDetail> {
  const input = oilInterceptorInputSchema.parse(rawInput);
  const preset = OIL_SERVICE_MODE_PRESETS[input.service_mode];

  // 1. Resolve flow rate
  const floorDrainCount = input.floor_drain_count ?? 0;
  const floorDrainEach = input.floor_drain_gpm_each ?? DEFAULT_FLOOR_DRAIN_GPM;
  const hoseCount = input.hose_station_count ?? 0;
  const hoseEach = input.hose_station_gpm_each ?? DEFAULT_HOSE_STATION_GPM;
  const additionalFlow = input.additional_flow_gpm ?? 0;
  const derivedFlowGpm = floorDrainCount * floorDrainEach + hoseCount * hoseEach + additionalFlow;

  let designFlowGpm: number;
  let flowSource: "explicit" | "derived";
  if (input.design_flow_gpm !== undefined) {
    designFlowGpm = input.design_flow_gpm;
    flowSource = "explicit";
  } else if (derivedFlowGpm > 0) {
    designFlowGpm = derivedFlowGpm;
    flowSource = "derived";
  } else {
    throw new OilInterceptorInputError(
      "Provide design_flow_gpm or at least one positive flow contributor (floor_drain_count, hose_station_count, or additional_flow_gpm).",
    );
  }
  const designFlowCfm = designFlowGpm / GAL_PER_FT3;

  // 2. Fluid properties & Stokes' Law rise velocity (API 421)
  const waterTempF = input.water_temp_f ?? 60;
  const waterProps = waterPropertiesAtF(waterTempF);
  const oilSg = input.oil_sg ?? preset.defaultOilSg;
  const oilDensityKgM3 = oilSg * 1000;
  if (oilDensityKgM3 >= waterProps.densityKgM3) {
    throw new OilInterceptorInputError(
      `Oil specific gravity (${oilSg}) yields density ${round(oilDensityKgM3, 1)} kg/m³ >= water density ${round(waterProps.densityKgM3, 1)} kg/m³ at ${waterTempF} °F; gravity separation requires oil density < water density.`,
    );
  }

  const dropletMicrons = input.droplet_diameter_microns ?? 150;
  const dropletMeters = dropletMicrons * 1e-6;
  const stokesRiseVelocityMps =
    (GRAVITY_SI * (waterProps.densityKgM3 - oilDensityKgM3) * dropletMeters * dropletMeters) /
    (18 * waterProps.viscosityPaS);
  const stokesRiseVelocityFpm = stokesRiseVelocityMps * FPM_PER_MPS;

  const turbulenceFactor = input.turbulence_factor ?? preset.defaultTurbulenceFactor;
  const coalescingPlatePack = input.coalescing_plate_pack ?? false;
  const coalescingAreaFactor = coalescingPlatePack
    ? (input.coalescing_area_factor ?? DEFAULT_COALESCING_AREA_FACTOR)
    : 1.0;

  const gravityRequiredSurfaceAreaFt2 = (turbulenceFactor * designFlowCfm) / stokesRiseVelocityFpm;
  const requiredSurfaceAreaFt2 = gravityRequiredSurfaceAreaFt2 / coalescingAreaFactor;

  // 3. IPC §1003.4.2.2 static volume requirement
  const drainedAreaSqft = input.drained_area_sqft ?? 0;
  const ipcMinVolumeFt3 =
    drainedAreaSqft > 0
      ? 6 + Math.ceil(Math.max(0, drainedAreaSqft - 100) / 100)
      : preset.ipcAreaRuleApplies
        ? 6
        : 0;
  const ipcMinVolumeGal = ipcMinVolumeFt3 * GAL_PER_FT3;

  // 4. Retention time, sediment storage & depth geometry
  const sedimentStoragePct = input.sediment_storage_pct ?? preset.defaultSedimentStoragePct;
  const activeFraction = 1 - sedimentStoragePct / 100;
  const minRetentionMin = input.min_retention_min ?? preset.defaultMinRetentionMin;
  const minOilStoragePct = input.min_oil_storage_pct ?? preset.defaultMinOilStoragePct;
  const elevatorOilReservoirGal = input.elevator_oil_reservoir_gal ?? 0;

  const liquidDepthIn = input.liquid_depth_in ?? 36;
  const liquidDepthFt = liquidDepthIn / 12;
  const waterSealIn = input.water_seal_in ?? IPC_MIN_WATER_SEAL_IN;
  const ventDiameterIn = input.vent_diameter_in ?? IPC_MIN_VENT_DIAMETER_IN;
  const aspectRatio = input.aspect_ratio_l_to_w ?? 2.0;

  if (
    input.surface_area_ft2 !== undefined &&
    input.length_ft !== undefined &&
    input.width_ft !== undefined
  ) {
    const product = input.length_ft * input.width_ft;
    if (Math.abs(product - input.surface_area_ft2) / input.surface_area_ft2 > 0.01) {
      throw new OilInterceptorInputError(
        `Conflicting geometry: length_ft * width_ft (${round(product, 2)} ft²) does not match surface_area_ft2 (${input.surface_area_ft2} ft²).`,
      );
    }
  }

  const maxHorizontalVelocityFpm = Math.min(
    API421_VELOCITY_RATIO_LIMIT * stokesRiseVelocityFpm,
    API421_MAX_HORIZONTAL_VELOCITY_FPM,
  );

  // 5. Required volumes by each criterion
  const requiredVolumeForHrtGal = (designFlowGpm * minRetentionMin) / activeFraction;
  const requiredVolumeForStokesGal =
    requiredSurfaceAreaFt2 * Math.max(liquidDepthFt, IPC_MIN_LIQUID_DEPTH_IN / 12) * GAL_PER_FT3;
  const requiredVolumeForOilGal =
    elevatorOilReservoirGal > 0 &&
    (input.provided_oil_storage_gal === undefined || input.provided_oil_storage_gal < elevatorOilReservoirGal)
      ? elevatorOilReservoirGal / (minOilStoragePct / 100)
      : 0;

  const initialGoverning: { readonly basis: OilInterceptorDetail["governingVolumeBasis"]; readonly gal: number } = {
    basis: "ipc_area",
    gal: ipcMinVolumeGal,
  };
  const volumeCandidates: readonly {
    readonly basis: OilInterceptorDetail["governingVolumeBasis"];
    readonly gal: number;
  }[] = [
    initialGoverning,
    { basis: "retention_time", gal: requiredVolumeForHrtGal },
    { basis: "stokes_surface", gal: requiredVolumeForStokesGal },
    { basis: "elevator_oil_reservoir", gal: requiredVolumeForOilGal },
  ];
  const governing = volumeCandidates.reduce((best, cur) => (cur.gal > best.gal ? cur : best), initialGoverning);
  const requiredVolumeGal = governing.gal;

  const recommendedStandardSizeGal = selectStandardSize(
    requiredVolumeGal,
    designFlowCfm,
    liquidDepthFt,
    sedimentStoragePct,
    maxHorizontalVelocityFpm,
    aspectRatio,
  );

  const volumeAutoSelected = input.provided_volume_gal === undefined;
  const evaluatedVolumeGal = input.provided_volume_gal ?? recommendedStandardSizeGal;
  const evaluatedVolumeFt3 = evaluatedVolumeGal / GAL_PER_FT3;

  // 6. Provided geometry, surface area, and horizontal velocity
  const providedSurfaceAreaFt2 =
    input.surface_area_ft2 ??
    (input.length_ft !== undefined && input.width_ft !== undefined
      ? input.length_ft * input.width_ft
      : evaluatedVolumeFt3 / liquidDepthFt);

  let basinWidthFt: number;
  let basinLengthFt: number;
  if (input.width_ft !== undefined && input.length_ft !== undefined) {
    basinWidthFt = input.width_ft;
    basinLengthFt = input.length_ft;
  } else if (input.width_ft !== undefined) {
    basinWidthFt = input.width_ft;
    basinLengthFt = providedSurfaceAreaFt2 / basinWidthFt;
  } else if (input.length_ft !== undefined) {
    basinLengthFt = input.length_ft;
    basinWidthFt = providedSurfaceAreaFt2 / basinLengthFt;
  } else {
    basinWidthFt = Math.sqrt(providedSurfaceAreaFt2 / aspectRatio);
    basinLengthFt = basinWidthFt * aspectRatio;
  }

  const effectiveDepthFt = liquidDepthFt * activeFraction;
  const crossSectionAreaFt2 = basinWidthFt * effectiveDepthFt;
  const horizontalVelocityFpm = designFlowCfm / crossSectionAreaFt2;

  // 7. Retention time & oil holding capacity
  const effectiveLiquidVolumeGal = evaluatedVolumeGal * activeFraction;
  const actualRetentionMin = effectiveLiquidVolumeGal / designFlowGpm;

  const providedOilStorageGal = input.provided_oil_storage_gal ?? evaluatedVolumeGal * (minOilStoragePct / 100);
  if (providedOilStorageGal > evaluatedVolumeGal) {
    throw new OilInterceptorInputError(
      `provided_oil_storage_gal (${providedOilStorageGal} gal) cannot exceed evaluated liquid volume (${evaluatedVolumeGal} gal).`,
    );
  }
  const requiredOilStorageGal = Math.max(
    evaluatedVolumeGal * (minOilStoragePct / 100),
    elevatorOilReservoirGal,
  );

  // 8. Compliance checks
  const volumeOk = evaluatedVolumeGal + 1e-6 >= requiredVolumeGal;
  const depthOk = liquidDepthIn + 1e-6 >= IPC_MIN_LIQUID_DEPTH_IN;
  const waterSealOk = waterSealIn + 1e-6 >= IPC_MIN_WATER_SEAL_IN;
  const retentionOk = actualRetentionMin + 1e-6 >= minRetentionMin;
  const stokesSurfaceOk = providedSurfaceAreaFt2 + 1e-6 >= requiredSurfaceAreaFt2;
  const horizontalVelocityOk = horizontalVelocityFpm <= maxHorizontalVelocityFpm + 1e-6;
  const oilStorageOk = providedOilStorageGal + 1e-6 >= requiredOilStorageGal;
  const ventOk = ventDiameterIn + 1e-6 >= IPC_MIN_VENT_DIAMETER_IN;
  const overallPass =
    volumeOk &&
    depthOk &&
    waterSealOk &&
    retentionOk &&
    stokesSurfaceOk &&
    horizontalVelocityOk &&
    oilStorageOk &&
    ventOk;
  const status: "PASS" | "FAIL" = overallPass ? "PASS" : "FAIL";

  const checkRows: OilInterceptorCheckRow[] = [
    {
      key: "ipc_volume",
      label: "Total liquid capacity",
      provided: `${round(evaluatedVolumeGal, 1)} gal (${round(evaluatedVolumeFt3, 1)} ft³)`,
      required: `>= ${round(requiredVolumeGal, 1)} gal (IPC min ${round(ipcMinVolumeGal, 1)} gal)`,
      pass: volumeOk,
      basis: "IPC §1003.4.2.2 / ASPE Vol. 2",
    },
    {
      key: "liquid_depth",
      label: "Minimum liquid depth",
      provided: `${round(liquidDepthIn, 1)} in (${round(liquidDepthFt, 2)} ft)`,
      required: `>= ${IPC_MIN_LIQUID_DEPTH_IN} in (2.0 ft)`,
      pass: depthOk,
      basis: "IPC §1003.4.2.1",
    },
    {
      key: "water_seal",
      label: "Outlet water seal",
      provided: `${round(waterSealIn, 1)} in`,
      required: `>= ${IPC_MIN_WATER_SEAL_IN} in`,
      pass: waterSealOk,
      basis: "IPC §1003.4.2.1",
    },
    {
      key: "retention_time",
      label: "Hydraulic retention time (net)",
      provided: `${round(actualRetentionMin, 2)} min`,
      required: `>= ${round(minRetentionMin, 1)} min`,
      pass: retentionOk,
      basis: "ASPE Vol. 2",
    },
    {
      key: "stokes_surface",
      label: "Stokes horizontal surface area",
      provided: `${round(providedSurfaceAreaFt2, 2)} ft²`,
      required: `>= ${round(requiredSurfaceAreaFt2, 2)} ft²`,
      pass: stokesSurfaceOk,
      basis: coalescingPlatePack ? "API 421 + CPI" : "API 421 Stokes' Law",
    },
    {
      key: "horizontal_velocity",
      label: "Horizontal flow velocity",
      provided: `${round(horizontalVelocityFpm, 3)} fpm`,
      required: `<= ${round(maxHorizontalVelocityFpm, 3)} fpm`,
      pass: horizontalVelocityOk,
      basis: "API 421 min(15*vt, 3.0 fpm)",
    },
    {
      key: "oil_storage",
      label: "Oil holding capacity",
      provided: `${round(providedOilStorageGal, 1)} gal`,
      required:
        elevatorOilReservoirGal > 0
          ? `>= ${round(requiredOilStorageGal, 1)} gal (elev ${round(elevatorOilReservoirGal, 0)} gal)`
          : `>= ${round(requiredOilStorageGal, 1)} gal (${minOilStoragePct}%)`,
      pass: oilStorageOk,
      basis: elevatorOilReservoirGal > 0 ? "IPC §1003.4.1 / ASME A17.1" : "ASPE Vol. 2",
    },
    {
      key: "vent_size",
      label: "Vent pipe diameter",
      provided: `${round(ventDiameterIn, 2)} in`,
      required: `>= ${IPC_MIN_VENT_DIAMETER_IN} in`,
      pass: ventOk,
      basis: "IPC §1003.4.2.1 / §905",
    },
  ];

  // 9. Warnings & assumptions
  const warnings: string[] = [];
  const issues: CalcIssue[] = [];
  const assumptions: string[] = [
    `Service mode preset: ${preset.label}.`,
    flowSource === "explicit"
      ? `Explicit design inflow ${round(designFlowGpm, 2)} gpm (${round(designFlowCfm, 3)} cfm).`
      : `Derived design inflow ${round(designFlowGpm, 2)} gpm from ${floorDrainCount} floor drain(s) at ${floorDrainEach} gpm, ${hoseCount} hose station(s) at ${hoseEach} gpm, and ${additionalFlow} gpm additional flow.`,
    `Water properties at ${round(waterTempF, 1)} °F: rho_w = ${round(waterProps.densityKgM3, 2)} kg/m³, mu = ${round(waterProps.viscosityPaS * 1000, 4)} cP; oil SG = ${oilSg}; target droplet = ${dropletMicrons} µm; turbulence factor F = ${turbulenceFactor}.`,
    coalescingPlatePack
      ? `Coalescing plate interceptor (CPI) enabled with ${coalescingAreaFactor}x effective projected separation area.`
      : "Gravity separation chamber without coalescing plate media (CPI factor = 1.0).",
    `Sediment storage allowance: ${sedimentStoragePct}% of liquid volume; basin geometry ${round(basinLengthFt, 2)} ft L x ${round(basinWidthFt, 2)} ft W x ${round(liquidDepthFt, 2)} ft liquid depth.`,
  ];

  const pushWarning = (message: string, cite: readonly Citation[]) => {
    warnings.push(message);
    issues.push({ severity: "warning", message, cite });
  };

  if (!volumeOk) {
    pushWarning(
      `Provided liquid volume (${round(evaluatedVolumeGal, 1)} gal) is below required ${round(requiredVolumeGal, 1)} gal; upsize to ${recommendedStandardSizeGal} gal standard commercial separator.`,
      [CITE_IPC_AREA, CITE_HRT],
    );
  }
  if (!depthOk) {
    pushWarning(
      `Liquid depth (${round(liquidDepthIn, 1)} in) is below IPC §1003.4.2.1 minimum 24 in (2.0 ft).`,
      [CITE_IPC_DEPTH],
    );
  }
  if (!waterSealOk) {
    pushWarning(
      `Outlet water seal (${round(waterSealIn, 1)} in) is below IPC §1003.4.2.1 minimum 18 in.`,
      [CITE_IPC_DEPTH],
    );
  }
  if (waterSealIn >= liquidDepthIn) {
    pushWarning(
      `Outlet water seal (${round(waterSealIn, 1)} in) meets or exceeds liquid depth (${round(liquidDepthIn, 1)} in); increase liquid depth to provide bottom baffle clearance.`,
      [CITE_IPC_DEPTH],
    );
  }
  if (!retentionOk) {
    pushWarning(
      `Net hydraulic retention time (${round(actualRetentionMin, 2)} min after ${sedimentStoragePct}% sediment allowance) is below ${minRetentionMin} min minimum; recommend ${recommendedStandardSizeGal} gal separator.`,
      [CITE_HRT],
    );
  }
  if (!stokesSurfaceOk) {
    pushWarning(
      `Horizontal surface area (${round(providedSurfaceAreaFt2, 2)} ft²) is below API 421 Stokes requirement (${round(requiredSurfaceAreaFt2, 2)} ft²); increase separator footprint or add coalescing plate pack.`,
      [CITE_STOKES],
    );
  }
  if (!horizontalVelocityOk) {
    pushWarning(
      `Horizontal flow velocity (${round(horizontalVelocityFpm, 3)} fpm) exceeds API 421 limit (${round(maxHorizontalVelocityFpm, 3)} fpm); widen chamber or upsize to ${recommendedStandardSizeGal} gal.`,
      [CITE_VH],
    );
  }
  if (!oilStorageOk) {
    pushWarning(
      `Oil holding capacity (${round(providedOilStorageGal, 1)} gal) is below required ${round(requiredOilStorageGal, 1)} gal.`,
      elevatorOilReservoirGal > 0 ? [CITE_IPC_ELEV, asmeA171] : [CITE_OIL_STORAGE],
    );
  }
  if (!ventOk) {
    pushWarning(
      `Vent pipe diameter (${round(ventDiameterIn, 2)} in) is below IPC §1003.4.2.1 / §905 minimum 2 in.`,
      [CITE_IPC_VENT],
    );
  }
  if (recommendedStandardSizeGal > 5000) {
    pushWarning(
      `Required capacity exceeds largest standard single commercial unit (5,000 gal); specify parallel separators or a custom engineered precast vault (${recommendedStandardSizeGal} gal).`,
      [CITE_HRT, CITE_STOKES],
    );
  }

  // 10. Step-by-step audit trail
  const steps: CalcStep[] = [
    {
      label: "IPC §1003.4.2.2 Static Volume",
      detail:
        drainedAreaSqft > 0
          ? `Drained floor area ${drainedAreaSqft} ft² -> 6 + ceil(max(0, ${drainedAreaSqft} - 100) / 100) = ${ipcMinVolumeFt3} ft³ (${round(ipcMinVolumeGal, 2)} gal).`
          : `No drained garage floor area entered; IPC baseline static volume = ${ipcMinVolumeFt3} ft³ (${round(ipcMinVolumeGal, 2)} gal).`,
      cite: [CITE_IPC_AREA],
    },
    {
      label: "API 421 Stokes' Law Rise Velocity",
      detail: `At ${waterTempF} °F (rho_w = ${round(waterProps.densityKgM3, 2)} kg/m³, mu = ${round(waterProps.viscosityPaS * 1000, 4)} cP), oil SG ${oilSg}, d = ${dropletMicrons} µm -> v_t = ${round(stokesRiseVelocityFpm, 4)} fpm (${round(stokesRiseVelocityMps, 6)} m/s).`,
      cite: [CITE_STOKES],
    },
    {
      label: "Surface Area & Horizontal Velocity",
      detail: `Q = ${round(designFlowGpm, 2)} gpm (${round(designFlowCfm, 3)} cfm), F = ${turbulenceFactor}${coalescingPlatePack ? `, CPI factor = ${coalescingAreaFactor}x` : ""} -> A_req = ${round(requiredSurfaceAreaFt2, 2)} ft² vs A_prov = ${round(providedSurfaceAreaFt2, 2)} ft²; v_h = ${round(horizontalVelocityFpm, 3)} fpm <= ${round(maxHorizontalVelocityFpm, 3)} fpm.`,
      cite: coalescingPlatePack ? [CITE_STOKES, CITE_COALESCING, CITE_VH] : [CITE_STOKES, CITE_VH],
    },
    {
      label: "Hydraulic Retention & Sediment Allowance",
      detail: `Evaluated volume ${round(evaluatedVolumeGal, 1)} gal (${volumeAutoSelected ? "auto-selected" : "provided"}) with ${sedimentStoragePct}% sediment allowance -> V_eff = ${round(effectiveLiquidVolumeGal, 1)} gal -> HRT = ${round(actualRetentionMin, 2)} min (min ${minRetentionMin} min); governing required volume = ${round(requiredVolumeGal, 2)} gal -> standard size ${recommendedStandardSizeGal} gal.`,
      cite: [CITE_HRT],
    },
    {
      label: "Oil Storage, Depth, Water Seal & Vent",
      detail: `Oil holding ${round(providedOilStorageGal, 1)} gal vs req ${round(requiredOilStorageGal, 1)} gal; liquid depth ${round(liquidDepthIn, 1)} in (min 24 in); water seal ${round(waterSealIn, 1)} in (min 18 in); vent ${round(ventDiameterIn, 2)} in (min 2 in) -> ${status}.`,
      cite: elevatorOilReservoirGal > 0 ? [CITE_IPC_DEPTH, CITE_IPC_VENT, CITE_IPC_ELEV, asmeA171] : [CITE_IPC_DEPTH, CITE_IPC_VENT, CITE_OIL_STORAGE],
    },
  ];

  const detail: OilInterceptorDetail = {
    serviceMode: input.service_mode,
    serviceLabel: preset.label,
    flowSource,
    designFlowGpm: round(designFlowGpm, 3),
    designFlowCfm: round(designFlowCfm, 4),
    drainedAreaSqft: round(drainedAreaSqft, 2),
    ipcMinVolumeFt3: round(ipcMinVolumeFt3, 2),
    ipcMinVolumeGal: round(ipcMinVolumeGal, 2),
    waterTempF: round(waterTempF, 2),
    waterDensityKgM3: round(waterProps.densityKgM3, 3),
    waterViscosityPaS: Number(waterProps.viscosityPaS.toFixed(7)),
    oilSg: round(oilSg, 4),
    oilDensityKgM3: round(oilDensityKgM3, 2),
    dropletDiameterMicrons: round(dropletMicrons, 2),
    turbulenceFactor: round(turbulenceFactor, 3),
    coalescingPlatePack,
    coalescingAreaFactor: round(coalescingAreaFactor, 2),
    stokesRiseVelocityMps: Number(stokesRiseVelocityMps.toFixed(7)),
    stokesRiseVelocityFpm: round(stokesRiseVelocityFpm, 4),
    gravityRequiredSurfaceAreaFt2: round(gravityRequiredSurfaceAreaFt2, 3),
    requiredSurfaceAreaFt2: round(requiredSurfaceAreaFt2, 3),
    providedSurfaceAreaFt2: round(providedSurfaceAreaFt2, 3),
    basinWidthFt: round(basinWidthFt, 3),
    basinLengthFt: round(basinLengthFt, 3),
    liquidDepthIn: round(liquidDepthIn, 2),
    liquidDepthFt: round(liquidDepthFt, 3),
    effectiveDepthFt: round(effectiveDepthFt, 3),
    waterSealIn: round(waterSealIn, 2),
    ventDiameterIn: round(ventDiameterIn, 2),
    crossSectionAreaFt2: round(crossSectionAreaFt2, 3),
    horizontalVelocityFpm: round(horizontalVelocityFpm, 4),
    maxHorizontalVelocityFpm: round(maxHorizontalVelocityFpm, 4),
    sedimentStoragePct: round(sedimentStoragePct, 2),
    minRetentionMin: round(minRetentionMin, 2),
    effectiveLiquidVolumeGal: round(effectiveLiquidVolumeGal, 2),
    actualRetentionMin: round(actualRetentionMin, 3),
    requiredVolumeForHrtGal: round(requiredVolumeForHrtGal, 2),
    requiredVolumeForStokesGal: round(requiredVolumeForStokesGal, 2),
    requiredVolumeForOilGal: round(requiredVolumeForOilGal, 2),
    requiredVolumeGal: round(requiredVolumeGal, 2),
    governingVolumeBasis: governing.basis,
    recommendedStandardSizeGal,
    volumeAutoSelected,
    evaluatedVolumeGal: round(evaluatedVolumeGal, 2),
    evaluatedVolumeFt3: round(evaluatedVolumeFt3, 3),
    minOilStoragePct: round(minOilStoragePct, 2),
    elevatorOilReservoirGal: round(elevatorOilReservoirGal, 2),
    requiredOilStorageGal: round(requiredOilStorageGal, 2),
    providedOilStorageGal: round(providedOilStorageGal, 2),
    checks: {
      volumeOk,
      depthOk,
      waterSealOk,
      retentionOk,
      stokesSurfaceOk,
      horizontalVelocityOk,
      oilStorageOk,
      ventOk,
      overallPass,
    },
    checkRows,
    status,
    warnings,
    assumptions,
  };

  const values: CalcValue[] = [
    { key: "design_flow_gpm", label: "Peak design inflow", value: round(designFlowGpm, 3), unit: "gpm", cite: [CITE_HRT] },
    { key: "ipc_min_volume_ft3", label: "IPC minimum static volume (ft³)", value: round(ipcMinVolumeFt3, 2), unit: "ft3", cite: [CITE_IPC_AREA] },
    { key: "ipc_min_volume_gal", label: "IPC minimum static volume (gal)", value: round(ipcMinVolumeGal, 2), unit: "gal", cite: [CITE_IPC_AREA] },
    { key: "stokes_rise_velocity_fpm", label: "Stokes oil droplet rise velocity", value: round(stokesRiseVelocityFpm, 4), unit: "fpm", cite: [CITE_STOKES] },
    { key: "required_surface_area_ft2", label: "Required horizontal separation area", value: round(requiredSurfaceAreaFt2, 3), unit: "ft2", cite: coalescingPlatePack ? [CITE_STOKES, CITE_COALESCING] : [CITE_STOKES] },
    { key: "provided_surface_area_ft2", label: "Provided horizontal separation area", value: round(providedSurfaceAreaFt2, 3), unit: "ft2", cite: [CITE_STOKES] },
    { key: "horizontal_velocity_fpm", label: "Horizontal flow velocity", value: round(horizontalVelocityFpm, 4), unit: "fpm", cite: [CITE_VH] },
    { key: "max_horizontal_velocity_fpm", label: "Maximum allowable horizontal velocity", value: round(maxHorizontalVelocityFpm, 4), unit: "fpm", cite: [CITE_VH] },
    { key: "effective_liquid_volume_gal", label: "Effective liquid volume (net of sediment)", value: round(effectiveLiquidVolumeGal, 2), unit: "gal", cite: [CITE_HRT] },
    { key: "actual_retention_min", label: "Hydraulic retention time (HRT)", value: round(actualRetentionMin, 3), unit: "min", cite: [CITE_HRT] },
    { key: "required_volume_gal", label: "Governing required liquid volume", value: round(requiredVolumeGal, 2), unit: "gal", cite: [CITE_IPC_AREA, CITE_HRT, CITE_STOKES] },
    { key: "evaluated_volume_gal", label: "Evaluated separator liquid volume", value: round(evaluatedVolumeGal, 2), unit: "gal", cite: [CITE_HRT] },
    { key: "recommended_standard_size_gal", label: "Recommended standard commercial size", value: recommendedStandardSizeGal, unit: "gal", cite: [CITE_IPC_AREA, CITE_HRT, CITE_STOKES] },
    { key: "required_oil_storage_gal", label: "Required oil holding capacity", value: round(requiredOilStorageGal, 2), unit: "gal", cite: elevatorOilReservoirGal > 0 ? [CITE_IPC_ELEV, asmeA171] : [CITE_OIL_STORAGE] },
    { key: "provided_oil_storage_gal", label: "Provided oil holding capacity", value: round(providedOilStorageGal, 2), unit: "gal", cite: [CITE_OIL_STORAGE] },
    { key: "volume_ok", label: "Liquid volume compliant", value: volumeOk, unit: null, cite: [CITE_IPC_AREA, CITE_HRT] },
    { key: "depth_ok", label: "Liquid depth >= 24 in (IPC §1003.4.2.1)", value: depthOk, unit: null, cite: [CITE_IPC_DEPTH] },
    { key: "water_seal_ok", label: "Outlet water seal >= 18 in (IPC §1003.4.2.1)", value: waterSealOk, unit: null, cite: [CITE_IPC_DEPTH] },
    { key: "retention_ok", label: "Hydraulic retention time compliant", value: retentionOk, unit: null, cite: [CITE_HRT] },
    { key: "stokes_surface_ok", label: "Stokes surface area compliant", value: stokesSurfaceOk, unit: null, cite: [CITE_STOKES] },
    { key: "horizontal_velocity_ok", label: "Horizontal flow velocity compliant", value: horizontalVelocityOk, unit: null, cite: [CITE_VH] },
    { key: "oil_storage_ok", label: "Oil holding capacity compliant", value: oilStorageOk, unit: null, cite: elevatorOilReservoirGal > 0 ? [CITE_IPC_ELEV, asmeA171] : [CITE_OIL_STORAGE] },
    { key: "vent_ok", label: "Vent pipe >= 2 in (IPC §1003.4.2.1)", value: ventOk, unit: null, cite: [CITE_IPC_VENT] },
    { key: "overall_pass", label: "All IPC / ASPE / API 421 checks pass", value: overallPass, unit: null, cite: [CITE_IPC_AREA, CITE_IPC_DEPTH, CITE_STOKES] },
    { key: "status", label: "Oil interceptor compliance status", value: status, unit: null, cite: [CITE_IPC_AREA, CITE_IPC_DEPTH, CITE_STOKES] },
  ];

  return { values, steps, issues, detail };
}

export const OIL_INTERCEPTOR_EXAMPLE: OilInterceptorInput = {
  service_mode: "repair_garage",
  drained_area_sqft: 2500,
  design_flow_gpm: 25,
  oil_sg: 0.85,
  water_temp_f: 60,
  droplet_diameter_microns: 150,
  provided_volume_gal: 500,
  liquid_depth_in: 36,
  water_seal_in: 18,
  vent_diameter_in: 2,
};

export const oilInterceptorCalc = defineCalc({
  id: OIL_INTERCEPTOR_CALC_ID,
  version: OIL_INTERCEPTOR_CALC_VERSION,
  domain: "plumbing",
  title: "Sand and oil interceptor sizing (IPC 1003.4 / ASPE Vol. 2 / API 421)",
  summary:
    "IPC §1003.4 static floor-area volume, minimum liquid depth/water seal/vent checks, hydraulic elevator oil reservoir containment, and API 421 Stokes' Law gravity oil-water separation surface area, horizontal flow velocity, and hydraulic retention time sizing.",
  codeFamily: null,
  needsModel: false,
  input: oilInterceptorInputSchema,
  example: OIL_INTERCEPTOR_EXAMPLE,
  references: OIL_INTERCEPTOR_REFERENCES,
  run: (input): CalcOutput<OilInterceptorDetail | null> => {
    try {
      return runOilInterceptor(input);
    } catch (error) {
      if (error instanceof OilInterceptorInputError) {
        return {
          values: [],
          steps: [],
          issues: [{ severity: "error", message: error.message, cite: [CITE_IPC_AREA] }],
          detail: null,
        };
      }
      throw error;
    }
  },
});
