/** @jest-environment node */
import { DEFAULT_SETTINGS, STARTER_LEVEL_ID, type ModelState, asElementId, planBranchMergeInto, withUpgradePolicy, type ElementAt, buildViewScene, planReferenceViews, toDocumentRecord, type ViewElement } from "../src";
import { twoLevels, Log } from "./a13a-fixtures";

const crop = { min: { x: 0, y: -1000 }, max: { x: 10000, y: 8000 } };
const section = { start: { x: 0, y: 1000 }, end: { x: 10000, y: 1000 }, depthMm: 3000, direction: 1 };
function fixture(): Log {
  const m = twoLevels();
  for (const n of [1, 2]) {
    const x = n * 3000;
    m.ok({ type: "create_element", kind: "wall", elementId: "w" + n, levelId: "L" + n, placement: { kind: "line", start: { x, y: 0 }, end: { x, y: 2000 } }, size: { thicknessMm: 300, heightMm: 3000 } });
    m.ok({ type: "create_view", viewId: "p" + n, viewType: "floor_plan", name: "Plan " + n, crop, props: { level: "Level " + n } });
  }
  return m;
}
const patch = (props: Record<string, unknown>) => ({ type: "set_view_properties", viewId: "cut", props });

it.each(["section", "elevation"])("scopes a %s mark without removing either wall, and can recover a filtered cut in place", (viewType) => {
  const m = fixture();
  const create = { type: "create_view", viewId: "cut", name: "Across both walls", viewType, crop };
  m.ok({ ...create, props: { section } });
  const marks = () => ["p1", "p2"].map(id => planReferenceViews(m.head, m.head.elements[id] as ViewElement).length);
  const picture = () => buildViewScene(m.head, "cut").scene.primitives;
  const full = picture();
  expect(marks()).toEqual([1, 1]);
  m.ok(patch({ level: "Level 2" }));
  const filtered = picture();
  expect(filtered).not.toEqual(full);
  expect(marks()).toEqual([0, 1]);
  const changed = m.ok(patch({ level: null, markerLevelId: "L2" }));
  expect(picture()).toEqual(full);
  expect(marks()).toEqual([0, 1]);
  expect((m.head.elements.cut as ViewElement).cropMin).toEqual(crop.min);
  m.ok({ type: "undo", revision: changed.revision });
  expect(picture()).toEqual(filtered);
  m.ok({ ...create, name: "Other", viewId: "other", props: { section, markerLevelId: "L1" } });
  expect(marks()).toEqual([1, 1]);
  m.ok(patch({ level: null, markerLevelId: null }));
  expect(marks()).toEqual([2, 1]);
});

it("rejects an invalid floor, a plan and older peers, including on restoration", () => {
  const m = fixture();
  const older = (feature: string) => feature !== "views:marker_level";
  const create = { type: "create_view", viewId: "cut", viewType: "section", name: "Section", crop, props: { section, markerLevelId: "L2" } };
  expect(m.refused(create, older)).toMatch(/older version/);
  m.ok(create);
  const stored = toDocumentRecord(m.head.elements.cut as ViewElement);
  expect(m.refused(patch({ markerLevelId: "p1" }))).toMatch(/not a marker level/i);
  expect(m.refused({ type: "duplicate_view", viewId: "cut", newViewId: "dup" }, older)).toMatch(/older version/);
  expect(m.refused({ type: "create_view_template", viewTemplateId: "tpl", name: "Template", locks: ["pack_props"], props: { markerLevelId: "L2" } })).toMatch(/section/);
  expect(m.refused(patch({ markerLevelId: "L1" }), older)).toMatch(/older version/);
  expect(m.refused({ ...patch({ markerLevelId: "L1" }), viewId: "p1" })).toMatch(/section/);
  expect(m.refused({ ...patch({ level: null }), viewId: "p1" })).toMatch(/section/);
  m.ok(patch({ scale: 24 }), older);
  m.ok(patch({ markerLevelId: null }));
  expect(m.refused({ type: "restore_document_elements", items: [{ elementId: "cut", before: stored, expectedVersion: m.head.elements.cut!.version }] }, older)).toMatch(/older version/);
});

it("clears the saved floor elevation with its filter so a later assignment does not also match the old floor", () => {
  const m = fixture();
  m.ok({ type: "create_view", viewId: "cut", viewType: "section", name: "West", crop, props: { section, level: "Level 2", levelElevationMm: 4000 } });
  const marks = () => ["p1", "p2"].map(id => planReferenceViews(m.head, m.head.elements[id] as ViewElement).length);
  expect(marks()).toEqual([0, 1]);
  m.ok(patch({ level: null }));
  expect(marks()).toEqual([1, 1]);
  m.ok(patch({ level: "Level 1" }));
  expect(marks()).toEqual([1, 0]);
});

