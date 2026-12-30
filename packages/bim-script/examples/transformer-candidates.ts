// SPDX-License-Identifier: Apache-2.0
/**
 * Transformer candidates for a board (Showcase sheet G-942, fourth table). Read-only: nothing is edited.
 *
 * Compares the 45, 75 and 112.5 kVA transformers in the parts library with what LP-1 needs, fed from MDP: demand,
 * voltage, phases, full-load amps, and the fault current at the secondary where a product gives its %Z. It picks
 * none and doesn't size the overcurrent protection; the report lists what is still open.
 *
 * Run it: `npm run example -- transformer-candidates --showcase`.
 */
import { defineScript, electrical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["part", "part_type", "service_link", "service_catalog", "organization", "load_point", "level", "room", "space", "zone", "determination", "view"] },
  parameters: {},
  run(ctx) {
    if (ctx.model.find("lp-1")?.kind !== "part") {
      ctx.report("Not compared", "Open the Showcase model, which has panel LP-1 on sheet G-942.");
      return;
    }
    const answer = electrical.transformerCandidates(ctx, {
      panel: "LP-1", source: "MDP", necEdition: "2023",
      types: ["45kva-square-d-exn45t3h", "75kva-square-d-exn75t3h", "112_5kva-square-d-exn112t3h"].map((s) => `builtin:transformer-${s}@1`),
    });
    if (answer.refused !== undefined) return ctx.report("Not compared", answer.refused);
    ctx.report("What LP-1 needs", answer.basis);
    ctx.report("Candidates", answer.candidates);
    ctx.report("Still open", answer.unresolved);
  },
});
