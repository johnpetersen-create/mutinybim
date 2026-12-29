// SPDX-License-Identifier: Apache-2.0
/**
 * Proof the whole set, and its drawing index, before it goes out.
 * A plan on A-958 has three callouts: one to an enlarged plan placed on A-959, one to a stair plan on no sheet, and
 * one to a view that was then removed. `documents.proofSet` runs Print Proof on each sheet and reports the two
 * callouts whose head prints "NOT ON A SHEET" or "VIEW REMOVED" (callout_unresolved).
 * `documents.indexCheck` then reads the index issued last time against the sheets: A-958 was renamed and revised
 * since, A-959 was typed as "A959", and A-960 is no longer in the set. It reports and fixes nothing.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

// Clear of the Showcase building and of the other examples.
const pt = (x: number, y: number) => ({ x: units.ft(2400 + x), y: units.ft(1600 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Proof the set and check its drawing index");
    ctx.note({ publicNote: "Report callouts that print an unresolved head, and compare the issued drawing index with the sheets and their title blocks." });
    const level = building.level(ctx, { name: "Set Proof Level", elevation: units.ft(0) });
    const crop = { from: pt(0, 0), to: pt(60, 30) };
    const plan = documents.planView(ctx, { level, name: "Sample set proof plan", scale: 96, crop });
    const enlarged = documents.planView(ctx, { level, name: "Sample enlarged toilets", scale: 48, crop });
    const stair = documents.planView(ctx, { level, name: "Sample stair plan", scale: 48, crop });
    const old = documents.planView(ctx, { level, name: "Sample old detail", scale: 48, crop });
    const callout = (target: string, x: number) => documents.callout(ctx, { view: plan, target, from: pt(x, 5), to: pt(x + 8, 12), head: pt(x, 18) });
    callout(enlarged, 4);
    callout(stair, 22);
    callout(old, 40);
    // The view goes; its callout stays and prints "VIEW REMOVED".
    ctx.edit({ type: "delete_view", viewId: old });
    const planSheet = documents.sheet(ctx, { number: "A-958", name: "FIRST FLOOR PLAN", discipline: "architecture" });
    documents.setSheet(ctx, planSheet, { revisions: [{ number: "1", date: "2026-11-02", description: "Permit" }, { number: "2", date: "2026-12-14", description: "Bid" }] });
    documents.place(ctx, planSheet, plan, { x: units.mm(300), y: units.mm(220) });
    const enlargedSheet = documents.sheet(ctx, { number: "A-959", name: "ENLARGED PLANS", discipline: "architecture" });
    documents.place(ctx, enlargedSheet, enlarged, { x: units.mm(300), y: units.mm(220) });
    const sheets = [planSheet, enlargedSheet];

    // Leave `sheets` out to proof every sheet in the model.
    const proof = documents.proofSet(ctx, { sheets, kinds: ["callout_unresolved"] });
    // The index as issued at revision 1, before the plan sheet was renamed.
    const index = documents.indexCheck(ctx, {
      sheets,
      entries: [
        { number: "A-958", title: "GROUND FLOOR PLAN", revision: "1" },
        { number: "A959", title: "ENLARGED PLANS" },
        { number: "A-960", title: "STAIR PLANS" },
      ],
    });
    ctx.report(
      `${proof.counts.callout_unresolved} unresolved callout(s) over ${proof.sheets.length} sheets; index: ${index.counts.title_differs} title, ${index.counts.revision_differs} revision, ${index.counts.number_format} number format, ${index.counts.not_in_set} not in the set, ${index.counts.not_in_index} not in the index`,
      { proof, index },
    );
  },
});
