/** @jest-environment node */
import type { ModelState } from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import { alternatingBlockStorm, rainfallDepthsFromIdf, siteRainfall, wettestDepth, type RainfallDepth } from "../src/design-storm";
import { buildSwmmInp } from "../src/detention";
import { pipeUndersizedFindings, solveStormHydraulics } from "../src/hec22";
import { DEFAULT_IDF_CURVES, IDF_CURVES_CITATION } from "../src/hydrology";
import { CIVIL_PARAM } from "../src/ids";
import { CIVIL_STORM_HYDRAULICS_READ } from "../src/pack-reads";
import { commit, syntheticSiteModel } from "./fixtures/synthetic-site";

interface Answer {
  readonly refused?: string;
  readonly return_period_yr?: number;
  readonly rainfall?: { readonly source: string; readonly note: string; readonly depths?: unknown };
  readonly pipe_capacity?: readonly { readonly from: string; readonly incr_q_cfs: number; readonly intensity_in_per_hr: number }[];
}

const site = syntheticSiteModel("storm-site-rainfall");
/** Exactly 1 acre at a runoff factor of 0.9, draining to I2 and nothing else to it. */
const oneAcre = commit(commit(site, { type: "delete_elements", ids: ["C2"], policy: "cascade" }), { type: "set_element_values", elementIds: ["C3"], values: { [CIVIL_PARAM.runoffCoefficient]: 0.9 } });
const read = (input: unknown, model: ModelState = oneAcre) => CIVIL_STORM_HYDRAULICS_READ.run(model, input) as Answer;
const i2 = (answer: Answer) => answer.pipe_capacity?.find((p) => p.from === "I2");
const inches = (rows: readonly (readonly [number, number])[]): RainfallDepth[] => rows.map(([durationMin, depth]) => ({ durationMin, depth: qty("length", depth, "in") }));

/** 0.75 in in 5 minutes is 9.0 in/h. */
const five = { durationMin: 5, depthIn: 0.75 };
const hour = { durationMin: 60, depthIn: 3 };

