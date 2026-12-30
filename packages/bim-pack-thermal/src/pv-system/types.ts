// SPDX-License-Identifier: Apache-2.0

/**
 * Shared types for hourly rooftop PV generation, heat pump electric coupling,
 * battery storage dispatch, configurable tariffs, and lifetime cost comparison.
 *
 * Pure TypeScript, zero Node-only imports, and strictly free of country-specific
 * subsidies or regulatory policy tables (callers inject optional generic
 * `ExternalCostAdjustment` entries when needed).
 */

export interface HourlyWeatherPoint {
  /** Calendar month (1–12). */
  readonly month: number;
  /** Day of month (1–31). */
  readonly day: number;
  /** Hour ending (1–24, matching EPW convention: hour 1 covers 00:00–01:00). */
  readonly hour: number;
  /** Day of year (1–365). */
  readonly dayOfYear: number;
  /** Outdoor dry-bulb temperature, °C. */
  readonly dryBulbC: number;
  /** Global Horizontal Irradiance, W/m². */
  readonly ghiWPerM2: number;
  /** Direct Normal Irradiance, W/m². */
  readonly dniWPerM2: number;
  /** Diffuse Horizontal Irradiance, W/m². */
  readonly dhiWPerM2: number;
  /** Wind speed, m/s. */
  readonly windSpeedMPerS: number;
  /** Ground reflectance (albedo), [0, 1]. */
  readonly albedo: number;
}

export interface HourlyWeatherSeries {
  readonly points: readonly HourlyWeatherPoint[];
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  readonly timeZoneOffsetHours: number;
  readonly trueNorthDeg: number;
  readonly source: "epw_text" | "custom_hourly" | "starter_tmy";
  readonly stationLabel: string;
  readonly climateZone: string;
  readonly warnings: readonly string[];
}

export interface PvArraySpec {
  readonly id?: string;
  readonly label?: string;
  /** Explicit DC nameplate capacity in kW. When omitted, derived from `areaM2 * packingFactor * moduleEfficiency`. */
  readonly ratedDcKw?: number;
  /** Gross roof or array footprint area in m². */
  readonly areaM2?: number;
  /** Usable module packing fraction in (0, 1] (default 0.75 pitched, 0.55 flat). */
  readonly packingFactor?: number;
  /** Module STC efficiency in (0, 1] (default 0.21, i.e. 210 W/m²). */
  readonly moduleEfficiency?: number;
  /** Array tilt from horizontal in degrees, [0, 90]. */
  readonly tiltDeg: number;
  /** Array azimuth clockwise from True North in degrees, [0, 360) (180 = South). */
  readonly azimuthTrueDeg: number;
  /** DC-to-AC inverter sizing ratio (default 1.2). */
  readonly dcAcRatio?: number;
  /** Nominal inverter AC conversion efficiency in (0, 1] (default 0.96). */
  readonly inverterEfficiency?: number;
  /** System DC/soiling/wiring/mismatch loss fraction in [0, 1) (default 0.14). */
  readonly systemLossFraction?: number;
  /** Temperature coefficient of maximum power in 1/°C (default -0.0035). */
  readonly tempCoeffPerC?: number;
  /** Nominal Operating Cell Temperature in °C (default 45). */
  readonly noctC?: number;
  /** Optional constant direct-beam shading transmittance in [0, 1] (1 = unshaded). */
  readonly shadingFactor?: number;
  /** Optional per-hour shading transmittance array in [0, 1]. */
  readonly hourlyShadingFactors?: readonly number[];
  /** Sky view factor for diffuse sky irradiance in [0, 1] (default 1.0). */
  readonly skyViewFactor?: number;
  readonly sourceSurfaceId?: string;
  readonly sourceElementId?: string;
}

