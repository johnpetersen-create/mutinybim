// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checks, defineScript, routes, runScript, sliceModel, units, type ClashCheckSpec, type ClashReport, type ScriptContext } from "../src";

const { mm } = units;
const xy = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const level = (id: string, name: string, elevationMm: number) => ({ id, kind: "level", name, elevationMm, authoredRev: {}, version: 1 }) as unknown as BimElement;

/** Draw in a two-level model, then report what `read` gives for it. */
async function reading<T>(draw: (ctx: ScriptContext) => void, read: (ctx: ScriptContext) => T): Promise<T> {
  installFirstPartyAddOns();
  const model: ModelState = {
    modelId: "no-solid-near", revision: asRevision(1), connections: [], settings: DEFAULT_SETTINGS,
    elements: { L1: level("L1", "Level 1", 0), L2: level("L2", "Level 2", 3000), L3: level("L3", "Level 3", 6000) },
  };
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { draw(ctx); ctx.report("read", read(ctx)); } });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "no-solid" });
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

/** One stair climbing from Level 1 past Level 2 to Level 3. */
const tall = (ctx: ScriptContext) => building.stair(ctx, { id: "tall", level: "L1", topLevel: "L3", risers: 36, width: mm(1200), from: xy(0, 0), to: xy(35 * 280, 0) });
const upstairsDuct = (ctx: ScriptContext) => routes.along(ctx, {
  id: "up", level: "L2", domain: "duct", size: routes.round(mm(200)), height: mm(1100),
  system: { id: "sa", kind: "supply_air", name: "Supply" }, points: [xy(6900, -3000), xy(6900, 3000)],
});
const named = async (draw: (ctx: ScriptContext) => void, spec: ClashCheckSpec) => (await reportOf(draw, { types: ["hard"], ...spec })).not_checked?.map((r) => r.elementIds);

it("a check of one duct names the stair and the cabinet it runs through", async () => {
  const draw = (ctx: ScriptContext) => { stair(ctx); cabinet(ctx); duct(ctx, "in-stair", 2000, 1150); duct(ctx, "in-cabinet", 8000, 450); };
  expect(await named(draw, { ids: ["in-stair-s1"] })).toEqual([["stair"]]);
  expect(await named(draw, { ids: ["in-cabinet-s1"] })).toEqual([["cabinet"]]);
  expect(await named(draw, { ids: ["in-stair-s1", "in-cabinet-s1"] })).toEqual([["stair", "cabinet"]]);
});

it("a check of Level 2 names the stair from Level 1 that a Level 2 duct runs through", async () => {
  expect(await named((ctx) => { tall(ctx); upstairsDuct(ctx); }, { level: "Level 2" })).toEqual([["tall"]]);
  expect(await named(tall, { level: "Level 2" })).toBeUndefined();
});

it("a check of one duct's own clashes leaves out a stair the duct only passes under", async () => {
  const draw = (x: number) => (ctx: ScriptContext) => { stair(ctx); duct(ctx, "new", x, 1150); };
  expect(await named(draw(2000), { ids: ["new-s1"], involving: true })).toEqual([["stair"]]);
  expect(await named(draw(4500), { ids: ["new-s1"], involving: true })).toBeUndefined();
});
