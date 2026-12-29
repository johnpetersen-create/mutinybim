/**
 * @jest-environment node
 *
 * Showcase sheet G-034 (#2335): the exercise for the hosted Files page note
 * that says which sheets of an issued set were issued again later. The history
 * itself is host data, so the sheet prints what the Files page matches on, the
 * sheet number, plus the revision table, both drawn from the model each time:
 * an edit changes the print and undo restores it exactly.
 */
import { drawingCaps, buildSheetSceneFor, planCommit, sceneToSvg, sheetProof, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { ISSUED_AGAIN_NUMBER, ISSUED_AGAIN_SHEET } from "../src/seed/showcase-issued-again";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-issued-again");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, ISSUED_AGAIN_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const actor = { id: "g034-test", name: "Issued again test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `g034-${command.type}-${history.length}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

describe("Showcase G-034: issued again exercise", () => {
  it("is one sheet with the exercise note and its first revision", () => {
    const sheets = Object.values(model.elements).filter((el) => el.kind === "sheet" && !el.deleted && el.number === ISSUED_AGAIN_NUMBER);
    expect(sheets.map((s) => s.id)).toEqual([ISSUED_AGAIN_SHEET]);
    const svg = print(model);
    expect(svg).toContain("ISSUED AGAIN LATER");
    expect(svg).toContain(drawingCaps("issued-again-exercise"));
    expect(svg).toContain("ISSUED FOR COORDINATION");
    expect(svg).not.toContain("REISSUED FOR COORDINATION");
    expect(sheetProof(model, ISSUED_AGAIN_SHEET, { projectName: "Showcase" }).findings.filter((f) => f.kind === "collision")).toEqual([]);
  });

  it("prints the revision table live: adding the reissue row changes the print and undo restores it exactly", () => {
    const before = print(model);
    const { model: edited, changeset } = commit(model, {
      type: "set_sheet_properties", sheetId: ISSUED_AGAIN_SHEET,
      revisionPatch: { upsert: [{ number: "2", date: "2026-11-30", description: "Reissued for coordination" }] },
    });
    const after = print(edited);
    expect(after).not.toBe(before);
    expect(after).toContain("REISSUED FOR COORDINATION");
    expect(after).toContain(">ISSUED FOR COORDINATION<");
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });

  it("prints the sheet number the Files page matches on: renumbering reprints it and undo restores it", () => {
    const before = print(model);
    const { model: edited, changeset } = commit(model, { type: "set_sheet_properties", sheetId: ISSUED_AGAIN_SHEET, number: "G-034A" });
    const after = print(edited);
    expect(after).toContain("G-034A");
    expect(after).not.toBe(before);
    const { model: restored } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });
});
