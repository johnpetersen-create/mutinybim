/** @jest-environment node */
import type { CalcContext } from "@permitzip/bim-pack/runtime";
import { solveStormHydraulics } from "../src/hec22";
import { DEFAULT_IDF_CURVES, TIME_OF_CONCENTRATION_CALC, TIME_OF_CONCENTRATION_EXAMPLE } from "../src/hydrology";
import { CIVIL_STORM_HYDRAULICS_READ } from "../src/pack-reads";
import { syntheticSiteModel } from "./fixtures/synthetic-site";

const model = syntheticSiteModel();
const read = (input: unknown) => CIVIL_STORM_HYDRAULICS_READ.run(model, input) as { refused?: string; return_period_yr?: number };

describe("a storm the rainfall table doesn't cover", () => {
  it("is refused, not answered with the nearest storm", () => {
    expect(() => solveStormHydraulics(model.elements, { returnPeriodYr: 500 })).toThrow(/covers 2 to 100 years, not 500/);
    expect(() => solveStormHydraulics(model.elements, { returnPeriodYr: 1 })).toThrow(/covers 2 to 100 years, not 1\b/);
    expect(read({ returnPeriodYr: 500 }).refused).toMatch(/covers 2 to 100 years, not 500/);
    const run = TIME_OF_CONCENTRATION_CALC.execute({ ...TIME_OF_CONCENTRATION_EXAMPLE, return_period_yr: 500 }, {} as CalcContext);
    expect(run.ok).toBe(false);
  });

  it("defaults an omitted storm only and refuses malformed inputs before solving", () => {
    expect(read({}).return_period_yr).toBe(10);
    expect(read({ return_period_yr: 500 }).refused).toMatch(/return_period_yr/);
    expect(read({ returnPeriodYr: "500" }).refused).toMatch(/returnPeriodYr/);
    expect(read({ useIdf: "false" }).refused).toMatch(/useIdf/);
    expect(read({ tailwaterElevFt: "3" }).refused).toMatch(/tailwaterElevFt/);
    expect(read({ minFreeboardFt: NaN }).refused).toMatch(/minFreeboardFt/);
  });

  it("still answers inside the table, with a table that covers it, and with a constant intensity", () => {
    expect(read({ returnPeriodYr: 100 })).toMatchObject({ return_period_yr: 100 });
    expect(solveStormHydraulics(model.elements, { returnPeriodYr: 75 }).pipeCapacity[0]?.intensityInPerHr).toBeGreaterThan(solveStormHydraulics(model.elements, { returnPeriodYr: 50 }).pipeCapacity[0]?.intensityInPerHr ?? Infinity);
    const longer = [...DEFAULT_IDF_CURVES, { key: 500, points: (DEFAULT_IDF_CURVES.at(-1)?.points ?? []).map((p) => ({ x: p.x, y: p.y * 1.3 })) }];
    expect(solveStormHydraulics(model.elements, { returnPeriodYr: 500, idfCurves: longer }).pipeCapacity[0]?.intensityInPerHr).toBeCloseTo(1.3 * (solveStormHydraulics(model.elements, { returnPeriodYr: 100 }).pipeCapacity[0]?.intensityInPerHr ?? 0), 6);
    expect(solveStormHydraulics(model.elements, { returnPeriodYr: 500, useIdf: false }).useIdf).toBe(false);
  });

  it("keeps the shortest storm on the table for a shorter inlet time", () => {
    const at = (minInletTimeMin: number) => solveStormHydraulics(model.elements, { returnPeriodYr: 10, minInletTimeMin }).pipeCapacity[0]?.intensityInPerHr;
    expect(at(1)).toBe(at(5));
  });
});
