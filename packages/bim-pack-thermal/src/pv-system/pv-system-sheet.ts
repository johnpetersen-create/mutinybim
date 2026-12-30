// SPDX-License-Identifier: Apache-2.0

import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { ModelState } from "@permitzip/bim-kernel";
import { compareEnergySystemScenarios } from "./simulation";
import { DEFAULT_ELECTRICITY_RATE_USD_PER_KWH } from "../epjson/annual-and-scenarios";
import { DEFAULT_EXPORT_RATE_USD_PER_KWH } from "./tariffs-and-economics";

/**
 * Live calculation block for rooftop PV, battery storage, and heat pump scenario
 * comparison (`mech.pv_battery_heat_pump`), contributed to `CALC_SHEET_POINT`.
 */

export const PV_BATTERY_HEAT_PUMP_SHEET_ID = "mech.pv_battery_heat_pump";

function finiteOpt(opts: Readonly<Record<string, unknown>> | undefined, key: string): number | undefined {
  const v = opts?.[key];
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function fmt(n: number, digits = 0): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function pvBatteryHeatPumpSheetSpec(
  model: ModelState,
  request: CalcSheetBuildRequest,
): CalcSheetSpec | { readonly refused: string } {
  const opts = request.options;
  const importRate = finiteOpt(opts, "importRate") ?? DEFAULT_ELECTRICITY_RATE_USD_PER_KWH;
  const exportRate = finiteOpt(opts, "exportRate") ?? DEFAULT_EXPORT_RATE_USD_PER_KWH;
  const batteryKwh = finiteOpt(opts, "batteryKwh");
  const roofUtil = finiteOpt(opts, "roofUtilization");
  const weatherRef = typeof opts?.weatherRef === "string" && opts.weatherRef.trim() ? opts.weatherRef.trim() : undefined;

  let cmp;
  try {
    cmp = compareEnergySystemScenarios(model, {
      ...(weatherRef ? { weatherRef } : {}),
      ...(roofUtil !== undefined ? { pv: { roofUtilizationFraction: roofUtil } } : {}),
      ...(batteryKwh !== undefined ? { battery: { capacityKwh: Math.max(0, batteryKwh) } } : {}),
      tariff: { importRate, exportRate },
    });
  } catch (err) {
    return { refused: err instanceof Error ? err.message : String(err) };
  }

  const pvRow = cmp.scenarios.find((s) => s.pvDcKw > 0) ?? cmp.scenarios[0];
  if (!pvRow || pvRow.result.annual.totalElectricDemandKwh <= 0) {
    return { refused: "Add conditioned spaces to the model to simulate PV, heat pump, and battery energy balance." };
  }

  const bestId = cmp.rankedByLifetimeCost[0];
  const best = cmp.scenarios.find((s) => s.id === bestId) ?? pvRow;

  return {
    template: PV_BATTERY_HEAT_PUMP_SHEET_ID,
    title: "PV, Battery Storage & Heat Pump Simulation",
    inputs: [
      {
        key: "pv_generation",
        label: "Annual rooftop PV generation",
        unit: "kWh",
        bind: { from: "typed", value: pvRow.pvGenerationKwh },
        maximumFractionDigits: 0,
        basis: `${fmt(pvRow.pvDcKw, 1)} kW DC (${fmt(pvRow.result.roofAreaM2, 1)} m² roof, ${cmp.weatherLabel})`,
      },
    ],
    result: { key: "pv_generation", label: "Annual rooftop PV generation" },
    lookups: [],
    steps: [],
    checks: [],
    sections: [
      {
        title: "Scenario Comparison (8,760-Hour Shared Timeline)",
        headers: [
          "Scenario",
          "PV kW",
          "Batt kWh",
          "PV Gen kWh",
          "Grid Import kWh",
          "Grid Export kWh",
          "Self-Cons %",
          "Self-Suff %",
          `Yr 1 Cost (${cmp.currency})`,
          `25-Yr NPV (${cmp.currency})`,
          "Payback yr",
        ],
        rows: cmp.scenarios.map((s) => [
          s.label,
          fmt(s.pvDcKw, 1),
          fmt(s.batteryCapacityKwh, 0),
          fmt(s.pvGenerationKwh, 0),
          fmt(s.gridImportKwh, 0),
          fmt(s.gridExportKwh, 0),
          fmt(s.selfConsumptionPct, 1),
          fmt(s.selfSufficiencyPct, 1),
          fmt(s.year1NetEnergyCost, 0),
          fmt(s.totalLifetimeCostNpv, 0),
          s.simplePaybackYears === null ? "—" : fmt(s.simplePaybackYears, 1),
        ]),
      },
      {
        title: "Simulation Basis & Recommended Option",
        headers: ["Parameter", "Value"],
        rows: [
          ["Weather & climate zone", `${cmp.weatherLabel} (${cmp.climateZone})`],
          ["Load source", cmp.loadSource],
          ["Tariff rates", `Import ${cmp.currency} ${importRate.toFixed(3)}/kWh · Export ${cmp.currency} ${exportRate.toFixed(3)}/kWh`],
          ["Hourly energy conservation", cmp.scenarios.every((s) => s.energyBalanced) ? "PASS (<= 1e-6 kW residual)" : "CHECK RESIDUAL"],
          ["Lowest lifetime cost option", `${best.label} (${cmp.currency} ${fmt(best.totalLifetimeCostNpv, 0)} NPV)`],
        ],
      },
    ],
    citations: [
      {
        section:
          "Country-specific subsidies and regulatory incentives are excluded from core physics; verify utility tariffs and local interconnection rules separately.",
      },
    ],
  };
}

export const PV_BATTERY_HEAT_PUMP_SHEET: CalcSheetTemplateRow = {
  id: PV_BATTERY_HEAT_PUMP_SHEET_ID,
  label: "PV, Battery & Heat Pump Simulation",
  discipline: "mechanical",
  readsWholeModel: true,
  build: pvBatteryHeatPumpSheetSpec,
};
