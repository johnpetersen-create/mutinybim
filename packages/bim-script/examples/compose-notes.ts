/**
 * Notes composed across a view. A window jamb whose notes were dropped in a heap beside the work, every leader routed
 * (`route: "auto"`) and following a line's named point, plus one note placed by hand:
 *
 * 1. `drafting.composeNotes` proposes where the routed notes should sit. It changes nothing; the report shows each
 *    note's outcome and move, and the view's conflicts before and after, read from the drawing with the moves made.
 * 2. `drafting.applyComposition` makes the moves as ordinary note moves. The note placed by hand, every tip and what
 *    each leader follows stay as they were.
 *
 * A note can be kept out with `lock`, or the proposal limited with `only`. A view the composer can't fix is reported
 * `unresolved`, and each such note says what still collides.
 */
import { defineScript, units, drafting } from "@permitzip/bim-script";

const mm = units.mm;
const pt = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const view = drafting.view(ctx, { name: "WINDOW JAMB, NOTES COMPOSED", scale: 10, discipline: "architecture" });
    drafting.line(ctx, { view, from: pt(0, -200), to: pt(0, 1400), lineStyle: "wide" });
    drafting.line(ctx, { view, from: pt(200, -200), to: pt(200, 1400), lineStyle: "wide" });
    const head = drafting.line(ctx, { view, from: pt(-60, 1000), to: pt(260, 1000) });
    const sill = drafting.line(ctx, { view, from: pt(-60, 200), to: pt(260, 200) });
    const trim = drafting.line(ctx, { view, from: pt(200, 560), to: pt(260, 560) });
    // Dropped in a heap: overlapping words, crossing leaders.
    drafting.note(ctx, { view, at: pt(520, 760), text: "HEAD FLASHING, LAP OVER WRB", width: mm(34), leaders: [{ to: drafting.follow(ctx, head, "end"), route: "auto" }] });
    drafting.note(ctx, { view, at: pt(530, 730), text: "SILL PAN FLASHING, END DAMS", width: mm(34), leaders: [{ to: drafting.follow(ctx, sill, "end"), route: "auto" }] });
    drafting.note(ctx, { view, at: pt(540, 700), text: "INTERIOR TRIM", width: mm(34), leaders: [{ to: drafting.follow(ctx, trim, "end"), route: "auto" }] });
    const placed = drafting.note(ctx, { view, at: pt(520, 1260), text: "WRB, PLACED BY HAND", width: mm(34), leaders: [{ to: pt(0, 1200), elbow: pt(400, 1230) }] });
    drafting.fitCrop(ctx, view);

    const proposal = drafting.composeNotes(ctx, { view });
    ctx.report("Proposal", {
      status: proposal.status,
      before: proposal.before,
      after: proposal.after,
      notes: proposal.notes.map((n) => ({ note: n.itemId, outcome: n.outcome, movePaperMm: n.movePaperMm, reason: n.reason })),
    });
    const moved = drafting.applyComposition(ctx, proposal);
    ctx.report("Applied", { moved, placedByHandStays: proposal.notes.find((n) => n.itemId === placed)?.outcome });
  },
});