describe("a storm check with the site's own rainfall", () => {
  it("uses the depths given, and says so", () => {
    const stated = read({ returnPeriodYr: 25, depths: [hour, five] });
    // Q = C·i·A × 43,560 / 43,200: 0.9 × 9.0 × 1 × 1.00833 = 8.1675 cfs.
    expect(i2(stated)).toMatchObject({ intensity_in_per_hr: 9, incr_q_cfs: 8.168 });
    expect(stated).toMatchObject({
      return_period_yr: 25,
      rainfall: { source: "site_depths", note: expect.stringMatching(/^The 25-year rainfall depths given/), depths: [{ duration_min: 60, depth_in: 3 }, { duration_min: 5, depth_in: 0.75 }] },
    });
  });

  it("says how it reads between two durations, the way it does", () => {
    const note = read({ returnPeriodYr: 25, depths: [five, hour] }).rainfall?.note;
    expect(note).toBe("The 25-year rainfall depths given. Between two durations the depth is read on log scales for both depth and time (log-log), then divided by the time.");
  });

  it("gets the number a person gets by hand from its note", () => {
    const solved = solveStormHydraulics(oneAcre.elements, { returnPeriodYr: 25, rainfallDepths: inches([[5, 0.75], [60, 3]]), minInletTimeMin: 20 });
    const at20 = solved.pipeCapacity.find((p) => p.fromName === "I2");
    expect(at20?.inletTimeMin).toBe(20);
    const { log, exp } = Math;
    // Log of time: 20 minutes is 55.79% of the way from 5 to 60. Log of depth: that far from 0.75 to 3 in is 1.625 in.
    const share = (log(20) - log(5)) / (log(60) - log(5));
    const depthIn = exp(log(0.75) + share * (log(3) - log(0.75)));
    expect(depthIn).toBeCloseTo(1.625, 3);
    expect(at20?.intensityInPerHr).toBeCloseTo((depthIn * 60) / 20, 3);
    expect(at20?.intensityInPerHr).toBeCloseTo(4.876, 3);
    // With a log scale for only one of the two it is 6.02 (time) or 3.28 (depth), so the note has to name both.
    expect((0.75 + share * (3 - 0.75)) * 3).toBeCloseTo(6.016, 3);
    expect(0.75 * 4 ** ((20 - 5) / (60 - 5)) * 3).toBeCloseTo(3.284, 3);
    expect(read({ returnPeriodYr: 25, depths: [five, hour] }).rainfall?.note).toContain("log scales for both depth and time");
  });

  it("leaves the built-in table as it was, and says it is made up", () => {
    const builtIn = read({});
    // 6.10 in/h for 10 years and 5 minutes: 0.9 × 6.10 × 1 × 1.00833 = 5.536 cfs.
    expect(i2(builtIn)).toMatchObject({ intensity_in_per_hr: 6.1, incr_q_cfs: 5.536 });
    expect(builtIn.rainfall).toMatchObject({ source: "synthetic_table", note: expect.stringMatching(/built-in 10-year rainfall, which is made up/) });
    expect(read({ useIdf: false }).rainfall).toMatchObject({ source: "design_intensity" });
  });

  it("refuses a duration that is missing, and never fills it in", () => {
    expect(read({ returnPeriodYr: 25, depths: [five, { depthIn: 3 }] }).refused).toMatch(/depths\.1\.durationMin/);
    expect(read({ returnPeriodYr: 25, depths: [five, { durationMin: "60", depthIn: 3 }] }).refused).toMatch(/depths\.1\.durationMin/);
    // Water reaches the manhole after 5 minutes, and nothing was given for longer.
    expect(read({ returnPeriodYr: 25, depths: [five] }).refused).toMatch(/^MH1 needs the rainfall for 5\.\d+ minutes, and the depths given cover 5 to 5\. Add the 25-year depth for a longer duration$/);
    expect(read({ returnPeriodYr: 25, depths: [{ durationMin: 15, depthIn: 1.5 }, hour] }).refused).toMatch(/needs the rainfall for 5 minutes, and the depths given cover 15 to 60\. Add .* shorter duration/);
  });

  it("refuses depths it can't tell the storm of, or no storm could have", () => {
    expect(read({ depths: [five, hour] }).refused).toMatch(/^returnPeriodYr: say which return period/);
    expect(read({ returnPeriodYr: 25, useIdf: false, depths: [five, hour] }).refused).toMatch(/^useIdf/);
    expect(read({ returnPeriodYr: 25, depths: [] }).refused).toMatch(/depths/);
    expect(read({ returnPeriodYr: 25, depths: [five, { durationMin: 60, depthIn: 0.5 }] }).refused).toMatch(/^the 60-minute depth .* is less than the 5-minute depth/);
    expect(read({ returnPeriodYr: 25, depths: [five, { ...five }] }).refused).toMatch(/two rainfall depths for 5 minutes/);
    // 0.075 for 0.75: the 5-minute rain would be gentler than the hour's.
    expect(read({ returnPeriodYr: 25, depths: [{ durationMin: 5, depthIn: 0.075 }, hour] }).refused).toMatch(/can't rise with duration/);
    expect(read({ returnPeriodYr: 25, depths: [five, { durationMin: 60, depth: 3 }] }).refused).toMatch(/depth/);
  });

  it("takes a return period the built-in table doesn't cover", () => {
    expect(read({ returnPeriodYr: 500 }).refused).toMatch(/covers 2 to 100 years/);
    expect(read({ returnPeriodYr: 500, depths: [five, hour] }).return_period_yr).toBe(500);
  });
});

describe("solveStormHydraulics with rainfall depths", () => {
  it("reads a depth between two durations, never more rain than the longer one had", () => {
    const rain = siteRainfall(inches([[5, 0.75], [60, 3]]));
    // ln 45 is 88.42% of the way from ln 5 to ln 60, so the depth is 0.75 × 4^0.8842 = 2.555 in.
    expect(((rain(45) ?? NaN) * 45) / 60).toBeCloseTo(2.555, 3);
    expect([rain(5), rain(60), rain(4.99), rain(60.01)]).toEqual([expect.closeTo(9, 9), expect.closeTo(3, 9), null, null]);
    for (const [short, long] of [[0.75, 3], [3, 3], [0.25, 3]] as const) {
      const at = siteRainfall(inches([[5, short], [60, long]]));
      let before = 0;
      for (let min = 5; min <= 60; min++) {
        const depth = ((at(min) ?? NaN) * min) / 60;
        expect(depth).toBeGreaterThanOrEqual(before - 1e-9);
        expect(depth).toBeLessThanOrEqual(long + 1e-9);
        before = depth;
      }
    }
  });

  it("refuses a duration too short to give an intensity", () => {
    expect(() => siteRainfall(inches([[Number.MIN_VALUE, 1]]))).toThrow(/no usable intensity/);
  });

  it("comes close to the built-in table's flows from the built-in table's depths, and never over them", () => {
    const rainfallDepths = rainfallDepthsFromIdf(DEFAULT_IDF_CURVES, 25);
    const flows = (options: Parameters<typeof solveStormHydraulics>[1]) => solveStormHydraulics(site.elements, options).pipeCapacity.map((p) => p.accumQ);
    const table = flows({ returnPeriodYr: 25 });
    // The table is read on straight lines between its durations, which gives a little more rain there.
    flows({ returnPeriodYr: 25, rainfallDepths }).forEach((q, i) => {
      expect(q).toBeLessThanOrEqual((table[i] ?? NaN) * (1 + 1e-9));
      expect(q).toBeGreaterThan((table[i] ?? NaN) * 0.97);
    });
  });

  it("won't take depths and another source of rain together", () => {
    const rainfallDepths = inches([[5, 0.75], [60, 3]]);
    expect(() => solveStormHydraulics(site.elements, { rainfallDepths })).toThrow(/need their return period/);
    expect(() => solveStormHydraulics(site.elements, { returnPeriodYr: 25, rainfallDepths, useIdf: false })).toThrow(/not both/);
    expect(() => solveStormHydraulics(site.elements, { returnPeriodYr: 25, rainfallDepths, idfCurves: DEFAULT_IDF_CURVES })).toThrow(/not both/);
    expect(() => solveStormHydraulics(site.elements, { returnPeriodYr: NaN, rainfallDepths })).toThrow(/return period/);
  });

  it("carries the site's rain into the SWMM file, and doesn't cite the built-in table for it", () => {
    const rainfallDepths = inches([[5, 2], [60, 6], [120, 8]]);
    const solved = solveStormHydraulics(site.elements, { returnPeriodYr: 25, rainfallDepths });
    expect(buildSwmmInp(solved)).toContain("Design storm: 8.000 in of rain in 120 min");
    const cites = pipeUndersizedFindings(solved).flatMap((f) => f.cite);
    expect(cites.length).toBeGreaterThan(0);
    expect(cites).not.toContain(IDF_CURVES_CITATION);
  });
});

describe("the storm built from the site's depths", () => {
  const depthOf = (depths: ReturnType<typeof inches>, minutes: number) => ((siteRainfall(depths)(minutes) ?? NaN) * minutes) / 60;
  const wettest = (depths: ReturnType<typeof inches>, minutes: number, durationMin: number) => to(wettestDepth(alternatingBlockStorm({ depths, durationMin, stepMin: 5 }), minutes), "in");

  it("has no window wetter than its own duration, when a longer duration adds more than a shorter one", () => {
    // 1.0, then 0.5 more, then 0.7 more. Laid by turns, the 0.7 sat beside the 1.0: 1.7 in in 10 minutes.
    const depths = inches([[5, 1], [10, 1.5], [15, 2.2]]);
    expect(wettest(depths, 10, 15)).toBeCloseTo(1.5, 9);
    expect(wettest(depths, 15, 15)).toBeCloseTo(2.2, 9);
  });

  it("holds every duration's depth on made-up tables", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 200; n++) {
      let depth = 0.3 + random(), at = 5;
      const rows: [number, number][] = [[at, depth]];
      for (const next of [10, 15, 30, 60, 120]) {
        // Anything from no more rain at all to the same intensity as before.
        depth *= (next / at) ** random();
        at = next;
        rows.push([at, depth]);
      }
      const depths = inches(rows);
      for (let minutes = 5; minutes <= 120; minutes += 5) {
        const share = wettest(depths, minutes, 120) / depthOf(depths, minutes);
        expect(share).toBeGreaterThan(1 - 1e-6);
        expect(share).toBeLessThan(1.005 + 1e-6);
      }
    }
  });

  it("refuses depths that would rain harder for longer", () => {
    expect(() => alternatingBlockStorm({ depths: inches([[5, 1], [10, 2.5]]), durationMin: 10, stepMin: 5 })).toThrow(/harder rain than the 12\.00 in\/h of the 5-minute depth/);
  });
});

