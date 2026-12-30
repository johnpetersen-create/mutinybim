// SPDX-License-Identifier: Apache-2.0
/**
 * Save a reusable named, ordered sheet set (`kind: "sheet_set"`), inspect saved
 * sets, reorder it, and export a combined vector PDF in the set's authored order.
 *
 * Run it: `npm run example -- sheet-sets`.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Save a named, ordered Permit Set for repeatable combined PDF printing." },
  reads: { kinds: ["sheet", "sheet_set"] },
  parameters: {},
  run(ctx) {
    const existing = ctx.model.ofKind("sheet");
    const first = existing[0]?.id ?? documents.sheet(ctx, { number: "A-101", name: "Floor Plan" });
    const second = existing[1]?.id ?? documents.sheet(ctx, { number: "M-101", name: "Mechanical Plan" });

    const setId = documents.sheetSet(ctx, {
      name: "Permit Review Set",
      sheets: [second, first],
      purpose: "Permit review",
    });
    documents.updateSheetSet(ctx, setId, {
      name: "Permit Set",
      sheets: [first, second],
      purpose: "Permit",
    });

    const saved = documents.sheetSets(ctx);
    ctx.report("Saved sheet sets", saved.map((s) => ({
      id: s.id,
      name: s.name,
      purpose: s.purpose,
      sheets: s.sheets.map((m) => `${m.number ?? m.id} (${m.id})`),
    })));
    documents.exportModel(ctx, {
      format: "pdf",
      scope: { sheetSet: setId },
      fileName: "Permit-Set.pdf",
    });
    ctx.label("Save ordered Permit Set and queue PDF export");
  },
});
