/** @jest-environment node */
import { buildSheetSceneFor, drawingCaps, evaluateFormSchedule, executeCommand, sceneToSvg, sheetProof, supportAnchorPoints, type ModelState } from "@permitzip/bim-kernel";
import { layoutBasisOf, layoutPointFromSite, readLayoutPoints } from "@permitzip/bim-kernel/formats";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed/showcase";
import { LAYOUT_POINTS_SHOWCASE_SHEET, LAYOUT_POINTS_SHOWCASE_VIEW } from "../src/seed/showcase-layout-points";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-layout-points");
}, 300_000);

function table(m: ModelState) {
  const view = m.elements[LAYOUT_POINTS_SHOWCASE_VIEW];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error("Missing layout form.");
  return evaluateFormSchedule(m, view.props.formSchedule);
}

function rowsOf(m: ModelState) {
  const { grid } = table(m);
  const width = grid.splitAt;
  if (!width) throw new Error("Expected two columns of layout points.");
  return [0, width].flatMap(i => grid.rows.filter(row => row[i]).map(row => ({
    name: row[i], code: row[i + 1], northing: row[i + 2], easting: row[i + 3], elevation: row[i + 4],
  })));
}

describe("G-945 layout points", () => {
  it("puts G-945 in the sheet list once, with both halves of its table on it", () => {
    expect(model.elements[LAYOUT_POINTS_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-945", title: "LAYOUT POINTS" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-945")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === LAYOUT_POINTS_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([LAYOUT_POINTS_SHOWCASE_VIEW]);
    const svg = sceneToSvg(buildSheetSceneFor(model, LAYOUT_POINTS_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("NORTHING");
    expect(svg).toContain("EPSG:2283");
    // A clipped name can give two different holes the same printed label.
    // Use the drawing's casing rules for a field key ending with a unit symbol (-ns).
    for (const { name } of rowsOf(model)) {
      if (!name) throw new Error("A listed layout point has no name");
      expect(svg).toContain(`>${drawingCaps(name)}<`);
    }
  });

  it("lists every Level 1 grid intersection, sleeve and ceiling anchor with the coordinates the point file writes", () => {
    const rows = rowsOf(model);
    const names = rows.map((r) => r.name);
    for (const n of ["A-1", "A-4", "C-1", "C-4", "wc-core-1-1", "gas-opening-w-l1-core", "SF-WO-1", "SF-WO-2", "RS-1-A1", "RS-1-A2"]) expect(names).toContain(n);
    expect(new Set(names).size).toBe(names.length);
    // The main building's corner A-1 is the project base point: site 0, 0 at the saved 102 ft NAVD88.
    expect(rows.find((r) => r.name === "A-1")).toMatchObject({ code: "grid", northing: "0.0000", easting: "0.0000", elevation: (102 * 304.8 / (1_200_000 / 3937)).toFixed(4) });
    // Each printed row reads back to its model point within 0.1 mm.
    const found = layoutBasisOf(model);
    if ("problem" in found) throw new Error(found.problem);
    expect(found.basis).toMatchObject({ crsCode: "EPSG:2283", linearUnit: "ftUS", gridScaleFactor: 0.99995 });
    const { points } = readLayoutPoints(model, { levelId: "L1", gridIntersections: true, sleeves: true, anchors: true });
    expect(rows).toHaveLength(points.length);
    const { rowIds } = table(model).grid;
    expect(rowIds.flat().sort()).toEqual(points.flatMap(p => p.sourceIds).sort());
    expect(rowIds.flat().every(id => ["grid", "opening", "part", "slab", "beam"].includes(model.elements[id]?.kind ?? ""))).toBe(true);
    for (const [i, r] of rows.entries()) {
      const back = layoutPointFromSite(found.basis, { northing: Number(r.northing), easting: Number(r.easting), elevation: Number(r.elevation) });
      const p = points[i]!;
      expect([r.name, r.code]).toEqual([p.name, p.code]);
      expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(0.1);
    }
  });

  it("lists RS-1's two drill holes as E-105 rings them, at the Level 2 slab underside", () => {
    const anchors = rowsOf(model).filter((r) => r.code === "anchor");
    expect(anchors.map((r) => r.name)).toEqual(["RS-1-A1", "RS-1-A2"]);
    const kernel = supportAnchorPoints(model, { levelIds: ["L1"] }).points;
    const found = layoutBasisOf(model);
    if ("problem" in found) throw new Error(found.problem);
    for (const [i, r] of anchors.entries()) {
      const back = layoutPointFromSite(found.basis, { northing: Number(r.northing), easting: Number(r.easting), elevation: Number(r.elevation) });
      const at = kernel[i]!.at;
      expect(Math.hypot(back.x - at.x, back.y - at.y, back.z - at.z)).toBeLessThan(0.1);
    }
  });

  it("fits the complete survey table including the warehouse axes in both unit systems", () => {
    const { points } = readLayoutPoints(model, { levelId: "L1", gridIntersections: true, sleeves: true });
    expect(points.filter((p) => p.sourceIds.some((id) => id.startsWith("a1120-grid-")))).toHaveLength(15);
    for (const units of ["imperial", "metric"] as const) {
      const current = showcaseInUnits(model, units);
      expect(sheetProof(current, LAYOUT_POINTS_SHOWCASE_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
    }
  });

  it("updates both the printed basis and coordinates after a survey edit", () => {
    const moved = executeCommand(model, { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 304800, northSouth: 0, elevation: 0 } });
    if (!moved.ok) throw new Error(moved.error.message);
    const expected = (304800 / (1_200_000 / 3937)).toFixed(4);
    expect(rowsOf(moved.model).find(r => r.name === "A-1")?.easting).toBe(expected);
    expect(table(moved.model).footer).not.toBe(table(model).footer);
    expect(sceneToSvg(buildSheetSceneFor(moved.model, LAYOUT_POINTS_SHOWCASE_SHEET, { projectName: "Showcase" }))).toContain(expected);
  });
});
