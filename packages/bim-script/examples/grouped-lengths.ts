// Set showcase to read W101 on A-103 with BIM_DEV_UNITS=metric.
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["opening", "view", "wall", "element_type", "organization"] },
  parameters: { showcase: { type: "boolean", label: "Use the metric Showcase Window Schedule", default: false } },
  run(ctx, { showcase }) {
    let text = "1 524 mm";
    if (showcase) {
      const window = documents.scheduleRows(ctx, "Window Schedule").rows.find((row) => row.cells.mark === "W101");
      if (!window?.display.width) throw new Error("Open the metric Showcase to read W101.");
      text = window.display.width;
    }
    const width = units.parse(text, "length", "metric");
    const distance = units.parse(`1,250'-6"`, "length", "imperial");
    ctx.report("Grouped lengths", { text, widthMm: units.in_(width, "mm"), distanceFt: units.in_(distance, "ft") });
    if (!showcase) {
      ctx.note({ publicNote: "Use a grouped metric width for a sample window." });
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const wall = building.wall(ctx, { level, from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(14), y: units.ft(0) },
        thickness: units.in(6), height: units.ft(10) });
      building.window(ctx, { wall, along: units.ft(6), width, height: units.ft(3), sill: units.ft(3), mark: "GROUP-1" });
    }
  },
});
