// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, measuredRuns, mixPoints, pathPoints, type Command, type Vec2 } from "@permitzip/bim-kernel";
import { LANDSCAPE_PART_TYPE_ID } from "@permitzip/bim-pack-civil";

/** C-142 (#218): two rows of plants beside a bent walk, as `civil.plantingAlong` places them, and the mulch for a bed. */
export const PLANTING_ALONG_SHEET = "sheet-c142";
const FT = 304.8;
const at = (x: number, y: number): Vec2 => ({ x: Math.round((1000 + x) * FT), y: Math.round((-2300 + y) * FT) });
const PLAN = "view-c142-plan", WALK = "c142-walk", BED = "c142-bed", GROUP = "c142-planting";
const PATH = [at(0, 0), at(40, 0), at(64, 18)];
const SPACING_FT = 8, OFFSET_FT = 5, END_FT = 4, DEPTH_IN = 3;
/** Weights and sizes are made up for the drawing. */
const MIX = [
  { key: "PW-1", weight: 2, typeId: LANDSCAPE_PART_TYPE_ID.ornamentalGrass, heightFt: 3 },
  { key: "PW-2", weight: 1, typeId: LANDSCAPE_PART_TYPE_ID.tropicalShrub, heightFt: 4 },
] as const;

export function showcasePlantingAlong(): readonly Command[] {
  const walked = pathPoints({ path: PATH, sides: ["left", "right"], offsetMm: OFFSET_FT * FT, spacingMm: SPACING_FT * FT, endSetbackMm: END_FT * FT, maxPoints: 60 });
  if (!walked.ok) throw new Error(`Showcase: ${walked.problem}`);
  const places = walked.points.filter((p) => !p.nearPath);
  const mixed = mixPoints(places.map((p) => ({ id: `c142-${p.side}-${p.number}`, at: p.at })), MIX, 1);
  if (!mixed.ok) throw new Error(`Showcase: ${mixed.problem}`);
  const plants = places.map((p, i) => ({ id: `c142-${p.side}-${p.number}`, at: p.at, key: mixed.keys[i] }));
  const bedFt = { w: 24, d: 6 };
  const cubicYards = (bedFt.w * bedFt.d * (DEPTH_IN / 12)) / 27;
  return [
    // The walk's own surface: 6 ft wide, mitred at its bend.
    { type: "create_element", kind: "slab", elementId: WALK, levelId: "L1", classId: "civil.site_surface", size: { thicknessMm: 100 }, placement: { kind: "area", outline: [at(0, -3), at(41, -3), at(65.8, 15.6), at(62.2, 20.4), at(39, 3), at(0, 3)] }, values: { mark: "WALK" } },
    { type: "create_element", kind: "slab", elementId: BED, levelId: "L1", classId: "civil.site_surface", size: { thicknessMm: 75 }, placement: { kind: "area", outline: [at(4, 9), at(4 + bedFt.w, 9), at(4 + bedFt.w, 9 + bedFt.d), at(4, 9 + bedFt.d)] }, values: { mark: "MULCH BED", "material.id": "civil.groundcover" } },
    ...MIX.flatMap((kind): Command[] => {
      const its = plants.filter((p) => p.key === kind.key);
      const partType = builtinPartType(kind.typeId)?.definition;
      if (!partType) throw new Error(`Showcase: the type ${kind.typeId} is missing.`);
      return [
        ...its.map((p): Command => ({ type: "place_part", partId: p.id, typeId: kind.typeId, partType, levelId: "L1", discipline: "civil", position: p.at, offsetMm: 0, rotationDeg: 0, mark: kind.key, values: { plant_height: kind.heightFt * FT } })),
        // Not classed as project plants, so C-104's plant schedule and spread note leave this sample out.
      ];
    }),
    { type: "create_group", groupId: GROUP, name: "C-142 Path planting", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: [WALK, BED, ...plants.map((p) => p.id)], groupId: GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Planting beside a walk", viewType: "floor_plan", crop: { min: at(-4, -10), max: at(72, 28) },
      props: { level: "Level 1", scale: 96, discipline: "civil", phaseId: "phase-2-data-center", phaseFilterId: "pf-complete", hiddenCategories: ["grids"], groupDisplay: { [GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: PLANTING_ALONG_SHEET, number: "C-142", name: "PLANTING BESIDE A WALK", discipline: "civil", group: "Civil", sortOrder: 142, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-c142-plan", sheetId: PLANTING_ALONG_SHEET, viewId: PLAN, center: { x: 150, y: 90 } },
    {
      type: "create_text_note", itemId: "note-c142", ownerId: PLANTING_ALONG_SHEET, at: { x: 22, y: 178 }, width: 300, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "PLANTS AT A SET SPACING BESIDE A WALK", bold: true }] },
        { runs: [{ text: `${plants.length} places, ` }, ...measuredRuns`${SPACING_FT * FT} apart along the walk and ${OFFSET_FT * FT} from its middle`, { text: `, shared ${MIX.map((k) => k.weight).join(" to ")}: ${MIX.map((k, i) => `${mixed.counts[i] ?? 0} of ${k.key}`).join(", ")}.` }] },
        { runs: [{ text: `${walked.points.length - places.length} more ${walked.points.length - places.length === 1 ? "place is" : "places are"} left empty where the bend brings the walk closer than that.` }] },
        { runs: [...measuredRuns`The bed is ${bedFt.w * FT} by ${bedFt.d * FT}. At ${DEPTH_IN * 25.4} deep it takes `, { text: `${cubicYards.toFixed(2)} cu yd of mulch.` }] },
        { runs: [{ text: "The plants, spacing and depth are made up. Run the example planting-along, or call civil.plantingAlong and civil.mulch." }] },
      ],
    },
  ];
}
