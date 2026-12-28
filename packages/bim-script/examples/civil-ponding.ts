// SPDX-License-Identifier: Apache-2.0
import { civil, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["civil.feature_line", "civil.grading_surface", "part", "slab", "view"] },
  parameters: { show_overlay: { type: "boolean", label: "Preview turning on the live ponding plans", default: false } },
  run(ctx, { show_overlay }) {
    const report = civil.gradingDiagnostics(ctx) as {
      ponding: { surfaceId: string; result: {
        status: string; reason?: string; thresholdMm: number;
        pockets: { classification: string; depthMm: number; areaMm2: number; volumeMm3: number; spillPoint: unknown; unknownReasons?: readonly string[] }[];
      } }[];
    };
    // The full footprints and outlet paths can exceed the report size limit.
    for (const id of ["gs-c110-yard", "gs-c110-open", "gs-c110-unknown"]) {
      const result = report.ponding.find(item => item.surfaceId === id)?.result;
      if (!result) {
        ctx.report("Missing yard", { surfaceId: id, status: "not-proven", reason: "Open the Showcase model with sheet C-110." });
        continue;
      }
      const { status, reason, thresholdMm } = result;
      const viewId = "view-" + id;
      if (show_overlay && ctx.model.find(viewId)) civil.setSitePlanGraphics(ctx, viewId, { mode: "grading", pondingSurfaceId: id });
      const pockets = result.pockets.map(({ classification, depthMm, areaMm2, volumeMm3, spillPoint, unknownReasons }) =>
        classification === "not-proven" ? { classification, unknownReasons } : { classification, depthMm, areaMm2, volumeMm3, spillPoint });
      ctx.report(id === "gs-c110-yard" ? "No inlet on C-110" : id === "gs-c110-open" ? "Known inlet rim on C-110" : "Unknown inlet rim on C-110", {
        surfaceId: id, status, thresholdMm, ...(reason ? { reason } : {}), pockets,
      });
    }
  },
});
