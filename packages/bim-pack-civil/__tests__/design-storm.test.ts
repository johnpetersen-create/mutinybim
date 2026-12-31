import { qty, to } from "@permitzip/bim-units";
import {
  alternatingBlockStorm,
  designStormInput,
  rainfallDepthsFromIdf,
  runDesignStorm,
  wettestDepth,
  type RainfallDepth,
} from "../src/design-storm";
import { buildSwmmInp, type SwmmInpOptions } from "../src/detention";
import { solveStormHydraulics, type StormHydraulicsOptions } from "../src/hec22";
import { DEFAULT_IDF_CURVES } from "../src/hydrology";
import { syntheticSiteModel } from "./fixtures/synthetic-site";

/** The table's depths, worked from its printed intensities: depth = i × t. */
const TABLE_DEPTH_IN: Readonly<Record<number, Readonly<Record<number, number>>>> = {
  2: { 5: 0.38333, 15: 0.77, 60: 1.34, 120: 1.6, 180: 1.74, 360: 2.1, 720: 2.52, 1440: 3.0 },
  10: { 5: 0.50833, 15: 1.035, 60: 1.9, 120: 2.3, 180: 2.52, 360: 3.06, 720: 3.72, 1440: 4.44 },
  50: { 5: 0.63333, 15: 1.3025, 60: 2.52, 120: 3.1, 180: 3.45, 360: 4.26, 720: 5.28, 1440: 6.36 },
  100: { 5: 0.6875, 15: 1.42, 60: 2.81, 120: 3.48, 180: 3.9, 360: 4.86, 720: 6.0, 1440: 7.32 },
};

const model = syntheticSiteModel("design-storm");
const swmmFile = (options: SwmmInpOptions = {}, solve: StormHydraulicsOptions = {}) => buildSwmmInp(solveStormHydraulics(model.elements, solve), options);

/** Reads the rain back out of the file the way SWMM does: each intensity (in/h) holds for one gage interval. */
function rainOf(inp: string) {
  const step = /^RG1 +INTENSITY (\d+):(\d+)/m.exec(inp)!;
  const stepMin = Number(step[1]) * 60 + Number(step[2]);
  const rows = [...inp.matchAll(/^DESIGN_STORM +(\d+):(\d+) +([\d.]+)$/gm)].map((m) => ({ atMin: Number(m[1]) * 60 + Number(m[2]), inPerHr: Number(m[3]) }));
  const depths = rows.map((r) => (r.inPerHr * stepMin) / 60);
  const wettest = (minutes: number) => Math.max(...depths.map((_, i) => depths.slice(i, i + minutes / stepMin).reduce((a, b) => a + b, 0)));
  return { stepMin, rows, total: depths.reduce((a, b) => a + b, 0), wettest };
}

const inches = (rows: readonly (readonly [number, number])[]): RainfallDepth[] => rows.map(([durationMin, depth]) => ({ durationMin, depth: qty("length", depth, "in") }));

