/**
 * What changed between two saved versions, in quantities (#2274).
 *
 * Save a version named "Issue 1" in the Versions panel, make the revision,
 * then save "Issue 2". This script reads the quantity change between them:
 * the host resolves both names through the model's saved versions and reads
 * only the elements that changed, before the script runs. Each line names
 * the elements behind it, and the changed elements are counted per kind as
 * added, modified or removed. Nothing is priced: pass `change.lines` to
 * `cost.priceDelta` with your own book when you want money. Saves nothing.
 *
 * On a model server without saved versions (or before both are saved) the
 * script reports why, in words.
 *
 * Read-only start: npm run example -- version-delta --showcase
 */
import { cost, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { versionDelta: { from: "Issue 1", to: "Issue 2" } },
  notes: { publicNote: "Read the quantity change between two saved versions of the model. Quantities only." },
  parameters: {},
  run(ctx) {
    let change;
    try {
      change = cost.versionDelta(ctx, { from: "Issue 1", to: "Issue 2" });
    } catch (err) {
      ctx.report("Version change", { compared: false, reason: err instanceof Error ? err.message : String(err) });
      return;
    }
    ctx.report("Version change", {
      compared: true,
      from: `${change.fromName} (version ${change.fromRevision})`,
      to: `${change.toName} (version ${change.toRevision})`,
      changedElements: change.changedCount,
      elements: { added: change.elements.added, modified: change.elements.modified, removed: change.elements.removed },
      byKind: change.elements.byKind.map((row) => `${row.kind}: ${row.added} added, ${row.modified} modified, ${row.removed} removed`),
      lines: change.lines.map((line) => ({ change: line.label, elements: (line.contributors ?? []).map((c) => c.elementId) })),
      digest: change.digest,
    });
  },
});
