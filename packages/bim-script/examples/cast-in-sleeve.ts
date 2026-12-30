// SPDX-License-Identifier: Apache-2.0
/**
 * A sleeve cast into a wall, and the pipe through it.
 *
 * With no opening cut for them, a sleeve and its pipe both overlap the concrete, and a
 * clash check lists both. `equipment.castIn` says which wall the sleeve is cast into.
 * The check then asks something else of the sleeve: that it comes out at both faces.
 * What is wholly in its bore meets no wall, and the pipe is listed as a penetration to
 * seal instead.
 *
 * Here SL-1 is right and holds pipe A. Pipe B, 12 in. along, has no sleeve. SL-2 is
 * 1 in. short of the far face, so it is reported and its pipe C is still a clash.
 *
 * Where the wall has an opening cut for the sleeve, none of this is needed: see
 * `sleeve-openings`.
 *
 * Run it: `npm run example -- cast-in-sleeve`.
 */
import { building, checks, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. */
const at = (xFt: number, yFt: number) => ({ x: ft(3600 + xFt), y: ft(1700 + yFt) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "part", "part_type", "run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  notes: { publicNote: "Name the wall a pipe sleeve is cast into, and see what the clash check still reports." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(12, 0), thickness: inch(8), height: ft(10), values: { mark: "W-1" } });
    const height = ft(4);

    const sleeve = (mark: string, xFt: number, longIn: number, yFt = 0) => {
      const tube = parts.part("Pipe sleeve", { type: `5 in. x ${longIn} in.`, category: "generic" });
      tube.cylinder({ axis: "y", diameter: inch(5), length: inch(longIn) }, { z: inch(0) });
      tube.cylinder({ axis: "y", diameter: inch(4.5), length: inch(longIn + 1) }, { z: inch(0), cut: true });
      return equipment.place(ctx, { level, type: ctx.id(`sleeve-${longIn}`), definition: tube.build(), at: at(xFt, yFt), height, mark }).id;
    };
    const pipe = (name: string, xFt: number) => routes.along(ctx, {
      id: `cast-in-sleeve-${name}`, level, domain: "pipe", size: routes.pipe(inch(2), "copper"), height,
      system: { id: "cast-in-sleeve-water", kind: "domestic_cold_water", name: "Cold water (cast-in sleeve demo)" }, points: [at(xFt, -2), at(xFt, 2)],
    }).segment(1);

    // 10 in. long: an inch out of each face. SL-2 is 8 in. long and an inch off the wall's middle.
    const right = sleeve("SL-1", 3, 10);
    const short = sleeve("SL-2", 9, 8, -1 / 12);
    const ids = [right, short, pipe("a", 3), pipe("b", 4), pipe("c", 9)];
    const label = new Map([[wall, "W-1"], ...ids.map((id, i): [string, string] => [id, ["SL-1", "SL-2", "A", "B", "C"][i] ?? id])]);
    const check = () => checks.clashes(ctx, { ids, onlyRules: ["clash-hard", "cast-in-host", "penetration"], scope: "all" })
      .map((f) => `${f.rule}: ${f.elementIds.map((id) => label.get(id) ?? id).sort().join(" + ")}`).sort();

    const before = check();
    equipment.castIn(ctx, [right, short], wall);
    ctx.report("A sleeve cast into a wall", { before, after: check() });
    ctx.label("Cast two sleeves into a wall");
  },
});
