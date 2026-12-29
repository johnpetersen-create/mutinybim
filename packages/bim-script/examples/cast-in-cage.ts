// SPDX-License-Identifier: Apache-2.0
/**
 * A reinforcing cage cast into its pier.
 *
 * The bars overlap the concrete by design, and a clash check can't know that
 * until the cage names its pier: `equipment.castIn`. Then the check leaves out
 * that one overlap, as far as the cage stays inside. Here the first cage fits
 * its pier. The second is 9 in. too long and is still reported, with how far
 * it comes out. A sleeve through the first pier still hits its cage.
 *
 * Run it: `npm run example -- cast-in-cage`.
 */
import { building, checks, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. */
const at = (xFt: number, yFt: number) => ({ x: ft(3600 + xFt), y: ft(1600 + yFt) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  notes: { publicNote: "Name the pier a reinforcing cage is cast into, and see what the clash check still reports." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    const pier = parts.part("Concrete pier", { type: "24 x 24 x 48", category: "generic" });
    pier.box({ length: inch(24), width: inch(24), height: inch(48) });
    const pierType = pier.build();
    const cageOf = (barLengthIn: number) => {
      const cage = parts.part("Column cage", { type: `18 x 18 x ${barLengthIn}`, category: "generic" });
      for (const x of [-8.5, 8.5]) for (const y of [-8.5, 8.5]) cage.cylinder({ diameter: inch(1), length: inch(barLengthIn) }, { x: inch(x), y: inch(y) });
      return cage.build();
    };

    const place = (n: number, barLengthIn: number) => {
      const pierId = equipment.place(ctx, { level, type: ctx.id("pier"), definition: pierType, at: at(n * 8, 0), mark: `P-${n + 1}` }).id;
      const cageId = equipment.place(ctx, { level, type: ctx.id(`cage-${barLengthIn}`), definition: cageOf(barLengthIn), at: at(n * 8, 0), height: inch(3), mark: `CAGE-${n + 1}` }).id;
      return { pierId, cageId };
    };
    const fits = place(0, 42);
    const long = place(1, 54);
    routes.along(ctx, { id: "cast-in-pipe", level, domain: "pipe", size: routes.pipe(inch(2), "copper"), height: inch(24), system: { id: "cast-in-water", kind: "domestic_cold_water", name: "Cold water (cast-in demo)" }, points: [at(-4, 8.5 / 12), at(4, 8.5 / 12)] });

    const ids = [fits.pierId, fits.cageId, long.pierId, long.cageId];
    const check = () => checks.clashReport(ctx, { ids, involving: true, types: ["hard"], detail: "full" }).findings?.map((f) => f.message);
    ctx.report("Before", check());
    equipment.castIn(ctx, fits.cageId, fits.pierId);
    equipment.castIn(ctx, long.cageId, long.pierId);
    ctx.report("After the cages name their piers", check());
    ctx.label("Two piers with their cages cast in");
  },
});