it("refuses a depth between two steps that the storm would go over", () => {
  // The two 5-minute blocks are 1.0 and 0.5 in, so the wettest 7 minutes hold 1.2 in.
  const kinked = inches([[5, 1], [7, 1.1], [10, 1.5]]);
  expect(siteRainfall(kinked)(7)).toBeCloseTo((1.1 * 60) / 7);
  expect(() => alternatingBlockStorm({ depths: kinked, durationMin: 10, stepMin: 5 })).toThrow(/1\.200 in of rain in its wettest 7 minutes, more than the 1\.100 in given/);
  // A depth the storm keeps to is no trouble, on a step or between two.
  const smooth = alternatingBlockStorm({ depths: inches([[5, 1], [7, 1.25], [10, 1.5]]), durationMin: 10, stepMin: 5 });
  expect(smooth.blocks.map((b) => to(b.depth, "in"))).toEqual([expect.closeTo(1, 9), expect.closeTo(0.5, 9)]);
});

it("refuses the same depths for a storm as for the pipes, on a step or between two", () => {
  // 12, 12.86 and 10.2 in/h: the 7-minute rain is harder than the 5-minute rain.
  const depths = inches([[5, 1], [7, 1.5], [10, 1.7]]);
  for (const use of [() => siteRainfall(depths), () => alternatingBlockStorm({ depths, durationMin: 10, stepMin: 5 })]) expect(use).toThrow(/7-minute depth is 12\.86 in\/h, harder rain than the 12\.00 in\/h of the 5-minute depth/);
});
