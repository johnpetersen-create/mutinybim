import { defineScript, plumbing } from "@permitzip/bim-script";

// Read the computed velocity rows. Absence of warnings is not a measurement.
type VelocityRow = { readonly elementId: string; readonly velocityFps: number };

export default defineScript({
  kind: "layout",
  reads: {
    kinds: ["mep_system"],
    calc: ["plumbing.size_system", "plumbing.pipe_system", "plumbing.pressure_report"]
  },
  parameters: {},
  run(ctx) {
    const report = plumbing.waterReport(ctx, "dhw-1", { plumbingEdition: "2021" });
    const hydraulics = report.hydraulicsRaw as { readonly ok: boolean; readonly run?: { readonly detail?: { readonly segments?: readonly VelocityRow[] } } };
    const rows = hydraulics.ok ? hydraulics.run?.detail?.segments : undefined;
    if (!rows?.length || rows.some((row) => !Number.isFinite(row.velocityFps))) throw new Error("DHW velocity rows are unavailable");
    const limit = 5;
    const over = rows.filter((row) => row.velocityFps > limit);
    const peak = rows.reduce((a, b) => a.velocityFps >= b.velocityFps ? a : b);
    ctx.report("DHW velocity", {
      answer: over.length === 0 ? "No pipes exceed the limit." : `${over.length} pipes exceed the limit.`,
      limitFps: limit,
      peakPipe: peak.elementId,
      peakFps: peak.velocityFps,
      aboveLimit: over.map((row) => ({ id: row.elementId, velocityFps: row.velocityFps, excessFps: row.velocityFps - limit })),
    });
  },
});
