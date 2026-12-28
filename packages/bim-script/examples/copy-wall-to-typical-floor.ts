// SPDX-License-Identifier: Apache-2.0
/**
 * Typical floors for walls (#2325): copy one straight wall, its door and one
 * of its two windows from Level 1 to Level 2 in one edit with
 * `building.copyToLevels`.
 *
 * Demonstrates:
 * - a wall and the openings named beside it in `ids` copying together: the
 *   copy keeps the wall's plan line, type, thickness and height above its own
 *   level;
 * - each chosen door or window keeping its station along the wall and its
 *   sill (`copies[0].openings`);
 * - ids following the level token (`w-1c-north-1` → `w-2c-north-1`) and marks
 *   renumbered the same way (`1C-D1` → `2C-D1`);
 * - `leftBehind` listing what stays with the source and why: here the second
 *   window, left out on purpose.
 *
 * Refused in words: a wall that isn't straight or has an attached top, a wall
 * or opening with a phase or construction stage, a linked copy, a door or
 * window without its wall, and a wall already on the same line upstairs.
 *
 * Run it: `npm run example -- copy-wall-to-typical-floor`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const ft = units.ft;
// An isolated demonstration area, away from the building and other Showcase units.
const at = (x: number, y: number) => ({ x: ft(1300 + x), y: ft(1300 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "part", "element_type", "drawing_item"] },
  parameters: {},
  notes: { publicNote: "Copy wall 1C-N with its door and first window to Level 2; the second window stays on Level 1." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Level 2", elevation: ft(12) });

    // 1. On Level 1: a 24 ft wall with a door and two windows.
    const wall = building.wall(ctx, { id: "w-1c-north", level: l1, from: at(0, 0), to: at(24, 0), thickness: units.in(8), height: ft(10), label: "1C-N" });
    const door = building.door(ctx, { id: "d-1c-1", wall, along: ft(4), width: units.in(36), height: units.in(84), mark: "1C-D1" });
    const window = building.window(ctx, { id: "win-1c-1", wall, along: ft(12), width: units.in(48), height: units.in(48), sill: ft(3), mark: "1C-W1" });
    building.window(ctx, { id: "win-1c-2", wall, along: ft(20), width: units.in(36), height: units.in(48), sill: ft(3), mark: "1C-W2" });

    // 2. Copy the wall, the door and the first window to Level 2. The second window is left out on purpose.
    const copy = building.copyToLevels(ctx, { ids: [wall, door, window], levels: [l2], fromToken: "1c", marks: "renumber" });
    const up = copy.copies[0];

    ctx.report("copied", {
      from: copy.sourceLevelName,
      to: up?.levelName,
      ids: up?.ids,
      openings: up?.openings.map((o) => `${o.copyId} in ${o.hostId}: station ${o.stationMm} mm, sill ${o.sillMm} mm`),
    });
    ctx.report("left behind", copy.leftBehind.map((l) => `${l.id} (${l.kind}): ${l.reason}`));
    ctx.label(`Copied wall 1C-N with ${up?.openings.length ?? 0} openings to ${up?.levelName ?? "Level 2"}; left ${copy.leftBehind.length} behind`);
  },
});
