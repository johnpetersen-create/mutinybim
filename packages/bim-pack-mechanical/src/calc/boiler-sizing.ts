// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, round, type CalcIssue, type CalcStep, type CalcValue, type Citation } from "@permitzip/bim-calc";
import { z } from "zod";
import { BOILER_SIZING_CALC_ID } from "./boiler-sizing-id";
import { BOILER_SIZING_REFERENCES } from "./boiler-sizing-references";

/**
 * `mech.boiler_sizing` (v1.0.0): ASHRAE Handbook—HVAC Systems and Equipment
 * Chapter 32 commercial heating boiler plant sizing, redundancy / firm capacity,
 * ASHRAE/IES Standard 90.1-2022 Table 6.8.1-6 minimum efficiency compliance,
 * NFPA 54 / IFGC high-altitude derating, condensing return-water dew-point
 * verification, hydronic/steam flow, fuel/electrical demand, condensate
 * neutralizer rate, and part-load turndown / short-cycling check.
 */

export const BOILER_TYPES = [
  "gas_condensing_hw",
  "gas_non_condensing_hw",
  "gas_steam",
  "oil_hw",
  "electric_hw",
] as const;
export type BoilerType = (typeof BOILER_TYPES)[number];

export const PLANT_REDUNDANCY_MODES = [
  "N",
  "N+1",
  "2x67%",
  "3x50%",
  "custom",
] as const;
export type PlantRedundancyMode = (typeof PLANT_REDUNDANCY_MODES)[number];

export type BoilerEfficiencyMetric = "AFUE" | "Et" | "Ec" | "N/A";
export type BoilerEfficiencyCheckStatus = "PASS" | "FAIL" | "N/A";

const MBH_PER_BHP = 33.475;
const MBH_PER_KW = 3.41214;
const SQRT3 = Math.sqrt(3);
const CONDENSING_DEW_POINT_F = 130;
const ALTITUDE_THRESHOLD_FT = 2000;
const CONDENSATE_GPH_PER_100_MBH = 1.0;

const DEFAULT_EFFICIENCY: Readonly<Record<BoilerType, number>> = {
  gas_condensing_hw: 0.94,
  gas_non_condensing_hw: 0.84,
  gas_steam: 0.81,
  oil_hw: 0.84,
  electric_hw: 0.98,
};

const DEFAULT_TURNDOWN: Readonly<Record<BoilerType, number>> = {
  gas_condensing_hw: 10,
  gas_non_condensing_hw: 5,
  gas_steam: 4,
  oil_hw: 3,
  electric_hw: 10,
};

export const BOILER_TYPE_LABELS: Readonly<Record<BoilerType, string>> = {
  gas_condensing_hw: "Gas-fired condensing hot water",
  gas_non_condensing_hw: "Gas-fired non-condensing hot water",
  gas_steam: "Gas-fired steam (mechanical draft)",
  oil_hw: "No. 2 fuel oil hot water",
  electric_hw: "Electric resistance hot water",
};

/**
 * ASHRAE Handbook—Fundamentals Ch. 31 propylene glycol aqueous solution
 * properties at ~150 °F mean heating water temperature (0% = standard water
 * hydronic constant basis sg = 1.000, cp = 1.000 so 500 × sg × cp = 500).
 */
const PROPYLENE_GLYCOL_TABLE: readonly (readonly [pct: number, sg: number, cp: number])[] = [
  [0, 1.0, 1.0],
  [20, 1.008, 0.96],
  [30, 1.015, 0.93],
  [40, 1.022, 0.895],
  [50, 1.028, 0.855],
  [60, 1.033, 0.81],
];

/** Saturated steam latent heat h_fg (Btu/lb) vs gauge pressure (psig) per ASME / ASHRAE steam tables. */
const STEAM_HFG_TABLE: readonly (readonly [psig: number, hfg: number])[] = [
  [0, 970.3],
  [2, 966.2],
  [5, 960.6],
  [10, 952.6],
  [15, 945.5],
  [30, 928.6],
  [50, 911.6],
  [100, 880.6],
  [150, 857.0],
];

