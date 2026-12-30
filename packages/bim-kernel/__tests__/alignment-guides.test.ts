/** @jest-environment node */
import {
  ALIGNMENT_GUIDES_FEATURE, DEFAULT_SETTINGS, alignmentGuidesSchema, asRevision, buildSheetSceneFor,
  commandSchema, planCommit, sheetAlignmentGuides, sheetDrawingArea, snapSheetAxis, snapSheetDelta, toDocumentRecord, withUpgradePolicy,
  type ModelState, type Sheet,
} from "../src";

it("uses the printable layout frame, snaps edges and centers and permits spans", () => {
  const sheet = { props: { showAlignmentGuides: true } };
  const grid = sheetAlignmentGuides(sheet)!;
  expect(grid.columns).toHaveLength(5);
  expect(grid.columnCenters).toHaveLength(4);
  expect(grid.rows).toHaveLength(3);
  const area = sheetDrawingArea(sheet);
  expect(grid.columns[0]).toBe(area.min.x);
  expect(grid.columns[4]).toBeCloseTo(area.max.x);
  const width = (area.max.x - area.min.x) / 2;
  const box = { min: { x: area.min.x, y: 0 }, max: { x: area.min.x + width, y: 20 } };
  const travel = { x: width / 2 - 1, y: grid.rows[1]! - 9 };
  const snap = snapSheetDelta(grid, box, travel, 2);
  expect(box.min.x + snap.x).toBeCloseTo(grid.columns[1]!);
  expect(box.max.x + snap.x).toBeCloseTo(grid.columns[3]!);
  expect(10 + snap.y).toBeCloseTo(grid.rows[1]!);
  expect(snapSheetDelta(grid, box, travel, 0.1)).toEqual(travel);
  expect(snapSheetDelta(null, box, travel, 2)).toEqual(travel);
  expect(sheetAlignmentGuides({})).toBeNull();
  expect(alignmentGuidesSchema.safeParse({ columns: 0, rows: 2, centerlines: true }).success).toBe(false);
});

it("toggles one sheet only, leaving the printable scene and placed items alone", () => {
  let model: ModelState = { modelId: "test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commit = (command: unknown, guides = true) => {
    const decision = withUpgradePolicy(f => guides && f === ALIGNMENT_GUIDES_FEATURE, () => planCommit(model, [], {
      idempotencyKey: "guide-" + model.revision, baseRevision: model.revision, actor: { id: "test", name: "Test", kind: "human" },
      command: commandSchema.parse(command),
    }, () => "2026-12-18T00:00:00.000Z"));
    if (!decision.ok) throw new Error(decision.error.message);
    model = decision.model;
  };
  for (const id of ["a", "b"]) commit({ type: "create_sheet", sheetId: id, number: id, name: id, showAlignmentGuides: true });
  commit({ type: "add_drawing_item", ownerId: "a", itemId: "box", shape: "rect", points: [{ x: 20, y: 20 }, { x: 200, y: 120 }] });
  const scene = () => buildSheetSceneFor(model, "a", { projectName: "Test" });
  const before = scene();
  const box = model.elements.box;
  const original = model.elements.a;
  if (!original) throw new Error("Missing test sheet");
  const beforeToggle = toDocumentRecord(original);
  commit({ type: "set_sheet_properties", sheetId: "a", showAlignmentGuides: false });
  expect(sheetAlignmentGuides(model.elements.a as Sheet)).toBeNull();
  expect(sheetAlignmentGuides(model.elements.b as Sheet)).not.toBeNull();
  expect(model.elements.box).toEqual(box);
  expect(scene().primitives).toEqual(before.primitives);
  const restore = { type: "restore_document_elements", items: [{ elementId: "a", expectedVersion: model.elements.a?.version, before: beforeToggle }] };
  expect(() => commit(restore, false)).toThrow("Update the model server");
  expect(sheetAlignmentGuides(model.elements.a as Sheet)).toBeNull();
  commit(restore);
  expect(sheetAlignmentGuides(model.elements.a as Sheet)).toEqual(sheetAlignmentGuides(model.elements.b as Sheet));
  expect(scene().primitives).toEqual(before.primitives);
});

it("centers four 7-inch clear spans inside ARCH D cells and snaps both margins", () => {
  const grid = sheetAlignmentGuides({ props: { showAlignmentGuides: true } })!;
  expect(grid.clearColumns).toHaveLength(4);
  // 914.4 mm paper minus two 12.7 mm borders, 100 mm strip and two 6 mm pads.
  // Each 194.25 mm cell leaves 8.225 mm on each side of the clear span.
  for (const [i, { left, right }] of grid.clearColumns.entries()) {
    expect(left).toBeCloseTo(26.925 + i * 194.25, 6);
    expect(right - left).toBeCloseTo(177.8, 6);
    expect((left + right) / 2).toBeCloseTo(grid.columnCenters[i]!);
    for (const x of [left, right]) {
      const point = { x: x - 1, y: 0 };
      expect(snapSheetDelta(grid, { min: point, max: point }, { x: 0, y: 0 }, 2).x).toBeCloseTo(1);
    }
  }
  const box = { min: { x: 0, y: 0 }, max: { x: 177.8, y: 50 } };
  const move = snapSheetDelta(grid, box, { x: 222, y: 0 }, 2);
  expect(move.x).toBeCloseTo(221.175);
  expect(move.x + box.max.x).toBeCloseTo(398.975);
  expect(sheetAlignmentGuides({ props: { titleBlock: "ansi_b_mutinybim", showAlignmentGuides: true } })?.clearColumns).toEqual([]);
});

it("distinguishes a grip on an exact guide from a move without a match", () => {
  const grid = sheetAlignmentGuides({ props: { showAlignmentGuides: true } })!;
  const guide = grid.clearColumns[0]!.right;
  const travel = guide - 140;
  expect(snapSheetAxis(grid, "x", [140], travel, 2)).toBe(travel);
  expect(snapSheetAxis(grid, "x", [guide], 0, 2)).toBe(0);
  expect(snapSheetAxis(grid, "x", [140], travel - 3, 2)).toBeNull();
});
