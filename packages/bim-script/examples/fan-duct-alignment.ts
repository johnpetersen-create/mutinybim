// SPDX-License-Identifier: Apache-2.0
// Compare the two ends of EF-1's discharge duct on Showcase sheet M-201.
// Run with npm run example -- fan-duct-alignment --showcase
import { defineScript, parts, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "report",
  reads: { ids: ["ef-1", "ea-disch-s1"] },
  parameters: {},
  run(ctx) {
    const partId = "ef-1", connectorId = "discharge", duct = "ea-disch-s1";
    if (!ctx.model.find(partId) || !ctx.model.find(duct)) {
      ctx.report("Open Showcase", "Use the fan and discharge duct on M-201 or supply your own IDs.");
      return;
    }
    // A geometric match alone can't establish a connection.
    const link = parts.connectorAt(ctx, partId, connectorId).joinedTo;
    for (const port of ["start", "end"]) {
      const fit = parts.connectorFit(ctx, {
        from: { partId, connectorId }, to: routes.atRunEnd(duct, port),
        facing: "opposed", within: units.mm(1), withinDeg: 1,
      });
      ctx.report("EF-1 discharge to duct " + port, {
        alignment: fit.result, gapMm: fit.offBy && units.in_(fit.offBy, "mm"), turnedDeg: fit.turnedDeg,
        fanLinksToEnd: link?.elementId === duct && link.port === port, reason: fit.reason,
      });
    }
  },
});