export interface ResolvedPvArray {
  readonly id: string;
  readonly label: string;
  readonly areaM2: number;
  readonly ratedDcKw: number;
  readonly ratedAcKw: number;
  readonly tiltDeg: number;
  readonly azimuthTrueDeg: number;
  readonly moduleEfficiency: number;
  readonly dcAcRatio: number;
  readonly inverterEfficiency: number;
  readonly systemLossFraction: number;
  readonly tempCoeffPerC: number;
  readonly noctC: number;
  readonly meanShadingTransmittance: number;
  readonly skyViewFactor: number;
  readonly shadingSource: "model_3d_raycast" | "hourly_override" | "constant_override" | "unshaded";
  readonly sourceSurfaceId?: string;
  readonly sourceElementId?: string;
}

export interface PvConfig {
  readonly enabled?: boolean;
  /** Explicit PV arrays; when omitted, automatically extracted from the model's exterior roof surfaces. */
  readonly arrays?: readonly PvArraySpec[];
  /** Fraction of extracted roof area usable for PV modules (default 0.65). */
  readonly roofUtilizationFraction?: number;
  /** Default rack tilt for flat roofs (tilt < 3°), degrees (default 10). */
  readonly defaultFlatRoofTiltDeg?: number;
  /** Default rack azimuth for flat roofs, degrees from True North (default 180 in N hemisphere, 0 in S hemisphere). */
  readonly defaultFlatRoofAzimuthTrueDeg?: number;
  readonly moduleEfficiency?: number;
  readonly dcAcRatio?: number;
  readonly inverterEfficiency?: number;
  readonly systemLossFraction?: number;
  readonly tempCoeffPerC?: number;
  readonly noctC?: number;
  /** Cast 3D occlusion rays against model walls/slabs/columns/roofs (default true). */
  readonly useModelShading?: boolean;
  /** Apply wind convective cooling correction to NOCT cell temperature (default true). */
  readonly windCooling?: boolean;
  /** Optional target total DC kW scaling extracted/configured arrays proportionally (useful for sizing sweeps). */
  readonly scaleRatedDcKw?: number;
}

export type HeatPumpMode = "heating_only" | "heating_and_cooling" | "heating_cooling_dhw";
export type HeatPumpBackupType = "electric_resistance" | "fuel";

export interface HeatPumpConfig {
  readonly enabled?: boolean;
  readonly mode?: HeatPumpMode;
  /** Rated thermal heating capacity at rated outdoor temperature, kW. Auto-sized from peak load when omitted. */
  readonly ratedHeatingCapacityKw?: number;
  /** Rated thermal cooling capacity, kW. Auto-sized from peak load when omitted. */
  readonly ratedCoolingCapacityKw?: number;
  /** Rated heating COP at `ratedHeatingTempC` (default 3.5). */
  readonly ratedHeatingCop?: number;
  /** Outdoor dry-bulb temperature for rated heating COP/capacity, °C (default 7). */
  readonly ratedHeatingTempC?: number;
  /** Rated cooling COP at `ratedCoolingTempC` (default 3.8). */
  readonly ratedCoolingCop?: number;
  /** Outdoor dry-bulb temperature for rated cooling COP, °C (default 35). */
  readonly ratedCoolingTempC?: number;
  /** Nominal COP when serving domestic hot water (default 2.8). */
  readonly dhwCop?: number;
  /** Low outdoor temperature cutoff below which backup serves heating, °C (default -15). */
  readonly minOperatingTempC?: number;
  /** Fractional heating COP change per °C outdoor temperature (default 0.025). */
  readonly heatingCopSlopePerC?: number;
  /** Fractional cooling COP change per °C outdoor temperature (default -0.020). */
  readonly coolingCopSlopePerC?: number;
  /** Fractional heating capacity change per °C outdoor temperature (default 0.020). */
  readonly heatingCapacitySlopePerC?: number;
  /** Minimum clamped heat pump COP (default 1.2). */
  readonly minCop?: number;
  /** Maximum clamped heat pump COP (default 6.0). */
  readonly maxCop?: number;
  /** Backup heating source when below cutoff or exceeding capacity (default "electric_resistance"). */
  readonly backupType?: HeatPumpBackupType;
  /** Thermal efficiency of backup heating (default 1.0 electric, 0.85 fuel). */
  readonly backupEfficiency?: number;
  /** Baseline (non-heat-pump) heating thermal efficiency (default 0.85). */
  readonly baselineHeatingEfficiency?: number;
  /** Baseline (non-heat-pump) electric cooling COP (default 3.2). */
  readonly baselineCoolingCop?: number;
  /** Baseline (non-heat-pump) DHW thermal efficiency (default 0.82). */
  readonly baselineDhwEfficiency?: number;
}

