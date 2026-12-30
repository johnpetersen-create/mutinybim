// SPDX-License-Identifier: Apache-2.0
/** Synthetic 1½ in. and 3 in. drains joined two ways that never get smaller downstream. A 3 in. drain into a 1½ in. pipe is refused. */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const { ft } = units;

export default defineScript({
  kind: "route",
  notes: { publicNote: "Synthetic drains that show size changes. They are not a complete drainage system, and no load was sized." },
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Synthetic unequal drains", elevation: ft(140), buildingStory: false });
    const small = routes.pipe(units.in(1.5), "pvc");
    const large = routes.pipe(units.in(3), "pvc");
    const slope = { rise: units.in(0.25), per: ft(1) };
    const common = { level, domain: "pipe" as const, system: { id: "example-unequal", kind: "sanitary", name: "Synthetic unequal drains" }, slope, flow: "with_points" as const };
    const at = (x: number, y: number) => ({ x: ft(5200 + x), y: ft(5000 + y) });

    // 1. A 3 in. drain joins a 1½ in. one: first make that pipe 3 in. from just above the join down, then join it.
    const main = routes.along(ctx, { ...common, id: "example-unequal-main", size: small, height: ft(8), points: [at(0, 0), at(24, 0)] });
    routes.resize(ctx, { segments: [main.segment(1)], from: ft(10), size: large, id: "example-unequal-lower" });
    routes.along(ctx, { ...common, id: "example-unequal-branch", size: large, to: { kind: "run_branch", segmentId: "example-unequal-lower-s1" }, points: [at(16, 8), at(16, 0)] });

    // 2. A 1½ in. drain drops into a 3 in. one: straight on down to a reducer, then the 3 in. bend and drain.
    const drop = routes.along(ctx, { ...common, id: "example-unequal-drop", size: small, height: ft(8), points: [at(0, 20), { ...at(0, 20), height: ft(6) }] });
    routes.along(ctx, { ...common, id: "example-unequal-drain", size: large, height: ft(4), from: routes.atRunEnd(drop.segment(1), "end"), points: [at(0, 20), at(12, 20)] });
  },
});
