/**
 * @jest-environment node
 *
 * Sheet G-995 (#2350): the construction stage of four E&SC elements of the
 * Showcase 4D plan. A live calculation block that stores only the element ids
 * and reads their stage and the stage's record each time the sheet draws or
 * prints: moving an element to another stage, or renaming its stage, changes
 * the print, and the undo prints the page again exactly.
 */
import { buildSheetSceneFor, planCommit, renderCalcBlock, sceneToSvg, sheetDependsOn, sheetProof, stageAtRowsInModel, withUpgradePolicy, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { STAGE_MEMBERSHIP_SHEET_ID, stageMembershipSheetOptions } from "@permitzip/bim-kernel/calc-sheets";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { STAGE_MEMBERSHIP_BLOCK, STAGE_MEMBERSHIP_IDS, STAGE_MEMBERSHIP_SHEET } from "../src/seed/showcase-stage-membership";

const model = createShowcaseDemoModel();

const page = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, STAGE_MEMBERSHIP_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ").replace(/&amp;/g, "&");

function block(m: ModelState): string {
  return withModelStatePacks(m, () => {
    const item = m.elements[STAGE_MEMBERSHIP_BLOCK];
    const spec = item?.kind === "drawing_item" ? item.block : undefined;
    if (!spec?.calc) throw new Error("G-995 has no stage block");
    const { text, unresolved } = renderCalcBlock(m, spec.calc, spec.subjectId);
    expect(unresolved).toEqual([]);
    return text;
  });
}

const actor = { id: "g995-test", name: "G-995 test", kind: "human" } as const;
function commit(head: ModelState, command: Command, history: readonly Changeset[] = []) {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: "g995-test-" + command.type, baseRevision: head.revision, actor, command,
  }, () => "2026-12-27T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
}

describe("Showcase G-995: construction stage of selected elements", () => {
  it("reads three staged elements and one with no stage from the Showcase 4D plan", () => {
    const { rows, notAssessed } = stageAtRowsInModel(model.elements, STAGE_MEMBERSHIP_IDS);
    expect(notAssessed).toEqual([]);
    expect(rows.map((r) => [r.id, r.state, r.state === "assigned" ? r.stageId : null])).toEqual([
      ["esc-lod-1", "assigned", "esc-stage-1"],
      ["esc-ce-1", "assigned", "esc-stage-1"],
      ["esc-ps-1", "assigned", "esc-stage-2"],
      ["fl-esc-sf-south", "unassigned", null],
    ]);
    const first = rows[0];
    expect(first?.state === "assigned" ? first.stage : null).toMatchObject({ order: 1, start: "2026-04-01", finish: "2026-06-15" });
  });

  it("stores only the element ids and prints the stages live", () => {
    expect(model.elements[STAGE_MEMBERSHIP_SHEET]).toMatchObject({ kind: "sheet", number: "G-995" });
    const item = model.elements[STAGE_MEMBERSHIP_BLOCK];
    if (item?.kind !== "drawing_item" || !item.block?.calc) throw new Error("missing the G-995 block");
    expect(item.block.calc).toEqual({ template: STAGE_MEMBERSHIP_SHEET_ID, options: stageMembershipSheetOptions(STAGE_MEMBERSHIP_IDS) });
    expect(JSON.stringify(item)).not.toContain("Initial Clearing");
    const text = block(model);
    expect(text).toContain("E&SC Stage 1 — Initial Clearing & Grading | 1 | 2026-04-01 to 2026-06-15");
    expect(text).toContain("E&SC Stage 2 — Utility & Final Stabilization | 2 | 2026-06-20 to 2026-09-30");
    expect(text).toContain("Limit of Disturbance (LOD) (esc-lod-1) | zone |");
    expect(text).toContain("CE-1 (esc-ce-1) | part |");
    expect(text).toContain("Silt Fence (SF) — South & East Perimeter (fl-esc-sf-south) | civil.feature line | No stage | — | —");
    expect(text).toContain("not a saved revision");
    const svg = page(model);
    expect(svg).toContain("CONSTRUCTION STAGE (LIVE FROM THE MODEL)");
    expect(svg.replace(/\u00a0/g, " ")).toContain("E&SC STAGE 1");
    expect(JSON.stringify(model.elements["note-g995-stage-membership"])).toContain("schedule.stageAt");
  });

  it("redraws when a named element or its stage changes, including a deleted one", () => {
    const reads = sheetDependsOn(model, STAGE_MEMBERSHIP_SHEET, { includeMarkups: false });
    for (const id of STAGE_MEMBERSHIP_IDS) expect(reads(id, model.elements[id])).toBe(true);
    expect(reads("esc-stage-1", model.elements["esc-stage-1"])).toBe(true);
    expect(reads("esc-ps-1", undefined)).toBe(true);
  });

  it("prints the new stage after an element moves stage, and the same page again after the undo", () => {
    const before = page(model);
    const { model: edited, changeset } = commit(model, { type: "set_construction_stage", elementIds: ["esc-lod-1"], stageId: "esc-stage-2" });
    const after = page(edited);
    expect(after).not.toBe(before);
    expect(block(edited)).not.toBe(block(model));
    const moved = stageAtRowsInModel(edited.elements, ["esc-lod-1"]).rows[0];
    expect(moved?.state === "assigned" ? moved.stageId : null).toBe("esc-stage-2");

    const { model: undone } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(page(undone)).toBe(before);
    expect(block(undone)).toBe(block(model));
  });

  it("prints the renamed stage after an edit to the stage record, and the same page after the undo", () => {
    const before = page(model);
    const { model: edited, changeset } = commit(model, { type: "edit_construction_stage", stageId: "esc-stage-2", name: "E&SC Stage 2 renamed" });
    expect(block(edited)).toContain("E&SC Stage 2 renamed | 2 |");
    expect(page(edited)).not.toBe(before);
    const { model: undone } = commit(edited, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(page(undone)).toBe(before);
  });

  it("prints without findings", () => {
    expect(sheetProof(model, STAGE_MEMBERSHIP_SHEET).findings).toEqual([]);
  });
});
