// SPDX-License-Identifier: Apache-2.0
/** A measured two-bend offset from a box. Synthetic, open at both ends. */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  notes: { publicNote: "Draw a 2.5 inch offset using two 15 degree bends on a vertical run." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Box offset example", elevation: units.mm(0) });
    const point = (x: number, z: number) => ({ x: units.mm(x), y: units.mm(0), height: units.mm(z) });
    const route = routes.along(ctx, {
      id: "example-box-offset", level, height: units.mm(200), domain: "conduit",
      size: routes.conduit(units.in(0.75), "emt"), system: { id: "offset-power", kind: "power" },
      riseStyle: "vertices",
      points: [point(0, 200), point(0, 650), point(63.5, 886.985), point(63.5, 1750)],
    });
    const path = routes.tracePath(ctx, [route.segment(1), route.segment(2), route.segment(3)]);
    ctx.report("Bends", path.pieces.filter(p => p.turnDeg).map(p => [p.id, p.turnDeg, p.radiusMm]));
  },
});
