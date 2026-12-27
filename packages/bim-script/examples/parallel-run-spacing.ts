// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Compare the same four pipes in two plan views");
    ctx.note({ publicNote: "Three pipes share an axis. Leave the adjacent pipe visible when separating them on paper." });
    const level = building.level(ctx, { name: "Parallel pipes", elevation: units.mm(32000) });
    for (const height of [950, 700, 450, 850]) {
      const adjacent = height === 850;
      const x = adjacent ? 150 : 0;
      const system = adjacent
        ? { id: "sample-cold", kind: "domestic_cold_water", name: "Cold" }
        : { id: "sample-hot", kind: "domestic_hot_water", name: "Hot" };
      routes.along(ctx, { id: "sample-run-" + height, level, domain: "pipe", size: routes.pipe(units.in(0.75), "copper"),
        system, height: units.mm(height), points: [point(x, 0), point(x, 3000)] });
    }

    const sheet = documents.sheet(ctx, { id: "sample-spacing", number: "P-908", name: "Parallel pipes", discipline: "plumbing" });
    for (const separate of [false, true]) {
      const plan = documents.planView(ctx, {
        id: separate ? "sample-separated" : "sample-axes", name: separate ? "Separated pipes" : "Pipe axes",
        level, discipline: "plumbing", scale: 50, detailLevel: "medium", hideDrafting: ["run_labels"],
        crop: { from: point(-3000, -1000), to: point(3000, 4000) },
      });
      documents.setView(ctx, plan, { offsetStackedRuns: separate, stackedRunSpacingMm: 3 });
      documents.place(ctx, sheet, plan, point(separate ? 500 : 300, 250));
    }
  },
});
