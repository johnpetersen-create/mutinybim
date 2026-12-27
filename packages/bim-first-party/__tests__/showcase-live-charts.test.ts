/**
 * @jest-environment node
 *
 * G-032 (#2505): three charts that follow the campus Room Schedule and one typed
 * chart that says so, on a sheet that prints with nothing refused or clipped.
 */
import { buildSheetSceneFor, evaluateChart, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { LIVE_CHARTS, LIVE_CHARTS_SHEET, REPEATED_CHART_SHEET } from "../src/seed/showcase-live-charts";

describe("Showcase G-032 live charts", () => {
  const model = createShowcaseDemoModel("showcase-live-charts");
  const drawing = (m: ModelState, id: string) => {
    const view = m.elements[id];
    if (view?.kind !== "view" || !view.props?.chart) throw new Error(`${id} is not a chart`);
    const result = evaluateChart(m, view.props.chart);
    if ("refused" in result) throw new Error(result.refused);
    return result.drawing;
  };
  const totalAreaM2 = (m: ModelState) => drawing(m, LIVE_CHARTS.area).series.flatMap((s) => s.points).reduce((sum, p) => sum + (p?.x ?? 0), 0);

  it("draws every chart, and only the typed one says it is typed", () => {
    expect(totalAreaM2(model)).toBeGreaterThan(100);
    expect(drawing(model, LIVE_CHARTS.people).barsLieDown).toBe(true);
    expect(drawing(model, LIVE_CHARTS.density).series.length).toBeGreaterThan(1);
    expect(drawing(model, LIVE_CHARTS.area).statuses).toEqual([]);
    expect(drawing(model, LIVE_CHARTS.profile).statuses).toEqual([{ kind: "typed" }]);
    const text = JSON.stringify(buildSheetSceneFor(model, LIVE_CHARTS_SHEET, { projectName: "Showcase" }));
    expect(text).toContain("TYPED VALUES");
    expect(text).not.toContain("CAN'T BE DRAWN");
  });

  it("follows the rooms", () => {
    const rooms = Object.values(model.elements).flatMap((e) => (e.kind === "space" ? [e.id] : []));
    const gone = new Set<string>(rooms.slice(0, rooms.length / 2));
    const fewer: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => !gone.has(id))) };
    expect(totalAreaM2(fewer)).toBeLessThan(totalAreaM2(model));
  });

  it("prints one chart the same on both of its sheets", () => {
    const bars = (sheetId: string) => buildSheetSceneFor(model, sheetId, { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" && /^[\d,]+$/.test(p.text) ? [p.text] : []));
    const again = bars(REPEATED_CHART_SHEET);
    expect(again.length).toBeGreaterThan(5);
    expect(bars(LIVE_CHARTS_SHEET)).toEqual(expect.arrayContaining(again));
  });

  it.each([LIVE_CHARTS_SHEET, REPEATED_CHART_SHEET])("fits its sheet: %s", (sheetId) => {
    expect(sheetProof(model, sheetId)).toMatchObject({ findings: [] });
  });
});
