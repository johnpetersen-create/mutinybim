// SPDX-License-Identifier: Apache-2.0
/**
 * Join a drain on one level to a trunk on the level below.
 *
 * Heights are stored above each pipe's own level, so two pipes that meet can
 * carry very different numbers. A branch compares true heights: draw it on its
 * own level, at the trunk's height as measured from that level, and it joins.
 * Neither pipe moves or changes level, and the branch fitting is filed with the
 * trunk. Leave the height out and the branch takes the trunk's.
 *
 * `routes.connectInto` does the same for an open end that is already there,
 * when you name the trunk. "nearest" keeps to the end's own level.
 *
 * The script draws its own levels and trunk first. In your own model read the
 * trunk (`run_segment`), its `mep_system` and the levels, and keep the two joins.
 *
 * Run it: `npm run example -- cross-level-branch`.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const { ft, inches } = { ft: units.ft, inches: units.in };
// Clear of the building in the Showcase demo, on its own synthetic system.
const at = (x: number, y: number) => ({ x: ft(4600 + x), y: ft(5600 + y) });

export default defineScript({
  kind: "route",
  notes: { publicNote: "Join two B1 drains to a trunk on B2 without moving it or changing its level." },
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    const b1 = building.level(ctx, { id: "cross-level-b1", name: "B1 (cross-level demo)", elevation: ft(-12) });
    const b2 = building.level(ctx, { id: "cross-level-b2", name: "B2 (cross-level demo)", elevation: ft(-24) });
    const slope = { rise: inches(0.125), per: ft(1) };
    const drain = { domain: "pipe", system: { id: "cross-level-san", kind: "sanitary", name: "Drains (cross-level demo)" }, size: routes.pipe(inches(4), "pvc"), slope } as const;
    const trunk = routes.along(ctx, { ...drain, id: "cross-level-trunk", level: b2, height: ft(10), points: [at(0, 40), at(0, 0)] }).segment(1);
    const before = ctx.model.get(trunk);

    // Drawn from the trunk, on B1. No height: it takes the trunk's there.
    const branch = routes.branch(ctx, { ...drain, id: "cross-level-branch", level: b1, trunk, points: [at(0, 15), at(12, 27)] }).segment(1);

    // An open end already on B1, joined by naming the trunk. Its height is what the slope needs: the trunk is 15/96 ft
    // below its start where they meet, and the drain falls 20/96 ft over its 14 ft and the last 6.
    const loose = routes.along(ctx, { ...drain, id: "cross-level-loose", level: b1, height: ft(-2 + 5 / 96), points: [at(-20, 25), at(-6, 25)] }).segment(1);
    routes.connectInto(ctx, { id: "cross-level-join", from: [{ elementId: loose, port: "end" }], into: trunk });

    const after = ctx.model.get(trunk);
    const own = ctx.model.get(branch);
    if (before?.kind !== "run_segment" || after?.kind !== "run_segment" || own?.kind !== "run_segment") throw new Error("The drains were not made.");
    ctx.report("joined across levels", {
      trunk: { level: after.levelId, moved: before.start.z !== after.start.z || before.end.z !== after.end.z, branches: after.branches.length },
      branch: { level: own.levelId, aboveItsLevelMm: Math.round(own.start.z) },
    });
  },
});
