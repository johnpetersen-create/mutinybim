/** Remove a branch but keep its tee on the main, then route a new branch from the port it left. See Showcase P-116. */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
  parameters: {
    tee: {
      type: "choice", label: "The tee the branch left from", default: "keep",
      choices: [
        { value: "keep", label: "Keep it and route a new branch from it" },
        { value: "remove", label: "Remove it; the main is plain there" },
      ],
    },
  },
  run(ctx, { tee }) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const cw = { id: ctx.id("cw"), kind: "domestic_cold_water" } as const;
    const pipe = { level, domain: "pipe", size: routes.pipe(units.in(1), "copper"), system: cw, height: units.ft(9) } as const;
    const at = (x: number, y: number) => ({ x: units.ft(x - 200), y: units.ft(y - 240) });
    const main = routes.along(ctx, { ...pipe, id: ctx.id("main"), points: [at(0, 0), at(20, 0)] });
    const old = routes.branch(ctx, { ...pipe, id: ctx.id("old"), trunk: main.segment(1), points: [at(10, 0), at(10, 6)] });

    const removed = routes.removeBranch(ctx, { from: old, keepTakeoff: tee === "keep" });
    // An open port until something joins it: checks.openEnds lists it.
    ctx.report("Open ports kept", checks.openEnds(ctx, { ids: [...removed.takeoffIds] }));
    const port = removed.openPorts[0];
    if (port) routes.along(ctx, { ...pipe, id: ctx.id("new"), from: routes.atRunEnd(port.elementId, port.port), points: [at(10, 4), at(16, 4)] });
    ctx.note({ publicNote: "Remove a branch and choose whether its tee stays on the main for the next branch." });
  },
});
