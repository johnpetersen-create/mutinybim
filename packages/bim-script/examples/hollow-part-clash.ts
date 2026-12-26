// SPDX-License-Identifier: Apache-2.0
/** Check the pipe through the opening of block HB-1 on G-909, and a trial pipe through the block's side. */
import { checks, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const block = ctx.model.find("g909-hollow");
    if (block?.kind !== "part") {
      ctx.report("Open Showcase", "Use block HB-1 on G-909 for this check.");
      return;
    }
    const clashes = () => {
      const report = checks.clashReport(ctx, { types: ["hard"], scope: "all", ids: [block.id], involving: true });
      return { count: report.total, pairs: report.findings?.map(f => f.elementIds) };
    };
    ctx.note({ publicNote: "Check a trial pipe through the side of block HB-1 on G-909." });
    ctx.report("HB-1 with the pipe through its opening", clashes());
    // The opening is 1000 mm wide in a 1400 mm block: 600 mm off its middle line is in its side.
    routes.along(ctx, {
      level: block.levelId, domain: "pipe", size: routes.pipe(units.in(2), "copper"), height: units.mm(450),
      system: { id: ctx.id("trial"), kind: "domestic_cold_water", name: "Trial pipe" },
      points: [-500, 500].map(x => ({ x: units.mm(block.position.x + x), y: units.mm(block.position.y + 600) })),
    });
    ctx.report("With a trial pipe through its side", clashes());
    ctx.label("Discard this trial pipe after checking the block");
  },
});
