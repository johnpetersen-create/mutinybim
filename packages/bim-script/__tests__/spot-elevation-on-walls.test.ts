/** @jest-environment node */
/** `documents.spotElevation` reads a wall's base and draws a label that prints it: an upper floor's wall used to print 0'-0". */
import { DEFAULT_SETTINGS, dimensionLabels, executeCommand, withUpgradePolicy, type Command, type DrawingItem, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, runScript, sliceModel, units } from "../src";

const EMPTY: ModelState = { modelId: "spot-walls", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const at = (x: number, y = 0) => ({ x: units.ft(x), y: units.ft(y) });

async function run(section: boolean) {
  const script = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
    const level = building.level(ctx, { name: "Level 2", elevation: units.ft(14) });
    const walls = building.walls(ctx, { level, height: units.ft(9), points: [at(0), at(20)] });
    const view = section
      ? documents.sectionView(ctx, { name: "Section", from: at(10, -10), to: at(10, 10), depth: units.ft(10), scale: 48 })
      : documents.planView(ctx, { name: "Level 2 plan", level, scale: 48 });
    ctx.report("Base", documents.spotElevation(ctx, { elementId: walls.element(1), label: { id: "spot", view, head: at(12, 4) } }));
  } });
  const out = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: `spot-walls-${section}` });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out).slice(0, 600));
  const model = out.batches.reduce<ModelState>((m, batch) => {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, batch as Command));
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  }, EMPTY);
  return { out, model };
}

it("reports the base of a wall on an upper floor, and the label on the plan prints the same", async () => {
  const { out, model } = await run(false);
  expect(out.report).toEqual([{ label: "Base", value: { kind: "length", value: expect.closeTo(4.2672, 6) } }]);
  const spot = model.elements.spot as DrawingItem;
  expect(dimensionLabels(model, model.elements[spot.ownerId] as ViewElement, spot)).toEqual([`EL. +14'-0"`]);
});

it("won't label a wall in a section, where the label would print another height", async () => {
  await expect(run(true)).rejects.toThrow(/not in a section or elevation/);
});
