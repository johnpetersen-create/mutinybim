/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, parts, runScript, searchReference, sliceModel, units } from "../src";
import example from "../examples/perpendicular-tag";

async function cabinetExample() {
  installFirstPartyAddOns();
  let model: ModelState = { modelId: "cabinet", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const slice = sliceModel(model, example.manifest.reads, [], Object.values(PROTOCOL_FEATURES));
  const out = await runScript(example, { slice, values: {}, scriptHash: "sha256:perpendicular-tag" });
  if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
  withUpgradePolicy(() => true, () => {
    for (const batch of out.batches) {
      const result = executeCommand(model, batch);
      if (!result.ok) throw new Error(result.error.message);
      model = result.model;
    }
  });
  return model;
}

it("moves the existing cabinet tag onto the face normal without creating a guide or second tag", async () => {
  const model = await cabinetExample();
  const items = Object.values(model.elements).filter(e => e.kind === "drawing_item");
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ shape: "tag", points: [{ x: 3000, y: 1000 }], tag: { template: "mark", leader: true } });
  expect(items[0]?.tag?.elbow).toBeUndefined();
});

it("refuses a perpendicular move on a text-only symbol", async () => {
  const model = await cabinetExample();
  const tag = Object.values(model.elements).find(e => e.kind === "drawing_item");
  if (!tag?.tag) throw new Error("Missing cabinet tag");
  const cabinetId = tag.tag.elementId;
  const script = defineScript({
    kind: "layout",
    reads: { kinds: ["part", "part_type", "view", "drawing_item"], levels: true },
    parameters: {},
    run(ctx) {
      parts.setPlanSymbol(ctx, cabinetId, [{ kind: "text", at: [0, 0], text: "X", heightMm: 2, units: "paper" }]);
      documents.moveTag(ctx, tag.id, { x: units.mm(3000), y: units.mm(1006) }, { perpendicular: true });
    },
  });
  const slice = sliceModel(model, script.manifest.reads, [], Object.values(PROTOCOL_FEATURES));
  await expect(runScript(script, { slice, values: {}, scriptHash: "sha256:text-only" })).rejects.toThrow(/rectangular part/);
});

it.each(["tag at right angles", "perpendicular tag", "straight leader", "square leader", "move tag"])("reference finds documents.moveTag for %s", (query) => {
  installFirstPartyAddOns();
  expect(searchReference(query, 3).map(hit => hit.name)).toContain("documents.moveTag");
});
