/** @jest-environment node */
import { serverProtocol } from "@permitzip/bim-sync";
import { modelWith, wall } from "../../bim-kernel/__tests__/a13b-fixtures";
import { building, defineScript, runScript, sliceModel, units } from "../src";

const FEATURES = serverProtocol().features;
const FIELD = "architecture.acoustic_rating";
const model = modelWith([wall("w", { x: 0, y: 0 }, { x: 5000, y: 0 })]);
const ids = ["w", "L1"];

it.each(["partial", "area"])("refuses %s slices even if all loaded records are present", async (scope) => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.report("field", building.bulkParameterReview(ctx, { ids, field: FIELD, value: "STC 45" }));
    },
  });
  const base = sliceModel(model, script.manifest.reads, [], FEATURES);
  const slice = scope === "area" ? { ...base, areaOnly: true as const } : { ...base, complete: undefined };
  const result = await runScript(script, { slice, values: {}, scriptHash: "bulk-field" });
  expect(result).toMatchObject({ steps: 0, report: [{ value: { ok: false, message: expect.stringMatching(/all model|whole model/) } }] });
});

it("reads current edits, stages nothing during review, and its command changes only that field", async () => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.edit({ type: "set_element_values", elementIds: ["w"], values: { "architecture.is_external": true } });
      const review = building.bulkParameterReview(ctx, { ids, field: FIELD, value: "STC 45" });
      ctx.report("field", review);
      if (review.ok && review.command) ctx.edit(review.command);
      ctx.report("again", building.bulkParameterReview(ctx, { ids, field: FIELD, value: "STC 45" }));
      ctx.report("quantity", building.bulkParameterReview(ctx, { ids: ["w"], field: "architecture.total_thickness", value: units.mm(150) }));
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "bulk-field" });
  expect(result).toMatchObject({ steps: 2, report: [
    { value: { ok: true, eligible: 1, incompatible: 1, command: { type: "set_element_values", elementIds: ["w"], values: { [FIELD]: "STC 45" } } } },
    { value: { ok: true, unchanged: 1, incompatible: 1, command: null } },
    { value: { ok: true, eligible: 1, command: { values: { "architecture.total_thickness": 150 } } } },
  ] });
});
