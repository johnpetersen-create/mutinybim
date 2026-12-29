// SPDX-License-Identifier: Apache-2.0
/**
 * Typical floors for joined walls (#2325): copy three walls that meet at two
 * corners, and the door in one of them, from Level 1 to Level 2 in one edit
 * with `building.copyToLevels`.
 *
 * Demonstrates:
 * - several walls copying together: the corners among them join again on
 *   Level 2, in the same style, because joins are worked out from the walls'
 *   plan lines (`copies[0].wallEnds`, each end's `rewired` copies);
 * - a wall that tees into a copied wall and isn't copied: `leftBehind` names
 *   it (`joined_wall`), so the gap upstairs is said, not silent;
 * - a wall already on Level 2 that a copied end now meets: that end's `met`
 *   names it, and the edit summary says so.
 *
 * Run it: `npm run example -- copy-joined-walls-to-typical-floor`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const ft = units.ft;
// An isolated demonstration area, away from the building and other Showcase units.
const at = (x: number, y: number) => ({ x: ft(1340 + x), y: ft(1340 + y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "part", "element_type", "drawing_item"] },
  parameters: {},
  notes: { publicNote: "Copy walls 1J-N, 1J-E and 1J-S with their door to Level 2; partition 1J-T stays on Level 1." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Level 2", elevation: ft(12) });
    const wall = (id: string, level: string, from: [number, number], to: [number, number], label: string) =>
      building.wall(ctx, { id, level, from: at(...from), to: at(...to), thickness: units.in(8), height: ft(10), label });

    // 1. On Level 1: north, east and south walls meeting at two corners, a door in the north wall,
    //    and a partition teeing into the south wall from inside.
    const north = wall("w-1j-north", l1, [0, 0], [20, 0], "1J-N");
    const east = wall("w-1j-east", l1, [20, 0], [20, 14], "1J-E");
    const south = wall("w-1j-south", l1, [20, 14], [0, 14], "1J-S");
    wall("w-1j-tee", l1, [10, 14], [10, 6], "1J-T");
    const door = building.door(ctx, { id: "d-1j-1", wall: north, along: ft(6), width: units.in(36), height: units.in(84), mark: "1J-D1" });
    // On Level 2 a core wall already runs north from where the north wall starts.
    wall("w-2j-core", l2, [0, 0], [0, 8], "2J-C");

    // 2. Copy the three walls and the door to Level 2. The partition is left out on purpose.
    const copy = building.copyToLevels(ctx, { ids: [north, east, south, door], levels: [l2], fromToken: "1j", marks: "renumber" });
    const up = copy.copies[0];

    ctx.report("copied", { from: copy.sourceLevelName, to: up?.levelName, ids: up?.ids });
    ctx.report("wall ends", up?.wallEnds.map((e) =>
      `${e.copyId} ${e.end}: ${e.style} (was ${e.sourceStyle})` +
      (e.rewired.length ? `, meets copies ${e.rewired.join(", ")}` : "") +
      (e.lost.length ? `, lost ${e.lost.join(", ")}` : "") +
      (e.met.length ? `, now meets ${e.met.join(", ")} already on ${up.levelName}` : "")));
    ctx.report("left behind", copy.leftBehind.map((l) => `${l.id} (${l.kind}): ${l.reason}`));
    const corners = up?.wallEnds.filter((e) => e.rewired.length > 0).length ?? 0;
    ctx.label(`Copied 3 joined walls and a door to ${up?.levelName ?? "Level 2"}; ${corners} wall ends rejoined, ${copy.leftBehind.length} left behind`);
  },
});
