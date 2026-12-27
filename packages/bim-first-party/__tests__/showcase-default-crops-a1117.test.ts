/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase A-1117: a section and a plan created with no crop frame what they
 * draw. The section reaches past the top deck 34'-6" up; the plan of a level
 * with nothing on it frames the grid lines passing through, far from the
 * project's origin.
 *
 * Fails on the previous code: the section stopped at 30 ft, through the top
 * storey, and the plan took a 60 x 60 ft box at the origin with none of the
 * decks' grid in it.
 */
import { buildSheetSceneFor, buildViewScene, visibleViewLevelElements, isKind, sceneToSvg, sheetProof, sheetViewportOverhangs, type ModelState } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel } from "../src/seed";
import { DEFAULT_CROP_CENTRE, DEFAULT_CROP_GROUP, DEFAULT_CROP_GRID_RADIUS_FT, DEFAULT_CROP_PLAN, DEFAULT_CROP_SECTION, DEFAULT_CROP_SHEET, DEFAULT_CROP_TOP_FT } from "../src/seed/showcase-default-crops";

const FT = 304.8;
const model: ModelState = createShowcaseDemoModel("showcase-a1117");

function crop(id: string) {
  const v = model.elements[id];
  if (!v || !isKind(v, "view")) throw new Error(`A-1117 has no ${id}`);
  return { min: v.cropMin, max: v.cropMax };
}

const texts = (id: string) => buildViewScene(model, id).scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));

it("frames the section from below Level 1 to past the top deck", () => {
  const c = crop(DEFAULT_CROP_SECTION);
  expect(c.min.y).toBeCloseTo(-0.5 * FT, 0);
  expect(c.max.y).toBeCloseTo((DEFAULT_CROP_TOP_FT + 10) * FT, 0);
  // Each grid line the cut crosses prints its head over the top deck.
  expect(texts(DEFAULT_CROP_SECTION)).toEqual(expect.arrayContaining(["DQ2", "DQ3", "DQ4"]));
});

it("frames the plan of an empty level around the grid lines passing through it", () => {
  const plan = model.elements[DEFAULT_CROP_PLAN];
  if (!plan || !isKind(plan, "view")) throw new Error("Missing plan");
  expect(plan.props?.level).toBe("L1 Ceiling");
  expect(visibleViewLevelElements(model, plan).filter(el => el.partition?.level === plan.props?.level && el.partition?.zone !== "documents")).toEqual([]);
  const c = crop(DEFAULT_CROP_PLAN);
  const reach = (DEFAULT_CROP_GRID_RADIUS_FT + 10) * FT;
  expect(c.min.x).toBeCloseTo(DEFAULT_CROP_CENTRE.x - reach, 0);
  expect(c.max.y).toBeCloseTo(DEFAULT_CROP_CENTRE.y + reach, 0);
  // Every grid line has a head at both ends, inside the frame.
  const heads = texts(DEFAULT_CROP_PLAN).filter((t) => /^DQ\d$/.test(t));
  expect(heads.sort()).toEqual(["DQ1", "DQ1", "DQ2", "DQ2", "DQ3", "DQ3", "DQ4", "DQ4"]);
});

it("states both crops as they were saved, with its labels clear", () => {
  // Notes print their spaces as no-break spaces.
  const page = sceneToSvg(buildSheetSceneFor(model, DEFAULT_CROP_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
  expect(page).toContain("A-1117");
  expect(page).toContain("44'-6");
  expect(page).toContain("88'-0");
  expect(sheetViewportOverhangs(model, DEFAULT_CROP_SHEET)).toEqual([]);
  expect(sheetProof(model, DEFAULT_CROP_SHEET, { labelsOnly: true }).findings.filter((f) => f.kind === "collision")).toEqual([]);
});

it("keeps the demonstration decks and shaft out of campus schedules", () => {
  for (const viewId of ["view-sched-walls", "view-sched-campus-takeoff", "view-quantity-handoff"]) {
    const view = model.elements[viewId];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`Missing schedule ${viewId}`);
    const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId, revision: model.revision }).rows();
    const ids = rows.rowElementIds?.flat() ?? rows.elementIds;
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => model.elements[id]?.groupId === DEFAULT_CROP_GROUP)).toEqual([]);
  }
});
