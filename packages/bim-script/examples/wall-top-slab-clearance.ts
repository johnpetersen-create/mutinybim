/**
 * A low wall stops 20 mm below its named slab. Lower the slab until the wall
 * cannot follow, inspect the clearance finding, then restore the design.
 *
 * Run locally with `npm run example -- wall-top-slab-clearance`.
 */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "slab"] },
  parameters: {},
  run(ctx) {
    const wallLevel = building.level(ctx, { id: "slab-head-wall-level", name: "Low wall base", elevation: mm(3680) });
    const slabLevel = building.level(ctx, { id: "slab-head-slab-level", name: "Overhead slab", elevation: mm(4000) });
    const slabId = building.floor(ctx, {
      id: "slab-head-slab", level: slabLevel, thickness: mm(200),
      points: [
        { x: mm(102500), y: mm(-500) }, { x: mm(109500), y: mm(-500) },
        { x: mm(109500), y: mm(500) }, { x: mm(102500), y: mm(500) },
      ],
    });
    const wallId = building.wall(ctx, {
      id: "slab-head-wall", level: wallLevel, thickness: mm(200),
      from: { x: mm(103000), y: mm(0) }, to: { x: mm(109000), y: mm(0) },
      top: { to: "structure above", elementId: slabId, offset: mm(-20) },
    });
    const report = () => checks.clashReport(ctx, { ids: [wallId], types: ["junctions"], detail: "full" });
    ctx.report("Before lowering the slab", report());

    // The new underside is at 3680 mm. The target would be below the wall base, so the head stays at 3780 mm.
    ctx.edit({ type: "update_level", levelId: slabLevel, elevationMm: 3880 });
    ctx.report("After lowering the slab", report());

    ctx.edit({ type: "update_level", levelId: slabLevel, elevationMm: 4000 });
    ctx.report("After restoring the slab", report());

    if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
      ctx.note({ publicNote: "Checked the low wall against the lowered slab and restored its designed 20 mm clearance." });
    }
    ctx.label("Check the wall head below its slab");
  },
});
