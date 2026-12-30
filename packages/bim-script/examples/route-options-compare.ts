// SPDX-License-Identifier: Apache-2.0
/**
 * Compare four routes for a busway past a wall.
 *
 * Draws a synthetic wall across the straight line between a busway's two
 * ends, then asks routes.comparePreview about four routes a person has in
 * mind: straight through, a tight detour, a wider one and a diagonal. Each is
 * built on a copy and measured against the wall. The example stages the wall
 * in either mode. Set draw_best to also stage the first-ranked busway route.
 */
import { building, defineScript, routes, units, type RouteChoiceResult } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  notes: { publicNote: "Draw a wall in a busway's way and compare four routes past it." },
  reads: { all: true },
  parameters: {
    draw_best: { type: "boolean", label: "Draw the choice ranked first", default: false },
  },
  run(ctx, { draw_best }) {
    if (ctx.model.find("example-compare-wall-1")) throw new Error("This model already has the example's wall. Use a fresh model.");
    const at = (x: number, y: number) => ({ x: units.mm(-90_000 + x), y: units.mm(-90_000 + y) });
    const detour = (y: number) => [at(1000, 0), at(1000, y), at(5000, y), at(5000, 0)];
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const wall = building.wall(ctx, { id: "example-compare-wall", level, from: at(3000, -1500), to: at(3000, 1500), height: units.mm(3600), thickness: units.mm(200) });

    const compared = routes.comparePreview(ctx, {
      level, system: { id: "example-compare-busway", kind: "electrical.busway_path", name: "Busway (compare example)" },
      size: routes.rect(units.mm(200), units.mm(120)), elevation: units.mm(2800),
      start: at(0, 0), end: at(6000, 0),
      minimumClearance: units.mm(300), // The project's own figure goes here. The kit has no default.
      obstacles: [wall],
      choices: [
        { id: "direct", via: [] },
        { id: "shallow", via: detour(1700) },
        { id: "north", via: detour(2500) },
        { id: "diagonal", via: [at(1500, 0), at(3000, 2500), at(4500, 0)] },
      ],
    });
    const row = (c: RouteChoiceResult) => ({
      id: c.id, status: c.status, rank: c.rank, lengthM: c.length && Math.round(units.in_(c.length, "m") * 100) / 100,
      straightM: c.straightLength && Math.round(units.in_(c.straightLength, "m") * 100) / 100, fittings: c.fittings, reasons: c.reasons,
    });
    ctx.report("Route options", { message: compared.message, best: compared.best, ranked: compared.ranked, choices: compared.choices.map(row), notChecked: compared.notChecked });

    if (!draw_best) return;
    const best = compared.choices.find((c) => c.id === compared.best);
    if (!best) throw new Error("No single choice is ranked first, so nothing is drawn. Pick one and pass its route to routes.along.");
    routes.along(ctx, { ...best.route, id: "example-compare-busway-run" });
  },
});
