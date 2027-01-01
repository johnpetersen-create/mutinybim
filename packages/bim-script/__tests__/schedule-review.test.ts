/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "../src";

it("refuses malformed schedule review options before a partial read can look complete", async () => {
  const empty: ModelState = { modelId: "schedule-review-options", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      expect(() => documents.reviewSchedules(ctx, { schedule: [] })).toThrow(/schedule must/);
      expect(() => documents.reviewSchedules(ctx, { schedule: " " })).toThrow(/schedule must/);
      expect(() => documents.reviewSchedules(ctx, { schedule: "No such schedule" })).toThrow(/No such schedule/);
      expect(() => documents.reviewSchedules(ctx, { sheets: [""] })).toThrow(/sheets must/);
      expect(() => documents.reviewSchedules(ctx, { maxFindings: NaN })).toThrow(/maxFindings must/);
      expect(() => documents.reviewSchedules(ctx, { schedules: ["Doors"] } as never)).toThrow(/schedules/);
      expect(documents.reviewSchedules(ctx)).toMatchObject({ schedules: [], findings: [], totalFindings: 0 });
      ctx.report("checked", true);
    },
  });
  const result = await runScript(script, { slice: sliceModel(empty, script.manifest.reads), values: {}, scriptHash: "sha256:schedule-review" });
  if (result.kind === "edits") expect(result.batches).toHaveLength(0);
  expect(result.report).toEqual([{ label: "checked", value: true }]);
});
