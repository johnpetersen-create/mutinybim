// SPDX-License-Identifier: Apache-2.0
// Move a capped end and its inline cleanout two feet along the pipe's grade.
// The part, clearance and short spools travel together. Verify access to the
// plug in the building separately. The command preserves connectivity.
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting", "mep_system", "service_catalog"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const run = routes.along(ctx, {
      id: "demo-trim", level, domain: "pipe", size: routes.pipe(units.in(4), "cast_iron"),
      system: { id: "demo-trim-san", name: "Cleanout trim", kind: "sanitary" },
      height: units.ft(-2), slope: { rise: units.in(0.125), per: units.ft(1) }, flow: "against_points", capEnd: true,
      points: [{ x: units.ft(1200), y: units.ft(1100) }, { x: units.ft(1216), y: units.ft(1100) }],
    });
    const primaryId = run.segment(1);
    plumbing.placeAccessory(ctx, { segment: primaryId, at: units.ft(14), partTypeId: "builtin:plumbing-cleanout-inline@1", id: "demo-inline" });
    routes.trimExtend(ctx, { mode: "axis", primaryId, end: "end", by: units.ft(-2), carryToCap: "demo-trim-f1" });
    ctx.label("Shorten the drain and move its inline cleanout and cap together");
    ctx.report("Cleanout and cap", ["demo-inline-part", "demo-trim-f1"].map(id => ctx.model.get(id)));
  },
});
