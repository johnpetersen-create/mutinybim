// SPDX-License-Identifier: Apache-2.0
/**
 * Two pipe branches leaving opposite sides of a main at one point (#418).
 *
 * Route the first with `routes.branch`, then the second from the same point
 * to the other side. The tee becomes the fitting that takes both: a cross on
 * water, fuel gas and sprinkler mains, and a double sanitary fitting or double
 * wye on drains (see `dwv-fitting-rules`). Either branch can come first, and
 * the two can be different sizes. A service with no such fitting refuses the
 * second branch and says why.
 *
 * Run it: `npm run example -- opposed-pipe-branches`.
 */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Join two opposed branches to a gas main and a sprinkler main, each pair on one cross." });
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const steel = (inches: number) => routes.pipe(units.in(inches), "black_steel");

    const pair = (id: string, y: number, system: { id: string; kind: "natural_gas" | "fire_protection_wet"; name: string }, mainIn: number, northIn: number, southIn: number) => {
      const base = { level, domain: "pipe" as const, system, height: ft(9) };
      const main = routes.along(ctx, { ...base, id: `${id}-main`, size: steel(mainIn), points: [at(0, y), at(20, y)] });
      const trunk = main.segment(1);
      routes.branch(ctx, { ...base, id: `${id}-north`, trunk, size: steel(northIn), points: [at(10, y), at(10, y + 6)] });
      // Same point, other side: the tee becomes a cross.
      routes.branch(ctx, { ...base, id: `${id}-south`, trunk, size: steel(southIn), points: [at(10, y), at(10, y - 6)] });
      return routes.hostedOn(ctx, trunk);
    };

    const gas = pair("opposed-gas", 0, { id: ctx.id("opposed-gas"), kind: "natural_gas", name: "Opposed gas branches" }, 2, 1, 0.75);
    const wet = pair("opposed-wet", 20, { id: ctx.id("opposed-wet"), kind: "fire_protection_wet", name: "Opposed sprinkler branches" }, 4, 2, 1.5);
    ctx.report("One fitting on each main", { gas, wet });
    ctx.label("Opposed pipe branches on one cross");
  },
});
