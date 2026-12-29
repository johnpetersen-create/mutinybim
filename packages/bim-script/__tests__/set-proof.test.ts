/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "../src";

it("refuses malformed set proof and index check options before a partial read can look complete", async () => {
  const empty: ModelState = { modelId: "set-proof-options", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      expect(() => documents.proofSet(ctx, { sheets: [" "] })).toThrow(/sheets must/);
      expect(() => documents.proofSet(ctx, { maxFindings: NaN })).toThrow(/maxFindings must/);
      expect(() => documents.indexCheck(ctx, { entries: [{ number: "" }] })).toThrow(/entries must/);
      expect(() => documents.indexCheck(ctx, { entries: [{ number: "A-101" }], schedule: "Drawing Index" })).toThrow(/not both/);
      expect(() => documents.indexCheck(ctx, { schedule: [] })).toThrow(/schedule must/);
      // No sheet list is placed and no list was given: there is no index to read.
      expect(() => documents.indexCheck(ctx)).toThrow(/No sheet list schedule is placed/);
      expect(documents.proofSet(ctx)).toMatchObject({ sheets: [], findings: [], totalFindings: 0 });
      ctx.report("checked", true);
    },
  });
  const result = await runScript(script, { slice: sliceModel(empty, script.manifest.reads), values: {}, scriptHash: "sha256:set-proof" });
  if (result.kind === "edits") expect(result.batches).toHaveLength(0);
  expect(result.report).toEqual([{ label: "checked", value: true }]);
});
