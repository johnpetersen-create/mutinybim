/**
 * Preview a synthetic review sheet under an exact action receipt.
 * The legacy export path is not invoked: this script's export is excluded.
 * Pass preview_sample_sheet: false for a no-edit report with no apply step.
 * The sample sheet is G-714, a number the Showcase leaves free, so it previews there too.
 */
import { defineScript, documents, drafting, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"] },
  parameters: { preview_sample_sheet: { type: "boolean", label: "Preview the synthetic action review sheet", default: true } },
  run(ctx, values) {
    ctx.reviewActions();
    ctx.report("Native sheets the script can read", { count: ctx.model.ofKind("sheet").length });
    ctx.export({ target: "ifc", scope: { kind: "model" }, label: "Excluded synthetic model export", fileName: "not-written.ifc" });
    if (!values.preview_sample_sheet) return;
    ctx.label("Add synthetic action receipt notes");
    ctx.note({ publicNote: "Document a synthetic model action review. The IFC export is excluded." });
    const sheet = documents.sheet(ctx, { number: "G-714", name: "Synthetic action receipt", discipline: "general" });
    drafting.note(ctx, { view: sheet, at: { x: units.mm(90), y: units.mm(102) }, width: units.mm(430), textHeight: units.mm(4),
      text: ["SYNTHETIC ACTION REVIEW", "The preview lists model changes and an excluded IFC export.", "Saving requires the matching receipt, the same reviewed inputs and normal approval."].join("\n") });
  },
});
