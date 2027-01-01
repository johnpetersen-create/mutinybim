// SPDX-License-Identifier: Apache-2.0
import type { ModelState, Vec2 } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import {
  compareEnergySystemScenarios,
  optimizePvBatterySystem,
  PV_BATTERY_HEAT_PUMP_SHEET,
  prepareModelPvExtraction,
  pvGenerationBenchmark,
  resolveHourlyWeatherForModel,
  simulatePvBatteryHeatPump,
  type HourlyWeatherPoint,
} from "../src";

function makeClearSummerDayWeather(hours = 24, dryBulbC = 25): HourlyWeatherPoint[] {
  // Deterministic clear June 21 day (dayOfYear = 172) at 40°N
  return Array.from({ length: hours }, (_, i) => {
    const hour = (i % 24) + 1;
    const solarPhase = Math.max(0, Math.sin(((hour - 6.5) / 12) * Math.PI));
    const dni = Math.round(850 * solarPhase);
    const dhi = Math.round(120 * Math.sqrt(solarPhase));
    const ghi = Math.round(dni * solarPhase + dhi);
    return {
      month: 6,
      day: 21,
      hour,
      dayOfYear: 172,
      dryBulbC,
      ghiWPerM2: ghi,
      dniWPerM2: dni,
      dhiWPerM2: dhi,
      windSpeedMPerS: 1,
      albedo: 0.2,
    };
  });
}

function buildTestBuildingModel(opts?: { readonly southParapetHeightMm?: number }): ModelState {
  const m = twoLevels("pv-test-model");

  m.ok({
    type: "set_site_location",
    location: {
      latitudeDeg: 40.78,
      longitudeDeg: -73.88,
      timeZoneOffsetHours: -5,
    },
    climate: { climateZone: "4A", weatherAssetRef: "tmyx:4A:new_york" },
  });

  // 12 m x 10 m = 120 m² building footprint
  const outline: readonly Vec2[] = [
    { x: 0, y: 0 },
    { x: 12000, y: 0 },
    { x: 12000, y: 10000 },
    { x: 0, y: 10000 },
  ];
  outline.forEach((start, i) => {
    m.ok({
      type: "create_element",
      kind: "wall",
      elementId: `w-${i}`,
      levelId: "L1",
      placement: { kind: "line", start, end: outline[(i + 1) % outline.length]! },
      size: { thicknessMm: 200, heightMm: 4000 },
    });
  });

  // Add a 300 mm structural roof slab above L1 to ensure rooftop PV mounts on top
  // of the roof deck and is never self-occluded by its own roof assembly.
  m.ok({
    type: "create_element",
    kind: "slab",
    elementId: "slab-roof",
    levelId: "L2",
    placement: { kind: "area", outline: [...outline] },
    size: { thicknessMm: 300 },
  });

  // Optional tall obstruction wall right along the south edge above the roof to test 3D shading
  if (opts?.southParapetHeightMm && opts.southParapetHeightMm > 0) {
    m.ok({
      type: "create_element",
      kind: "wall",
      elementId: "w-shade",
      levelId: "L2",
      placement: { kind: "line", start: { x: -2000, y: -500 }, end: { x: 14000, y: -500 } },
      size: { thicknessMm: 300, heightMm: opts.southParapetHeightMm },
    });
  }

  m.ok({
    type: "create_space",
    spaces: [
      {
        spaceId: "sp-101",
        levelId: "L1",
        number: "101",
        name: "Main Office",
        outline: [...outline],
        ceilingHeightMm: 4000,
      },
    ],
  });

  return m.head;
}

