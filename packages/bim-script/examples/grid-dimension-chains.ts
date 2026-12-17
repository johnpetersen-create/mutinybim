// SPDX-License-Identifier: Apache-2.0
/**
 * Grid dimension strings on a framing plan: a precast parking deck with twelve
 * grid lines 30'-0" apart and four lettered lines 60'-0" apart, at 1/16" = 1'-0" so the whole deck fits on one sheet.
 * The numbered grids get a bay string along the top, just inside the bubbles,
 * with the 330'-0" overall further out; the lettered grids get the same down the
 * left side. A twelve-point drafting.dimension draws a second bay string along
 * the bottom; each of its points follows a grid line's south end.
 */
import { building, defineScript, documents, drafting, units } from "@permitzip/bim-script";

const BAYS = 11;
const BAY_FT = 30;
const ROWS = 3;
const ROW_FT = 60;
const RUN_FT = 20;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["grid", "view", "drawing_item"] },
  parameters: {},
  run(ctx) {
    ctx.label("Dimension a framing plan's grid lines");
    ctx.note({ publicNote: "Synthetic parking deck grid; bay strings sit inside the grid bubbles with an overall dimension." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const north = ROWS * ROW_FT;
    const east = BAYS * BAY_FT;
    const numbered = Array.from({ length: BAYS + 1 }, (_, i) =>
      building.grid(ctx, { level, label: String(i + 1), from: { x: units.ft(i * BAY_FT), y: units.ft(-RUN_FT) }, to: { x: units.ft(i * BAY_FT), y: units.ft(north + RUN_FT) } }));
    const lettered = ["A", "B", "C", "D"].map((label, i) =>
      building.grid(ctx, { level, label, from: { x: units.ft(-RUN_FT), y: units.ft(i * ROW_FT) }, to: { x: units.ft(east + RUN_FT), y: units.ft(i * ROW_FT) } }));
    const plan = documents.planView(ctx, { level, name: "Level 1 Framing Plan", scale: 192, discipline: "structure" });

    // Along the top and down the left, just inside the bubbles; each with its overall.
    documents.autoDimension(ctx, { view: plan, elements: numbered, mode: "chain", side: "top", overall: true });
    documents.autoDimension(ctx, { view: plan, elements: lettered, mode: "chain", side: "left", overall: true });

    // Twelve points, one string 1/4" inside the south ends: each point follows its grid line.
    const south = numbered.map((_, i) => ({ x: units.ft(i * BAY_FT), y: units.ft(-RUN_FT) }));
    const bottom = drafting.dimension(ctx, {
      view: plan,
      points: south,
      kind: "linear",
      direction: "horizontal",
      offset: units.in(-0.25),
      refs: numbered.map((elementId) => ({ elementId, anchor: "start" as const })),
    });

    const sheet = documents.sheet(ctx, { number: "S-101", name: "LEVEL 1 FRAMING PLAN", discipline: "structure" });
    documents.place(ctx, sheet, plan, { x: units.mm(400), y: units.mm(300) });
    ctx.report(`${numbered.length} numbered and ${lettered.length} lettered grid lines dimensioned on ${plan}`, { plan, sheet, bottom, bays: BAYS, overallFt: east });
  },
});
