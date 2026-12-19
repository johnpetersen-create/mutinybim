import { defineScript } from "@permitzip/bim-script";

// Run on Main. Use the complete reported array as reads.linkedRevisions
// in a separate report on an open direct proposal. Never use model_reference IDs.
// On that copy, use reads.all and the full pin array, then call
// documents.renderSheet(ctx, "M-101") or
// documents.exportModel(ctx, { format: "pdf", scope: { sheet: "M-101" } }).
export default defineScript({
  kind: "report",
  reads: { linked: true },
  parameters: {},
  run(ctx) {
    const linked = ctx.model.linkedModels().filter(m => m.source === "host");
    if (!linked.length || linked.some(m => !m.revision || !/^[a-f0-9]{64}$/.test(m.revision))) {
      ctx.report("IFC", "No complete hosted revision set. Branch linked checks are unverified.");
      return;
    }
    ctx.report("linkedRevisions", linked.map(m => m.revision));
  },
});