export type BatteryDispatchStrategy = "self_consumption" | "tou_arbitrage" | "peak_shaving";

export interface BatteryConfig {
  /** Nominal energy storage capacity, kWh (0 disables storage). */
  readonly capacityKwh: number;
  /** Maximum AC charge power, kW (default 0.5 * capacityKwh). */
  readonly maxChargeKw?: number;
  /** Maximum AC discharge power, kW (default 0.5 * capacityKwh). */
  readonly maxDischargeKw?: number;
  /** AC-to-AC round-trip efficiency in (0, 1] (default 0.90). */
  readonly roundTripEfficiency?: number;
  /** Optional explicit AC-to-DC charge efficiency in (0, 1]. */
  readonly chargeEfficiency?: number;
  /** Optional explicit DC-to-AC discharge efficiency in (0, 1]. */
  readonly dischargeEfficiency?: number;
  /** Minimum allowed state of charge fraction in [0, 1) (default 0.10). */
  readonly minSocFraction?: number;
  /** Maximum allowed state of charge fraction in (0, 1] (default 0.95). */
  readonly maxSocFraction?: number;
  /** Initial state of charge fraction in [minSoc, maxSoc] (default 0.50). */
  readonly initialSocFraction?: number;
  /** Fractional self-discharge loss per hour (default 0). */
  readonly selfDischargePerHour?: number;
  /** Optional grid export power cap in kW; surplus beyond cap is curtailed. */
  readonly exportLimitKw?: number;
  /** Dispatch control strategy (default "self_consumption"). */
  readonly strategy?: BatteryDispatchStrategy;
  /** Target SoC fraction for off-peak grid pre-charging under `"tou_arbitrage"` (default 0.85). */
  readonly touGridChargeTargetSoc?: number;
  /** Target grid import ceiling (kW) under `"peak_shaving"`. Auto-derived when omitted. */
  readonly peakShavingThresholdKw?: number;
}

export interface TouRateSchedule {
  readonly offPeak: number;
  readonly midPeak?: number;
  readonly peak: number;
  /** Clock hours 0–23 (start of hour, e.g. 16..20 for 4 PM–9 PM) billed at `peak`. */
  readonly peakHours: readonly number[];
  /** Optional clock hours 0–23 billed at `midPeak`. */
  readonly midPeakHours?: readonly number[];
  /** When true, weekend days (Sat/Sun of a Jan-1-Sunday calendar) are billed at `offPeak` (default true). */
  readonly weekendOffPeak?: boolean;
}

export interface Hourly24RateSchedule {
  /** 24 hourly rates indexed by hour 0..23. */
  readonly hourly24: readonly number[];
}

export type TariffRateSchedule = number | TouRateSchedule | Hourly24RateSchedule;

export interface TariffConfig {
  readonly currency?: string;
  /** Retail electricity import tariff per kWh (default 0.14). */
  readonly importRate?: TariffRateSchedule;
  /** Grid export compensation / feed-in rate per kWh (default 0.05). */
  readonly exportRate?: TariffRateSchedule;
  /** Fixed utility standing charge per month (default 0). */
  readonly fixedMonthlyCharge?: number;
  /** Monthly peak grid import demand charge per kW (default 0). */
  readonly monthlyDemandChargePerKw?: number;
  /** Non-electric heating/DHW fuel rate per kWh thermal input (default ~0.041, i.e. $1.20/therm). */
  readonly fuelRatePerKwh?: number;
  /** Annual electricity tariff escalation rate (default 0.02). */
  readonly annualElectricityEscalation?: number;
  /** Annual fuel tariff escalation rate (default 0.02). */
  readonly annualFuelEscalation?: number;
}

