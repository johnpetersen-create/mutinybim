// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";
import { SHOWCASE_CEILING_LEVEL } from "./branch-merge-into-showcase";

/**
 * S-535: what carries a rafter on a stud wall. Two 2x4 stud walls, 12 in. on centre with double top plates, and two
 * 2x12 rafters at 4:12 across them. R-1's ends rest on the upper plate over a stud and come down through both plates on
 * it, so the gravity load path gives that stud the reaction. R-2's ends rest between two studs, which carry the plates on
 * both sides, so the check accepts the position and the load path shares each end between them by distance. U-1, a unit of
 * an assumed weight on R-2, gives it a load to share.
 *
 * At the high wall the rafters run 1 3/4 in. past the plate. Their undersides are 1 3/4 in. above it there and meet it
 * at its inner edge. That is a joint, and `struct.bearing_length` has nothing to report. Raise a rafter clear of the
 * plate, or lower the studs away from it, and it does.
 *
 * The rafters are drawn without a birdsmouth. No check here covers that cut, the uplift tie or the plate's crushing.
 *
 * Synthetic, in its own group, shown only on S-535.
 */

const FT = 304.8;
const IN = 25.4;
const X0 = 580_000;
const Y0 = 400_000;
/** Feet along x between the studs, and the four stations of each wall. */
const STUDS_FT = [0, 1, 2, 3] as const;
/** R-1 over the second stud of each wall, R-2 a third of the way from the third to the fourth, inches. */
const RAFTERS_IN = [12, 28] as const;
/** From the low wall's outer face, inches: the high wall's inner face. */
const HIGH_FACE_IN = 94.25;
const SLOPE = 1 / 3;
const LOW_PLATE_IN = 96;
/** The 4:12 line through the low plate's outer edge meets the high plate at its inner edge. */
const HIGH_PLATE_IN = LOW_PLATE_IN + HIGH_FACE_IN * SLOPE;
const PLATE_IN = 1.5;
const WALL_IN = 3.5;
/** A 2x12's 11 1/4 in., measured straight down. */
const RAFTER_IN = 11.25 * Math.hypot(1, SLOPE);
const PAST_PLATE_IN = 1.75;
const at = (xIn: number, yIn: number) => ({ x: X0 + xIn * IN, y: Y0 + yIn * IN });
const wood = { "material.id": "wood" };

const WALLS = [
  { key: "low", mark: "L", yIn: WALL_IN / 2, topIn: LOW_PLATE_IN },
  { key: "high", mark: "H", yIn: HIGH_FACE_IN + WALL_IN / 2, topIn: HIGH_PLATE_IN },
] as const;

