// Run with npm run example -- zone-airflow-splits. All flows are in cfm.
import { defineScript, mechanical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["mech.ventilation_multi_zone"] },
  parameters: {},
  run(ctx) {
    const zones = [
      { zoneId: "west", name: "West", voz: 200, primaryAirflow: 500 },
      { zoneId: "east", name: "East", voz: 300, primaryAirflow: 1000 },
    ];
    const split = zones.map((zone, i) => ({ ...zone, rpPzCfm: (i + 1) * 100, raAzCfm: 100 }));
    for (const complete of [true, false]) {
      const result = mechanical.ventilationMultiZone(ctx, {
        method: "appendix_a", occupantDiversityD: 0.8, systemPrimaryAirflow: 1400,
        unitOutdoorAir: 470, zones: complete ? split : zones,
      });
      ctx.report(complete ? "With splits" : "Missing splits", {
        unitComparison: result.unitComparison, votCfm: result.votCfm, issues: result.issues,
      });
    }
  },
});
