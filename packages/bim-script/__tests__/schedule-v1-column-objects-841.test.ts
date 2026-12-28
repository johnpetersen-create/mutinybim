/** @jest-environment node */
import { DEFAULT_SETTINGS, SCHEDULES_COLUMN_ALIGN_FEATURE, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { defineScript, documents, runScript, sliceModel } from "../src";

installFirstPartyAddOns();

function emptyModel(): ModelState {
  return { modelId: "sched-841", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

describe("documents.schedule category form column validation (#841)", () => {
  it("accepts { field, heading } objects in category-form columns without throwing name.includes", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["view", "part", "part_type"] },
      parameters: {},
      run(ctx) {
        // Simulates a caller passing v2-style column objects into the v1 category form.
        const cols = [{ field: "mark", heading: "Mark" }, { field: "type_name", heading: "Type" }] as unknown as readonly string[];
        documents.schedule(ctx, { name: "Lighting fixtures", category: "lighting_fixture", columns: cols });
      },
    });
    const out = await runScript(script, { slice: sliceModel(emptyModel(), script.manifest.reads), values: {}, scriptHash: "sched-841-ok" });
    expect(out.kind).toBe("edits");
  });

  it("keeps a column's heading and alignment", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["view", "sheet"] },
      parameters: {},
      run(ctx) {
        documents.schedule(ctx, { name: "Sheets", category: "sheet_list", columns: ["number", { field: "name", heading: "TITLE", align: "left" }] });
      },
    });
    const out = await runScript(script, { slice: sliceModel(emptyModel(), script.manifest.reads, [], [SCHEDULES_COLUMN_ALIGN_FEATURE]), values: {}, scriptHash: "sched-841-align" });
    expect(JSON.stringify(out)).toContain('{"id":"name","heading":"TITLE","align":"left","kind":"field","path":"name"}');
  });

  it("throws an actionable ScriptRunError instead of TypeError when a column entry has no field string", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["view"] },
      parameters: {},
      run(ctx) {
        const cols = [{ heading: "Oops" }] as unknown as readonly string[];
        documents.schedule(ctx, { name: "Bad", category: "lighting_fixture", columns: cols });
      },
    });
    await expect(
      runScript(script, { slice: sliceModel(emptyModel(), script.manifest.reads), values: {}, scriptHash: "sched-841-bad" }),
    ).rejects.toThrow(/documents\.schedule \(category form\): columns\[0\] must be a field-name string/);
  });
});
