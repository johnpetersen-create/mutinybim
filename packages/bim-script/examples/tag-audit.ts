// SPDX-License-Identifier: Apache-2.0
/**
 * Tag audit across the set: is every door in the schedule tagged on a plan that prints?
 * Four doors in one wall. The schedule lists three of them: TA-9 is filtered out. Two doors share mark TA-2.
 * The plan on the sheet tags TA-1, the first TA-2 and TA-9. The audit finds the second TA-2 on no placed plan,
 * a printed tag on TA-9 that no schedule row lists, and mark TA-2 on two rows. It reports and fixes nothing.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

// Clear of the Showcase building and of the other examples.
const pt = (x: number, y: number) => ({ x: units.ft(2300 + x), y: units.ft(1600 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Audit door tags against the door schedule");
    ctx.note({ publicNote: "Check that every scheduled door is tagged on a placed plan, that no printed tag points at an unscheduled door, and that no two doors share a mark." });
    const level = building.level(ctx, { name: "Tag Audit Level", elevation: units.ft(0) });
    const wall = building.walls(ctx, { level, points: [pt(0, 0), pt(40, 0)], thickness: units.in(6), height: units.ft(9) });
    const door = (along: number, mark: string) => building.door(ctx, { wall: wall.element(1), along: units.ft(along), width: units.in(36), mark });
    const ta1 = door(5, "TA-1");
    const ta2 = door(15, "TA-2");
    door(25, "TA-2");
    const ta9 = door(35, "TA-9");
    // TA-9 is of the schedule's kind, but its filter leaves it out.
    const schedule = documents.schedule(ctx, { name: "Sample tag audit doors", classes: ["arch.door"], columns: ["mark", "width", "height"], levels: ["Tag Audit Level"], filters: [{ path: "mark", op: "not_equals", value: "TA-9" }], sort: ["mark"] });
    // Leave off each door's own mark, so a door's mark prints only where a tag labels it.
    const plan = documents.planView(ctx, { level, name: "Sample tag audit plan", scale: 48, crop: { from: pt(-2, -6), to: pt(42, 8) }, categoryOverrides: { opening_tags: { visible: false } } });
    for (const [element, x] of [[ta1, 5], [ta2, 15], [ta9, 35]] as const) documents.tag(ctx, { view: plan, element, template: "mark", at: pt(x, 5), leader: true });
    const sheet = documents.sheet(ctx, { number: "A-952", name: "TAG AUDIT SAMPLE", discipline: "architecture" });
    documents.place(ctx, sheet, plan, { x: units.mm(300), y: units.mm(200) });
    documents.place(ctx, sheet, schedule, { x: units.mm(300), y: units.mm(400) });
    // Only the tags that print on this sheet count. Leave `sheets` out to read the whole set.
    const audit = documents.tagAudit(ctx, { schedule, sheets: [sheet] });
    ctx.report(
      `${audit.counts.tagged} of ${audit.counts.rows} scheduled doors tagged; ${audit.counts.scheduledNotTagged} not found on a placed plan, ${audit.counts.taggedNotScheduled} tag(s) with no row, ${audit.counts.duplicateMarks} duplicate mark(s)`,
      audit,
    );
  },
});