it("refuses to restore a marker on a level removed since the marker was cleared", () => {
  const m = fixture();
  const added = m.ok({ type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 8000 });
  m.ok({ type: "create_view", viewId: "cut", viewType: "elevation", name: "West", crop, props: { section, markerLevelId: "L3" } });
  const stored = toDocumentRecord(m.head.elements.cut as ViewElement);
  expect(m.refused({ type: "delete_elements", ids: ["L3"], policy: "cascade" })).toMatch(/marker level/);
  expect(m.refused({ type: "undo", revision: added.revision })).toMatch(/marker level/);
  const cleared = m.ok(patch({ markerLevelId: null }));
  m.ok({ type: "delete_elements", ids: ["L3"], policy: "refuse" });
  expect(m.refused({ type: "undo", revision: cleared.revision })).toMatch(/marker level.*exist/i);
  expect(m.refused({ type: "restore_document_elements", items: [{ elementId: "cut", before: stored, expectedVersion: m.head.elements.cut!.version }] })).toMatch(/marker level.*exist/i);
});

it("requires the new floor when picking its section into another branch", () => {
  const m = fixture();
  const target = m.head;
  const at: ElementAt = id => target.elements[id] ?? null;
  m.ok({ type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 8000 });
  m.ok({ type: "create_view", viewId: "cut", viewType: "section", name: "West", crop, props: { section, markerLevelId: "L3" } });
  const plan = (...ids: string[]) => withUpgradePolicy(() => true, () => planBranchMergeInto({
    base: at, target: at, targetModel: target, source: id => m.head.elements[id] ?? null,
    changedOnSource: [asElementId("cut"), asElementId("L3")], changedOnTarget: [], includeIds: ids.map(id => asElementId(id)),
  }));
  expect(() => plan("cut")).toThrow(/L3/);
  expect(plan("cut", "L3").writes).toHaveLength(2);
});

it("checks the restored floor without mutating the section on refusal", () => {
  const m = fixture();
  m.ok({ type: "create_view", viewId: "cut", viewType: "section", name: "West", crop, props: { section } });
  const original = m.head.elements.cut as ViewElement;
  const stored = toDocumentRecord(original);
  const restore = (props: object) => ({ type: "restore_document_elements", items: [{
    elementId: "cut", before: { ...stored, props: { section, ...props } }, expectedVersion: m.head.elements.cut!.version,
  }] });
  for (const markerLevelId of ["p1", "missing"]) {
    expect(m.refused(restore({ markerLevelId }))).toMatch(/marker level/i);
    expect(m.head.elements.cut).toEqual(original);
  }
  m.ok(restore({ markerLevelId: "L1" }));
  expect((m.head.elements.cut as ViewElement).props?.markerLevelId).toBe("L1");
  m.ok(restore({}));
  expect((m.head.elements.cut as ViewElement).props?.markerLevelId).toBeUndefined();
});

it.each(["section", "elevation"])("protects a starter level until the %s marker releases it", (viewType) => {
  const m = new Log({ modelId: "starter", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "ensure_starter_level" });
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop, props: { level: "Level 1" } });
  m.ok({ type: "create_view", viewId: "cut", name: "Cut", viewType, crop, props: { section, markerLevelId: STARTER_LEVEL_ID } });
  const replace = { type: "create_level", levelId: "new", name: "Level 1", elevationMm: 0 };
  expect(m.refused(replace)).toMatch(/already a level/i);
  expect(planReferenceViews(m.head, m.head.elements.plan as ViewElement)).toHaveLength(1);
  const cleared = m.ok(patch({ markerLevelId: null }));
  const replaced = m.ok(replace);
  expect(m.head.elements[STARTER_LEVEL_ID]).toBeUndefined();
  expect(planReferenceViews(m.head, m.head.elements.plan as ViewElement)).toHaveLength(1);

  // A replacement with the same name cannot satisfy the original ID.
  expect(m.refused({ type: "undo", revision: cleared.revision })).toMatch(/marker level.*exist/i);
  m.ok({ type: "undo", revision: replaced.revision });
  expect(m.head.elements[STARTER_LEVEL_ID]).toMatchObject({ starter: true });
  m.ok({ type: "undo", revision: cleared.revision });
  expect((m.head.elements.cut as ViewElement).props?.markerLevelId).toBe(STARTER_LEVEL_ID);
  expect(planReferenceViews(m.head, m.head.elements.plan as ViewElement)).toHaveLength(1);
});