describe("the EPA SWMM file's design storm", () => {
  it.each([1, 2, 3, 6, 12, 24])("drops the published depth in a %i-hour storm, and in every shorter duration inside it", (hours) => {
    for (const [returnPeriodYr, published] of Object.entries(TABLE_DEPTH_IN)) {
      const rain = rainOf(swmmFile({ stormDurationHr: hours }, { returnPeriodYr: Number(returnPeriodYr) }));
      expect(rain.total).toBeCloseTo(published[hours * 60]!, 2);
      for (const [minutes, depth] of Object.entries(published)) {
        if (Number(minutes) > hours * 60) continue;
        // The table's curve steepens after 3 hours, so an off-center window can hold up to 0.4% more there.
        const ratio = rain.wettest(Number(minutes)) / depth;
        expect(ratio).toBeGreaterThan(0.9995);
        expect(ratio).toBeLessThan(1.004);
      }
    }
  });

  it("keeps the peak at the published 5-minute intensity", () => {
    expect(Math.max(...rainOf(swmmFile({}, { returnPeriodYr: 10 })).rows.map((r) => r.inPerHr))).toBeCloseTo(6.1, 4);
  });

  it("uses the table the hydraulics were solved with, or the depths it is given", () => {
    const idfCurves = [{ key: 10, points: [{ x: 5, y: 3 }, { x: 60, y: 1 }, { x: 120, y: 0.75 }] }];
    expect(rainOf(swmmFile({}, { returnPeriodYr: 10, idfCurves })).total).toBeCloseTo(1.5, 3);
    const rainfallDepths = [{ durationMin: 5, depth: qty("length", 10, "mm") }, { durationMin: 120, depth: qty("length", 50.8, "mm") }];
    const inp = swmmFile({ rainfallDepths }, { useIdf: false });
    expect(rainOf(inp).total).toBeCloseTo(2, 3);
    expect(inp).toContain("Design storm: 2.000 in of rain in 120 min, alternating 5-min blocks");
  });

  it("refuses to guess a depth from one constant intensity", () => {
    expect(() => swmmFile({}, { useIdf: false })).toThrow(/one constant intensity.*useIdf: true, or give rainfallDepths/);
  });

  it("runs until two hours after the rain, past midnight for a 24-hour storm", () => {
    const day = swmmFile({ stormDurationHr: 24 });
    expect(day).toMatch(/^END_DATE +01\/02\/2026$/m);
    expect(day).toMatch(/^END_TIME +02:00:00$/m);
    expect(rainOf(day).rows.at(-1)).toEqual({ atMin: 1440, inPerHr: 0 });
    expect(swmmFile({ stormDurationHr: 2 })).toMatch(/^END_DATE +01\/01\/2026\nEND_TIME +04:00:00$/m);
  });

  it("writes the rain step it used", () => {
    const rain = rainOf(swmmFile({ stormDurationHr: 6, rainStepMin: 15 }, { returnPeriodYr: 10 }));
    expect(rain.stepMin).toBe(15);
    expect(rain.rows).toHaveLength(25);
    expect(rain.total).toBeCloseTo(3.06, 3);
    expect(rain.wettest(15)).toBeCloseTo(1.035, 3);
  });
});

describe("alternatingBlockStorm", () => {
  // Worked by hand from a 10-year curve i = 96.6 / (t^0.97 + 13.90) in/h, for 2 hours in 10-minute blocks.
  // Cumulative depths i × t / 60 run 0.693, 1.001, 1.179 … 1.639 in. Their differences go 1st to the center,
  // 2nd to its right, 3rd to its left, and so on.
  it("matches a hand-worked 2-hour storm", () => {
    const depthIn = (t: number) => ((96.6 / (t ** 0.97 + 13.9)) * t) / 60;
    const storm = alternatingBlockStorm({ depths: inches(Array.from({ length: 12 }, (_, i) => [(i + 1) * 10, depthIn((i + 1) * 10)] as const)), durationMin: 120, stepMin: 10 });
    const hand = [0.0242, 0.0334, 0.0497, 0.0838, 0.1777, 0.693, 0.3076, 0.1172, 0.0633, 0.0403, 0.0282, 0.0211];
    storm.blocks.forEach((b, i) => expect(Math.abs(to(b.depth, "in") - hand[i]!)).toBeLessThan(0.0001));
    expect(to(storm.totalDepth, "in")).toBeCloseTo(1.639, 3);
    expect(to(storm.peakIntensity, "in/h")).toBeCloseTo(4.158, 3);
  });

  it("stacks exactly the published depth around the peak for each duration", () => {
    for (const returnPeriodYr of [2, 10, 25, 50, 100]) {
      const depths = rainfallDepthsFromIdf(DEFAULT_IDF_CURVES, returnPeriodYr);
      const { blocks } = alternatingBlockStorm({ depths, durationMin: 1440 });
      const peak = Math.floor((blocks.length - 1) / 2);
      for (const d of depths) {
        const n = d.durationMin / 5;
        const first = peak - Math.floor((n - 1) / 2);
        expect(blocks.slice(first, first + n).reduce((sum, b) => sum + b.depth, 0)).toBeCloseTo(d.depth, 12);
      }
    }
  });

  it("gives the same storm for depths in millimeters or inches, in any order", () => {
    const a = alternatingBlockStorm({ depths: inches([[5, 0.4], [60, 1.2], [120, 1.6]]), durationMin: 120 });
    const b = alternatingBlockStorm({
      depths: ([[120, 40.64], [5, 10.16], [60, 30.48]] as const).map(([durationMin, mm]) => ({ durationMin, depth: qty("length", mm, "mm") })),
      durationMin: 120,
    });
    b.blocks.forEach((block, i) => expect(block.depth).toBeCloseTo(a.blocks[i]!.depth, 12));
    expect(to(b.totalDepth, "mm")).toBeCloseTo(40.64, 9);
    // 0.4 in in 5 minutes is 4.8 in/h, or 121.92 mm/h.
    expect(to(b.peakIntensity, "in/h")).toBeCloseTo(4.8, 9);
    expect(to(b.peakIntensity, "mm/h")).toBeCloseTo(121.92, 9);
    expect(to(wettestDepth(b, 60), "in")).toBeCloseTo(1.2, 9);
  });

  it("reads an in-between return period, and refuses one off the table", () => {
    // Halfway from 10 to 25 years: (2.30 + 2.74) / 2.
    expect(to(rainfallDepthsFromIdf(DEFAULT_IDF_CURVES, 17.5).find((d) => d.durationMin === 120)!.depth, "in")).toBeCloseTo(2.52, 9);
    expect(() => rainfallDepthsFromIdf(DEFAULT_IDF_CURVES, 500)).toThrow(/covers 2 to 100 years, not 500/);
    expect(() => rainfallDepthsFromIdf([], 10)).toThrow(/no curves/);
  });

  it("refuses rain it has no published depth for", () => {
    const depths = inches([[15, 0.8], [60, 1.2], [120, 1.6]]);
    expect(() => alternatingBlockStorm({ depths, durationMin: 120 })).toThrow(/shortest rainfall duration is 15 minutes/);
    expect(() => alternatingBlockStorm({ depths, durationMin: 180, stepMin: 15 })).toThrow(/longest rainfall duration is 120 minutes/);
    expect(() => alternatingBlockStorm({ depths, durationMin: 100, stepMin: 15 })).toThrow(/multiple of the step/);
    expect(() => alternatingBlockStorm({ depths, durationMin: 60, stepMin: 0.5 })).toThrow(/whole number of minutes/);
    expect(() => alternatingBlockStorm({ depths: inches([[1, 0.1], [14400, 9]]), durationMin: 14400, stepMin: 1 })).toThrow(/Use a longer step/);
    expect(() => alternatingBlockStorm({ depths: [], durationMin: 60 })).toThrow(/at least one duration/);
    // Intensities passed as depths fall as the duration grows.
    expect(() => alternatingBlockStorm({ depths: inches([[5, 6.1], [120, 1.15]]), durationMin: 120 })).toThrow(/Give depths, not intensities/);
    expect(() => alternatingBlockStorm({ depths: inches([[5, 0.4], [5, 0.5]]), durationMin: 5 })).toThrow(/two rainfall depths for 5 minutes/);
    expect(() => alternatingBlockStorm({ depths: inches([[5, 0]]), durationMin: 5 })).toThrow(/more than zero/);
  });
});

