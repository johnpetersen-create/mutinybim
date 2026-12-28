// SPDX-License-Identifier: Apache-2.0
import { tagAudit, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DOOR_SCHEDULE } from "@permitzip/bim-pack-architecture";
import { showcaseTable } from "./showcase-table";

/**
 * G-035: the tag audit across the set (#2149). Four doors in one wall, on their own group so the building's door
 * schedule and plans leave them out. The sheet's schedule lists three: its filter leaves TA-9 out. Two doors share
 * mark TA-2. The plan on the sheet tags TA-1, the first TA-2 and TA-9. The table is `tagAudit` read over this sheet
 * at seed time; the `tag-audit` example draws and reads the same thing with `documents.tagAudit`.
 */
export const TAG_AUDIT_GROUP = "group-g035-tag-audit";
/** The building's own schedules and quantities leave the study out. */
export const EXCLUDE_TAG_AUDIT = { path: "group_id", op: "not_equals", value: TAG_AUDIT_GROUP } as const;
export const TAG_AUDIT = {
  sheetId: "sheet-g035-tag-audit", number: "G-035", planId: "view-g035-tag-audit-plan", scheduleId: "view-g035-tag-audit-doors", tableId: "note-g035-audit",
} as const;
const { sheetId, number, planId, scheduleId, tableId } = TAG_AUDIT;

/** Applies commands to a model and returns the result, as the seed's own runner does. */
type SeedRunner = (model: ModelState, commands: readonly Command[]) => ModelState;

const origin = { x: 60_000, y: 1_020_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });
const WALL = "g035-wall";
const DOORS = [["g035-door-ta1", "TA-1", 1500], ["g035-door-ta2a", "TA-2", 4500], ["g035-door-ta2b", "TA-2", 7500], ["g035-door-ta9", "TA-9", 10_500]] as const;
const TAGGED = ["g035-door-ta1", "g035-door-ta2a", "g035-door-ta9"] as const;

function study(): readonly Command[] {
  return [
    { type: "create_group", groupId: TAG_AUDIT_GROUP, name: "G-035 Tag audit", description: "Four sample doors; shown only on G-035.", defaultVisibility: "hide" },
    { type: "create_element", elementId: WALL, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(0, 0), end: at(12_000, 0) }, size: { heightMm: 2700, thicknessMm: 150 } },
    ...DOORS.map(([elementId, mark, s]): Command => ({
      type: "create_hosted", elementId, kind: "opening", openingType: "door", hostId: WALL, s, side: 1, mark, size: { widthMm: 900, heightMm: 2100 }, values: { "architecture.door_operation": "SINGLE_SWING_LEFT" },
    })),
    { type: "assign_elements_to_group", groupId: TAG_AUDIT_GROUP, ids: [WALL, ...DOORS.map(([id]) => id)] },
    { type: "create_view", viewId: planId, name: "Tag audit plan", viewType: "floor_plan", crop: { min: at(-600, -1800), max: at(12_600, 2000) },
      // The plan leaves off each door's own mark, so a door's mark prints only where a tag labels it.
      props: { level: "Level 1", scale: 96, discipline: "architecture", groupDisplay: { [TAG_AUDIT_GROUP]: "show" }, categoryOverrides: { opening_tags: { visible: false } } } },
    { type: "create_view", viewId: scheduleId, name: "Tag audit doors", viewType: "schedule", props: { discipline: "architecture", scheduleV2: {
      ...DOOR_SCHEDULE,
      name: "Tag audit doors",
      source: { kind: "classes", classes: ["arch.door"], includeSubclasses: true },
      // The study's doors only, less TA-9: a door of the schedule's kind that it leaves out.
      filters: [...DOOR_SCHEDULE.filters, { path: "group_id", op: "equals", value: TAG_AUDIT_GROUP }, { path: "mark", op: "not_equals", value: "TA-9" }],
    } } },
    ...TAGGED.map((elementId, i): Command => {
      const s = DOORS.find(([id]) => id === elementId)?.[2] ?? 0;
      return { type: "add_drawing_item", itemId: `tag-g035-${i + 1}`, ownerId: planId, shape: "tag", points: [at(s, 1200)], tag: { elementId, template: "mark", leader: true } };
    }),
    { type: "create_sheet", sheetId, number, name: "TAG AUDIT ACROSS THE SET", discipline: "general", group: "Coordination", sortOrder: 820, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g035-plan", sheetId, viewId: planId, center: { x: 102, y: 70 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-g035-doors", sheetId, viewId: scheduleId, center: { x: 102, y: 162 } },
  ];
}

const ids = (list: readonly string[]): string => (list.length > 0 ? list.join(", ") : "none");

export function showcaseTagAudit(model: ModelState, run: SeedRunner): readonly Command[] {
  const built = study();
  const placed = run(model, built);
  const audit = tagAudit(placed, { scheduleIds: [scheduleId], sheetIds: [sheetId] });
  const mark = (id: string) => audit.rows.find((r) => r.elementId === id)?.mark ?? id;
  if (audit.counts.rows !== 3 || audit.counts.scheduledNotTagged !== 1 || audit.counts.taggedNotScheduled !== 1 || audit.counts.duplicateMarks !== 1) {
    throw new Error(`Showcase ${number}: the tag audit read ${JSON.stringify(audit.counts)}.`);
  }
  return [
    ...built,
    {
      type: "create_text_note", itemId: "note-g035-tag-audit", ownerId: sheetId, at: { x: 195, y: 30 }, width: 135, textSize: 3,
      paragraphs: [
        { runs: [{ text: "IS EVERY SCHEDULED DOOR TAGGED ON A PLAN THAT PRINTS?", bold: true }] },
        { runs: [{ text: "The schedule lists TA-1 and two doors marked TA-2. Its filter leaves TA-9 out. The plan tags TA-1, the first TA-2 and TA-9." }] },
        { runs: [{ text: "The audit reads each row against the marks that print on placed plans. A tag in a plan on no sheet, or one the plan hides, does not count. A door's own mark, which a plan prints where no tag labels it, is reported apart. This plan leaves those marks off. The audit reports and fixes nothing." }] },
        { runs: [{ text: "Run the tag-audit example, or documents.tagAudit(ctx, { schedule: \"Door Schedule\" }) on your own set." }] },
      ],
    },
    showcaseTable(sheetId, tableId, 2.6, 195, 153, 135, "TAG AUDIT OF THIS SHEET", [
      "Check | Count | Doors",
      `Scheduled rows tagged | ${audit.counts.tagged} of ${audit.counts.rows} | ${ids(audit.rows.filter((r) => r.placements.some((p) => p.tagId !== null)).map((r) => r.mark ?? r.elementId))}`,
      `Not found on a placed plan | ${audit.counts.scheduledNotTagged} | ${ids(audit.scheduledNotTagged.map((id) => `${mark(id)} (${id})`))}`,
      `Tag with no schedule row | ${audit.counts.taggedNotScheduled} | ${ids(audit.taggedNotScheduled.map((t) => t.mark ?? t.elementId))}`,
      `Mark on more than one door | ${audit.counts.duplicateMarks} | ${ids(audit.duplicateMarks.map((d) => `${d.mark}: ${d.elementIds.length} doors`))}`,
    ]),
  ];
}
