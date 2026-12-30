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

  it("asks for what is missing, and refuses what it doesn't compare", async () => {
    const r = await compare(model, { minimumClearance: undefined as unknown as Measure, obstacles: [] });
    expect(r).toMatchObject({ status: "incomplete", missing: ["obstacles", "minimumClearance"], choices: [] });
    await expect(compare(model, { size: routes.round(mm(200)) })).rejects.toThrow(/rectangular profile routes/);
    await expect(compare(model, { choices: [{ id: "a", via: [] }, { id: "a", via: [] }] })).rejects.toThrow(/Two choices are called "a"/);
  }, 120_000);
});