describe("civil.design_storm", () => {
  it("reports the depth, the peak and every published duration inside the storm", () => {
    const out = runDesignStorm(designStormInput.parse({ duration_min: 120, return_period_yr: 10 }));
    expect(out.values.map((v) => [v.key, v.unit])).toEqual([["total_depth_in", "in"], ["peak_intensity_in_per_h", "in/h"]]);
    expect(out.values[0]!.value).toBeCloseTo(2.3, 9);
    expect(out.values[1]!.value).toBeCloseTo(6.1, 9);
    expect(out.detail.nested.map((n) => n.durationMin)).toEqual([5, 10, 15, 30, 60, 120]);
    for (const n of out.detail.nested) expect(n.stormIn).toBeCloseTo(n.publishedIn, 9);
    expect(out.issues).toHaveLength(1);
  });

  it("takes the site's own depths, and refuses both or neither", () => {
    const depths = [{ duration_min: 5, depth_in: 0.4 }, { duration_min: 60, depth_in: 1.2 }];
    const out = runDesignStorm(designStormInput.parse({ duration_min: 60, step_min: 10, depths }));
    expect(out.values[0]!.value).toBeCloseTo(1.2, 9);
    expect(out.issues).toEqual([]);
    expect(designStormInput.safeParse({ duration_min: 60 }).success).toBe(false);
    expect(designStormInput.safeParse({ duration_min: 60, return_period_yr: 10, depths }).success).toBe(false);
  });
});

