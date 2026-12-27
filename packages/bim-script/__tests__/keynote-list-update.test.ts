/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, runScript, sliceModel, units } from "../src";
import { onWorking } from "../src/working";

async function preview(remove: string) {
  const model: ModelState = { modelId: "keynote-list", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      ctx.label("Edit keynote scope and rows");
      const sheet = documents.sheet(ctx, { number: "A-101", name: "Plan" });
      const rows = [{ key: "A", text: "Retain" }, { key: "B", text: "Remove" }];
      const id = documents.keynoteList(ctx, sheet, { x: units.mm(20), y: units.mm(30) }, { keyScope: "visible", keynotes: rows });
      const edit = () => documents.updateKeynoteList(ctx, id, { keyScope: "all_defined", removeKeynotes: [remove] });
      if (remove === "missing") expect(edit).toThrow('No keynote "missing"');
      else edit();
      const item = onWorking(ctx, "read keynote list", (working) => working.elements[id]);
      expect(item).toMatchObject({
        block: { table: { keyScope: remove === "missing" ? "visible" : "all_defined", table: { keynotes: remove === "missing" ? rows : rows.slice(0, 1) } } },
      });
    },
  });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "sha256:keynote-scope" });
}

it("keeps the original scope and earlier edits when a script catches a refused removal", async () => {
  await expect(preview("missing")).resolves.toMatchObject({ kind: "edits", steps: 2 });
});

it("stages the new scope and the removal together for an existing key", async () => {
  await expect(preview("B")).resolves.toMatchObject({ kind: "edits", steps: 4 });
});
