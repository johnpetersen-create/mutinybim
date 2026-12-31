// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Sills given from the wall's level by a script (#411): placed, read and set,
 * on a wall whose base is 600 mm below its level, in both unit systems.
 */
import { DEFAULT_SETTINGS, buildSheetSceneFor, executeCommand, openingBottomOffsetMm, openingSillMm, sceneToSvg, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { renderSheetPdf } from "@permitzip/bim-sheets";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();
const { mm } = units;

async function run(body: (ctx: ScriptContext) => void, model: ModelState = { modelId: "sill-411", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }): Promise<ModelState> {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { body(ctx); ctx.report("done", true); } });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "sill-411" });
  if (out.kind !== "edits") return model;
  return withUpgradePolicy(() => true, () => out.batches.flatMap((b) => b.commands).reduce((m, command) => {
    const r = executeCommand(m, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.model;
  }, model));
}
const lowWall = (ctx: ScriptContext) => building.wall(ctx, {
  id: "low", level: building.level(ctx, { name: "Level 1", elevation: mm(0) }), from: { x: mm(0), y: mm(0) }, to: { x: mm(8000), y: mm(0) },
  thickness: mm(200), height: mm(3600), base: { offset: mm(-600) },
});
const size = { width: mm(900), height: mm(1200) };
const bottom = (m: ModelState, id: string) => {
  const o = m.elements[id];
  if (o?.kind !== "opening") throw new Error(`no opening ${id}`);
  return [openingSillMm(o, m.elements), openingBottomOffsetMm(o, m.elements)];
};

it("places every kind of opening from the level, and keeps the wall's base as the default", async () => {
  const m = await run((ctx) => {
    const wall = lowWall(ctx);
    building.window(ctx, { wall, ...size, id: "from-level", along: mm(1500), sill: mm(900), sillFrom: "level" });
    building.window(ctx, { wall, ...size, id: "from-base", along: mm(3000), sill: mm(900) });
    building.window(ctx, { wall, ...size, id: "said-base", along: mm(4500), sill: mm(900), sillFrom: "wall_base" });
    building.wallOpening(ctx, { wall, ...size, id: "hole", along: mm(6000), sill: mm(0), sillFrom: "level" });
    building.door(ctx, { wall, ...size, id: "door", along: mm(7300), sill: mm(0), sillFrom: "level" });
    building.opening(ctx, { wall, width: mm(300), height: mm(1200), id: "cased", along: mm(400), sill: mm(0), sillFrom: "level" });
    expect(building.openingSill(ctx, "from-level")).toBe(1500);
    expect(building.openingSill(ctx, "from-level", "level")).toBe(900);
    expect(building.openingSill(ctx, "from-base", "level")).toBe(300);
  });
  expect(bottom(m, "from-level")).toEqual([1500, 900]);
  expect(bottom(m, "from-base")).toEqual([900, 300]);
  expect(bottom(m, "said-base")).toEqual([900, 300]);
  for (const id of ["hole", "door", "cased"]) expect([id, ...bottom(m, id)]).toEqual([id, 600, 0]);
});

it("sets and refuses a sill from the level, in feet too", async () => {
  const placed = await run((ctx) => { building.window(ctx, { wall: lowWall(ctx), ...size, id: "w1", along: mm(1500), sill: mm(900) }); });
  const set = await run((ctx) => { building.setOpeningSill(ctx, "w1", units.ft(3), "level"); }, placed);
  expect(bottom(set, "w1")[1]).toBeCloseTo(914.4, 2);
  const base = await run((ctx) => { building.setOpeningSill(ctx, "w1", mm(1000)); }, placed);
  expect(bottom(base, "w1")).toEqual([1000, 400]);
  await expect(run((ctx) => { building.setOpeningSill(ctx, "w1", mm(-700), "level"); }, placed)).rejects.toThrow(/below its level, but wall .*low.* starts/);
  await expect(run((ctx) => { building.setOpeningSill(ctx, "w1", mm(1900), "level"); }, placed)).rejects.toThrow(/head would be/);
  await expect(run((ctx) => { building.window(ctx, { wall: "low", ...size, along: mm(4000), sillFrom: "level" }); }, placed)).rejects.toThrow(/give both/);
  await expect(run((ctx) => { building.setOpeningSill(ctx, "w1", mm(900), "floor" as never); }, placed)).rejects.toThrow(/"wall_base" or "level"/);
});

it("prints the same as one given from the base, in SVG and PDF", async () => {
  const drawn = (sill: number, sillFrom?: "level") => run((ctx) => {
    const wall = lowWall(ctx);
    building.window(ctx, { wall, ...size, id: "w1", along: mm(4000), sill: mm(sill), ...(sillFrom ? { sillFrom } : {}) });
    const view = documents.elevationView(ctx, { name: "South", from: { x: mm(-500), y: mm(-1500) }, to: { x: mm(8500), y: mm(-1500) }, depth: mm(3000), scale: 50 } as never);
    const sheet = documents.sheet(ctx, { number: "A-201", name: "ELEVATION" });
    documents.place(ctx, sheet, view, { x: mm(200), y: mm(150) });
  });
  const [level, wallBase] = [await drawn(900, "level"), await drawn(1500)];
  const sheetId = (m: ModelState) => Object.values(m.elements).find((e) => e.kind === "sheet")?.id ?? "";
  const scene = (m: ModelState) => buildSheetSceneFor(m, sheetId(m), { projectName: "Test" });
  expect(sceneToSvg(scene(level))).toBe(sceneToSvg(scene(wallBase)));
  const pdf = async (m: ModelState) => (await renderSheetPdf(scene(m), { title: "A-201", modelRevision: 1, snapshotSha256: "0".repeat(64), renderer: "test" })).bytes.length;
  expect(await pdf(level)).toBe(await pdf(wallBase));
});
