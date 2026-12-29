/**
 * @jest-environment node
 *
 * C-129 (#2283): the C-120 site safety zones period by period over the 4D
 * schedule. Excavation E-1 follows E&SC Stage 1, so the table shows it start
 * and end with the stage; moving the stage moves the zone, and undo restores
 * the print exactly.
 */
import { drawingCaps } from "@permitzip/bim-kernel";
import {
  buildSheetSceneFor, evaluateFormSchedule, planCommit, readSiteZones, sceneToSvg, sheetProof, siteZoneSeries, withUpgradePolicy,
  type Changeset, type Command, type ModelState,
} from "@permitzip/bim-kernel";
import { copyOfShowcase, showcaseInUnits } from "../src/seed";
import { SITE_SAFETY_EXCAVATION_STAGE, SITE_SAFETY_EXCAVATION_ZONE, SITE_SAFETY_SERIES_SHEET, SITE_SAFETY_SERIES_VIEW } from "../src/seed/showcase-site-safety-series";

let model: ModelState;
beforeAll(() => {
  model = copyOfShowcase("showcase-site-safety-series");
}, 300_000);

const print = (m: ModelState) => sceneToSvg(buildSheetSceneFor(m, SITE_SAFETY_SERIES_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
const actor = { id: "c129-test", name: "Site safety series test", kind: "human" } as const;
const commit = (head: ModelState, command: Command, history: readonly Changeset[] = []) => {
  const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
    idempotencyKey: `c129-${command.type}`, baseRevision: head.revision, actor, command,
  }, () => "2026-12-28T12:00:00.000Z", history));
  if (!result.ok) throw new Error(result.error.message);
  return result;
};

function rowsOf(m: ModelState) {
  const view = m.elements[SITE_SAFETY_SERIES_VIEW];
  if (view?.kind !== "view" || !view.props?.formSchedule) throw new Error("Missing C-129 form.");
  const { grid, problem } = evaluateFormSchedule(m, view.props.formSchedule);
  if (problem) throw new Error(problem);
  return grid.rows.map((r) => ({ from: r[0], until: r[1], stages: r[2], count: r[3], starts: r[4], ends: r[5] }));
}

describe("Showcase C-129: site safety zones by stage", () => {
  it("is one civil sheet with one live table and its note", () => {
    expect(model.elements[SITE_SAFETY_SERIES_SHEET]).toMatchObject({ kind: "sheet", number: "C-129", title: "SITE SAFETY ZONES BY STAGE" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "C-129")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === SITE_SAFETY_SERIES_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([SITE_SAFETY_SERIES_VIEW]);
    const svg = print(model);
    for (const w of ["STAGES ON SITE", "STARTS", "Excavation E-1 edge", "E&SC Stage 1", "Tower crane TC-1 swing", "EPSG:2283"]) expect(svg).toContain(drawingCaps(w).replaceAll("&", "&amp;"));
  });

  it("starts and ends the excavation with E&SC Stage 1 and the crane with its own window, as the series reads them", () => {
    const rows = rowsOf(model);
    const { features } = readSiteZones(model);
    expect(rows).toHaveLength(siteZoneSeries(model, features).length);
    expect(rows[0]).toMatchObject({ from: "START", until: "2026-03-31", stages: "NONE", count: "5", ends: "—" });
    expect(rows[1]).toMatchObject({ from: "2026-04-01", until: "2026-06-15", stages: "E&SC Stage 1 — Initial Clearing & Grading", count: "6", starts: "Excavation E-1 edge" });
    expect(rows[2]).toMatchObject({ from: "2026-06-16", count: "5", ends: "Excavation E-1 edge" });
    expect(rows.find((r) => r.starts === "Tower crane TC-1 swing")).toMatchObject({ from: "2027-03-01" });
    expect(rows[rows.length - 1]).toMatchObject({ from: "2027-10-01", until: "ON", stages: "NONE", ends: "Tower crane TC-1 swing" });
    // Milestones are dates, not work on site.
    expect(rows.some((r) => (r.stages ?? "").includes("Milestone"))).toBe(false);
  });

  it("fits its sheet in both unit systems", () => {
    for (const units of ["imperial", "metric"] as const) {
      expect(sheetProof(showcaseInUnits(model, units), SITE_SAFETY_SERIES_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
    }
  });

  it("follows the stage: moving E&SC Stage 1 moves the excavation zone, and undo restores the print exactly", () => {
    const before = print(model);
    const { model: moved, changeset } = commit(model, { type: "edit_construction_stage", stageId: SITE_SAFETY_EXCAVATION_STAGE, plannedStart: "2026-04-15", plannedFinish: "2026-06-30" } as Command);
    expect(readSiteZones(moved).features.find((f) => f.id === SITE_SAFETY_EXCAVATION_ZONE)?.window).toEqual({ from: "2026-04-15", to: "2026-06-30" });
    expect(rowsOf(moved).find((r) => r.starts === "Excavation E-1 edge")).toMatchObject({ from: "2026-04-15" });
    expect(print(moved)).not.toBe(before);
    const { model: restored } = commit(moved, { type: "undo", revision: changeset.revision }, [changeset]);
    expect(print(restored)).toBe(before);
  });
});
