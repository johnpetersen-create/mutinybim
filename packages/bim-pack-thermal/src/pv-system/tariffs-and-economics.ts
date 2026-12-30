// SPDX-License-Identifier: Apache-2.0

import { DEFAULT_ELECTRICITY_RATE_USD_PER_KWH, DEFAULT_GAS_RATE_USD_PER_THERM } from "../epjson/annual-and-scenarios";
import type {
  EconomicsConfig,
  ExternalCostAdjustment,
  HourlyWeatherPoint,
  HourlyWeatherSeries,
  LifetimeEconomicsSummary,
  TariffConfig,
  TariffCostSummary,
  TariffRateSchedule,
} from "./types";

/**
 * Configurable utility tariff evaluation (flat, TOU, or 24-hour schedules, fixed
 * charges, monthly peak demand charges, fuel charges) and multi-year discounted
 * lifetime cost / NPV / payback / LCOE calculation.
 *
 * Strictly free of country-specific subsidies or regulatory rules: callers may
 * supply optional generic `ExternalCostAdjustment` entries separately.
 */

const THERM_TO_KWH = 29.300111;
export const DEFAULT_EXPORT_RATE_USD_PER_KWH = 0.05;
export const DEFAULT_FUEL_RATE_USD_PER_KWH = DEFAULT_GAS_RATE_USD_PER_THERM / THERM_TO_KWH;