describe("PV, battery storage, and heat pump hourly simulation (#4250)", () => {
  describe("Deterministic PV generation and energy-balance benchmark", () => {
    it("computes deterministic POA generation, cell temperature derating, inverter clipping, and exact hourly conservation", () => {
      const weather = makeClearSummerDayWeather(24, 25);
      const load = Array.from({ length: 24 }, (_, h) => (h >= 8 && h <= 18 ? 4.0 : 1.5));

      const unclipped = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [
          {
            id: "south-10kw",
            ratedDcKw: 10,
            tiltDeg: 30,
            azimuthTrueDeg: 180,
            dcAcRatio: 1.0,
            inverterEfficiency: 0.96,
            systemLossFraction: 0.10,
          },
        ],
        electricLoadKw: load,
        windCooling: false,
        includeHourlySeries: true,
      });

      const clipped = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [
          {
            id: "south-10kw-clipped",
            ratedDcKw: 10,
            tiltDeg: 30,
            azimuthTrueDeg: 180,
            dcAcRatio: 1.8, // AC cap ~5.56 kW forces midday clipping
            inverterEfficiency: 0.96,
            systemLossFraction: 0.10,
          },
        ],
        electricLoadKw: load,
        windCooling: false,
        includeHourlySeries: true,
      });

      expect(unclipped.annual.energyBalanced).toBe(true);
      expect(unclipped.annual.energyConservationMaxErrorKw).toBeLessThan(1e-9);
      expect(unclipped.annual.pvGenerationKwh).toBeGreaterThan(35);
      expect(unclipped.annual.pvGenerationKwh).toBeLessThan(80);
      expect(unclipped.hourly?.pvAcKw[0]).toBe(0); // midnight is zero
      expect(unclipped.hourly?.pvAcKw[12]).toBeGreaterThan(5); // solar noon peaks

      // Inverter clipping reduces AC output and tracks clipped kWh explicitly
      expect(clipped.annual.inverterClippingKwh).toBeGreaterThan(0);
      expect(clipped.annual.pvGenerationKwh).toBeLessThan(unclipped.annual.pvGenerationKwh);
      expect(clipped.annual.energyBalanced).toBe(true);

      // Exact hourly balance check on every hour
      const h = unclipped.hourly;
      expect(h).toBeDefined();
      if (h) {
        for (let t = 0; t < 24; t += 1) {
          const supply = (h.pvAcKw[t] ?? 0) + (h.gridImportKw[t] ?? 0) + (h.batteryDischargeKw[t] ?? 0);
          const demand =
            (h.totalElectricDemandKw[t] ?? 0) +
            (h.batteryChargeKw[t] ?? 0) +
            (h.gridExportKw[t] ?? 0) +
            (h.curtailmentKw[t] ?? 0);
          expect(Math.abs(supply - demand)).toBeLessThan(1e-3);
        }
      }
    });

    it("reduces PV output with shading and enforces export limits via explicit curtailment", () => {
      const weather = makeClearSummerDayWeather(24, 25);
      const load = Array.from({ length: 24 }, () => 1.0);

      const clear = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [{ ratedDcKw: 10, tiltDeg: 25, azimuthTrueDeg: 180, shadingFactor: 1.0 }],
        electricLoadKw: load,
      });
      const shaded = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [{ ratedDcKw: 10, tiltDeg: 25, azimuthTrueDeg: 180, shadingFactor: 0.4 }],
        electricLoadKw: load,
      });
      const exportCapped = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [{ ratedDcKw: 10, tiltDeg: 25, azimuthTrueDeg: 180 }],
        electricLoadKw: load,
        battery: { capacityKwh: 0, exportLimitKw: 2.0 },
      });

      expect(shaded.annual.pvGenerationKwh).toBeLessThan(clear.annual.pvGenerationKwh * 0.7);
      expect(exportCapped.annual.curtailmentKwh).toBeGreaterThan(0);
      expect(exportCapped.annual.peakGridExportKw).toBeLessThanOrEqual(2.0 + 1e-6);
      expect(exportCapped.annual.energyBalanced).toBe(true);
    });
  });

  describe("Heat pump outdoor-temperature COP coupling and backup", () => {
    it("couples heating thermal loads via outdoor-temperature COP and activates backup below cutoff", () => {
      const mildWeather = makeClearSummerDayWeather(24, 10);
      const coldWeather = makeClearSummerDayWeather(24, -18); // below -15 °C cutoff
      const baseLoad = Array.from({ length: 24 }, () => 2.0);
      const heatLoad = Array.from({ length: 24 }, () => 10.0);

      const mild = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather: mildWeather,
        arrays: [],
        electricLoadKw: baseLoad,
        heatingThermalKw: heatLoad,
        heatPump: { enabled: true, ratedHeatingCop: 3.5, ratedHeatingCapacityKw: 15, minOperatingTempC: -15 },
      });

      const cold = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather: coldWeather,
        arrays: [],
        electricLoadKw: baseLoad,
        heatingThermalKw: heatLoad,
        heatPump: { enabled: true, ratedHeatingCop: 3.5, ratedHeatingCapacityKw: 15, minOperatingTempC: -15, backupType: "electric_resistance" },
      });

      expect(mild.heatPump.seasonalHeatingCop).toBeGreaterThan(3.5);
      expect(mild.heatPump.hoursBelowCutoff).toBe(0);
      expect(mild.heatPump.backupHeatingElecKwh).toBe(0);

      expect(cold.heatPump.hoursBelowCutoff).toBe(24);
      expect(cold.heatPump.backupHeatingElecKwh).toBeCloseTo(240, 2);
      expect(cold.heatPump.seasonalHeatingCop).toBeCloseTo(1.0, 2);
      expect(cold.annual.totalElectricDemandKwh).toBeGreaterThan(mild.annual.totalElectricDemandKwh);
    });
  });

  describe("Battery storage dispatch strategies and tariff arbitrage", () => {
    it("increases self-consumption and self-sufficiency under self_consumption dispatch while conserving energy", () => {
      const weather = makeClearSummerDayWeather(24, 24);
      // Evening peak demand with midday solar surplus
      const load = Array.from({ length: 24 }, (_, h) => (h >= 17 && h <= 22 ? 4.5 : 1.0));

      const noBatt = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [{ ratedDcKw: 8, tiltDeg: 25, azimuthTrueDeg: 180 }],
        electricLoadKw: load,
        battery: { capacityKwh: 0 },
      });

      const withBatt = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [{ ratedDcKw: 8, tiltDeg: 25, azimuthTrueDeg: 180 }],
        electricLoadKw: load,
        battery: {
          capacityKwh: 25,
          roundTripEfficiency: 0.90,
          minSocFraction: 0.10,
          maxSocFraction: 0.95,
          initialSocFraction: 0.10,
          strategy: "self_consumption",
        },
      });

      expect(withBatt.annual.energyBalanced).toBe(true);
      expect(withBatt.annual.selfConsumptionPct).toBeGreaterThan(noBatt.annual.selfConsumptionPct);
      expect(withBatt.annual.selfSufficiencyPct).toBeGreaterThan(noBatt.annual.selfSufficiencyPct);
      expect(withBatt.annual.gridImportKwh).toBeLessThan(noBatt.annual.gridImportKwh);
      expect(withBatt.battery.totalChargedKwh).toBeGreaterThan(0);
      expect(withBatt.battery.totalDischargedKwh).toBeGreaterThan(0);
      expect(withBatt.battery.totalLossesKwh).toBeGreaterThan(0);
    });

    it("lowers utility cost via TOU arbitrage and lowers peak demand via peak shaving", () => {
      // Multi-day weekday schedule (days 173..175 = Tue-Thu on Jan-1-Sunday calendar)
      const weather: HourlyWeatherPoint[] = [];
      for (let d = 0; d < 3; d += 1) {
        for (let h = 1; h <= 24; h += 1) {
          weather.push({
            month: 6,
            day: 22 + d,
            hour: h,
            dayOfYear: 173 + d,
            dryBulbC: 24,
            ghiWPerM2: 0,
            dniWPerM2: 0,
            dhiWPerM2: 0,
            windSpeedMPerS: 2,
            albedo: 0.2,
          });
        }
      }
      // Evening peak load 16:00-20:00 (indices 16..20)
      const load = weather.map((p) => (p.hour >= 17 && p.hour <= 21 ? 6.0 : 1.0));
      const touTariff = {
        importRate: {
          offPeak: 0.08,
          peak: 0.40,
          peakHours: [16, 17, 18, 19, 20],
          weekendOffPeak: false,
        },
        exportRate: 0.04,
        monthlyDemandChargePerKw: 15,
      };

      const selfCons = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [],
        electricLoadKw: load,
        battery: { capacityKwh: 30, initialSocFraction: 0.1, strategy: "self_consumption" },
        tariff: touTariff,
      });

      const tou = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [],
        electricLoadKw: load,
        battery: { capacityKwh: 30, initialSocFraction: 0.1, strategy: "tou_arbitrage" },
        tariff: touTariff,
      });

      const peakShave = pvGenerationBenchmark({
        latitudeDeg: 40,
        longitudeDeg: -75,
        timeZoneOffsetHours: -5,
        weather,
        arrays: [],
        electricLoadKw: load,
        battery: {
          capacityKwh: 30,
          initialSocFraction: 0.9,
          strategy: "peak_shaving",
          peakShavingThresholdKw: 3.0,
        },
        tariff: touTariff,
      });

      expect(tou.annual.energyBalanced).toBe(true);
      expect(tou.tariff.year1ImportCost).toBeLessThan(selfCons.tariff.year1ImportCost);
      expect(peakShave.annual.peakGridImportKw).toBeLessThan(selfCons.annual.peakGridImportKw);
      expect(peakShave.tariff.year1DemandCharge).toBeLessThan(selfCons.tariff.year1DemandCharge);
    });
  });

  describe("BIM model integration, 3D shading, EnergyPlus CSV reuse, scenarios, optimization, and calc sheet", () => {
    it("does not mount automatic PV arrays on a suspended ceiling without a roof", () => {
      const m = twoLevels("ceiling-without-roof");
      const outline = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }];
      m.ok({ type: "create_space", spaces: [{ spaceId: "s", levelId: "L1", number: "1", name: "Studio", outline }] });
      m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "act", levelId: "L1", outline, heightMm: 2400 }] });
      const weather = resolveHourlyWeatherForModel(m.head, { weather: makeClearSummerDayWeather() });
      expect(prepareModelPvExtraction(m.head, weather)({})).toMatchObject({ roofAreaM2: 0, arrays: [] });
    });

    it("extracts roof geometry from the BIM model and reflects 3D shading from a tall south parapet", () => {
      const clearModel = buildTestBuildingModel();
      const shadedModel = buildTestBuildingModel({ southParapetHeightMm: 9000 });

      const clearRes = simulatePvBatteryHeatPump(clearModel, {
        pv: { roofUtilizationFraction: 0.65, useModelShading: true },
        heatPump: { enabled: true },
        battery: { capacityKwh: 20 },
      });
      const shadedRes = simulatePvBatteryHeatPump(shadedModel, {
        pv: { roofUtilizationFraction: 0.65, useModelShading: true },
        heatPump: { enabled: true },
        battery: { capacityKwh: 20 },
      });

      expect(clearRes.roofAreaM2).toBeGreaterThan(100);
      expect(clearRes.pvTotalDcKw).toBeGreaterThan(10);
      expect(clearRes.arrays[0]?.meanShadingTransmittance).toBeGreaterThan(0.95);
      expect(clearRes.annual.specificYieldKwhPerKwp).toBeGreaterThan(1000);
      expect(clearRes.annual.hours).toBe(8760);
      expect(clearRes.annual.energyBalanced).toBe(true);
      expect(clearRes.monthly).toHaveLength(12);

      // 9 m tall south obstruction casts shade onto the roof array
      expect(shadedRes.arrays[0]?.meanShadingTransmittance).toBeLessThan(
        clearRes.arrays[0]?.meanShadingTransmittance ?? 1,
      );
      expect(shadedRes.annual.pvGenerationKwh).toBeLessThan(clearRes.annual.pvGenerationKwh);
    });

    it("shares roof shade rays within one comparison without carrying ratings or shade into another", () => {
      const model = buildTestBuildingModel({ southParapetHeightMm: 9000 });
      const weather = resolveHourlyWeatherForModel(model, { weather: makeClearSummerDayWeather() });
      const extract = prepareModelPvExtraction(model, weather);
      const light = extract({ roofUtilizationFraction: 0.25 });
      const noShade = extract({ useModelShading: false });
      const full = extract({ roofUtilizationFraction: 0.75 });
      expect(light.arrays.length).toBeGreaterThan(0);
      for (const [i, a] of light.arrays.entries()) {
        expect(a.shadingTable).toBeDefined();
        expect(full.arrays[i]?.shadingTable).toBe(a.shadingTable);
        expect(full.arrays[i]?.spec.ratedDcKw).toBeCloseTo(3 * a.spec.ratedDcKw, 2);
        expect(noShade.arrays[i]?.shadingTable).toBeUndefined();
      }
      const other = prepareModelPvExtraction(model, weather)({});
      expect(other.arrays[0]?.shadingTable).not.toBe(light.arrays[0]?.shadingTable);
    });

    it("custom comparisons size each roof at its own coverage with the shared module efficiency", () => {
      const model = buildTestBuildingModel();
      const { scenarios } = compareEnergySystemScenarios(model, {
        weather: makeClearSummerDayWeather(),
        energyPlus: { electricLoadKw: Array.from({ length: 24 }, () => 1) },
        pv: { moduleEfficiency: 0.2, useModelShading: false },
        scenarios: [
          { id: "quarter", label: "25%", pv: { roofUtilizationFraction: 0.25 } },
          { id: "three-quarters", label: "75%", pv: { roofUtilizationFraction: 0.75 } },
          { id: "disabled", label: "No PV", pv: { enabled: false } },
        ],
      });
      const area = scenarios[0]!.result.roofAreaM2;
      expect(area).toBeGreaterThan(100);
      expect(scenarios[0]!.pvDcKw).toBeCloseTo(area * 0.25 * 0.2, 2);
      expect(scenarios[1]!.pvDcKw).toBeCloseTo(area * 0.75 * 0.2, 2);
      expect(scenarios[2]!.pvDcKw).toBe(0);
    });

    it("custom comparisons inherit the rated heat pump COP unless overridden", () => {
      const { scenarios } = compareEnergySystemScenarios(buildTestBuildingModel(), {
        weather: makeClearSummerDayWeather(1, 7),
        energyPlus: { heatingThermalKw: [7] },
        pv: { useModelShading: false },
        heatPump: { ratedHeatingCop: 5 },
        scenarios: [
          { id: "base", label: "Shared COP", pv: { enabled: false }, heatPump: { enabled: true } },
          { id: "custom", label: "Custom COP", pv: { enabled: false }, heatPump: { ratedHeatingCop: 2 } },
        ],
      });
      // At the rated 7°C, electricity over one hour is 7 kWh of useful heat divided by the COP.
      expect(scenarios.map((row) => row.totalElectricDemandKwh)).toEqual([1.4, 3.5]);
    });

    it("custom comparisons preserve a zero export cap when changing storage capacity", () => {
      const { scenarios } = compareEnergySystemScenarios(buildTestBuildingModel(), {
        weather: makeClearSummerDayWeather(),
        energyPlus: { electricLoadKw: Array.from({ length: 24 }, () => 0) },
        pv: { useModelShading: false },
        battery: { capacityKwh: 8, exportLimitKw: 0 },
        scenarios: [
          { id: "blocked", label: "No export", battery: { capacityKwh: 1 } },
          { id: "allowed", label: "Limited export", battery: { capacityKwh: 1, exportLimitKw: 1 } },
        ],
      });
      expect(scenarios[1]!.gridExportKwh).toBeGreaterThan(0);
      expect(scenarios[0]!.gridExportKwh).toBe(0);
      expect(scenarios[0]!.result.annual.curtailmentKwh).toBeGreaterThan(0);
      expect(scenarios.every((s) => s.energyBalanced)).toBe(true);
    });

    it("compares scenarios, applies generic external cost adjustments, and runs sizing optimization", () => {
      const model = buildTestBuildingModel();
      const cmp = compareEnergySystemScenarios(model, {
        tariff: { importRate: 0.22, exportRate: 0.06 },
        battery: { capacityKwh: 20, strategy: "self_consumption" },
      });

      expect(cmp.scenarios).toHaveLength(4);
      expect(cmp.scenarios.every((s) => s.energyBalanced)).toBe(true);
      const baseline = cmp.scenarios[0];
      const pvOnly = cmp.scenarios[1];
      const pvHpBatt = cmp.scenarios[3];
      expect(baseline?.pvGenerationKwh).toBe(0);
      expect(pvOnly?.pvGenerationKwh).toBeGreaterThan(10_000);
      expect(pvHpBatt?.fuelInputKwh).toBeLessThan(baseline?.fuelInputKwh ?? 1);
      expect(pvHpBatt?.selfSufficiencyPct).toBeGreaterThan(0);

      // Generic external cost adjustment reduces netCapex and lifetime NPV without country-specific rules
      const withAdj = simulatePvBatteryHeatPump(model, {
        battery: { capacityKwh: 20 },
        economics: {
          costAdjustments: [
            { label: "Generic upfront rebate", kind: "upfront_credit", amount: 5000 },
            { label: "Production credit", kind: "per_kwh_generated", amount: 0.02, durationYears: 10 },
          ],
        },
      });
      const withoutAdj = simulatePvBatteryHeatPump(model, {
        battery: { capacityKwh: 20 },
      });
      expect(withAdj.economics.netCapex).toBeCloseTo(withoutAdj.economics.netCapex - 5000, 1);
      expect(withAdj.economics.totalLifetimeCostNpv).toBeLessThan(withoutAdj.economics.totalLifetimeCostNpv - 5000);

      // Sizing optimization sweep
      const opt = optimizePvBatterySystem(model, {
        pvSizesKw: [0, 8, 16],
        batterySizesKwh: [0, 15, 30],
        strategies: ["self_consumption"],
        objective: "min_lifetime_cost",
        tariff: { importRate: 0.24, exportRate: 0.05 },
      });
      expect(opt.evaluatedCount).toBe(18);
      expect(opt.recommended.totalLifetimeCostNpv).toBeLessThanOrEqual(opt.baseline.totalLifetimeCostNpv);
      expect(opt.candidates[0]?.totalLifetimeCostNpv).toBe(opt.recommended.totalLifetimeCostNpv);
    });

    it("ingests EnergyPlus hourly meter CSV and builds the live PV/Battery/HeatPump calc sheet", () => {
      const model = buildTestBuildingModel();
      const csvLines = ["Date/Time,Electricity:Facility [J](Hourly),Heating:EnergyTransfer [J](Hourly),Cooling:EnergyTransfer [J](Hourly)"];
      for (let i = 0; i < 8760; i += 1) {
        // 3 kW base electricity = 10,800,000 J/hr; 2 kW winter heating, 2 kW summer cooling
        const isWinter = i < 2000 || i > 7000;
        const heatJ = isWinter ? 7_200_000 : 0;
        const coolJ = !isWinter ? 7_200_000 : 0;
        csvLines.push(`01/01 01:00:00,10800000,${heatJ},${coolJ}`);
      }

      const res = simulatePvBatteryHeatPump(model, {
        energyPlus: { meterCsv: csvLines.join("\n") },
        heatPump: { enabled: true, ratedHeatingCop: 3.5, ratedCoolingCop: 4.0 },
        battery: { capacityKwh: 15 },
      });

      expect(res.loadSource).toBe("energyplus_csv");
      expect(res.annual.baseElectricDemandKwh).toBeCloseTo(8760 * 3, 0);
      expect(res.heatPump.heatingThermalServedKwh + res.heatPump.backupHeatingThermalKwh).toBeGreaterThan(5000);
      expect(res.annual.energyBalanced).toBe(true);

      // Live calculation sheet block
      const sheet = PV_BATTERY_HEAT_PUMP_SHEET.build(model, { options: { importRate: 0.2, exportRate: 0.05, batteryKwh: 20 } });
      expect("refused" in sheet).toBe(false);
      if (!("refused" in sheet)) {
        expect(sheet.template).toBe("mech.pv_battery_heat_pump");
        expect(sheet.sections?.length).toBeGreaterThanOrEqual(2);
      }
    });

    it("refuses unknown weather references and empty benchmark weather cleanly", () => {
      const model = buildTestBuildingModel();
      expect(() =>
        simulatePvBatteryHeatPump(model, { weatherRef: "not-a-real-station-xyz" }),
      ).toThrow(/Unknown weather reference/);

      expect(() =>
        pvGenerationBenchmark({
          latitudeDeg: 40,
          longitudeDeg: -75,
          timeZoneOffsetHours: -5,
          weather: [],
          arrays: [],
          electricLoadKw: [],
        }),
      ).toThrow(/at least one hourly point/);
    });
  });
});

