/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { FEATURE_LINE_EXCHANGE_SHEET } from "@permitzip/bim-pack-civil";
import { serverProtocol } from "@permitzip/bim-sync";
import { civil, defineScript, documents, runScript, sliceModel, units } from "../src";

it("retains ordered grading selections across the 400-character option boundary and refuses incomplete filters", async () => {
  const model: ModelState = { modelId: "grading", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const ids = Array.from({ length: 11 }, (_, i) => String(i).padStart(36, "0"));
  const script = defineScript({ kind: "layout", reads: { kinds: ["sheet"] }, parameters: {}, run(ctx) {
    const sheet = documents.sheet(ctx, { number: "C-112", name: "Grading", discipline: "civil" });
    civil.placeFeatureLineExchange(ctx, sheet, { x: units.mm(10), y: units.mm(15) }, { featureLineIds: ids });
  } });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), values: {}, scriptHash: "grading" });
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  const added = output.batches.flatMap((batch) => batch.commands).find((c) => c.type === "add_field_block");
  if (added?.type !== "add_field_block" || !added.block.calc?.options) throw new Error("Missing grading block options");
  const options = added.block.calc.options;
  expect(Object.keys(options)).toHaveLength(2);
  expect(FEATURE_LINE_EXCHANGE_SHEET.build(model, { options })).toMatchObject({ reads: ids });
  expect(FEATURE_LINE_EXCHANGE_SHEET.build(model, { options: { featureLineIds0: options.featureLineIds0 } })).toHaveProperty("refused");
  expect(FEATURE_LINE_EXCHANGE_SHEET.build(model, { options: { featureLineIds: "swale,ditch" } })).toMatchObject({ reads: ["swale", "ditch"] });
});
