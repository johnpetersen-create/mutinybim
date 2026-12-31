// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";
import { yardPart } from "./showcase-yard";

export const TIMED_VEHICLE_PAIR_GROUP = "group-g471-clock";
const GROUP = TIMED_VEHICLE_PAIR_GROUP, SHEET = "sheet-g471-clock", VIEW = "view-g471-clock";
const origin = { x: 340_000, y: 940_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
const a = "showcase-clock-a", b = "showcase-clock-b";

/** Actual saved start boxes of the two declared machines. The script reads
 * their positions and headings; only the declared boxes and clock are checked. */
export function showcaseTimedVehiclePairSheet(): Command[] {
  const box = (label: string, material: "part.blue" | "part.yellow") => yardPart(label, [{ plan: [-1000, -500, 1000, 500], z: [0, 1000], material }]);
  const tag = (id: string, x: number, y: number): Command => ({ type: "add_drawing_item", itemId: `g471-tag-${id}`, ownerId: VIEW, shape: "tag", tag: { elementId: id, template: "fields", fields: ["mark"], leader: false, mask: true, textSizeMm: 2.5 }, points: [at(x, y)] });
  return [
    { type: "create_group", groupId: GROUP, name: "G-471 Two machines on one clock", description: "Synthetic start boxes, shown in their own study only.", defaultVisibility: "hide" },
    { type: "place_part", partId: a, typeId: "showcase-clock-a-type", partType: box("Clock machine A", "part.blue"), levelId: "L1", position: at(-5000, 0), rotationDeg: 0, mark: "CLOCK-A" },
    { type: "place_part", partId: b, typeId: "showcase-clock-b-type", partType: box("Clock machine B", "part.yellow"), levelId: "L1", position: at(0, -7990), rotationDeg: 90, mark: "CLOCK-B" },
    { type: "assign_elements_to_group", groupId: GROUP, ids: [a, b] },
    { type: "create_view", viewId: VIEW, name: "Two machines on one clock, saved starts", viewType: "floor_plan", crop: { min: at(-6500, -9500), max: at(6000, 4000) }, props: { discipline: "architecture", level: "Level 1", scale: 75, groupDisplay: { [GROUP]: "show" }, hiddenCategories: ["part_marks"] } },
    tag(a, -5000, 1100), tag(b, 1200, -7990),
    { type: "create_sheet", sheetId: SHEET, number: "G-471", name: "TWO MACHINES ON ONE CLOCK", discipline: "general", group: "Coordination", sortOrder: 8471, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g471-clock", sheetId: SHEET, viewId: VIEW, center: { x: 110, y: 111 }, scale: 75 },
    { type: "create_text_note", itemId: "note-g471-clock", ownerId: SHEET, at: { x: 212, y: 25 }, width: 105, textSize: 3,
      paragraphs: [
        { runs: [{ text: "CHECK THE TWO SAVED STARTS", bold: true }] },
        { runs: [{ text: "Each declared box is 2,000 × 1,000 × 1,000 mm. Saved marks give axle starts and headings. Drive 10,000 mm straight at 1 m/s, then park." }] },
        { runs: [{ text: "Run check-timed-vehicle-pair with B starting at 5 s and 0 s. It reports the lower gap and closest time, first-contact bracket, or not proven. Move a marked box and rerun." }] },
        { runs: [{ text: "MIXED UNITS AT THE CROSSING", bold: true }] },
        { runs: [{ text: "The last two runs use the same paths and start together. A trial box on A ends 3 in above the level. B starts at 76.2 mm (touch) or 76.201 mm (0.001 mm gap). These heights replace the saved boxes for the test." }] },
        { runs: [{ text: "Declared shapes and schedules, not model-obstacle checks. No arcs, start ranges, or equipment safety approval." }] },
      ] },
  ];
}
