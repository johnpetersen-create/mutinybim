// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, routes, runScript, sliceModel, units, type RouteCompareSpec, type RouteComparison } from "../src";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import type { Measure } from "@permitzip/bim-units";

installFirstPartyAddOns();

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const inMm = (m: Measure | null | undefined) => (m ? units.in_(m, "mm") : NaN);

function build(commands: readonly Command[]): ModelState {
  const empty: ModelState = { modelId: "route-compare", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as Command, ...commands].reduce((model, command) => {
    const r = executeCommand(model, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, empty));
}
const wall = (id: string, x: number, y0: number, y1: number): Command =>
  ({ type: "create_element", elementId: id, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3600 }, placement: { kind: "line", start: { x, y: y0 }, end: { x, y: y1 } } }) as Command;
const column = (id: string, x: number, y: number): Command =>
  ({ type: "create_element", elementId: id, kind: "column", levelId: "L1", placement: { kind: "point", position: { x, y } }, size: { widthMm: 400, depthMm: 400, heightMm: 3600 } }) as Command;

/** A 3 m wall across the straight line between the ends, at x = 3 m. */
const model = build([wall("W1", 3000, -1500, 1500)]);
const detour = (y: number) => [at(1000, 0), at(1000, y), at(5000, y), at(5000, 0)];
const base: RouteCompareSpec = {
  level: "L1", system: { id: "bw", kind: "electrical.busway_path", name: "Busway" }, size: routes.rect(mm(200), mm(120)), elevation: mm(2800),
  start: at(0, 0), end: at(6000, 0), minimumClearance: mm(300), obstacles: ["W1"],
  choices: [
    { id: "direct", via: [] },
    { id: "shallow", via: detour(1700) },
    { id: "north", via: detour(2500) },
    { id: "diagonal", via: [at(1500, 0), at(3000, 2500), at(4500, 0)] },
  ],
};

async function compare(m: ModelState, over: Partial<RouteCompareSpec> = {}): Promise<RouteComparison> {
  const before = JSON.stringify(m);
  let value: RouteComparison | undefined;
  const script = defineScript({ kind: "route", reads: { all: true }, parameters: {}, run(ctx) { value = routes.comparePreview(ctx, { ...base, ...over }); ctx.report("done", true); } });
  const out = await withUpgradePolicy((f) => SERVER_FEATURES.includes(f), () => runScript(script, { slice: sliceModel(m, script.manifest.reads, [], SERVER_FEATURES, {}), values: {}, scriptHash: "compare" }));
  // A preview never edits: not the model, not the script's own changes.
  expect(JSON.stringify(m)).toBe(before);
  expect(out.kind === "edits" ? out.batches.length : 0).toBe(0);
  if (!value) throw new Error("no answer");
  return value;
}
const byId = (r: RouteComparison, id: string) => r.choices.find((c) => c.id === id);