export const RAFTER_PLATES_IDS = {
  footings: WALLS.map((w) => `s535-ftg-${w.key}`),
  studs: WALLS.flatMap((w) => STUDS_FT.map((x) => `s535-stud-${w.key}-${x}`)),
  plates: WALLS.flatMap((w) => ["lower", "upper"].map((p) => `s535-plate-${w.key}-${p}`)),
  rafters: ["s535-rafter-1", "s535-rafter-2"],
  units: ["s535-unit"],
} as const;
export const RAFTER_PLATES_SHEET = "sheet-s535-rafter-plates";
export const RAFTER_PLATES_GROUP = "group-s535-rafter-plates";
/** Levels of other demonstrations, whose lines would cross these small walls. */
const OTHER_LEVELS = ["L1_CLG", SHOWCASE_CEILING_LEVEL];
/** Assumed for the example. At midspan, half goes to each wall. */
const UNIT_LB = 240;
const UNIT_TYPE = "type-s535-unit";
const UNIT_IN = { x: 6, y: 6, z: 8 };
/** Keeps its level underside 2 in. clear of the rafter on the uphill side. */
const CURB_IN = 3.25;
const UNIT: PartTypeDefinition = {
  familyName: "Example load",
  typeName: `${UNIT_LB} lb unit`,
  category: "generic",
  description: "An assumed weight on rafter R-2 for S-535. Not a real product.",
  typeParams: [{ name: "operating_weight", label: "Operating weight (lb)", kind: "number", unit: "none" }, { name: "site", label: "Outside the building", kind: "boolean" }],
  typeValues: { operating_weight: UNIT_LB, site: true },
  instanceParams: [],
  tagFields: ["mark"],
  connectors: [],
  geometry: [
    { kind: "box", center: [0, 0, (UNIT_IN.z / 2) * IN], size: [UNIT_IN.x * IN, UNIT_IN.y * IN, UNIT_IN.z * IN] },
  ],
  symbol: [{ kind: "rect", center: [0, 0], size: [UNIT_IN.x * IN, UNIT_IN.y * IN] }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};
const PLAN = "view-s535-plan";
const SECTION = "view-s535-section";
const DETAIL = "view-s535-detail";

export function showcaseRafterPlates(): readonly Command[] {
  const show = { [RAFTER_PLATES_GROUP]: "show" as const };
  const tag = (view: string, elementId: string, x: number, y: number): Command => ({
    type: "add_drawing_item", itemId: `tag-${view}-${elementId}`, ownerId: view, shape: "tag", points: [{ x, y }], tag: { elementId, template: "mark", leader: false, mask: true },
  });
  const planTag = (id: string, xIn: number, yIn: number) => { const p = at(xIn, yIn); return tag(PLAN, id, p.x, p.y); };
  /** Section coordinates: from 2 ft outside the low wall, and up from Level 1. */
  const cutTag = (id: string, yIn: number, zIn: number) => tag(SECTION, id, yIn * IN + 2 * FT, zIn * IN);
  const endIn = HIGH_FACE_IN + WALL_IN + PAST_PLATE_IN;
  return [
    { type: "create_group", groupId: RAFTER_PLATES_GROUP, name: "S-535 Rafters on Plates", description: "Two rafters on two stud walls, shown only on S-535.", defaultVisibility: "hide" },
    ...WALLS.flatMap((w): Command[] => [
      {
        type: "create_element", elementId: `s535-ftg-${w.key}`, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
        placement: { kind: "point", position: at(18, w.yIn) }, baseOffsetMm: 0, size: { widthMm: 4 * FT, depthMm: 1 * FT }, values: { mark: `RF-F${w.mark}` },
      },
      ...STUDS_FT.map((x): Command => ({
        type: "create_element", elementId: `s535-stud-${w.key}-${x}`, levelId: "L1", kind: "column", material: "timber",
        placement: { kind: "point", position: at(x * 12, w.yIn) }, size: { widthMm: 1.5 * IN, depthMm: WALL_IN * IN, heightMm: (w.topIn - 2 * PLATE_IN) * IN }, values: { mark: `S${w.mark}-${x + 1}`, ...wood },
      })),
      ...(["lower", "upper"] as const).map((p): Command => {
        const top = (w.topIn - (p === "lower" ? PLATE_IN : 0)) * IN;
        return {
          type: "create_element", elementId: `s535-plate-${w.key}-${p}`, levelId: "L1", kind: "beam", label: `P${w.mark}-${p === "lower" ? 1 : 2}`,
          placement: { kind: "line", start: at(-0.75, w.yIn), end: at(36.75, w.yIn) }, baseOffsetMm: top, size: { widthMm: WALL_IN * IN, depthMm: PLATE_IN * IN }, values: { mark: `P${w.mark}-${p === "lower" ? 1 : 2}`, ...wood },
        };
      }),
    ]),
    ...RAFTERS_IN.map((xIn, i): Command => ({
      type: "create_element", elementId: `s535-rafter-${i + 1}`, levelId: "L1", kind: "beam", label: `R-${i + 1}`,
      placement: { kind: "line", start: at(xIn, 0), end: at(xIn, endIn) },
      baseOffsetMm: (LOW_PLATE_IN + RAFTER_IN) * IN, endOffsetMm: (LOW_PLATE_IN + endIn * SLOPE + RAFTER_IN) * IN,
      size: { widthMm: 1.5 * IN, depthMm: RAFTER_IN * IN }, values: { mark: `R-${i + 1}`, ...wood },
    })),
    { type: "save_part_types", label: "Example load (S-535 demo)", types: [{ typeId: UNIT_TYPE, definition: UNIT }] },
    {
      type: "place_part", partId: "s535-unit", typeId: UNIT_TYPE, levelId: "L1", position: at(RAFTERS_IN[1], endIn / 2), rotationDeg: 0, mark: "U-1",
      offsetMm: (LOW_PLATE_IN + RAFTER_IN + (endIn / 2) * SLOPE + CURB_IN) * IN, curbMm: CURB_IN * IN, values: {}, host: { kind: "element", elementId: "s535-rafter-2", stationMm: (endIn / 2) * IN },
    },
    { type: "assign_elements_to_group", groupId: RAFTER_PLATES_GROUP, ids: Object.values(RAFTER_PLATES_IDS).flat() },
    {
      type: "create_view", viewId: PLAN, name: "Rafters On Plates Plan", viewType: "floor_plan",
      crop: { min: at(-24, -24), max: at(60, 124) },
      props: { level: "Level 1", scale: 24, discipline: "structure", groupDisplay: show },
    },
    {
      type: "create_view", viewId: SECTION, name: "Section Along Rafter R-1", viewType: "section",
      crop: { min: { x: 0, y: -1.5 * FT }, max: { x: 12.5 * FT, y: 13 * FT } },
      props: {
        scale: 24, discipline: "structure", groupDisplay: show, hiddenElementIds: OTHER_LEVELS,
        section: { start: at(12, -24), end: at(12, 126), depthMm: Math.round(1 * FT), direction: 1, referencingViewId: PLAN, showInDisciplines: ["structure"] },
      },
    },
    {
      type: "create_view", viewId: DETAIL, name: "R-1 On The High Plates", viewType: "section",
      crop: { min: { x: (HIGH_FACE_IN + 24 - 8) * IN, y: (HIGH_PLATE_IN - 9) * IN }, max: { x: (HIGH_FACE_IN + 24 + 12) * IN, y: (HIGH_PLATE_IN + 9) * IN } },
      props: {
        scale: 4, discipline: "structure", groupDisplay: show, hiddenElementIds: ["L2", ...OTHER_LEVELS],
        section: { start: at(12, -24), end: at(12, 126), depthMm: Math.round(1 * FT), direction: 1, referencingViewId: PLAN, showInDisciplines: [] },
      },
    },
    tag(DETAIL, "s535-plate-high-upper", (HIGH_FACE_IN + 24 + 8) * IN, (HIGH_PLATE_IN - 1) * IN), tag(DETAIL, "s535-stud-high-1", (HIGH_FACE_IN + 24 + 8) * IN, (HIGH_PLATE_IN - 6) * IN),
    planTag("s535-rafter-1", 12, 48), planTag("s535-rafter-2", 28, 74), planTag("s535-unit", 42, endIn / 2),
    cutTag("s535-stud-low-1", 10, 48), cutTag("s535-stud-high-1", 86, 48), cutTag("s535-rafter-1", 48, 131), cutTag("s535-plate-low-upper", -10, 95), cutTag("s535-plate-high-upper", 110, 126),
    { type: "create_sheet", sheetId: RAFTER_PLATES_SHEET, number: "S-535", name: "RAFTERS ON STUD WALL PLATES", discipline: "structure", group: "Structural", sortOrder: 535 },
    { type: "place_viewport", viewportId: "vp-s535-plan", sheetId: RAFTER_PLATES_SHEET, viewId: PLAN, center: { x: 130, y: 300 } },
    { type: "place_viewport", viewportId: "vp-s535-section", sheetId: RAFTER_PLATES_SHEET, viewId: SECTION, center: { x: 360, y: 300 } },
    { type: "place_viewport", viewportId: "vp-s535-detail", sheetId: RAFTER_PLATES_SHEET, viewId: DETAIL, center: { x: 630, y: 300 } },
    {
      type: "create_text_note", itemId: "note-s535", ownerId: RAFTER_PLATES_SHEET, at: { x: 40, y: 500 }, width: 480, textSize: 3,
      paragraphs: [
        { runs: [{ text: "WHAT CARRIES EACH RAFTER END (struct.bearing_length)", bold: true }] },
        { runs: [{ text: "1. R-1 RESTS ON THE PLATES OVER A STUD. THE LOAD PATH TAKES EACH END THROUGH BOTH PLATES TO IT: SL-2 AND SH-2. R-2 RESTS BETWEEN STUDS 3 AND 4, WHICH CARRY THE PLATES ON BOTH SIDES, SO NOTHING IS REPORTED." }] },
        { runs: [{ text: `2. THE LOAD PATH SHARES EACH END OF R-2 BETWEEN THOSE STUDS BY DISTANCE, WITH THE PLATE AS A SIMPLE SPAN. U-1 IS ASSUMED TO WEIGH ${UNIT_LB} LB FOR THIS EXAMPLE. AT MIDSPAN IT GIVES EACH WALL 120 LB: 80 LB TO SL-3 AND SH-3, 4 IN. AWAY, AND 40 LB TO SL-4 AND SH-4, 8 IN. AWAY.` }] },
        { runs: [{ text: "3. AT THE HIGH WALL THE RAFTER RUNS PAST THE PLATE AND ITS SLOPE LIFTS ITS END OFF IT. IT STILL MEETS THE PLATE'S INNER EDGE, SO NOTHING IS REPORTED. DETAIL 3 SHOWS IT." }] },
        { runs: [{ text: "4. RAISE A RAFTER CLEAR OF THE PLATE, OR CUT THE STUD UNDER IT SHORT, AND THE CHECK REPORTS AN ERROR AND THE GAP. TAKE AWAY THE STUDS ON ONE SIDE OF R-2 AND IT WARNS. DEMOLISH THEM IN A LATER PHASE AND IT NAMES THAT PHASE. NAIL A BLOCK TO THE SIDE OF R-1 OVER A LOWER STUD AND IT NAMES R-1, NOT THE GAP TO THAT STUD." }] },
        { runs: [{ text: "5. POSITION AND LOAD SHARE ONLY. THE BIRDSMOUTH, THE TIE AND THE PLATE'S STRENGTH AND BENDING ARE NOT CHECKED. SYNTHETIC, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
