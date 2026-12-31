// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- ifc-import-placement-repair --showcase
 *
 * Previews and applies a reviewed placement repair for an imported flat slab
 * whose top landed 300 mm below Level 1 on Showcase sheet G-934 (F-CHK-2),
 * while demonstrating fail-closed refusals (already at level, unknown source
 * units, or a native element not imported from IFC).
 *
 * `ifc.previewPlacementRepair(ctx, { elementId, field })` checks every safety
 * guard (imported from IFC, plain straight wall or plain flat slab, no hosted
 * openings/parts, no cuts/holes, known units, within the 1,000 mm / 1 m cap)
 * and captures the branch revision and element fingerprint.
 * `ifc.applyPlacementRepair(ctx, preview)` verifies the preview is still fresh
 * and stages one native `set_element_placement` edit on the active/proposal
 * branch through normal approval and undo. Main and the linked IFC stay
 * untouched.
 */
import { defineScript, ifc } from "@permitzip/bim-script";

const SUNKEN_SLAB = "imp.showcase-ifc-checks.0cHeCkSuNkEnSlAb0dQX34";
const LEVEL_SLAB = "imp.showcase-ifc-checks.0cHeCkFlOoRsLaB0dQX3x3";
const DRAWN_WALL = "w-l1-core";

export default defineScript({
  kind: "layout",
  reads: {
    levels: true,
    kinds: ["wall", "slab", "opening", "part"],
  },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find(SUNKEN_SLAB)) {
      ctx.report("No G-934 sunken slab", "This model has no G-934 import check slab. Run with --showcase.");
      return;
    }

    // 1. Preview restoring the sunken slab top (-300 mm -> 0 mm on Level 1).
    const preview = ifc.previewPlacementRepair(ctx, { elementId: SUNKEN_SLAB, field: "slab_top" });
    ctx.report("Preview: sunken slab top", preview);

    // 2. Fail-closed refusal controls: already at target, unknown source units, and drawn element.
    const refusals: Record<string, unknown> = {
      unknownUnits: ifc.previewPlacementRepair(ctx, { elementId: SUNKEN_SLAB, field: "slab_top", unitsKnown: false }),
    };
    if (ctx.model.find(LEVEL_SLAB)) {
      refusals.alreadyAtLevel = ifc.previewPlacementRepair(ctx, { elementId: LEVEL_SLAB, field: "slab_top" });
    }
    if (ctx.model.find(DRAWN_WALL)) {
      refusals.notImported = ifc.previewPlacementRepair(ctx, { elementId: DRAWN_WALL, field: "wall_base" });
    }
    ctx.report("Refusals (not_offered)", refusals);

    // 3. Stage the single native placement edit when proposed.
    if (preview.status === "proposed") {
      const applied = ifc.applyPlacementRepair(ctx, preview);
      ctx.report("Applied repair", applied);
      ctx.report("Post-repair check", ifc.importChecks(ctx, SUNKEN_SLAB, {
        entity: "IfcSlab",
        slabBottomMm: -200,
        slabThicknessMm: 200,
      }));
      ctx.note({ publicNote: "Restored imported slab F-CHK-2 top to Level 1 after reviewing the placement repair preview." });
      ctx.label("Restore imported slab F-CHK-2 top to Level 1");
    }
  },
});
