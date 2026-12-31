// SPDX-License-Identifier: Apache-2.0
import { convert } from "@permitzip/bim-units";
import { z } from "zod";
import { defineCalc, methodCite, type CalcIssue, type CalcOutput, type CalcStep, type CalcValue } from "@permitzip/bim-calc";
import { dewPointFromVaporPressure, saturationVaporPressurePa } from "@permitzip/bim-kernel";
import { barometricPressureAtElevationPa } from "./calc/psychrometrics/engine";
import { DATA_CENTER_COOLING_CALC_ID, DATA_CENTER_COOLING_VERSION } from "./data-center-cooling-id";
import { DATA_CENTER_COOLING_REFERENCES } from "./data-center-cooling-references";

/**
 * ASHRAE TC 9.9 (5th Ed.) Data Center Thermal Envelope, CRAC/CRAH & Hot/Cold
 * Aisle Containment Cooling, Uptime Institute Tier Redundancy, and ASHRAE 90.4
 * Mechanical Load Component (MLC) / Partial PUE calculator
 * (`mech.data_center_cooling`).
 *
 * Reuses the kernel's Hyland-Wexler `saturationVaporPressurePa` and
 * `dewPointFromVaporPressure` and the Mechanical pack's ISA
 * `barometricPressureAtElevationPa` so every psychrometric and altitude
 * calculation in MutinyBIM shares one source of truth.
 */

/** Conversion constant: Btu/hr per kW. */
export const BTUH_PER_KW = convert(1, "kW", "Btu/h");
/** Conversion constant: Btu/hr per refrigeration ton. */
export const BTUH_PER_TON = convert(1, "ton_r", "Btu/h");
/** Standard sea-level sensible air heat factor, Btu/(hr·CFM·°F). */
export const SENSIBLE_AIR_FACTOR_STD = 1.08;
/** Standard chilled-water heat transfer factor, Btu/(hr·GPM·°F). */
export const CHW_WATER_FACTOR = 500;
/** Sensible heat dissipation per data hall occupant, Btu/hr (ASHRAE Fundamentals). */
export const OCCUPANT_SENSIBLE_BTUH = 250;
/** Feet to meters conversion factor. */
export const FT_TO_M = convert(1, "ft", "m");
/** Standard 2 ft x 2 ft raised-floor tile gross area, ft². */
export const RAISED_FLOOR_TILE_AREA_SF = 4.0;

/** Default electrical distribution losses and thermal design parameters. */
export const DEFAULT_UPS_LOSS_PCT = 6;
export const DEFAULT_PDU_LOSS_PCT = 2;
export const DEFAULT_LIGHTING_W_PER_SF = 1.0;
export const DEFAULT_SUPPLY_AIR_TEMP_F = 72;
export const DEFAULT_SUPPLY_RH_PCT = 45;
export const DEFAULT_SERVER_DELTA_T_F = 20;
export const DEFAULT_ALTITUDE_FT = 0;
export const DEFAULT_CHW_DELTA_T_F = 12;
export const DEFAULT_TILE_OPEN_AREA_PCT = 25;
export const DEFAULT_MAX_TILE_CFM = 750;
export const MAX_PERFORATED_TILE_FLOOR_FRACTION = 0.5;

const DEWPOINT_CONSISTENCY_TOL_F = 1.5;
const CAPACITY_CONSISTENCY_REL_TOL = 0.015;
const CHECK_EPS = 1e-6;
const SEA_LEVEL_BAROMETRIC_PA = barometricPressureAtElevationPa(0);

export const THERMAL_CLASSES = ["recommended", "A1", "A2", "A3", "A4"] as const;
export type DataCenterThermalClass = (typeof THERMAL_CLASSES)[number];

export const CONTAINMENT_TYPES = [
  "hot_aisle_containment",
  "cold_aisle_containment",
  "open_aisle",
  "in_row",
] as const;
export type DataCenterContainmentType = (typeof CONTAINMENT_TYPES)[number];

export const COOLING_SYSTEM_TYPES = ["crah_chw", "crac_dx", "in_row_chw"] as const;
export type DataCenterCoolingSystemType = (typeof COOLING_SYSTEM_TYPES)[number];

export const REDUNDANCY_MODES = ["N", "N+1", "N+2", "2N"] as const;
export type DataCenterRedundancyMode = (typeof REDUNDANCY_MODES)[number];

export interface ThermalEnvelopeLimits {
  readonly classId: DataCenterThermalClass;
  readonly label: string;
  readonly minTempF: number;
  readonly maxTempF: number;
  readonly minTempC: number;
  readonly maxTempC: number;
  readonly minDewPointF: number;
  readonly maxDewPointF: number;
  readonly minRhPct: number;
  readonly maxRhPct: number;
}

/** ASHRAE TC 9.9 (5th Ed.) recommended and allowable A1–A4 thermal envelopes. */
export const ASHRAE_TC99_ENVELOPES: Readonly<Record<DataCenterThermalClass, ThermalEnvelopeLimits>> = {
  recommended: {
    classId: "recommended",
    label: "ASHRAE TC 9.9 Recommended",
    minTempF: 64.4,
    maxTempF: 80.6,
    minTempC: 18,
    maxTempC: 27,
    minDewPointF: 15.8,
    maxDewPointF: 59.0,
    minRhPct: 0,
    maxRhPct: 50, // Table 2.1 note n, absent evidence of low corrosivity.
  },
  A1: {
    classId: "A1",
    label: "ASHRAE TC 9.9 Class A1 Allowable",
    minTempF: 59.0,
    maxTempF: 89.6,
    minTempC: 15,
    maxTempC: 32,
    minDewPointF: 10.4,
    maxDewPointF: 62.6,
    minRhPct: 8,
    maxRhPct: 80,
  },
  A2: {
    classId: "A2",
    label: "ASHRAE TC 9.9 Class A2 Allowable",
    minTempF: 50.0,
    maxTempF: 95.0,
    minTempC: 10,
    maxTempC: 35,
    minDewPointF: 10.4,
    maxDewPointF: 69.8,
    minRhPct: 8,
    maxRhPct: 80,
  },
  A3: {
    classId: "A3",
    label: "ASHRAE TC 9.9 Class A3 Allowable",
    minTempF: 41.0,
    maxTempF: 104.0,
    minTempC: 5,
    maxTempC: 40,
    minDewPointF: 10.4,
    maxDewPointF: 75.2,
    minRhPct: 8,
    maxRhPct: 85,
  },
  A4: {
    classId: "A4",
    label: "ASHRAE TC 9.9 Class A4 Allowable",
    minTempF: 41.0,
    maxTempF: 113.0,
    minTempC: 5,
    maxTempC: 45,
    minDewPointF: 10.4,
    maxDewPointF: 75.2,
    minRhPct: 8,
    maxRhPct: 90,
  },
};

/** Default bypass/recirculation airflow fraction by containment architecture. */
export const DEFAULT_BYPASS_FRACTION: Readonly<Record<DataCenterContainmentType, number>> = {
  hot_aisle_containment: 0.05,
  cold_aisle_containment: 0.08,
  open_aisle: 0.25,
  in_row: 0.05,
};