/**
 * Generic, country-agnostic financial adjustment hook. Keeps jurisdiction-specific
 * subsidies, tax credits, levies, and regulatory rules strictly outside core physics.
 */
export interface ExternalCostAdjustment {
  readonly label: string;
  readonly kind: "upfront_credit" | "annual_fixed" | "per_kwh_generated" | "per_kwh_exported";
  /** Positive values reduce net cost (credit/rebate); negative values increase cost (fee/levy). */
  readonly amount: number;
  /** Applicable duration in years for recurring adjustments (defaults to full analysis period). */
  readonly durationYears?: number;
  readonly basis?: string;
}

export interface EconomicsConfig {
  /** Analysis horizon in years (default 25). */
  readonly analysisPeriodYears?: number;
  /** Real/nominal annual discount rate (default 0.05). */
  readonly discountRate?: number;
  /** Installed PV capital cost per kW DC (default 2200). */
  readonly pvCapexPerKw?: number;
  /** Installed battery capital cost per kWh nominal capacity (default 650). */
  readonly batteryCapexPerKwh?: number;
  /** Explicit installed heat pump capital cost (overrides `heatPumpCapexPerKw`). */
  readonly heatPumpCapex?: number;
  /** Installed heat pump capital cost per kW rated heating capacity (default 1200). */
  readonly heatPumpCapexPerKw?: number;
  /** Annual O&M as a fraction of gross system capex (default 0.01). */
  readonly annualOmFractionOfCapex?: number;
  /** Battery replacement year (default 12; set 0 to disable replacement). */
  readonly batteryReplacementYear?: number;
  /** Battery replacement cost as fraction of initial battery capex (default 0.70). */
  readonly batteryReplacementCostFraction?: number;
  /** Inverter replacement year (default 15; set 0 to disable replacement). */
  readonly inverterReplacementYear?: number;
  /** Inverter replacement cost per kW DC (default 200). */
  readonly inverterReplacementCostPerKw?: number;
  /** Annual PV output degradation rate (default 0.005). */
  readonly pvAnnualDegradation?: number;
  /** Annual battery usable capacity degradation rate (default 0.02). */
  readonly batteryAnnualDegradation?: number;
  /** Optional generic policy/incentive/fee adjustments kept external to core physics. */
  readonly costAdjustments?: readonly ExternalCostAdjustment[];
}

export interface EnergyPlusHourlyInput {
  /** Raw EnergyPlus `eplusout.eso` text with hourly/timestep facility or zone variables. */
  readonly esoText?: string;
  /** Raw EnergyPlus hourly `eplusmtr.csv` text. */
  readonly meterCsv?: string;
  /** Explicit hourly base (non-HVAC) building electricity demand, kW. */
  readonly electricLoadKw?: readonly number[];
  /** Explicit hourly space heating thermal load, kW thermal. */
  readonly heatingThermalKw?: readonly number[];
  /** Explicit hourly space cooling thermal load, kW thermal. */
  readonly coolingThermalKw?: readonly number[];
  /** Explicit hourly domestic hot water thermal load, kW thermal. */
  readonly dhwThermalKw?: readonly number[];
}

export interface PvBatteryHeatPumpOptions {
  readonly weatherRef?: string;
  readonly epwText?: string;
  readonly weather?: readonly HourlyWeatherPoint[];
  readonly latitudeDeg?: number;
  readonly longitudeDeg?: number;
  readonly timeZoneOffsetHours?: number;
  readonly trueNorthDeg?: number;
  readonly energyPlus?: EnergyPlusHourlyInput;
  readonly pv?: PvConfig;
  readonly heatPump?: HeatPumpConfig;
  readonly battery?: BatteryConfig;
  readonly tariff?: TariffConfig;
  readonly economics?: EconomicsConfig;
  /** Include full hourly arrays in the output (default false to keep reports compact). */
  readonly includeHourlySeries?: boolean;
}

