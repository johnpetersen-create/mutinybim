// SPDX-License-Identifier: Apache-2.0
/**
 * A sleeve centred on the top of a wall, and two holes that run into each other.
 *
 * An opening normally has to stand whole in its wall and clear of the others.
 * `building.wallOpening` has a word for each exception, so neither happens by
 * accident. `pastTop: true` lets a hole run past the wall's top: the sleeve keeps
 * its full size and place, and only the wall that is there is cut. `combine` is a
 * name; plain openings that share it may overlap, each keeps its own record, and
 * the wall is cut once.
 *
 * The wall is 20 ft long, 8 ft high and 8 in. thick. A 4 in. pipe crosses it with its
 * centre level with the wall's top, in a 6 in. sleeve centred there. That cuts half
 * a 6 in. circle: 0.10 sq ft. Further along, a 6 in. sleeve is centred on the corner
 * of a 16 x 12 in. louver opening. Three quarters of it is new: 1.33 + 0.15 sq ft.
 *
 * The wall's top edge is cut at the first sleeve. The answer and the model check say
 * so; what sits on it and the wall's fire rating still need a look.
 *
 * Run it: `npm run example -- wall-head-sleeve`.
 */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. */
const at = (xFt: number, yFt: number) => ({ x: ft(3200 + xFt), y: ft(1700 + yFt) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Sleeve a pipe at the head of a wall, and let a sleeve break into a louver opening." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(20, 0), thickness: inch(8), height: ft(8), values: { mark: "W-1" } });
    const pipe = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(inch(4), "copper"), height: ft(8),
      system: { id: "wall-head-water", kind: "domestic_cold_water", name: "Cold water (wall head demo)" }, points: [at(5, -3), at(5, 3)],
    }).segment(1);

    const cutSqFt = () => Math.round((160 - units.in_(building.wallRecesses(ctx, wall).volume, "ft3") * 1.5) * 100) / 100;
    const hits = () => checks.clashes(ctx, { ids: [pipe], onlyRules: ["clash-hard", "penetration"], scope: "all" }).map((f) => f.rule);
    const refusal = (cut: () => void): string => {
      try {
        cut();
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };

    const head = { wall, along: ft(5), diameter: inch(6), sill: inch(93), mark: "SL-1" } as const;
    const before = hits();
    const refused = [refusal(() => building.wallOpening(ctx, head))];
    building.wallOpening(ctx, { ...head, pastTop: true });
    const sleeved = { pipe: hits(), cutSqFt: cutSqFt() };

    building.wallOpening(ctx, { wall, along: ft(12), width: inch(16), height: inch(12), sill: ft(4), mark: "L-1", combine: "louver" });
    // Centred on the louver opening's upper right corner.
    const corner = { wall, along: inch(12 * 12 + 8), diameter: inch(6), sill: inch(57), mark: "SL-2" } as const;
    refused.push(refusal(() => building.wallOpening(ctx, corner)));
    refused.push(refusal(() => building.wallOpening(ctx, { ...corner, along: ft(12), sill: inch(51), combine: "louver" })));
    building.wallOpening(ctx, { ...corner, combine: "louver" });

    ctx.report("Holes at a wall's head and into each other", { before, sleeved, cutSqFt: cutSqFt(), refused });
    ctx.label("Sleeve a pipe at the head of a wall, and join two holes");
  },
});
