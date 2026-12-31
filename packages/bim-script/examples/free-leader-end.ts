// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

/** Set a leader tip independently of a pipe's centreline and the tag head. */
export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Place the size tag's leader at the edge of the sample pipe." });
    const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const level = building.level(ctx, { name: "Leader example", elevation: units.mm(30000) });
    const view = documents.planView(ctx, { level, name: "Free leader end", scale: 24, discipline: "plumbing", crop: { from: at(0, 0), to: at(5000, 3000) } });
    const pipe = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.in(2), "copper"),
      system: { id: ctx.id("cold"), kind: "domestic_cold_water", name: "Sample water" },
      height: units.mm(600), points: [at(500, 1000), at(4500, 1000)], capEnd: true,
    });
    const element = pipe.segment(1);
    const tag = documents.tag(ctx, { view, element, at: at(3000, 2000), template: "pipe_size",
      leader: true, elbow: "auto", anchorT: 0.25, freeEnd: at(1500, 1027) });
    // Reattach at the original quarter point, then choose a different tip in view coordinates.
    documents.updateTag(ctx, tag, { freeEnd: null });
    documents.updateTag(ctx, tag, { freeEnd: at(2000, 1027) });
    ctx.report("Pipe tag", { tag, element, view });
  },
});
