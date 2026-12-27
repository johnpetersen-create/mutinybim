/**
 * @jest-environment node
 *
 * Idea 15 on Showcase sheet M-153: an enlarged plan whose keynote list reads
 * the same dictionary ID as M-101 but words M1 differently.
 * documents.checkKeynoteConsistency reports that one key, with both sheets.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { sheetKeynoteKeys, validateModel, type Sheet } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel, type KeynoteConsistencyReport } from "@permitzip/bim-script";
import {
  KEYNOTE_CHECK_KEY,
  KEYNOTE_CHECK_PLAN,
  KEYNOTE_CHECK_SHEET,
  KEYNOTE_STALE_M1,
  KEYNOTE_TABLE_ID,
} from "../src/seed/showcase-keynote-consistency";

describe("Showcase M-153: the same keynote with two instructions (idea 15)", () => {
  const m = createShowcaseDemoModel();

  it("M-153 prints M1 from an enlarged plan of the same diffuser", () => {
    expect(m.elements[KEYNOTE_CHECK_SHEET]).toMatchObject({ number: "M-153" });
    expect(m.elements["vp-m153-studio"]).toMatchObject({ kind: "viewport", sheetId: KEYNOTE_CHECK_SHEET, viewId: KEYNOTE_CHECK_PLAN });
    expect(sheetKeynoteKeys(m, m.elements[KEYNOTE_CHECK_SHEET] as Sheet)).toEqual([KEYNOTE_CHECK_KEY]);
    expect(sheetKeynoteKeys(m, m.elements["sheet-m101"] as Sheet)).toContain(KEYNOTE_CHECK_KEY);
    expect(validateModel(m).filter((i) => i.elementIds.some((id) => String(id).includes("m153")))).toEqual([]);
  });

  it("documents.checkKeynoteConsistency reports M1 on M-101 and M-153 with both texts", async () => {
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        ctx.report("Review", documents.checkKeynoteConsistency(ctx, { sheetIds: ["sheet-m101", KEYNOTE_CHECK_SHEET], tableId: KEYNOTE_TABLE_ID }));
      },
    });
    const result = await runScript(script, { slice: sliceModel(m, script.manifest.reads), values: {}, scriptHash: "m153-keynotes" });
    if (result.kind !== "edits") throw new Error("Expected a read-only report");
    const out = result.report?.[0]?.value as KeynoteConsistencyReport;
    expect(out.keysCompared).toBe(1);
    expect(out.disagreements).toHaveLength(1);
    expect(out.disagreements[0]?.key).toBe(KEYNOTE_CHECK_KEY);
    const bySheet = Object.fromEntries(out.disagreements[0]!.occurrences.map((o) => [o.sheetNumber, o]));
    expect(bySheet["M-153"]).toMatchObject({ blockId: "keynotes-m153", text: KEYNOTE_STALE_M1 });
    expect(bySheet["M-101"]).toMatchObject({ blockId: "keynotes-m101", text: expect.stringContaining("scheduled CFM") });
    expect(out.notChecked).toEqual([]);
  });
});
