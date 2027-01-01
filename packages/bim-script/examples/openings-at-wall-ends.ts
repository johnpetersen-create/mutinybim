// SPDX-License-Identifier: Apache-2.0
/**
 * Put openings right at a wall's ends.
 *
 * Draws a turned wall that meets another at a corner. One opening starts right
 * at the corner. The other is placed short of the free end, then moved to it.
 * `along` is to the opening's center, so a jamb lies on the wall's start when
 * `along` is half the width. A wall's ends are stored rounded, so a jamb that
 * misses one by up to 0.5 mm is brought onto it. Past that the opening runs
 * beyond its wall and is refused. The other wall at the corner isn't cut.
 * Nothing here checks what carries the wall above an opening at its end.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- openings-at-wall-ends`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { ft } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Two openings right at a turned wall's ends. What carries the wall above them isn't checked." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const [long, wide] = [20, 3];
    // 30 degrees from east.
    const way = { x: Math.cos(Math.PI / 6), y: Math.sin(Math.PI / 6) };
    const from = { x: ft(0), y: ft(0) };
    const size = { thickness: units.in(8), height: ft(10) };
    const wall = building.wall(ctx, { level, from, to: { x: ft(long * way.x), y: ft(long * way.y) }, ...size });
    building.wall(ctx, { level, from, to: { x: ft(0), y: ft(12) }, ...size });
    const hole = { wall, width: ft(wide), height: ft(3), sill: ft(3) };
    const start = building.wallOpening(ctx, { ...hole, along: ft(wide / 2) });
    const end = building.wallOpening(ctx, { ...hole, along: ft(long - wide / 2 - 4) });
    building.moveOpening(ctx, end, { x: ft(4 * way.x), y: ft(4 * way.y) });
    ctx.report("Openings at the wall's ends", { start, end });
    ctx.label("Openings at both ends of a wall");
  },
});
