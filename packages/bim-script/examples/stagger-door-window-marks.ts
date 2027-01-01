// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- stagger-door-window-marks
 * A wall with three doors and a window close together. On one plan their marks are staggered and the window's is
 * left off. The other plan prints every mark where it always did.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const { ft, mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "A-951", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Draw one wall twice: with its door and window marks as printed, and with them staggered and one hidden." });
    const level = building.level(ctx, { name: "Mark study", elevation: ft(400), buildingStory: false });
    const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, height: ft(10), thickness: mm(150) });
    const doors = [3, 6, 9].map((at, i) => building.door(ctx, { wall, along: ft(at), width: ft(2.5), height: ft(7), mark: `STORE-10${i + 1}` }));
    const window = building.window(ctx, { wall, along: ft(14), width: ft(4), height: ft(4), sill: ft(3), mark: "WINDOW-A" });

    const crop = { from: { x: ft(-2), y: ft(-6) }, to: { x: ft(22), y: ft(6) } };
    const asPrinted = documents.planView(ctx, { level, name: "Marks as printed", scale: 48, discipline: "architecture" });
    documents.setCrop(ctx, asPrinted, crop);
    const staggered = documents.planView(ctx, { level, name: "Marks staggered", scale: 48, discipline: "architecture" });
    documents.setCrop(ctx, staggered, crop);
    // Each mark further along moves 4 mm further on paper. The doors and their marks in the schedule don't change.
    documents.placeOpeningMark(ctx, { view: staggered, openings: doors, stagger: mm(-4) });
    documents.placeOpeningMark(ctx, { view: staggered, openings: window, hidden: true });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "DOOR AND WINDOW MARKS" });
    documents.place(ctx, sheet, asPrinted, { x: mm(220), y: mm(130) });
    documents.place(ctx, sheet, staggered, { x: mm(220), y: mm(280) });

    ctx.report("Marks", { doors: doors.length, asPrinted, staggered });
    ctx.label("Door and window marks, staggered on one plan");
  },
});
