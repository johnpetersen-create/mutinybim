// SPDX-License-Identifier: Apache-2.0
// Run with npm run example -- pv-battery-heat-pump. Existing spaces need no edits.
import { building, defineScript, thermal, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: {
    publicNote:
      "Simulate integrated rooftop PV, heat pump, and battery storage scenarios and run a sizing optimization sweep.",
  },
  run(ctx) {
    if (!ctx.model.ofKind("space").length) {
      const level =
        ctx.model.levels()[0]?.id ??
        building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      building.space(ctx, {
        level,
        number: "101",
        name: "Sample office",
        outline: [
          [0, 0],
          [40, 0],
          [40, 25],
          [0, 25],
        ].map(([x = 0, y = 0]) => ({ x: units.ft(x), y: units.ft(y) })),
      });
    }

    const tariff = {
      currency: "USD",
      importRate: {
        offPeak: 0.12,
        midPeak: 0.20,
        peak: 0.34,
        peakHours: [16, 17, 18, 19, 20],
        midPeakHours: [12, 13, 14, 15, 21],
        weekendOffPeak: true,
      },
      exportRate: 0.06,
      fixedMonthlyCharge: 18,
      monthlyDemandChargePerKw: 8,
    };

    const comparison = thermal.compareEnergySystems(ctx, {
      tariff,
      battery: { capacityKwh: 20, strategy: "tou_arbitrage" },
      heatPump: { enabled: true, ratedHeatingCop: 3.6, ratedCoolingCop: 4.0 },
    });

    const opt = thermal.optimizePvBattery(ctx, {
      tariff,
      batterySizesKwh: [0, 15, 30],
      strategies: ["self_consumption", "tou_arbitrage"],
      objective: "min_lifetime_cost",
    });

    ctx.report("PV + Heat Pump + Battery Scenarios", {
      weather: comparison.weatherLabel,
      climateZone: comparison.climateZone,
      rankedByLifetimeCost: comparison.rankedByLifetimeCost,
      scenarios: comparison.scenarios.map((s) => ({
        id: s.id,
        pvDcKw: s.pvDcKw,
        batteryKwh: s.batteryCapacityKwh,
        pvGenerationKwh: s.pvGenerationKwh,
        gridImportKwh: s.gridImportKwh,
        gridExportKwh: s.gridExportKwh,
        selfConsumptionPct: s.selfConsumptionPct,
        selfSufficiencyPct: s.selfSufficiencyPct,
        year1NetEnergyCost: s.year1NetEnergyCost,
        totalLifetimeCostNpv: s.totalLifetimeCostNpv,
        simplePaybackYears: s.simplePaybackYears,
        energyBalanced: s.energyBalanced,
      })),
    });

    ctx.report("Recommended Sizing", opt.recommended);
    ctx.label(
      `Best PV/Storage: ${opt.recommended.pvDcKw.toFixed(1)} kW PV + ${opt.recommended.batteryCapacityKwh} kWh (${opt.recommended.selfSufficiencyPct.toFixed(0)}% self-sufficient)`,
    );
  },
});
