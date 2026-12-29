// SPDX-License-Identifier: Apache-2.0
/** Put local citations on a drawing and read back the cells. Run with npm run example -- code-reference-schedule. */
import { defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Print a synthetic service access reference and verify that the sheet uses the local citation." },
  reads: { kinds: ["rule", "sheet", "view", "viewport"] },
  parameters: {},
  run(ctx) {
    const id = documents.addCodeReference(ctx, {
      ruleId: "sample.access", title: "Service access", summary: "Keep the access route clear.", discipline: "general",
      citation: { instrument: "Synthetic brief", edition: "1", section: "G.2" },
    });
    const view = documents.schedule(ctx, {
      name: "Project code references", classes: ["doc.code_reference"],
      columns: ["discipline", "citation", "title", "summary", "verification"],
      filters: [{ path: "rule_id", op: "equals", value: "sample.access" }], sort: ["section"],
    });
    const sheet = documents.sheet(ctx, { number: "G-CS-01", name: "Study references" });
    documents.place(ctx, sheet, view, { x: units.mm(300), y: units.mm(140) });
    const row = documents.scheduleRows(ctx, view).rows.find((r) => r.element === id);
    if (!row || row.cells.citation !== documents.codeReferences(ctx).find((r) => r.id === id)?.citation) {
      throw new Error("The schedule must show the local reference with its current citation.");
    }
    ctx.report("Reference on G-CS-01", row.cells);
    ctx.label("Place the local code reference schedule");
  },
});
