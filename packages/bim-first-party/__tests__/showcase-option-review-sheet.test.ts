/** @jest-environment node */
import { buildSheetSceneFor, executeCommand, sceneToSvg, sheetProof, sheetViewportOverhangs, type ModelState } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel, showcaseInUnits } from "../src/seed";
import {
  OPTION_REVIEW_3D, OPTION_REVIEW_AREAS, OPTION_REVIEW_NOTE, OPTION_REVIEW_PLAN, OPTION_REVIEW_ROOMS, OPTION_REVIEW_SHEET, OPTION_REVIEW_SOUTH,
} from "../src/seed/showcase-option-review-sheet";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-option-review-sheet");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, OPTION_REVIEW_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

describe("G-979 one design option on a draft review sheet (#2353)", () => {
  it("is one sheet with a plan, the south elevation, a 3D view and the areas schedule", () => {
    expect(model.elements[OPTION_REVIEW_SHEET]).toMatchObject({ kind: "sheet", number: "G-979" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-979")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && e.sheetId === OPTION_REVIEW_SHEET).map((e) => (e as { viewId: string }).viewId);
    expect(placed.sort()).toEqual([OPTION_REVIEW_3D, OPTION_REVIEW_AREAS, OPTION_REVIEW_PLAN, OPTION_REVIEW_SOUTH].sort());
    expect(model.elements[OPTION_REVIEW_PLAN]).toMatchObject({ kind: "view", viewType: "floor_plan" });
    expect(model.elements[OPTION_REVIEW_SOUTH]).toMatchObject({ kind: "view", viewType: "elevation" });
    expect(model.elements[OPTION_REVIEW_3D]).toMatchObject({ kind: "view", viewType: "three_d" });
  });

  it("lists only the four reviewed rooms on the areas schedule, read from the model", () => {
    const view = model.elements[OPTION_REVIEW_AREAS];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("Missing the G-979 areas schedule.");
    const added = executeCommand(model, { type: "create_space", spaces: [{
      spaceId: "upper-103", levelId: "L2", number: "103", name: "UPSTAIRS",
      outline: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 4000 }, { x: 0, y: 4000 }],
    }] });
    if (!added.ok) throw new Error(added.error.message);
    const rows = openScheduleWithFallback(added.model, view.props.scheduleV2, { viewId: view.id, revision: added.model.revision }).rows();
    expect([...(rows.rowElementIds?.flat() ?? rows.elementIds)].sort()).toEqual([...OPTION_REVIEW_ROOMS]);
  });

  it("fits its sheet with no labels colliding", () => {
    expect(sheetViewportOverhangs(model, OPTION_REVIEW_SHEET)).toEqual([]);
    expect(sheetProof(model, OPTION_REVIEW_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
  });

  it("keeps the source CAD section and its imperial labels off the metric elevation", () => {
    const metric = showcaseInUnits(model, "metric");
    expect(metric.elements["cad-arch-sec-ew"]).toMatchObject({ kind: "drawing_underlay", placement: { viewId: "view-sec-ew" } });
    expect(sheetProof(metric, OPTION_REVIEW_SHEET, { projectName: "Showcase" }).counts.unit_leak).toBe(0);
  });

  it("prints the draft note saying the Showcase sheet is not tied to a saved option", () => {
    expect(model.elements[OPTION_REVIEW_NOTE]).toMatchObject({ kind: "drawing_item", ownerId: OPTION_REVIEW_SHEET });
    const svg = print(model);
    expect(svg).toContain("DRAFT, NOT TIED TO A SAVED OPTION");
    expect(svg).toContain("LIVE VIEWS");
    expect(svg).toContain("RECEPTION &amp; BREAK");
  });
});
