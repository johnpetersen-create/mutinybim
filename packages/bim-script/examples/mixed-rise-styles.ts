// SPDX-License-Identifier: Apache-2.0
/**
 * One continuous route with a 45° drop under a beam and a vertical rise into a stack.
 *
 * `points[i].riseStyle` overrides the route's `riseStyle` for the height change
 * at that point, so a route no longer has to be split when one offset slopes at
 * 45° and another rises straight up.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  notes: { publicNote: "Route a duct with a 45° beam drop and a vertical rise on one continuous run." },
  reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const run = routes.along(ctx, {
      id: "mixed-rise-sa",
      level,
      domain: "duct",
      size: routes.round(units.in(10)),
      system: { id: "mixed-sa", kind: "supply_air", name: "Supply Air" },
      height: units.ft(10),
      points: [
        { x: units.ft(0), y: units.ft(0) },
        { x: units.ft(8), y: units.ft(0), height: units.ft(8), riseStyle: "45" },
        { x: units.ft(18), y: units.ft(0), height: units.ft(14), riseStyle: "vertical" },
      ],
    });
    const elbows: { id: string; angleDeg: number | undefined }[] = [];
    for (const n of [1, 2, 3]) {
      const el = ctx.model.find(`${run.prefix}-f${n}`);
      if (el?.kind === "run_fitting" && el.fittingType === "elbow") {
        elbows.push({ id: el.id, angleDeg: el.angleDeg });
      }
    }
    ctx.report("Elbows", elbows);
  },
});
