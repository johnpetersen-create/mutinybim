// Estimate trim for one face using nominal inches. Set showcase to read A-103.
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["opening", "view", "wall", "element_type", "organization"] },
  parameters: { showcase: { type: "boolean", label: "Use the Showcase Door Schedule", default: false } },
  run(ctx, { showcase }) {
    const mark = showcase ? "D104" : "TRIM-1";
    let schedule = "Door Schedule";
    if (!showcase) {
      ctx.note({ publicNote: "Estimate one face of door trim from nominal jamb and head lengths." });
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const wall = building.wall(ctx, { level, from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(14), y: units.ft(0) },
        thickness: units.in(6), height: units.ft(10) });
      building.door(ctx, { wall, along: units.ft(6), width: units.in(42), height: units.in(96), mark });
      schedule = documents.schedule(ctx, { name: "Door Trim Estimate", classes: ["arch.door"], columns: ["mark", "width", "height",
        { id: "trim", kind: "formula", heading: "EST. TRIM", expression: "round(2 * round({height}, 1 in) + round({width}, 1 in), 1 ft)", unit: "ft" }] });
    }
    const door = documents.scheduleRows(ctx, schedule).rows.find((row) => row.cells.mark === mark);
    // Two 96 in jambs and a 42 in head give 19.5 ft, halfway between 19 and 20.
    if (door?.cells.trim !== units.ft(20).value) throw new Error("Expected 20 ft of trim for this door.");
    ctx.report("Door trim", { mark, trim: door.display.trim });
  },
});