export interface MonthlyEnergyBalanceRow {
  readonly month: number;
  readonly label: string;
  readonly pvGenerationKwh: number;
  readonly baseElectricDemandKwh: number;
  readonly heatPumpElectricKwh: number;
  readonly backupHeatingElectricKwh: number;
  readonly conventionalCoolingElectricKwh: number;
  readonly totalElectricDemandKwh: number;
  readonly fuelInputKwh: number;
  readonly selfConsumedKwh: number;
  readonly batteryChargeKwh: number;
  readonly batteryDischargeKwh: number;
  readonly gridImportKwh: number;
  readonly gridExportKwh: number;
  readonly curtailmentKwh: number;
  readonly peakGridImportKw: number;
  readonly importCost: number;
  readonly exportCredit: number;
  readonly demandCharge: number;
  readonly fixedCharge: number;
  readonly fuelCost: number;
  readonly netEnergyCost: number;
}

export interface HourlyTimelineSeries {
  readonly pvAcKw: readonly number[];
  readonly baseElectricKw: readonly number[];
  readonly heatPumpElecKw: readonly number[];
  readonly conventionalCoolingElecKw: readonly number[];
  readonly backupElecKw: readonly number[];
  readonly totalElectricDemandKw: readonly number[];
  readonly fuelInputKw: readonly number[];
  readonly batteryChargeKw: readonly number[];
  readonly batteryDischargeKw: readonly number[];
  readonly batterySocKwh: readonly number[];
  readonly gridImportKw: readonly number[];
  readonly gridExportKw: readonly number[];
  readonly curtailmentKw: readonly number[];
  readonly importPricePerKwh: readonly number[];
  readonly exportPricePerKwh: readonly number[];
}

export interface HeatPumpSummary {
  readonly enabled: boolean;
  readonly mode: HeatPumpMode;
  readonly ratedHeatingCapacityKw: number;
  readonly ratedCoolingCapacityKw: number;
  readonly heatingThermalServedKwh: number;
  readonly backupHeatingThermalKwh: number;
  readonly coolingThermalServedKwh: number;
  /** Demand outside heat pump capacity, modeled at the conventional cooling COP. */
  readonly conventionalCoolingThermalKwh: number;
  readonly conventionalCoolingElecKwh: number;
  readonly dhwThermalServedKwh: number;
  readonly heatPumpHeatingElecKwh: number;
  readonly backupHeatingElecKwh: number;
  readonly heatPumpCoolingElecKwh: number;
  readonly heatPumpDhwElecKwh: number;
  readonly totalHeatPumpElecKwh: number;
  readonly fuelInputKwh: number;
  readonly seasonalHeatingCop: number | null;
  readonly seasonalCoolingCop: number | null;
  readonly hoursBelowCutoff: number;
}

export interface BatterySummary {
  readonly capacityKwh: number;
  readonly usableCapacityKwh: number;
  readonly maxChargeKw: number;
  readonly maxDischargeKw: number;
  readonly strategy: BatteryDispatchStrategy;
  readonly roundTripEfficiency: number;
  readonly totalChargedKwh: number;
  readonly totalDischargedKwh: number;
  readonly totalLossesKwh: number;
  readonly equivalentFullCycles: number;
  readonly startSocKwh: number;
  readonly endSocKwh: number;
  readonly peakImportReductionKw: number;
}

export interface EnergyBalanceTotals {
  readonly hours: number;
  readonly pvDcPotentialKwh: number;
  readonly pvGenerationKwh: number;
  readonly inverterClippingKwh: number;
  readonly specificYieldKwhPerKwp: number;
  readonly baseElectricDemandKwh: number;
  readonly heatPumpElectricKwh: number;
  readonly backupHeatingElectricKwh: number;
  readonly conventionalCoolingElectricKwh: number;
  readonly totalElectricDemandKwh: number;
  readonly fuelInputKwh: number;
  readonly directPvSelfConsumedKwh: number;
  readonly totalSelfConsumedKwh: number;
  readonly gridImportKwh: number;
  readonly gridExportKwh: number;
  readonly curtailmentKwh: number;
  readonly selfConsumptionPct: number;
  readonly selfSufficiencyPct: number;
  readonly peakGridImportKw: number;
  readonly peakGridExportKw: number;
  /** Maximum hourly absolute residual |supply - demand| across all timesteps, kW. */
  readonly energyConservationMaxErrorKw: number;
  /** True when every hourly balance residual is within 1e-6 kW. */
  readonly energyBalanced: boolean;
}