function roundN(v: number, digits = 2): number {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function resolveHourlyTariffSeries(
  weather: HourlyWeatherSeries,
  schedule: TariffRateSchedule | undefined,
  fallbackFlat: number,
): Float64Array {
  const n = weather.points.length;
  const out = new Float64Array(n);

  if (schedule === undefined) {
    out.fill(Math.max(0, fallbackFlat));
    return out;
  }
  if (typeof schedule === "number") {
    out.fill(Number.isFinite(schedule) ? Math.max(0, schedule) : fallbackFlat);
    return out;
  }
  if ("hourly24" in schedule) {
    for (let t = 0; t < n; t += 1) {
      const pt = weather.points[t] as HourlyWeatherPoint;
      const hIdx = (pt.hour - 1) % 24;
      const rate = schedule.hourly24[hIdx] ?? fallbackFlat;
      out[t] = Number.isFinite(rate) ? Math.max(0, rate) : fallbackFlat;
    }
    return out;
  }

  const peakSet = new Set(schedule.peakHours.map((h) => ((Math.floor(h) % 24) + 24) % 24));
  const midSet = new Set((schedule.midPeakHours ?? []).map((h) => ((Math.floor(h) % 24) + 24) % 24));
  const weekendOffPeak = schedule.weekendOffPeak !== false;

  for (let t = 0; t < n; t += 1) {
    const pt = weather.points[t] as HourlyWeatherPoint;
    const hIdx = (pt.hour - 1) % 24; // 0..23
    const dow = (pt.dayOfYear - 1) % 7;
    const isWeekend = dow === 0 || dow === 6;

    if (weekendOffPeak && isWeekend) {
      out[t] = Math.max(0, schedule.offPeak);
    } else if (peakSet.has(hIdx)) {
      out[t] = Math.max(0, schedule.peak);
    } else if (midSet.has(hIdx) && schedule.midPeak !== undefined) {
      out[t] = Math.max(0, schedule.midPeak);
    } else {
      out[t] = Math.max(0, schedule.offPeak);
    }
  }
  return out;
}

export interface MonthlyTariffCosts {
  readonly importCost: Float64Array;
  readonly exportCredit: Float64Array;
  readonly demandCharge: Float64Array;
  readonly fixedCharge: Float64Array;
  readonly fuelCost: Float64Array;
  readonly netEnergyCost: Float64Array;
  readonly summary: TariffCostSummary;
}

export function evaluateTariffCosts(
  weather: HourlyWeatherSeries,
  gridImportKw: Float64Array,
  gridExportKw: Float64Array,
  fuelInputKw: Float64Array,
  pvGenerationKwh: number,
  tariff: TariffConfig = {},
  adjustments: readonly ExternalCostAdjustment[] = [],
): MonthlyTariffCosts {
  const n = weather.points.length;
  const currency = tariff.currency ?? "USD";
  const importPrice = resolveHourlyTariffSeries(weather, tariff.importRate, DEFAULT_ELECTRICITY_RATE_USD_PER_KWH);
  const exportPrice = resolveHourlyTariffSeries(weather, tariff.exportRate, DEFAULT_EXPORT_RATE_USD_PER_KWH);
  const fixedMonthly = Math.max(0, tariff.fixedMonthlyCharge ?? 0);
  const demandRate = Math.max(0, tariff.monthlyDemandChargePerKw ?? 0);
  const fuelRate = Math.max(0, tariff.fuelRatePerKwh ?? DEFAULT_FUEL_RATE_USD_PER_KWH);

  const importCost = new Float64Array(12);
  const exportCredit = new Float64Array(12);
  const demandCharge = new Float64Array(12);
  const fixedCharge = new Float64Array(12);
  const fuelCost = new Float64Array(12);
  const netEnergyCost = new Float64Array(12);
  const monthPeakKw = new Float64Array(12);
  const monthHours = new Int32Array(12);

  let totalExportKwh = 0;

  for (let t = 0; t < n; t += 1) {
    const pt = weather.points[t] as HourlyWeatherPoint;
    const mIdx = clamp(pt.month - 1, 0, 11);
    const imp = gridImportKw[t] ?? 0;
    const exp = gridExportKw[t] ?? 0;
    const fuel = fuelInputKw[t] ?? 0;

    monthHours[mIdx] = (monthHours[mIdx] ?? 0) + 1;
    importCost[mIdx] = (importCost[mIdx] ?? 0) + imp * (importPrice[t] ?? 0);
    exportCredit[mIdx] = (exportCredit[mIdx] ?? 0) + exp * (exportPrice[t] ?? 0);
    fuelCost[mIdx] = (fuelCost[mIdx] ?? 0) + fuel * fuelRate;
    if (imp > (monthPeakKw[mIdx] ?? 0)) monthPeakKw[mIdx] = imp;
    totalExportKwh += exp;
  }

  let year1ImportCost = 0;
  let year1ExportCredit = 0;
  let year1DemandCharge = 0;
  let year1FixedCharge = 0;
  let year1FuelCost = 0;

  for (let m = 0; m < 12; m += 1) {
    if ((monthHours[m] ?? 0) > 0) {
      demandCharge[m] = (monthPeakKw[m] ?? 0) * demandRate;
      fixedCharge[m] = fixedMonthly;
    }
    netEnergyCost[m] =
      (importCost[m] ?? 0) +
      (demandCharge[m] ?? 0) +
      (fixedCharge[m] ?? 0) +
      (fuelCost[m] ?? 0) -
      (exportCredit[m] ?? 0);
    year1ImportCost += importCost[m] ?? 0;
    year1ExportCredit += exportCredit[m] ?? 0;
    year1DemandCharge += demandCharge[m] ?? 0;
    year1FixedCharge += fixedCharge[m] ?? 0;
    year1FuelCost += fuelCost[m] ?? 0;
  }

  let year1AdjustmentsCredit = 0;
  for (const adj of adjustments) {
    if (adj.kind === "annual_fixed") year1AdjustmentsCredit += adj.amount;
    else if (adj.kind === "per_kwh_generated") year1AdjustmentsCredit += adj.amount * pvGenerationKwh;
    else if (adj.kind === "per_kwh_exported") year1AdjustmentsCredit += adj.amount * totalExportKwh;
  }

  const year1NetEnergyCost =
    year1ImportCost + year1DemandCharge + year1FixedCharge + year1FuelCost - year1ExportCredit - year1AdjustmentsCredit;

  return {
    importCost,
    exportCredit,
    demandCharge,
    fixedCharge,
    fuelCost,
    netEnergyCost,
    summary: {
      currency,
      year1ImportCost: roundN(year1ImportCost, 2),
      year1ExportCredit: roundN(year1ExportCredit, 2),
      year1DemandCharge: roundN(year1DemandCharge, 2),
      year1FixedCharge: roundN(year1FixedCharge, 2),
      year1FuelCost: roundN(year1FuelCost, 2),
      year1AdjustmentsCredit: roundN(year1AdjustmentsCredit, 2),
      year1NetEnergyCost: roundN(year1NetEnergyCost, 2),
    },
  };
}

export interface LifetimeEconomicsInput {
  readonly pvDcKw: number;
  readonly batteryCapacityKwh: number;
  readonly heatPumpEnabled: boolean;
  readonly heatPumpRatedCapacityKw: number;
  readonly pvGenerationKwh: number;
  readonly gridExportKwh: number;
  readonly tariffSummary: TariffCostSummary;
  readonly tariff?: TariffConfig;
  readonly economics?: EconomicsConfig;
  readonly baselineComparison?: {
    readonly year1NetEnergyCost: number;
    readonly totalLifetimeCostNpv: number;
    readonly netCapex: number;
  };
}

export function evaluateLifetimeEconomics(input: LifetimeEconomicsInput): LifetimeEconomicsSummary {
  const econ = input.economics ?? {};
  const tariff = input.tariff ?? {};
  const currency = tariff.currency ?? input.tariffSummary.currency ?? "USD";
  const years = Math.max(1, Math.min(60, Math.round(econ.analysisPeriodYears ?? 25)));
  const discountRate = clamp(econ.discountRate ?? 0.05, 0, 0.3);
  const elecEsc = clamp(tariff.annualElectricityEscalation ?? 0.02, -0.05, 0.15);
  const fuelEsc = clamp(tariff.annualFuelEscalation ?? 0.02, -0.05, 0.15);
  const pvDeg = clamp(econ.pvAnnualDegradation ?? 0.005, 0, 0.05);
  const omFrac = clamp(econ.annualOmFractionOfCapex ?? 0.01, 0, 0.15);

  const pvCapex = Math.max(0, input.pvDcKw) * Math.max(0, econ.pvCapexPerKw ?? 2200);
  const batteryCapex = Math.max(0, input.batteryCapacityKwh) * Math.max(0, econ.batteryCapexPerKwh ?? 650);
  const heatPumpCapex = !input.heatPumpEnabled
    ? 0
    : econ.heatPumpCapex !== undefined
      ? Math.max(0, econ.heatPumpCapex)
      : Math.max(0, input.heatPumpRatedCapacityKw) * Math.max(0, econ.heatPumpCapexPerKw ?? 1200);
  const grossCapex = pvCapex + batteryCapex + heatPumpCapex;

  const adjustments = econ.costAdjustments ?? [];
  let upfrontAdjustmentsCredit = 0;
  for (const adj of adjustments) {
    if (adj.kind === "upfront_credit") upfrontAdjustmentsCredit += adj.amount;
  }
  const netCapex = Math.max(0, grossCapex - upfrontAdjustmentsCredit);

  const battReplYear = Math.round(econ.batteryReplacementYear ?? 12);
  const battReplFrac = clamp(econ.batteryReplacementCostFraction ?? 0.7, 0, 1.5);
  const invReplYear = Math.round(econ.inverterReplacementYear ?? 15);
  const invReplPerKw = Math.max(0, econ.inverterReplacementCostPerKw ?? 200);

  const baseElecNetY1 =
    input.tariffSummary.year1ImportCost +
    input.tariffSummary.year1DemandCharge +
    input.tariffSummary.year1FixedCharge -
    input.tariffSummary.year1ExportCredit;
  const baseFuelY1 = input.tariffSummary.year1FuelCost;
  const baseOmY1 = grossCapex * omFrac;

  let lifetimeEnergyCostNpv = 0;
  let lifetimeOmAndReplacementNpv = 0;
  let lifetimeAdjustmentsNpv = upfrontAdjustmentsCredit;
  let discountedPvKwh = 0;

  // Track discounted payback vs baseline if provided
  const incrementalCapex = input.baselineComparison ? netCapex - input.baselineComparison.netCapex : 0;
  let cumDiscountedSavings = 0;
  let discountedPaybackYears: number | null = null;

  for (let yr = 1; yr <= years; yr += 1) {
    const df = 1 / Math.pow(1 + discountRate, yr);
    const pvFactor = Math.pow(1 - pvDeg, yr - 1);
    const elecFactor = Math.pow(1 + elecEsc, yr - 1);
    const fuelFactor = Math.pow(1 + fuelEsc, yr - 1);

    // PV degradation slightly reduces export credit and increases import by the degraded portion
    const degradedLossFraction = 1 - pvFactor;
    const degradedEnergyDelta =
      input.pvGenerationKwh > 0
        ? degradedLossFraction * input.tariffSummary.year1ExportCredit +
          degradedLossFraction * Math.max(0, input.tariffSummary.year1ImportCost * 0.15)
        : 0;

    const yrElecNet = (baseElecNetY1 + degradedEnergyDelta) * elecFactor;
    const yrFuel = baseFuelY1 * fuelFactor;
    let yrAdjCredit = 0;
    for (const adj of adjustments) {
      const dur = adj.durationYears ?? years;
      if (yr > dur) continue;
      if (adj.kind === "annual_fixed") yrAdjCredit += adj.amount;
      else if (adj.kind === "per_kwh_generated") yrAdjCredit += adj.amount * input.pvGenerationKwh * pvFactor;
      else if (adj.kind === "per_kwh_exported") yrAdjCredit += adj.amount * input.gridExportKwh * pvFactor;
    }

    let yrOmRepl = baseOmY1;
    if (batteryCapex > 0 && battReplYear > 0 && yr === battReplYear) {
      yrOmRepl += batteryCapex * battReplFrac;
    }
    if (input.pvDcKw > 0 && invReplYear > 0 && yr === invReplYear) {
      yrOmRepl += input.pvDcKw * invReplPerKw;
    }

    const yrTotalEnergy = yrElecNet + yrFuel - yrAdjCredit;
    lifetimeEnergyCostNpv += yrTotalEnergy * df;
    lifetimeOmAndReplacementNpv += yrOmRepl * df;
    lifetimeAdjustmentsNpv += yrAdjCredit * df;
    discountedPvKwh += input.pvGenerationKwh * pvFactor * df;

    if (input.baselineComparison && incrementalCapex > 0 && discountedPaybackYears === null) {
      const yrBaseEnergy = input.baselineComparison.year1NetEnergyCost * elecFactor;
      const yrNetCashflow = yrBaseEnergy - (yrTotalEnergy + yrOmRepl);
      const prevCum = cumDiscountedSavings;
      cumDiscountedSavings += yrNetCashflow * df;
      if (cumDiscountedSavings >= incrementalCapex && yrNetCashflow > 0) {
        const frac = (incrementalCapex - prevCum) / (yrNetCashflow * df);
        discountedPaybackYears = roundN(yr - 1 + clamp(frac, 0, 1), 2);
      }
    }
  }

  const totalLifetimeCostNpv = netCapex + lifetimeEnergyCostNpv + lifetimeOmAndReplacementNpv;

  let year1SavingsVsBaseline: number | null = null;
  let npvSavingsVsBaseline: number | null = null;
  let simplePaybackYears: number | null = null;

  if (input.baselineComparison) {
    year1SavingsVsBaseline = roundN(
      input.baselineComparison.year1NetEnergyCost - input.tariffSummary.year1NetEnergyCost,
      2,
    );
    npvSavingsVsBaseline = roundN(
      input.baselineComparison.totalLifetimeCostNpv - totalLifetimeCostNpv,
      2,
    );
    const netAnnualY1Benefit = year1SavingsVsBaseline - baseOmY1;
    if (incrementalCapex <= 0) {
      simplePaybackYears = 0;
      discountedPaybackYears = 0;
    } else if (netAnnualY1Benefit > 0) {
      simplePaybackYears = roundN(incrementalCapex / netAnnualY1Benefit, 2);
    }
  }

  // PV+Storage LCOE (lifecycle capex + O&M + replacements of PV+battery divided by discounted kWh generated)
  let pvLcoePerKwh: number | null = null;
  if (discountedPvKwh > 0 && pvCapex + batteryCapex > 0) {
    const pvShare = grossCapex > 0 ? (pvCapex + batteryCapex) / grossCapex : 1;
    const pvSystemCostNpv =
      Math.max(0, pvCapex + batteryCapex - upfrontAdjustmentsCredit * pvShare) +
      lifetimeOmAndReplacementNpv * pvShare;
    pvLcoePerKwh = roundN(pvSystemCostNpv / discountedPvKwh, 4);
  }

  return {
    currency,
    analysisPeriodYears: years,
    discountRate,
    pvCapex: roundN(pvCapex, 2),
    batteryCapex: roundN(batteryCapex, 2),
    heatPumpCapex: roundN(heatPumpCapex, 2),
    grossCapex: roundN(grossCapex, 2),
    upfrontAdjustmentsCredit: roundN(upfrontAdjustmentsCredit, 2),
    netCapex: roundN(netCapex, 2),
    lifetimeEnergyCostNpv: roundN(lifetimeEnergyCostNpv, 2),
    lifetimeOmAndReplacementNpv: roundN(lifetimeOmAndReplacementNpv, 2),
    lifetimeAdjustmentsNpv: roundN(lifetimeAdjustmentsNpv, 2),
    totalLifetimeCostNpv: roundN(totalLifetimeCostNpv, 2),
    year1SavingsVsBaseline,
    npvSavingsVsBaseline,
    simplePaybackYears,
    discountedPaybackYears,
    pvLcoePerKwh,
  };
}
