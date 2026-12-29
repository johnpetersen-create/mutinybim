// SPDX-License-Identifier: Apache-2.0
/** Run npm run example -- sampled-airflow. Synthetic samples only. */
import { building, defineScript, documents, thermal, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Added a synthetic airflow sequence to test playback. No solver was run." });
    const level = building.level(ctx, { name: "Playback test", elevation: units.mm(3000) });
    const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const spaceId = building.space(ctx, { level, name: "Test room", number: "DEMO-716",
      outline: [point(0, 0), point(10000, 0), point(10000, 6000), point(0, 6000)] });
    const plan = ctx.id("plan");
    ctx.edit({ type: "create_view", viewId: plan, name: "Airflow playback test", viewType: "floor_plan",
      props: { level: "Playback test", scale: 50, discipline: "architecture", showReferenceDisciplines: [], hiddenCategories: ["grids", "run_labels", "part_marks", "opening_tags", "space_labels"] },
      crop: { min: { x: -500, y: -1800 }, max: { x: 10500, y: 6500 } } });
    const frames = [0, 0.5, 1.5, 3].map(seconds => ({
      seconds,
      vectors: Array.from({ length: 120 }, (_, i): [number, number, number] | null =>
        i % 60 === 22 ? null : [0.12, 0.1 * (seconds - 1), i < 60 ? 0.03 : -0.02]),
    }));
    thermal.importVelocityFrames(ctx, plan, { spaceId, solver: "Synthetic", runId: "test-A", ranAt: "2026-01-01T00:00:00Z",
      unit: "m/s", grid: { x0Mm: 500, y0Mm: 500, dxMm: 1000, dyMm: 1000, nx: 10, ny: 6, zMm: [3900, 4800] },
      frames, printFrame: 1, printLayer: 0 });
    const sheet = documents.sheet(ctx, { number: "M-716", name: "Sample airflow only" });
    documents.place(ctx, sheet, plan, { x: units.mm(230), y: units.mm(200) });
    ctx.report("Airflow playback", { spaceId, plan, sheet, frames: frames.length });
    ctx.label("Show synthetic velocity playback");
  },
});