describe("routes.comparePreview", () => {
  it("gives each choice a status and ranks the clear one", async () => {
    const r = await compare(model);
    expect(r.status).toBe("compared");
    expect(r.choices.map((c) => [c.id, c.status, c.rank])).toEqual([["direct", "blocked", null], ["shallow", "too_close", null], ["north", "clear", 1], ["diagonal", "refused", null]]);
    expect(r).toMatchObject({ ranked: ["north"], best: "north" });
    expect(byId(r, "direct")).toMatchObject({ reasons: [expect.stringMatching(/^Runs into /)], near: [{ id: "W1", gap: null }], fittings: 0 });
    expect(inMm(byId(r, "direct")?.length)).toBeCloseTo(6000, 1);
    // The wall ends at y = 1.5 m and the busway's side is at 1.6 m: 100 mm, under the 300 asked for.
    const shallow = byId(r, "shallow");
    expect(inMm(shallow?.near[0]?.gap)).toBeCloseTo(100, 1);
    expect(shallow?.reasons[0]).toMatch(/was asked for\.$/);
    const north = byId(r, "north");
    expect(north).toMatchObject({ fittings: 4, reasons: [], near: [] });
    expect(inMm(north?.straightLength)).toBeCloseTo(10_200, 0);
    // Corner to corner through the four mitred bends: 1 + 2.5 + 4 + 2.5 + 1 m.
    expect(inMm(north?.length)).toBeCloseTo(11_000, 0);
    // The kernel's own refusal, word for word: the busway bend is 90° only.
    expect(byId(r, "diagonal")).toMatchObject({ length: null, fittings: null, reasons: [expect.stringContaining("turns 90°")] });
    expect(r.message).toMatch(/"north" is shortest/);
    expect(r.notChecked.join(" ")).toMatch(/Only the obstructions named were measured/);
  }, 120_000);

  it("ranks clear choices by length, and a tie has no winner", async () => {
    const ranked = await compare(model, { choices: [{ id: "wide", via: detour(4000) }, { id: "north", via: detour(2500) }] });
    expect(ranked.choices.map((c) => [c.id, c.rank])).toEqual([["wide", 2], ["north", 1]]);
    expect(ranked).toMatchObject({ ranked: ["north", "wide"], best: "north" });
    const tie = await compare(model, { choices: [{ id: "north", via: detour(2500) }, { id: "south", via: detour(-2500) }] });
    expect(tie.choices.map((c) => [c.status, c.rank])).toEqual([["clear", 1], ["clear", 1]]);
    expect(tie.best).toBeNull();
    expect(tie.message).toMatch(/tie for shortest/);
  }, 120_000);

  it("turns a clear choice unknown when an obstruction can't be read", async () => {
    const withColumn = build([wall("W1", 3000, -1500, 1500), column("C1", 9000, 9000)]);
    for (const [ids, words] of [[["W1", "ghost"], /ghost isn't in the model/], [["W1", "C1"], /C1 is a column\. This first version measures walls and parts only/]] as const) {
      const r = await compare(withColumn, { obstacles: [...ids], choices: [{ id: "direct", via: [] }, { id: "north", via: detour(2500) }] });
      expect(r.choices.map((c) => c.status)).toEqual(["blocked", "unknown"]);
      expect(byId(r, "north")?.reasons).toEqual([expect.stringMatching(words)]);
      expect(r).toMatchObject({ ranked: [], best: null });
    }
  }, 120_000);

  it("does not rank a route clear of a named part that has no placement", async () => {
    const planned = build([{ type: "plan_part", partId: "future", typeId: "future-type", partType: {
      familyName: "Future obstacle", typeName: "Box", category: "generic", source: { kind: "builtin", libraryVersion: "qa" },
      typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
      geometry: [{ kind: "cylinder", center: [0, 0, 500], axis: "z", radius: 150, height: 1000 }],
      symbol: [{ kind: "circle", center: [0, 0], radius: 150 }],
    } }]);
    const r = await compare(planned, { obstacles: ["future"], choices: [{ id: "direct", via: [] }] });
    expect(r.choices[0]).toMatchObject({ status: "unknown", rank: null, reasons: [expect.stringMatching(/future.*not placed/)] });
    expect(r).toMatchObject({ ranked: [], best: null });
  });

  it("checks the tray body, including the specified gap at a wall end", async () => {
    const r = await compare(model, {
      size: routes.openRect(mm(200), mm(100), mm(2)),
      system: { id: "tray", kind: "electrical.data_tray", name: "Data tray" },
      choices: [{ id: "direct", via: [] }, { id: "limit", via: detour(1900) }],
    });
    expect(r.choices.map((c) => c.status)).toEqual(["blocked", "clear"]);
    expect(r.best).toBe("limit");
  });

  it("rejects per-point changes to the common height", async () => {
    // A RoutePoint stored in a variable fits PlanPoint but routes.along reads its height.
    const raised = { ...at(1000, 0), height: mm(4800) };
    await expect(compare(model, { choices: [{ id: "rise", via: [raised] }] })).rejects.toThrow(/via 1.*height/);
    await expect(compare(model, { start: raised })).rejects.toThrow(/start.*height/);
    await expect(compare(model, { end: raised })).rejects.toThrow(/end.*height/);
    const styled = { ...at(1000, 0), riseStyle: "45" };
    await expect(compare(model, { choices: [{ id: "style", via: [styled] }] })).rejects.toThrow(/via 1.*riseStyle/);
  });

  it("anchors a length tie at the shortest route regardless of input order", async () => {
    // Lengths 11000, 11000.07 and 11000.14 mm. The last cannot tie the first within 0.1 mm.
    const choices = [2500, 2500.035, 2500.07].map((y, i) => ({ id: String(i), via: detour(y) }));
    for (const order of [choices, [...choices].reverse()]) {
      const r = await compare(model, { choices: order });
      expect(choices.map((c) => byId(r, c.id)?.rank)).toEqual([1, 1, 3]);
      expect(r.best).toBeNull();
    }
  });

  it("is clear of a wall far from every choice", async () => {
    const far = build([wall("W9", 20_000, -1500, 1500)]);
    const r = await compare(far, { obstacles: ["W9"], choices: [{ id: "direct", via: [] }] });
    expect(r.choices[0]).toMatchObject({ status: "clear", rank: 1, reasons: [] });
  }, 120_000);

  it("asks for what is missing, and refuses incompatible size/system combinations", async () => {
    const r = await compare(model, { minimumClearance: undefined as unknown as Measure, obstacles: [] });
    expect(r).toMatchObject({ status: "incomplete", missing: ["obstacles", "minimumClearance"], choices: [] });
    await expect(compare(model, { size: routes.round(mm(200)) })).rejects.toThrow(/profile routes need a rectangular size/i);
    await expect(compare(model, { system: { id: "cw", kind: "domestic_cold_water", name: "CW" }, size: routes.round(mm(50)) })).rejects.toThrow(/routes\.pipe/);
    await expect(compare(model, { system: { id: "pwr", kind: "power", name: "Power" }, size: routes.conduit(units.in(1), "emt") })).rejects.toThrow(/routes\.suggestConduit/);
    await expect(compare(model, { choices: [{ id: "a", via: [] }, { id: "a", via: [] }] })).rejects.toThrow(/Two choices are called "a"/);
  }, 120_000);

  it("compares pipe routes using real catalogue OD and external wrap insulation", async () => {
    // 2 in. copper Type L has OD = 53.975 mm (radius 26.9875 mm), NOT nominal 50.8 mm.
    // Wall W1 ends at y = 1500 mm. With 150 mm clearance:
    // - bare pipe at y = 1700 mm: centre is 200 mm past wall end -> gap ~ 200 - 26.99 = 173 mm (> 150 mm -> clear).
    // - wrapped pipe (+25.4 mm wrap -> outer radius 52.3875 mm) at y = 1700 mm: gap ~ 200 - 52.39 = 147.6 mm (< 150 mm -> too_close!).
    const pipeBase: Partial<RouteCompareSpec> = {
      system: { id: "cw", kind: "domestic_cold_water", name: "Cold Water" },
      size: routes.pipe(units.in(2), "copper"),
      minimumClearance: mm(150),
      choices: [
        { id: "direct", via: [] },
        { id: "tight", via: detour(1700) },
        { id: "wide", via: detour(2000) },
      ],
    };

    const bare = await compare(model, pipeBase);
    expect(bare.choices.map((c) => [c.id, c.status, c.rank])).toEqual([
      ["direct", "blocked", null],
      ["tight", "clear", 1],
      ["wide", "clear", 2],
    ]);
    expect(bare.best).toBe("tight");
    expect(bare.choices[1]?.route.domain).toBe("pipe");
    expect(bare.notChecked.join(" ")).toMatch(/hydraulics/);

    const wrapped = await compare(model, { ...pipeBase, insulation: { kind: "wrap", thicknessMm: 25.4 } });
    expect(wrapped.choices.map((c) => [c.id, c.status, c.rank])).toEqual([
      ["direct", "blocked", null],
      ["tight", "too_close", null],
      ["wide", "clear", 1],
    ]);
    expect(wrapped.best).toBe("wide");
    expect(wrapped.choices[1]?.route.insulation).toEqual({ kind: "wrap", thicknessMm: 25.4 });
    expect(inMm(wrapped.choices[1]?.near[0]?.gap)).toBeLessThan(150);
  }, 120_000);

  it("compares gas and level vent/pumped-sanitary pipe routes cleanly", async () => {
    const gas = await compare(model, {
      system: { id: "gas", kind: "natural_gas", name: "Gas" },
      size: routes.pipe(units.in(1.5), "black_steel"),
      minimumClearance: mm(100),
      choices: [{ id: "direct", via: [] }, { id: "north", via: detour(1900) }, { id: "south", via: detour(-1900) }],
    });
    expect(gas.choices.map((c) => [c.id, c.status, c.rank])).toEqual([["direct", "blocked", null], ["north", "clear", 1], ["south", "clear", 1]]);
    expect(gas.best).toBeNull();

    const pumpedSan = await compare(model, {
      system: { id: "san-p", kind: "sanitary", name: "Force Main" },
      size: routes.pipe(units.in(2), "pvc"),
      pumped: true,
      minimumClearance: mm(100),
      choices: [{ id: "direct", via: [] }, { id: "north", via: detour(1900) }],
    });
    expect(pumpedSan.choices.map((c) => c.status)).toEqual(["blocked", "clear"]);
    expect(pumpedSan.best).toBe("north");
  }, 120_000);

  it("compares round duct routes including insulation wrap and 12-sided clearance range", async () => {
    // 12 in. (304.8 mm) round duct (radius 152.4 mm). Wall ends at y = 1500 mm.
    // Bare at y = 1900 mm: centre is 400 mm past wall end -> real gap = 400 - 152.4 = 247.6 mm (> 200 mm -> clear).
    // Wrapped (+50.8 mm wrap -> radius 203.2 mm) at y = 1900 mm: real gap = 400 - 203.2 = 196.8 mm (< 200 mm -> too_close!).
    const ductBase: Partial<RouteCompareSpec> = {
      system: { id: "sa-round", kind: "supply_air", name: "Supply Round" },
      size: routes.round(units.in(12)),
      minimumClearance: mm(200),
      choices: [
        { id: "direct", via: [] },
        { id: "mid", via: detour(1900) },
        { id: "wide", via: detour(2400) },
      ],
    };

    const bare = await compare(model, ductBase);
    expect(bare.choices.map((c) => [c.id, c.status, c.rank])).toEqual([
      ["direct", "blocked", null],
      ["mid", "clear", 1],
      ["wide", "clear", 2],
    ]);
    expect(bare.best).toBe("mid");
    expect(bare.choices[1]?.route.domain).toBe("duct");
    expect(bare.notChecked.join(" ")).toMatch(/airflow/);

    const wrapped = await compare(model, { ...ductBase, insulation: { kind: "wrap", thicknessMm: 50.8 } });
    expect(wrapped.choices.map((c) => [c.id, c.status, c.rank])).toEqual([
      ["direct", "blocked", null],
      ["mid", "too_close", null],
      ["wide", "clear", 1],
    ]);
    expect(wrapped.best).toBe("wide");

    // 12-sided round section boundary: a 400 mm round duct (radius 200 mm) has 12-sided flat facet inset
    // of 200 * (1 - cos(pi/12)) ~ 6.81 mm. Placing the duct centre at y = 1500 + 200 + 200 = 1900 mm with
    // minimumClearance = 203 mm (or at y = 1898 mm with minimumClearance = 200 mm) puts the real curve
    // closer than 200 mm while the 12-sided corners sit right past 200 mm -> must be `too_close`, never `clear`,
    // and report `leastGap` alongside `gap`.
    const facetTest = await compare(model, {
      system: { id: "sa-facet", kind: "supply_air", name: "Supply Facet" },
      size: routes.round(mm(400)),
      minimumClearance: mm(200),
      choices: [{ id: "edge", via: detour(1902) }],
    });
    // At y = 1902, centre-to-wall-end is 402 mm; radius 200 mm -> real gap = 202 mm (clear).
    expect(facetTest.choices[0]?.status).toBe("clear");
    // At y = 1898, real gap is 198 mm (< 200 mm -> too_close).
    const facetClose = await compare(model, {
      system: { id: "sa-facet", kind: "supply_air", name: "Supply Facet" },
      size: routes.round(mm(400)),
      minimumClearance: mm(200),
      choices: [{ id: "edge", via: detour(1898) }],
    });
    expect(facetClose.choices[0]?.status).toBe("too_close");
    expect(facetClose.choices[0]?.near[0]?.leastGap).toBeDefined();
  }, 120_000);

  it("compares rectangular duct routes and distinguishes wrap (outside) from liner (inside)", async () => {
    // 400 x 250 mm rect duct (half-width 200 mm). Wall ends at y = 1500 mm.
    // At y = 1920 mm: bare side is at 1720 mm -> gap = 220 mm (> 200 mm -> clear).
    // With 25.4 mm wrap: outer side is at 1694.6 mm -> gap = 194.6 mm (< 200 mm -> too_close).
    // With 25.4 mm liner: outer side stays at 1720 mm -> gap = 220 mm (> 200 mm -> clear).
    const rectDuct: Partial<RouteCompareSpec> = {
      system: { id: "sa-rect", kind: "supply_air", name: "Supply Rect" },
      size: routes.rect(mm(400), mm(250)),
      minimumClearance: mm(200),
      choices: [{ id: "direct", via: [] }, { id: "detour", via: detour(1920) }],
    };

    const bare = await compare(model, rectDuct);
    expect(bare.choices.map((c) => c.status)).toEqual(["blocked", "clear"]);

    const wrapped = await compare(model, { ...rectDuct, insulation: { kind: "wrap", thicknessMm: 25.4 } });
    expect(wrapped.choices.map((c) => c.status)).toEqual(["blocked", "too_close"]);
    expect(inMm(wrapped.choices[1]?.near[0]?.gap)).toBeCloseTo(194.6, 0);

    const lined = await compare(model, { ...rectDuct, insulation: { kind: "liner", thicknessMm: 25.4 } });
    expect(lined.choices.map((c) => c.status)).toEqual(["blocked", "clear"]);
  }, 120_000);
});
