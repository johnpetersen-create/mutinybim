/** @jest-environment node */
import { asElementId, asRevision, DEFAULT_SETTINGS, storybookIndex, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { runScript, sliceModel } from "../src";
import example from "../examples/shared-only-draft";

test("a shared draft can reach every decision without expanding a page or revealing private notes", async () => {
  const elements: Record<string, BimElement> = {};
  for (let n = 27; n > 0; n--) {
    const id = asElementId("record-" + String(n).padStart(2, "0"));
    elements[id] = { id, kind: "determination", version: 1, authoredRev: {}, determination: {
      subject: { kind: "model" }, key: id, status: "recorded", confidence: "high", value: n, title: id,
      inputs: [], reasoning: "Example", decidedBy: "Reviewer", publicNote: "Public " + n, privateNote: "Withheld " + n,
    } };
  }
  const model: ModelState = { modelId: "draft", revision: asRevision(1), settings: DEFAULT_SETTINGS, connections: [], elements };
  expect(storybookIndex(model, { limit: 100 })).toMatchObject({ total: 27, returned: 25, more: 2 });
  expect(storybookIndex(model, { key: "record-2", offset: 7 }).entries.map(e => e.id)).toEqual(["record-27"]);
  const slice = sliceModel(model, example.manifest.reads, [], [], {}, { includePrivateNotes: true });
  async function page(start: number) {
    const { report } = await runScript(example, { slice, values: { start }, scriptHash: "draft-pages" });
    expect(JSON.stringify(report)).not.toContain("Withheld");
    return Object.fromEntries((report ?? []).map(r => [r.label, r.value]));
  }
  const first = await page(0);
  expect(first["Draft page"]).toEqual({ start: 0, total: 27, returned: 25, next: 25 });
  const second = await page(25);
  expect(second["Draft page"]).toEqual({ start: 25, total: 27, returned: 2, next: null });
  expect(second["Draft for an outside reader"]).toEqual(["record-26. Public 26", "record-27. Public 27"]);
  expect(second["Private notes this draft could not see"]).toBe(27);
  expect((await page(27))["Draft for an outside reader"]).toEqual(["No more decisions on this page."]);
});
