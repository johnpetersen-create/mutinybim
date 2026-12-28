/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { defineScript, runScript, sliceModel, thermal } from "../src";

it("names the supported read key for a meter outside a partial comparison", async () => {
  const model = twoLevels().head;
  const script = defineScript({
    kind: "layout", reads: { ids: ["L1"] }, parameters: {},
    run(ctx) {
      thermal.compareMeasured(ctx, {
        predicted: {
          run: "synthetic", weatherFile: "example.epw", weatherYear: 2026,
          fuels: [{ fuel: "electricity", unit: "kWh", months: Array.from({ length: 12 }, () => 100) }],
        },
        measured: [{ meter: { element: "em-1" }, fuel: "electricity", unit: "kWh", source: "bill", months: { "2026-01": 100 } }],
      });
    },
  });
  await expect(runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "meter" }))
    .rejects.toThrow(/em-1.*reads\.ids/);
});
