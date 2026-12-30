// SPDX-License-Identifier: Apache-2.0
/** Preview a three-pole branch without a neutral on a fresh, disposable Showcase.
 * This models a sample span only. Run npm run example -- phase-only-fill --showcase.
 */
import { defineScript, electrical, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const linkId = "ckt-hp-wh";
    const mark = "WH30";
    if (!ctx.model.find(linkId) || !ctx.model.find("L1") || !ctx.model.find("wh-1")) {
      ctx.report("Branch", "Open a fresh Showcase to review the WH-1 branch.");
      return;
    }
    const design = routes.serviceDesign(ctx, linkId, "electrical");
    if (ctx.model.find("etype:feeder:" + mark) || routes.serviceRuns(ctx, linkId).length ||
        (design && typeof design === "object" && ("conductors" in design || "feederType" in design))) {
      throw new Error("Use a fresh Showcase without a WH30 type, assigned WH-1 segments or conductor overrides.");
    }
    ctx.note({ publicNote: "Preview one EMT span for WH-1 with three phase conductors and an equipment ground." });
    ctx.edit({ type: "save_catalog_entry", entry: {
      type: "feeder_type", mark, ratingA: 30, poles: 3, insulation: "THHN", description: "WH-1 phase only",
      conductors: { sets: 1, material: "cu", phaseSize: "10", neutralCount: 0, groundSize: "10" },
      conduit: { type: "emt", tradeSize: "1/2" }, conduitBelowGrade: null,
    } });
    const run = routes.along(ctx, {
      level: "L1", domain: "conduit", size: routes.conduit(units.in(0.5), "emt"),
      system: { id: "wh30-power", kind: "power", name: "WH-1 branch" }, height: units.ft(9),
      points: [4, 8].map(y => ({ x: units.ft(2), y: units.ft(y) })),
    });
    const segmentId = run.segment(1);
    ctx.edit({ type: "edit_service_link", linkId, electrical: { feederType: mark }, realizedBy: [segmentId] });
    const review = electrical.conduitReview(ctx, segmentId);
    ctx.report("WH-1 fill", review.status === "unverified" ? review.reason : {
      phaseOnly: review.phaseOnlyLinkIds, conductors: review.conductors, areaIn2: review.areaIn2,
      fill: review.status, adjustment: review.adjustment,
    });
  },
});
