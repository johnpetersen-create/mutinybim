/** Two crossing walls under one plan point, with the pick stack in the report. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Review overlapping walls on a plan");
    ctx.note({ publicNote: "Draw two sample walls and a plan to inspect both picks at their crossing." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const horizontal = building.wall(ctx, { id: "overlap-horizontal", level, from: at(0, 2000), to: at(4000, 2000), thickness: units.mm(150), height: units.mm(2500) });
    const vertical = building.wall(ctx, { id: "overlap-vertical", level, from: at(2000, 0), to: at(2000, 4000), thickness: units.mm(150), height: units.mm(2500) });
    const view = documents.planView(ctx, { id: "overlap-plan", name: "Crossing walls example", level, scale: 24 });
    const hits = documents.planPicks(ctx, { view, at: at(2000, 2000) });
    if (![horizontal, vertical].every((id) => hits.some((h) => h.id === id))) throw new Error("The crossing should pick both walls.");
    ctx.report("Overlapping picks", hits);
  },
});
