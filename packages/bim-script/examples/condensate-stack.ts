/** Compare Stacks on Showcase P-001 or name a condensate stack in a new model. */
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  // Reading all runs and parts includes the load points and catalog entries used to total DFU.
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "part", "mep_system", "vertical_run", "space", "room"] },
  parameters: {},
  run(ctx) {
    if (ctx.model.revision === 0 && ctx.model.ofKind("run_segment").length === 0) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const stack = routes.along(ctx, {
        level, domain: "pipe", size: routes.pipe(units.in(1.5), "copper"),
        system: { id: "sys-cd", kind: "condensate", name: "Condensate drain" },
        height: units.ft(2),
        points: [2, 16].map((z) => ({ x: units.ft(5), y: units.ft(8), height: units.ft(z) })),
      });
      plumbing.manageStack(ctx, { action: "name", pipeId: stack.segment(1), number: "CD-1", name: "AHU condensate" });
      ctx.note({ publicNote: "Demonstrate the CD tag on a synthetic condensate stack." });
    }
    const result = plumbing.manageStack(ctx, { action: "list" });
    ctx.report("Plumbing stacks", result.stacks ?? []);
  },
});
