/** @jest-environment node */
import {
  buildSheetSceneFor, commandSchema, DEFAULT_SETTINGS, executeCommand, viewportFrameSize, withUpgradePolicy,
  type ModelState, type ScheduleDefinition,
} from "../src";
import { scheduleV1ToV2 } from "../src/schedules/engine";

const list: ScheduleDefinition = { category: "sheet_list", columns: [{ field: "number" }, { field: "name" }] };

function run(model: ModelState, command: unknown) {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!result.ok) throw new Error(result.error.message);
  return { model: { ...result.model, revision: (model.revision + 1) as ModelState["revision"] }, ids: result.changedIds };
}

function placedList(legacy: boolean) {
  const empty: ModelState = { modelId: "list", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const sheet = (n: number) => ({ type: "create_sheet", sheetId: "s" + n, number: "M-10" + n, name: "Example " + n });
  const props = legacy ? { schedule: list } : { scheduleV2: scheduleV1ToV2(list) };
  let m = run(empty, sheet(1)).model;
  m = run(m, { type: "create_view", viewId: "list", name: "Sheets", viewType: "schedule", props }).model;
  m = run(m, { type: "place_viewport", viewportId: "vp", sheetId: "s1", viewId: "list", center: { x: 200, y: 150 } }).model;
  // Rows grow after placement. The live table already draws them using the stored top-left corner.
  for (let n = 2; n <= 5; n++) m = run(m, sheet(n)).model;
  return m;
}

const printed = (m: ModelState) => buildSheetSceneFor(m, "s1", { projectName: "Test" }).primitives;

it.each([false, true])("keeps the live sheet list in place when filing it in the browser (legacy %s)", legacy => {
  let m = placedList(legacy);
  const vp = m.elements.vp, view = m.elements.list;
  if (vp?.kind !== "viewport" || view?.kind !== "view") throw new Error("Missing placed schedule");
  expect(viewportFrameSize(m, view, 1).y).toBeGreaterThan(vp.size.y);
  const scene = printed(m);
  expect(scene.some(p => p.kind === "text" && p.text === "Example 5")).toBe(true);
  for (const props of [{ browserGroup: "Review" }, { sortOrder: 3 }, { browserGroup: null, sortOrder: null }]) {
    const result = run(m, { type: "set_view_properties", viewId: "list", props });
    m = result.model;
    expect(printed(m)).toEqual(scene);
    expect(m.elements.vp).toEqual(vp);
    expect(result.ids).toEqual(["list"]);
    const changed = m.elements.list;
    if (changed?.kind !== "view") throw new Error("Missing schedule");
    expect(changed.props?.browserGroup).toBe(props.browserGroup === null ? undefined : "Review");
    expect(changed.props?.sortOrder).toBe(props.sortOrder ?? undefined);
  }
});

it("resizes when a schedule edit accompanies a browser change", () => {
  const m = placedList(false);
  const props = { browserGroup: "Review", scheduleV2: scheduleV1ToV2({ ...list, columns: [{ field: "number" }] }) };
  const { model, ids } = run(m, { type: "set_view_properties", viewId: "list", props });
  const vp = model.elements.vp, view = model.elements.list;
  if (vp?.kind !== "viewport" || view?.kind !== "view") throw new Error("Missing placed schedule");
  expect(ids).toContain("vp");
  expect(view.props?.browserGroup).toBe("Review");
  expect(vp.size).toEqual(viewportFrameSize(model, view, 1));
  expect(vp.center).toEqual({ x: 200, y: 150 });
});

it("follows a crop and a scale even with browser fields in the same edits", () => {
  let m = run(placedList(false), { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }).model;
  const box = (width: number) => ({ min: { x: 0, y: 0 }, max: { x: width, y: 4800 } });
  m = run(m, { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 }, crop: box(4800) }).model;
  m = run(m, { type: "place_viewport", viewportId: "frame", viewId: "plan", sheetId: "s2", center: { x: 200, y: 150 }, scale: 48 }).model;
  m = run(m, { type: "set_view_properties", viewId: "plan", props: { sortOrder: 1 }, crop: box(9600) }).model;
  expect(m.elements.frame).toMatchObject({ size: { x: 200, y: 100 }, center: { x: 250, y: 150 } });
  m = run(m, { type: "set_view_properties", viewId: "plan", props: { browserGroup: "Review", scale: 96 } }).model;
  expect(m.elements.frame).toMatchObject({ scale: 96, size: { x: 100, y: 50 } });
});
