// SPDX-License-Identifier: Apache-2.0
/**
 * Check the invert at both ends before grading a pipe, then grade it.
 *
 * A 2 in. vent header drawn level on its own level, cut into two pieces, has
 * to drain back by gravity. `plumbing.previewPipeGrade` takes the same options
 * as `routes.slope` and runs the same grading steps on a copy of the model: it
 * reports the centreline and invert at both ends of the chain and of each
 * piece, before and after, which end held, and every element that moves. It
 * changes nothing. `routes.slope` with the same options then makes the edit,
 * and the usual preview and approval follow.
 *
 * Synthetic pipe, clear of the Showcase building. Not a sizing or code check.
 * Run it: `npm run example -- pipe-grade-chain`.
 */
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

const ft = units.ft;

export default defineScript({
  kind: "route",
  notes: { publicNote: "Preview the inverts of a level vent header graded at 1/4 in. per ft with its drainage end held, then grade it." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Pipe Grade Example", elevation: units.m(20) });
    const header = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.in(2), "pvc"),
      system: { id: "grade-example-vent", kind: "vent", name: "Vent (grade example)" }, height: ft(9),
      points: [{ x: ft(800), y: ft(800) }, { x: ft(812), y: ft(800) }],
    });
    // Two pieces: the first 4 ft from the drainage end, the second the remaining 8 ft.
    ctx.edit({ type: "split_run", idPrefix: "grade-example-cut", segmentId: header.segment(1), atMm: 1219.2 });
    const grade = { segments: [header.segment(1), "grade-example-cut-s1"], slope: { rise: units.in(0.25), per: ft(1) }, toward: "start", keep: "downstream" } as const;

    const preview = plumbing.previewPipeGrade(ctx, grade);
    if (preview.status !== "previewed") throw new Error(preview.reason);
    ctx.report("Invert before and after", preview);

    const graded = routes.slope(ctx, grade);
    ctx.label(`Graded ${graded.length} pieces; the drainage end held, the far end rose ${Math.round(preview.chain.fall.after.value * 1000)} mm`);
  },
});
