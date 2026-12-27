// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * S-535: what carries a rafter on a stud wall. Two 2x4 stud walls, 12 in. on centre with double top plates, and two
 * 2x12 rafters at 4:12 across them. Each rafter end rests on the upper plate and comes down through both plates on the
 * stud under it, so the gravity load path gives that stud the reaction.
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
} as const;
export const RAFTER_PLATES_SHEET = "sheet-s535-rafter-plates";
export const RAFTER_PLATES_GROUP = "group-s535-rafter-plates";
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
    ...RAFTER_PLATES_IDS.rafters.map((id, i): Command => ({
      type: "create_element", elementId: id, levelId: "L1", kind: "beam", label: `R-${i + 1}`,
      placement: { kind: "line", start: at(i * 24 + 12, 0), end: at(i * 24 + 12, endIn) },
      baseOffsetMm: (LOW_PLATE_IN + RAFTER_IN) * IN, endOffsetMm: (LOW_PLATE_IN + endIn * SLOPE + RAFTER_IN) * IN,
      size: { widthMm: 1.5 * IN, depthMm: RAFTER_IN * IN }, values: { mark: `R-${i + 1}`, ...wood },
    })),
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
        scale: 24, discipline: "structure", groupDisplay: show,
        section: { start: at(12, -24), end: at(12, 126), depthMm: Math.round(1 * FT), direction: 1, referencingViewId: PLAN, showInDisciplines: ["structure"] },
      },
    },
    {
      type: "create_view", viewId: DETAIL, name: "R-1 On The High Plates", viewType: "section",
      crop: { min: { x: (HIGH_FACE_IN + 24 - 8) * IN, y: (HIGH_PLATE_IN - 9) * IN }, max: { x: (HIGH_FACE_IN + 24 + 12) * IN, y: (HIGH_PLATE_IN + 9) * IN } },
      props: {
        scale: 4, discipline: "structure", groupDisplay: show,
        section: { start: at(12, -24), end: at(12, 126), depthMm: Math.round(1 * FT), direction: 1, referencingViewId: PLAN, showInDisciplines: [] },
      },
    },
    tag(DETAIL, "s535-plate-high-upper", (HIGH_FACE_IN + 24 + 8) * IN, (HIGH_PLATE_IN - 1) * IN), tag(DETAIL, "s535-stud-high-1", (HIGH_FACE_IN + 24 + 8) * IN, (HIGH_PLATE_IN - 6) * IN),
    planTag("s535-rafter-1", 12, 48), planTag("s535-rafter-2", 36, 48),
    cutTag("s535-stud-low-1", 10, 48), cutTag("s535-stud-high-1", 86, 48), cutTag("s535-rafter-1", 48, 131), cutTag("s535-plate-low-upper", -10, 95), cutTag("s535-plate-high-upper", 110, 126),
    { type: "create_sheet", sheetId: RAFTER_PLATES_SHEET, number: "S-535", name: "RAFTERS ON STUD WALL PLATES", discipline: "structure", group: "Structural", sortOrder: 535 },
    { type: "place_viewport", viewportId: "vp-s535-plan", sheetId: RAFTER_PLATES_SHEET, viewId: PLAN, center: { x: 130, y: 300 } },
    { type: "place_viewport", viewportId: "vp-s535-section", sheetId: RAFTER_PLATES_SHEET, viewId: SECTION, center: { x: 360, y: 300 } },
    { type: "place_viewport", viewportId: "vp-s535-detail", sheetId: RAFTER_PLATES_SHEET, viewId: DETAIL, center: { x: 630, y: 300 } },
    {
      type: "create_text_note", itemId: "note-s535", ownerId: RAFTER_PLATES_SHEET, at: { x: 40, y: 500 }, width: 480, textSize: 3,
      paragraphs: [
        { runs: [{ text: "WHAT CARRIES EACH RAFTER END (struct.bearing_length)", bold: true }] },
        { runs: [{ text: "1. EACH END RESTS ON THE UPPER PLATE. THE LOAD PATH TAKES IT THROUGH BOTH PLATES TO THE STUD UNDER IT: R-1 TO SL-2 AND SH-2, R-2 TO SL-4 AND SH-4." }] },
        { runs: [{ text: "2. AT THE HIGH WALL THE RAFTER RUNS PAST THE PLATE AND ITS SLOPE LIFTS ITS END OFF IT. IT STILL MEETS THE PLATE'S INNER EDGE, SO NOTHING IS REPORTED. DETAIL 3 SHOWS IT." }] },
        { runs: [{ text: "3. RAISE A RAFTER CLEAR OF THE PLATE AND THE CHECK REPORTS AN ERROR AND THE GAP." }] },
        { runs: [{ text: "4. POSITION ONLY. THE BIRDSMOUTH, THE TIE AND THE PLATE'S STRENGTH ARE NOT CHECKED. SYNTHETIC, NOT FOR CONSTRUCTION." }] },
      ],
    },
  ];
}
