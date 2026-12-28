/**
 * Put words on every review markup so a printed check set explains itself.
 * A mark with no note prints as a bare stroke; this finds those strokes,
 * writes their note and queues the sheet image with each note beside its mark.
 */
import { defineScript, documents, markups } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Put words on every review markup");
    ctx.note({ publicNote: "Draw three review marks on a sample sheet, write the missing notes and queue a check-set image with each note printed beside its mark." });
    const sheet = documents.sheet(ctx, { number: "QC-901", name: "Markup Notes Check Set" });

    // An X drawn as two strokes. Both carry the same note, so the sheet prints it once.
    const moved = "Move this diffuser clear of the light fixture.";
    markups.add(ctx, sheet, { id: "note-x-1", points: [{ x: 120, y: 120 }, { x: 140, y: 140 }], note: moved });
    markups.add(ctx, sheet, { id: "note-x-2", points: [{ x: 140, y: 120 }, { x: 120, y: 140 }], note: moved });
    // The shelf would cover the drawing note. The label moves and keeps its tip.
    ctx.edit({ type: "create_text_note", ownerId: sheet, itemId: "grille-note", at: { x: 306, y: 175 },
      width: 100, paragraphs: [{ runs: [{ text: "Grille G-01" }] }] });
    markups.callout(ctx, sheet, { id: "note-callout", at: { x: 260, y: 200 }, text: "Tag this grille so it can be scheduled." });
    // A circle and an arrow drawn with no words yet.
    markups.add(ctx, sheet, { id: "note-bare-circle", points: [{ x: 170, y: 126 }, { x: 180, y: 120 }, { x: 190, y: 126 }, { x: 190, y: 136 }, { x: 180, y: 142 }, { x: 170, y: 136 }], smartShape: "circle" });
    markups.arrow(ctx, sheet, { id: "note-bare-arrow", from: { x: 215, y: 131 }, to: { x: 193, y: 131 } });

    const bare = markups.list(ctx, sheet).filter((m) => !m.note).map((m) => m.id);
    markups.setNote(ctx, bare, "Confirm this duct size against the schedule.");

    const after = markups.list(ctx, sheet, { includePaperPoints: true });
    ctx.report("Review markups and their notes", {
      strokes: after.length,
      firstStrokeMm: after.find(m => m.id === "note-x-1")?.paperPointsMm,
      strokesThatHadNoNote: bare,
      strokesStillWithoutNote: after.filter((m) => !m.note).map((m) => m.id),
      notes: [...new Set(after.map((m) => m.note))],
    });
    markups.renderSheet(ctx, sheet, { focusStatus: "open", label: "QC-901 check set: every markup with its note" });
  },
});
