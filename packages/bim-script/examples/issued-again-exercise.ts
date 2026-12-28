import { defineScript, documents } from "@permitzip/bim-script";

/**
 * Showcase G-034: the hosted Files page says which sheets of an issued set a
 * later issued set issued again, matched by sheet number. The history lives in
 * the hosted app's file store, not in the model. This prepares the sheet side
 * of the exercise: it reads G-034's number and revision table, and adds the next
 * revision row so the reissue prints on the sheet before it is issued again.
 * Run it twice and the second run adds nothing.
 */
export default defineScript({
  kind: "layout",
  reads: { issuedAgain: true, kinds: ["sheet"] },
  parameters: {},
  run(ctx) {
    const history = documents.issuedAgain(ctx);
    if (history !== null) ctx.report("Issued again", history);
    const found = documents.sheets(ctx).find((s) => s.number === "G-034");
    if (!found) {
      ctx.report("Open Showcase", "G-034 is the issued-again exercise sheet. Run this on a Showcase model.");
      return;
    }
    const sheet = ctx.model.get(found.id);
    const props = (Reflect.get(sheet, "props") ?? {}) as { revisions?: readonly { number: string; date: string; description: string }[] };
    const revisions = props.revisions ?? [];
    ctx.report("Sheet", { id: found.id, number: found.number, title: found.title });
    ctx.report("Revisions before", revisions);
    const reissue = { number: "2", date: "2026-11-30", description: "Reissued for coordination" };
    if (revisions.some((r) => r.number === reissue.number)) {
      ctx.report("Reissue row", "Already on the sheet. Issue G-034 again under a new issue name.");
      return;
    }
    documents.setSheet(ctx, found.id, { revisionPatch: { upsert: [reissue] } });
    ctx.report("Reissue row", reissue);
    ctx.note({ publicNote: "Adds revision 2 to G-034 before it is issued again. The Files page matches issued sets by sheet number." });
    ctx.label("Add the reissue row to G-034");
  },
});
