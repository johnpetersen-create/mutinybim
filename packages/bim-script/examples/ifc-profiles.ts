// SPDX-License-Identifier: Apache-2.0
/** Run with npm run example -- ifc-profiles --showcase. Read the two imported paths on G-941. */
import { defineScript, ifc, routes } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    for (const [label, first, bend, last] of [
      ["Tray", "2pRoFiLeTrAyStRaIgHtA41", "2pRoFiLeTrAyBeNd0dQX941", "2pRoFiLeTrAyStRaIgHtB41"],
      ["Busway", "2pRoFiLeBuSwAyStRaIgHtA", "2pRoFiLeBuSwAyBeNd0d941", "2pRoFiLeBuSwAyStRaIgHtB"],
    ] as const) {
      const id = (key: string) => "imp.showcase-ifc-profiles." + key;
      const run = ctx.model.find(id(first)) && ifc.profileRun(ctx, id(first));
      if (!run) {
        ctx.report(label, "No native profile found. Run on Showcase with G-941.");
        continue;
      }
      const review = routes.reviewSelection(ctx, {
        system: run.systemId, members: [run.runId, id(bend), id(last)],
        expectedOpen: [{ elementId: run.runId, port: "start" }, { elementId: id(last), port: "end" }],
      });
      ctx.report(label, { ...run, standing: review.standing });
    }
  },
});
