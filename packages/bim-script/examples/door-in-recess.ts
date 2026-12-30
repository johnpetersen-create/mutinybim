// SPDX-License-Identifier: Apache-2.0
/**
 * A pocket the full width of a wall that has a door in it.
 *
 * There are two kinds of pocket. `building.wallRecess` goes part way into one
 * face, so some wall is left behind it. When it takes the door in whole, past both
 * jambs, the head and the foot, the door stands in that wall and nothing about it
 * changes. `building.wallOpening` goes right through. Where the door is, that
 * would take away the wall that holds the door, so it is refused; over the door's
 * head it can run the full width.
 *
 * This wall is 20 ft long, 10 ft high and 8 in. thick, with a 3 x 7 ft door. The
 * recess is 2 in. deep and 8 ft high from end to end, which leaves 6 in. behind it.
 * The door's frame is made 6 in. deep and set 1 in. off the wall's middle, away
 * from the recess, so it sits in the wall that is left. The hole through is 1 ft
 * high, from 8 ft 6 in. up.
 *
 * Worked by hand: the wall is 200 sq ft less a 21 sq ft door, 8 in. thick:
 * 119.33 cu ft. The recess takes 160 - 21 = 139 sq ft x 2 in. = 23.17 cu ft, and
 * the hole 20 sq ft x 8 in. = 13.33 cu ft.
 *
 * Whether the wall over the hole and the door's anchors still work is the
 * engineer's: this checks where things are, not what they carry.
 *
 * Run it: `npm run example -- door-in-recess`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. */
const at = (xFt: number, yFt: number) => ({ x: ft(3200 + xFt), y: ft(1600 + yFt) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
  parameters: {},
  notes: { publicNote: "Cut a full-width recess that takes a door in whole, and a full-width hole over it." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    // Runs east, so its left face is the north one.
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(20, 0), thickness: inch(8), height: ft(10), values: { mark: "W-1" } });
    const door = building.door(ctx, {
      wall, along: ft(8), width: ft(3), height: ft(7), mark: "D1",
      frameDepth: inch(6), values: { "opening.fill_offset_mm": -25.4 },
    });

    const cubicFeet = () => Math.round(units.in_(building.wallRecesses(ctx, wall).volume, "ft3") * 100) / 100;
    const doorNow = () => {
      const el = ctx.model.get(door);
      return el?.kind === "opening" ? { wall: el.hostId === wall, alongMm: el.offset, widthMm: el.width, heightMm: el.height } : null;
    };
    const refusal = (cut: () => void): string => {
      try {
        cut();
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };
    const before = { wallCuFt: cubicFeet(), door: doorNow() };
    const refused = [
      // Stops at the middle of the door.
      refusal(() => building.wallRecess(ctx, { wall, id: "half", face: "left", to: ft(8), bottom: ft(0), top: ft(8), depth: inch(2) })),
      // Right through, where the door is.
      refusal(() => building.wallOpening(ctx, { wall, along: ft(10), width: ft(20), height: ft(4), sill: ft(4) })),
    ];

    // No `from` or `to`: it runs from end to end.
    building.wallRecess(ctx, { wall, id: "end-to-end", face: "left", bottom: ft(0), top: ft(8), depth: inch(2) });
    const withRecess = { wallCuFt: cubicFeet(), door: doorNow() };
    building.wallOpening(ctx, { wall, along: ft(10), width: ft(20), height: ft(1), sill: ft(8.5), mark: "P-1" });

    ctx.report("A door in a full-width recess", {
      before, withRecess, withHole: { wallCuFt: cubicFeet(), door: doorNow() },
      problems: building.wallRecesses(ctx, wall).problems, refused,
    });
    ctx.label("Run a pocket the full width of a wall with a door in it");
  },
});
