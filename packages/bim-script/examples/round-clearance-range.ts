// SPDX-License-Identifier: Apache-2.0
/**
 * A round duct near the clearance, read as a range.
 *
 * The clash check measures a round duct or pipe on 12 corners that sit on its
 * curve. Between the corners the flat sides fall short of the curve, by up to
 * 3.4 % of the radius, so a gap measured on them is the most the real gap can
 * be. This draws a 12 in. round return-air duct beside the bottom corner of a
 * 20 x 12 in. supply duct, set off at 45 degrees with a real gap of
 * `gap_mm` (22 mm by default, under the 1 in. clearance between services).
 * The corners measure more than 1 in., and the check still reports the pair:
 * "may be too close", with the least the gap can be and the gap on the corners.
 * Set `gap_mm` to 26 and it passes. routes.suggestConduit and
 * structural.suggestServiceRoutes hold a route to the least gap in the same way.
 *
 * Run it: `npm run example -- round-clearance-range`. On the Showcase, sheet
 * G-465 prints the same reading for two ducts, live.
 */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

const { ft, mm } = units;
/** A point in mm from a corner well away from anything else on the model. */
const at = (x: number, y: number) => ({ x: mm(-91_440 + x), y: mm(-91_440 + y) });

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: { gap_mm: { type: "number", label: "Real gap from the round duct to the supply duct's corner, mm", default: 22, min: 5, max: 60 } },
  notes: { publicNote: "Draw a round duct just inside the clearance of a supply duct's corner and read the soft clash check's range." },
  run(ctx, { gap_mm }) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const supply = { width: 20 * 25.4, height: 12 * 25.4, centre: 8 * 304.8 };
    const round = 12 * 25.4;
    // The round duct's centre stands off the corner by the same across and down.
    const off = (gap_mm + round / 2) / Math.SQRT2;
    const run = (id: string, kind: string, size: ReturnType<typeof routes.rect>, y: number, z: number) =>
      routes.along(ctx, { level, domain: "duct", size, system: { id, kind, name: id }, height: mm(z), points: [{ ...at(0, y), height: mm(z) }, { ...at(16 * 304.8, y), height: mm(z) }] });
    run("Range example supply", "supply_air", routes.rect(mm(supply.width), mm(supply.height)), 0, supply.centre);
    const ra = run("Range example return", "return_air", routes.round(mm(round)), supply.width / 2 + off, supply.centre - supply.height / 2 - off);

    const soft = checks.clashes(ctx, { types: ["soft"], ids: [ra.segment(1)], involving: true, scope: "all" });
    ctx.report("Soft clash check", soft.length ? soft.map((f) => ({ rule: f.rule, severity: f.severity, message: f.message })) : "No finding: the real gap clears 1 in.");
    ctx.label(soft.length ? `Reported as a range at a ${gap_mm} mm real gap` : `Clear at a ${gap_mm} mm real gap`);
  },
});
