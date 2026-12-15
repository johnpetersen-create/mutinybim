// SPDX-License-Identifier: Apache-2.0
// Continue a branch that ends 30 mm short of its main without adding a short stub.
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const pt = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const system = { id: ctx.id("short-takeoff-water"), kind: "domestic_cold_water" as const, name: "Short takeoff exercise" };
    const base = { level, domain: "pipe" as const, height: units.mm(2700), system };
    // Outside the building in the Showcase demo, on a separate synthetic system.
    const main = routes.along(ctx, { ...base, id: "demo-short-takeoff-main", size: routes.pipe(units.in(2), "copper"), points: [pt(200000, 201000), pt(203000, 201000)] });
    const branch = routes.along(ctx, { ...base, id: "demo-short-takeoff-branch", size: routes.pipe(units.in(1), "copper"), points: [pt(201500, 200000), pt(201500, 200970)] });
    routes.continueToSide(ctx, { segment: branch.segment(1), end: "end", trunk: main.segment(1), id: "demo-short-takeoff-join" });
    ctx.note({ publicNote: "Demonstrate the short straight branch connection on a synthetic piping system." });
    ctx.label("Continue the short branch into its main");
  },
});
