// SPDX-License-Identifier: Apache-2.0
/**
 * A level duct under a sloped ceiling, and what the ceiling check says.
 *
 * `checks.clashReport` with `types: ["ceiling"]` measures a duct against each
 * ceiling, soffit or step over its whole length and width, wherever that
 * ceiling is over it. It reports each ceiling once, at the worst place, with
 * how far and the height that clears it. The duct's top keeps 2 in. unless a
 * firm or project design limit says otherwise.
 *
 * Here a ceiling falls 1 1/2 in. per ft. The first duct starts 10 1/2 in.
 * under it and goes out through its low end by as much. Moved down under the
 * low end, it is clear. The second one is as high, and the ceiling has an
 * opening where it goes through. It is clear where it is.
 *
 * Run it: `npm run example -- duct-under-sloped-ceiling`.
 */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. */
const at = (xFt: number, yFt: number) => ({ x: ft(3000 + xFt), y: ft(1600 + yFt) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["ceiling", "run_segment", "run_fitting"] },
  parameters: {},
  notes: { publicNote: "Find a duct that goes out through a sloped ceiling, then clear it." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    /** Falls east from 11 ft, over 16 ft, to 9 ft. */
    const ceiling = (y: number, holes?: ReturnType<typeof rect>[]) => building.ceiling(ctx, {
      level, form: "sloped", height: ft(11), slope: { directionDeg: 180, pitch: 1.5 / 12 }, outline: rect(0, y - 4, 16, y + 4), ...(holes ? { holes } : {}),
    });
    /** 18 x 10 in., its top 10 ft up. */
    const duct = (y: number) => routes.along(ctx, {
      level, domain: "duct", size: routes.rect(inch(18), inch(10)), height: inch(115),
      system: { id: "sample-sloped-ceiling-sa", kind: "supply_air", name: "Supply" }, points: [at(1, y), at(15, y)],
    }).segment(1);
    const check = (ids: string[]) => checks.clashReport(ctx, { ids, involving: true, types: ["ceiling"], detail: "full" });

    ceiling(0);
    const through = duct(0);
    ctx.report("Out through the low end", check([through]));

    const opening = rect(6, 10.75, 15.5, 13.25);
    ceiling(12, [opening]);
    // The exposed area marks the plan. There is no ceiling board at its height.
    building.ceiling(ctx, { level, form: "open_to_structure", height: inch(115), outline: opening });
    ctx.report("Through an opening", check([duct(12)]));

    // The finding says the top clears at 8'-11 1/2": down 1'-0 1/2" from 10 ft.
    routes.changeHeight(ctx, { ids: [through], by: inch(-12.5) });
    ctx.report("Moved down", check([through]));
    ctx.label("Clear a duct under a sloped ceiling");
  },
});
