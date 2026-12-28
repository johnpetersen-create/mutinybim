// SPDX-License-Identifier: Apache-2.0
/**
 * Suggest routes for one conduit round a column.
 *
 * Draws a synthetic 24 in. column in the way of a straight 1 in. EMT run, then
 * asks for level routes between the run's two ends that stay 3 in. clear. Each
 * suggestion was built on a copy and measured. Look at them, then run again
 * with route set to the one you want: only then is a conduit drawn.
 */
import { building, defineScript, routes, units, type ConduitRouteCandidate } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  notes: { publicNote: "Draw a column in the way of a conduit and find the routes that clear it." },
  reads: { all: true, linked: true },
  parameters: {
    route: { type: "number", label: "Suggestion to draw (0 draws none)", default: 0 },
  },
  run(ctx, { route }) {
    if (ctx.model.find("example-route-column")) throw new Error("This model already has the example's column. Use a fresh model.");
    const at = (x: number, y: number) => ({ x: units.ft(-120 + x), y: units.ft(-120 + y) });
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    building.column(ctx, { id: "example-route-column", level, at: at(10, 9.5), width: units.ft(2), depth: units.ft(2), height: units.ft(12) });

    const found = routes.suggestConduit(ctx, {
      level, size: routes.conduit(units.in(1), "emt"), system: { id: "example-route-power", kind: "power", name: "Power (route example)" },
      height: units.ft(9),
      start: { at: at(0, 10), facingDeg: 0 },
      end: { at: at(20, 10), facingDeg: 180 },
      region: { min: at(-1, 4), max: at(21, 16) },
      clearance: units.in(3), // The project's own figure goes here. The kit has no default.
    });
    const row = (c: ConduitRouteCandidate) => ({
      rank: c.rank, status: c.status, lengthFt: Math.round(units.in_(c.length, "ft") * 100) / 100, bends: c.bends, bendDeg: c.bendDeg, reasons: c.reasons,
    });
    ctx.report("Conduit routes", { status: found.status, message: found.message, suggested: found.suggestions.map(row), rejected: found.rejected.map(row), notChecked: found.notChecked });

    if (route === 0) return;
    const pick = found.suggestions[route - 1];
    if (!pick) throw new Error(`There are ${found.suggestions.length} clear routes. Give route a number from 1 to ${found.suggestions.length}, or 0.`);
    routes.along(ctx, { ...pick.route, id: "example-route-conduit" });
  },
});
