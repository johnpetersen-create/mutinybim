// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents, units } from "@permitzip/bim-script";
import type { DesignOptionBrief } from "@permitzip/bim-script";

/** Reassess the same typed brief in each authorized native option. No edits. */
export default defineScript({
  kind: "layout",
  reads: { ids: ["site", "L1", "slab-l1-main", "sp-102", "sp-104"] },
  parameters: { preview_comparison: { type: "boolean", label: "Preview a same-evidence calibration sheet", default: false } },
  run(ctx, values) {
    ctx.label("Review the synthetic office option brief");
    const brief: DesignOptionBrief = {
      title: "Synthetic office fit-out",
      sources: ["Showcase G-905"],
      envelopeId: "slab-l1-main",
      levelIds: ["L1"],
      program: [
        { id: "sp-102", label: "Retained services room", minimumArea: units.of("area", 4, "m2"), priority: "required", retainOutline: true },
        { id: "sp-104", label: "Studio", minimumArea: units.of("area", 35, "m2"), priority: "preferred" },
      ],
    };
    const review = documents.measureDesignOption(ctx, brief);
    ctx.report("Native plan-outline evidence", review);
    if (values.preview_comparison) {
      ctx.note({ publicNote: "Draw identical native evidence twice to verify same-scale option layout. This is a calibration, not an accepted design." });
      documents.drawDesignOptionPair(ctx, { brief, base: review, left: review, right: review,
        titles: ["Calibration A — same evidence", "Calibration B — same evidence"], number: "G-906" });
    }
  },
});
