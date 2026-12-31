/**
 * Which construction stage some elements were in at two saved versions, and
 * which elements changed stage between them (#2350).
 *
 * Save a version named "Stage plan A" in the Versions panel, move an element
 * to another stage, then save "Stage plan B". This script reads the stage of
 * the Showcase's four E&SC elements at both versions with schedule.stageAt and
 * compares them with schedule.stageChanges({ from, to, onlyChanged: true }):
 * the host reads only those elements, and the stages they store, from the
 * model's history before the script runs. Each row says assigned (with the
 * stage as it was saved then), unassigned, absent (not in the model then) or
 * unread, and unreadable rows are never silently counted as unchanged.
 *
 * It also reads the same rows for the model as it stands (schedule.stageNow)
 * and puts them on a new sheet G-996 as a live block (schedule.stageBlock with
 * documents.placeCalcBlock), which reads the stages again each time the sheet
 * draws. It never restores a version.
 *
 * On a model server without saved versions (or before both are saved) the
 * script says why, in words, and still places the live block.
 *
 * Run it: npm run example -- stage-at --showcase
 */
import { defineScript, documents, schedule, units } from "@permitzip/bim-script";

const ELEMENTS = ["esc-lod-1", "esc-ce-1", "esc-ps-1", "fl-esc-sf-south"];
const VERSIONS = ["Stage plan A", "Stage plan B"];

export default defineScript({
  kind: "layout",
  // Reads are plain values (the host reads them before the script runs): the same ids and versions as above.
  reads: {
    ids: ["esc-lod-1", "esc-ce-1", "esc-ps-1", "fl-esc-sf-south"],
    kinds: ["sheet", "construction_stage"],
    stageAt: { ids: ["esc-lod-1", "esc-ce-1", "esc-ps-1", "fl-esc-sf-south"], at: ["Stage plan A", "Stage plan B"] },
  },
  notes: { publicNote: "Read which construction stage four elements were in at two saved versions, filter stage changes, and place a live stage table." },
  parameters: {},
  run(ctx) {
    const stageWords = (row: { state: string; stageId?: string; stage?: { name: string } | null }) =>
      row.state === "assigned" ? (row.stage?.name ?? `${row.stageId} (stage record unreadable)`) : row.state;
    try {
      const first = schedule.stageAt(ctx, { at: VERSIONS[0]! });
      const comparison = schedule.stageChanges(ctx, { from: VERSIONS[0]!, to: VERSIONS[1]! });
      const changedOnly = schedule.stageChanges(ctx, { from: VERSIONS[0]!, to: VERSIONS[1]!, onlyChanged: true });
      ctx.report("Saved stages", {
        read: true,
        firstRevision: first.revision,
        versions: [comparison.from, comparison.to].map((v) => `${v.name ?? v.at} (revision ${v.revision})`),
        counts: comparison.counts,
        rows: comparison.rows.map((r) => ({ element: r.id, status: r.status, [VERSIONS[0]!]: stageWords(r.from), [VERSIONS[1]!]: stageWords(r.to) })),
        changedStage: changedOnly.rows.map((r) => ({ element: r.id, from: stageWords(r.from), to: stageWords(r.to) })),
        notAssessed: comparison.notAssessed,
      });
    } catch (err) {
      ctx.report("Saved stages", { read: false, reason: err instanceof Error ? err.message : String(err) });
    }
    const now = schedule.stageNow(ctx, ELEMENTS);
    ctx.report("Stages now", now.rows.map((r) => ({ element: r.id, stage: stageWords(r) })));
    const block = schedule.stageBlock(ELEMENTS);
    const sheet = documents.sheet(ctx, { number: "G-996", name: "CONSTRUCTION STAGE (LIVE)" });
    documents.placeCalcBlock(ctx, sheet, block.template, { x: units.mm(19), y: units.mm(40) }, { title: "CONSTRUCTION STAGE OF FOUR SITE ELEMENTS", options: block.options, textSize: units.mm(2.6) });
    ctx.label("Read saved construction stages and placed a live stage table on G-996");
  },
});
