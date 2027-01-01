// SPDX-License-Identifier: Apache-2.0
/**
 * Does the door schedule say what the model stores? Three doors on one schedule. D-1's "45 min" prints as its rating.
 * D-2 says "90 min", but it also carries 0.75 hours, and the rating column prefers the number: it prints 45-minute.
 * D-3 has no rating at all. The review tells the lost value from the missing one. It reports and changes nothing.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

// Clear of the Showcase building and of the other examples.
const pt = (x: number, y: number) => ({ x: units.ft(2300 + x), y: units.ft(1700 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Review a door schedule against the model");
    ctx.note({ publicNote: "Hold each printed schedule cell against the value its door stores." });
    const level = building.level(ctx, { name: "Schedule Review Level", elevation: units.ft(0) });
    const wall = building.walls(ctx, { level, points: [pt(0, 0), pt(30, 0)], thickness: units.in(8), height: units.ft(10) });
    const door = (along: number, mark: string, fireRating?: string) =>
      building.door(ctx, { wall: wall.element(1), along: units.ft(along), width: units.in(36), mark, ...(fireRating ? { fireRating } : {}) });
    door(5, "D-1", "45 min");
    const d2 = door(15, "D-2", "90 min");
    ctx.edit({ type: "set_element_values", elementIds: [d2], values: { "arch.fire_resistance": 0.75 } });
    door(25, "D-3");
    const schedule = documents.schedule(ctx, {
      name: "Sample schedule review doors", classes: ["arch.door"], levels: ["Schedule Review Level"], sort: ["mark"],
      columns: ["mark", "width", { id: "rating", kind: "field", path: "fire_rating", heading: "RATING" }],
    });
    const sheet = documents.sheet(ctx, { number: "A-956", name: "SCHEDULE REVIEW SAMPLE", discipline: "architecture" });
    documents.place(ctx, sheet, schedule, { x: units.mm(225), y: units.mm(175) });
    // Leave both options out to review every list schedule in the model.
    const review = documents.reviewSchedules(ctx, { schedule });
    ctx.report(`${review.counts.not_printed} stored value(s) not printed; ${review.counts.not_stored} column(s) with nothing stored for some doors`, review);
  },
});
