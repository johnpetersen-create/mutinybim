// SPDX-License-Identifier: Apache-2.0
import { areaText, measuredRuns, unitSystemOf, type Command, type ModelState } from "@permitzip/bim-kernel";
import { IMPORT_LANDXML_SURFACES, reviewAreaGround, type AreaGroundReview } from "@permitzip/bim-pack-civil";

/**
 * C-143: two flat ground-cover beds against a bank that rises 1 in 4 (#256), on a test pad of their own east of the
 * campus. Bed B runs past the edge of the survey. The note is read from the model, as `civil.areaGround` reads it.
 */
export const AREA_GROUND_SHEET = "sheet-c143";
export const AREA_GROUND_SURFACE = "gs-c143-bank";
export const AREA_GROUND_BEDS = { inside: "slab-c143-a", past: "slab-c143-b" } as const;
const GROUP = "group-c143", E0 = 700, N0 = 420; // Keep the study beyond the G-917 footprint check (61 m).

// 16 m by 10 m, its low edge 2 m below project zero. LandXML is N, E, Z.
const BANK = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces><Surface name="C143 Bank"><Definition surfType="TIN"><Pnts>
<P id="1">${N0} ${E0} -2</P><P id="2">${N0} ${E0 + 16} 2</P><P id="3">${N0 + 10} ${E0 + 16} 2</P><P id="4">${N0 + 10} ${E0} -2</P>
</Pnts><Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces></LandXML>`;

const bed = (elementId: string, east: number, topMm: number, mark: string): Command => ({
  type: "create_element", elementId, classId: "civil.site_surface", kind: "slab", levelId: "L1",
  placement: { kind: "area", outline: [[0, 3], [5, 3], [5, 7], [0, 7]].map(([x = 0, y = 0]) => ({ x: (E0 + east + x) * 1000, y: (N0 + y) * 1000 })) },
  baseOffsetMm: topMm, size: { thicknessMm: 152 }, values: { mark, "material.id": "civil.groundcover" },
});

export function showcaseAreaGround(): readonly Command[] {
  const view = (viewId: string, name: string): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan",
    crop: { min: { x: (E0 - 1) * 1000, y: (N0 - 1) * 1000 }, max: { x: (E0 + 20) * 1000, y: (N0 + 11) * 1000 } },
    props: { discipline: "civil", level: "Level 1", scale: 50, viewBottomMm: -3000, groupDisplay: { [GROUP]: "show" }, civilSite: { mode: "grading", maskBuildingInterior: false, showLegend: false } },
  });
  return [
    { type: "create_group", groupId: GROUP, name: "C-143 Beds on a bank", defaultVisibility: "hide" },
    { type: IMPORT_LANDXML_SURFACES, landXml: BANK, levelId: "L1", roles: { "C143 Bank": "existing" } },
    bed(AREA_GROUND_BEDS.inside, 3, 152, "BED A"),
    bed(AREA_GROUND_BEDS.past, 13, 1800, "BED B"),
    { type: "assign_elements_to_group", ids: [AREA_GROUND_SURFACE, ...Object.values(AREA_GROUND_BEDS)], groupId: GROUP },
    view("view-c143", "Two flat beds on a bank"),
    { type: "create_sheet", sheetId: AREA_GROUND_SHEET, number: "C-143", name: "GROUND COVER AGAINST GRADE", discipline: "civil", group: "Civil", sortOrder: 143 },
    { type: "place_viewport", viewportId: "vp-c143", sheetId: AREA_GROUND_SHEET, viewId: "view-c143", center: { x: 385, y: 200 }, scale: 50, title: "none" },
  ] as Command[];
}

export function showcaseAreaGroundNote(model: ModelState): Command {
  const read = (areaId: string): AreaGroundReview => {
    const r = reviewAreaGround(model, { areaId, surfaceId: AREA_GROUND_SURFACE });
    if ("refused" in r) throw new Error(`Showcase: ${r.refused}`);
    return r;
  };
  const units = unitSystemOf(model);
  const m2 = (v: number): string => areaText(v, units);
  const row = (name: string, r: AreaGroundReview) => {
    const { underside } = r;
    if (!underside) throw new Error(`Showcase: ${name} has no ground`);
    return { runs: [
      { text: `${name}: `, bold: true },
      { text: `${m2(r.planMm2)} in plan. The ground found under it is ${m2(r.ground.planMm2)} in plan and ${m2(r.ground.slopeMm2)} on the slope. ${r.missing.planMm2 > 0 ? `${m2(r.missing.planMm2)} has no ground under it. ` : ""}Its underside is up to ` },
      ...measuredRuns`${underside.highestMm}`, { text: " above the ground and up to " }, ...measuredRuns`${Math.max(0, -underside.lowestMm)}`, { text: " below it." },
    ] };
  };
  return {
    type: "create_text_note", itemId: "note-c143", ownerId: AREA_GROUND_SHEET, at: { x: 45, y: 350 }, width: 640, textSize: 3.5,
    paragraphs: [
      { runs: [{ text: "FLAT GROUND COVER ON A BANK THAT RISES 1 IN 4", bold: true }] },
      row("Bed A, on the left", read(AREA_GROUND_BEDS.inside)),
      row("Bed B, on the right", read(AREA_GROUND_BEDS.past)),
      { runs: [{ text: "Ground cover is drawn flat. This measures how it sits. It doesn't move the bed, fill in missing ground or count plants. Run civil.areaGround after edits." }] },
    ],
  } as Command;
}
