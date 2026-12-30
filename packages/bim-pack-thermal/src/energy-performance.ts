// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import {
  compareScenarios, parseAnnualEnergyResults, DEFAULT_ELECTRICITY_RATE_USD_PER_KWH, DEFAULT_GAS_RATE_USD_PER_THERM,
  type ScenarioComparisonReport, type ScenarioComparisonRow,
} from "./epjson/annual-and-scenarios";

export const ENERGY_METER_LIMIT = 16 * 1024 * 1024;
const meterFile = z.string().min(1).max(ENERGY_METER_LIMIT);
const ENERGY_MONTHS = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"] as const;

/** Reuse the editor's evaluated options. An external run has no proven baseline or capital cost. */
export function energyPerformance(report: ScenarioComparisonReport, option?: ScenarioComparisonRow, meterCsv?: string) {
  const entry = option ?? report.baseline;
  if (!(entry.conditionedAreaM2 > 0)) throw new Error("Add conditioned spaces to the model to calculate energy performance.");
  let annual = entry.annualEnergy;
  const imported = meterCsv !== undefined;
  if (imported) {
    const csv = meterFile.safeParse(meterCsv);
    if (!csv.success || option || new TextEncoder().encode(csv.data).byteLength > ENERGY_METER_LIMIT) {
      throw new Error("Provide one EnergyPlus meter CSV up to 16 MB, without a design option.");
    }
    annual = parseAnnualEnergyResults({ meterCsv: csv.data }, entry.conditionedAreaM2, { requireElectricGasYear: true });
  }
  const split = annual.monthlyByFuelKwh;
  if (annual.incompleteYear || annual.missingMonths?.length || !split ||
      ![annual.totalSiteKwh, annual.estimatedAnnualEnergyCostUsd, annual.siteEuiKwhPerM2Yr, annual.siteEuiKbtuPerFt2Yr,
        ...annual.monthlyKwh, ...split.electricity, ...split.fuel].every(n => Number.isFinite(n) && n >= 0)) {
    throw new Error("Check the facility meters for missing or invalid readings. The report needs all 12 months.");
  }
  const months = ENERGY_MONTHS.map((month, i) => {
    const totalKwh = annual.monthlyKwh[i], electricityKwh = split.electricity[i], gasKwh = split.fuel[i];
    if (totalKwh === undefined || electricityKwh === undefined || gasKwh === undefined) {
      throw new Error("Missing energy for " + month + ".");
    }
    return { month, totalKwh, electricityKwh, gasKwh };
  });
  const e = annual.endUses;
  const groups: [string, number][] = [
    ["Heating", e.heatingKwh], ["Cooling", e.coolingKwh], ["Equipment", e.equipmentKwh],
    ["Lighting", e.lightingKwh], ["Fans & pumps", e.fansKwh + e.pumpsKwh], ["Water heating", e.waterSystemsKwh],
  ];
  // An absent end-use channel is never evidence of zero use.
  const balance = annual.totalSiteKwh - groups.reduce((sum, [, value]) => sum + value, 0);
  if (balance > 0.04 || (balance > 0 && groups.every(([, v]) => !v))) groups.push(["Unallocated", balance]);
  const endUses = groups.filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
    .map(([name, kwh]) => ({ name, kwh: Number(kwh.toFixed(2)), percent: 100 * kwh / annual.totalSiteKwh }));
  const max = Math.max(...annual.monthlyKwh);
  return {
    source: annual.source, climateZone: report.climateZone, conditionedAreaM2: annual.conditionedAreaM2,
    totalSiteKwh: annual.totalSiteKwh, annualCostUsd: annual.estimatedAnnualEnergyCostUsd,
    siteEuiKbtuPerFt2Yr: annual.siteEuiKbtuPerFt2Yr, siteEuiKwhPerM2Yr: annual.siteEuiKwhPerM2Yr,
    peakDemandKw: annual.peakDemandKw, months, endUses,
    peakMonths: months.filter(m => m.totalKwh === max).map(m => m.month),
    energyChangeKwh: option?.annualSiteKwhDelta ?? null, savingsUsd: option?.annualEnergyCostSavingsUsd ?? null,
    warnings: [...(imported ? [] : report.warnings), ...annual.warnings],
  };
}
export type EnergyPerformance = ReturnType<typeof energyPerformance>;

export const ENERGY_PERFORMANCE_SHEET: CalcSheetTemplateRow = {
  id: "mech.energy_performance", label: "Energy performance", discipline: "mechanical", readsWholeModel: true,
  build(model) {
    const comparison = compareScenarios(model, []);
    if (!comparison.baseline.conditionedAreaM2) return { refused: "Add conditioned spaces for an annual energy estimate." };
    const r = energyPerformance(comparison);
    return {
      template: "mech.energy_performance", title: "Energy performance",
      inputs: [{ key: "annual", label: "Annual site energy", bind: { from: "typed", value: r.totalSiteKwh },
        unit: "kWh", maximumFractionDigits: 0, basis: "Analytical model estimate" }],
      result: { key: "annual", label: "Annual site energy" }, checks: [], steps: [], lookups: [],
      sections: [
        { title: "Annual estimate", headers: ["Measure", "Value"], rows: [
          ["Cost, USD", r.annualCostUsd.toFixed(0)], ["Energy intensity, kWh/m2/yr", r.siteEuiKwhPerM2Yr.toFixed(1)],
          ["Peak demand, kW", r.peakDemandKw?.toFixed(1) ?? "Unavailable"],
        ] },
        { title: "Energy by end use", headers: ["Use", "kWh", "%"], rows: r.endUses.map(e => [e.name, e.kwh.toFixed(0), e.percent.toFixed(1)]) },
      ],
      citations: [{ section: `Check rates: USD ${DEFAULT_ELECTRICITY_RATE_USD_PER_KWH}/kWh and ${DEFAULT_GAS_RATE_USD_PER_THERM}/therm.` }],
    };
  },
};
