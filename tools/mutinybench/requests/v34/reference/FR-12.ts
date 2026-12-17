import { defineScript, routes } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["part", "run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels().find((row) => row.name === "Level 2");
    const fixture = ctx.model.ofKind("part").find((part) => part.levelId === level?.id && part.mark === "L-2C" && !part.links?.w);
    // Identify the existing long horizontal branch from its canonical millimetre geometry.
    const main = ctx.model.ofKind("run_segment").find((run) => run.systemId === "san-1" && run.levelId === level?.id && Math.hypot(run.end.x - run.start.x, run.end.y - run.start.y) > 3000);
    if (!fixture || !main) throw new Error("The benchmark fixture or its Level 2 sanitary branch is missing.");
    routes.connectInto(ctx, { from: [{ elementId: fixture.id, port: "w" }], into: main.id });
    ctx.label("Connect L-2C waste to the Level 2 sanitary branch");
    ctx.report("Fixture", "L-2C");
  },
});
