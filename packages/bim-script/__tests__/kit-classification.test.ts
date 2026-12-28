/** @jest-environment node */
import { exampleFoldingLeaves } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { building, defineScript, runScript, sliceModel } from "../src";

it("reads a part type's codes and keeps only the instance override for each overridden list", async () => {
  const m = twoLevels("part-codes");
  m.ok({ type: "place_part", partId: "fp", typeId: "leaves", partType: exampleFoldingLeaves(), levelId: "L1", position: { x: 1000, y: 1000 }, mark: "FP", values: { fold_q: 0 } });
  m.ok({ type: "set_classification", elementIds: ["leaves"], system: "firm:cost_codes", code: "STANDARD" });
  m.ok({ type: "set_classification", elementIds: ["leaves"], system: "firm:spec", code: "DIV-8" });
  m.ok({ type: "set_classification", elementIds: ["fp"], system: "firm:cost_codes", code: "OPTION" });

  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.report("type", building.classification(ctx, "leaves"));
      ctx.report("part", building.classification(ctx, "fp"));
    },
  });
  const out = await runScript(script, { slice: sliceModel(m.head, script.manifest.reads), values: {}, scriptHash: "sha256:part-codes" });
  expect(out.report).toMatchObject([
    { value: { typeId: null, codes: [{ code: "STANDARD", from: "type" }, { code: "DIV-8", from: "type" }] } },
    { value: { typeId: "leaves", codes: [{ code: "OPTION", from: "instance" }, { code: "DIV-8", from: "type", status: "unknown_system" }] } },
  ]);
});
