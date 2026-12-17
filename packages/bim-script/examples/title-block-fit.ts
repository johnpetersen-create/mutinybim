// SPDX-License-Identifier: Apache-2.0
/**
 * Long title block values fit their slots, and Print Proof flags the ones that cannot.
 *
 * On the built-in 36x24 (ARCH D) title block, a project name or sheet title longer than its
 * slot wraps at word boundaries onto a second line, then shrinks (down to 1.8 mm text) if two
 * lines are still too long. The SVG on screen and the PDF print the same lines at the same size.
 * A value that does not fit even then prints cut short with "…", and `documents.proofSheet`
 * reports it as `title_block_overflow`: the sheet is not issuable until it is shortened.
 * The same proof reports a viewport that runs under the title block as `viewport_overhang`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Fit long title block values and proof the sheets");
    ctx.note({ publicNote: "Two structural sheets: one whose long values wrap to fit, one with a value too long for any slot and a plan under the title block." });
    const fields = { project_name: "Multi-Modal Transportation Facility (Parking Garage)", drawn_by: "AB", checked_by: "CD" };
    // Wraps: the project name and the title each take two lines of their slot at their own size.
    const fits = documents.sheet(ctx, { number: "S-611", name: "SCHEDULES - FOUNDATIONS, COLUMNS & PRECAST PIECES", discipline: "structural", fields });
    // Does not fit: a 90-character client line is cut short even at 1.8 mm text.
    const tooLong = documents.sheet(ctx, {
      number: "S-612",
      name: "PRECAST CONNECTION DETAILS",
      discipline: "structural",
      fields: { ...fields, client: "Metropolitan Regional Transit Authority, Capital Programs and Facilities Design Division" },
    });
    // A plan placed so its right edge runs under the title block strip.
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const plan = documents.planView(ctx, { level, name: "Level 1 - Precast Key Plan", scale: 96, crop: { from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(60), y: units.ft(40) } } });
    documents.place(ctx, tooLong, plan, { x: units.mm(760), y: units.mm(300) }, 96);

    const ok = documents.proofSheet(ctx, fits);
    // Existing plan labels can fill a bounded report before these two findings.
    // Keep the complete counts and show the details this example demonstrates.
    const bad = documents.proofSheet(ctx, tooLong, { kinds: ["title_block_overflow", "viewport_overhang"] });
    ctx.report(`${ok.sheetNumber}: ${ok.counts.title_block_overflow} title block overflow(s); ${bad.sheetNumber}: ${bad.counts.title_block_overflow} overflow(s), ${bad.counts.viewport_overhang} viewport overhang(s)`, {
      fits: { sheet: ok.sheetNumber, findings: ok.findings.map((f) => f.kind) },
      tooLong: { sheet: bad.sheetNumber, counts: bad.counts, findings: bad.findings.map((f) => f.kind), messages: bad.findings.map((f) => f.message) },
    });
  },
});
