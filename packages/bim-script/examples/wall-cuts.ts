// SPDX-License-Identifier: Apache-2.0
/**
 * A wall with a recess for a cabinet beside a door, and a thinner stretch at its end.
 *
 * `building.wallRecess` takes a box out of one face of a wall. `from` and `to`
 * are along the wall from its start, `bottom` and `top` above its foot, and
 * `depth` in from the face. Leave out `from` or `to` and the recess runs to that
 * end of the wall and follows it when the wall gets longer or shorter.
 * `building.wallOpening` is the other thing: a hole right through.
 *
 * This wall is 20 ft long, 10 ft high and 8 in. thick, with a 3 ft door. A
 * recess 24 x 30 in. and 5 1/2 in. deep makes room for a cabinet. A second one
 * 2 in. deep, in the other face, runs to the wall's end. Then
 * the script asks for one over the door and one over the cabinet's recess, and both
 * are refused with the reason.
 *
 * The wall's volume loses exactly what is cut out: 24 x 30 x 5 1/2 in. is
 * 2.29 cu ft, and 4 x 7 ft x 2 in. is 4.67 cu ft. Its face area, the room
 * beside it and its layers' own thicknesses don't change.
 *
 * Run it: `npm run example -- wall-cuts`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. */
const at = (xFt: number, yFt: number) => ({ x: ft(3200 + xFt), y: ft(1500 + yFt) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
  parameters: {},
  notes: { publicNote: "Cut a recess for a cabinet beside a door, and one that runs to the wall's end." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(20, 0), thickness: inch(8), height: ft(10), values: { mark: "W-1" } });
    building.door(ctx, { wall, along: ft(5), width: ft(3), height: ft(7), mark: "D1" });

    const cubicFeet = () => Math.round(units.in_(building.wallRecesses(ctx, wall).volume, "ft3") * 100) / 100;
    const before = { wallCuFt: cubicFeet() };

    building.wallRecess(ctx, { wall, id: "cabinet", face: "left", from: ft(8), to: ft(10), bottom: ft(3), top: ft(5.5), depth: inch(5.5) });
    const withCabinet = { wallCuFt: cubicFeet() };
    // No `to`: it runs to the wall's end, wherever that goes.
    building.wallRecess(ctx, { wall, id: "shelves", face: "right", from: ft(16), bottom: ft(0), top: ft(7), depth: inch(2) });

    const refusal = (id: string, fromFt: number, toFt: number): string => {
      try {
        building.wallRecess(ctx, { wall, id, face: "left", from: ft(fromFt), to: ft(toFt), bottom: ft(3), top: ft(5), depth: inch(3) });
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };
    const refused = [refusal("over-door", 6, 8), refusal("over-cabinet", 9, 11)];
    const read = building.wallRecesses(ctx, wall);
    ctx.report("Wall recesses", {
      before, withCabinet, withBoth: { wallCuFt: cubicFeet() },
      recesses: read.recesses.map((r) => ({ id: r.id, face: r.face, runsToEnd: r.to === undefined, cut: r.cut })),
      problems: read.problems, refused,
    });
    ctx.label("Recess a wall for a cabinet beside a door");
  },
});
