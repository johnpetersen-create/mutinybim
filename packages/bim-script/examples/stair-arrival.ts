/** Run locally with `npm run example -- stair-arrival`. */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["architecture.stair", "slab"] },
  parameters: {},
  run(ctx) {
    const base = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const upper = building.level(ctx, { name: "Stair arrival", elevation: mm(3000), buildingStory: false });

    // Dimensions in millimetres. Only the far edge of the opening moves.
    const outline = [{ x: -1000, y: -2000 }, { x: 8000, y: -2000 }, { x: 8000, y: 2000 }, { x: -1000, y: 2000 }];
    const opening = (x: number) => [{ x: -500, y: -1500 }, { x, y: -1500 }, { x, y: 1500 }, { x: -500, y: 1500 }];
    const slabId = "arrival-slab";
    ctx.edit({
      type: "create_element", kind: "slab", elementId: slabId, levelId: upper, size: { thicknessMm: 200 },
      placement: { kind: "area", outline, holes: [opening(4760)] },
    });
    const moveEdge = (x: number) => ctx.edit({
      type: "set_element_placement", elementId: slabId,
      placement: { kind: "area", levelId: upper, outline, holes: [opening(x)], offsetMm: 0, vertical: "top" },
    });

    // 17 treads at 280 mm. The final rise is onto the slab.
    const stairId = building.stair(ctx, {
      id: "arrival-stair", level: base, topLevel: upper, risers: 18, width: mm(1000),
      from: { x: mm(0), y: mm(0) }, to: { x: mm(4760), y: mm(0) },
    });
    building.setStairArrival(ctx, stairId, slabId);
    const report = (label: string) => ctx.report(label, {
      arrival: checks.stairArrival(ctx, stairId),
      junctions: checks.clashReport(ctx, { ids: [stairId], types: ["junctions"], detail: "full" }),
    });

    report("Flush arrival");
    moveEdge(5260);
    report("Opening extended by 500 mm");
    moveEdge(4760);
    report("Opening restored");

    if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
      ctx.note({ publicNote: "Checked the stair arrival before and after extending the opening, then restored the flush edge." });
    }
    ctx.label("Check a stair against its upper slab and repair a 500 mm gap");
  },
});
