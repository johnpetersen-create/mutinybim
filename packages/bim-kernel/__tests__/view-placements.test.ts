/**
 * @jest-environment node
 *
 * Which sheets a view is on (#2505). The kernel keeps every placement of every
 * view, and each view type says whether it may be on several sheets: a chart
 * may, a drawing that callouts refer to may not.
 */
import {
  DEFAULT_SETTINGS,
  asRevision,
  buildSheetSceneFor,
  commandSchema,
  documentIndex,
  executeCommand,
  viewPlacement,
  withUpgradePolicy,
  type ModelState,
  type ViewElement,
  type Viewport,
} from "../src";
import { findDuplicateOrOverlappingViewport } from "../src/branches/merge";

const chart = { v: 1, space: "xy", sources: [{ id: "t", source: "table", params: { columns: [{ id: "a", label: "A" }, { id: "b", label: "B" }], rows: [["x", 1], ["y", 2]] } }], layers: [{ id: "l", source: "t", mark: "bar", fields: { x: "a", y: "b" } }] };
const run = (model: ModelState, raw: unknown, reads: (feature: string) => boolean = () => true) => withUpgradePolicy(reads, () => executeCommand(model, commandSchema.parse(raw)));
function done(model: ModelState, ...commands: readonly unknown[]): ModelState {
  return commands.reduce<ModelState>((m, command) => {
    const result = run(m, command);
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, model);
}
function why(model: ModelState, raw: unknown, reads?: (feature: string) => boolean): string {
  const result = run(model, raw, reads);
  if (result.ok) throw new Error("it was allowed");
  return result.error.message;
}
const place = (viewId: string, sheet: number, id = `${viewId}-${sheet}`) => ({ type: "place_viewport", viewportId: id, sheetId: `s${sheet}`, viewId, center: { x: 200, y: 200 } });
const base = () => done(
  { modelId: "placements", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  ...[1, 2, 3].map((n) => ({ type: "create_sheet", sheetId: `s${n}`, number: `G-10${n}`, name: `Sheet ${n}` })),
  { type: "create_view", viewId: "chart", name: "Loads", viewType: "chart", props: { chart } },
  { type: "create_view", viewId: "detail", name: "Curb", viewType: "detail", crop: { min: { x: 0, y: 0 }, max: { x: 1000, y: 1000 } } },
);
const sheetsOf = (model: ModelState, viewId: string) => (documentIndex(model).placementsByView.get(viewId) ?? []).map((vp) => vp.sheetId);
const listed = (model: ModelState, sheetId: string) => {
  const sheet = model.elements[sheetId];
  return sheet?.kind === "sheet" ? sheet.viewIds : [];
};

describe("where a view is placed", () => {
  it("prints a chart on several sheets, and keeps it on the others when it leaves one", () => {
    const two = done(base(), place("chart", 1), place("chart", 2));
    expect(sheetsOf(two, "chart")).toEqual(["s1", "s2"]);
    expect([listed(two, "s1"), listed(two, "s2")]).toEqual([["chart"], ["chart"]]);
    const print = (sheetId: string) => JSON.stringify(buildSheetSceneFor(two, sheetId, { projectName: "P" }).primitives);
    for (const sheetId of ["s1", "s2"]) expect(print(sheetId)).toContain("TYPED VALUES");

    const one = done(two, { type: "remove_viewport", viewportId: "chart-1" });
    expect(sheetsOf(one, "chart")).toEqual(["s2"]);
    expect([listed(one, "s1"), listed(one, "s2")]).toEqual([[], ["chart"]]);
    expect(viewPlacement(documentIndex(one), "chart")?.id).toBe("chart-2");
  });

  it("resizes a chart on every sheet it is on", () => {
    const two = done(base(), place("chart", 1), place("chart", 2), { type: "resize_viewport", viewportId: "chart-1", size: { x: 300, y: 180 } });
    for (const id of ["chart-1", "chart-2"]) expect((two.elements[id] as Viewport).size).toEqual({ x: 300, y: 180 });
  });

  it("refuses the same sheet twice, and a second sheet for a view that callouts refer to", () => {
    const placed = done(base(), place("chart", 1), place("detail", 1));
    expect(why(placed, place("chart", 1, "again"))).toBe('View "Loads" is already on sheet G-101. Move it there instead, or duplicate it to show it twice.');
    expect(why(placed, place("detail", 2))).toMatch(/already on sheet G-101\. A view goes on one sheet/);
  });

  it("waits until everyone on the model can read a second placement", () => {
    const placed = done(base(), place("chart", 1));
    expect(why(placed, place("chart", 2), (feature) => feature !== "views:placements")).toMatch(/older version/);
    expect(run(base(), place("chart", 1), (feature) => feature !== "views:placements").ok).toBe(true);
  });

  it("names every sheet before deleting a view, then takes it off all of them", () => {
    const placed = done(base(), place("chart", 1), place("chart", 2), place("chart", 3));
    expect(why(placed, { type: "delete_view", viewId: "chart" })).toMatch(/placed on sheets G-101, G-102 and G-103/);
    const gone = done(placed, { type: "delete_view", viewId: "chart", placed: "remove_from_sheet" });
    expect(sheetsOf(gone, "chart")).toEqual([]);
    for (const sheetId of ["s1", "s2", "s3"]) expect(listed(gone, sheetId)).toEqual([]);
  });

  it("keeps the same index step by step as from scratch", () => {
    const steps = [place("chart", 1), place("chart", 2), place("detail", 1), { type: "move_viewport", viewportId: "chart-2", center: { x: 300, y: 300 } }, { type: "remove_viewport", viewportId: "chart-1" }, place("chart", 3)];
    let model = base();
    documentIndex(model);
    for (const step of steps) {
      const next = done(model, step); // the edit carries the index forward
      const fresh = documentIndex({ ...next, elements: { ...next.elements } });
      const plain = (index: ReturnType<typeof documentIndex>) => [...index.placementsByView].map(([id, list]) => `${id}: ${list.map((vp) => `${vp.id}@${vp.center.x}`).sort().join()}`).sort();
      expect(plain(documentIndex(next))).toEqual(plain(fresh));
      model = next;
    }
  });

  it("merges a branch that puts a chart on another sheet, and stops one that repeats a drawing", () => {
    const model = done(base(), place("chart", 1), place("detail", 1));
    const viewport = (id: string) => model.elements[id] as Viewport;
    const view = (id: string) => model.elements[id] as ViewElement;
    const copy = (id: string, sheetId: string) => ({ ...viewport(id), id: "new", sheetId }) as Viewport;
    const clash = (id: string, viewId: string, sheetId: string) => findDuplicateOrOverlappingViewport(copy(id, sheetId), view(viewId), [viewport("chart-1"), viewport("detail-1")], (v) => view(v))?.reason ?? null;
    expect(clash("chart-1", "chart", "s2")).toBeNull();
    expect(clash("chart-1", "chart", "s1")).toBe("same_view");
    expect(clash("detail-1", "detail", "s2")).toBe("same_view");
  });
});
