/**
 * Review synthetic source mount health and copy/link collisions. These are
 * sample host witnesses, not a filesystem scan. preview_sample_sheet: false
 * produces only a report. Run npm run example -- source-intake-review.
 */
import { defineScript, documents, drafting, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet", "drawing_item"] },
  parameters: { preview_sample_sheet: { type: "boolean", label: "Preview the synthetic source intake notes sheet", default: true } },
  run(ctx, values) {
    const report = documents.reviewSourceIntake({
      mounts: [
        { id: "survey", pinnedFileIds: ["base", "notes"], candidates: [{ id: "old", status: "disconnected" }, { id: "relink", status: "read-only" }] },
        { id: "structural", pinnedFileIds: ["grid"], candidates: [{ id: "a", status: "available" }, { id: "b", status: "available" }] },
      ],
      occupiedAliases: ["Review/Notes.txt"],
      requests: [
        { id: "survey-copy", mountId: "survey", fileId: "base", transfer: "copy", destination: "Review/Base.dxf" },
        { id: "note-link", mountId: "survey", fileId: "notes", transfer: "link", destination: "review/notes.TXT" },
        { id: "grid-link", mountId: "structural", fileId: "grid", transfer: "link", destination: "Review/Grid.dxf" },
      ],
    });
    ctx.report("Synthetic source intake review", report);
    if (!values.preview_sample_sheet) return;
    ctx.note({ publicNote: "Add synthetic source intake notes. No aliases, mounts or original files were changed." });
    const sheet = documents.sheet(ctx, { number: "G-709", name: "Synthetic source intake notes", discipline: "general" });
    const lines = [
      ...report.mounts.map((mount) => `${mount.id}: ${mount.status}`),
      ...report.rows.map((row) => `${row.destination}: ${row.status} (${row.transfer})`),
    ];
    drafting.note(ctx, { view: sheet, at: { x: units.mm(90), y: units.mm(100) }, width: units.mm(445), textHeight: units.mm(4),
      text: ["SYNTHETIC SOURCE INTAKE / REVIEW ONLY", ...lines].join("\n") });
  },
});
