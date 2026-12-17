/**
 * Save a change, then undo your own saved revision from a script (#1335).
 *
 * Use a disposable Showcase. "inspect" (the default) reads the review wall on
 * sheet E-001 and your saved revisions and saves nothing. Run "save" to
 * delete the wall and approve it. Then run "undo" (revision 0 takes back your
 * newest save that still stands, or name one): the preview lists the wall
 * restored with its original id, and approving lands one undo step. Only your
 * own revisions can be undone; the undo is refused when anyone has changed
 * the same elements since. An undo is the only edit in its script.
 *
 * Read-only start: npm run example -- undo-own-revision --showcase
 */
import { branches, defineScript } from "@permitzip/bim-script";

const wall = "group-review-already";

export default defineScript({
  kind: "layout",
  reads: { ids: ["group-review-already", "sheet-e001"], undo: true },
  notes: { publicNote: "Save a change to a synthetic Showcase wall, then undo the agent's own saved revision." },
  parameters: {
    step: {
      type: "choice", label: "Step", default: "inspect",
      choices: [
        { value: "inspect", label: "Read the wall and your saved revisions" },
        { value: "save", label: "Save a change: delete the isolated review wall" },
        { value: "undo", label: "Undo your own saved revision" },
      ],
    },
    revision: { type: "number", label: "Revision to undo (0: your newest that still stands)", integer: true, min: 0, default: 0 },
  },
  run(ctx, { step, revision }) {
    if (ctx.model.find("sheet-e001")?.kind !== "sheet") {
      if (step !== "inspect") throw new Error("Use a disposable copy of the Showcase model.");
      ctx.report("Exercise needs Showcase", "Open a disposable Showcase copy and start with sheet E-001.");
      return;
    }
    const present = ctx.model.find(wall)?.kind === "wall";
    if (step === "save") {
      if (!present) throw new Error("The review wall is already gone; run the undo step first.");
      ctx.edit({ type: "delete_elements", ids: [wall], policy: "refuse" });
      ctx.label("Delete the isolated Showcase review wall");
      return;
    }
    if (step === "undo") {
      const undone = branches.undo(ctx, revision > 0 ? { revision } : undefined);
      ctx.label(`Undo Rev ${undone}`);
      return;
    }
    ctx.report("Undo exercise", {
      revision: ctx.model.revision,
      wallPresent: present,
      mine: branches.ownRevisions(ctx).slice(0, 5),
    });
  },
});
