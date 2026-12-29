// SPDX-License-Identifier: Apache-2.0
/**
 * A duct at a steady slope, through a square turn in plan.
 *
 * `riseStyle: "vertices"` gives every point its own height, and a duct takes any
 * slope at least half a degree off level or upright. Each height here is the
 * low end plus the distance along the plan times the slope, so both legs fall
 * the same way. A branch leaves a level or upright duct only, so draw the
 * branches' trunk level.
 *
 * Try `slope: 0.1` to read the refusal for a leg that is nearly level: under
 * half a degree is taken for a mistake in the heights.
 *
 * Run it: `npm run example -- sloped-duct`, or paste it to an assistant connected
 * to the MutinyBIM tool server. Showcase sheet M-209 draws the same duct beside a
 * 20 degree offset.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  notes: { publicNote: "Draw a 16x12 exhaust duct that rises 1/4 in. per foot through a square turn." },
  reads: { all: true },
  parameters: {
    slope: { type: "number", label: "Rise per foot (in.)", default: 0.25, min: 0, max: 12 },
  },
  run(ctx, { slope }) {
    const level = building.level(ctx, { name: "Sloped duct example", elevation: units.mm(0) });
    const low = 9;
    // Feet east, feet north, and feet along the duct in plan from its low end.
    const point = (east: number, north: number, along: number) => ({ x: units.ft(east), y: units.ft(north), height: units.ft(low + (along * slope) / 12) });
    const points = [point(0, 0, 0), point(10, 0, 10), point(10, 6, 16)];
    const duct = routes.along(ctx, {
      id: "example-sloped-duct", level, height: units.ft(low), domain: "duct",
      size: routes.rect(units.in(16), units.in(12)), system: { id: "sloped-exhaust", kind: "exhaust_air" },
      riseStyle: "vertices", insulation: null, points,
    });
    const path = routes.tracePath(ctx, [duct.segment(1), duct.segment(2)]);
    ctx.report("Turn", path.pieces.filter((p) => p.turnDeg).map((p) => ({ id: p.id, turnDeg: p.turnDeg })));
    ctx.report("Rise from end to end (in.)", 16 * slope);
  },
});
