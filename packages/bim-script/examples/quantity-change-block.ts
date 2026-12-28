/**
 * A live quantity change table on a sheet (#2274, Showcase G-935).
 *
 * Reads the quantity change the named elements make to the model as it stands
 * (cost.quantityChange): the model without them against the model with them,
 * and counts those elements per kind.
 * Then it puts the same table on a new sheet as a live block
 * (cost.quantityChangeBlock with documents.placeCalcBlock). The block keeps
 * only the two issue names and the element ids; each time the sheet draws or
 * prints it measures them again, so an edit to one of them, or its undo,
 * changes the printed lines. The earlier issue is the model without those
 * elements, not a saved copy: cost.versionDelta compares saved versions (the
 * version-delta example). Quantities only.
 *
 * The default elements are the Showcase's C-101 storm network.
 *
 * Run it: npm run example -- quantity-change-block --showcase
 */
import { cost, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  notes: { publicNote: "A live table of the quantities some elements add, on a new sheet. Quantities only." },
  parameters: {
    added: { type: "text", label: "Elements the later issue added (ids, comma-separated)", default: "ci-1,ci-2,smh-1,of-1,st-101-s1,st-102-s1,st-103-s1", maxLength: 400 },
    from: { type: "text", label: "Earlier issue's name", default: "Issue 1", maxLength: 80 },
    to: { type: "text", label: "Later issue's name", default: "Issue 2", maxLength: 80 },
  },
  run(ctx, { added, from, to }) {
    const ids = added.split(",").map((id) => id.trim()).filter((id) => id !== "");
    const change = cost.quantityChange(ctx, { added: ids });
    ctx.report("Quantity change", {
      from: `${from} (this model without the elements below)`,
      to,
      elements: change.present,
      notInModel: change.missing,
      lines: change.lines.map((line) => ({ change: line.label, elements: (line.contributors ?? []).map((c) => c.elementId) })),
      addedByKind: change.elements.byKind.map((row) => `${row.added} ${row.kind}`),
      digest: change.digest,
    });
    if (change.present.length === 0) {
      ctx.label("None of the named elements is in this model: nothing placed");
      return;
    }
    const block = cost.quantityChangeBlock({ from, to, added: ids });
    const sheet = documents.sheet(ctx, { number: "G-936", name: "QUANTITY CHANGE (LIVE)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(19), y: units.mm(40) }, { title: `QUANTITY CHANGE FROM ${from.toUpperCase()} TO ${to.toUpperCase()}`, options: block.options, textSize: units.mm(2.6) });
    ctx.label(`Live quantity change table for ${change.present.length} elements on G-936`);
  },
});
