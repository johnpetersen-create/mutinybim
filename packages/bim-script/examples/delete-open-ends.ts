/** Take an extension off a cold-water main and say what happens to the end it opens. See Showcase P-116. */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["run_segment", "run_fitting"] },
  parameters: {
    openEnds: {
      type: "choice", label: "The end the removal opens", default: "cap",
      choices: [
        { value: "cap", label: "Cap it" },
        { value: "leave", label: "Leave it open on purpose" },
        { value: "refuse", label: "Stop and name it" },
      ],
    },
  },
  run(ctx, { openEnds }) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const cw = { id: ctx.id("cw"), kind: "domestic_cold_water" } as const;
    const pipe = { level, domain: "pipe", size: routes.pipe(units.in(1), "copper"), system: cw, height: units.ft(9) } as const;
    const at = (x: number) => ({ x: units.ft(x - 200), y: units.ft(-200) });
    const main = routes.along(ctx, { ...pipe, id: ctx.id("main"), points: [at(0), at(20)] });
    const ext = routes.along(ctx, { ...pipe, id: ctx.id("ext"), from: routes.atRunEnd(main.segment(1), "end"), points: [at(30)] });
    // "refuse" stops the script here and names the end it would open; "cap" closes it; "leave" keeps it open on purpose.
    routes.deleteRun(ctx, { handle: ext, openEnds: openEnds as "cap" | "leave" | "refuse" });
    ctx.report("Open ends on the main", checks.openEnds(ctx, { ids: [main.segment(1)] }));
    ctx.note({ publicNote: "Remove a pipe extension and settle the end it leaves open on the main." });
  },
});
