/** Run locally with `npm run example -- timber-joint-bevel`. */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "timber-joint-level", name: "Timber gable joint", elevation: mm(0) });
    const point = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

    // Minimal repro (#984): 80 x 120 mm timber post ending at Z = 1,000 mm under a 0.79-rise rafter.
    const postId = building.column(ctx, {
      id: "timber-post-1",
      level,
      at: point(0, 0),
      width: mm(80),
      depth: mm(120),
      height: mm(1000),
      columnMaterial: "timber",
    });
    const rafterId = building.roof(ctx, {
      id: "timber-rafter-1",
      level,
      points: [point(-40, -100), point(40, -100), point(40, 100), point(-40, 100)],
      form: "shed",
      baseOffset: mm(921),
      thickness: mm(160),
      slopeDirectionDeg: 90,
      slopeRise: 0.79,
    });

    // 1. Define the explicit flush bearing joint without inferring from proximity.
    const jointId = building.memberJoint(ctx, {
      id: "post-rafter-joint-1",
      lowerId: postId,
      upperId: rafterId,
      kind: "flush_bearing",
      lowerFace: "head",
      upperFace: "underside",
      tolerance: mm(2),
    });

    // 2. Verify before beveling: 47.4 mm overlap on the low edge and 47.4 mm gap on the high edge.
    ctx.report("Before bevel", building.verifyMemberJoint(ctx, jointId, { tolerance: mm(2) }));

    // 3. Preview the bevel geometry (read-only), then apply the explicit cut.
    const preview = building.previewMemberJoint(ctx, { jointId, mode: "bevel" });
    ctx.report("Bevel preview", preview);
    building.applyMemberJoint(ctx, { jointId, mode: "bevel" });

    // 4. Re-verify after beveling: full flush bearing within tolerance in Coordination.
    ctx.report("After bevel", building.verifyMemberJoint(ctx, jointId, { tolerance: mm(2) }));
    ctx.report("Coordination", checks.clashReport(ctx, { ids: [jointId], types: ["junctions"], detail: "full", tolerance: mm(2) }));

    if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
      ctx.note({ publicNote: "Defined, verified, previewed and applied a flush-bearing bevel on the timber post head under the 0.79-rise rafter." });
    }
    ctx.label("Define, verify and bevel a timber post head under a sloped rafter");
  },
});
