// SPDX-License-Identifier: Apache-2.0
/** Test a 5 mm reserve at each modeled wall face. This checks straight runs.
 * Inspect fittings, studs, openings and finish layers separately. */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Check insulated pipe clearance to both wall faces");
    ctx.note({ publicNote: "Compare a centered run and an offset run to reserve space for insulation in a sample wall." });
    const level = building.level(ctx, { name: "Wall clearance sample", elevation: units.mm(0) });
    const xy = (x: number, y: number) => ({ x: units.mm(212_000 + x), y: units.mm(25_000 + y) });
    building.wall(ctx, { level, from: xy(0, 0), to: xy(5000, 0), thickness: units.mm(100), height: units.mm(3000) });
    const system = { id: ctx.id("sample"), kind: "domestic_cold_water", name: "Clearance sample" };
    const sample = (offset: number, height: number) => {
      const run = routes.along(ctx, {
        level, domain: "pipe", system, size: routes.pipe(units.in(1), "copper"),
        height: units.mm(height), points: [xy(500, offset), xy(4500, offset)],
      });
      const elementId = run.segment(1);
      ctx.edit({ type: "set_run_insulation", elementId, scope: "piece", insulation: { kind: "wrap", thicknessMm: 12.7 } });
      return elementId;
    };
    // 28.575 mm product OD plus two 12.7 mm wraps. At 20 mm offset the remaining gap is 3.01 mm.
    const centered = sample(0, 900);
    const offset = sample(20, 1500);
    const report = checks.routingZones(ctx, {
      onlyRuleIds: ["sample.fit"],
      rules: [{ id: "sample.fit", label: "Leave 5 mm at each face", severity: "warning",
        appliesTo: { domains: ["pipe"] }, citation: { source: "Sample coordination allowance" },
        allowedZones: ["wall_cavity"], wallFaceClearanceMm: 5 }],
    });
    ctx.report("Wall clearance (mm)", { centered, offset, ...report });
  },
});
