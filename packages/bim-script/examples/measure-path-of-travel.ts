// SPDX-License-Identifier: Apache-2.0
/**
 * Measure a route you already have along a corridor, and name what it hits.
 *
 * A 12 m by 1.8 m corridor with a 36 in. door at its east end and a 600 mm deep
 * cabinet, CAB-3, against its north wall. A reviewer marks two routes to the door
 * and measures each for a 36 in. body (`building.measurePathOfTravel`): the
 * corridor's centreline, and a line that keeps to the south side past the cabinet.
 * Each leg is held to the same exact check `building.pathOfTravel` gives the routes
 * it finds: every point keeps 18 in. clear of everything standing between 50 mm and
 * 2 m above the floor. Nothing is searched and no point moves.
 *
 * The centreline comes within 225 mm of the cabinet, so it is blocked on its first
 * leg, by CAB-3. The south-side line is clear: its length, the narrowest width
 * beside the cabinet and the door it goes through are reported. Last, the route
 * `building.pathOfTravel` finds is measured again and gives the same length.
 *
 * This is a layout check, not a code determination.
 *
 * Start with a blank model. Run it: `npm run example -- measure-path-of-travel`, or
 * paste it to an assistant connected to the MutinyBIM tool server.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const mm = units.mm;
// Clear of anything else in the model.
const X = 640_000;
const Y = 300_000;
const at = (x: number, y: number) => ({ x: mm(X + x), y: mm(Y + y) });

export default defineScript({
  kind: "layout",
  // Everything standing on the level can narrow a route, so the check reads the whole model.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Measure a marked route along a corridor");
    ctx.note({ publicNote: "Measure two marked routes along a corridor past a cabinet, and name what the blocked one hits." });

    const level = building.level(ctx, { name: "Corridor level", elevation: mm(0) });
    // South wall first, then the east wall that holds the door.
    const walls = building.walls(ctx, { level, points: [at(0, 0), at(12000, 0), at(12000, 1800), at(0, 1800)], closed: true, thickness: mm(150), height: mm(3000) });
    building.door(ctx, { wall: walls.element(2), along: mm(900), width: units.in(36), height: units.in(84), mark: "D1" });
    building.furniture(ctx, { level, at: at(5600, 1425), width: mm(1200), depth: mm(600), height: mm(900), category: "casework", label: "CAB-3" });

    const spec = { level, width: units.in(36) };
    const centreline = building.measurePathOfTravel(ctx, { ...spec, points: [at(700, 900), at(12000, 900)] });
    ctx.report("Centreline", { status: centreline.status, message: centreline.message, length: centreline.length, blockedBy: centreline.blockedBy });

    const southSide = building.measurePathOfTravel(ctx, { ...spec, points: [at(700, 900), at(4400, 560), at(6800, 560), at(11400, 900), at(12000, 900)], limit: units.ft(75) });
    ctx.report("South side", {
      status: southSide.status, length: southSide.length, withinLimit: southSide.withinLimit, through: southSide.through,
      narrowest: southSide.narrowest, minClearance: southSide.minClearance,
    });

    // A route the search finds, measured as given: the same check, so the same length.
    const found = building.pathOfTravel(ctx, { ...spec, from: [{ at: at(700, 900), label: "West end" }], to: ["D1"] }).routes[0];
    if (found?.points) {
      const again = building.measurePathOfTravel(ctx, { ...spec, points: found.points });
      ctx.report("Found, then measured", { found: found.length, measured: again.length, status: again.status });
    }
  },
});
