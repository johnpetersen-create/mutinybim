/**
 * Read a programme from a linked PDF Gantt chart by dates a person confirmed on the page. On the Showcase, sheet
 * G-949 links a synthetic programme page. For your own PDF, link it with documents.linkCad (format "pdf"), read the page, and
 * write one row per band: where each end sits on the page (fractions from the top left) and the date printed
 * there, or pending when the page does not say. Read only: nothing reads the bars, and nothing is edited.
 */
import { defineScript, documents } from "@permitzip/bim-script";

const programme = "underlay-g949-programme";
// Keep the stored digest of the file whose dates you confirmed. Update both together after a reissue.
const confirmedFile = `sha256:${"6d0a".repeat(16)}`;
/** A small box around one bar end on page 1, as fractions of the page from its top left. */
const at = (left: number, top: number) => ({ kind: "pdf_page", page: 1, region: { left, top, right: left + 0.026, bottom: top + 0.1 } });

export default defineScript({
  kind: "layout",
  reads: { ids: ["underlay-g949-programme"] },
  parameters: {},
  run(ctx) {
    if (ctx.model.find(programme)?.kind !== "drawing_underlay") {
      ctx.report("Programme from a PDF Gantt", { note: "Open the saved synthetic Showcase: sheet G-949 links the programme page." });
      return;
    }
    const review = documents.reviewPdfGantt(ctx, {
      source: { underlayId: programme },
      rows: [
        { id: "survey", label: "Survey", start: { state: "confirmed", locator: at(0.237, 0.356), date: "2026-02-02" },
          endExclusive: { state: "confirmed", locator: at(0.404, 0.356), date: "2026-02-09" } },
        { id: "slab-pour", label: "Slab pour", start: { state: "confirmed", locator: at(0.404, 0.512), date: "2026-02-09" },
          endExclusive: { state: "confirmed", locator: at(0.738, 0.512), date: "2026-02-23" } },
        // The bar runs past the last printed week: its end stays pending until someone confirms it.
        { id: "equipment-delivery", label: "Equipment delivery", start: { state: "confirmed", locator: at(0.571, 0.669), date: "2026-02-16" },
          endExclusive: { state: "pending", locator: at(0.925, 0.669) } },
      ],
    });
    if (review.source.sourceDigest !== confirmedFile) {
      ctx.report("Programme from a PDF Gantt", { note: "The linked file changed or has no stored digest. Confirm the dates on the current programme page." });
      return;
    }
    ctx.report("Programme from a PDF Gantt", {
      source: review.source, confirmed: review.confirmedCount, pending: review.pendingCount, invalid: review.invalidCount,
      rows: review.rows.map((row) => ({ id: row.id, label: row.label, status: row.status, start: row.start, endExclusive: row.endExclusive, pending: row.pending, reason: row.reason })),
      summary: review.summary, scope: review.scope,
    });
  },
});
