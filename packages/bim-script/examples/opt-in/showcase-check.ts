import { checks, defineScript } from "@permitzip/bim-script";

// Run on a model that pins an add-on with a Showcase read. Adds each pinned
// add-on's Showcase on the first level (ids "ex1-…", "ex2-…", each 20 m
// further south of the origin), then runs the issue checks on what it added and reports each
// finding. An add-on's own rules are among them (the Door Detailer's egress
// model names each faulty door, its broken property and the shortest steps).
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["service_catalog"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0];
    if (!level) throw new Error("This example needs a level.");
    ctx.note({ publicNote: "Add each pinned add-on's Showcase and list what the checks find on it." });
    const showcases = ctx.reads().filter(({ id }) => id.endsWith(".showcase_commands"));
    for (const [i, { id }] of showcases.entries()) {
      const { commands } = ctx.read<{ commands: Parameters<typeof ctx.edit>[0][] }>(id, { levelId: level.id, idPrefix: `ex${i + 1}`, origin: { x: 0, y: -20000 * (i + 1) } });
      for (const command of commands) ctx.edit(command);
    }
    const found = checks.clashes(ctx, { ruleset: "issue", scope: "touched", maxFindings: 100 });
    ctx.report("Findings on the added Showcase", found.map((f) => ({ rule: f.rule, severity: f.severity, message: f.message })));
  },
});
