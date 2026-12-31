// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { onWorking } from "../src/working";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checks, defineScript, routes, runScript, sliceModel, units, type ClashCheckSpec, type ClashReport, type ScriptContext } from "../src";

const { mm } = units;
const xy = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const level = (id: string, name: string, elevationMm: number) => ({ id, kind: "level", name, elevationMm, authoredRev: {}, version: 1 }) as unknown as BimElement;

/** Draw in a two-level model, then report what `read` gives for it. */
async function reading<T>(draw: (ctx: ScriptContext) => void, read: (ctx: ScriptContext) => T, initial?: ModelState): Promise<T> {
  installFirstPartyAddOns();
  const model: ModelState = {
    modelId: "no-solid", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
    elements: { L1: level("L1", "Level 1", 0), L2: level("L2", "Level 2", 3000) },
  };
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { draw(ctx); ctx.report("read", read(ctx)); } });
  const result = await runScript(script, { slice: sliceModel(initial ?? model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "no-solid" });
  if (result.kind !== "edits") throw new Error(JSON.stringify(result));
  return result.report?.find((r) => r.label === "read")?.value as T;
}
const reportOf = (draw: (ctx: ScriptContext) => void, spec: ClashCheckSpec = {}): Promise<ClashReport> =>
  reading(draw, (ctx) => checks.clashReport(ctx, { scope: "all", includeLinked: false, ...spec }));

/** A 200 mm duct along Y at `x`, its centreline `z` above Level 1. */
const duct = (ctx: ScriptContext, id: string, x: number, z: number) => routes.along(ctx, {
  id, level: "L1", domain: "duct", size: routes.round(mm(200)), height: mm(z),
  system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [xy(x, -3000), xy(x, 3000)],
});
const stair = (ctx: ScriptContext, id = "stair", y = 0) => building.stair(ctx, { id, level: "L1", topLevel: "L2", risers: 18, width: mm(1200), from: xy(0, y), to: xy(17 * 280, y) });
const cabinet = (ctx: ScriptContext, id = "cabinet", x = 8000, lvl = "L1") => building.furniture(ctx, { id, level: lvl, category: "casework", at: xy(x, 0), width: mm(900), depth: mm(600), height: mm(900) });
const pairs = (r: ClashReport) => (r.findings ?? []).filter((f) => f.rule === "clash-hard").map((f) => [...f.elementIds].sort()).sort();

it("lists the stair and the cabinet a duct runs through as not checked", async () => {
  const report = await reportOf((ctx) => {
    stair(ctx); cabinet(ctx);
    duct(ctx, "through-stair", 2000, 1150);
    duct(ctx, "through-cabinet", 8000, 450);
  });
  expect(pairs(report)).toEqual([]);
  expect(report.not_checked).toEqual([{
    type: "hard", rule: "clash-hard", count: 2, elementIds: ["stair", "cabinet"],
    message: expect.stringMatching(/^not checked: 1 stair, 1 cabinet\b.*no clash solid/),
  }]);
});

it("finds the same duct in a wall and in a footing, and lists nothing", async () => {
  const report = await reportOf((ctx) => {
    building.wall(ctx, { id: "wall", level: "L1", from: xy(0, 0), to: xy(5000, 0), height: mm(3000), thickness: mm(200) });
    building.footing(ctx, { id: "footing", level: "L1", at: xy(8000, 0), width: mm(900), depth: mm(600), thickness: mm(900), baseOffset: mm(900) });
    duct(ctx, "through-wall", 2000, 1150);
    duct(ctx, "through-footing", 8000, 450);
  });
  expect(pairs(report)).toEqual([["footing", "through-footing-s1"], ["through-wall-s1", "wall-1"]]);
  expect(report.not_checked).toBeUndefined();
});

it("keeps the footing that needs a thickness in a row of its own, whatever number of cabinets there is", async () => {
  const report = await reportOf((ctx) => {
    for (let i = 0; i < 25; i++) cabinet(ctx, `c${i}`, 8000 + 1000 * i);
    building.footing(ctx, { id: "unsized", level: "L1", at: xy(0, 0), width: mm(3000), depth: mm(500), classId: "struct.footing" });
  });
  expect(report.not_checked?.map((r) => [r.count, r.elementIds.length, r.message.slice(0, 40)])).toEqual([
    [1, 1, "not checked: 1 structural component has "],
    [25, 20, "not checked: 25 cabinets. They have no c"],
  ]);
  expect(report.not_checked?.[0]?.elementIds).toEqual(["unsized"]);
});

it("lists only what the check asked about", async () => {
  const draw = (ctx: ScriptContext) => { stair(ctx); cabinet(ctx); cabinet(ctx, "upstairs", 8000, "L2"); };
  const ids = async (spec: ClashCheckSpec) => (await reportOf(draw, spec)).not_checked?.map((r) => r.elementIds);
  expect(await ids({ types: ["soft"] })).toBeUndefined();
  expect(await ids({ skipRules: ["clash-hard"] })).toBeUndefined();
  expect(await ids({ types: ["hard"], level: "Level 2" })).toEqual([["upstairs"]]);
  expect(await ids({ types: ["hard"], level: "Level 1" })).toEqual([["stair", "cabinet"]]);
  expect(await ids({ ids: ["cabinet"], involving: true })).toEqual([["cabinet"]]);
  expect(await ids({ scope: "touched" })).toEqual([["stair", "cabinet", "upstairs"]]);
});

it("leaves the feasibility verdict and a deleted stair alone", async () => {
  const verdict = await reading(
    (ctx) => { stair(ctx); cabinet(ctx); duct(ctx, "clear", 15000, 1150); },
    (ctx) => checks.feasibility(ctx, { policy: { scopeId: "trial", requiredChecks: ["clash-hard"] }, includeConnectivity: false }).verdict,
  );
  expect(verdict).toBe("pass");
  const gone = await reportOf((ctx) => { stair(ctx); ctx.edit({ type: "delete_elements", ids: ["stair"], policy: "cascade" }); });
  expect(gone.not_checked).toBeUndefined();
});

it("names pre-existing obstacles when only the ducts have changed", async () => {
  let initial: ModelState | undefined;
  await reading((ctx) => {
    stair(ctx);
    cabinet(ctx);
    cabinet(ctx, "between", 5200);
    cabinet(ctx, "distant", 30000);
    cabinet(ctx, "upstairs", 8000, "L2");
  }, (ctx) => {
    initial = onWorking(ctx, "capture test model", (model) => model);
    return true;
  });
  if (!initial) throw new Error("Missing starting model");
  const reports = await reading((ctx) => {
    duct(ctx, "through-stair", 2000, 1150);
    duct(ctx, "through-cabinet", 8000, 450);
  }, (ctx) => ({
    touched: checks.clashReport(ctx, { scope: "touched", types: ["hard"] }),
    involving: checks.clashReport(ctx, { ids: ["through-cabinet-s1"], involving: true, types: ["hard"] }),
    other: checks.clashReport(ctx, { ids: ["missing"], types: ["hard"] }),
    disabled: checks.clashReport(ctx, { scope: "touched", skipRules: ["clash-hard"] }),
  }), initial);
  expect(pairs(reports.touched)).toEqual([]);
  expect(reports.touched.not_checked).toEqual([
    expect.objectContaining({ rule: "clash-hard", count: 2, elementIds: ["stair", "cabinet"] }),
  ]);
  expect(reports.involving.not_checked?.map((r) => r.elementIds)).toEqual([["cabinet"]]);
  expect(reports.other.not_checked).toBeUndefined();
  expect(reports.disabled.not_checked).toBeUndefined();
});
