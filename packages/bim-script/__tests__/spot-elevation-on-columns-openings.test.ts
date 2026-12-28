/** @jest-environment node */
/** `documents.spotElevation` reads a column's base and an opening's sill, and the label on the plan prints the same: it used to print their middle. */
import { DEFAULT_SETTINGS, dimensionLabels, dimensionValues, executeCommand, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, runScript, sliceModel, units } from "../src";

const EMPTY: ModelState = { modelId: "spot-columns", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const at = (x: number, y = 0) => ({ x: units.ft(x), y: units.ft(y) });

async function run(section: boolean, raised = false) {
  const script = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
    const level = building.level(ctx, { name: "Level 2", elevation: raised ? units.mm(3000) : units.ft(14) });
    const walls = building.walls(ctx, { level, height: units.ft(9), ...(raised ? { base: { offset: units.mm(200) } } : {}), points: [at(0), at(20)] });
    const wall = walls.element(1);
    const door = building.door(ctx, { wall, along: units.ft(5), width: units.ft(3), height: units.ft(7) });
    const window = building.window(ctx, { wall, along: units.ft(14), width: units.ft(3), height: units.ft(4), sill: raised ? units.mm(900) : units.ft(3) });
    const column = building.column(ctx, { level, at: at(10, 10), width: units.ft(1), depth: units.ft(1), height: units.ft(9) });
    const view = section
      ? documents.sectionView(ctx, { name: "Section", from: at(10, -10), to: at(10, 20), depth: units.ft(10), scale: 48 })
      : documents.planView(ctx, { name: "Level 2 plan", level, scale: 48 });
    for (const [id, elementId] of Object.entries({ door, window, column })) ctx.report(id, documents.spotElevation(ctx, { elementId, label: { id: `spot-${id}`, view, head: at(12, 4) } }));
  } });
  const out = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: `spot-columns-${section}` });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out).slice(0, 600));
  const model = out.batches.reduce<ModelState>((m, batch) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, batch as Command));
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  }, EMPTY);
  return { out, model };
}

it("reports a column's base, a door's threshold and a window's sill, and the plan prints the same", async () => {
  const { out, model } = await run(false);
  expect(out.report).toEqual([["door", 14], ["window", 17], ["column", 14]].map(([label, feet]) => ({ label, value: { kind: "length", value: expect.closeTo(Number(feet) * 0.3048, 6) } })));
  const prints = (id: string) => dimensionLabels(model, model.elements[(model.elements[id] as DrawingItem).ownerId] as ViewElement, model.elements[id] as DrawingItem)[0];
  expect(["spot-door", "spot-window", "spot-column"].map(prints)).toEqual([`EL. +14'-0"`, `EL. +17'-0"`, `EL. +14'-0"`]);
});

it("won't label one in a section, where the label prints its middle", async () => {
  await expect(run(true)).rejects.toThrow(/not in a section or elevation/);
});

it("requires the host of a saved window and includes its raised wall base in the sill height", async () => {
  const { model } = await run(false, true);
  const window = Object.values(model.elements).find((el) => el.kind === "opening" && el.openingType === "window");
  if (window?.kind !== "opening") throw new Error("Expected a saved window.");
  const item = model.elements["spot-window"] as DrawingItem;
  expect(dimensionValues(model, model.elements[item.ownerId] as ViewElement, item)).toEqual([4100]);
  const read = (ids: string[]) => {
    const script = defineScript({ kind: "report", reads: { ids, levels: true }, parameters: {}, run(ctx) {
      ctx.report("Sill", documents.spotElevation(ctx, { elementId: window.id }));
    } });
    return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "stored-window" });
  };
  await expect(read([window.id])).rejects.toThrow(/host wall/);
  expect((await read([window.id, window.hostId])).report).toEqual([{ label: "Sill", value: { kind: "length", value: expect.closeTo(4.1, 6) } }]);
});
