/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "../src";

it("refuses malformed references and limits before a partial tag audit can look complete", async () => {
  const empty: ModelState = { modelId: "tag-audit-options", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const schedule = "Doors";
      expect(() => documents.tagAudit(ctx, { schedule: [schedule, " "] })).toThrow(/needs schedule/);
      expect(() => documents.tagAudit(ctx, { schedule, sheets: [""] })).toThrow(/sheets must/);
      expect(() => documents.tagAudit(ctx, { schedule, maxRows: NaN })).toThrow(/maxRows must/);
      ctx.report("checked", true);
    },
  });
  const result = await runScript(script, { slice: sliceModel(empty, script.manifest.reads), values: {}, scriptHash: "sha256:tag-audit" });
  if (result.kind === "edits") expect(result.batches).toHaveLength(0);
  expect(result.report).toEqual([{ label: "checked", value: true }]);
});
