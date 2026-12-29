// SPDX-License-Identifier: Apache-2.0
/** Run npm run example -- tracer-slice. A synthetic test grid only. */
import { building, defineScript, documents, thermal, units } from "@permitzip/bim-script";

function samples(factor: number) {
  return Array.from({ length: 32 }, (_, j) => Array.from({ length: 40 }, (_, i) => {
    if (j >= 22 && i >= 30) return null;
    const distance = ((i - 9) / 10) ** 2 + ((j - 12) / 8) ** 2;
    return factor * Math.exp(-distance);
  }));
}

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Added synthetic tracer samples to M-793 for testing the import. No solver was run." });
    const level = building.level(ctx, { name: "Tracer sample", elevation: units.mm(3000) });
    const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const spaceId = building.space(ctx, { level, name: "Test space", number: "DEMO-793",
      outline: [point(0, 0), point(10000, 0), point(10000, 5500), point(7500, 5500), point(7500, 8000), point(0, 8000)] });
    const plan = ctx.id("plan");
    ctx.edit({ type: "create_view", viewId: plan, name: "Synthetic tracer example", viewType: "floor_plan",
      props: { level: "Tracer sample", scale: 50 }, crop: { min: { x: -1200, y: -2200 }, max: { x: 11200, y: 8800 } } });
    const basis = { spaceId, solver: "Synthetic test", unit: "C/Cref" as const, reference: "Mixed room at steady release", minutesAfterStop: 10, sourceColumn: 9, sourceRow: 12, source: "Sample bench", x0Mm: 125, y0Mm: 125, zMm: 4100, dxMm: 250, dyMm: 250 };
    thermal.setTracerSlice(ctx, plan, { ...basis, runId: "sample-A", ranAt: "2026-01-01T00:00:00Z", rows: samples(0.9) });
    const sheet = documents.sheet(ctx, { number: "M-793", name: "Air tracer sample only" });
    documents.place(ctx, sheet, plan, { x: units.mm(230), y: units.mm(230) });
    // A later run needs only this update with its own provenance and cell values.
    // Only test data. For a real run, import solved grids with their own timestamps.
    const rows = samples(0.12);
    thermal.setTracerSlice(ctx, plan, { ...basis, replacesRunId: "sample-A", runId: "sample-B", ranAt: "2026-01-02T00:00:00Z", rows,
      playback: { stopSeconds: 300, outlets: [{ label: "Demo vent", removedFractions: [0, 0.2, 0.6, 0.88] }], frames: [
        { seconds: 0, rows: samples(0) }, { seconds: 300, rows: samples(1.1) },
        { seconds: 600, rows: samples(0.4) }, { seconds: 900, rows },
      ] },
    });
    ctx.report("Synthetic tracer field", { spaceId, plan, sheet, runId: "sample-B" });
    ctx.label("Refresh synthetic tracer overlay on M-793");
  },
});
