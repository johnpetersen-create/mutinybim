// SPDX-License-Identifier: Apache-2.0
/**
 * Typical floors for walls with devices on them (#2325): copy one straight
 * wall, its door and two of the three receptacles mounted on it from Level 1
 * to Level 2 in one edit with `building.copyToLevels`.
 *
 * Demonstrates:
 * - a part mounted on a wall's finish face, named beside the wall in `ids`,
 *   going with it: the copy is mounted on the wall's copy at the same station,
 *   face and height above its level (`copies[0].mountedParts`), so it follows
 *   that wall when it moves;
 * - a mounted part left out of `ids` staying on Level 1, listed in
 *   `leftBehind` as `wall_mounted_part`;
 * - ids following the level token (`rec-1k-1` → `rec-2k-1`) and marks
 *   renumbered the same way (`1K-R1` → `2K-R1`).
 *
 * Run it: `npm run example -- copy-wall-with-mounted-parts`.
 */
import { building, defineScript, equipment, units } from "@permitzip/bim-script";

const ft = units.ft;
// An isolated demonstration area, away from the building and other Showcase units.
const at = (x: number, y: number) => ({ x: ft(1380 + x), y: ft(1380 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "part", "element_type", "drawing_item"] },
  parameters: {},
  notes: { publicNote: "Copy wall 1K-N with its door and receptacles 1K-R1 and 1K-R2 to Level 2; receptacle 1K-R3 stays on Level 1." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Level 2", elevation: ft(12) });

    // 1. On Level 1: a 24 ft wall with a door and three receptacles at 18 in on its room face.
    const wall = building.wall(ctx, { id: "w-1k-north", level: l1, from: at(0, 0), to: at(24, 0), thickness: units.in(6), height: ft(10), label: "1K-N" });
    const door = building.door(ctx, { id: "d-1k-1", wall, along: ft(4), width: units.in(36), height: units.in(84), mark: "1K-D1" });
    const receptacle = (n: number, along: number) => equipment.place(ctx, {
      id: `rec-1k-${n}`, level: l1, type: "builtin:duplex-receptacle@1", mark: `1K-R${n}`,
      height: units.in(18), onWall: { wall, along: ft(along), side: 1 },
    });
    const r1 = receptacle(1, 9);
    const r2 = receptacle(2, 15);
    receptacle(3, 21);

    // 2. Copy the wall, the door and the first two receptacles to Level 2. The third is left out on purpose.
    const copy = building.copyToLevels(ctx, { ids: [wall, door, r1.id, r2.id], levels: [l2], fromToken: "1k", marks: "renumber" });
    const up = copy.copies[0];

    ctx.report("copied", {
      from: copy.sourceLevelName,
      to: up?.levelName,
      ids: up?.ids,
      mounted: up?.mountedParts.map((p) => `${p.copyId} on ${p.hostId}: station ${p.stationMm} mm, face ${p.side ?? "line"}, ${p.offsetMm} mm above ${up.levelName}`),
    });
    ctx.report("left behind", copy.leftBehind.map((l) => `${l.id} (${l.kind}): ${l.reason}`));
    ctx.label(`Copied wall 1K-N with ${up?.mountedParts.length ?? 0} mounted receptacles to ${up?.levelName ?? "Level 2"}; left ${copy.leftBehind.length} behind`);
  },
});
