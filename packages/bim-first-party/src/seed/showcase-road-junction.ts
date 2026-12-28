// SPDX-License-Identifier: Apache-2.0
import { commandSchema, type Command } from "@permitzip/bim-kernel";
import { ROAD_JUNCTION_SHEET_ID } from "@permitzip/bim-pack-civil";

/** C-135: a side street joined to a through street, with the junction's own quantities. The widths, falls and radii are made up for the drawing. */
const FT = 304.8;
const at = (x: number, y: number) => ({ x: Math.round(x * FT), y: Math.round(y * FT) });
const ft = (n: number) => n * FT;

export const ROAD_JUNCTION_SHOWCASE = { sheet: "sheet-c135-junction", junction: "c135-junction", through: "c135-orchard", side: "c135-mill" } as const;
const PLAN = "view-c135-plan";
/** Annotations of other trades. */
const HIDDEN = ["grids", "electrical_devices", "electrical_equipment", "lighting_fixtures", "air_terminal", "run_labels", "part_marks"] as const;

const lane = (feet: number) => ({ use: "lane", widthMm: ft(feet), fallPct: 2, depthMm: ft(0.75), materialId: "civil.asphalt_paving" });
const EDGE = [
  { use: "curb", widthMm: ft(0.5), stepMm: ft(0.5), depthMm: ft(1.5), materialId: "civil.concrete_sidewalk" },
  { use: "verge", widthMm: ft(4), fallPct: -2, depthMm: ft(0.5), materialId: "civil.turf_lawn" },
  { use: "sidewalk", widthMm: ft(5), fallPct: -1.5, depthMm: ft(4 / 12), materialId: "civil.concrete_sidewalk" },
];
const road = (roadId: string, name: string, alignmentId: string, feet: number): Command => commandSchema.parse({ type: "civil.layout_road", roadId, name, alignmentId, left: [lane(feet), ...EDGE], right: [lane(feet), ...EDGE] });

export function showcaseRoadJunction(): readonly Command[] {
  return [
    commandSchema.parse({ type: "civil.create_alignment", id: "c135-orchard-line", name: "Orchard Street", levelId: "L1", points: [at(60, -2400), at(300, -2400)], profile: [{ stationMm: 0, elevationMm: 0 }, { stationMm: ft(240), elevationMm: ft(2.4) }] }),
    // It meets Orchard Street at 75 degrees.
    commandSchema.parse({ type: "civil.create_alignment", id: "c135-mill-line", name: "Mill Street", levelId: "L1", points: [at(180 - 130 * Math.cos((75 * Math.PI) / 180), -2400 - 130 * Math.sin((75 * Math.PI) / 180)), at(180, -2400)], profile: [{ stationMm: 0, elevationMm: ft(3) }, { stationMm: ft(130), elevationMm: ft(1) }] }),
    road(ROAD_JUNCTION_SHOWCASE.through, "Orchard Street", "c135-orchard-line", 12),
    road(ROAD_JUNCTION_SHOWCASE.side, "Mill Street", "c135-mill-line", 10),
    commandSchema.parse({ type: "civil.layout_junction", junctionId: ROAD_JUNCTION_SHOWCASE.junction, name: "Orchard at Mill", throughRoadId: ROAD_JUNCTION_SHOWCASE.through, sideRoadId: ROAD_JUNCTION_SHOWCASE.side, leftRadiusMm: ft(20), rightRadiusMm: ft(25) }),
    {
      type: "create_view", viewId: PLAN, name: "Orchard at Mill plan", viewType: "floor_plan", crop: { min: at(92, -2505), max: at(268, -2368) },
      props: { level: "Level 1", scale: 360, discipline: "civil", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: [...HIDDEN] },
    },
    { type: "create_sheet", sheetId: ROAD_JUNCTION_SHOWCASE.sheet, number: "C-135", name: "ROAD T-JUNCTION", discipline: "civil", group: "Civil", sortOrder: 129, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c135-plan", sheetId: ROAD_JUNCTION_SHOWCASE.sheet, viewId: PLAN, center: { x: 98, y: 84 } },
    {
      type: "create_text_note", itemId: "note-c135", ownerId: ROAD_JUNCTION_SHOWCASE.sheet, at: { x: 24, y: 172 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "TWO STREETS, JOINED ONCE", bold: true }] },
        { runs: [{ text: "Orchard Street's lanes run on. Its curb, verge and sidewalk open for Mill Street and turn each corner as their own elements. Mill Street stops at its mouth, and the paving between is one more element." }] },
        { runs: [{ text: "Move either centreline and the junction is worked out again. The areas of the two streets and the junction add up with nothing counted twice." }] },
        { runs: [{ text: "The radii are given, not assumed, and no road standard is checked. Run the example road-junction, or call civil.junction(ctx, spec)." }] },
      ],
    },
    { type: "add_field_block", itemId: "calc-c135-junction", sheetId: ROAD_JUNCTION_SHOWCASE.sheet, at: { x: 182, y: 20 }, textSize: 1.8, block: { template: "Road junction", subjectId: ROAD_JUNCTION_SHOWCASE.junction, title: "ORCHARD AT MILL (LIVE)", calc: { template: ROAD_JUNCTION_SHEET_ID } } },
  ];
}