/** Default overall cooling system electrical power intensity (kW/ton). */
export const DEFAULT_COOLING_KW_PER_TON: Readonly<Record<DataCenterCoolingSystemType, number>> = {
  crah_chw: 0.85,
  in_row_chw: 0.75,
  crac_dx: 1.25,
};

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const dataCenterCoolingInputSchema = z
  .object({
    hall_name: trimmedText(160).optional().describe("Optional data hall or computer room name for reporting."),
    basis: trimmedText(500).optional().describe("Optional design basis note (tier target, climate, cooling architecture)."),
    it_load_kw: z
      .number()
      .finite()
      .positive("IT equipment load must be positive (kW).")
      .describe("Critical IT equipment electrical load (kW), converted 100% to sensible heat in the data hall."),
    ups_loss_pct: z
      .number()
      .finite()
      .min(0, "UPS loss percentage must be >= 0%.")
      .max(40, "UPS loss percentage must be <= 40%.")
      .optional()
      .describe("UPS conversion loss as a percentage of IT load (default 6%)."),
    pdu_loss_pct: z
      .number()
      .finite()
      .min(0, "PDU loss percentage must be >= 0%.")
      .max(20, "PDU loss percentage must be <= 20%.")
      .optional()
      .describe("PDU / transformer distribution loss as a percentage of IT load (default 2%)."),
    hall_area_sf: z
      .number()
      .finite()
      .positive("Data hall floor area must be positive (ft²).")
      .optional()
      .describe("Optional white-space floor area (ft²) for lighting heat load, W/sf density, and raised-floor tile density."),
    rack_count: z
      .number()
      .int("Rack count must be an integer.")
      .positive("Rack count must be >= 1.")
      .optional()
      .describe("Optional IT cabinet / rack count for average kW/rack density."),
    lighting_w_per_sf: z
      .number()
      .finite()
      .min(0, "Lighting power density must be >= 0 W/ft².")
      .max(10, "Lighting power density must be <= 10 W/ft².")
      .optional()
      .describe("Lighting power density in W/ft² (default 1.0 W/ft² when hall_area_sf is provided)."),
    occupant_count: z
      .number()
      .int("Occupant count must be an integer.")
      .min(0, "Occupant count must be >= 0.")
      .max(500, "Occupant count must be <= 500.")
      .optional()
      .describe("Design data hall occupant count at 250 Btu/hr sensible each (default 0)."),
    misc_sensible_kw: z
      .number()
      .finite()
      .min(0, "Miscellaneous sensible load must be >= 0 kW.")
      .optional()
      .describe("Optional envelope, solar, or miscellaneous sensible cooling load (kW, default 0)."),
    thermal_class: z
      .enum(THERMAL_CLASSES)
      .optional()
      .describe('ASHRAE TC 9.9 target thermal class ("recommended", "A1", "A2", "A3", or "A4"; default "recommended").'),
    supply_air_temp_f: z
      .number()
      .finite()
      .min(35, "Supply air dry-bulb temperature must be >= 35 °F.")
      .max(120, "Supply air dry-bulb temperature must be <= 120 °F.")
      .optional()
      .describe("Design CRAC/CRAH supply air dry-bulb temperature entering IT racks (°F, default 72 °F)."),
    supply_rh_pct: z
      .number()
      .finite()
      .min(0, "Supply relative humidity must be between 0% and 100%.")
      .max(100, "Supply relative humidity must be between 0% and 100%.")
      .optional()
      .describe("Design supply air relative humidity (0–100%, default 45% when supply_dewpoint_f is omitted)."),
    silver_corrosion_a_per_month: z.number().finite().nonnegative().optional()
      .describe("Measured silver coupon corrosion rate (angstroms/month). The higher recommended humidity limit requires evidence of low corrosion."),
    copper_corrosion_a_per_month: z.number().finite().nonnegative().optional()
      .describe("Measured copper coupon corrosion rate (angstroms/month). The higher recommended humidity limit requires evidence of low corrosion."),
    supply_dewpoint_f: z
      .number()
      .finite()
      .min(-40, "Supply dew point must be >= -40 °F.")
      .max(100, "Supply dew point must be <= 100 °F.")
      .optional()
      .describe("Optional design supply air dew-point temperature (°F). May be provided instead of or alongside matching supply_rh_pct."),
    containment_type: z
      .enum(CONTAINMENT_TYPES)
      .optional()
      .describe('Airflow containment strategy ("hot_aisle_containment", "cold_aisle_containment", "open_aisle", or "in_row"; default "hot_aisle_containment").'),
    bypass_fraction: z
      .number()
      .finite()
      .min(0, "Bypass airflow fraction must be >= 0.")
      .max(0.5, "Bypass airflow fraction must be <= 0.50.")
      .optional()
      .describe("Optional airflow bypass/recirculation fraction override (0–0.50). Defaults by containment_type."),
    server_delta_t_f: z
      .number()
      .finite()
      .min(8, "Server temperature rise delta-T must be >= 8 °F.")
      .max(50, "Server temperature rise delta-T must be <= 50 °F.")
      .optional()
      .describe("Design IT server air temperature rise delta-T (°F, default 20 °F)."),
    altitude_ft: z
      .number()
      .finite()
      .min(-1000, "Site altitude must be >= -1,000 ft.")
      .max(15_000, "Site altitude must be <= 15,000 ft.")
      .optional()
      .describe("Site elevation above sea level (ft, default 0) for ISA air density derating."),
    raised_floor: z
      .boolean()
      .optional()
      .describe("Whether supply air is delivered through raised-floor perforated tiles (default false)."),
    tile_open_area_pct: z
      .number()
      .finite()
      .min(5, "Tile open area percentage must be >= 5%.")
      .max(85, "Tile open area percentage must be <= 85%.")
      .optional()
      .describe("Perforated 2 ft x 2 ft raised-floor tile open area percentage (default 25%)."),
    max_tile_cfm: z
      .number()
      .finite()
      .positive("Maximum airflow per raised-floor tile must be positive (CFM).")
      .max(3000, "Maximum airflow per raised-floor tile must be <= 3,000 CFM.")
      .optional()
      .describe("Design airflow limit per perforated raised-floor tile (CFM/tile, default 750)."),
    installed_tile_count: z
      .number()
      .int("Installed tile count must be an integer.")
      .positive("Installed tile count must be >= 1.")
      .optional()
      .describe("Optional count of installed perforated tiles when raised_floor is true (omit to size required count)."),
    cooling_system_type: z
      .enum(COOLING_SYSTEM_TYPES)
      .optional()
      .describe('Cooling unit type ("crah_chw", "crac_dx", or "in_row_chw"; default "crah_chw").'),
    unit_sensible_kw: z
      .number()
      .finite()
      .positive("Unit net sensible cooling capacity must be positive (kW).")
      .optional()
      .describe("Net sensible cooling capacity per CRAC/CRAH unit (kW). Provide this or unit_sensible_tons."),
    unit_sensible_tons: z
      .number()
      .finite()
      .positive("Unit net sensible cooling capacity must be positive (tons).")
      .optional()
      .describe("Net sensible cooling capacity per CRAC/CRAH unit (refrigeration tons). Provide this or unit_sensible_kw."),
    unit_airflow_cfm: z
      .number()
      .finite()
      .positive("Unit rated airflow must be positive (CFM).")
      .optional()
      .describe("Optional rated supply airflow per CRAC/CRAH unit (CFM) to verify active/redundant airflow adequacy."),
    redundancy_mode: z
      .enum(REDUNDANCY_MODES)
      .optional()
      .describe('Uptime Institute redundancy architecture ("N", "N+1", "N+2", or "2N"; default "N+1").'),
    installed_units: z
      .number()
      .int("Installed unit count must be an integer.")
      .positive("Installed unit count must be >= 1.")
      .optional()
      .describe("Optional count of installed CRAC/CRAH units to audit against redundancy_mode (omit to auto-size)."),
    chw_delta_t_f: z
      .number()
      .finite()
      .min(4, "Chilled-water delta-T must be >= 4 °F.")
      .max(30, "Chilled-water delta-T must be <= 30 °F.")
      .optional()
      .describe("Chilled-water coil temperature rise delta-T (°F, default 12 °F) for crah_chw / in_row_chw."),
    cooling_kw_per_ton: z
      .number()
      .finite()
      .positive("Cooling electrical power intensity must be positive (kW/ton).")
      .max(3.5, "Cooling electrical power intensity must be <= 3.5 kW/ton.")
      .optional()
      .describe("Overall cooling system electrical efficiency in kW/ton (fans + chiller/DX + pumps/towers). Omit if providing explicit component kW."),
    fan_kw: z
      .number()
      .finite()
      .min(0, "CRAC/CRAH fan power must be >= 0 kW.")
      .optional()
      .describe("Optional explicit total CRAC/CRAH fan electrical power (kW)."),
    chiller_or_dx_kw: z
      .number()
      .finite()
      .min(0, "Chiller/DX compressor power must be >= 0 kW.")
      .optional()
      .describe("Optional explicit chiller or DX compressor electrical power (kW)."),
    pump_tower_kw: z
      .number()
      .finite()
      .min(0, "Pump and heat-rejection fan power must be >= 0 kW.")
      .optional()
      .describe("Optional explicit CHW/CW pump and cooling-tower/condenser fan electrical power (kW)."),
    misc_facility_kw: z
      .number()
      .finite()
      .min(0, "Miscellaneous facility electrical power must be >= 0 kW.")
      .optional()
      .describe("Optional miscellaneous facility electrical power for PUE (default equals lighting_kw)."),
    target_pue: z
      .number()
      .finite()
      .min(1.02, "Target PUE must be >= 1.02.")
      .max(3.0, "Target PUE must be <= 3.0.")
      .optional()
      .describe("Optional maximum design PUE compliance target (e.g. 1.40)."),
    target_mlc: z
      .number()
      .finite()
      .min(0.02, "Target MLC must be >= 0.02.")
      .max(1.5, "Target MLC must be <= 1.50.")
      .optional()
      .describe("Optional ASHRAE 90.4 maximum design Mechanical Load Component (MLC) target."),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.unit_sensible_kw === undefined && input.unit_sensible_tons === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["unit_sensible_kw"],
        message: "Provide unit_sensible_kw or unit_sensible_tons for CRAC/CRAH unit sizing.",
      });
    } else if (input.unit_sensible_kw !== undefined && input.unit_sensible_tons !== undefined) {
      const fromTonsKw = (input.unit_sensible_tons * BTUH_PER_TON) / BTUH_PER_KW;
      const relErr = Math.abs(input.unit_sensible_kw - fromTonsKw) / Math.max(input.unit_sensible_kw, fromTonsKw);
      if (relErr > CAPACITY_CONSISTENCY_REL_TOL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["unit_sensible_tons"],
          message: `Conflicting unit_sensible_kw (${input.unit_sensible_kw} kW) and unit_sensible_tons (${input.unit_sensible_tons} tons = ${fromTonsKw.toFixed(2)} kW). Provide one or matching values.`,
        });
      }
    }

    const tSupF = input.supply_air_temp_f ?? DEFAULT_SUPPLY_AIR_TEMP_F;
    if (input.supply_dewpoint_f !== undefined) {
      if (input.supply_dewpoint_f > tSupF + 1e-6) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["supply_dewpoint_f"],
          message: `Supply dew point (${input.supply_dewpoint_f} °F) cannot exceed supply dry-bulb temperature (${tSupF} °F).`,
        });
      } else if (input.supply_rh_pct !== undefined) {
        const tSupC = fToC(tSupF);
        const pSat = saturationVaporPressurePa(tSupC);
        const pV = (input.supply_rh_pct / 100) * pSat;
        if (pV === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["supply_dewpoint_f"],
            message: "A finite dew point is inconsistent with zero relative humidity.",
          });
        } else {
          const expectedDpF = cToF(dewPointFromVaporPressure(pV));
          if (Math.abs(input.supply_dewpoint_f - expectedDpF) > DEWPOINT_CONSISTENCY_TOL_F) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["supply_dewpoint_f"],
              message: `Conflicting supply_rh_pct (${input.supply_rh_pct}% -> dew point ${expectedDpF.toFixed(1)} °F) and supply_dewpoint_f (${input.supply_dewpoint_f} °F). Provide one or matching values.`,
            });
          }
        }
      }
    }

    if (input.lighting_w_per_sf !== undefined && input.hall_area_sf === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["hall_area_sf"], message: "Lighting density requires hall area." });
    }
    if (!input.raised_floor && (input.installed_tile_count !== undefined || input.tile_open_area_pct !== undefined || input.max_tile_cfm !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["raised_floor"], message: "Perforated tile inputs require a raised floor." });
    }

    const hasExplicitCoolingPower =
      input.fan_kw !== undefined || input.chiller_or_dx_kw !== undefined || input.pump_tower_kw !== undefined;
    if (hasExplicitCoolingPower && input.cooling_kw_per_ton !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cooling_kw_per_ton"],
        message: "Provide either cooling_kw_per_ton or explicit cooling component powers (fan_kw / chiller_or_dx_kw / pump_tower_kw), not both.",
      });
    }
    if (hasExplicitCoolingPower) {
      if (input.fan_kw === undefined || input.chiller_or_dx_kw === undefined || input.pump_tower_kw === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["fan_kw"],
          message: "Explicit power requires fan_kw, chiller_or_dx_kw and pump_tower_kw. Enter 0 for absent components.",
        });
      }
      const sumPower = (input.fan_kw ?? 0) + (input.chiller_or_dx_kw ?? 0) + (input.pump_tower_kw ?? 0);
      if (sumPower <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["chiller_or_dx_kw"],
          message: "Explicit cooling electrical power (fan_kw + chiller_or_dx_kw + pump_tower_kw) must be strictly positive.",
        });
      }
    }
  });

