// SPDX-License-Identifier: Apache-2.0
/**
 * Measure between two run ends, then draw an angular dimension at a 45 degree offset.
 *
 * `routes.measureEnds` gives what the editor's 3D run-end measurement shows:
 * the straight 3D distance, its length in plan and the height between the two
 * ends, each at its own level's height, and for two straight runs the angle
 * between the directions from each end into its run. It reads the saved
 * model, so measure before the script edits anything: after an edit it says
 * `not_measured` with the reason `script_has_edits`.
 *
 * `drafting.dimension` with `kind: "angular"` takes three points: the vertex,
 * then a point on each arm. It prints the angle between the arms.
 *
 * With showcase on, it measures the two cold water runs on Showcase P-120 and
 * draws the offset angle on a new plan. Off, it draws two runs of its own
 * with the dimension, and shows that the same read refuses runs the script
 * only just drew. Centreline numbers, not clearance.
 * Run it: `npm run example -- run-end-measure`.
 */
import { building, defineScript, documents, drafting, routes, units } from "@permitzip/bim-script";

const ft = units.ft;

export default defineScript({
  kind: "route",
  notes: { publicNote: "Measure between two run ends, then dimension a 45 degree offset in plan." },
  reads: { all: true },
  parameters: {
    showcase: { type: "boolean", label: "Measure the runs on Showcase P-120", default: false },
  },
  run(ctx, { showcase }) {
    if (showcase) {
      // Measure first: this read is of the saved model, before any edit below.
      const m = routes.measureEnds(ctx, { from: { segment: "p120-cw-a-s3", end: "end" }, to: { segment: "p120-cw-b-s1", end: "start" } });
      ctx.report("Low run's open end to the high run's start", m);
      const level = ctx.model.levels().find((l) => l.name === "Level 1")?.id ?? "L1";
      const at = (x: number, y: number) => ({ x: units.mm(1_320_000 + x * 304.8), y: units.mm(1_320_000 + y * 304.8) });
      const plan = documents.planView(ctx, { level, name: "Run end measure (script)", scale: 24, discipline: "plumbing", crop: { from: at(-3, -3), to: at(27, 9) } });
      drafting.dimension(ctx, { view: plan, kind: "angular", points: [at(6, 0), at(9, 0), at(8, 2)], offset: units.in(0.5), id: "dim-run-end-measure-offset" });
      ctx.label(m.status === "measured" ? `Measured ${Math.round(m.distance.value * 1000)} mm between the ends; dimensioned the offset` : `Not measured: ${m.message}`);
      return;
    }
    const level = building.level(ctx, { name: "Run End Example", elevation: units.m(30) });
    const system = { id: "run-end-example-cw", kind: "domestic_cold_water", name: "Cold water (run-end example)" } as const;
    const size = routes.pipe(units.in(1), "copper");
    const low = routes.along(ctx, { level, domain: "pipe", size, system, height: ft(9), points: [{ x: ft(900), y: ft(900) }, { x: ft(906), y: ft(900) }, { x: ft(910), y: ft(904) }, { x: ft(916), y: ft(904) }] });
    const high = routes.along(ctx, { level, domain: "pipe", size, system, height: ft(11), points: [{ x: ft(918), y: ft(905.5) }, { x: ft(924), y: ft(905.5) }] });
    const plan = documents.planView(ctx, { level, name: "Run end example plan", scale: 24, discipline: "plumbing" });
    drafting.dimension(ctx, { view: plan, kind: "angular", points: [{ x: ft(906), y: ft(900) }, { x: ft(909), y: ft(900) }, { x: ft(908), y: ft(902) }], offset: units.in(0.5) });
    // These runs are only staged, so the read refuses them and says why. Apply first, then measure them in a new run.
    const staged = routes.measureEnds(ctx, { from: { segment: low.segment(3), end: "end" }, to: { segment: high.segment(1), end: "start" } });
    ctx.report("Measuring runs this script just drew", staged);
    ctx.label("Drew two cold water runs and dimensioned the 45 degree offset");
  },
});
