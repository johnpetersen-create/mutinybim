// SPDX-License-Identifier: Apache-2.0
/** Inspect the HP-1 span on E-104. Only explicit circuit assignments count. */
import { defineScript, electrical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["nec.conduit_fill"], kinds: ["run_segment", "run_fitting", "part", "service_link", "service_catalog", "determination"] },
  parameters: {
    segmentId: { type: "text", label: "Conduit segment id", default: "hp1-raceway-s1", maxLength: 200 },
  },
  run(ctx, { segmentId }) {
    // Compare a separate synthetic six-wire example with the E-104 note.
    const sample = ctx.calc({ calc: "nec.conduit_fill", necEdition: "2023",
      inputs: { conduit: "fmc", conductors: [{ size: "10", count: 6 }] } });
    ctx.report("FMC fill example (NEC 2023)", sample.ok ? sample.run.values : sample.reason);
    // Example conditions only. Replace with the ambient and lowest termination rating for this span.
    const review = electrical.conduitReview(ctx, segmentId, { ambientC: 30, terminalC: 60 });
    if (review.status !== "unverified" && review.ampacity) {
      ctx.report("Installed ampacity by circuit", review.ampacity);
    } else {
      ctx.report("Installed ampacity", "Unverified. Resolve the assignment and neutral duty before comparing trips.");
    }
    ctx.report("Assigned circuits and fill", { segmentId, links: review.linkIds, fill: review.status, edition: review.edition });
    ctx.report("Current-carrying conductors", review.adjustment);
    // Short EMT can still show the ordinary comparison. Confirm full length
    // and nipple eligibility separately before deciding fill or adjustment.
    if (review.status === "unverified" && review.ordinaryScreen) {
      ctx.report("Ordinary fill and adjustment without exceptions", review.ordinaryScreen);
    }
  },
});