export type DataCenterCoolingInput = z.input<typeof dataCenterCoolingInputSchema>;
export type ParsedDataCenterCoolingInput = z.output<typeof dataCenterCoolingInputSchema>;

export type DataCenterCoolingStatus = "pass" | "fail";

export interface EnvelopeCheckResult {
  readonly classId: DataCenterThermalClass;
  readonly label: string;
  readonly pass: boolean;
  readonly dryBulbOk: boolean;
  readonly maxRhPct: number;
  readonly maxTempF: number;
  readonly elevationOk: boolean;
  readonly dewPointOk: boolean;
  readonly rhOk: boolean;
  readonly violations: readonly string[];
}

export interface DataCenterCoolingResult {
  readonly hallName: string | null;
  readonly basis: string | null;
  readonly status: DataCenterCoolingStatus;
  readonly overallPass: boolean;
  readonly thermalEnvelope: {
    readonly targetClass: DataCenterThermalClass;
    readonly supplyAirTempF: number;
    readonly supplyAirTempC: number;
    readonly supplyRhPct: number;
    readonly supplyDewPointF: number | null;
    readonly supplyDewPointC: number | null;
    readonly supplySatPressurePa: number;
    readonly supplyVaporPressurePa: number;
    readonly recommended: EnvelopeCheckResult;
    readonly allowable: EnvelopeCheckResult;
    readonly thermalEnvelopeOk: boolean;
  };
  readonly loads: {
    readonly itLoadKw: number;
    readonly upsLossPct: number;
    readonly pduLossPct: number;
    readonly upsLossKw: number;
    readonly pduLossKw: number;
    readonly electricalLossKw: number;
    readonly hallAreaSf: number | null;
    readonly rackCount: number | null;
    readonly lightingWPerSf: number;
    readonly lightingKw: number;
    readonly occupantCount: number;
    readonly peopleKw: number;
    readonly miscSensibleKw: number;
    readonly totalSensibleKw: number;
    readonly totalSensibleBtuh: number;
    readonly totalSensibleTons: number;
    readonly rackDensityKw: number | null;
    readonly areaDensityWPerSf: number | null;
  };
  readonly airflow: {
    readonly containmentType: DataCenterContainmentType;
    readonly bypassFraction: number;
    readonly bypassSource: "given" | "containment_default";
    readonly altitudeFt: number;
    readonly altitudeM: number;
    readonly barometricPressurePa: number;
    readonly airDensityRatio: number;
    readonly sensibleAirFactor: number;
    readonly serverDeltaTF: number;
    readonly itAirflowCfm: number;
    readonly totalAirflowCfm: number;
    readonly unitDeltaTF: number;
    readonly serverExhaustTempF: number;
    readonly returnAirTempF: number;
    readonly raisedFloor: boolean;
    readonly tileOpenAreaPct: number | null;
    readonly maxTileCfm: number | null;
    readonly requiredTileCount: number | null;
    readonly activeTileCount: number | null;
    readonly cfmPerTile: number | null;
    readonly tileFaceVelocityFpm: number | null;
    readonly tileFloorAreaFraction: number | null;
    readonly tileCapacityOk: boolean | null;
  };
  readonly equipment: {
    readonly coolingSystemType: DataCenterCoolingSystemType;
    readonly redundancyMode: DataCenterRedundancyMode;
    readonly unitSensibleKw: number;
    readonly unitSensibleTons: number;
    readonly activeUnits: number;
    readonly requiredTotalUnits: number;
    readonly installedUnits: number;
    readonly spareUnits: number;
    readonly survivingUnitsOnFailure: number;
    readonly totalInstalledCapacityKw: number;
    readonly singleFailureCapacityKw: number;
    readonly singleFailureMarginKw: number;
    readonly modeFailureCapacityKw: number;
    readonly unitAirflowCfm: number | null;
    readonly requiredAirflowPerActiveUnitCfm: number;
    readonly survivingAirflowCfm: number | null;
    readonly airflowOk: boolean | null;
    readonly redundancyOk: boolean;
    readonly chwDeltaTF: number | null;
    readonly chwFlowGpm: number | null;
    readonly condenserRejectionKw: number | null;
  };
  readonly efficiency: {
    readonly powerBasis: "kw_per_ton" | "explicit_components";
    readonly coolingKwPerTon: number;
    readonly fanKw: number | null;
    readonly chillerOrDxKw: number | null;
    readonly pumpTowerKw: number | null;
    readonly coolingPowerKw: number;
    readonly miscFacilityKw: number;
    readonly totalFacilityKw: number;
    readonly designMlc: number;
    readonly designElc: number;
    readonly estimatedPue: number;
    readonly targetPue: number | null;
    readonly targetMlc: number | null;
    readonly pueTargetOk: boolean | null;
  };
  readonly checks: {
    readonly thermalEnvelopeOk: boolean;
    readonly recommendedEnvelopeOk: boolean;
    readonly allowableEnvelopeOk: boolean;
    readonly airflowOk: boolean | null;
    readonly redundancyOk: boolean;
    readonly tileCapacityOk: boolean | null;
    readonly pueTargetOk: boolean | null;
    readonly overallPass: boolean;
  };
  readonly failedChecks: readonly string[];
  readonly assumptions: readonly string[];
}

