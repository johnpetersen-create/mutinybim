/** Run locally with `npm run example -- stair-landing-continuity`. */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["architecture.stair", "slab"] },
  parameters: {},
  run(ctx) {
    const existingL1 = ctx.model.levels().find((l) => l.name === "Level 1" || l.elevationMm === 0);
    const base = existingL1 ? existingL1.id : building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const upper = building.level(ctx, { name: "Stair continuity upper", elevation: mm(3000), buildingStory: false });

    const lowerOutline = [{ x: -2000, y: -2000 }, { x: 2000, y: -2000 }, { x: 2000, y: 2000 }, { x: -2000, y: 2000 }];
    const upperOutline = [{ x: -1000, y: -2000 }, { x: 8000, y: -2000 }, { x: 8000, y: 2000 }, { x: -1000, y: 2000 }];
    const opening = (x: number) => [{ x: -500, y: -1500 }, { x, y: -1500 }, { x, y: 1500 }, { x: -500, y: 1500 }];

    const lowerSlabId = "continuity-lower-slab";
    const upperSlabId = "continuity-upper-slab";
    ctx.edit({
      type: "create_element", kind: "slab", elementId: lowerSlabId, levelId: base, size: { thicknessMm: 200 },
      placement: { kind: "area", outline: lowerOutline },
    });
    ctx.edit({
      type: "create_element", kind: "slab", elementId: upperSlabId, levelId: upper, size: { thicknessMm: 200 },
      placement: { kind: "area", outline: upperOutline, holes: [opening(4760)] },
    });
    const moveUpperEdge = (x: number) => ctx.edit({
      type: "set_element_placement", elementId: upperSlabId,
      placement: { kind: "area", levelId: upper, outline: upperOutline, holes: [opening(x)], offsetMm: 0, vertical: "top" },
    });

    const stairId = building.stair(ctx, {
      id: "continuity-stair",
      level: base,
      topLevel: upper,
      risers: 18,
      width: mm(1000),
      from: { x: mm(0), y: mm(0) },
      to: { x: mm(4760), y: mm(0) },
      entrySlabId: lowerSlabId,
      arrivalSlabId: upperSlabId,
    });

    const inspect = (label: string) => ctx.report(label, {
      continuity: checks.stairContinuity(ctx, stairId, { tolerance: mm(5) }),
      coverage: checks.verificationCoverage(ctx, {
        ids: [stairId],
        types: ["junctions"],
        tolerance: mm(5),
        ruleParams: { "architecture.stair_arrival": { require_both_ends: true } },
      }),
    });

    inspect("Both ends flush");
    moveUpperEdge(4810);
    inspect("50 mm gap at upper exit");
    moveUpperEdge(4760);
    building.setStairLanding(ctx, stairId, { entrySlabId: null, entryExempt: "Exterior grade approach" });
    inspect("Restored upper exit with exempt lower entry");

    if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
      ctx.note({ publicNote: "Verified stair entry and exit landing continuity and verification coverage before and after a 50 mm upper gap." });
    }
    ctx.label("Verify stair entry and exit landing continuity with verification coverage");
  },
});
