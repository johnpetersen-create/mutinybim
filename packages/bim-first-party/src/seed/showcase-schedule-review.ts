// SPDX-License-Identifier: Apache-2.0
import { reviewSchedules, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DOOR_SCHEDULE } from "@permitzip/bim-pack-architecture";
import { showcaseTable } from "./showcase-table";

/**
 * G-038: each printed schedule cell held against the model. Four doors in one wall, on their own group so the
 * building's door schedule and quantities leave them out. Two are of a 45-minute type, and SR-2 stores 90 minutes of its
 * own over it. SR-3 also says 90 minutes but carries 0.75 hours, which the rating column prefers. SR-4 has no rating. The table is `reviewSchedules` read
 * over this sheet at seed time; the `schedule-review` example does the same with `documents.reviewSchedules`.
 */
export const SCHEDULE_REVIEW_GROUP = "group-g038-schedule-review";
/** The building's own schedules and quantities leave the study out. */
export const EXCLUDE_SCHEDULE_REVIEW = { path: "group_id", op: "not_equals", value: SCHEDULE_REVIEW_GROUP } as const;
export const SCHEDULE_REVIEW = { sheetId: "sheet-g038-schedule-review", number: "G-038", scheduleId: "view-g038-schedule-review-doors", tableId: "note-g038-review" } as const;
const { sheetId, number, scheduleId, tableId } = SCHEDULE_REVIEW;

type SeedRunner = (model: ModelState, commands: readonly Command[]) => ModelState;

const at = (x: number) => ({ x: 60_000 + x, y: 1_040_000 });
const WALL = "g038-wall";
const TYPE = "et-g038-door-45";
const DOORS = [["g038-door-1", "SR-1"], ["g038-door-2", "SR-2"], ["g038-door-3", "SR-3"], ["g038-door-4", "SR-4"]] as const;

function study(): readonly Command[] {
  return [
    { type: "create_group", groupId: SCHEDULE_REVIEW_GROUP, name: "G-038 Schedule review", description: "Four sample doors; listed only on G-038.", defaultVisibility: "hide" },
    { type: "create_element", elementId: WALL, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(0), end: at(12_000) }, size: { heightMm: 2700, thicknessMm: 150 } },
    ...DOORS.map(([elementId, mark], i): Command => ({
      type: "create_hosted", elementId, kind: "opening", openingType: "door", hostId: WALL, s: 1500 + 3000 * i, side: 1, mark, size: { widthMm: 900, heightMm: 2100 }, values: { "architecture.door_operation": "SINGLE_SWING_LEFT" },
    })),
    { type: "assign_elements_to_group", groupId: SCHEDULE_REVIEW_GROUP, ids: [WALL, ...DOORS.map(([id]) => id)] },
    { type: "create_element_type", typeId: TYPE, name: "Sample 45-minute door", forKinds: ["opening"], values: { "arch.fire_rating": "45 min" } },
    { type: "set_element_type", elementIds: ["g038-door-1", "g038-door-2"], typeId: TYPE },
    { type: "set_element_values", elementIds: ["g038-door-2"], values: { "arch.fire_rating": "90 min" } },
    { type: "set_element_values", elementIds: ["g038-door-3"], values: { "arch.fire_rating": "90 min", "arch.fire_resistance": 0.75 } },
    { type: "create_view", viewId: scheduleId, name: "Schedule review doors", viewType: "schedule", props: { discipline: "architecture", scheduleV2: {
      ...DOOR_SCHEDULE,
      name: "Schedule review doors",
      source: { kind: "classes", classes: ["arch.door"], includeSubclasses: true },
      columns: [
        { id: "mark", kind: "field", path: "mark", heading: "MARK" },
        { id: "width", kind: "field", path: "width", heading: "WIDTH" },
        { id: "rating", kind: "field", path: "fire_rating", heading: "RATING" },
        { id: "trim", kind: "formula", heading: "EST. TRIM", expression: "round(2 * {height} + {width}, 1 ft)", precision: { kind: "decimals", digits: 2 } },
      ],
      filters: [...DOOR_SCHEDULE.filters, { path: "group_id", op: "equals", value: SCHEDULE_REVIEW_GROUP }],
    } } },
    { type: "create_sheet", sheetId, number, name: "SCHEDULE REVIEW", discipline: "general", group: "Coordination", sortOrder: 822, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g038-doors", sheetId, viewId: scheduleId, center: { x: 102, y: 70 } },
  ];
}

export function showcaseScheduleReview(model: ModelState, run: SeedRunner): readonly Command[] {
  const built = study();
  const placed = run(model, built);
  const [review] = reviewSchedules(placed, { sheetIds: [sheetId] });
  if (review?.findings.map((f) => f.kind).join() !== "differs_from_type,not_printed,not_stored") throw new Error(`Showcase ${number}: the schedule review read ${JSON.stringify(review)}.`);
  const says = { differs_from_type: "Not its type's", not_printed: "Not printed", not_stored: "Nothing stored", empty_column: "Empty column" } as const;
  return [
    ...built,
    {
      type: "create_text_note", itemId: "note-g038-schedule-review", ownerId: sheetId, at: { x: 195, y: 30 }, width: 135, textSize: 3,
      paragraphs: [
        { runs: [{ text: "DOES THE SCHEDULE SAY WHAT THE MODEL STORES?", bold: true }] },
        { runs: [{ text: "SR-1 takes 45 minutes from its type, and the schedule prints it. SR-2 stores 90 minutes over the same type. SR-3 says 90 minutes too, but it also carries 0.75 hours, and the rating column prints the number. SR-4 has no rating." }] },
        { runs: [{ text: "The review reads each printed cell against the value stored on the door, then on its type. The trim column is worked out from the size, so it counts as unchecked. The review reports and fixes nothing." }] },
        { runs: [{ text: "Run the schedule-review example, or documents.reviewSchedules(ctx) on your own set." }] },
      ],
    },
    showcaseTable(sheetId, tableId, 2.3, 195, 140, 145, `${review.agree} OF ${review.checked} CHECKED CELLS AGREE`, [
      "Finding | Door | Prints | Stores",
      ...review.findings.map((f) => `${says[f.kind]} | ${f.elementIds.map((id) => DOORS.find(([door]) => door === id)?.[1] ?? id).join(", ")} | ${f.printed || "blank"} | ${f.stored || "nothing"}`),
    ]),
  ];
}
