// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 */
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, defineScript, runScript, searchReference, sliceModel, thermal, units } from "../src";

const baseModel = twoLevels().head;

describe("BIMScript thermal PV, battery storage, and heat pump helpers (#4250)", () => {
  it("runs thermal.pvBatteryHeatPump, compareEnergySystems, optimizePvBattery, and pvGenerationBenchmark in a script", async () => {
    let simOut: ReturnType<typeof thermal.pvBatteryHeatPump> | undefined;
    let cmpOut: ReturnType<typeof thermal.compareEnergySystems> | undefined;
    let optOut: ReturnType<typeof thermal.optimizePvBattery> | undefined;
    let benchOut: ReturnType<typeof thermal.pvGenerationBenchmark> | undefined;

    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        building.space(ctx, {
          level: "L1",
          number: "101",
          name: "Office",
          outline: [
            { x: units.ft(0), y: units.ft(0) },
            { x: units.ft(40), y: units.ft(0) },
            { x: units.ft(40), y: units.ft(30) },
            { x: units.ft(0), y: units.ft(30) },
          ],
        });

        simOut = thermal.pvBatteryHeatPump(ctx, {
          weatherRef: "4A",
          battery: { capacityKwh: 20, strategy: "self_consumption" },
          heatPump: { enabled: true, ratedHeatingCop: 3.5 },
          tariff: { importRate: 0.2, exportRate: 0.06 },
        });
        cmpOut = thermal.compareEnergySystems(ctx, {
          weatherRef: "4A",
          battery: { capacityKwh: 20 },
          tariff: { importRate: 0.2, exportRate: 0.06 },
        });
        optOut = thermal.optimizePvBattery(ctx, {
          weatherRef: "4A",
          pvSizesKw: [0, 8, 16],
          batterySizesKwh: [0, 15],
          tariff: { importRate: 0.2, exportRate: 0.06 },
        });
        benchOut = thermal.pvGenerationBenchmark({
          latitudeDeg: 40,
          longitudeDeg: -75,
          timeZoneOffsetHours: -5,
          weather: [
            {
              month: 6,
              day: 21,
              hour: 13,
              dayOfYear: 172,
              dryBulbC: 25,
              ghiWPerM2: 950,
              dniWPerM2: 850,
              dhiWPerM2: 120,
              windSpeedMPerS: 1,
              albedo: 0.2,
            },
          ],
          arrays: [{ ratedDcKw: 10, tiltDeg: 25, azimuthTrueDeg: 180 }],
          electricLoadKw: [3],
        });

        ctx.report("sim", {
          pvDcKw: simOut.pvTotalDcKw,
          pvGenKwh: simOut.annual.pvGenerationKwh,
          balanced: simOut.annual.energyBalanced,
        });
      },
    });

    await runScript(script, {
      slice: sliceModel(baseModel, script.manifest.reads),
      values: {},
      scriptHash: "pv-kit-test",
    });

    expect(simOut).toBeDefined();
    expect(simOut?.pvTotalDcKw).toBeGreaterThan(10);
    expect(simOut?.annual.pvGenerationKwh).toBeGreaterThan(10_000);
    expect(simOut?.annual.energyBalanced).toBe(true);
    expect(cmpOut?.scenarios).toHaveLength(4);
    expect(cmpOut?.rankedByLifetimeCost).toHaveLength(4);
    expect(optOut?.evaluatedCount).toBe(12);
    expect(benchOut?.annual.pvGenerationKwh).toBeGreaterThan(5);
    expect(benchOut?.annual.energyBalanced).toBe(true);
  });

  it("refuses unknown option keys cleanly", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        thermal.pvBatteryHeatPump(ctx, { badOptionKey: 123 } as never);
      },
    });
    await expect(
      runScript(script, {
        slice: sliceModel(baseModel, script.manifest.reads),
        values: {},
        scriptHash: "pv-bad-opt",
      }),
    ).rejects.toThrow(/badOptionKey/);
  });

  it("ranks PV, battery, and heat pump helpers high in reference search", () => {
    const top = (q: string) => searchReference(q, 5).map((h) => h.name);
    expect(top("rooftop pv battery heat pump")[0]).toBe("thermal.pvBatteryHeatPump");
    expect(top("compare pv battery heat pump")).toContain("thermal.compareEnergySystems");
    expect(top("optimize pv battery sizing")).toContain("thermal.optimizePvBattery");
    expect(top("pv generation benchmark")).toContain("thermal.pvGenerationBenchmark");
  });
});
