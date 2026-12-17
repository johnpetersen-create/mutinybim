// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, type CampusFootprint } from "@permitzip/bim-script";

// Read this sample on Showcase. Copy the reported footprints into this constant
// only in a separate synthetic target. Do not copy the full Showcase or its systems.
const footprints: readonly CampusFootprint[] = [];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["slab"], ids: ["slab-l1-main", "slab-dh-l1", "campus-studio-l1", "campus-studio-slab",
    "campus-data-hall-l1", "campus-data-hall-slab"] },
  parameters: {
    target_model: { type: "text", label: "Reviewed synthetic target model ID", default: "", maxLength: 160 },
    target_revision: { type: "text", label: "Reviewed target revision", default: "", maxLength: 16 },
  },
  run(ctx, { target_model, target_revision }) {
    ctx.label("Review a synthetic campus footprint handoff");
    if (footprints.length === 0) {
      ctx.report("Campus source", building.readCampusFootprints(ctx, { datumLevelId: "L1", sources: [
        { buildingId: "studio", buildingType: "Design studio", slabId: "slab-l1-main" },
        { buildingId: "data-hall", buildingType: "Data hall", slabId: "slab-dh-l1" },
      ] }));
      return;
    }
    const stage = target_model && /^\d+$/.test(target_revision) ? { modelId: target_model, revision: Number(target_revision) } : undefined;
    const result = building.scaffoldCampus(ctx, { datumLevelId: "level-1", footprints, ...(stage ? { stage } : {}) });
    if (result.state === "staged") {
      ctx.note({ publicNote: "Create levels and slabs in the synthetic target to review the selected campus footprints." });
    }
    ctx.report("Campus target", result);
  },
});
