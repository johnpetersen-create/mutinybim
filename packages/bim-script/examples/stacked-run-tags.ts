/** Keep size leaders on their own displayed pipe while both pipes share a plan axis. */
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Separate two stacked pipes on paper and tag their sizes." });
    const level = building.level(ctx, { name: "Stacked pipe example", elevation: units.mm(30000) });
    const view = documents.planView(ctx, { level, name: "Stacked pipes", scale: 48, discipline: "plumbing",
      crop: { from: point(0, 0), to: point(6000, 4000) } });
    // Pin the cold leader at midspan. Its inline service code slides along the pipe to clear the dot.
    documents.setView(ctx, view, { offsetStackedRuns: true, stackedRunSpacingMm: 3, showLineCodes: true });
    for (const [name, kind, height, size, anchorT, y] of [
      ["Cold", "domestic_cold_water", 500, 1, 0.5, 1000],
      ["Hot", "domestic_hot_water", 750, 0.75, 0.75, 3000],
    ] as const) {
      const pipe = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(units.in(size), "copper"),
        system: { id: "sample-" + name, kind, name }, height: units.mm(height),
        points: [point(500, 2000), point(5500, 2000)] });
      documents.tag(ctx, { view, element: pipe.segment(1), at: point(3000, y),
        template: "pipe_size", leader: true, anchorT });
    }
  },
});
