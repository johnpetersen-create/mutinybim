/** Compare the saved native Showcase linework for two CAD/PDF revision pairs without editing. */
import { defineScript, documents, units } from "@permitzip/bim-script";

const before = "cad-arch-plan-l1";
const after = "cad-arch-plan-l1-rev-b";
const sheets = { before: "cad-arch-plan-l1-pdf", after: "cad-arch-plan-l1-rev-b-pdf" };

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["sheet-a101", "cad-arch-plan-l1", "cad-arch-plan-l1-rev-b", "cad-arch-plan-l1-pdf", "cad-arch-plan-l1-rev-b-pdf"] },
  parameters: {},
  run(ctx) {
    const sheet = ctx.model.find("sheet-a101");
    if (sheet?.kind !== "sheet" || ![before, after, sheets.before, sheets.after].every((id) => ctx.model.find(id)?.kind === "drawing_underlay")) {
      ctx.report("CAD and PDF revision pair", { note: "Open the saved synthetic Showcase with all four linked vector drawings." });
      return;
    }
    const result = documents.compareUnderlayLinework(ctx, before, after, { grid: units.mm(1), pairTolerance: units.mm(50), limit: 4, sheets });
    const check = result.sheetCheck;
    if (!check) throw new Error("Missing cross-check of the two CAD/PDF pairs.");
    ctx.report("CAD and PDF revision pair", {
      sheet: sheet.number, revision: check.modelRevision, scope: check.scope, agreed: check.agreedCount,
      cadOnly: check.cadOnly, cadOnlyCount: check.cadOnlyCount, sheetOnlyCount: check.sheetOnlyCount, summary: check.summary,
    });
  },
});
