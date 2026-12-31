/**
 * Suggest vector Gantt bars on a linked PDF page, apply dates a person confirmed on the page,
 * review them, and turn the confirmed bands into 4D construction stages in one reviewable,
 * single-undo batch (#2357).
 *
 * On Showcase, sheet G-949 links a synthetic vector programme page (`underlay-g949-programme`).
 * Step 1: `documents.suggestPdfGanttBands` reads the vector bars — every endpoint stays `pending`.
 * Step 2: A person confirms the dates on the page (Equipment delivery runs past the last printed
 * week, so its end stays `pending`).
 * Step 3: `documents.reviewPdfGantt` validates the person-confirmed dates against the linked page.
 * Step 4: `schedule.applyPdfGanttStages` stages ONLY the confirmed bands as native construction
 * stages (`g949-survey`, `g949-slab-pour`) via `schedule.addStage`/`schedule.editStage` with
 * explicit `onUnconfirmed: "skip"` so the pending band is never silently staged.
 */
import { defineScript, documents, schedule } from "@permitzip/bim-script";

const programme = "underlay-g949-programme";
// Keep the stored digest of the PDF whose dates a person confirmed. Update both together after a reissue.
const confirmedFile = `sha256:${"6d0a".repeat(16)}`;

// Dates a person read on page 1 of the programme PDF; omitted endpoints remain pending.
const confirmedDates: Readonly<Record<string, { readonly start?: string; readonly endExclusive?: string }>> = {
  survey: { start: "2026-02-02", endExclusive: "2026-02-09" },
  "slab-pour": { start: "2026-02-09", endExclusive: "2026-02-23" },
  "equipment-delivery": { start: "2026-02-16" },
};

export default defineScript({
  kind: "layout",
  reads: { ids: ["underlay-g949-programme"], kinds: ["construction_stage"] },
  parameters: {},
  run(ctx) {
    const suggested = documents.suggestPdfGanttBands(ctx, programme);
    if (suggested.status !== "ready") {
      ctx.report("PDF Gantt to stages", { status: suggested.status, note: suggested.reason });
      return;
    }
    if (suggested.source.sourceDigest !== confirmedFile) {
      ctx.report("PDF Gantt to stages", { note: "The linked PDF changed or has no stored digest. Confirm the dates on the current page before staging." });
      return;
    }

    // Every suggested bar comes back with pending endpoints; attach only the dates the person confirmed.
    const rows = suggested.bands.map((band) => {
      const dates = confirmedDates[band.id];
      return {
        id: band.id,
        label: band.label ?? band.id,
        start: dates?.start ? { state: "confirmed" as const, locator: band.start.locator, date: dates.start } : band.start,
        endExclusive: dates?.endExclusive ? { state: "confirmed" as const, locator: band.endExclusive.locator, date: dates.endExclusive } : band.endExclusive,
      };
    });

    const review = documents.reviewPdfGantt(ctx, { source: { underlayId: programme }, rows });

    // Stage only confirmed bands in one reviewable, single-undo batch (pending bands are skipped explicitly).
    ctx.note({ publicNote: "Stage confirmed PDF Gantt bands from G-949 as 4D construction stages" });
    const staged = schedule.applyPdfGanttStages(ctx, review, {
      stagePrefix: "g949-",
      onUnconfirmed: "skip",
      linkSequential: true,
      updateExisting: true,
    });

    ctx.report("Suggested vector bars", {
      count: suggested.bands.length,
      scope: suggested.scope,
      bands: suggested.bands.map((b) => ({ id: b.id, label: b.label, rowBand: b.rowBand, geometry: b.geometry, bar: b.bar.region, startState: b.start.state, endState: b.endExclusive.state })),
    });
    ctx.report("Confirmed review", {
      confirmed: review.confirmedCount,
      pending: review.pendingCount,
      invalid: review.invalidCount,
      summary: review.summary,
    });
    ctx.report("Staged construction stages", staged);
  },
});
