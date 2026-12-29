// SPDX-License-Identifier: Apache-2.0
/** Inspect the HP-1 span on E-104. Only explicit circuit assignments count. */
import { defineScript, electrical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["run_segment", "service_link", "service_catalog", "determination"] },
  parameters: {
    segmentId: { type: "text", label: "Conduit segment id", default: "hp1-raceway-s1", maxLength: 200 },
  },
  run(ctx, { segmentId }) {
    const review = electrical.conduitReview(ctx, segmentId);
    ctx.report("Assigned circuits and fill", { links: review.linkIds, fill: review.status, edition: review.edition });
    ctx.report("Current-carrying conductors", review.adjustment);
  },
});
