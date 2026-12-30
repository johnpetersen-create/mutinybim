/**
 * @jest-environment node
 *
 * Issue #4238: Independent sheet numbering scopes with unambiguous references,
 * callouts, schedules, print order, saved-set duplicate rejection, and
 * collision-free export stems.
 */
import {
  DEFAULT_SETTINGS,
  DOCUMENTS_SHEET_NUMBERING_SCOPE_FEATURE,
  ambiguousSheetReferenceMessage,
  calloutHead,
  duplicatePrintedSheetNumberMessage,
  evaluateSchedule,
  executeCommand,
  recordSetPlan,
  setOrder,
  sheetExportFileStem,
  sheetIndexCheck,
  sheetReferenceMatches,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type Sheet,
} from "../src";
import { openScheduleWithFallback } from "../src/schedules/engine";
import { evaluateScheduleV2 } from "../src/schedules/paper";
import { SCHEDULE_CATEGORY_CLASSES } from "../src/registry/builtin";

function emptyModel(): ModelState {
  return {
    modelId: "sheet-scopes-kernel",
    revision: 0 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function runOk(model: ModelState, command: Command): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!res.ok) throw new Error(`${command.type} failed unexpectedly: ${res.error.message}`);
  return res.model;
}

function runErr(model: ModelState, command: Command, allowFeature = true): string {
  const res = withUpgradePolicy((f) => (allowFeature ? true : f !== DOCUMENTS_SHEET_NUMBERING_SCOPE_FEATURE), () => executeCommand(model, command));
  if (res.ok) throw new Error(`Expected ${command.type} to fail, but it succeeded.`);
  return res.error.message;
}

