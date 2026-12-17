// SPDX-License-Identifier: Apache-2.0
/**
 * Move a sanitary stack sideways without a delete and re-lay.
 *
 * A reviewer marks a stack to move 1 ft, in line with the water closet it
 * serves. The stack stands on a lateral that joins a sloped building drain
 * through a combination wye. `plumbing.moveStack` takes the stack by any one
 * of its pieces, collects the vertical pipe on every level, the vent above,
 * each takeoff and each open stub, and moves them in one undo step. The
 * kernel re-fits the foot: the wye slides along the drain and follows its
 * fall, the lateral keeps its 1/4 in. per foot, and the vertical piece at the
 * foot takes up the change in height.
 *
 * The script draws its own synthetic stack first (outside the building in the
 * Showcase demo), so it runs on any model. To move a stack that is already in
 * your model, keep only the `plumbing.moveStack` call and give `stack` one of
 * its pipes' ids, or a named stack's number ("S-1").
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- move-stack`.
 */
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

const SLOPE = { rise: units.in(0.25), per: units.ft(1) };

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "mep_system", "vertical_run"] },
  parameters: {
    along_drain: { type: "quantity", kind: "length", unit: "ft", label: "Move along the building drain", default: units.ft(1) },
    across_drain: { type: "quantity", kind: "length", unit: "ft", label: "Move away from the building drain", default: units.ft(0) },
  },
  run(ctx, v) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    // Outside the building in the Showcase demo, on its own synthetic system.
    const at = (x: number, y: number) => ({ x: units.mm(220000 + x * 304.8), y: units.mm(200000 + y * 304.8) });
    const system = { id: ctx.id("move-stack-sanitary"), kind: "sanitary" as const, name: "Move stack exercise" };
    const pipe = (inches: number) => routes.pipe(units.in(inches), "pvc");
    const base = { level, domain: "pipe" as const, system };
    const heightOf = (id: string, key: "start" | "end") => Number(Reflect.get(Reflect.get(ctx.model.get(id), key) as object, "z"));
    // The kernel cuts a vertical run at every building story it passes (never at a datum) and numbers the pieces from its start.
    const pieces = (route: { segment(n: number): string }) => {
      const ids: string[] = [];
      for (let n = 1; ctx.model.find(route.segment(n)); n++) ids.push(route.segment(n));
      return ids;
    };
    /** The piece of a vertical run that passes a height above the level. */
    const pieceAt = (route: { segment(n: number): string }, height: number) => {
      const mm = height * 304.8;
      return pieces(route).find((id) => heightOf(id, "start") < mm && heightOf(id, "end") > mm) ?? route.segment(1);
    };

    // The building drain runs along x, 3 ft under the floor, falling 1/4 in. per foot to the east.
    const drain = routes.along(ctx, { ...base, id: "demo-move-stack-drain", size: pipe(4), height: units.ft(-3), slope: SLOPE, flow: "with_points", points: [at(0, 0), at(40, 0)] });
    // The stack, 6 ft off the drain: from 2 ft under the floor up 18 ft through the floors above, then the vent on top of it.
    const stack = routes.along(ctx, { ...base, id: "demo-move-stack-riser", size: pipe(3), height: units.ft(-2), points: [at(10, 6), { ...at(10, 6), height: units.ft(18) }] });
    routes.along(ctx, { ...base, id: "demo-move-stack-vent", size: pipe(3), height: units.ft(21), from: routes.atRunEnd(pieces(stack).at(-1) ?? stack.segment(1), "end"), points: [{ ...at(10, 6), height: units.ft(21) }] });
    // A one-foot stub for each floor's fixture branch, left open: one at 1 ft 6 in., one at 15 ft.
    routes.branch(ctx, { ...base, id: "demo-move-stack-stub1", trunk: pieceAt(stack, 1.5), size: pipe(3), height: units.ft(1.5), points: [at(10, 6), at(11, 6)] });
    routes.branch(ctx, { ...base, id: "demo-move-stack-stub2", trunk: pieceAt(stack, 15), size: pipe(3), height: units.ft(15), points: [at(10, 6), at(11, 6)] });
    // The lateral: from a combination wye on the drain to the foot of the stack, rising 1/4 in. per foot.
    const lateral = routes.branch(ctx, { ...base, id: "demo-move-stack-lateral", trunk: drain.segment(1), size: pipe(3), slope: SLOPE, points: [at(10, 0), at(10, 6)], to: routes.atRunEnd(stack.segment(1), "start") });

    const before = heightOf(lateral.segment(1), "start");

    // The redline: any one piece names the stack. Here, the upper stub.
    const moved = plumbing.moveStack(ctx, { stack: "demo-move-stack-stub2-s1", by: { x: v.along_drain, y: v.across_drain } });

    const after = heightOf(lateral.segment(1), "start");
    ctx.report("Stack moved", {
      verticalPieces: moved.segmentIds.length,
      takeoffs: moved.takeoffIds.length,
      stubs: moved.stubIds.length,
      movedMm: moved.delta,
      // Positive: the wye went upstream and rose with the drain. Negative: downstream, and it dropped.
      wyeHeightChangeMm: Math.round((after - before) * 1000) / 1000,
    });
    ctx.note({ publicNote: "Move a synthetic sanitary stack and let its lateral follow the sloped building drain." });
    ctx.label("Move the stack and re-fit its lateral on the sloped drain");
  },
});
