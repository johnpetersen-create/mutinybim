// SPDX-License-Identifier: Apache-2.0
/**
 * Put the top of a stack on the floor it passes.
 *
 * A vent stack is drawn in one go from Level 1. Its upper piece runs through
 * Level 2, but its heights are still measured from Level 1. `routes.changeLevel`
 * puts that piece on Level 2 without moving it: it stays joined to the pipe
 * below and to its branch, and its height reads from Level 2. With
 * `keep: "offset"` a run keeps its height above the level and moves instead.
 *
 * Run it: `npm run example -- run-level`.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
// Outside the building in the Showcase demo, on its own synthetic system.
const at = (x: number, y: number) => ({ x: ft(1700 + x), y: ft(1400 + y) });

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // The model's own Level 2 when it has one, else one 12 ft up.
    const l2 = ctx.model.levels().find((l) => l.name === "Level 2")?.id ?? building.level(ctx, { name: "Level 2", elevation: ft(12) });
    const system = { id: "run-level-vent", kind: "vent" as const, name: "Vent (level change demo)" };
    const startOf = (id: string) => Reflect.get(ctx.model.get(id), "start") as { z: number };

    const stack = routes.along(ctx, { id: "run-level-stack", level: l1, domain: "pipe", size: routes.pipe(units.in(3), "pvc"), system, height: ft(1), points: [at(0, 0), { ...at(0, 0), height: ft(20) }] });
    // The stack is cut at each floor it passes; the last piece is the one through Level 2.
    let n = 1;
    while (ctx.model.find(stack.segment(n + 1))) n++;
    const upper = stack.segment(n);
    routes.branch(ctx, { id: "run-level-branch", trunk: upper, level: l1, domain: "pipe", size: routes.pipe(units.in(2), "pvc"), system, height: ft(18), slope: { rise: units.in(0), per: ft(1) }, points: [at(0, 0), at(6, 0)] });

    const before = startOf(upper).z;
    const moved = routes.changeLevel(ctx, { ids: [upper], level: l2 });
    const after = startOf(upper).z;

    ctx.report("level change", { pieces: moved.elementIds, heightAboveLevel1Mm: Math.round(before), heightAboveLevel2Mm: Math.round(after) });
    ctx.note({ publicNote: "Put the upper piece of a synthetic vent stack on Level 2 without moving it." });
    ctx.label("Put the top of the vent stack on Level 2, in place");
  },
});
