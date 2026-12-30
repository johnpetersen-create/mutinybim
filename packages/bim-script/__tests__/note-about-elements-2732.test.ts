/**
 * @jest-environment node
 */
import {
  DEFAULT_SETTINGS,
  NOTE_ABOUT_ELEMENTS_FEATURE,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type DrawingItem,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { evaluateClashReport, runScript, searchReference, sliceAsModel, sliceModel } from "../src";
import noteAboutExample from "../examples/note-about-elements";

const FEATURES = Object.values(PROTOCOL_FEATURES);

function emptyModel(): ModelState {
  return { modelId: "note-about-script", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

describe("drafting.note & drafting.editNote about (#2732)", () => {
  it("runs the note-about-elements example end-to-end and discovers drafting.note", async () => {
    expect(FEATURES).toContain(NOTE_ABOUT_ELEMENTS_FEATURE);
    const model = emptyModel();
    const slice = sliceModel(model, noteAboutExample.manifest.reads, [], FEATURES);
    const out = await runScript(noteAboutExample, { slice, values: {}, scriptHash: "note-about-2732" });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;

    const featureSet = new Set<string>(FEATURES);
    let state = model;
    for (const batch of out.batches) {
      const res = withUpgradePolicy((f) => featureSet.has(f), () => executeCommand(state, batch as Command));
      expect(res.ok).toBe(true);
      if (res.ok) state = res.model;
    }

    const report = out.report?.find((r) => r.label === "Text note about elements");
    expect(report).toBeDefined();
    const data = report?.value as {
      noteId: string;
      receptacles: string[];
      warningsBeforeDelete: number;
      warningsAfterDelete: string[];
      warningsAfterFix: number;
    };
    expect(data.warningsBeforeDelete).toBe(0);
    expect(data.warningsAfterDelete).toHaveLength(1);
    expect(data.warningsAfterFix).toBe(0);

    const note = state.elements[data.noteId] as DrawingItem;
    expect(note.aboutElementIds).toEqual([data.receptacles[0], data.receptacles[2]]);

    const onlyRules = ["note-about-missing-element"];
    const docs = sliceModel(state, { kinds: ["view", "drawing_item"] });
    const target = data.receptacles[0]!;
    expect(docs.elements[data.noteId]).toBeDefined();
    expect(docs.elements[target]).toBeUndefined();
    const partial = evaluateClashReport(sliceAsModel(docs), { onlyRules }, [], docs);
    expect(partial.total).toBe(0);
    expect(partial.warning).toMatch(/omitted elements/);

    // Only the receptacle changed. Its note and owner are untouched.
    const deleted = withUpgradePolicy(() => true, () => executeCommand(state, { type: "delete_elements", ids: [target], policy: "refuse" }));
    if (!deleted.ok) throw new Error(deleted.error.message);
    const touched = evaluateClashReport(deleted.model, { onlyRules, scope: "touched" }, [target], state);
    expect(touched.total).toBe(1);
    expect(touched.findings).toMatchObject([{ elementIds: expect.arrayContaining([data.noteId]) }]);

    // Discovery check: searching natural queries finds drafting.note / note-about-elements.
    const hits = searchReference("note about elements");
    expect(hits.some((h) => h.name === "drafting.note" || h.name === "note-about-elements")).toBe(true);
  });
});