describe("energy attribution at the equipment and meter boundaries", () => {
  const benchmark = {
    latitudeDeg: 40, longitudeDeg: -75, timeZoneOffsetHours: -5,
    weather: makeClearSummerDayWeather(1, 35), arrays: [], electricLoadKw: [0], includeHourlySeries: true,
  };

  it("counts idle loss once and never credits untraced opening charge as solar", () => {
    const idle = pvGenerationBenchmark({ ...benchmark,
      battery: { capacityKwh: 10, initialSocFraction: 0.5, selfDischargePerHour: 0.01 },
    });
    expect(idle.battery.endSocKwh).toBeCloseTo(4.95, 6);
    expect(idle.battery.totalLossesKwh).toBeCloseTo(0.05, 6);
    const supplied = pvGenerationBenchmark({ ...benchmark, electricLoadKw: [2], battery: { capacityKwh: 10 } });
    expect(supplied.annual.gridImportKwh).toBe(0);
    expect(supplied.annual.selfSufficiencyPct).toBe(0);
  });

  it("keeps cooling above the heat pump rating on the conventional system and reconciles all four streams", () => {
    const result = pvGenerationBenchmark({ ...benchmark, electricLoadKw: [1], coolingThermalKw: [10],
      heatPump: { enabled: true, mode: "heating_and_cooling", ratedCoolingCapacityKw: 4, ratedCoolingCop: 4, baselineCoolingCop: 2 },
    });
    expect(result.heatPump).toMatchObject({ heatPumpCoolingElecKwh: 1, conventionalCoolingThermalKwh: 6, conventionalCoolingElecKwh: 3 });
    expect(result.annual).toMatchObject({ heatPumpElectricKwh: 1, conventionalCoolingElectricKwh: 3, totalElectricDemandKwh: 5 });
    expect(result.monthly[5]?.totalElectricDemandKwh).toBe(5);
    expect(result.hourly?.heatPumpElecKw).toEqual([1]);
    expect(result.hourly?.conventionalCoolingElecKw).toEqual([3]);
    expect(result.warnings.join(" ")).toContain("conventional equipment");
  });

  it("does not credit the electric compressor with heat from a backup furnace", () => {
    const result = pvGenerationBenchmark({ ...benchmark, heatingThermalKw: [10],
      heatPump: { enabled: true, ratedHeatingCapacityKw: 4, ratedHeatingTempC: 35, ratedHeatingCop: 4, backupType: "fuel" },
    });
    expect(result.heatPump).toMatchObject({ seasonalHeatingCop: 4, backupHeatingThermalKwh: 6 });
    expect(result.annual.heatPumpElectricKwh).toBe(1);
  });

  it("deducts existing HVAC inputs only when replacing their delivered thermal loads", () => {
    const simulate = (meterCsv: string) => simulatePvBatteryHeatPump(buildTestBuildingModel(), {
      weather: benchmark.weather, pv: { enabled: false }, energyPlus: { meterCsv },
      heatPump: { enabled: true, mode: "heating_and_cooling", ratedCoolingCop: 4 },
    });
    const csv = "Cooling:Electricity [J](Hourly),Electricity:Facility [J](Hourly),Cooling:EnergyTransfer [J](Hourly)";
    expect(simulate(csv + "\n3600000,10800000,14400000").annual)
      .toMatchObject({ baseElectricDemandKwh: 2, heatPumpElectricKwh: 1, totalElectricDemandKwh: 3 });
    expect(simulate("Heating:Electricity [kW],Electricity:Facility [kW]\n1,3").annual)
      .toMatchObject({ baseElectricDemandKwh: 3, heatPumpElectricKwh: 0, totalElectricDemandKwh: 3 });
    expect(() => simulate(csv + "\n3600000,,14400000")).toThrow(/Invalid/);
    expect(() => simulate("Heating:NaturalGas [J](Hourly)\n3600000")).toThrow(/Fuel input/);
    expect(() => pvGenerationBenchmark({ ...benchmark, electricLoadKw: [] })).toThrow(/per weather hour/);
  });

  it("integrates timestep rates and hourly meter energy over the same two clock hours", () => {
    const esoText = [
      "7,1,Whole Building,Facility Total Building Electricity Demand Rate [W] !TimeStep",
      "8,1,Heating:EnergyTransfer [J] !Hourly", "End of Data Dictionary", "1,Day,0,0,0,0",
      "2,1,6,21,0,1,0,30", "7,1000", "2,1,6,21,0,1,30,60", "7,3000", "8,3600000",
      "2,1,6,21,0,2,0,30", "7,2000", "2,1,6,21,0,2,30,60", "7,4000", "8,7200000", "End of Data",
    ].join("\n");
    const result = simulatePvBatteryHeatPump(buildTestBuildingModel(), {
      weather: makeClearSummerDayWeather(2), pv: { enabled: false }, energyPlus: { esoText },
      heatPump: { enabled: true }, includeHourlySeries: true,
    });
    expect(result.hourly?.baseElectricKw).toEqual([2, 3]);
    expect(result.heatPump.heatingThermalServedKwh).toBe(3);
  });
});
