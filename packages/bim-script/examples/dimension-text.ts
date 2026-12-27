// SPDX-License-Identifier: Apache-2.0
/**
 * Keep dimension text readable: an overall dimension across three grid lines
 * would print its text on the middle one, so one string has its text moved
 * along the line and another gets an opaque background that breaks the grid
 * behind it. A cropped detail then dimensions a column to a grid line whose
 * ends are far outside the crop; the extension line starts at the crop's edge.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const BAY_FT = 24;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["grid", "column", "view", "drawing_item"] },
  parameters: {},
  run(ctx) {
    ctx.label("Dimension text clear of the grid lines");
    ctx.note({ publicNote: "Synthetic two-bay grid with one column beside grid T1." });
    const at = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
    const level = building.level(ctx, { name: "Dimension Text Level", elevation: units.ft(0) });
    const [g1, , g3] = ["T1", "T2", "T3"].map((label, i) => building.grid(ctx, { level, label, from: at(i * BAY_FT, -10), to: at(i * BAY_FT, 40) }));
    const column = building.column(ctx, { level, at: at(1, 0), width: units.in(12), depth: units.in(12), height: units.ft(12) });

    const plan = documents.planView(ctx, { level, name: "Dimension Text Plan", scale: 96, discipline: "structure" });
    const overall = { view: plan, from: at(0, -10), to: at(2 * BAY_FT, -10), refs: [{ elementId: g1!, anchor: "start" as const }, { elementId: g3!, anchor: "start" as const }], kind: "linear" as const, direction: "horizontal" as const };
    // Half an inch along the line, clear of grid T2.
    const moved = documents.dimension(ctx, { ...overall, offset: units.in(-0.5), textMove: { along: units.in(0.5) } });
    // In the middle, with the grid hidden behind the text.
    const masked = documents.dimension(ctx, { ...overall, offset: units.in(-0.9), mask: true });

    const detail = documents.planView(ctx, { level, name: "Column at Grid T1", scale: 12, discipline: "structure" });
    documents.setCrop(ctx, detail, { from: at(-1, -1.5), to: at(2.5, 1.5) });
    const toGrid = documents.dimension(ctx, { view: detail, from: at(1, 0), to: at(0, -10), refs: [{ elementId: column, anchor: "center" }, { elementId: g1!, anchor: "start" }], kind: "linear", direction: "horizontal", offset: units.in(1) });

    const sheet = documents.sheet(ctx, { number: "S-990", name: "DIMENSION TEXT", discipline: "structure" });
    documents.place(ctx, sheet, plan, { x: units.mm(250), y: units.mm(250) });
    documents.place(ctx, sheet, detail, { x: units.mm(560), y: units.mm(250) });
    ctx.report("Two overall dimensions read clear of grid T2, and a column detail dimensioned to grid T1", { plan, detail, sheet, moved, masked, toGrid });
  },
});
