// SPDX-License-Identifier: Apache-2.0
/** Run npm run example -- tracer-volume. A tiny test fixture for checking cell order. */
import { building, defineScript, thermal, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Added a synthetic tracer volume to test the importer. No solver was run." });
    const level = building.level(ctx, { name: "Volume sample", elevation: units.mm(0) });
    const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const spaceId = building.space(ctx, { level, name: "Test room", number: "DEMO-V",
      outline: [point(0, 0), point(4000, 0), point(4000, 4000), point(0, 4000)] });
    const plan = ctx.id("plan");
    ctx.edit({ type: "create_view", viewId: plan, name: "Synthetic volume example", viewType: "floor_plan",
      props: { level: "Volume sample", scale: 25 }, crop: { min: { x: -500, y: -1200 }, max: { x: 4500, y: 4500 } } });
    const grid = { runId: "test-volume", x0Mm: 1000, y0Mm: 1000, dxMm: 2000, dyMm: 2000 };
    const rows = [[1.2, 0.03], [0.1, null]];
    thermal.setTracerSlice(ctx, plan, { ...grid, spaceId, zMm: 700, rows,
      solver: "Synthetic test", ranAt: "2026-01-01T00:00:00Z", unit: "C/Cref", reference: "Test concentration",
      sourceColumn: 0, sourceRow: 0, source: "Test source", minutesAfterStop: 0,
      playback: { stopSeconds: 30, outlets: [{ label: "Test vent", removedFractions: [0, 0.1, 0.7] }],
        frames: [
          { seconds: 0, rows: [[0, 0], [0, null]] },
          { seconds: 30, rows },
          { seconds: 60, rows: [[0.04, 0.06], [0.004, null]] },
        ] },
    });
    // In a real import, classify every solved cell at each time. Cell 3 is solid.
    // Each frame lists air cells 0, 1, 2 on the lower layer, then 4, 5, 6, 7 above.
    thermal.setTracerVolume(ctx, plan, { ...grid, nx: 2, ny: 2, nz: 2, z0Mm: 700, dzMm: 1400,
      sourceCell: 0, outletCells: [7], mask: thermal.encodeTracerRuns([1, 1, 1, 0, 1, 1, 1, 1]),
      downstream: { method: "Synthetic transfer test", watchedIds: [spaceId], stations: [
        { label: "Test inlet", pointMm: [4100, 3000, 700], upstream: [0], passedFractions: [0, 0.05, 0.64] },
      ] },
      frames: [
        thermal.encodeTracerRuns([0, 0, 0, 0, 0, 0, 0]),
        thermal.encodeTracerRuns([6, 3, 4, 5, 4, 3, 2]),
        thermal.encodeTracerRuns([3, 4, 2, 2, 3, 4, 5]),
      ],
    });
    thermal.setTracerPassages(ctx, plan, {
      runId: grid.runId, watchedIds: [spaceId], method: "Synthetic section order test",
      routes: [{ label: "Test duct", cells: [
        { centerMm: [3450, 3000, 700], axis: [1, 0, 0], lengthMm: 400, diameterMm: 200 },
        { centerMm: [3850, 3000, 700], axis: [1, 0, 0], lengthMm: 400, diameterMm: 200 },
      ] }],
      frames: [
        { seconds: 0, bands: thermal.encodeTracerRuns([0, 0]) },
        { seconds: 30, bands: thermal.encodeTracerRuns([5, 3]) },
        { seconds: 60, bands: thermal.encodeTracerRuns([1, 2]) },
      ],
    });
    ctx.report("Volume test", { spaceId, plan, runId: grid.runId });
    ctx.label("Attach a test volume to a timed tracer plan");
  },
});
