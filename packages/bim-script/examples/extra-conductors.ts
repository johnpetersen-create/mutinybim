// SPDX-License-Identifier: Apache-2.0
/** Preview two possible spans on a fresh Showcase. No switch layout is inferred. */
import { defineScript, electrical, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const linkId = "ckt-hp-ltg2";
    if (!ctx.model.find(linkId) || !ctx.model.find("L1")) {
      ctx.report("Lighting", "Open a fresh Showcase to preview the lighting circuit.");
      return;
    }
    const design = routes.serviceDesign(ctx, linkId, "electrical");
    if (ctx.model.find("etype:feeder:LT20") || routes.serviceRuns(ctx, linkId).length ||
        (design && typeof design === "object" && ("conductors" in design || "feederType" in design || "extraConductors" in design))) {
      throw new Error("Use a fresh Showcase with no LT20 type, conductor selection or assigned spans on this circuit.");
    }
    ctx.note({ publicNote: "Preview an ordinary lighting circuit with an extra pair of three-way travelers on the second span." });
    ctx.edit({ type: "save_catalog_entry", entry: {
      type: "feeder_type", mark: "LT20", ratingA: 20, poles: 1, insulation: "THHN", description: "Lighting",
      conductors: { sets: 1, material: "cu", phaseSize: "10", neutralSize: "10", groundSize: "10" },
      conduit: { type: "emt", tradeSize: "1/2" }, conduitBelowGrade: null,
    } });
    const run = routes.along(ctx, {
      level: "L1", domain: "conduit", size: routes.conduit(units.in(0.5), "emt"),
      system: { id: "lt20-power", kind: "power", name: "Lighting" }, height: units.ft(9),
      points: ([[2, 4], [2, 8], [7, 8]] as const).map(([x, y]) => ({ x: units.ft(x), y: units.ft(y) })),
    });
    const first = run.segment(1), second = run.segment(2);
    ctx.edit({ type: "edit_service_link", linkId, electrical: { feederType: "LT20" }, realizedBy: [first, second] });
    // Count both for fill and takeoff. This example assumes one energized at a time.
    electrical.setExtraConductors(ctx, linkId, [{ segmentId: second, role: "traveler", count: 2, currentCarrying: 1 }]);
    for (const id of [first, second]) ctx.report(id, electrical.conduitReview(ctx, id, { ambientC: 30, terminalC: 60 }));
  },
});