function interpolatePair(table: readonly (readonly [number, number])[], x: number): number {
  const first = table[0];
  const last = table[table.length - 1];
  if (!first || !last) return 0;
  if (x <= first[0]) return first[1];
  if (x >= last[0]) return last[1];
  for (let i = 0; i < table.length - 1; i++) {
    const low = table[i];
    const high = table[i + 1];
    if (!low || !high) continue;
    const [x0, y0] = low;
    const [x1, y1] = high;
    if (x >= x0 && x <= x1) {
      const t = (x - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return last[1];
}

function propyleneGlycolProperties(pct: number): { readonly sg: number; readonly cp: number } {
  const sg = interpolatePair(
    PROPYLENE_GLYCOL_TABLE.map(([p, s]) => [p, s] as const),
    pct,
  );
  const cp = interpolatePair(
    PROPYLENE_GLYCOL_TABLE.map(([p, , c]) => [p, c] as const),
    pct,
  );
  return { sg, cp };
}

interface Ashrae901Requirement {
  readonly minEfficiency: number | null;
  readonly metric: BoilerEfficiencyMetric;
  readonly bracket: string;
}

/**
 * ASHRAE/IES Standard 90.1-2022 Table 6.8.1-6 minimum efficiency requirements
 * by boiler type and per-boiler nameplate (sea-level) rated input capacity (MBH).
 */
function ashrae901MinEfficiency(boilerType: BoilerType, seaLevelInputMbh: number): Ashrae901Requirement {
  if (boilerType === "electric_hw") {
    return { minEfficiency: null, metric: "N/A", bracket: "Electric resistance (not regulated by Table 6.8.1-6)" };
  }
  if (boilerType === "gas_condensing_hw" || boilerType === "gas_non_condensing_hw") {
    if (seaLevelInputMbh < 300) return { minEfficiency: 0.84, metric: "AFUE", bracket: "Gas-fired hot water, < 300 MBH" };
    if (seaLevelInputMbh <= 2500) return { minEfficiency: 0.84, metric: "Et", bracket: "Gas-fired hot water, 300–2,500 MBH" };
    return { minEfficiency: 0.85, metric: "Ec", bracket: "Gas-fired hot water, > 2,500 MBH" };
  }
  if (boilerType === "gas_steam") {
    if (seaLevelInputMbh < 300) return { minEfficiency: 0.82, metric: "AFUE", bracket: "Gas-fired steam, < 300 MBH" };
    if (seaLevelInputMbh <= 2500) return { minEfficiency: 0.81, metric: "Et", bracket: "Gas-fired steam (all except natural draft), 300–2,500 MBH" };
    return { minEfficiency: 0.82, metric: "Et", bracket: "Gas-fired steam (all except natural draft), > 2,500 MBH" };
  }
  // oil_hw
  if (seaLevelInputMbh < 300) return { minEfficiency: 0.86, metric: "AFUE", bracket: "Oil-fired hot water, < 300 MBH" };
  if (seaLevelInputMbh <= 2500) return { minEfficiency: 0.84, metric: "Et", bracket: "Oil-fired hot water, 300–2,500 MBH" };
  return { minEfficiency: 0.86, metric: "Ec", bracket: "Oil-fired hot water, > 2,500 MBH" };
}

export const boilerSizingInputSchema = z
  .object({
    design_load_mbh: z.number().positive().max(500_000).describe("Peak building space heating design load, MBH (1,000 Btu/h)."),
    piping_pickup_factor: z
      .number()
      .min(1.0)
      .max(1.5)
      .default(1.0)
      .describe("Piping heat loss and pickup multiplier (default 1.0; ASHRAE Ch. 32 typical 1.10–1.15 when specified)."),
    dhw_indirect_load_mbh: z.number().min(0).max(200_000).default(0).describe("Coincident indirect domestic hot water heating load, MBH."),
    snowmelt_load_mbh: z.number().min(0).max(200_000).default(0).describe("Coincident snowmelt or auxiliary hydronic load, MBH."),
    redundancy: z
      .enum(PLANT_REDUNDANCY_MODES)
      .default("N+1")
      .describe("Plant redundancy scheme: N, N+1, 2x67%, 3x50%, or custom."),
    boiler_count: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("Total installed boiler count. Required for custom; must be >= 2 for N+1, 2 for 2x67%, 3 for 3x50%."),
    per_boiler_output_mbh: z
      .number()
      .positive()
      .max(500_000)
      .optional()
      .describe("Optional explicit per-boiler site rated output (MBH) to check a specific boiler selection against the design load."),
    boiler_type: z
      .enum(BOILER_TYPES)
      .describe("Boiler type: gas_condensing_hw, gas_non_condensing_hw, gas_steam, oil_hw, or electric_hw."),
    thermal_efficiency: z
      .number()
      .gt(0.4)
      .max(1.0)
      .optional()
      .describe("Boiler thermal efficiency as a decimal fraction (0.40–1.00). Omit to use standard type default."),
    elevation_ft: z
      .number()
      .min(-1000)
      .max(15_000)
      .default(0)
      .describe("Site elevation above sea level in feet (default 0). Elevations above 2,000 ft trigger NFPA 54 / IFGC derating unless altitude_derate_pct_per_1000ft is 0."),
    altitude_derate_pct_per_1000ft: z
      .number()
      .min(0)
      .max(10)
      .optional()
      .describe("High-altitude derating rate in % per 1,000 ft above sea level when elevation > 2,000 ft. Default 4 for fuel-fired boilers (0 for electric_hw or altitude-compensated premix condensing boilers)."),
    supply_water_temp_f: z
      .number()
      .min(80)
      .max(250)
      .optional()
      .describe("Design heating water supply temperature, °F (hot water boilers only; default 160 °F condensing, 180 °F non-condensing)."),
    return_water_temp_f: z
      .number()
      .min(60)
      .max(230)
      .optional()
      .describe("Design heating water return temperature, °F (hot water boilers only; default 120 °F condensing, 160 °F non-condensing)."),
    delta_t_f: z
      .number()
      .positive()
      .max(100)
      .optional()
      .describe("Design hydronic temperature drop ΔT, °F. Derived from supply - return when both are given."),
    glycol_pct: z
      .number()
      .min(0)
      .max(60)
      .default(0)
      .describe("Propylene glycol concentration by volume, % (0–60). Adjusts fluid specific gravity and specific heat."),
    fluid_sg: z.number().positive().max(2.0).optional().describe("Optional explicit hydronic fluid specific gravity override."),
    fluid_cp: z.number().positive().max(2.0).optional().describe("Optional explicit hydronic fluid specific heat override, Btu/(lb·°F)."),
    steam_pressure_psig: z
      .number()
      .min(0)
      .max(150)
      .default(15)
      .describe("Design operating steam gauge pressure, psig (gas_steam only, default 15 psig)."),
    steam_hfg_btu_lb: z
      .number()
      .min(800)
      .max(1050)
      .optional()
      .describe("Optional explicit steam latent heat of vaporization h_fg, Btu/lb (gas_steam only)."),
    gas_hhv_btu_cf: z
      .number()
      .min(800)
      .max(1200)
      .default(1000)
      .describe("Natural gas higher heating value, Btu/ft³ (default 1,000 Btu/ft³)."),
    oil_hhv_btu_gal: z
      .number()
      .min(125_000)
      .max(155_000)
      .default(140_000)
      .describe("No. 2 fuel oil higher heating value, Btu/gal (default 140,000 Btu/gal)."),
    voltage: z
      .number()
      .positive()
      .max(15_000)
      .optional()
      .describe("3-phase line-to-line supply voltage, V (electric_hw only, e.g. 480 or 208 V) to compute full-load amps."),
    turndown_ratio: z
      .number()
      .min(1)
      .max(50)
      .optional()
      .describe("Single-boiler burner/element turndown ratio (e.g. 10 for 10:1 condensing, 5 for 5:1 modulating, 2 for two-stage)."),
    min_building_load_mbh: z
      .number()
      .positive()
      .max(500_000)
      .optional()
      .describe("Minimum expected continuous building heating load (MBH) for short-cycling evaluation."),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.redundancy === "N+1" && v.boiler_count !== undefined && v.boiler_count < 2) {
      ctx.addIssue({ code: "custom", path: ["boiler_count"], message: "N+1 redundancy requires boiler_count >= 2." });
    }
    if (v.redundancy === "2x67%" && v.boiler_count !== undefined && v.boiler_count !== 2) {
      ctx.addIssue({ code: "custom", path: ["boiler_count"], message: "2x67% redundancy requires boiler_count = 2 (or omit boiler_count)." });
    }
    if (v.redundancy === "3x50%" && v.boiler_count !== undefined && v.boiler_count !== 3) {
      ctx.addIssue({ code: "custom", path: ["boiler_count"], message: "3x50% redundancy requires boiler_count = 3 (or omit boiler_count)." });
    }
    if (v.redundancy === "custom" && v.boiler_count === undefined) {
      ctx.addIssue({ code: "custom", path: ["boiler_count"], message: "custom redundancy requires an explicit boiler_count." });
    }
    const defaultDerate = v.boiler_type === "electric_hw" ? 0 : 4;
    const deratePct = v.altitude_derate_pct_per_1000ft ?? defaultDerate;
    if (v.elevation_ft > ALTITUDE_THRESHOLD_FT && deratePct > 0) {
      const factor = 1 - (deratePct / 100) * (v.elevation_ft / 1000);
      if (factor <= 0.2) {
        ctx.addIssue({
          code: "custom",
          path: ["elevation_ft"],
          message: `Altitude derating factor (${round(factor, 4)}) is <= 0.20 at ${v.elevation_ft} ft and ${deratePct}%/1,000 ft; verify elevation and derating rate.`,
        });
      }
    }
    if (v.boiler_type !== "gas_steam") {
      const defaultSupply = v.boiler_type === "gas_condensing_hw" ? 160 : 180;
      const defaultReturn = v.boiler_type === "gas_condensing_hw" ? 120 : 160;
      const supply = v.supply_water_temp_f ?? (v.return_water_temp_f !== undefined && v.delta_t_f !== undefined ? v.return_water_temp_f + v.delta_t_f : defaultSupply);
      const ret = v.return_water_temp_f ?? (v.delta_t_f !== undefined ? supply - v.delta_t_f : defaultReturn);
      const dt = supply - ret;
      if (dt <= 0) {
        ctx.addIssue({
          code: "custom",
          path: ["return_water_temp_f"],
          message: `Return water temperature (${ret} °F) must be lower than supply water temperature (${supply} °F).`,
        });
      } else if (v.supply_water_temp_f !== undefined && v.return_water_temp_f !== undefined && v.delta_t_f !== undefined && Math.abs(dt - v.delta_t_f) > 0.1) {
        ctx.addIssue({
          code: "custom",
          path: ["delta_t_f"],
          message: `delta_t_f (${v.delta_t_f} °F) disagrees with supply (${supply} °F) minus return (${ret} °F) = ${round(dt, 2)} °F.`,
        });
      }
    }
  });

export type BoilerSizingInput = z.input<typeof boilerSizingInputSchema>;
export type ParsedBoilerSizingInput = z.output<typeof boilerSizingInputSchema>;

export interface BoilerSizingDetail {
  readonly boilerType: BoilerType;
  readonly boilerTypeLabel: string;
  readonly redundancy: PlantRedundancyMode;
  readonly designLoadMbh: number;
  readonly pipingPickupFactor: number;
  readonly dhwIndirectLoadMbh: number;
  readonly snowmeltLoadMbh: number;
  readonly totalNetLoadMbh: number;
  readonly grossOutputMbh: number;
  readonly activeBoilers: number;
  readonly standbyBoilers: number;
  readonly totalBoilers: number;
  readonly perBoilerOutputMbh: number;
  readonly perBoilerOutputSpecified: boolean;
  readonly installedCapacityMbh: number;
  readonly firmCapacityMbh: number;
  readonly installedCoverageRatio: number;
  readonly firmCoverageRatio: number;
  readonly capacityPass: boolean;
  readonly thermalEfficiency: number;
  readonly thermalEfficiencyDefaulted: boolean;
  readonly minEfficiencyRequired: number | null;
  readonly efficiencyMetric: BoilerEfficiencyMetric;
  readonly efficiencyBracket: string;
  readonly efficiencyCheck: BoilerEfficiencyCheckStatus;
  readonly elevationFt: number;
  readonly altitudeDeratePctPer1000Ft: number;
  readonly altitudeDerateFactor: number;
  readonly perBoilerSiteInputMbh: number;
  readonly perBoilerSeaLevelInputMbh: number;
  readonly plantSiteInputMbh: number;
  readonly plantSeaLevelInputMbh: number;
  readonly perBoilerBhp: number;
  readonly plantInstalledBhp: number;
  readonly gasHhvBtuCf: number | null;
  readonly perBoilerGasCfh: number | null;
  readonly plantGasCfh: number | null;
  readonly oilHhvBtuGal: number | null;
  readonly perBoilerOilGph: number | null;
  readonly plantOilGph: number | null;
  readonly perBoilerElectricKw: number | null;
  readonly plantElectricKw: number | null;
  readonly voltageV: number | null;
  readonly perBoilerAmps3Ph: number | null;
  readonly plantAmps3Ph: number | null;
  readonly supplyWaterTempF: number | null;
  readonly returnWaterTempF: number | null;
  readonly deltaTF: number | null;
  readonly glycolPct: number | null;
  readonly fluidSg: number | null;
  readonly fluidCp: number | null;
  readonly perBoilerFlowGpm: number | null;
  readonly plantDesignFlowGpm: number | null;
  readonly plantInstalledFlowGpm: number | null;
  readonly condensingRisk: boolean | null;
  readonly steamPressurePsig: number | null;
  readonly steamHfgBtuLb: number | null;
  readonly perBoilerSteamLbHr: number | null;
  readonly plantDesignSteamLbHr: number | null;
  readonly perBoilerCondensateGph: number | null;
  readonly plantCondensateGph: number | null;
  readonly turndownRatio: number;
  readonly turndownDefaulted: boolean;
  readonly minSingleBoilerOutputMbh: number;
  readonly plantEffectiveTurndown: number;
  readonly minBuildingLoadMbh: number | null;
  readonly shortCyclingRisk: boolean | null;
  readonly passes: boolean;
}

const ASHRAE_CH32: Citation = methodCite(
  "ASHRAE Handbook—HVAC Systems and Equipment, Chapter 32 (Boilers)",
  "Boiler plant sizing, piping/pickup factor, N+1 / partial redundancy firm capacity, turndown, and condensing dew point (~130 °F)",
);
const ASHRAE_90_1_6816: Citation = {
  source: "code",
  code: "ASHRAE/IES Standard 90.1",
  edition: "2022",
  clause: "Table 6.8.1-6",
  detail: "Gas- and Oil-Fired Boilers — Minimum Efficiency Requirements",
  text: "ASHRAE/IES Standard 90.1-2022 Table 6.8.1-6 (Gas- and Oil-Fired Boilers — Minimum Efficiency Requirements)",
};
const NFPA_54_ALTITUDE: Citation = {
  source: "code",
  code: "NFPA 54 / IFGC",
  edition: "2021",
  clause: "High-altitude derating",
  detail: "4% per 1,000 ft above sea level for non-compensated gas appliances above 2,000 ft elevation",
  text: "NFPA 54 / IFGC high-altitude derating (4% per 1,000 ft above sea level when elevation > 2,000 ft, unless altitude-compensated)",
};
const HYDRONIC_FLOW_CITE: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals, Ch. 31 / Systems Ch. 13",
  "Hydronic heat transfer Q = 500 × SG × cp × GPM × ΔT with propylene glycol fluid correction",
);
const STEAM_BHP_CITE: Citation = methodCite(
  "ASME / ASHRAE Handbook—HVAC Systems and Equipment, Ch. 32",
  "Boiler horsepower (1 BHP = 33.475 MBH) and saturated steam evaporation rate lb/h = Q / h_fg",
);
const FUEL_ELEC_CITE: Citation = methodCite(
  "ASHRAE Handbook—Fundamentals / NEC",
  "Fuel input Q_in = Q_out / Et; natural gas CFH = Q_in / HHV; No. 2 oil GPH = Q_in / 140,000; electric kW = MBH / 3.41214, I_3ph = 1000·kW / (√3·V)",
);

export interface BoilerSizingRunOutput {
  readonly values: readonly CalcValue[];
  readonly steps: readonly CalcStep[];
  readonly issues: readonly CalcIssue[];
  readonly detail: BoilerSizingDetail;
}

/** Pure deterministic solver shared by `CALC_POINT` (`mech.boiler_sizing`) and `CALC_SHEET_POINT`. */
export function runBoilerSizing(input: ParsedBoilerSizingInput): BoilerSizingRunOutput {
  const totalNetLoadMbh = input.design_load_mbh + input.dhw_indirect_load_mbh + input.snowmelt_load_mbh;
  const grossOutputMbh = totalNetLoadMbh * input.piping_pickup_factor;

  // Redundancy & boiler counts
  let totalBoilers: number;
  let activeBoilers: number;
  let standbyBoilers: number;
  let sizedPerBoilerMbh: number;

  switch (input.redundancy) {
    case "N":
      totalBoilers = input.boiler_count ?? 1;
      activeBoilers = totalBoilers;
      standbyBoilers = 0;
      sizedPerBoilerMbh = grossOutputMbh / activeBoilers;
      break;
    case "N+1":
      totalBoilers = input.boiler_count ?? 2;
      activeBoilers = totalBoilers - 1;
      standbyBoilers = 1;
      sizedPerBoilerMbh = grossOutputMbh / activeBoilers;
      break;
    case "2x67%":
      totalBoilers = 2;
      activeBoilers = 2;
      standbyBoilers = 0;
      sizedPerBoilerMbh = 0.67 * grossOutputMbh;
      break;
    case "3x50%":
      totalBoilers = 3;
      activeBoilers = 2;
      standbyBoilers = 1;
      sizedPerBoilerMbh = 0.5 * grossOutputMbh;
      break;
    case "custom":
      totalBoilers = input.boiler_count ?? 1;
      activeBoilers = totalBoilers;
      standbyBoilers = 0;
      sizedPerBoilerMbh = grossOutputMbh / totalBoilers;
      break;
  }

  const perBoilerOutputSpecified = input.per_boiler_output_mbh !== undefined;
  const perBoilerOutputMbh = input.per_boiler_output_mbh ?? sizedPerBoilerMbh;
  const installedCapacityMbh = totalBoilers * perBoilerOutputMbh;
  const firmCapacityMbh = Math.max(0, totalBoilers - 1) * perBoilerOutputMbh;
  const installedCoverageRatio = installedCapacityMbh / grossOutputMbh;
  const firmCoverageRatio = firmCapacityMbh / grossOutputMbh;

  const installedMeetsPeak = installedCapacityMbh >= grossOutputMbh * (1 - 1e-9);
  const requiresFullFirm = input.redundancy === "N+1" || input.redundancy === "3x50%";
  const firmMeetsRequirement = requiresFullFirm
    ? firmCapacityMbh >= grossOutputMbh * (1 - 1e-9)
    : input.redundancy === "2x67%"
      ? firmCapacityMbh >= 0.67 * grossOutputMbh * (1 - 1e-9)
      : true;
  const capacityPass = installedMeetsPeak && firmMeetsRequirement;

  // Efficiency & altitude derating
  const thermalEfficiencyDefaulted = input.thermal_efficiency === undefined;
  const thermalEfficiency = input.thermal_efficiency ?? DEFAULT_EFFICIENCY[input.boiler_type];

  const defaultDeratePct = input.boiler_type === "electric_hw" ? 0 : 4;
  const altitudeDeratePctPer1000Ft = input.altitude_derate_pct_per_1000ft ?? defaultDeratePct;
  const altitudeDerateFactor =
    input.elevation_ft > ALTITUDE_THRESHOLD_FT && altitudeDeratePctPer1000Ft > 0
      ? 1 - (altitudeDeratePctPer1000Ft / 100) * (input.elevation_ft / 1000)
      : 1.0;

  const perBoilerSiteInputMbh = perBoilerOutputMbh / thermalEfficiency;
  const perBoilerSeaLevelInputMbh = perBoilerSiteInputMbh / altitudeDerateFactor;
  const plantSiteInputMbh = totalBoilers * perBoilerSiteInputMbh;
  const plantSeaLevelInputMbh = totalBoilers * perBoilerSeaLevelInputMbh;

  // ASHRAE 90.1-2022 Table 6.8.1-6 minimum efficiency check (per-boiler sea-level nameplate input rating)
  const req901 = ashrae901MinEfficiency(input.boiler_type, perBoilerSeaLevelInputMbh);
  const efficiencyCheck: BoilerEfficiencyCheckStatus =
    req901.minEfficiency === null
      ? "N/A"
      : thermalEfficiency + 1e-9 >= req901.minEfficiency
        ? "PASS"
        : "FAIL";
  const efficiencyPass = efficiencyCheck !== "FAIL";

  // Boiler horsepower
  const perBoilerBhp = perBoilerOutputMbh / MBH_PER_BHP;
  const plantInstalledBhp = installedCapacityMbh / MBH_PER_BHP;

  // Fuel / electrical demand
  const isGas = input.boiler_type === "gas_condensing_hw" || input.boiler_type === "gas_non_condensing_hw" || input.boiler_type === "gas_steam";
  const isOil = input.boiler_type === "oil_hw";
  const isElectric = input.boiler_type === "electric_hw";
  const isSteam = input.boiler_type === "gas_steam";
  const isCondensing = input.boiler_type === "gas_condensing_hw";

  const gasHhvBtuCf = isGas ? input.gas_hhv_btu_cf : null;
  const perBoilerGasCfh = isGas ? (perBoilerSiteInputMbh * 1000) / input.gas_hhv_btu_cf : null;
  const plantGasCfh = isGas ? (plantSiteInputMbh * 1000) / input.gas_hhv_btu_cf : null;

  const oilHhvBtuGal = isOil ? input.oil_hhv_btu_gal : null;
  const perBoilerOilGph = isOil ? (perBoilerSiteInputMbh * 1000) / input.oil_hhv_btu_gal : null;
  const plantOilGph = isOil ? (plantSiteInputMbh * 1000) / input.oil_hhv_btu_gal : null;

  const perBoilerElectricKw = isElectric ? perBoilerSiteInputMbh / MBH_PER_KW : null;
  const plantElectricKw = isElectric ? plantSiteInputMbh / MBH_PER_KW : null;
  const voltageV = isElectric && input.voltage !== undefined ? input.voltage : null;
  const perBoilerAmps3Ph = perBoilerElectricKw !== null && voltageV !== null ? (perBoilerElectricKw * 1000) / (SQRT3 * voltageV) : null;
  const plantAmps3Ph = plantElectricKw !== null && voltageV !== null ? (plantElectricKw * 1000) / (SQRT3 * voltageV) : null;

  // Hydronic water flow or steam mass flow
  let supplyWaterTempF: number | null = null;
  let returnWaterTempF: number | null = null;
  let deltaTF: number | null = null;
  let glycolPct: number | null = null;
  let fluidSg: number | null = null;
  let fluidCp: number | null = null;
  let perBoilerFlowGpm: number | null = null;
  let plantDesignFlowGpm: number | null = null;
  let plantInstalledFlowGpm: number | null = null;
  let condensingRisk: boolean | null = null;

  let steamPressurePsig: number | null = null;
  let steamHfgBtuLb: number | null = null;
  let perBoilerSteamLbHr: number | null = null;
  let plantDesignSteamLbHr: number | null = null;

  if (!isSteam) {
    const defaultSupply = isCondensing ? 160 : 180;
    const defaultReturn = isCondensing ? 120 : 160;
    supplyWaterTempF = input.supply_water_temp_f ?? (input.return_water_temp_f !== undefined && input.delta_t_f !== undefined ? input.return_water_temp_f + input.delta_t_f : defaultSupply);
    returnWaterTempF = input.return_water_temp_f ?? (input.delta_t_f !== undefined ? supplyWaterTempF - input.delta_t_f : defaultReturn);
    deltaTF = supplyWaterTempF - returnWaterTempF;
    glycolPct = input.glycol_pct;
    const pg = propyleneGlycolProperties(glycolPct);
    fluidSg = input.fluid_sg ?? pg.sg;
    fluidCp = input.fluid_cp ?? pg.cp;
    const hydronicConst = 500 * fluidSg * fluidCp;
    perBoilerFlowGpm = (perBoilerOutputMbh * 1000) / (hydronicConst * deltaTF);
    plantDesignFlowGpm = (grossOutputMbh * 1000) / (hydronicConst * deltaTF);
    plantInstalledFlowGpm = totalBoilers * perBoilerFlowGpm;
    if (isCondensing) {
      condensingRisk = returnWaterTempF > CONDENSING_DEW_POINT_F;
    }
  } else {
    steamPressurePsig = input.steam_pressure_psig;
    steamHfgBtuLb = input.steam_hfg_btu_lb ?? interpolatePair(STEAM_HFG_TABLE, steamPressurePsig);
    perBoilerSteamLbHr = (perBoilerOutputMbh * 1000) / steamHfgBtuLb;
    plantDesignSteamLbHr = (grossOutputMbh * 1000) / steamHfgBtuLb;
  }

  // Condensing flue condensate drain rate (~1.0 GPH per 100 MBH site input)
  const perBoilerCondensateGph = isCondensing ? (perBoilerSiteInputMbh / 100) * CONDENSATE_GPH_PER_100_MBH : null;
  const plantCondensateGph = isCondensing && perBoilerCondensateGph !== null ? totalBoilers * perBoilerCondensateGph : null;

  // Part-load turndown & short-cycling
  const turndownDefaulted = input.turndown_ratio === undefined;
  const turndownRatio = input.turndown_ratio ?? DEFAULT_TURNDOWN[input.boiler_type];
  const minSingleBoilerOutputMbh = perBoilerOutputMbh / turndownRatio;
  const plantEffectiveTurndown = totalBoilers * turndownRatio;
  const minBuildingLoadMbh = input.min_building_load_mbh ?? null;
  const shortCyclingRisk = minBuildingLoadMbh !== null ? minSingleBoilerOutputMbh > minBuildingLoadMbh * (1 + 1e-9) : null;

  const passes = capacityPass && efficiencyPass;

  const detail: BoilerSizingDetail = {
    boilerType: input.boiler_type,
    boilerTypeLabel: BOILER_TYPE_LABELS[input.boiler_type],
    redundancy: input.redundancy,
    designLoadMbh: input.design_load_mbh,
    pipingPickupFactor: input.piping_pickup_factor,
    dhwIndirectLoadMbh: input.dhw_indirect_load_mbh,
    snowmeltLoadMbh: input.snowmelt_load_mbh,
    totalNetLoadMbh: round(totalNetLoadMbh, 2),
    grossOutputMbh: round(grossOutputMbh, 2),
    activeBoilers,
    standbyBoilers,
    totalBoilers,
    perBoilerOutputMbh: round(perBoilerOutputMbh, 2),
    perBoilerOutputSpecified,
    installedCapacityMbh: round(installedCapacityMbh, 2),
    firmCapacityMbh: round(firmCapacityMbh, 2),
    installedCoverageRatio: round(installedCoverageRatio, 4),
    firmCoverageRatio: round(firmCoverageRatio, 4),
    capacityPass,
    thermalEfficiency: round(thermalEfficiency, 4),
    thermalEfficiencyDefaulted,
    minEfficiencyRequired: req901.minEfficiency,
    efficiencyMetric: req901.metric,
    efficiencyBracket: req901.bracket,
    efficiencyCheck,
    elevationFt: input.elevation_ft,
    altitudeDeratePctPer1000Ft,
    altitudeDerateFactor: round(altitudeDerateFactor, 4),
    perBoilerSiteInputMbh: round(perBoilerSiteInputMbh, 2),
    perBoilerSeaLevelInputMbh: round(perBoilerSeaLevelInputMbh, 2),
    plantSiteInputMbh: round(plantSiteInputMbh, 2),
    plantSeaLevelInputMbh: round(plantSeaLevelInputMbh, 2),
    perBoilerBhp: round(perBoilerBhp, 2),
    plantInstalledBhp: round(plantInstalledBhp, 2),
    gasHhvBtuCf,
    perBoilerGasCfh: perBoilerGasCfh !== null ? round(perBoilerGasCfh, 2) : null,
    plantGasCfh: plantGasCfh !== null ? round(plantGasCfh, 2) : null,
    oilHhvBtuGal,
    perBoilerOilGph: perBoilerOilGph !== null ? round(perBoilerOilGph, 2) : null,
    plantOilGph: plantOilGph !== null ? round(plantOilGph, 2) : null,
    perBoilerElectricKw: perBoilerElectricKw !== null ? round(perBoilerElectricKw, 2) : null,
    plantElectricKw: plantElectricKw !== null ? round(plantElectricKw, 2) : null,
    voltageV,
    perBoilerAmps3Ph: perBoilerAmps3Ph !== null ? round(perBoilerAmps3Ph, 2) : null,
    plantAmps3Ph: plantAmps3Ph !== null ? round(plantAmps3Ph, 2) : null,
    supplyWaterTempF: supplyWaterTempF !== null ? round(supplyWaterTempF, 2) : null,
    returnWaterTempF: returnWaterTempF !== null ? round(returnWaterTempF, 2) : null,
    deltaTF: deltaTF !== null ? round(deltaTF, 2) : null,
    glycolPct,
    fluidSg: fluidSg !== null ? round(fluidSg, 4) : null,
    fluidCp: fluidCp !== null ? round(fluidCp, 4) : null,
    perBoilerFlowGpm: perBoilerFlowGpm !== null ? round(perBoilerFlowGpm, 2) : null,
    plantDesignFlowGpm: plantDesignFlowGpm !== null ? round(plantDesignFlowGpm, 2) : null,
    plantInstalledFlowGpm: plantInstalledFlowGpm !== null ? round(plantInstalledFlowGpm, 2) : null,
    condensingRisk,
    steamPressurePsig: steamPressurePsig !== null ? round(steamPressurePsig, 2) : null,
    steamHfgBtuLb: steamHfgBtuLb !== null ? round(steamHfgBtuLb, 2) : null,
    perBoilerSteamLbHr: perBoilerSteamLbHr !== null ? round(perBoilerSteamLbHr, 2) : null,
    plantDesignSteamLbHr: plantDesignSteamLbHr !== null ? round(plantDesignSteamLbHr, 2) : null,
    perBoilerCondensateGph: perBoilerCondensateGph !== null ? round(perBoilerCondensateGph, 2) : null,
    plantCondensateGph: plantCondensateGph !== null ? round(plantCondensateGph, 2) : null,
    turndownRatio: round(turndownRatio, 2),
    turndownDefaulted,
    minSingleBoilerOutputMbh: round(minSingleBoilerOutputMbh, 2),
    plantEffectiveTurndown: round(plantEffectiveTurndown, 2),
    minBuildingLoadMbh,
    shortCyclingRisk,
    passes,
  };

  // Build CalcValues
  const values: CalcValue[] = [
    { key: "net_load_mbh", label: "Total net heating load", value: detail.totalNetLoadMbh, unit: "MBH", cite: [ASHRAE_CH32] },
    { key: "gross_output_mbh", label: "Required gross boiler output", value: detail.grossOutputMbh, unit: "MBH", cite: [ASHRAE_CH32] },
    { key: "active_boilers", label: "Active boilers at peak", value: detail.activeBoilers, unit: "ea", cite: [ASHRAE_CH32] },
    { key: "standby_boilers", label: "Standby boilers", value: detail.standbyBoilers, unit: "ea", cite: [ASHRAE_CH32] },
    { key: "total_boilers", label: "Total installed boilers", value: detail.totalBoilers, unit: "ea", cite: [ASHRAE_CH32] },
    { key: "per_boiler_output_mbh", label: "Per-boiler site rated output", value: detail.perBoilerOutputMbh, unit: "MBH", cite: [ASHRAE_CH32] },
    { key: "installed_capacity_mbh", label: "Total installed plant capacity", value: detail.installedCapacityMbh, unit: "MBH", cite: [ASHRAE_CH32] },
    { key: "firm_capacity_mbh", label: "Firm capacity (N-1)", value: detail.firmCapacityMbh, unit: "MBH", cite: [ASHRAE_CH32] },
    { key: "firm_coverage_ratio", label: "Firm capacity coverage ratio", value: detail.firmCoverageRatio, unit: "ratio", cite: [ASHRAE_CH32] },
    { key: "thermal_eff_pct", label: "Thermal efficiency", value: round(thermalEfficiency * 100, 2), unit: "pct", cite: [ASHRAE_90_1_6816] },
    {
      key: "min_eff_pct",
      label: "ASHRAE 90.1-2022 min efficiency",
      value: req901.minEfficiency !== null ? round(req901.minEfficiency * 100, 2) : null,
      unit: "pct",
      cite: [ASHRAE_90_1_6816],
    },
    { key: "eff_check", label: "ASHRAE 90.1-2022 efficiency compliance", value: detail.efficiencyCheck, unit: null, cite: [ASHRAE_90_1_6816] },
    { key: "altitude_derate_factor", label: "Altitude derating factor", value: detail.altitudeDerateFactor, unit: "ratio", cite: [NFPA_54_ALTITUDE] },
    { key: "per_boiler_input_mbh", label: "Per-boiler site fuel input", value: detail.perBoilerSiteInputMbh, unit: "MBH", cite: [FUEL_ELEC_CITE] },
    { key: "per_boiler_sea_level_input_mbh", label: "Per-boiler sea-level rated input", value: detail.perBoilerSeaLevelInputMbh, unit: "MBH", cite: [FUEL_ELEC_CITE, NFPA_54_ALTITUDE] },
    { key: "plant_input_mbh", label: "Total installed site fuel input", value: detail.plantSiteInputMbh, unit: "MBH", cite: [FUEL_ELEC_CITE] },
    { key: "plant_sea_level_input_mbh", label: "Total installed sea-level rated input", value: detail.plantSeaLevelInputMbh, unit: "MBH", cite: [FUEL_ELEC_CITE, NFPA_54_ALTITUDE] },
    { key: "per_boiler_bhp", label: "Per-boiler horsepower (BHP)", value: detail.perBoilerBhp, unit: "1", cite: [STEAM_BHP_CITE] },
    { key: "plant_bhp", label: "Total installed boiler horsepower (BHP)", value: detail.plantInstalledBhp, unit: "1", cite: [STEAM_BHP_CITE] },
  ];

  if (detail.perBoilerGasCfh !== null && detail.plantGasCfh !== null) {
    values.push(
      { key: "per_boiler_gas_cfh", label: "Per-boiler natural gas flow", value: detail.perBoilerGasCfh, unit: "cfh", cite: [FUEL_ELEC_CITE] },
      { key: "plant_gas_cfh", label: "Total installed natural gas flow", value: detail.plantGasCfh, unit: "cfh", cite: [FUEL_ELEC_CITE] },
    );
  }
  if (detail.perBoilerOilGph !== null && detail.plantOilGph !== null) {
    values.push(
      { key: "per_boiler_oil_gph", label: "Per-boiler No. 2 fuel oil rate", value: detail.perBoilerOilGph, unit: "gph", cite: [FUEL_ELEC_CITE] },
      { key: "plant_oil_gph", label: "Total installed No. 2 fuel oil rate", value: detail.plantOilGph, unit: "gph", cite: [FUEL_ELEC_CITE] },
    );
  }
  if (detail.perBoilerElectricKw !== null && detail.plantElectricKw !== null) {
    values.push(
      { key: "per_boiler_kw", label: "Per-boiler electric demand", value: detail.perBoilerElectricKw, unit: "kW", cite: [FUEL_ELEC_CITE] },
      { key: "plant_kw", label: "Total installed electric demand", value: detail.plantElectricKw, unit: "kW", cite: [FUEL_ELEC_CITE] },
    );
    if (detail.perBoilerAmps3Ph !== null && detail.plantAmps3Ph !== null) {
      values.push(
        { key: "per_boiler_amps", label: `Per-boiler 3-phase current (${detail.voltageV} V)`, value: detail.perBoilerAmps3Ph, unit: "A", cite: [FUEL_ELEC_CITE] },
        { key: "plant_amps", label: `Total installed 3-phase current (${detail.voltageV} V)`, value: detail.plantAmps3Ph, unit: "A", cite: [FUEL_ELEC_CITE] },
      );
    }
  }
  if (detail.deltaTF !== null && detail.perBoilerFlowGpm !== null && detail.plantDesignFlowGpm !== null) {
    values.push(
      { key: "delta_t_f", label: "Hydronic design ΔT", value: detail.deltaTF, unit: "delta_degF", cite: [HYDRONIC_FLOW_CITE] },
      { key: "per_boiler_gpm", label: "Per-boiler water flow", value: detail.perBoilerFlowGpm, unit: "gpm", cite: [HYDRONIC_FLOW_CITE] },
      { key: "plant_design_gpm", label: "Plant design water flow", value: detail.plantDesignFlowGpm, unit: "gpm", cite: [HYDRONIC_FLOW_CITE] },
    );
  }
  if (detail.perBoilerSteamLbHr !== null && detail.plantDesignSteamLbHr !== null) {
    values.push(
      { key: "per_boiler_steam_lb_hr", label: "Per-boiler steam evaporation rate", value: detail.perBoilerSteamLbHr, unit: "lb/h", cite: [STEAM_BHP_CITE] },
      { key: "plant_design_steam_lb_hr", label: "Plant design steam rate", value: detail.plantDesignSteamLbHr, unit: "lb/h", cite: [STEAM_BHP_CITE] },
    );
  }
  if (detail.perBoilerCondensateGph !== null && detail.plantCondensateGph !== null) {
    values.push(
      { key: "per_boiler_condensate_gph", label: "Per-boiler flue condensate drain rate", value: detail.perBoilerCondensateGph, unit: "gph", cite: [ASHRAE_CH32] },
      { key: "plant_condensate_gph", label: "Plant flue condensate neutralizer rate", value: detail.plantCondensateGph, unit: "gph", cite: [ASHRAE_CH32] },
    );
  }

  values.push(
    { key: "min_boiler_output_mbh", label: "Single-boiler minimum firing output", value: detail.minSingleBoilerOutputMbh, unit: "MBH", cite: [ASHRAE_CH32] },
    { key: "plant_turndown_ratio", label: "Effective plant turndown ratio", value: detail.plantEffectiveTurndown, unit: "ratio", cite: [ASHRAE_CH32] },
    { key: "short_cycling_risk", label: "Part-load short-cycling risk", value: detail.shortCyclingRisk, unit: null, cite: [ASHRAE_CH32] },
    { key: "condensing_risk", label: "Return-water condensing risk", value: detail.condensingRisk, unit: null, cite: [ASHRAE_CH32] },
    { key: "passes", label: "Overall sizing & efficiency check", value: detail.passes, unit: null, cite: [ASHRAE_CH32, ASHRAE_90_1_6816] },
  );

  // Build steps
  const steps: CalcStep[] = [
    {
      label: "Design load & pickup",
      detail: `Space ${input.design_load_mbh} + DHW ${input.dhw_indirect_load_mbh} + Snowmelt ${input.snowmelt_load_mbh} = ${detail.totalNetLoadMbh} MBH net × ${input.piping_pickup_factor} pickup = ${detail.grossOutputMbh} MBH gross required output.`,
      cite: [ASHRAE_CH32],
    },
    {
      label: "Plant configuration & redundancy",
      detail: `${input.redundancy}: ${detail.totalBoilers} × ${detail.perBoilerOutputMbh} MBH (${detail.activeBoilers} active, ${detail.standbyBoilers} standby) = ${detail.installedCapacityMbh} MBH installed (${round(installedCoverageRatio * 100, 1)}%), ${detail.firmCapacityMbh} MBH firm N-1 (${round(firmCoverageRatio * 100, 1)}% coverage).`,
      cite: [ASHRAE_CH32],
    },
    {
      label: "High-altitude derating",
      detail:
        input.elevation_ft <= ALTITUDE_THRESHOLD_FT
          ? `Elevation ${input.elevation_ft} ft <= ${ALTITUDE_THRESHOLD_FT} ft threshold: no altitude derating (factor = 1.0000).`
          : altitudeDeratePctPer1000Ft === 0
            ? `Elevation ${input.elevation_ft} ft with 0%/1,000 ft derating (${isElectric ? "electric resistance" : "altitude-compensated burner"}): factor = 1.0000.`
            : `Elevation ${input.elevation_ft} ft > ${ALTITUDE_THRESHOLD_FT} ft: ${altitudeDeratePctPer1000Ft}% per 1,000 ft above sea level => factor = 1 - ${(altitudeDeratePctPer1000Ft / 100).toFixed(3)} × ${(input.elevation_ft / 1000).toFixed(3)} = ${detail.altitudeDerateFactor}.`,
      cite: [NFPA_54_ALTITUDE],
    },
    {
      label: "Efficiency & ASHRAE 90.1-2022 Table 6.8.1-6",
      detail:
        req901.minEfficiency === null
          ? `${detail.boilerTypeLabel}: ${round(thermalEfficiency * 100, 1)}%${thermalEfficiencyDefaulted ? " (default)" : ""}; ${req901.bracket}.`
          : `${req901.bracket} (sea-level input ${detail.perBoilerSeaLevelInputMbh} MBH/boiler): required >= ${round(req901.minEfficiency * 100, 1)}% ${req901.metric}, actual ${round(thermalEfficiency * 100, 1)}%${thermalEfficiencyDefaulted ? " (default)" : ""} => ${detail.efficiencyCheck}${req901.metric === "Ec" ? " (comparing thermal efficiency Et conservatively against combustion efficiency Ec)" : ""}.`,
      cite: [ASHRAE_90_1_6816],
    },
    {
      label: "Fuel / electrical demand & BHP",
      detail: isGas
        ? `Per boiler: ${detail.perBoilerSiteInputMbh} MBH site input (${detail.perBoilerSeaLevelInputMbh} MBH sea-level nameplate), ${detail.perBoilerGasCfh} CFH @ ${input.gas_hhv_btu_cf} Btu/ft³, ${detail.perBoilerBhp} BHP. Plant installed: ${detail.plantGasCfh} CFH, ${detail.plantInstalledBhp} BHP.`
        : isOil
          ? `Per boiler: ${detail.perBoilerSiteInputMbh} MBH site input (${detail.perBoilerSeaLevelInputMbh} MBH sea-level), ${detail.perBoilerOilGph} GPH No. 2 oil @ ${input.oil_hhv_btu_gal} Btu/gal, ${detail.perBoilerBhp} BHP. Plant installed: ${detail.plantOilGph} GPH.`
          : `Per boiler: ${detail.perBoilerElectricKw} kW${detail.perBoilerAmps3Ph !== null ? ` (${detail.perBoilerAmps3Ph} A @ ${detail.voltageV} V 3-ph)` : ""}, ${detail.perBoilerBhp} BHP. Plant installed: ${detail.plantElectricKw} kW${detail.plantAmps3Ph !== null ? ` (${detail.plantAmps3Ph} A)` : ""}.`,
      cite: [FUEL_ELEC_CITE, STEAM_BHP_CITE],
    },
    {
      label: isSteam ? "Steam evaporation rate" : "Hydronic water flow & condensing check",
      detail: isSteam
        ? `Saturated steam @ ${detail.steamPressurePsig} psig (h_fg = ${detail.steamHfgBtuLb} Btu/lb): ${detail.perBoilerSteamLbHr} lb/h per boiler, ${detail.plantDesignSteamLbHr} lb/h at design peak.`
        : `Supply/return ${detail.supplyWaterTempF}/${detail.returnWaterTempF} °F (ΔT = ${detail.deltaTF} °F, ${detail.glycolPct}% glycol, SG ${detail.fluidSg}, cp ${detail.fluidCp}): ${detail.perBoilerFlowGpm} gpm per boiler, ${detail.plantDesignFlowGpm} gpm design peak${isCondensing ? `; return ${detail.returnWaterTempF} °F vs ${CONDENSING_DEW_POINT_F} °F dew point (${condensingRisk ? "WARNING: non-condensing regime" : "condensing OK"})` : ""}.`,
      cite: [isSteam ? STEAM_BHP_CITE : HYDRONIC_FLOW_CITE, ASHRAE_CH32],
    },
    {
      label: "Part-load turndown & minimum load",
      detail: `${detail.turndownRatio}:1 single-boiler turndown${turndownDefaulted ? " (default)" : ""} => min single-boiler output ${detail.minSingleBoilerOutputMbh} MBH, effective plant turndown ${detail.plantEffectiveTurndown}:1${minBuildingLoadMbh !== null ? ` vs ${minBuildingLoadMbh} MBH min building load (${shortCyclingRisk ? "short-cycling risk" : "OK"})` : " (min_building_load_mbh not given — short-cycling not checked)"}.`,
      cite: [ASHRAE_CH32],
    },
  ];

  // Build issues (errors, warnings, info)
  const issues: CalcIssue[] = [];
  if (!installedMeetsPeak) {
    issues.push({
      severity: "error",
      message: `Total installed boiler capacity (${detail.installedCapacityMbh} MBH) is below required gross output (${detail.grossOutputMbh} MBH). Increase boiler_count or per_boiler_output_mbh.`,
      cite: [ASHRAE_CH32],
    });
  }
  if (!firmMeetsRequirement) {
    issues.push({
      severity: "error",
      message: `Firm capacity with one boiler out of service (${detail.firmCapacityMbh} MBH, ${round(firmCoverageRatio * 100, 1)}% coverage) does not meet ${input.redundancy} redundancy requirement for ${detail.grossOutputMbh} MBH gross output.`,
      cite: [ASHRAE_CH32],
    });
  }
  if (!efficiencyPass && req901.minEfficiency !== null) {
    issues.push({
      severity: "error",
      message: `Boiler thermal efficiency (${round(thermalEfficiency * 100, 1)}%) is below ASHRAE 90.1-2022 Table 6.8.1-6 minimum of ${round(req901.minEfficiency * 100, 1)}% ${req901.metric} for ${req901.bracket}.`,
      cite: [ASHRAE_90_1_6816],
    });
  }
  if (input.redundancy === "N" && detail.totalBoilers === 1) {
    issues.push({
      severity: "warning",
      message: "Single-boiler (N) plant has 0 MBH firm capacity when the sole boiler is out of service. Verify whether N+1 or 2x67% partial redundancy is required.",
      cite: [ASHRAE_CH32],
    });
  }
  if (condensingRisk === true && detail.returnWaterTempF !== null) {
    issues.push({
      severity: "warning",
      message: `Design return water temperature (${detail.returnWaterTempF} °F) exceeds the ~${CONDENSING_DEW_POINT_F} °F natural-gas flue dew point; condensing efficiency will degrade toward non-condensing (~84–86%) at design load. Lower return temperature or apply outdoor reset.`,
      cite: [ASHRAE_CH32],
    });
  }
  if (shortCyclingRisk === true && minBuildingLoadMbh !== null) {
    issues.push({
      severity: "warning",
      message: `Short-cycling risk: single-boiler minimum firing output (${detail.minSingleBoilerOutputMbh} MBH at ${detail.turndownRatio}:1 turndown) exceeds minimum building load (${minBuildingLoadMbh} MBH). Increase burner turndown, use smaller modular boilers, or add a thermal buffer tank.`,
      cite: [ASHRAE_CH32],
    });
  }
  if (isCondensing && detail.plantCondensateGph !== null) {
    issues.push({
      severity: "info",
      message: `Condensing flue condensate (~${detail.plantCondensateGph} GPH plant peak at ${CONDENSATE_GPH_PER_100_MBH} GPH/100 MBH input, pH ~3.2–4.2) requires corrosion-resistant drain piping and a condensate neutralizer sized >= ${detail.plantCondensateGph} GPH.`,
      cite: [ASHRAE_CH32],
    });
  }
  if (input.elevation_ft > ALTITUDE_THRESHOLD_FT && altitudeDeratePctPer1000Ft === 0 && !isElectric) {
    issues.push({
      severity: "info",
      message: `Zero altitude derating specified at ${input.elevation_ft} ft elevation (altitude-compensated premix burner assumed); verify manufacturer high-altitude listing and combustion setup.`,
      cite: [NFPA_54_ALTITUDE],
    });
  }

  return { values, steps, issues, detail };
}

export const boilerSizingCalc = defineCalc({
  id: BOILER_SIZING_CALC_ID,
  version: "1.0.0",
  domain: "mechanical",
  title: "Commercial heating boiler plant sizing (ASHRAE Ch. 32 & 90.1-2022)",
  summary:
    "Sizes a commercial heating boiler plant per ASHRAE Handbook—HVAC Systems and Equipment Chapter 32 and checks minimum efficiency against ASHRAE 90.1-2022 Table 6.8.1-6. Computes net and gross output (with piping/pickup, indirect DHW, and snowmelt loads), N / N+1 / 2x67% / 3x50% / custom firm capacity, NFPA 54 / IFGC high-altitude derating and sea-level nameplate input, condensing return-water dew-point risk (~130 °F), glycol-corrected hydronic flow (gpm) or saturated steam rate (lb/h), fuel supply (gas CFH, No. 2 oil GPH, or electric kW and 3-phase amps), boiler horsepower (BHP), condensate neutralizer rate, and part-load turndown / short-cycling risk. Does not size flue venting, expansion tanks, or hydronic pumps.",
  codeFamily: null,
  needsModel: false,
  input: boilerSizingInputSchema,
  example: {
    design_load_mbh: 1200,
    piping_pickup_factor: 1.0,
    redundancy: "2x67%",
    boiler_type: "gas_condensing_hw",
    thermal_efficiency: 0.94,
    supply_water_temp_f: 160,
    return_water_temp_f: 120,
    elevation_ft: 0,
    turndown_ratio: 10,
    min_building_load_mbh: 120,
  },
  references: BOILER_SIZING_REFERENCES,
  run: (input) => runBoilerSizing(input),
});