describe("the names in the EPA SWMM file", () => {
  /** The same site with some ids swapped, everywhere they are used. */
  const renamed = (ids: Readonly<Record<string, string>>, edit: (text: string) => string = (text) => text) => {
    const text = Object.entries(ids).reduce((all, [from, to]) => all.replaceAll(JSON.stringify(from), JSON.stringify(to)), JSON.stringify(model.elements));
    return buildSwmmInp(solveStormHydraulics(JSON.parse(edit(text)) as typeof model.elements));
  };
  const rowsOf = (inp: string, section: string) =>
    inp.split(`[${section}]\n`)[1]!.split("\n\n")[0]!.split("\n").filter((line) => !line.startsWith(";;")).map((line) => line.trim().split(/ +/));
  const namesIn = (inp: string, section: string) => rowsOf(inp, section).map((row) => row[0]!);
  const long = "catchment-north-parking-lot-area";

  it("keeps ids apart that match for the first 31 characters, and says which is which", () => {
    expect(long).toHaveLength(32);
    const inp = renamed({ C1: `${long}1`, C2: `${long}2`, I1: `inlet-${long}1`, I2: `inlet-${long}2` });
    const catchments = namesIn(inp, "SUBCATCHMENTS");
    expect(new Set(catchments).size).toBe(3);
    expect(namesIn(inp, "SUBAREAS")).toEqual(catchments);
    expect(namesIn(inp, "INFILTRATION")).toEqual(catchments);
    const nodes = namesIn(inp, "JUNCTIONS");
    expect(new Set(nodes).size).toBe(3);
    for (const name of [...catchments, ...nodes]) expect(name.length).toBeLessThanOrEqual(31);
    // Every catchment and pipe still goes to a node the file has.
    const everyNode = new Set([...nodes, ...namesIn(inp, "OUTFALLS")]);
    for (const row of rowsOf(inp, "SUBCATCHMENTS")) expect(everyNode).toContain(row[2]);
    for (const row of rowsOf(inp, "CONDUITS")) for (const end of [row[1], row[2]]) expect(everyNode).toContain(end);
    for (const n of [1, 2]) {
      const name = new RegExp(`^;;Subcatchment (\\S+) is ${long}${n} in the model$`, "m").exec(inp)?.[1];
      expect(catchments).toContain(name);
    }
  });

  it("keeps ids apart that differ only by case or by a space, and leaves the one that fits alone", () => {
    const inp = renamed({ C1: "Lot 1", C2: "lot_1", C3: "LOT_1" });
    const names = namesIn(inp, "SUBCATCHMENTS");
    expect(names).toContain("lot_1");
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(3);
  });

  it("keeps reserved suffixes and the same references as shared prefixes reach four digits", () => {
    const solved = solveStormHydraulics(model.elements);
    const site = solved.network.site;
    const reserved = long.slice(0, 29) + "~2";
    const catchments = Array.from({ length: 1024 }, (_, i) => ({
      ...site.catchments[0]!,
      id: i === 1023 ? reserved : long + i,
    }));
    const inp = buildSwmmInp({ ...solved, network: { ...solved.network, site: { ...site, catchments } } });
    const names = namesIn(inp, "SUBCATCHMENTS");
    expect(new Set(names).size).toBe(catchments.length);
    expect(names.at(-1)).toBe(reserved);
    expect(names[1]).toBe(long.slice(0, 29) + "~3");
    expect(names.every((name) => name.length <= 31)).toBe(true);
    expect(namesIn(inp, "SUBAREAS")).toEqual(names);
    expect(namesIn(inp, "INFILTRATION")).toEqual(names);
  });

  it("changes nothing when every id already fits", () => {
    const inp = swmmFile();
    expect(namesIn(inp, "SUBCATCHMENTS").sort()).toEqual(["C1", "C2", "C3"]);
    expect(inp).not.toMatch(/in the model|Left out/);
  });

  it("names a catchment with no outlet, and leaves its runoff out", () => {
    const lawn = model.elements.C3;
    const inp = renamed({}, (text) => {
      const elements = JSON.parse(text) as Record<string, Record<string, unknown>>;
      delete elements.C3!.servedBy;
      return JSON.stringify(elements);
    });
    expect(lawn).toHaveProperty("servedBy", "I2");
    expect(namesIn(inp, "SUBCATCHMENTS").sort()).toEqual(["C1", "C2"]);
    expect(inp).toContain(";;Left out: C3 lawn (C3) has no outlet, so its runoff isn't in this file");
  });

  /** The site with one catchment sent to an outlet that isn't a storm structure. */
  const servedBy = (outlet: string) => renamed({}, (text) => {
    const elements = JSON.parse(text) as Record<string, Record<string, unknown>>;
    elements.C3!.servedBy = outlet;
    return JSON.stringify(elements);
  });

  it.each([["an id the model doesn't have", "I9"], ["another catchment", "C1"], ["a pipe system", "sys-storm"]])("names a catchment whose outlet is %s, instead of sending its runoff to a node the file doesn't have", (_what, outlet) => {
    const inp = servedBy(outlet);
    expect(namesIn(inp, "SUBCATCHMENTS").sort()).toEqual(["C1", "C2"]);
    expect(namesIn(inp, "SUBAREAS").sort()).toEqual(["C1", "C2"]);
    expect(inp).toContain(`;;Left out: C3 lawn (C3) drains to ${outlet}, which isn't a storm structure in this model, so its runoff isn't in this file`);
    expect(namesIn(inp, "JUNCTIONS")).not.toContain(outlet);
  });

  it("keeps a catchment's name apart from a node's, since either can be an outlet", () => {
    const inp = renamed({ C1: "lot 1", I1: "LOT_1" });
    const nodes = [...namesIn(inp, "JUNCTIONS"), ...namesIn(inp, "OUTFALLS")].map((name) => name.toLowerCase());
    expect(nodes).toContain("lot_1");
    for (const name of namesIn(inp, "SUBCATCHMENTS")) expect(nodes).not.toContain(name.toLowerCase());
    expect(rowsOf(inp, "SUBCATCHMENTS").find((row) => row[2] === "LOT_1")?.[0]).toBe("lot_1~2");
  });

  it("takes out the marks SWMM reads as its own", () => {
    const inp = renamed({ C1: "north;lot", C2: "[south]", I1: ";inlet" });
    const names = [...namesIn(inp, "SUBCATCHMENTS"), ...namesIn(inp, "JUNCTIONS")];
    expect(names).toHaveLength(6);
    for (const name of names) expect(name).not.toMatch(/[;"[\]]/);
    expect(inp).toContain(";;Subcatchment north_lot is north;lot in the model");
  });

  /** Every line as a reader written in C takes it: up to a zero byte, and no more than 1,024 bytes at a time. */
  const safeForC = (inp: string) => {
    expect(inp).not.toMatch(/[^\P{C}\n]/u);
    expect(Math.max(...inp.split("\n").map((line) => Buffer.byteLength(line)))).toBeLessThan(1024);
  };

  it.each([["a zero byte", "\u0000", "u0000"], ["an escape", "\u001b", "u001b"], ["a delete", "\u007f", "u007f"], ["a zero-width space", "\u200b", "u200b"]])("keeps an id with %s in it apart from the id before it", (_what, mark, shown) => {
    const inp = renamed({ I2: `I1${mark}Z`, C1: `lot${mark}`, C2: "LOT_" });
    safeForC(inp);
    const nodes = namesIn(inp, "JUNCTIONS");
    expect(nodes).toEqual(expect.arrayContaining(["I1", "I1_Z"]));
    // The catchments that drained to I2 follow it to its new name, and the two alike ones stay two.
    expect(rowsOf(inp, "SUBCATCHMENTS").filter((row) => row[2] === "I1_Z").length).toBeGreaterThan(0);
    const names = namesIn(inp, "SUBCATCHMENTS").map((name) => name.toLowerCase());
    expect(new Set(names).size).toBe(3);
    expect(inp).toContain(`;;Node I1_Z is I1\\${shown}Z in the model`);
  });

  it("keeps a comment short however long the id or name, and shows both ends of it", () => {
    const start = "\u{1F6B0}".repeat(900);
    const inp = renamed({ C1: `${start}one`, C2: `${start}two` }, (text) => {
      const elements = JSON.parse(text) as Record<string, Record<string, unknown>>;
      elements.C3!.name = `[JUNCTIONS] ${"é".repeat(3000)}`;
      elements.C3!.servedBy = "x".repeat(5000);
      return JSON.stringify(elements);
    });
    safeForC(inp);
    expect(inp).toMatch(/^;;Subcatchment \S+ is .*\.\.\..*one in the model$/m);
    expect(inp).toMatch(/^;;Subcatchment \S+ is .*\.\.\..*two in the model$/m);
    expect(inp).toMatch(/^;;Left out: .*so its runoff isn't in this file$/m);
  });

  it("keeps the title on one line, where it can't start a section", () => {
    const plain = swmmFile();
    expect(swmmFile({ title: "Lot 7; phase 2" }).split("\n")[2]).toBe("Lot 7; phase 2");
    const inp = swmmFile({ title: "[JUNCTIONS]\nJ9 0 0 0 0 0\u0000" });
    safeForC(inp);
    expect(inp.split("\n")[2]).toBe("(JUNCTIONS] J9 0 0 0 0 0\\u0000");
    expect(namesIn(inp, "JUNCTIONS")).toEqual(namesIn(plain, "JUNCTIONS"));
  });
});
