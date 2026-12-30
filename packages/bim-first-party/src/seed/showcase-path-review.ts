// SPDX-License-Identifier: Apache-2.0
import { quantityRun, measuredRuns, unitSystemOf, type Command, type ModelState } from "@permitzip/bim-kernel";
import { measure } from "@permitzip/bim-units";
import { IMPORT_LANDXML_SURFACES, reviewPaths, type PathInput, type PathReview } from "@permitzip/bim-pack-civil";

/**
 * C-149: a main walk and its branch over ground that starts level and then rises (#219), on a test pad of their own.
 * The note is read from the model, as `civil.pathReview` reads it. The limits are made up for the drawing.
 */
export const PATH_REVIEW_SHEET = "sheet-c149";
// Stay west of the G-937 fittings study and beyond the G-917 floor search.
const SURFACE = "gs-c149-ground", GROUP = "group-c149", E0 = 720, N0 = 410;
const PAVING = { main: "slab-c149-main", branch: "slab-c149-branch" } as const;

// Level for 10 m, then up 0.8 m in the next 10 m. LandXML is N, E, Z.
const GROUND = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces><Surface name="C149 Ground"><Definition surfType="TIN"><Pnts>
<P id="1">${N0} ${E0} 0</P><P id="2">${N0} ${E0 + 10} 0</P><P id="3">${N0} ${E0 + 20} 0.8</P>
<P id="4">${N0 + 14} ${E0 + 20} 0.8</P><P id="5">${N0 + 14} ${E0 + 10} 0</P><P id="6">${N0 + 14} ${E0} 0</P>
</Pnts><Faces><F>1 2 5</F><F>1 5 6</F><F>2 3 4</F><F>2 4 5</F></Faces></Definition></Surface></Surfaces></LandXML>`;

const at = (x: number, y: number) => ({ x: (E0 + x) * 1000, y: (N0 + y) * 1000 });
const PATHS: readonly PathInput[] = [
  { id: "Main walk", line: [at(1, 4), at(10, 4), at(18, 4)], widthMm: 1800 },
  { id: "Branch", line: [at(6, 4), at(6, 13)], widthMm: 1500 },
];
const LIMITS = { runningPct: 5, crossPct: 2, widthMm: 1500, source: "made up for this sheet" };

const pave = (elementId: string, x0: number, y0: number, x1: number, y1: number, mark: string): Command => ({
  type: "create_element", elementId, classId: "civil.site_surface", kind: "slab", levelId: "L1",
  placement: { kind: "area", outline: [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)] }, baseOffsetMm: 100, size: { thicknessMm: 100 }, values: { mark },
});

export function showcasePathReview(): readonly Command[] {
  return [
    { type: "create_group", groupId: GROUP, name: "C-149 Walks", defaultVisibility: "hide" },
    { type: IMPORT_LANDXML_SURFACES, landXml: GROUND, levelId: "L1", roles: { "C149 Ground": "existing" } },
    pave(PAVING.main, 1, 3.1, 18, 4.9, "WALK"),
    // Stops 2 m short of the branch's far end.
    pave(PAVING.branch, 5.25, 4.9, 6.75, 11, "WALK"),
    { type: "assign_elements_to_group", ids: [SURFACE, ...Object.values(PAVING)], groupId: GROUP },
    {
      type: "create_view", viewId: "view-c149", name: "A walk and its branch", viewType: "floor_plan", crop: { min: at(-1, -1), max: at(21, 15) },
      props: { discipline: "civil", level: "Level 1", scale: 50, viewBottomMm: -3000, groupDisplay: { [GROUP]: "show" }, civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false } },
    },
    { type: "create_sheet", sheetId: PATH_REVIEW_SHEET, number: "C-149", name: "WALKS AGAINST GRADE", discipline: "civil", group: "Civil", sortOrder: 149 },
    { type: "place_viewport", viewportId: "vp-c149", sheetId: PATH_REVIEW_SHEET, viewId: "view-c149", center: { x: 385, y: 190 }, scale: 50, title: "none" },
  ] as Command[];
}

export function readShowcasePaths(model: ModelState): PathReview {
  const got = reviewPaths(model, { surfaceId: SURFACE, paths: PATHS, pavingIds: Object.values(PAVING), limits: LIMITS });
  if ("refused" in got) throw new Error(`Showcase: ${got.refused}`);
  return got;
}

export function showcasePathReviewNote(model: ModelState): Command {
  const review = readShowcasePaths(model), units = unitSystemOf(model);
  const area = (mm2: number) => quantityRun(measure("area", mm2 / 1e6, "m2"), units);
  const loose = review.ends.filter((e) => e.joins.length === 0).map((e) => `${e.path} ${e.end}`);
  return {
    type: "create_text_note", itemId: "note-c149", ownerId: PATH_REVIEW_SHEET, at: { x: 45, y: 375 }, width: 640, textSize: 3.5,
    paragraphs: [
      { runs: [{ text: "TWO WALKS AGAINST THE GROUND AND THEIR PAVING", bold: true }] },
      { runs: [{ text: `Limits, ${LIMITS.source}: ${LIMITS.runningPct}% along, ${LIMITS.crossPct}% across and ` }, ...measuredRuns`${LIMITS.widthMm}`, { text: " wide." }] },
      ...review.legs.map((leg) => ({ runs: [
        { text: `${leg.path}, length ${leg.leg}: `, bold: true },
        { text: `${leg.running?.pct ?? "?"}% along and ${leg.cross?.pct ?? "?"}% across at most. ${leg.status === "within_limits" ? "Within the limits." : leg.status === "over_a_limit" ? "Over a limit." : "Part of it can't be measured."}` },
        ...(leg.notPavedMm2 ? [{ text: " " }, area(leg.notPavedMm2), { text: " has no paving." }] : []),
      ] })),
      { runs: [{ text: `The branch joins the main walk. Loose ends: ${loose.join(", ")}. Paving: ` }, area(review.paving.reduce((sum, p) => sum + p.areaMm2, 0)), { text: "." }] },
      { runs: [{ text: "Landings, ramps, rails and curb ramps aren't read, so this isn't an accessibility finding. Run civil.pathReview after edits." }] },
    ],
  } as Command;
}