describe("independent sheet numbering scopes (kernel)", () => {
  it("allows identical printed numbers across distinct scopes while rejecting duplicates within a scope and for legacy unscoped sheets", () => {
    let m = emptyModel();
    // Legacy unscoped duplicate still refused with exact legacy wording.
    m = runOk(m, { type: "create_sheet", sheetId: "legacy-1", number: "X1", name: "Legacy X1", group: "Group A", discipline: "general" });
    expect(runErr(m, { type: "create_sheet", sheetId: "legacy-2", number: "x1", name: "Legacy Dup", group: "Group B", discipline: "general" }))
      .toBe("Sheet X1 already exists. Pick another number.");

    // Independent numbering scopes each allow X1 and X2, completely independent of display group.
    m = runOk(m, { type: "create_sheet", sheetId: "east-x1", number: "X1", name: "Sample East Overview", group: "Shared Display Group", numberingScope: "Sample East", discipline: "general" });
    m = runOk(m, { type: "create_sheet", sheetId: "east-x2", number: "X2", name: "Sample East Details", group: "Shared Display Group", numberingScope: "Sample East", discipline: "general" });
    m = runOk(m, { type: "create_sheet", sheetId: "west-x1", number: "X1", name: "Sample West Overview", group: "Shared Display Group", numberingScope: "Sample West", discipline: "general" });
    m = runOk(m, { type: "create_sheet", sheetId: "west-x2", number: "X2", name: "Sample West Details", group: "Shared Display Group", numberingScope: "Sample West", discipline: "general" });

    // Same scope rejects duplicate number (case-insensitive) even in a different display group.
    expect(runErr(m, { type: "create_sheet", sheetId: "east-dup", number: " x1 ", name: "East Dup", group: "Another Display Group", numberingScope: "sample east", discipline: "general" }))
      .toContain('already exists in numbering scope "Sample East"');

    // Renumber collision within same scope refused.
    expect(runErr(m, { type: "set_sheet_properties", sheetId: "east-x2", number: "X1" }))
      .toContain('already exists in numbering scope "Sample East"');

    // Moving a sheet into a scope where its number is already taken is refused.
    expect(runErr(m, { type: "set_sheet_properties", sheetId: "west-x1", numberingScope: "Sample East" }))
      .toContain('already exists in numbering scope "Sample East"');

    // Clearing numberingScope into legacy unscoped namespace where X1 already exists is refused.
    expect(runErr(m, { type: "set_sheet_properties", sheetId: "west-x1", numberingScope: null }))
      .toBe("Sheet X1 already exists. Pick another number.");

    // Renumbering to a free number within the same scope succeeds.
    m = runOk(m, { type: "set_sheet_properties", sheetId: "west-x2", number: "X3" });
    expect((m.elements["west-x2"] as Sheet).number).toBe("X3");

    // Moving X3 to legacy unscoped succeeds because X3 is free there.
    m = runOk(m, { type: "set_sheet_properties", sheetId: "west-x2", numberingScope: null });
    expect((m.elements["west-x2"] as Sheet).props?.numberingScope).toBeUndefined();
  });

  it("gates numberingScope writes on DOCUMENTS_SHEET_NUMBERING_SCOPE_FEATURE while permitting unrelated edits", () => {
    let m = emptyModel();
    expect(runErr(m, { type: "create_sheet", sheetId: "s1", number: "X1", name: "East", numberingScope: "Sample East" }, false))
      .toMatch(/numbering scopes can't be saved yet/i);

    m = runOk(m, { type: "create_sheet", sheetId: "s1", number: "X1", name: "East", numberingScope: "Sample East" });
    // Unrelated edit (renaming title) succeeds even when older peer is connected.
    const renamed = withUpgradePolicy(
      (f) => f !== DOCUMENTS_SHEET_NUMBERING_SCOPE_FEATURE,
      () => executeCommand(m, { type: "set_sheet_properties", sheetId: "s1", name: "East Updated" }),
    );
    expect(renamed.ok).toBe(true);
    // Changing or clearing numberingScope refuses when older peer is connected.
    expect(runErr(m, { type: "set_sheet_properties", sheetId: "s1", numberingScope: "Sample West" }, false))
      .toMatch(/numbering scopes can't be saved yet/i);
    expect(runErr(m, { type: "set_sheet_properties", sheetId: "s1", numberingScope: null }, false))
      .toMatch(/numbering scopes can't be saved yet/i);
  });

  it("enforces scope uniqueness on restore_document_elements (undo)", () => {
    let m = emptyModel();
    m = runOk(m, { type: "create_sheet", sheetId: "east-1", number: "X1", name: "Original East", numberingScope: "Sample East" });
    const beforeDelete = m.elements["east-1"] as Sheet;
    m = runOk(m, { type: "delete_sheet", sheetId: "east-1" });
    const deletedSheet = m.elements["east-1"] as Sheet;
    m = runOk(m, { type: "create_sheet", sheetId: "east-2", number: "X1", name: "Replacement East", numberingScope: "Sample East" });

    // Restoring east-1 collides with east-2 in Sample East and must be refused.
    expect(runErr(m, {
      type: "restore_document_elements",
      items: [{
        elementId: "east-1",
        expectedVersion: deletedSheet.version,
        before: {
          kind: "sheet",
          id: beforeDelete.id,
          version: beforeDelete.version,
          authoredRev: { ...beforeDelete.authoredRev },
          number: beforeDelete.number,
          title: beforeDelete.title,
          viewIds: [],
          props: beforeDelete.props,
        },
      }],
    })).toContain('already exists in numbering scope "Sample East"');
  });

  it("resolves explicit sheet IDs in callouts and schedules, orders scopes deterministically, and rejects duplicate numbers in saved sets", () => {
    let m = emptyModel();
    m = runOk(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    m = runOk(m, { type: "create_view", viewId: "v-east", name: "East Detail", viewType: "detail", props: { scale: 12 } });
    m = runOk(m, { type: "create_view", viewId: "v-west", name: "West Detail", viewType: "detail", props: { scale: 12 } });
    // Intentionally give West an earlier lexical ID ("a-west-x1") than East ("z-east-x1") to verify scope tie-break beats raw ID.
    m = runOk(m, { type: "create_sheet", sheetId: "a-west-x1", number: "X1", name: "Sample West Overview", numberingScope: "Sample West", discipline: "general" });
    m = runOk(m, { type: "create_sheet", sheetId: "z-east-x1", number: "X1", name: "Sample East Overview", numberingScope: "Sample East", discipline: "general" });
    m = runOk(m, { type: "create_sheet", sheetId: "z-east-x2", number: "X2", name: "Sample East Details", numberingScope: "Sample East", discipline: "general" });
    m = runOk(m, { type: "place_viewport", viewportId: "vp-east", sheetId: "z-east-x1", viewId: "v-east", center: { x: 200, y: 200 } });
    m = runOk(m, { type: "place_viewport", viewportId: "vp-west", sheetId: "a-west-x1", viewId: "v-west", center: { x: 200, y: 200 } });

    // Callout heads resolve exact sheet IDs even when printed numbers match.
    const headEast = calloutHead(m, { viewId: "v-east" });
    const headWest = calloutHead(m, { viewId: "v-west" });
    expect(headEast).toMatchObject({ resolved: true, sheetId: "z-east-x1", bottom: "X1", top: "1" });
    expect(headWest).toMatchObject({ resolved: true, sheetId: "a-west-x1", bottom: "X1", top: "1" });

    // Ambiguous bare reference returns both sheets and formats actionable error.
    const matches = sheetReferenceMatches(m, "X1");
    expect(matches).toHaveLength(2);
    const ambigMsg = ambiguousSheetReferenceMessage("X1", matches);
    expect(ambigMsg).toContain('scope "Sample East"');
    expect(ambigMsg).toContain("z-east-x1");
    expect(ambigMsg).toContain('scope "Sample West"');
    expect(ambigMsg).toContain("a-west-x1");

    // Explicit sheet ID resolves uniquely.
    expect(sheetReferenceMatches(m, "z-east-x1").map((s) => s.id)).toEqual(["z-east-x1"]);
    expect(sheetReferenceMatches(m, "a-west-x1").map((s) => s.id)).toEqual(["a-west-x1"]);

    // Print order tie-breaks matching display numbers deterministically by numbering scope ("Sample East" before "Sample West").
    const ordered = setOrder([m.elements["a-west-x1"] as Sheet, m.elements["z-east-x2"] as Sheet, m.elements["z-east-x1"] as Sheet]);
    expect(ordered.map((s) => `${s.props?.numberingScope}:${s.number}`)).toEqual(["Sample East:X1", "Sample West:X1", "Sample East:X2"]);

    // V1 sheet_list schedule keeps distinct rows with distinct sheet IDs and numbering_scope values.
    const v1 = evaluateSchedule(m, {
      category: "sheet_list",
      columns: [{ field: "number" }, { field: "name" }, { field: "numbering_scope" }],
    });
    expect(v1.rows).toHaveLength(3);
    expect(v1.rows.map((r) => r[2])).toEqual(expect.arrayContaining(["Sample East", "Sample West"]));

    // V2 doc.sheet schedule exposes numbering_scope and keeps distinct sheet elementIds.
    const v2Def = {
      name: "Scoped Sheet Index",
      source: { kind: "classes" as const, classes: [SCHEDULE_CATEGORY_CLASSES.sheet_list], includeSubclasses: false },
      columns: [
        { id: "num", kind: "field" as const, path: "number" },
        { id: "scope", kind: "field" as const, path: "numbering_scope" },
        { id: "title", kind: "field" as const, path: "name" },
      ],
      filters: [],
      sort: [{ path: "numbering_scope", direction: "asc" as const }, { path: "number", direction: "asc" as const }],
      groups: [],
      grandTotals: false,
      itemize: true,
      presentation: { kind: "list" as const },
      display: { textSizeMm: 2.5, emptyText: "None" },
    };
    const v2Rows = openScheduleWithFallback(m, v2Def, { viewId: "sched-v2", revision: m.revision }).rows();
    const v2Table = evaluateScheduleV2(v2Rows, v2Def);
    expect(v2Table.rows).toHaveLength(3);
    expect(v2Table.elementIds.flat()).toEqual(["z-east-x1", "z-east-x2", "a-west-x1"]);

    // Saved record set rejects ambiguous bare reference AND rejects two sheets with the same printed number.
    const ambigPlan = recordSetPlan(m, { from: "as_built", sheets: ["X1"] });
    expect(ambigPlan.ready).toBe(false);
    expect(ambigPlan.problems.join(" ")).toContain("ambiguous");

    const dupPlan = recordSetPlan(m, { from: "as_built", sheets: ["z-east-x1", "a-west-x1"] });
    expect(dupPlan.ready).toBe(false);
    expect(dupPlan.problems.join(" ")).toContain('same printed number "X1"');

    // Single-scope record set is ready!
    const eastPlan = recordSetPlan(m, { from: "as_built", sheets: ["z-east-x1", "z-east-x2"] });
    expect(eastPlan.ready).toBe(true);
    expect(eastPlan.sheets.map((s) => s.sheetId)).toEqual(["z-east-x1", "z-east-x2"]);

    // sheetIndexCheck rejects duplicate printed sheet numbers across scopes.
    expect(() => sheetIndexCheck(m, { entries: [{ number: "X1", title: "Sample East Overview" }], sheetIds: ["z-east-x1", "a-west-x1"] }))
      .toThrow(/same printed number "X1"/);
    expect(duplicatePrintedSheetNumberMessage([m.elements["z-east-x1"] as Sheet, m.elements["a-west-x1"] as Sheet]))
      .toContain('same printed number "X1"');
  });

  it("produces collision-free export file stems for scoped sheets and sanitization collisions", () => {
    let m = emptyModel();
    m = runOk(m, { type: "create_sheet", sheetId: "unscoped-1", number: "A-101", name: "Unscoped" });
    m = runOk(m, { type: "create_sheet", sheetId: "east-1", number: "X1", name: "East", numberingScope: "Sample East" });
    m = runOk(m, { type: "create_sheet", sheetId: "west-1", number: "X1", name: "West", numberingScope: "Sample West" });
    // Two scopes whose sanitized tokens collide ("Pkg/1" and "Pkg_1" -> "Pkg_1").
    m = runOk(m, { type: "create_sheet", sheetId: "slash-1", number: "X1", name: "Slash", numberingScope: "Pkg/1" });
    m = runOk(m, { type: "create_sheet", sheetId: "under-1", number: "X1", name: "Under", numberingScope: "Pkg_1" });

    expect(sheetExportFileStem(m.elements["unscoped-1"] as Sheet, m)).toBe("A-101");
    expect(sheetExportFileStem(m.elements["east-1"] as Sheet, m)).toBe("Sample_East-X1");
    expect(sheetExportFileStem(m.elements["west-1"] as Sheet, m)).toBe("Sample_West-X1");
    const slashStem = sheetExportFileStem(m.elements["slash-1"] as Sheet, m);
    const underStem = sheetExportFileStem(m.elements["under-1"] as Sheet, m);
    expect(slashStem).toBe("Pkg_1-X1-slash-1");
    expect(underStem).toBe("Pkg_1-X1-under-1");
    expect(slashStem).not.toBe(underStem);
  });
});
