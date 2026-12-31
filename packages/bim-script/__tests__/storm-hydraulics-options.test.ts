/** @jest-environment node */
import { civil, units, type ScriptContext } from "@permitzip/bim-script";
import { syntheticSiteModel } from "../../bim-pack-civil/__tests__/fixtures/synthetic-site";
import { CIVIL_STORM_HYDRAULICS_READ } from "../../bim-pack-civil/src/pack-reads";

type Answer = { readonly refused?: string; readonly return_period_yr?: number; readonly use_idf?: boolean };

const model = syntheticSiteModel("storm-hydraulics-options");
const read = jest.fn((_id: string, input: unknown) => CIVIL_STORM_HYDRAULICS_READ.run(model, input));
const ctx = { edit: () => undefined, id: () => "x", report: () => undefined, read } as unknown as ScriptContext;
const solve = (options?: Readonly<Record<string, unknown>>) => civil.stormHydraulics(ctx, options) as Answer;

beforeEach(() => read.mockClear());

describe("civil.stormHydraulics", () => {
  it.each([
    [{ returnPeriod: 100 }, /"returnPeriod".*"returnPeriodYr"/],
    [{ return_period_yr: 100 }, /"return_period_yr"/],
    [{ returnPeriodYr: 100, useIDF: false }, /"useIDF".*"useIdf"/],
    // The read's own names. The script's take a length, so they have no unit in the name.
    [{ tailwaterElevFt: 3 }, /"tailwaterElevFt".*"tailwaterElev"/],
    [{ minFreeboardFt: 2 }, /"minFreeboardFt".*"minFreeboard"/],
  ])("stops the script on %j, before it reads a 10-year storm", (options, named) => {
    expect(() => solve(options)).toThrow(named);
    expect(read).not.toHaveBeenCalled();
  });

  it("still answers for every option it takes, and for none", () => {
    expect(solve()).toMatchObject({ return_period_yr: 10, use_idf: true });
    expect(solve({ returnPeriodYr: undefined })).toMatchObject({ return_period_yr: 10 });
    const all = { returnPeriodYr: 100, useIdf: false, tailwaterElev: units.ft(3), minFreeboard: units.ft(1) };
    expect(solve(all)).toMatchObject({ return_period_yr: 100, use_idf: false });
  });

  it("names an option given as text", () => {
    expect(solve({ returnPeriodYr: "100" }).refused).toMatch(/returnPeriodYr/);
    expect(solve({ useIdf: "false" }).refused).toMatch(/useIdf/);
    expect(() => solve({ tailwaterElev: "3" })).toThrow(/Tailwater elevation/);
    expect(() => solve({ minFreeboard: "1" })).toThrow(/Minimum freeboard/);
  });

  it("takes the site's rainfall depths in any length unit", () => {
    const five = { durationMin: 5, depth: units.in(0.75) };
    const depths = [five, { durationMin: 60, depth: units.mm(76.2) }];
    expect(solve({ returnPeriodYr: 25, depths })).toMatchObject({
      return_period_yr: 25,
      rainfall: { source: "site_depths", depths: [{ duration_min: 5, depth_in: 0.75 }, { duration_min: 60, depth_in: 3 }] },
    });
    expect(() => solve({ returnPeriodYr: 25, depths: [five, { duration: 60, depth: 3 }] })).toThrow(/rainfall depth option "duration"\. Use durationMin, depth/);
    expect(solve({ returnPeriodYr: 25, depths: [five, { depth: 3 }] }).refused).toMatch(/depths\.1\.durationMin/);
    expect(solve({ depths }).refused).toMatch(/returnPeriodYr/);
  });
});
