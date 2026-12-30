// SPDX-License-Identifier: Apache-2.0
import { defineScript, mechanical } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { all: true, calc: ["mech.pressurization", "mech.duct_system_pressure"] },
  parameters: {
    elementId: { type: "text", label: "Air terminal ID", default: "m404-s-101", maxLength: 200 },
    systemId: { type: "text", label: "Duct system ID", default: "sys-m404-sa", maxLength: 200 },
    airflow: { type: "number", label: "Trial CFM", default: 750, min: 1, max: 200000 },
  },
  run(ctx, values) {
    if (!ctx.model.find(values.elementId)) {
      ctx.report("Missing input", "Set the air terminal ID to an element in this model or run the example on Showcase.");
      return;
    }
    // M-404, S-101. SF-1 also serves S-102, whose demand stays at 200 CFM.
    const result = mechanical.previewAirflowChange(ctx, {
      system: values.systemId, terminals: [{ id: values.elementId, cfm: values.airflow }],
    });
    ctx.report("Trial airflow", {
      terminals: result.terminals,
      ducts: result.changed, beforeEspInWc: result.before.requiredEspInWc, afterEspInWc: result.after.requiredEspInWc,
      criticalEnd: result.after.criticalEnd, missingDrops: result.after.partsWithoutDrop,
      reviewSizes: result.sizing?.segments.filter((s) => s.changed).map((s) => s.segmentId),
      skipped: result.sizing?.skipped, limits: result.limits,
    });
  },
});
