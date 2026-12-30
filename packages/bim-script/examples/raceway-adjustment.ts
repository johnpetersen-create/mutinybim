// SPDX-License-Identifier: Apache-2.0
/** Inspect the HP-1 span on E-104. Only explicit circuit assignments count. */
import { defineScript, electrical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["nec.conduit_fill"], kinds: ["run_segment", "service_link", "service_catalog", "determination"] },
  parameters: {
    segmentId: { type: "text", label: "Conduit segment id", default: "hp1-raceway-s1", maxLength: 200 },
  },
  run(ctx, { segmentId }) {
    // Compare a separate synthetic six-wire example with the E-104 note.
    const sample = ctx.calc({ calc: "nec.conduit_fill", necEdition: "2023",
      inputs: { conduit: "fmc", conductors: [{ size: "10", count: 6 }] } });
    ctx.report("FMC fill example (NEC 2023)", sample.ok ? sample.run.values : sample.reason);
    const review = electrical.conduitReview(ctx, segmentId);
    ctx.report("Assigned circuits and fill", { segmentId, links: review.linkIds, fill: review.status, edition: review.edition });
    ctx.report("Current-carrying conductors", review.adjustment);
  },
});
