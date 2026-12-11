/** Run locally with `npm run example -- wall-end-attachments`. */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "tee-level", name: "Wall junction example", elevation: mm(0) });
    const mainWall = building.wall(ctx, { id: "tee-main", level, thickness: mm(200),
      from: { x: mm(0), y: mm(0) }, to: { x: mm(4000), y: mm(0) } });
    const partition = building.wall(ctx, { id: "tee-partition", level, thickness: mm(200),
      from: { x: mm(2000), y: mm(100) }, to: { x: mm(2000), y: mm(3000) } });
    const junctions = { ids: [partition], types: ["junctions"], detail: "full" } as const;

    building.setWallEndAttachment(ctx, partition, "start", { wallId: mainWall, part: "face" });
    ctx.report("Joined tee", checks.clashReport(ctx, junctions));

    // The main wall's face retreats 30 mm. Its centreline and the partition stay where they were.
    ctx.edit({ type: "set_element_thickness", elementIds: [mainWall], thicknessMm: 140 });
    ctx.report("After thinning the main wall", checks.clashReport(ctx, junctions));

    // The design now calls for the gap. Clear the saved expectation at this end.
    building.setWallEndAttachment(ctx, partition, "start", null);
    ctx.report("After accepting the gap", checks.clashReport(ctx, junctions));

    if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
      ctx.note({ publicNote: "Reviewed the partition end after thinning its receiving wall and accepted a 30 mm gap." });
    }
    ctx.label("Review an intended wall-to-wall junction");
  },
});
