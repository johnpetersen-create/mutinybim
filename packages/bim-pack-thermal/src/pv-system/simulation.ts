// SPDX-License-Identifier: Apache-2.0

import type { ModelState } from "@permitzip/bim-kernel";
import { dispatchBatteryTimeline } from "./battery-dispatch";
import { coupleHeatPumpLoads, resolveBuildingHourlyLoads, type BuildingHourlyLoads } from "./loads-and-heat-pump";
import { extractModelPvArrays, prepareModelPvExtraction, resolveExplicitPvArrays, simulateHourlyPvGeneration, type ExtractedPvArrays } from "./roof-pv";
import {
  DEFAULT_EXPORT_RATE_USD_PER_KWH,
  evaluateLifetimeEconomics,
  evaluateTariffCosts,
  resolveHourlyTariffSeries,
} from "./tariffs-and-economics";
import { DEFAULT_ELECTRICITY_RATE_USD_PER_KWH } from "../epjson/annual-and-scenarios";
import { resolveHourlyWeatherForModel } from "./weather-hourly";
import type {
  BatteryConfig,
  BatteryDispatchStrategy,
  CompareEnergySystemScenariosOptions,
  EconomicsConfig,
  EnergySystemScenarioComparison,
  EnergySystemScenarioRow,
  EnergySystemScenarioSpec,
  HeatPumpConfig,
  HourlyWeatherPoint,
  HourlyWeatherSeries,
  MonthlyEnergyBalanceRow,
  OptimizationCandidateRow,
  OptimizePvBatteryOptions,
  PvBatteryHeatPumpOptions,
  PvBatteryHeatPumpResult,
  PvBatteryOptimizationResult,
  PvBenchmarkSpec,
  PvConfig,
  SystemOptimizationObjective,
  TariffConfig,
} from "./types";

/**
 * Integrated hourly PV generation, heat pump electric coupling, battery storage
 * dispatch, scenario comparison, sizing optimization, and deterministic benchmark.
 *
 * Pure TypeScript, zero Node-only imports, country-agnostic tariff/economics core.
 */

const MONTH_LABELS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