export interface TariffCostSummary {
  readonly currency: string;
  readonly year1ImportCost: number;
  readonly year1ExportCredit: number;
  readonly year1DemandCharge: number;
  readonly year1FixedCharge: number;
  readonly year1FuelCost: number;
  readonly year1NetEnergyCost: number;
  readonly year1AdjustmentsCredit: number;
}

export interface LifetimeEconomicsSummary {
  readonly currency: string;
  readonly analysisPeriodYears: number;
  readonly discountRate: number;
  readonly pvCapex: number;
  readonly batteryCapex: number;
  readonly heatPumpCapex: number;
  readonly grossCapex: number;
  readonly upfrontAdjustmentsCredit: number;
  readonly netCapex: number;
  readonly lifetimeEnergyCostNpv: number;
  readonly lifetimeOmAndReplacementNpv: number;
  readonly lifetimeAdjustmentsNpv: number;
  readonly totalLifetimeCostNpv: number;
  readonly year1SavingsVsBaseline: number | null;
  readonly npvSavingsVsBaseline: number | null;
  readonly simplePaybackYears: number | null;
  readonly discountedPaybackYears: number | null;
  readonly pvLcoePerKwh: number | null;
}

export interface PvBatteryHeatPumpResult {
  readonly weather: {
    readonly source: HourlyWeatherSeries["source"];
    readonly stationLabel: string;
    readonly climateZone: string;
    readonly latitudeDeg: number;
    readonly longitudeDeg: number;
    readonly timeZoneOffsetHours: number;
    readonly trueNorthDeg: number;
    readonly hours: number;
  };
  readonly loadSource: "energyplus_eso" | "energyplus_csv" | "custom_hourly" | "model_analytical";
  readonly roofAreaM2: number;
  readonly pvTotalDcKw: number;
  readonly pvTotalAcKw: number;
  readonly arrays: readonly ResolvedPvArray[];
  readonly heatPump: HeatPumpSummary;
  readonly battery: BatterySummary;
  readonly annual: EnergyBalanceTotals;
  readonly tariff: TariffCostSummary;
  readonly economics: LifetimeEconomicsSummary;
  readonly monthly: readonly MonthlyEnergyBalanceRow[];
  readonly hourly?: HourlyTimelineSeries;
  readonly warnings: readonly string[];
}

export interface EnergySystemScenarioSpec {
  readonly id: string;
  readonly label: string;
  readonly pv?: PvConfig;
  readonly heatPump?: HeatPumpConfig;
  readonly battery?: BatteryConfig;
  readonly economics?: EconomicsConfig;
}

export interface CompareEnergySystemScenariosOptions extends Omit<PvBatteryHeatPumpOptions, "pv" | "heatPump" | "battery"> {
  /** Base PV configuration shared by scenarios that enable PV. */
  readonly pv?: PvConfig;
  /** Base heat pump configuration shared by scenarios that enable the heat pump. */
  readonly heatPump?: HeatPumpConfig;
  /** Base battery configuration shared by scenarios that enable storage (default 20 kWh if omitted). */
  readonly battery?: BatteryConfig;
  /** Optional custom scenario list; defaults to Baseline, PV Only, PV + Heat Pump, PV + Heat Pump + Battery. */
  readonly scenarios?: readonly EnergySystemScenarioSpec[];
}

export interface EnergySystemScenarioRow {
  readonly id: string;
  readonly label: string;
  readonly pvDcKw: number;
  readonly batteryCapacityKwh: number;
  readonly heatPumpEnabled: boolean;
  readonly pvGenerationKwh: number;
  readonly totalElectricDemandKwh: number;
  readonly fuelInputKwh: number;
  readonly gridImportKwh: number;
  readonly gridExportKwh: number;
  readonly selfConsumptionPct: number;
  readonly selfSufficiencyPct: number;
  readonly peakGridImportKw: number;
  readonly year1NetEnergyCost: number;
  readonly netCapex: number;
  readonly totalLifetimeCostNpv: number;
  readonly year1SavingsVsBaseline: number;
  readonly npvSavingsVsBaseline: number;
  readonly simplePaybackYears: number | null;
  readonly discountedPaybackYears: number | null;
  readonly energyBalanced: boolean;
  readonly result: PvBatteryHeatPumpResult;
}

