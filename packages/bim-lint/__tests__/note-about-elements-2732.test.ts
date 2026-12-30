/**
 * @jest-environment node
 */
import {
  DEFAULT_SETTINGS,
  builtinPartType,
  documentIndex,
  executeCommand,
  noteContentFingerprint,
  withUpgradePolicy,
  type Command,
  type DrawingItem,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, effectiveLintConfig } from "../src";

function emptyModel(): ModelState {
  return { modelId: "note-about-lint", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function noteAboutIssues(model: ModelState) {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: effectiveLintConfig(model, DEFAULT_LINT_CONFIG), onlyRules: ["note-about-missing-element"] });
}

function must(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!res.ok) throw new Error(`Expected ok for ${command.type}, got ${res.error.code}: ${res.error.message}`);
  return res.model;
}

describe("note-about-missing-element lint rule (#2732)", () => {
  it("warns when a named element is deleted, ignores live edits, and clears once the note is updated", () => {
    let model = emptyModel();
    model = must(model, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    model = must(model, { type: "create_view", viewId: "V1", name: "Power Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
    model = must(model, { type: "create_sheet", sheetId: "S1", number: "E-101", name: "Power" });

    const bt = builtinPartType("builtin:duplex-receptacle@1")!;
    for (const i of [1, 2, 3]) {
      model = must(model, {
        type: "place_part",
        partId: `rec-${i}`,
        typeId: bt.id,
        partType: bt.definition,
        levelId: "L1",
        position: { x: i * 1000, y: 500 },
        offsetMm: 1118,
        mark: `R-${i}`,
      });
    }

    model = must(model, {
      type: "create_text_note",
      itemId: "note-plan",
      ownerId: "V1",
      at: { x: 1500, y: 1200 },
      width: 60,
      paragraphs: [{ runs: [{ text: "(3) DUPLEX, 44 IN. TO CENTER" }] }],
      aboutElementIds: ["rec-1", "rec-2", "rec-3"],
    });
    model = must(model, {
      type: "create_text_note",
      itemId: "note-sheet",
      ownerId: "S1",
      at: { x: 100, y: 100 },
      width: 60,
      paragraphs: [{ runs: [{ text: "SEE REC-2" }] }],
      aboutElementIds: ["rec-2"],
    });

    // All named elements live: 0 warnings.
    expect(noteAboutIssues(model)).toEqual([]);

    // Editing a still-live element does not trigger the rule.
    model = must(model, { type: "move_elements", ids: ["rec-2"], delta: { x: 200, y: 0 } });
    expect(noteAboutIssues(model)).toEqual([]);

    // Deleting rec-2 succeeds (even under strict policy: "refuse") and flags both the plan note and the sheet note as warnings.
    model = must(model, { type: "delete_elements", ids: ["rec-2"], policy: "refuse" });
    const afterDelete = noteAboutIssues(model);
    expect(afterDelete).toHaveLength(2);
    const scoped = new LintEngine();
    scoped.build(model);
    const check = { config: effectiveLintConfig(model, DEFAULT_LINT_CONFIG), onlyRules: ["note-about-missing-element"], ids: ["rec-2"] };
    expect(scoped.check(check)).toEqual(afterDelete);
    expect(documentIndex(model).noteIdsByElement.get("rec-2")).toEqual(new Set(["note-plan", "note-sheet"]));
    expect(afterDelete.every((i) => i.severity === "warning")).toBe(true);
    const planIssue = afterDelete.find((i) => i.elementIds.includes("note-plan"));
    expect(planIssue?.message).toContain("Power Plan");
    expect(planIssue?.message).toContain("rec-2");
    const sheetIssue = afterDelete.find((i) => i.elementIds.includes("note-sheet"));
    expect(sheetIssue?.message).toContain("sheet E-101");
    expect(sheetIssue?.message).toContain("rec-2");

    // Updating the plan note's text + aboutElementIds clears its warning.
    const fp = noteContentFingerprint(model.elements["note-plan"] as DrawingItem);
    model = must(model, {
      type: "edit_text_note",
      itemId: "note-plan",
      expectedContent: fp,
      paragraphs: [{ runs: [{ text: "(2) DUPLEX, 44 IN. TO CENTER" }] }],
      aboutElementIds: ["rec-1", "rec-3"],
    });
    const remaining = noteAboutIssues(model);
    expect(remaining).toHaveLength(1);
    scoped.advance(model, ["note-plan"]);
    expect(scoped.check(check)).toEqual(remaining);
    expect(documentIndex(model).noteIdsByElement.get("rec-2")).toEqual(new Set(["note-sheet"]));
    expect(remaining[0]?.elementIds).toContain("note-sheet");
  });
});