function roundN(v: number, digits = 3): number {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function scaleExtractedArrays(extracted: ExtractedPvArrays, targetDcKw: number): ExtractedPvArrays {
  const target = Math.max(0, targetDcKw);
  if (target <= 0 || extracted.arrays.length === 0) {
    return { roofAreaM2: extracted.roofAreaM2, arrays: [], warnings: extracted.warnings };
  }
  const baseTotal = extracted.arrays.reduce((s, a) => s + a.spec.ratedDcKw, 0);
  if (baseTotal <= 0) {
    return { roofAreaM2: extracted.roofAreaM2, arrays: [], warnings: extracted.warnings };
  }
  const scale = target / baseTotal;
  return {
    roofAreaM2: extracted.roofAreaM2,
    warnings: extracted.warnings,
    arrays: extracted.arrays.map((item) => {
      const ratedDcKw = roundN(item.spec.ratedDcKw * scale, 3);
      const ratedAcKw = roundN(ratedDcKw / item.spec.dcAcRatio, 3);
      return {
        ...item,
        spec: {
          ...item.spec,
          ratedDcKw,
          ratedAcKw,
        },
      };
    }),
  };
}

interface CoreEvalContext {
  readonly weather: HourlyWeatherSeries;
  readonly loads: BuildingHourlyLoads;
  readonly extractedPv: ExtractedPvArrays;
  readonly pvConfig?: PvConfig;
  readonly heatPumpConfig?: HeatPumpConfig;
  readonly batteryConfig?: BatteryConfig;
  readonly tariffConfig?: TariffConfig;
  readonly economicsConfig?: EconomicsConfig;
  readonly includeHourlySeries?: boolean;
  readonly baselineComparison?: {
    readonly year1NetEnergyCost: number;
    readonly totalLifetimeCostNpv: number;
    readonly netCapex: number;
  };
}

function evaluateTimeline(ctx: CoreEvalContext): PvBatteryHeatPumpResult {
  const { weather, loads, extractedPv } = ctx;
  const n = weather.points.length;

  const pvEnabled = ctx.pvConfig?.enabled !== false;
  const pvGen = simulateHourlyPvGeneration(
    weather,
    pvEnabled ? extractedPv.arrays : [],
    { windCooling: ctx.pvConfig?.windCooling !== false },
  );

  const hp = coupleHeatPumpLoads(weather, loads, ctx.heatPumpConfig);

  const totalDemandKw = new Float64Array(n);
  let baseElectricDemandKwh = 0;
  let totalElectricDemandKwh = 0;
  for (let t = 0; t < n; t += 1) {
    const base = loads.baseElectricKw[t] ?? 0;
    const hvac = hp.totalHvacElecKw[t] ?? 0;
    totalDemandKw[t] = base + hvac;
    baseElectricDemandKwh += base;
    totalElectricDemandKwh += base + hvac;
  }

  const importPrice = resolveHourlyTariffSeries(
    weather,
    ctx.tariffConfig?.importRate,
    DEFAULT_ELECTRICITY_RATE_USD_PER_KWH,
  );
  const exportPrice = resolveHourlyTariffSeries(
    weather,
    ctx.tariffConfig?.exportRate,
    DEFAULT_EXPORT_RATE_USD_PER_KWH,
  );

  const dispatch = dispatchBatteryTimeline(pvGen.pvAcKw, totalDemandKw, importPrice, ctx.batteryConfig);

  const tariffCosts = evaluateTariffCosts(
    weather,
    dispatch.gridImportKw,
    dispatch.gridExportKw,
    hp.fuelInputKw,
    pvGen.totalAcGenerationKwh,
    ctx.tariffConfig,
    ctx.economicsConfig?.costAdjustments ?? [],
  );

  const economics = evaluateLifetimeEconomics({
    pvDcKw: pvGen.totalDcKw,
    batteryCapacityKwh: dispatch.summary.capacityKwh,
    heatPumpEnabled: hp.summary.enabled,
    heatPumpRatedCapacityKw: hp.summary.ratedHeatingCapacityKw,
    pvGenerationKwh: pvGen.totalAcGenerationKwh,
    gridExportKwh: dispatch.totalGridExportKwh,
    tariffSummary: tariffCosts.summary,
    ...(ctx.tariffConfig ? { tariff: ctx.tariffConfig } : {}),
    ...(ctx.economicsConfig ? { economics: ctx.economicsConfig } : {}),
    ...(ctx.baselineComparison ? { baselineComparison: ctx.baselineComparison } : {}),
  });

  // Monthly rollup
  const mPv = new Float64Array(12);
  const mBase = new Float64Array(12);
  const mHp = new Float64Array(12);
  const mBackup = new Float64Array(12);
  const mConventional = new Float64Array(12);
  const mDem = new Float64Array(12);
  const mFuel = new Float64Array(12);
  const mChg = new Float64Array(12);
  const mDis = new Float64Array(12);
  const mImp = new Float64Array(12);
  const mExp = new Float64Array(12);
  const mCurt = new Float64Array(12);
  const mPeakImp = new Float64Array(12);

  for (let t = 0; t < n; t += 1) {
    const pt = weather.points[t] as HourlyWeatherPoint;
    const mIdx = clamp(pt.month - 1, 0, 11);
    const pv = pvGen.pvAcKw[t] ?? 0;
    const imp = dispatch.gridImportKw[t] ?? 0;
    mPv[mIdx] = (mPv[mIdx] ?? 0) + pv;
    mBase[mIdx] = (mBase[mIdx] ?? 0) + (loads.baseElectricKw[t] ?? 0);
    mHp[mIdx] = (mHp[mIdx] ?? 0) + (hp.heatPumpElecKw[t] ?? 0);
    mBackup[mIdx] = (mBackup[mIdx] ?? 0) + (hp.backupElecKw[t] ?? 0);
    mConventional[mIdx] = (mConventional[mIdx] ?? 0) + (hp.conventionalCoolingElecKw[t] ?? 0);
    mDem[mIdx] = (mDem[mIdx] ?? 0) + (totalDemandKw[t] ?? 0);
    mFuel[mIdx] = (mFuel[mIdx] ?? 0) + (hp.fuelInputKw[t] ?? 0);
    mChg[mIdx] = (mChg[mIdx] ?? 0) + (dispatch.batteryChargeKw[t] ?? 0);
    mDis[mIdx] = (mDis[mIdx] ?? 0) + (dispatch.batteryDischargeKw[t] ?? 0);
    mImp[mIdx] = (mImp[mIdx] ?? 0) + imp;
    mExp[mIdx] = (mExp[mIdx] ?? 0) + (dispatch.gridExportKw[t] ?? 0);
    mCurt[mIdx] = (mCurt[mIdx] ?? 0) + (dispatch.curtailmentKw[t] ?? 0);
    if (imp > (mPeakImp[mIdx] ?? 0)) mPeakImp[mIdx] = imp;
  }

  const monthly: MonthlyEnergyBalanceRow[] = MONTH_LABELS.map((label, m) => {
    const pvM = mPv[m] ?? 0;
    const expM = mExp[m] ?? 0;
    const curtM = mCurt[m] ?? 0;
    return {
      month: m + 1,
      label,
      pvGenerationKwh: roundN(pvM, 2),
      baseElectricDemandKwh: roundN(mBase[m] ?? 0, 2),
      backupHeatingElectricKwh: roundN(mBackup[m] ?? 0, 2),
      conventionalCoolingElectricKwh: roundN(mConventional[m] ?? 0, 2),
      heatPumpElectricKwh: roundN(mHp[m] ?? 0, 2),
      totalElectricDemandKwh: roundN(mDem[m] ?? 0, 2),
      fuelInputKwh: roundN(mFuel[m] ?? 0, 2),
      selfConsumedKwh: roundN(Math.max(0, pvM - expM - curtM), 2),
      batteryChargeKwh: roundN(mChg[m] ?? 0, 2),
      batteryDischargeKwh: roundN(mDis[m] ?? 0, 2),
      gridImportKwh: roundN(mImp[m] ?? 0, 2),
      gridExportKwh: roundN(expM, 2),
      curtailmentKwh: roundN(curtM, 2),
      peakGridImportKw: roundN(mPeakImp[m] ?? 0, 2),
      importCost: roundN(tariffCosts.importCost[m] ?? 0, 2),
      exportCredit: roundN(tariffCosts.exportCredit[m] ?? 0, 2),
      demandCharge: roundN(tariffCosts.demandCharge[m] ?? 0, 2),
      fixedCharge: roundN(tariffCosts.fixedCharge[m] ?? 0, 2),
      fuelCost: roundN(tariffCosts.fuelCost[m] ?? 0, 2),
      netEnergyCost: roundN(tariffCosts.netEnergyCost[m] ?? 0, 2),
    };
  });

  const selfConsumptionPct =
    pvGen.totalAcGenerationKwh > 0
      ? clamp((dispatch.totalSelfConsumedKwh / pvGen.totalAcGenerationKwh) * 100, 0, 100)
      : 0;
  const selfSufficiencyPct =
    totalElectricDemandKwh > 0
      ? clamp((dispatch.pvServedLoadKwh / totalElectricDemandKwh) * 100, 0, 100)
      : 0;
  const specificYieldKwhPerKwp =
    pvGen.totalDcKw > 0 ? pvGen.totalAcGenerationKwh / pvGen.totalDcKw : 0;

  const warnings = [
    ...new Set([...weather.warnings, ...extractedPv.warnings, ...loads.warnings]),
  ];

  if (hp.summary.enabled && hp.summary.mode !== "heating_only" && hp.summary.conventionalCoolingThermalKwh > 0) {
    warnings.push(`Cooling exceeds the heat pump capacity. The estimate assumes conventional equipment supplies the remaining ${hp.summary.conventionalCoolingThermalKwh} kWh of cooling at the baseline COP. Verify backup availability.`);
  }

  return {
    weather: {
      source: weather.source,
      stationLabel: weather.stationLabel,
      climateZone: weather.climateZone,
      latitudeDeg: weather.latitudeDeg,
      longitudeDeg: weather.longitudeDeg,
      timeZoneOffsetHours: weather.timeZoneOffsetHours,
      trueNorthDeg: weather.trueNorthDeg,
      hours: n,
    },
    loadSource: loads.source,
    roofAreaM2: extractedPv.roofAreaM2,
    pvTotalDcKw: pvGen.totalDcKw,
    pvTotalAcKw: pvGen.totalAcKw,
    arrays: pvGen.arrays,
    heatPump: hp.summary,
    battery: dispatch.summary,
    annual: {
      hours: n,
      pvDcPotentialKwh: roundN(pvGen.totalDcPotentialKwh, 2),
      pvGenerationKwh: roundN(pvGen.totalAcGenerationKwh, 2),
      inverterClippingKwh: roundN(pvGen.totalClippingKwh, 2),
      specificYieldKwhPerKwp: roundN(specificYieldKwhPerKwp, 1),
      baseElectricDemandKwh: roundN(baseElectricDemandKwh, 2),
      backupHeatingElectricKwh: roundN(hp.summary.backupHeatingElecKwh, 2),
      conventionalCoolingElectricKwh: roundN(hp.summary.conventionalCoolingElecKwh, 2),
      heatPumpElectricKwh: roundN(hp.summary.totalHeatPumpElecKwh, 2),
      totalElectricDemandKwh: roundN(totalElectricDemandKwh, 2),
      fuelInputKwh: roundN(hp.summary.fuelInputKwh, 2),
      directPvSelfConsumedKwh: roundN(dispatch.directPvSelfConsumedKwh, 2),
      totalSelfConsumedKwh: roundN(dispatch.totalSelfConsumedKwh, 2),
      gridImportKwh: roundN(dispatch.totalGridImportKwh, 2),
      gridExportKwh: roundN(dispatch.totalGridExportKwh, 2),
      curtailmentKwh: roundN(dispatch.totalCurtailmentKwh, 2),
      selfConsumptionPct: roundN(selfConsumptionPct, 2),
      selfSufficiencyPct: roundN(selfSufficiencyPct, 2),
      peakGridImportKw: roundN(dispatch.peakGridImportKw, 2),
      peakGridExportKw: roundN(dispatch.peakGridExportKw, 2),
      energyConservationMaxErrorKw: dispatch.energyConservationMaxErrorKw,
      energyBalanced: dispatch.energyBalanced,
    },
    tariff: tariffCosts.summary,
    economics,
    monthly,
    ...(ctx.includeHourlySeries
      ? {
          hourly: {
            pvAcKw: Array.from(pvGen.pvAcKw, (v) => roundN(v, 4)),
            baseElectricKw: Array.from(loads.baseElectricKw, (v) => roundN(v, 4)),
            conventionalCoolingElecKw: Array.from(hp.conventionalCoolingElecKw, (v) => roundN(v, 4)),
            heatPumpElecKw: Array.from(hp.heatPumpElecKw, (v) => roundN(v, 4)),
            backupElecKw: Array.from(hp.backupElecKw, (v) => roundN(v, 4)),
            totalElectricDemandKw: Array.from(totalDemandKw, (v) => roundN(v, 4)),
            fuelInputKw: Array.from(hp.fuelInputKw, (v) => roundN(v, 4)),
            batteryChargeKw: Array.from(dispatch.batteryChargeKw, (v) => roundN(v, 4)),
            batteryDischargeKw: Array.from(dispatch.batteryDischargeKw, (v) => roundN(v, 4)),
            batterySocKwh: Array.from(dispatch.batterySocKwh, (v) => roundN(v, 4)),
            gridImportKw: Array.from(dispatch.gridImportKw, (v) => roundN(v, 4)),
            gridExportKw: Array.from(dispatch.gridExportKw, (v) => roundN(v, 4)),
            curtailmentKw: Array.from(dispatch.curtailmentKw, (v) => roundN(v, 4)),
            importPricePerKwh: Array.from(importPrice, (v) => roundN(v, 4)),
            exportPricePerKwh: Array.from(exportPrice, (v) => roundN(v, 4)),
          },
        }
      : {}),
    warnings,
  };
}

function toScenarioRow(
  id: string,
  label: string,
  result: PvBatteryHeatPumpResult,
): EnergySystemScenarioRow {
  return {
    id,
    label,
    pvDcKw: result.pvTotalDcKw,
    batteryCapacityKwh: result.battery.capacityKwh,
    heatPumpEnabled: result.heatPump.enabled,
    pvGenerationKwh: result.annual.pvGenerationKwh,
    totalElectricDemandKwh: result.annual.totalElectricDemandKwh,
    fuelInputKwh: result.annual.fuelInputKwh,
    gridImportKwh: result.annual.gridImportKwh,
    gridExportKwh: result.annual.gridExportKwh,
    selfConsumptionPct: result.annual.selfConsumptionPct,
    selfSufficiencyPct: result.annual.selfSufficiencyPct,
    peakGridImportKw: result.annual.peakGridImportKw,
    year1NetEnergyCost: result.tariff.year1NetEnergyCost,
    netCapex: result.economics.netCapex,
    totalLifetimeCostNpv: result.economics.totalLifetimeCostNpv,
    year1SavingsVsBaseline: result.economics.year1SavingsVsBaseline ?? 0,
    npvSavingsVsBaseline: result.economics.npvSavingsVsBaseline ?? 0,
    simplePaybackYears: result.economics.simplePaybackYears,
    discountedPaybackYears: result.economics.discountedPaybackYears,
    energyBalanced: result.annual.energyBalanced,
    result,
  };
}

/**
 * Runs a single integrated hourly PV + heat pump + battery storage simulation
 * directly on a MutinyBIM `ModelState` (reusing roof geometry, site weather,
 * 3D shading, and analytical or EnergyPlus loads).
 */
export function simulatePvBatteryHeatPump(
  model: ModelState,
  options: PvBatteryHeatPumpOptions = {},
): PvBatteryHeatPumpResult {
  const weather = resolveHourlyWeatherForModel(model, options);
  const extractedPv = extractModelPvArrays(model, weather, options.pv);
  const loads = resolveBuildingHourlyLoads(model, weather, options.energyPlus);

  return evaluateTimeline({
    weather,
    loads,
    extractedPv,
    ...(options.pv ? { pvConfig: options.pv } : {}),
    ...(options.heatPump ? { heatPumpConfig: options.heatPump } : {}),
    ...(options.battery ? { batteryConfig: options.battery } : {}),
    ...(options.tariff ? { tariffConfig: options.tariff } : {}),
    ...(options.economics ? { economicsConfig: options.economics } : {}),
    ...(options.includeHourlySeries !== undefined ? { includeHourlySeries: options.includeHourlySeries } : {}),
  });
}

/**
 * Pure deterministic PV + heat pump + battery energy-balance benchmark requiring
 * no BIM model (verifies POA transposition, NOCT cell temperature, inverter
 * clipping, COP coupling, battery dispatch, and exact hourly energy conservation).
 */
export function pvGenerationBenchmark(spec: PvBenchmarkSpec): PvBatteryHeatPumpResult {
  if (spec.weather.length === 0) {
    throw new Error("pvGenerationBenchmark: weather must contain at least one hourly point.");
  }
  const weather: HourlyWeatherSeries = {
    points: spec.weather,
    latitudeDeg: spec.latitudeDeg,
    longitudeDeg: spec.longitudeDeg,
    timeZoneOffsetHours: spec.timeZoneOffsetHours,
    trueNorthDeg: spec.trueNorthDeg ?? 0,
    source: "custom_hourly",
    stationLabel: `Benchmark (${spec.latitudeDeg.toFixed(2)}, ${spec.longitudeDeg.toFixed(2)})`,
    climateZone: "benchmark",
    warnings: [],
  };

  // Resolve explicit arrays without needing a ModelState
  const pvConfig: PvConfig = {
    enabled: spec.arrays.length > 0,
    arrays: spec.arrays,
    useModelShading: false,
    windCooling: spec.windCooling ?? false,
  };
  const extractedPv = resolveExplicitPvArrays(spec.arrays, pvConfig);
  const loads = resolveBuildingHourlyLoads(null, weather, {
    electricLoadKw: spec.electricLoadKw,
    ...(spec.heatingThermalKw ? { heatingThermalKw: spec.heatingThermalKw } : {}),
    ...(spec.coolingThermalKw ? { coolingThermalKw: spec.coolingThermalKw } : {}),
    ...(spec.dhwThermalKw ? { dhwThermalKw: spec.dhwThermalKw } : {}),
  });

  return evaluateTimeline({
    weather,
    loads,
    extractedPv,
    pvConfig,
    ...(spec.heatPump ? { heatPumpConfig: spec.heatPump } : { heatPumpConfig: { enabled: false } }),
    ...(spec.battery ? { batteryConfig: spec.battery } : {}),
    ...(spec.tariff ? { tariffConfig: spec.tariff } : {}),
    ...(spec.economics ? { economicsConfig: spec.economics } : {}),
    ...(spec.includeHourlySeries !== undefined ? { includeHourlySeries: spec.includeHourlySeries } : {}),
  });
}

/**
 * Compares multiple PV / heat pump / battery scenarios on one shared hourly
 * weather and building load timeline (reusing roof extraction and shading once).
 */
export function compareEnergySystemScenarios(
  model: ModelState,
  options: CompareEnergySystemScenariosOptions = {},
): EnergySystemScenarioComparison {
  const weather = resolveHourlyWeatherForModel(model, options);
  const basePvConfig: PvConfig = { ...(options.pv ?? {}), enabled: true };
  const extractPv = prepareModelPvExtraction(model, weather);
  const extractedPv = extractPv(basePvConfig);
  const loads = resolveBuildingHourlyLoads(model, weather, options.energyPlus);

  const defaultBattery: BatteryConfig = options.battery ?? {
    capacityKwh: Math.max(10, Math.round(extractedPv.arrays.reduce((s, a) => s + a.spec.ratedDcKw, 0) * 1.5)),
    strategy: "self_consumption",
  };
  const baseHp: HeatPumpConfig = { ...(options.heatPump ?? {}), enabled: true };

  const scenarios: readonly EnergySystemScenarioSpec[] =
    options.scenarios && options.scenarios.length > 0
      ? options.scenarios
      : [
          {
            id: "baseline",
            label: "Baseline (Grid + Fuel Heating)",
            pv: { enabled: false },
            heatPump: { ...(options.heatPump ?? {}), enabled: false },
            battery: { capacityKwh: 0 },
          },
          {
            id: "pv_only",
            label: "Rooftop PV Only",
            pv: basePvConfig,
            heatPump: { ...(options.heatPump ?? {}), enabled: false },
            battery: { capacityKwh: 0 },
          },
          {
            id: "pv_heat_pump",
            label: "Rooftop PV + Heat Pump",
            pv: basePvConfig,
            heatPump: baseHp,
            battery: { capacityKwh: 0 },
          },
          {
            id: "pv_heat_pump_battery",
            label: `Rooftop PV + Heat Pump + ${defaultBattery.capacityKwh} kWh Battery`,
            pv: basePvConfig,
            heatPump: baseHp,
            battery: defaultBattery,
          },
        ];

  const rows: EnergySystemScenarioRow[] = [];
  let baselineRef: {
    readonly year1NetEnergyCost: number;
    readonly totalLifetimeCostNpv: number;
    readonly netCapex: number;
  } | undefined;

  for (const [idx, sc] of scenarios.entries()) {
    // Keep the shared extraction for default comparisons. A custom scenario
    // can change the actual roof coverage, module properties or ray casting.
    const scPvConfig = sc.pv && sc.pv !== basePvConfig ? { ...basePvConfig, ...sc.pv } : basePvConfig;
    const scExtracted = scPvConfig.enabled === false
      ? { roofAreaM2: extractedPv.roofAreaM2, arrays: [], warnings: extractedPv.warnings }
      : scPvConfig === basePvConfig ? extractedPv : extractPv(scPvConfig);

    const result = evaluateTimeline({
      weather,
      loads,
      extractedPv: scExtracted,
      pvConfig: scPvConfig,
      heatPumpConfig: { ...options.heatPump, ...sc.heatPump },
      ...(sc.battery ? { batteryConfig: { ...options.battery, ...sc.battery } } : {}),
      ...(options.tariff ? { tariffConfig: options.tariff } : {}),
      ...(sc.economics || options.economics
        ? { economicsConfig: { ...(options.economics ?? {}), ...(sc.economics ?? {}) } }
        : {}),
      ...(options.includeHourlySeries !== undefined ? { includeHourlySeries: options.includeHourlySeries } : {}),
      ...(idx > 0 && baselineRef ? { baselineComparison: baselineRef } : {}),
    });

    if (idx === 0) {
      baselineRef = {
        year1NetEnergyCost: result.tariff.year1NetEnergyCost,
        totalLifetimeCostNpv: result.economics.totalLifetimeCostNpv,
        netCapex: result.economics.netCapex,
      };
    }

    rows.push(toScenarioRow(sc.id, sc.label, result));
  }

  const rankedByLifetimeCost = [...rows]
    .sort((a, b) => a.totalLifetimeCostNpv - b.totalLifetimeCostNpv)
    .map((r) => r.id);
  const rankedByYear1Cost = [...rows]
    .sort((a, b) => a.year1NetEnergyCost - b.year1NetEnergyCost)
    .map((r) => r.id);
  const rankedBySelfSufficiency = [...rows]
    .sort((a, b) => b.selfSufficiencyPct - a.selfSufficiencyPct)
    .map((r) => r.id);

  const warnings = [...new Set(rows.flatMap((r) => r.result.warnings))];
  const currency = options.tariff?.currency ?? "USD";

  return {
    currency,
    weatherLabel: weather.stationLabel,
    climateZone: weather.climateZone,
    loadSource: loads.source,
    baselineId: rows[0]?.id ?? "baseline",
    scenarios: rows,
    rankedByLifetimeCost,
    rankedByYear1Cost,
    rankedBySelfSufficiency,
    warnings,
  };
}

/**
 * Deterministic PV + battery + heat pump sizing & dispatch optimization sweep.
 * Extracts roof geometry, 3D shading, weather, and hourly loads once, then evaluates
 * all candidate combinations against the chosen objective and optional budget/payback bounds.
 */
export function optimizePvBatterySystem(
  model: ModelState,
  options: OptimizePvBatteryOptions = {},
): PvBatteryOptimizationResult {
  const objective: SystemOptimizationObjective = options.objective ?? "min_lifetime_cost";
  const weather = resolveHourlyWeatherForModel(model, options);
  const basePvConfig: PvConfig = { ...(options.pv ?? {}), enabled: true };
  const extractedPv = extractModelPvArrays(model, weather, basePvConfig);
  const loads = resolveBuildingHourlyLoads(model, weather, options.energyPlus);

  const maxRoofDcKw = roundN(extractedPv.arrays.reduce((s, a) => s + a.spec.ratedDcKw, 0), 2);
  const pvSizesKw: readonly number[] =
    options.pvSizesKw && options.pvSizesKw.length > 0
      ? options.pvSizesKw
      : maxRoofDcKw > 0
        ? [0, roundN(maxRoofDcKw * 0.25, 2), roundN(maxRoofDcKw * 0.5, 2), roundN(maxRoofDcKw * 0.75, 2), maxRoofDcKw]
        : [0];

  const batterySizesKwh: readonly number[] =
    options.batterySizesKwh && options.batterySizesKwh.length > 0
      ? options.batterySizesKwh
      : [0, 10, 20, 40];

  const strategies: readonly BatteryDispatchStrategy[] =
    options.strategies && options.strategies.length > 0
      ? options.strategies
      : [options.battery?.strategy ?? "self_consumption"];

  const heatPumpOptions: readonly boolean[] =
    options.heatPumpOptions && options.heatPumpOptions.length > 0
      ? options.heatPumpOptions
      : options.heatPump?.enabled !== undefined
        ? [options.heatPump.enabled]
        : [false, true];

  // Evaluate reference baseline (no PV, no battery, baseline HVAC)
  const baselineResult = evaluateTimeline({
    weather,
    loads,
    extractedPv: { roofAreaM2: extractedPv.roofAreaM2, arrays: [], warnings: extractedPv.warnings },
    pvConfig: { enabled: false },
    heatPumpConfig: { ...(options.heatPump ?? {}), enabled: false },
    batteryConfig: { capacityKwh: 0 },
    ...(options.tariff ? { tariffConfig: options.tariff } : {}),
    ...(options.economics ? { economicsConfig: options.economics } : {}),
  });
  const baseline = toScenarioRow("baseline", "Baseline (No PV / Storage / Heat Pump)", baselineResult);
  const baselineRef = {
    year1NetEnergyCost: baselineResult.tariff.year1NetEnergyCost,
    totalLifetimeCostNpv: baselineResult.economics.totalLifetimeCostNpv,
    netCapex: baselineResult.economics.netCapex,
  };

  const candidates: OptimizationCandidateRow[] = [];

  for (const hpEnabled of heatPumpOptions) {
    for (const pvKw of pvSizesKw) {
      const candPv = pvKw > 0 ? scaleExtractedArrays(extractedPv, pvKw) : { roofAreaM2: extractedPv.roofAreaM2, arrays: [], warnings: extractedPv.warnings };
      for (const battKwh of batterySizesKwh) {
        // Avoid redundant strategy permutations when battery is 0 kWh
        const activeStrategies: readonly BatteryDispatchStrategy[] =
          battKwh > 0 ? strategies : [strategies[0] ?? "self_consumption"];
        for (const strategy of activeStrategies) {
          const result = evaluateTimeline({
            weather,
            loads,
            extractedPv: candPv,
            pvConfig: { ...basePvConfig, enabled: pvKw > 0 },
            heatPumpConfig: { ...(options.heatPump ?? {}), enabled: hpEnabled },
            batteryConfig: {
              ...(options.battery ?? {}),
              capacityKwh: Math.max(0, battKwh),
              strategy,
            },
            ...(options.tariff ? { tariffConfig: options.tariff } : {}),
            ...(options.economics ? { economicsConfig: options.economics } : {}),
            baselineComparison: baselineRef,
          });

          const capexOk =
            options.maxNetCapex === undefined || result.economics.netCapex <= options.maxNetCapex;
          const paybackOk =
            options.maxSimplePaybackYears === undefined ||
            (result.economics.simplePaybackYears !== null &&
              result.economics.simplePaybackYears <= options.maxSimplePaybackYears);

          candidates.push({
            pvDcKw: result.pvTotalDcKw,
            batteryCapacityKwh: result.battery.capacityKwh,
            strategy,
            heatPumpEnabled: hpEnabled,
            pvGenerationKwh: result.annual.pvGenerationKwh,
            gridImportKwh: result.annual.gridImportKwh,
            gridExportKwh: result.annual.gridExportKwh,
            selfConsumptionPct: result.annual.selfConsumptionPct,
            selfSufficiencyPct: result.annual.selfSufficiencyPct,
            peakGridImportKw: result.annual.peakGridImportKw,
            year1NetEnergyCost: result.tariff.year1NetEnergyCost,
            netCapex: result.economics.netCapex,
            totalLifetimeCostNpv: result.economics.totalLifetimeCostNpv,
            npvSavingsVsBaseline: result.economics.npvSavingsVsBaseline ?? 0,
            simplePaybackYears: result.economics.simplePaybackYears,
            feasible: capexOk && paybackOk,
          });
        }
      }
    }
  }

  const compareByObjective = (a: OptimizationCandidateRow, b: OptimizationCandidateRow): number => {
    switch (objective) {
      case "min_lifetime_cost":
        return a.totalLifetimeCostNpv - b.totalLifetimeCostNpv;
      case "max_npv_savings":
        return b.npvSavingsVsBaseline - a.npvSavingsVsBaseline;
      case "max_self_sufficiency":
        return b.selfSufficiencyPct - a.selfSufficiencyPct || a.totalLifetimeCostNpv - b.totalLifetimeCostNpv;
      case "min_grid_import":
        return a.gridImportKwh - b.gridImportKwh || a.totalLifetimeCostNpv - b.totalLifetimeCostNpv;
    }
  };

  candidates.sort((a, b) => {
    if (a.feasible !== b.feasible) return a.feasible ? -1 : 1;
    return compareByObjective(a, b);
  });

  const feasibleCount = candidates.filter((c) => c.feasible).length;
  const warnings = [...new Set([...weather.warnings, ...extractedPv.warnings, ...loads.warnings])];
  if (feasibleCount === 0) {
    warnings.push("No candidate satisfied all budget/payback constraints; showing the best unconstrained candidate.");
  }

  const fallbackCandidate: OptimizationCandidateRow = {
    pvDcKw: 0,
    batteryCapacityKwh: 0,
    strategy: "self_consumption",
    heatPumpEnabled: false,
    pvGenerationKwh: 0,
    gridImportKwh: baseline.gridImportKwh,
    gridExportKwh: 0,
    selfConsumptionPct: 0,
    selfSufficiencyPct: 0,
    peakGridImportKw: baseline.peakGridImportKw,
    year1NetEnergyCost: baseline.year1NetEnergyCost,
    netCapex: baseline.netCapex,
    totalLifetimeCostNpv: baseline.totalLifetimeCostNpv,
    npvSavingsVsBaseline: 0,
    simplePaybackYears: 0,
    feasible: true,
  };

  return {
    objective,
    currency: options.tariff?.currency ?? "USD",
    baseline,
    recommended: candidates[0] ?? fallbackCandidate,
    candidates,
    evaluatedCount: candidates.length,
    feasibleCount,
    warnings,
  };
}