export interface EnergySystemScenarioComparison {
  readonly currency: string;
  readonly weatherLabel: string;
  readonly climateZone: string;
  readonly loadSource: PvBatteryHeatPumpResult["loadSource"];
  readonly baselineId: string;
  readonly scenarios: readonly EnergySystemScenarioRow[];
  readonly rankedByLifetimeCost: readonly string[];
  readonly rankedByYear1Cost: readonly string[];
  readonly rankedBySelfSufficiency: readonly string[];
  readonly warnings: readonly string[];
}

export type SystemOptimizationObjective =
  | "min_lifetime_cost"
  | "max_npv_savings"
  | "max_self_sufficiency"
  | "min_grid_import";

export interface OptimizePvBatteryOptions extends Omit<PvBatteryHeatPumpOptions, "includeHourlySeries"> {
  /** Candidate PV DC sizes in kW (defaults to 0%, 50%, 75%, 100% of extracted roof PV capacity). */
  readonly pvSizesKw?: readonly number[];
  /** Candidate battery capacities in kWh (defaults to [0, 10, 20, 40] scaled to load). */
  readonly batterySizesKwh?: readonly number[];
  /** Candidate dispatch strategies (defaults to ["self_consumption"]). */
  readonly strategies?: readonly BatteryDispatchStrategy[];
  /** Whether to evaluate both heat pump off and on (defaults to [heatPump.enabled ?? true]). */
  readonly heatPumpOptions?: readonly boolean[];
  /** Optimization objective (default "min_lifetime_cost"). */
  readonly objective?: SystemOptimizationObjective;
  /** Optional maximum net capex budget constraint. */
  readonly maxNetCapex?: number;
  /** Optional maximum simple payback constraint in years. */
  readonly maxSimplePaybackYears?: number;
}

export interface OptimizationCandidateRow {
  readonly pvDcKw: number;
  readonly batteryCapacityKwh: number;
  readonly strategy: BatteryDispatchStrategy;
  readonly heatPumpEnabled: boolean;
  readonly pvGenerationKwh: number;
  readonly gridImportKwh: number;
  readonly gridExportKwh: number;
  readonly selfConsumptionPct: number;
  readonly selfSufficiencyPct: number;
  readonly peakGridImportKw: number;
  readonly year1NetEnergyCost: number;
  readonly netCapex: number;
  readonly totalLifetimeCostNpv: number;
  readonly npvSavingsVsBaseline: number;
  readonly simplePaybackYears: number | null;
  readonly feasible: boolean;
}

export interface PvBatteryOptimizationResult {
  readonly objective: SystemOptimizationObjective;
  readonly currency: string;
  readonly baseline: EnergySystemScenarioRow;
  readonly recommended: OptimizationCandidateRow;
  readonly candidates: readonly OptimizationCandidateRow[];
  readonly evaluatedCount: number;
  readonly feasibleCount: number;
  readonly warnings: readonly string[];
}

export interface PvBenchmarkSpec {
  readonly latitudeDeg: number;
  readonly longitudeDeg: number;
  readonly timeZoneOffsetHours: number;
  readonly trueNorthDeg?: number;
  readonly weather: readonly HourlyWeatherPoint[];
  readonly arrays: readonly PvArraySpec[];
  readonly electricLoadKw: readonly number[];
  readonly heatingThermalKw?: readonly number[];
  readonly coolingThermalKw?: readonly number[];
  readonly dhwThermalKw?: readonly number[];
  readonly heatPump?: HeatPumpConfig;
  readonly battery?: BatteryConfig;
  readonly tariff?: TariffConfig;
  readonly economics?: EconomicsConfig;
  readonly windCooling?: boolean;
  readonly includeHourlySeries?: boolean;
}
