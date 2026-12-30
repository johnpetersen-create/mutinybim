// SPDX-License-Identifier: Apache-2.0
/**
 * A branch 33 m above the level its pipe belongs to.
 *
 * A water main high in a tower can belong to Level 1, so its height reads
 * 33,000 mm. A branch joins it there by giving that same height. Heights are
 * checked against the building: up to 30 m above its highest level and 30 m
 * below its lowest. A height past that is refused as a likely unit mistake.
 *
 * Run it: `npm run example -- high-pipe-branch`.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const { ft, mm } = units;
// Outside the building in the Showcase demo, on its own synthetic system.
const at = (x: number, y: number) => ({ x: ft(1800 + x), y: ft(1400 + y) });
const HIGH = mm(33_000);

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  notes: { publicNote: "Join a synthetic water branch to a main 33 m above Level 1." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // One level near the main shows the building reaches that high.
    if (!ctx.model.levels().some((l) => l.elevationMm >= 9_000)) building.level(ctx, { name: "Level 10", elevation: mm(29_700) });
    const system = { id: "high-pipe-water", kind: "domestic_cold_water" as const, name: "Cold water (high branch demo)" };
    const main = routes.along(ctx, { id: "high-pipe-main", level, domain: "pipe", size: routes.pipe(units.in(2), "copper"), system, height: HIGH, points: [at(0, 0), at(20, 0)] });
    routes.branch(ctx, { id: "high-pipe-branch", trunk: main.segment(1), level, domain: "pipe", size: routes.pipe(units.in(1), "copper"), system, height: HIGH, points: [at(10, 0), at(10, 6)] });

    const height = (id: string) => Math.round((Reflect.get(ctx.model.get(id), "start") as { z: number }).z);
    ctx.report("heights above Level 1, mm", { main: height("high-pipe-main-s1"), branch: height("high-pipe-branch-s1") });
    ctx.label("Join a branch to a main 33 m up");
  },
});
