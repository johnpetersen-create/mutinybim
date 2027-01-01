// SPDX-License-Identifier: Apache-2.0
/**
 * Draw one greyed element in full ink in one view.
 *
 * A discipline plan prints other trades' work grey. `halftoneElements: []`
 * doesn't undo that: it only ends the greys the view lists by id.
 *
 * - `documents.elementInk` says whether a view greys an element and which rule
 *   does: the view's list, a group or phase, a category or the discipline.
 * - `fullInkElements: [id]` draws that element in full ink in that view. Its
 *   own discipline, the other elements and every other view stay as they were.
 * - `fullInkElements: []` hands it back to the view's normal rules.
 *
 * Run it: `npm run example -- full-ink-element`.
 */
import { building, defineScript, documents, equipment, units } from "@permitzip/bim-script";

const { ft } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(2260 + x), y: ft(1600 + y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Print one electrical device in full ink on a mechanical plan, and leave the others grey." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const panel = (id: string, mark: string, x: number) => equipment.place(ctx, { id, level, type: "builtin:panelboard-125-208-1ph@3", at: at(x, 5), height: units.in(48), mark, discipline: "electrical" }).id;
    const co = panel("full-ink-co", "CO-1", 4);
    const other = panel("full-ink-other", "LP-1", 10);
    const plan = documents.planView(ctx, { id: "full-ink-plan", level, name: "Mechanical Plan, Full Ink Example", discipline: "mechanical", scale: 48, crop: { from: at(0, 0), to: at(14, 10) } });

    const before = documents.elementInk(ctx, plan, co);
    documents.setView(ctx, plan, { halftoneElements: [] });
    const cleared = documents.elementInk(ctx, plan, co);
    documents.setView(ctx, plan, { fullInkElements: [co] });
    ctx.report("CO-1 on the mechanical plan", {
      before, afterClearingTheGreyList: cleared, afterFullInk: documents.elementInk(ctx, plan, co),
      listed: documents.viewSettings(ctx, plan).fullInkElementIds,
    });
    ctx.report("LP-1, left alone", documents.elementInk(ctx, plan, other));
  },
});
