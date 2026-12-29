// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { SUN_HOURS_SHEET_ID } from "@permitzip/bim-pack-architecture";
import { FURNITURE_PLANS_GROUP } from "./showcase-furniture-plans";

export const SUN_HOURS_SHOWCASE_SHEET = "sheet-a1160";
const PLAN = "view-a1160-plan";
/** The A-1104 room's corner. It is 16 ft by 12 ft with 9 ft walls and no roof. */
const at = (xFt: number, yFt: number) => ({ x: Math.round(420_000 + xFt * 304.8), y: Math.round(560_000 + yFt * 304.8) });
const PLACES = [{ mark: "A", name: "A, north of the room", at: at(8, 15) }, { mark: "B", name: "B, in the room", at: at(8, 8) }, { mark: "C", name: "C, south of the room", at: at(8, -3) }] as const;
export const SUN_HOURS_OPTIONS = { date: "2027-03-21", points: PLACES.map((p) => `${p.name} = ${p.at.x}, ${p.at.y}`).join("; "), levelId: "L1" };

/** A-1160: direct sun at three points in and beside the A-1104 room. It adds no walls: the ones there cast the shade. */
export function showcaseSunHours(): readonly Command[] {
  return [
    {
      type: "create_view", viewId: PLAN, name: "Sun points around a room", viewType: "floor_plan", crop: { min: at(-3, -6), max: at(19, 18) },
      props: { level: "Level 1", scale: 64, discipline: "architecture", orientation: "true_north", groupDisplay: { [FURNITURE_PLANS_GROUP]: "show" }, componentFootprints: { furniture: false, casework: false } },
    },
    ...PLACES.map((p) => ({ type: "create_text_note", itemId: `note-a1160-${p.mark.toLowerCase()}`, ownerId: PLAN, at: p.at, width: 8, textSize: 3, paragraphs: [{ runs: [{ text: p.mark, bold: true }] }] })),
    { type: "create_sheet", sheetId: SUN_HOURS_SHOWCASE_SHEET, number: "A-1160", name: "HOURS OF DIRECT SUN", discipline: "architecture", group: "Architectural", sortOrder: 1160, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-a1160-plan", sheetId: SUN_HOURS_SHOWCASE_SHEET, viewId: PLAN, center: { x: 90, y: 80 }, scale: 64 },
    {
      type: "create_text_note", itemId: "note-a1160", ownerId: SUN_HOURS_SHOWCASE_SHEET, at: { x: 25, y: 170 }, width: 145, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "WHERE DOES THE SUN REACH?", bold: true }] },
        { runs: [{ text: "The block counts the direct sun at three points on 21 March, from the site's own location and true north. It counts again each time this sheet draws, so it follows the walls." }] },
        { runs: [{ text: "This is a clear day's geometry, for comparing places. It is not daylight in a room, not heat, and not a test against a rule." }] },
        { runs: [{ text: "Run the example sun-hours, or call building.sunHours(ctx, spec)." }] },
      ],
    },
    {
      type: "add_field_block", itemId: "calc-a1160", sheetId: SUN_HOURS_SHOWCASE_SHEET, at: { x: 182, y: 20 }, textSize: 1.8,
      block: { template: "Hours of direct sun", title: "SUN ON 21 MARCH (LIVE)", calc: { template: SUN_HOURS_SHEET_ID, options: SUN_HOURS_OPTIONS } },
    },
  ] as readonly Command[];
}
