/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  SHEET_MARKUPS_FEATURE,
  VIEW_MARKUPS_FEATURE,
  asElementId,
  buildViewScene,
  documentIndex,
  executeCommand,
  orphanedMarkups,
  sceneToSvg,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
  type ViewElement,
} from "../src/index";

const ALL_FEATURES = new Set<string>([SHEET_MARKUPS_FEATURE, VIEW_MARKUPS_FEATURE]);

function run(model: ModelState, cmd: Command, features: ReadonlySet<string> = ALL_FEATURES): ModelState {
  const r = withUpgradePolicy((f) => features.has(f), () =>
    executeCommand(model, cmd, { actorId: "reviewer", at: "2026-12-29T12:00:00.000Z" }),
  );
  if (!r.ok) throw new Error(`${cmd.type} failed: ${r.error.message}`);
  return r.model;
}

function baseModel(): ModelState {
  let m: ModelState = { modelId: "view-markups-665", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "create_view", viewId: "view-plan", name: "Level 1 Floor Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
  m = run(m, { type: "create_view", viewId: "view-detail", name: "Enlarged Detail", viewType: "detail", props: { scale: 12 } });
  m = run(m, { type: "create_view", viewId: "view-3d", name: "3D Overview", viewType: "three_d" });
  m = run(m, { type: "create_view", viewId: "view-sched", name: "Equipment Schedule", viewType: "schedule", props: { schedule: { title: "Equipment Schedule", category: "mechanical_equipment", columns: [{ field: "mark", heading: "Mark" }] } } });
  return m;
}

describe("model-view review markups (#665)", () => {
  it("adds, updates, indexes, renders, and clears markups on 2D model views without printing by default", () => {
    let m = baseModel();
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "vm-1",
      sheetId: "view-plan",
      points: [{ x: 1000, y: 1000 }, { x: 4000, y: 1000 }, { x: 4000, y: 3000 }],
      markup: { tool: "marker", color: "#dc2626", widthMm: 2.4, note: "Check duct clearance" },
    });
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "vm-2",
      sheetId: "view-detail",
      points: [{ x: 200, y: 200 }, { x: 800, y: 600 }],
      markup: { tool: "highlighter", color: "#facc15", widthMm: 9.0, status: "open" },
    });

    const idx = documentIndex(m);
    expect((idx.markupsBySheet.get("view-plan") ?? []).map((x) => x.id)).toEqual(["vm-1"]);
    expect((idx.itemsByOwner.get("view-plan") ?? []).map((x) => x.id)).toEqual([]);
    expect((idx.markupsBySheet.get("view-detail") ?? []).map((x) => x.id)).toEqual(["vm-2"]);
    expect(orphanedMarkups(m, "whole-model")).toEqual([]);

    // Non-printing by default: default buildViewScene omits review markups.
    const printedDefault = sceneToSvg(buildViewScene(m, "view-plan").scene);
    expect(printedDefault).not.toContain("Check duct clearance");
    expect(printedDefault).not.toContain("CHECK DUCT CLEARANCE");

    // Explicit includeMarkups: true draws the stroke and note onto the view scene.
    const withMarkups = buildViewScene(m, "view-plan", [], { includeMarkups: true });
    expect(withMarkups.scene.primitives.some((p) => p.kind === "stroke" && p.markupId === "vm-1")).toBe(true);
    const svgWithMarkups = sceneToSvg(withMarkups.scene);
    expect(svgWithMarkups).toMatch(/check duct clearance/i);

    // Update status to addressed and clear only addressed markups.
    m = run(m, { type: "update_sheet_markup", itemId: "vm-1", status: "addressed", addressedNote: "Verified 18 in clear" });
    expect(m.elements["vm-1"]).toMatchObject({ markup: { status: "addressed", addressedNote: "Verified 18 in clear" } });

    m = run(m, { type: "clear_sheet_markups", sheetId: "view-plan", statuses: ["addressed"] });
    expect(documentIndex(m).markupsBySheet.get("view-plan") ?? []).toEqual([]);
    expect(m.elements["vm-1"]).toHaveProperty("deleted", true);
  });

  it("refuses model-view markups on older peers without documents:view_markups", () => {
    const m = baseModel();
    const res = withUpgradePolicy((f) => f === SHEET_MARKUPS_FEATURE, () =>
      executeCommand(m, {
        type: "add_sheet_markup",
        itemId: "vm-old",
        sheetId: "view-plan",
        points: [{ x: 1000, y: 1000 }, { x: 2000, y: 1000 }],
      }),
    );
    expect(res).toMatchObject({ ok: false, error: { code: "invalid_value" } });
    if (!res.ok) expect(res.error.message).toMatch(/model-view markups/i);
  });

  it("preserves intentional refusals for 3D views, schedules, non-document elements, and deleted views", () => {
    const m = baseModel();
    for (const targetId of ["view-3d", "view-sched", "lvl-1"]) {
      const res = withUpgradePolicy((f) => ALL_FEATURES.has(f), () =>
        executeCommand(m, {
          type: "add_sheet_markup",
          itemId: `bad-${targetId}`,
          sheetId: targetId,
          points: [{ x: 100, y: 100 }, { x: 200, y: 200 }],
        }),
      );
      expect(res).toMatchObject({ ok: false, error: { code: "wrong_kind" } });
    }
  });

  it("soft-deletes view markups when their owning view is deleted and detects orphaned view markups", () => {
    let m = baseModel();
    m = run(m, {
      type: "add_sheet_markup",
      itemId: "vm-del",
      sheetId: "view-plan",
      points: [{ x: 500, y: 500 }, { x: 1500, y: 500 }],
    });
    const afterDelete = run(m, { type: "delete_view", viewId: "view-plan" });
    expect(afterDelete.elements["vm-del"]).toHaveProperty("deleted", true);
    expect(orphanedMarkups(afterDelete, "whole-model")).toEqual([]);

    // Simulate a rebased snapshot where the view was deleted but the markup stayed live.
    const planEl = m.elements["view-plan"] as ViewElement;
    const orphaned: ModelState = {
      ...m,
      elements: {
        ...m.elements,
        "view-plan": { ...planEl, deleted: true },
        "bad-3d-mk": {
          version: 1,
          authoredRev: {},
          id: asElementId("bad-3d-mk"),
          kind: "drawing_item",
          ownerId: asElementId("view-3d"),
          shape: "markup",
          points: [{ x: 0, y: 0 }],
          markup: { tool: "marker", color: "#dc2626", widthMm: 2, status: "open" },
        },
      },
    };
    expect(orphanedMarkups(orphaned, "whole-model")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ markupId: "vm-del", ownerId: "view-plan", reason: "deleted" }),
        expect.objectContaining({ markupId: "bad-3d-mk", ownerId: "view-3d", reason: "not_sheet" }),
      ]),
    );
  });
});