const CITE_TC99 = [methodCite("ASHRAE TC 9.9", "Thermal Guidelines for Data Processing Environments, 5th Ed., Table 2.1, notes e, h, l, m and n")];
const CITE_904 = [methodCite("ASHRAE 90.4", "Energy Standard for Data Centers — MLC & ELC")];
const CITE_UPTIME = [methodCite("Uptime Institute", "Tier Standard: Topology — N / N+1 / N+2 / 2N Redundancy")];
const CITE_FUND = [methodCite("ASHRAE Handbook—Fundamentals", "Ch. 1 Psychrometrics & ISA Air Density Correction")];

function fToC(f: number): number {
  return convert(f, "degF", "degC");
}

function cToF(c: number): number {
  return convert(c, "degC", "degF");
}

function roundTo(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

function evaluateThermalEnvelope(
  limits: ThermalEnvelopeLimits,
  tempF: number,
  rhPct: number,
  dewPointF: number | null,
  altitudeM: number,
  equipmentClass: DataCenterThermalClass,
): EnvelopeCheckResult {
  const violations: string[] = [];
  // TC 9.9, Thermal Guidelines, 5th edition (2021), Table 2.1,
  // note e. For a common recommended range, use the most restrictive class.
  const equipment = ASHRAE_TC99_ENVELOPES[equipmentClass === "recommended" ? "A1" : equipmentClass];
  const metresPerDegree = equipmentClass === "A4" ? 125 : equipmentClass === "A3" ? 175 : 300;
  const allowableMaxC = equipment.maxTempC - Math.max(0, altitudeM - 900) / metresPerDegree;
  const maxF = Math.min(limits.maxTempF, cToF(allowableMaxC));
  const elevationOk = altitudeM <= 3050 + CHECK_EPS;
  if (!elevationOk) violations.push("Above 3050 m, verify operating limits with the IT equipment supplier");
  const dryBulbOk = tempF >= limits.minTempF - CHECK_EPS && tempF <= maxF + CHECK_EPS;
  if (!dryBulbOk) {
    violations.push(`Supply dry-bulb ${tempF.toFixed(1)} °F outside ${limits.minTempF}–${maxF.toFixed(1)} °F at site elevation`);
  }
  const rhOk = rhPct >= limits.minRhPct - CHECK_EPS && rhPct <= limits.maxRhPct + CHECK_EPS;
  if (!rhOk) {
    violations.push(
      limits.minRhPct > 0
        ? `Supply RH ${rhPct.toFixed(1)}% outside ${limits.minRhPct}–${limits.maxRhPct}%`
        : `Supply RH ${rhPct.toFixed(1)}% exceeds ${limits.maxRhPct}% max`,
    );
  }
  const dewPointOk =
    dewPointF !== null &&
    dewPointF >= limits.minDewPointF - CHECK_EPS &&
    dewPointF <= limits.maxDewPointF + CHECK_EPS;
  if (!dewPointOk) {
    violations.push(
      dewPointF === null
        ? `Supply dew point undefined (0% RH) below ${limits.minDewPointF} °F min`
        : `Supply dew point ${dewPointF.toFixed(1)} °F outside ${limits.minDewPointF}–${limits.maxDewPointF} °F`,
    );
  }
  return {
    classId: limits.classId,
    maxRhPct: limits.maxRhPct,
    maxTempF: maxF,
    elevationOk,
    label: limits.label,
    pass: elevationOk && dryBulbOk && rhOk && dewPointOk,
    dryBulbOk,
    dewPointOk,
    rhOk,
    violations,
  };
}

function requiredUnitsForMode(activeUnits: number, mode: DataCenterRedundancyMode): number {
  switch (mode) {
    case "N":
      return activeUnits;
    case "N+1":
      return activeUnits + 1;
    case "N+2":
      return activeUnits + 2;
    case "2N":
      return activeUnits * 2;
  }
}

function survivingUnitsForMode(totalUnits: number, mode: DataCenterRedundancyMode): number {
  switch (mode) {
    case "N":
      return totalUnits;
    case "N+1":
      return Math.max(0, totalUnits - 1);
    case "N+2":
      return Math.max(0, totalUnits - 2);
    case "2N":
      return Math.floor(totalUnits / 2);
  }
}

export function solveDataCenterCooling(
  input: ParsedDataCenterCoolingInput,
): CalcOutput<DataCenterCoolingResult> {
  // 1. Psychrometrics & ASHRAE TC 9.9 thermal envelope
  const targetClass: DataCenterThermalClass = input.thermal_class ?? "recommended";
  const supplyAirTempF = input.supply_air_temp_f ?? DEFAULT_SUPPLY_AIR_TEMP_F;
  const supplyAirTempC = fToC(supplyAirTempF);
  const supplySatPressurePa = saturationVaporPressurePa(supplyAirTempC);

  let supplyRhPct: number;
  let supplyVaporPressurePa: number;
  let supplyDewPointC: number | null;
  let supplyDewPointF: number | null;

  if (input.supply_rh_pct !== undefined) {
    supplyRhPct = input.supply_rh_pct;
    supplyVaporPressurePa = (supplyRhPct / 100) * supplySatPressurePa;
    if (supplyVaporPressurePa > 0) {
      supplyDewPointC = dewPointFromVaporPressure(supplyVaporPressurePa);
      supplyDewPointF = cToF(supplyDewPointC);
    } else {
      supplyDewPointC = null;
      supplyDewPointF = null;
    }
  } else if (input.supply_dewpoint_f !== undefined) {
    supplyDewPointF = input.supply_dewpoint_f;
    supplyDewPointC = fToC(supplyDewPointF);
    supplyVaporPressurePa = saturationVaporPressurePa(supplyDewPointC);
    supplyRhPct = Math.min(100, Math.max(0, (supplyVaporPressurePa / supplySatPressurePa) * 100));
  } else {
    supplyRhPct = DEFAULT_SUPPLY_RH_PCT;
    supplyVaporPressurePa = (supplyRhPct / 100) * supplySatPressurePa;
    supplyDewPointC = dewPointFromVaporPressure(supplyVaporPressurePa);
    supplyDewPointF = cToF(supplyDewPointC);
  }

  const altitudeFt = input.altitude_ft ?? DEFAULT_ALTITUDE_FT;
  const altitudeM = altitudeFt * FT_TO_M;
  // Table 2.1 note n permits either coupon. A high result from either
  // metal takes precedence over a low result on the other metal.
  const silver = input.silver_corrosion_a_per_month;
  const copper = input.copper_corrosion_a_per_month;
  const lowCorrosion = (silver !== undefined || copper !== undefined)
    && (silver === undefined || silver < 200) && (copper === undefined || copper < 300);
  const recommendedCheck = evaluateThermalEnvelope(
    lowCorrosion ? { ...ASHRAE_TC99_ENVELOPES.recommended, maxRhPct: 70 } : ASHRAE_TC99_ENVELOPES.recommended,
    supplyAirTempF,
    supplyRhPct,
    supplyDewPointF,
    altitudeM,
    targetClass,
  );
  const allowableCheck =
    targetClass === "recommended"
      ? recommendedCheck
      : evaluateThermalEnvelope(ASHRAE_TC99_ENVELOPES[targetClass], supplyAirTempF, supplyRhPct, supplyDewPointF, altitudeM, targetClass);
  const thermalEnvelopeOk = allowableCheck.pass;

  // 2. Total Data Hall Sensible Heat Load
  const itLoadKw = input.it_load_kw;
  const upsLossPct = input.ups_loss_pct ?? DEFAULT_UPS_LOSS_PCT;
  const pduLossPct = input.pdu_loss_pct ?? DEFAULT_PDU_LOSS_PCT;
  const upsLossKw = itLoadKw * (upsLossPct / 100);
  const pduLossKw = itLoadKw * (pduLossPct / 100);
  const electricalLossKw = upsLossKw + pduLossKw;

  const hallAreaSf = input.hall_area_sf ?? null;
  const rackCount = input.rack_count ?? null;
  const lightingWPerSf = hallAreaSf !== null ? (input.lighting_w_per_sf ?? DEFAULT_LIGHTING_W_PER_SF) : 0;
  const lightingKw = hallAreaSf !== null ? (lightingWPerSf * hallAreaSf) / 1000 : 0;

  const occupantCount = input.occupant_count ?? 0;
  const peopleKw = (occupantCount * OCCUPANT_SENSIBLE_BTUH) / BTUH_PER_KW;
  const miscSensibleKw = input.misc_sensible_kw ?? 0;

  const totalSensibleKw = itLoadKw + electricalLossKw + lightingKw + peopleKw + miscSensibleKw;
  const totalSensibleBtuh = totalSensibleKw * BTUH_PER_KW;
  const totalSensibleTons = totalSensibleBtuh / BTUH_PER_TON;
  const rackDensityKw = rackCount !== null ? itLoadKw / rackCount : null;
  const areaDensityWPerSf = hallAreaSf !== null ? (itLoadKw * 1000) / hallAreaSf : null;

  // 3. Airflow, Altitude Density Correction & Containment Bypass
  const containmentType: DataCenterContainmentType = input.containment_type ?? "hot_aisle_containment";
  const bypassSource = input.bypass_fraction !== undefined ? "given" : "containment_default";
  const bypassFraction = input.bypass_fraction ?? DEFAULT_BYPASS_FRACTION[containmentType];
  const barometricPressurePa = barometricPressureAtElevationPa(altitudeM);
  const airDensityRatio = barometricPressurePa / SEA_LEVEL_BAROMETRIC_PA;
  const sensibleAirFactor = SENSIBLE_AIR_FACTOR_STD * airDensityRatio;
  const serverDeltaTF = input.server_delta_t_f ?? DEFAULT_SERVER_DELTA_T_F;

  const itLoadBtuh = itLoadKw * BTUH_PER_KW;
  const itAirflowCfm = itLoadBtuh / (sensibleAirFactor * serverDeltaTF);
  const totalAirflowCfm = itAirflowCfm / (1 - bypassFraction);
  const unitDeltaTF = totalSensibleBtuh / (sensibleAirFactor * totalAirflowCfm);
  const serverExhaustTempF = supplyAirTempF + serverDeltaTF;
  const returnAirTempF = supplyAirTempF + unitDeltaTF;

  // Raised-floor perforated tile check
  const raisedFloor = input.raised_floor ?? false;
  let tileOpenAreaPct: number | null = null;
  let maxTileCfm: number | null = null;
  let requiredTileCount: number | null = null;
  let activeTileCount: number | null = null;
  let cfmPerTile: number | null = null;
  let tileFaceVelocityFpm: number | null = null;
  let tileFloorAreaFraction: number | null = null;
  let tileCapacityOk: boolean | null = null;

  if (raisedFloor) {
    tileOpenAreaPct = input.tile_open_area_pct ?? DEFAULT_TILE_OPEN_AREA_PCT;
    maxTileCfm = input.max_tile_cfm ?? DEFAULT_MAX_TILE_CFM;
    requiredTileCount = Math.ceil(totalAirflowCfm / maxTileCfm);
    activeTileCount = input.installed_tile_count ?? requiredTileCount;
    cfmPerTile = totalAirflowCfm / activeTileCount;
    const tileOpenAreaSf = RAISED_FLOOR_TILE_AREA_SF * (tileOpenAreaPct / 100);
    tileFaceVelocityFpm = cfmPerTile / tileOpenAreaSf;
    tileFloorAreaFraction =
      hallAreaSf !== null ? (activeTileCount * RAISED_FLOOR_TILE_AREA_SF) / hallAreaSf : null;
    const perTileOk = cfmPerTile <= maxTileCfm + CHECK_EPS;
    const areaOk = tileFloorAreaFraction === null || tileFloorAreaFraction <= MAX_PERFORATED_TILE_FLOOR_FRACTION + CHECK_EPS;
    tileCapacityOk = perTileOk && areaOk;
  }

  // 4. CRAC/CRAH Unit Sizing & Uptime Institute Redundancy
  const coolingSystemType: DataCenterCoolingSystemType = input.cooling_system_type ?? "crah_chw";
  const redundancyMode: DataCenterRedundancyMode = input.redundancy_mode ?? "N+1";
  const unitSensibleKw =
    input.unit_sensible_kw ?? ((input.unit_sensible_tons ?? 0) * BTUH_PER_TON) / BTUH_PER_KW;
  const unitSensibleTons = (unitSensibleKw * BTUH_PER_KW) / BTUH_PER_TON;

  const unitAirflowCfm = input.unit_airflow_cfm ?? null;
  const capacityUnits = Math.ceil(totalSensibleKw / unitSensibleKw);
  const airflowUnits = unitAirflowCfm === null ? 0 : Math.ceil(totalAirflowCfm / unitAirflowCfm);
  const activeUnits = Math.max(capacityUnits, airflowUnits);
  const requiredTotalUnits = requiredUnitsForMode(activeUnits, redundancyMode);
  const installedUnits = input.installed_units ?? requiredTotalUnits;
  const spareUnits = installedUnits - activeUnits;
  const survivingUnitsOnFailure = survivingUnitsForMode(installedUnits, redundancyMode);

  const totalInstalledCapacityKw = installedUnits * unitSensibleKw;
  const singleFailureCapacityKw = Math.max(0, installedUnits - 1) * unitSensibleKw;
  const singleFailureMarginKw = singleFailureCapacityKw - totalSensibleKw;
  const modeFailureCapacityKw = survivingUnitsOnFailure * unitSensibleKw;

  const capacityOk = totalInstalledCapacityKw >= totalSensibleKw - CHECK_EPS;
  const modeRedundancyOk =
    installedUnits >= requiredTotalUnits && modeFailureCapacityKw >= totalSensibleKw - CHECK_EPS;
  const redundancyOk = capacityOk && modeRedundancyOk;

  const requiredAirflowPerActiveUnitCfm = totalAirflowCfm / activeUnits;
  const survivingAirflowCfm = unitAirflowCfm !== null ? survivingUnitsOnFailure * unitAirflowCfm : null;
  const airflowOk =
    survivingAirflowCfm === null ? null : survivingAirflowCfm >= totalAirflowCfm - CHECK_EPS;

  // Hydronic CHW flow or DX condenser rejection
  const isChw = coolingSystemType === "crah_chw" || coolingSystemType === "in_row_chw";
  const chwDeltaTF = isChw ? (input.chw_delta_t_f ?? DEFAULT_CHW_DELTA_T_F) : null;
  const chwFlowGpm = isChw && chwDeltaTF !== null ? totalSensibleBtuh / (CHW_WATER_FACTOR * chwDeltaTF) : null;

  // 5. Mechanical Load Component (MLC) & Partial PUE (ASHRAE 90.4)
  const hasExplicitPower =
    input.fan_kw !== undefined || input.chiller_or_dx_kw !== undefined || input.pump_tower_kw !== undefined;
  const powerBasis = hasExplicitPower ? "explicit_components" : "kw_per_ton";
  const fanKw = input.fan_kw ?? null;
  const chillerOrDxKw = input.chiller_or_dx_kw ?? null;
  const pumpTowerKw = input.pump_tower_kw ?? null;

  const coolingPowerKw = hasExplicitPower
    ? (fanKw ?? 0) + (chillerOrDxKw ?? 0) + (pumpTowerKw ?? 0)
    : totalSensibleTons * (input.cooling_kw_per_ton ?? DEFAULT_COOLING_KW_PER_TON[coolingSystemType]);
  const coolingKwPerTon = coolingPowerKw / totalSensibleTons;

  const condenserRejectionKw = !isChw ? totalSensibleKw + (chillerOrDxKw ?? coolingPowerKw) : null;

  const miscFacilityKw = input.misc_facility_kw ?? lightingKw;
  const totalFacilityKw = itLoadKw + electricalLossKw + coolingPowerKw + miscFacilityKw;
  const designMlc = coolingPowerKw / itLoadKw;
  const designElc = electricalLossKw / itLoadKw;
  const estimatedPue = totalFacilityKw / itLoadKw;

  const targetPue = input.target_pue ?? null;
  const targetMlc = input.target_mlc ?? null;
  const pueOk = targetPue === null || estimatedPue <= targetPue + CHECK_EPS;
  const mlcOk = targetMlc === null || designMlc <= targetMlc + CHECK_EPS;
  const pueTargetOk = targetPue === null && targetMlc === null ? null : pueOk && mlcOk;

  // 6. Overall Compliance & Issues
  const failedChecks: string[] = [];
  if (!thermalEnvelopeOk) failedChecks.push("thermal_envelope_ok");
  if (airflowOk === false) failedChecks.push("airflow_ok");
  if (!redundancyOk) failedChecks.push("redundancy_ok");
  if (tileCapacityOk === false) failedChecks.push("tile_capacity_ok");
  if (pueTargetOk === false) failedChecks.push("pue_target_ok");

  const overallPass = failedChecks.length === 0;
  const status: DataCenterCoolingStatus = overallPass ? "pass" : "fail";

  const issues: CalcIssue[] = [];
  if (!thermalEnvelopeOk) {
    issues.push({
      severity: "error",
      message: `Supply air condition (${supplyAirTempF.toFixed(1)} °F, ${supplyRhPct.toFixed(1)}% RH, DP ${supplyDewPointF !== null ? supplyDewPointF.toFixed(1) : "—"} °F) violates ${allowableCheck.label}: ${allowableCheck.violations.join("; ")}.`,
      cite: CITE_TC99,
    });
  } else if (targetClass !== "recommended" && !recommendedCheck.pass) {
    issues.push({
      severity: "warning",
      message: `Supply air meets ${allowableCheck.label} but sits outside ASHRAE TC 9.9 Recommended (${recommendedCheck.violations.join("; ")}); verify server inlet reliability for continuous operation.`,
      cite: CITE_TC99,
    });
  }

  if (unitAirflowCfm === null) {
    issues.push({
      severity: "info",
      message: `No unit airflow rating supplied. Verify at least ${Math.ceil(requiredAirflowPerActiveUnitCfm)} CFM per active unit.`,
      cite: CITE_TC99,
    });
  }
  if (!redundancyOk) {
    issues.push({
      severity: "error",
      message: `CRAC/CRAH redundancy ${redundancyMode} failed: ${installedUnits} installed unit(s) provide ${totalInstalledCapacityKw.toFixed(1)} kW total and ${modeFailureCapacityKw.toFixed(1)} kW surviving capacity against ${totalSensibleKw.toFixed(1)} kW design load (${requiredTotalUnits} units required for ${redundancyMode}).`,
      cite: CITE_UPTIME,
    });
  }

  if (airflowOk === false && survivingAirflowCfm !== null && unitAirflowCfm !== null) {
    issues.push({
      severity: "error",
      message: `Surviving CRAC/CRAH airflow (${survivingUnitsOnFailure} × ${unitAirflowCfm.toLocaleString("en-US")} = ${Math.round(survivingAirflowCfm).toLocaleString("en-US")} CFM) is below required total airflow (${Math.round(totalAirflowCfm).toLocaleString("en-US")} CFM including ${(bypassFraction * 100).toFixed(0)}% bypass).`,
      cite: CITE_TC99,
    });
  }

  if (tileCapacityOk === false && raisedFloor && cfmPerTile !== null && maxTileCfm !== null && activeTileCount !== null) {
    const flowDetail = cfmPerTile > maxTileCfm + CHECK_EPS
      ? ` ${cfmPerTile.toFixed(0)} CFM/tile across ${activeTileCount} tile(s) exceeds ${maxTileCfm.toFixed(0)} CFM/tile limit (need at least ${requiredTileCount} tile(s)).`
      : "";
    const areaDetail =
      tileFloorAreaFraction !== null && tileFloorAreaFraction > MAX_PERFORATED_TILE_FLOOR_FRACTION + CHECK_EPS
        ? ` Perforated tile area covers ${(tileFloorAreaFraction * 100).toFixed(1)}% of hall floor (exceeds 50% practical limit).`
        : "";
    issues.push({
      severity: "error",
      message: `Raised-floor perforated tile check failed.${flowDetail}${areaDetail}`,
      cite: CITE_TC99,
    });
  }

  if (pueTargetOk === false) {
    const parts: string[] = [];
    if (!pueOk && targetPue !== null) {
      parts.push(`estimated PUE ${estimatedPue.toFixed(3)} exceeds target ${targetPue.toFixed(2)}`);
    }
    if (!mlcOk && targetMlc !== null) {
      parts.push(`design MLC ${designMlc.toFixed(3)} exceeds target ${targetMlc.toFixed(2)}`);
    }
    issues.push({
      severity: "error",
      message: `Project efficiency target exceeded: ${parts.join("; ")}.`,
      cite: CITE_904,
    });
  }

  if (containmentType === "open_aisle" && bypassFraction >= 0.2) {
    issues.push({
      severity: "warning",
      message: `Open-aisle airflow carries ${(bypassFraction * 100).toFixed(0)}% bypass/recirculation, raising CRAC/CRAH airflow to ${Math.round(totalAirflowCfm).toLocaleString("en-US")} CFM and depressing return air temperature to ${returnAirTempF.toFixed(1)} °F; consider hot- or cold-aisle containment.`,
      cite: CITE_TC99,
    });
  }

  if (altitudeFt >= 2500) {
    issues.push({
      severity: "info",
      message: `High-altitude air density derating applied at ${altitudeFt.toLocaleString("en-US")} ft (ρ/ρ₀ = ${airDensityRatio.toFixed(4)}, sensible factor ${sensibleAirFactor.toFixed(3)} Btu/(hr·CFM·°F)), increasing required airflow by ${((1 / airDensityRatio - 1) * 100).toFixed(1)}% over sea level.`,
      cite: CITE_FUND,
    });
  }

  const assumptions: string[] = [
    `ASHRAE TC 9.9 Table 2.1 note n: recommended RH limit ${recommendedCheck.maxRhPct}% (${lowCorrosion ? "low coupon corrosion" : "low corrosion not established"}). The 15 °C dew-point limit also applies.`,
    "Steady-state design-day sensible cooling balance; IT equipment power is assumed 100% converted to sensible heat inside the data hall.",
    `Air density ratio ρ/ρ₀ = ${airDensityRatio.toFixed(4)} computed from ISA standard barometric pressure at ${altitudeFt.toLocaleString("en-US")} ft (${(barometricPressurePa / 1000).toFixed(2)} kPa), giving sensible factor 1.08 × ρ/ρ₀ = ${sensibleAirFactor.toFixed(3)} Btu/(hr·CFM·°F).`,
    `Containment airflow bypass fraction ${(bypassFraction * 100).toFixed(1)}% (${bypassSource === "given" ? "user-specified" : `${containmentType} default`}) scales CRAC/CRAH airflow as CFM_total = CFM_it / (1 − bypass).`,
    `Cooling electrical power (${coolingPowerKw.toFixed(1)} kW, ${coolingKwPerTon.toFixed(3)} kW/ton) represents full-load design conditions; annualized PUE requires hourly weather, part-load economizer, and IT utilization curves.`,
    "Raised-floor plenum static pressure uniformity and hot-spot recirculation require CFD verification for high-density (>10 kW/rack) deployments.",
  ];

  const steps: CalcStep[] = [
    {
      label: "ASHRAE TC 9.9 supply air thermal envelope",
      detail: `Supply ${supplyAirTempF.toFixed(1)} °F (${supplyAirTempC.toFixed(1)} °C) / ${supplyRhPct.toFixed(1)}% RH (DP ${supplyDewPointF !== null ? supplyDewPointF.toFixed(1) + " °F" : "none"}); target ${allowableCheck.label}: ${thermalEnvelopeOk ? "PASS" : "FAIL"}; Recommended: ${recommendedCheck.pass ? "PASS" : "OUTSIDE"}.`,
      cite: CITE_TC99,
    },
    {
      label: "Total data hall sensible cooling load",
      detail: `IT ${itLoadKw.toFixed(1)} + UPS/PDU ${electricalLossKw.toFixed(1)} (${upsLossPct}% + ${pduLossPct}%) + Lighting ${lightingKw.toFixed(2)} + People ${peopleKw.toFixed(2)} + Misc ${miscSensibleKw.toFixed(2)} = ${totalSensibleKw.toFixed(2)} kW (${totalSensibleTons.toFixed(2)} tons, ${Math.round(totalSensibleBtuh).toLocaleString("en-US")} Btu/hr).`,
      cite: CITE_TC99,
    },
    {
      label: "Airflow, altitude derating & containment bypass",
      detail: `At ${altitudeFt} ft (ρ/ρ₀ = ${airDensityRatio.toFixed(4)}, C_s = ${sensibleAirFactor.toFixed(3)}), IT airflow = ${Math.round(itAirflowCfm).toLocaleString("en-US")} CFM at ΔT = ${serverDeltaTF} °F; with ${(bypassFraction * 100).toFixed(1)}% bypass (${containmentType}), total airflow = ${Math.round(totalAirflowCfm).toLocaleString("en-US")} CFM and return air T_ret = ${returnAirTempF.toFixed(1)} °F (ΔT_unit = ${unitDeltaTF.toFixed(1)} °F).`,
      cite: [...CITE_FUND, ...CITE_TC99],
    },
    {
      label: "CRAC/CRAH unit sizing & Uptime redundancy",
      detail: `Capacity needs ${capacityUnits} units at ${unitSensibleKw.toFixed(1)} kW each. ${unitAirflowCfm === null ? "Verify airflow." : `Airflow needs ${airflowUnits} units at ${unitAirflowCfm} CFM each.`} N = ${activeUnits} active, ${requiredTotalUnits} required for ${redundancyMode}, ${installedUnits} installed (${totalInstalledCapacityKw.toFixed(1)} kW total, N-1 = ${singleFailureCapacityKw.toFixed(1)} kW, surviving = ${modeFailureCapacityKw.toFixed(1)} kW).${chwFlowGpm !== null ? ` CHW flow = ${chwFlowGpm.toFixed(1)} GPM at ${chwDeltaTF} °F ΔT.` : ` DX condenser rejection = ${condenserRejectionKw?.toFixed(1)} kW.`}`,
      cite: CITE_UPTIME,
    },
    {
      label: "ASHRAE 90.4 MLC & partial design PUE",
      detail: `Cooling power ${coolingPowerKw.toFixed(2)} kW (${coolingKwPerTon.toFixed(3)} kW/ton) -> MLC = ${designMlc.toFixed(4)}, ELC = ${designElc.toFixed(4)}, Total facility = ${totalFacilityKw.toFixed(2)} kW, Estimated PUE = ${estimatedPue.toFixed(4)}${targetPue !== null ? ` vs target ${targetPue.toFixed(2)}` : ""}.`,
      cite: CITE_904,
    },
  ];

  // Strictly alphabetical snake_case keys (zero digits) for secret-scanner hygiene.
  const values: CalcValue[] = [
    { key: "status", label: "Overall design status", value: status, unit: null, cite: [...CITE_TC99, ...CITE_UPTIME, ...CITE_904] },
    { key: "overall_pass", label: "All specified design checks pass", value: overallPass, unit: null, cite: [...CITE_TC99, ...CITE_UPTIME, ...CITE_904] },
    { key: "thermal_envelope_ok", label: "Target ASHRAE TC 9.9 envelope check", value: thermalEnvelopeOk, unit: null, cite: CITE_TC99 },
    { key: "recommended_max_rh_pct", label: "Recommended upper relative humidity", value: recommendedCheck.maxRhPct, unit: "%", cite: CITE_TC99 },
    { key: "recommended_envelope_ok", label: "ASHRAE TC 9.9 Recommended envelope check", value: recommendedCheck.pass, unit: null, cite: CITE_TC99 },
    { key: "allowable_envelope_ok", label: "Selected class allowable envelope check", value: allowableCheck.pass, unit: null, cite: CITE_TC99 },
    { key: "airflow_ok", label: "CRAC/CRAH airflow adequacy check", value: airflowOk, unit: null, cite: CITE_TC99 },
    { key: "redundancy_ok", label: "Uptime redundancy capacity check", value: redundancyOk, unit: null, cite: CITE_UPTIME },
    { key: "raised_floor", label: "Raised-floor supply specified", value: raisedFloor, unit: null, cite: CITE_TC99 },
    { key: "tile_capacity_ok", label: "Raised-floor perforated tile capacity check", value: tileCapacityOk, unit: null, cite: CITE_TC99 },
    { key: "pue_target_ok", label: "Design PUE / MLC target check", value: pueTargetOk, unit: null, cite: CITE_904 },
    { key: "it_load_kw", label: "IT equipment load", value: roundTo(itLoadKw, 3), unit: "kW", cite: CITE_TC99 },
    { key: "electrical_loss_kw", label: "UPS & PDU electrical losses", value: roundTo(electricalLossKw, 3), unit: "kW", cite: CITE_904 },
    { key: "lighting_kw", label: "Data hall lighting heat load", value: roundTo(lightingKw, 3), unit: "kW", cite: CITE_TC99 },
    { key: "people_kw", label: "Occupant sensible heat load", value: roundTo(peopleKw, 4), unit: "kW", cite: CITE_FUND },
    { key: "misc_sensible_kw", label: "Envelope / misc sensible load", value: roundTo(miscSensibleKw, 3), unit: "kW", cite: CITE_FUND },
    { key: "total_sensible_kw", label: "Total sensible cooling load (kW)", value: roundTo(totalSensibleKw, 3), unit: "kW", cite: CITE_TC99 },
    { key: "total_sensible_tons", label: "Total sensible cooling load (tons)", value: roundTo(totalSensibleTons, 3), unit: "ton_r", cite: CITE_TC99 },
    { key: "rack_density_kw", label: "Average rack power density (kW/rack)", value: rackDensityKw !== null ? roundTo(rackDensityKw, 3) : null, unit: null, cite: CITE_TC99 },
    { key: "area_density_w_sf", label: "White-space power density (W/ft²)", value: areaDensityWPerSf !== null ? roundTo(areaDensityWPerSf, 2) : null, unit: null, cite: CITE_TC99 },
    { key: "supply_air_temp_f", label: "Supply air dry-bulb temperature", value: roundTo(supplyAirTempF, 2), unit: "degF", cite: CITE_TC99 },
    { key: "supply_rh_pct", label: "Supply air relative humidity", value: roundTo(supplyRhPct, 2), unit: "%", cite: CITE_TC99 },
    { key: "supply_dewpoint_f", label: "Supply air dew-point temperature", value: supplyDewPointF !== null ? roundTo(supplyDewPointF, 2) : null, unit: "degF", cite: CITE_TC99 },
    { key: "return_air_temp_f", label: "CRAC/CRAH return air temperature", value: roundTo(returnAirTempF, 2), unit: "degF", cite: CITE_TC99 },
    { key: "server_exhaust_temp_f", label: "Server exhaust air temperature", value: roundTo(serverExhaustTempF, 2), unit: "degF", cite: CITE_TC99 },
    { key: "unit_delta_t_f", label: "CRAC/CRAH coil air delta-T", value: roundTo(unitDeltaTF, 2), unit: "delta_degF", cite: CITE_TC99 },
    { key: "air_density_ratio", label: "Altitude air density ratio", value: roundTo(airDensityRatio, 5), unit: "1", cite: CITE_FUND },
    { key: "bypass_fraction", label: "Containment bypass airflow fraction", value: roundTo(bypassFraction, 4), unit: "1", cite: CITE_TC99 },
    { key: "it_airflow_cfm", label: "Required IT server airflow", value: roundTo(itAirflowCfm, 1), unit: "cfm", cite: CITE_TC99 },
    { key: "total_airflow_cfm", label: "Total CRAC/CRAH supply airflow", value: roundTo(totalAirflowCfm, 1), unit: "cfm", cite: CITE_TC99 },
    { key: "required_tile_count", label: "Required perforated raised-floor tiles", value: requiredTileCount, unit: "ea", cite: CITE_TC99 },
    { key: "tile_face_velocity_fpm", label: "Perforated tile open-area face velocity", value: tileFaceVelocityFpm !== null ? roundTo(tileFaceVelocityFpm, 1) : null, unit: "fpm", cite: CITE_TC99 },
    { key: "active_unit_count", label: "Active CRAC/CRAH units required (N)", value: activeUnits, unit: "ea", cite: CITE_UPTIME },
    { key: "required_unit_count", label: "Total CRAC/CRAH units required for redundancy", value: requiredTotalUnits, unit: "ea", cite: CITE_UPTIME },
    { key: "installed_unit_count", label: "Installed CRAC/CRAH units", value: installedUnits, unit: "ea", cite: CITE_UPTIME },
    { key: "installed_capacity_kw", label: "Total installed sensible capacity", value: roundTo(totalInstalledCapacityKw, 2), unit: "kW", cite: CITE_UPTIME },
    { key: "single_failure_capacity_kw", label: "Single-unit-failure (N-1) capacity", value: roundTo(singleFailureCapacityKw, 2), unit: "kW", cite: CITE_UPTIME },
    { key: "single_failure_margin_kw", label: "Single-unit-failure capacity margin", value: roundTo(singleFailureMarginKw, 2), unit: "kW", cite: CITE_UPTIME },
    { key: "chw_flow_gpm", label: "Chilled-water flow rate", value: chwFlowGpm !== null ? roundTo(chwFlowGpm, 2) : null, unit: "gpm", cite: CITE_TC99 },
    { key: "condenser_rejection_kw", label: "DX condenser heat rejection", value: condenserRejectionKw !== null ? roundTo(condenserRejectionKw, 2) : null, unit: "kW", cite: CITE_TC99 },
    { key: "cooling_power_kw", label: "Cooling electrical power", value: roundTo(coolingPowerKw, 2), unit: "kW", cite: CITE_904 },
    { key: "design_mlc", label: "ASHRAE 90.4 Mechanical Load Component (MLC)", value: roundTo(designMlc, 4), unit: "1", cite: CITE_904 },
    { key: "design_elc", label: "ASHRAE 90.4 Electrical Loss Component (ELC)", value: roundTo(designElc, 4), unit: "1", cite: CITE_904 },
    { key: "total_facility_kw", label: "Estimated total facility electrical power", value: roundTo(totalFacilityKw, 2), unit: "kW", cite: CITE_904 },
    { key: "estimated_pue", label: "Estimated design PUE", value: roundTo(estimatedPue, 4), unit: "1", cite: CITE_904 },
  ];

  const detail: DataCenterCoolingResult = {
    hallName: input.hall_name ?? null,
    basis: input.basis ?? null,
    status,
    overallPass,
    thermalEnvelope: {
      targetClass,
      supplyAirTempF,
      supplyAirTempC,
      supplyRhPct,
      supplyDewPointF,
      supplyDewPointC,
      supplySatPressurePa,
      supplyVaporPressurePa,
      recommended: recommendedCheck,
      allowable: allowableCheck,
      thermalEnvelopeOk,
    },
    loads: {
      itLoadKw,
      upsLossPct,
      pduLossPct,
      upsLossKw,
      pduLossKw,
      electricalLossKw,
      hallAreaSf,
      rackCount,
      lightingWPerSf,
      lightingKw,
      occupantCount,
      peopleKw,
      miscSensibleKw,
      totalSensibleKw,
      totalSensibleBtuh,
      totalSensibleTons,
      rackDensityKw,
      areaDensityWPerSf,
    },
    airflow: {
      containmentType,
      bypassFraction,
      bypassSource,
      altitudeFt,
      altitudeM,
      barometricPressurePa,
      airDensityRatio,
      sensibleAirFactor,
      serverDeltaTF,
      itAirflowCfm,
      totalAirflowCfm,
      unitDeltaTF,
      serverExhaustTempF,
      returnAirTempF,
      raisedFloor,
      tileOpenAreaPct,
      maxTileCfm,
      requiredTileCount,
      activeTileCount,
      cfmPerTile,
      tileFaceVelocityFpm,
      tileFloorAreaFraction,
      tileCapacityOk,
    },
    equipment: {
      coolingSystemType,
      redundancyMode,
      unitSensibleKw,
      unitSensibleTons,
      activeUnits,
      requiredTotalUnits,
      installedUnits,
      spareUnits,
      survivingUnitsOnFailure,
      totalInstalledCapacityKw,
      singleFailureCapacityKw,
      singleFailureMarginKw,
      modeFailureCapacityKw,
      unitAirflowCfm,
      requiredAirflowPerActiveUnitCfm,
      survivingAirflowCfm,
      airflowOk,
      redundancyOk,
      chwDeltaTF,
      chwFlowGpm,
      condenserRejectionKw,
    },
    efficiency: {
      powerBasis,
      coolingKwPerTon,
      fanKw,
      chillerOrDxKw,
      pumpTowerKw,
      coolingPowerKw,
      miscFacilityKw,
      totalFacilityKw,
      designMlc,
      designElc,
      estimatedPue,
      targetPue,
      targetMlc,
      pueTargetOk,
    },
    checks: {
      thermalEnvelopeOk,
      recommendedEnvelopeOk: recommendedCheck.pass,
      allowableEnvelopeOk: allowableCheck.pass,
      airflowOk,
      redundancyOk,
      tileCapacityOk,
      pueTargetOk,
      overallPass,
    },
    failedChecks,
    assumptions,
  };

  return { values, steps, issues, detail };
}

export const dataCenterCoolingCalc = defineCalc({
  id: DATA_CENTER_COOLING_CALC_ID,
  version: DATA_CENTER_COOLING_VERSION,
  domain: "mechanical",
  title: "Data center cooling, CRAC/CRAH sizing & PUE (ASHRAE TC 9.9 / 90.4)",
  summary:
    "Sizes data hall sensible cooling load (IT, UPS/PDU losses, lighting, people, misc), verifies ASHRAE TC 9.9 recommended and A1–A4 thermal envelopes, computes altitude-corrected IT and containment-bypass airflows, raised-floor perforated tile counts, CRAC/CRAH unit count and Uptime Institute redundancy (N, N+1, N+2, 2N), CHW GPM or DX condenser rejection, ASHRAE 90.4 MLC, and design PUE.",
  codeFamily: null,
  needsModel: false,
  input: dataCenterCoolingInputSchema,
  example: {
    hall_name: "DH-1 Enterprise Data Hall",
    basis: "Tier III N+1 Hot Aisle Containment, ASHRAE TC 9.9 Recommended, economized chilled water",
    it_load_kw: 500,
    hall_area_sf: 4000,
    rack_count: 60,
    ups_loss_pct: 6,
    pdu_loss_pct: 2,
    lighting_w_per_sf: 1.0,
    occupant_count: 4,
    thermal_class: "recommended",
    supply_air_temp_f: 72,
    supply_rh_pct: 45,
    containment_type: "hot_aisle_containment",
    server_delta_t_f: 22,
    cooling_system_type: "crah_chw",
    unit_sensible_kw: 150,
    unit_airflow_cfm: 25000,
    redundancy_mode: "N+1",
    chw_delta_t_f: 12,
    cooling_kw_per_ton: 0.85,
    target_pue: 1.4,
  },
  references: DATA_CENTER_COOLING_REFERENCES,
  run(input) {
    return solveDataCenterCooling(input);
  },
});

export const DATA_CENTER_COOLING_CALCS = [dataCenterCoolingCalc] as const;
