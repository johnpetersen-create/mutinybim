// SPDX-License-Identifier: Apache-2.0
/**
 * Move a condensate stack whose foot lateral has more than one leg.
 *
 * Stack A rises through four storeys from a lateral that leaves a sloped
 * condensate drain on a combination wye, runs north, turns east, and turns up
 * into the stack. `plumbing.moveStack` moves the stack in plan and the kernel
 * re-fits the lateral: each leg that runs the way the stack moves stretches or
 * shrinks on its own slope (north for a move north, east for a move east,
 * both for a diagonal one), the other legs move square to themselves, the wye
 * stays where it is on the drain, and the vertical piece at the foot takes up
 * the change in height. A move that would shrink a leg shorter than its
 * fittings need is refused, naming the leg: move less that way, or re-route.
 *
 * The script draws its own synthetic stack first (outside the building in the
 * Showcase demo), so it runs on any model. To move a stack that is already in
 * your model, keep only the `plumbing.moveStack` call and give `stack` one of
 * its pipes' ids, or a named stack's number ("CD-1A").
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- move-stack-legs`.
 */
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

const SLOPE = { rise: units.in(0.25), per: units.ft(1) };

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "mep_system", "vertical_run"] },
  parameters: {
    east: { type: "quantity", kind: "length", unit: "ft", label: "Move east", default: units.ft(1) },
    north: { type: "quantity", kind: "length", unit: "ft", label: "Move north", default: units.ft(1) },
  },
  run(ctx, v) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    // Outside the building in the Showcase demo, on its own synthetic system.
    const at = (x: number, y: number) => ({ x: units.mm(220000 + x * 304.8), y: units.mm(205000 + y * 304.8) });
    const system = { id: ctx.id("move-stack-legs-condensate"), kind: "condensate" as const, name: "Move stack legs exercise" };
    const pipe = (inches: number) => routes.pipe(units.in(inches), "pvc");
    const base = { level, domain: "pipe" as const, system };
    const lengthOf = (id: string) => {
      const el = ctx.model.get(id);
      const [a, b] = (["start", "end"] as const).map((k) => Reflect.get(el, k) as { x: number; y: number });
      return Math.round(Math.hypot(b!.x - a!.x, b!.y - a!.y) * 1000) / 1000;
    };

    // The condensate drain runs east, 3 ft under the floor, falling 1/4 in. per foot.
    const drain = routes.along(ctx, { ...base, id: "demo-move-stack-legs-drain", size: pipe(2), height: units.ft(-3), slope: SLOPE, flow: "with_points", points: [at(0, 0), at(30, 0)] });
    // Stack A: 1 in. PVC from 2 ft under the floor up four storeys.
    routes.along(ctx, { ...base, id: "demo-move-stack-legs-cd-1a", size: pipe(1), height: units.ft(-2), points: [at(16, 4), { ...at(16, 4), height: units.ft(44) }] });
    // The lateral: off a combination wye on the drain, north 4 ft, east 6 ft, then up into the foot of the stack; each leg rises 1/4 in. per foot.
    const lateral = routes.branch(ctx, {
      ...base, id: "demo-move-stack-legs-lateral", trunk: drain.segment(1), size: pipe(1), slope: SLOPE,
      points: [at(10, 0), at(10, 4), at(16, 4)], to: routes.atRunEnd("demo-move-stack-legs-cd-1a-s1", "start"),
    });

    const north = lateral.segment(1);
    const east = lateral.segment(2);
    const before = { north: lengthOf(north), east: lengthOf(east) };

    // The redline: move the stack, named by its lowest piece.
    const moved = plumbing.moveStack(ctx, { stack: "demo-move-stack-legs-cd-1a-s1", by: { x: v.east, y: v.north } });

    ctx.report("Stack moved", {
      verticalPieces: moved.segmentIds.length,
      movedMm: moved.delta,
      // Each leg that runs the way the stack moved got longer (or shorter) by that much; its slope is unchanged.
      northLegChangeMm: Math.round((lengthOf(north) - before.north) * 1000) / 1000,
      eastLegChangeMm: Math.round((lengthOf(east) - before.east) * 1000) / 1000,
    });
    ctx.note({ publicNote: "Move a synthetic condensate stack whose foot lateral runs north, then east, off a sloped drain." });
    ctx.label("Move the stack and stretch the legs of its lateral");
  },
});
