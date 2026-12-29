/** Read two distinct load names at the same plan point on runs at different heights. */
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Show the names and source IDs of two loads at the same plan position." });
    const level = building.level(ctx, { name: "Stacked load example", elevation: units.mm(30000) });
    const view = documents.planView(ctx, {
      level, name: "Stacked loads", scale: 48, discipline: "plumbing",
      crop: { from: point(0, 0), to: point(6000, 4000) },
    });
    const template = building.loadTemplate(ctx, {
      key: ctx.id("sink"), name: "Example sink", description: "One sink per branch",
      items: [{ label: "Sink", service: "sanitary", values: { dfu: 2 } }],
    });
    for (const [mark, height] of [["SINK-A", 500], ["SINK-B", 850]] as const) {
      const run = routes.along(ctx, {
        level, domain: "pipe", size: routes.pipe(units.in(2), "pvc"),
        system: { id: ctx.id("drain"), kind: "sanitary", name: mark },
        height: units.mm(height), points: [point(1000, 2000), point(4200, 2000)],
      });
      building.placeTemplateLoads(ctx, {
        template: template.key,
        instances: [{ anchor: { kind: "run_end", hostId: run.segment(1), port: "end" }, service: "sanitary", mark }],
      });
    }
    const printed = documents.planLabels(ctx, view);
    ctx.report("Load names", printed.labels.filter(label => label.loadPointId));
    ctx.report("Overlapping load names", printed.overlaps.filter(pair => pair.a.startsWith("SINK-") && pair.b.startsWith("SINK-")));
  },
});
