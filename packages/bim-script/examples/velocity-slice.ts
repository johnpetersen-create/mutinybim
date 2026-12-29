// SPDX-License-Identifier: Apache-2.0
/** Run npm run example -- velocity-slice. A synthetic test grid only. */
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
    ctx.note({ publicNote: "Added synthetic speed samples to M-792 for testing the import. No solver was run." });
    const level = building.level(ctx, { name: "Slice example", elevation: units.mm(3000) });
    const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const spaceId = building.space(ctx, { level, name: "Test space", number: "DEMO-792",
      outline: [point(0, 0), point(10000, 0), point(10000, 5500), point(7500, 5500), point(7500, 8000), point(0, 8000)] });
    const plan = ctx.id("plan");
    ctx.edit({ type: "create_view", viewId: plan, name: "Synthetic speed example", viewType: "floor_plan",
      props: { level: "Slice example", scale: 50 }, crop: { min: { x: -1200, y: -1800 }, max: { x: 11200, y: 8800 } } });
    const basis = { spaceId, solver: "Synthetic test", unit: "m/s" as const, x0Mm: 125, y0Mm: 125, zMm: 4100, dxMm: 250, dyMm: 250 };
    thermal.setVelocitySlice(ctx, plan, { ...basis, scale: "room", runId: "sample-A", ranAt: "2026-01-01T00:00:00Z", rows: samples(0.42) });
    const sheet = documents.sheet(ctx, { number: "M-792", name: "Air speed sample only" });
    documents.place(ctx, sheet, plan, { x: units.mm(230), y: units.mm(230) });
    // A later run keeps the room scale. Set scale to "low" to restore the original bands.
    thermal.setVelocitySlice(ctx, plan, { ...basis, replacesRunId: "sample-A", runId: "sample-B", ranAt: "2026-01-02T00:00:00Z", rows: samples(0.62) });
    ctx.report("Synthetic velocity field", { spaceId, plan, sheet, runId: "sample-B" });
    ctx.label("Refresh synthetic speed overlay on M-792");
  },
});
