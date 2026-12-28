// SPDX-License-Identifier: Apache-2.0
/**
 * Slope a pad's edge out to existing ground, see where it lands, then draw the daylight line, build the slopes and
 * count the fill.
 *
 * The pad is 10 x 10 m and stands 1 m above level ground, with 2:1 slopes. By hand: 100 m3 under the pad, 40 under four
 * straight slopes, and 3.8 at the corners (four, each two triangles of 2 x 2 x sin 45 / 2 m2, a third of 1 m high).
 * That is 143.8 m3.
 *
 * Run it: `npm run example -- slope-tie-in`.
 */
import { building, civil, defineScript, documents, units, type CivilSlopeTieIn } from "@permitzip/bim-script";

const { m, mm } = units;
const at = (x: number, y: number, z: number) => ({ x: m(1000 + x), y: m(460 + y), elevation: m(z) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "C-127", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Slope a sample pad out to level ground, draw where it lands and count the fill." });
    const level = building.level(ctx, { name: "Tie-in ground", elevation: m(0) });
    const ground = civil.buildGradingSurface(ctx, { id: "tie-in-ground", name: "Tie-in ground", role: "existing", linearUnit: "m", level, featureLineIds: [], spotPoints: [at(-10, -10, 0), at(20, -10, 0), at(20, 20, 0), at(-10, 20, 0)] });
    const pad = civil.featureLine(ctx, { id: "tie-in-pad", name: "Pad edge", role: "building_pad", closed: true, level, vertices: [at(0, 0, 1), at(10, 0, 1), at(10, 10, 1), at(0, 10, 1)] });

    // Drawn counterclockwise, so the ground is on the right.
    const spec = { line: pad, surface: ground, side: "right", cutSlope: 3, fillSlope: 2 } as const;
    const tell = (title: string, t: CivilSlopeTieIn) => ctx.report(title, { lands: t.points.filter((p) => p.to).length, of: t.points.length, furthestFillMm: Math.round(t.furthestFillMm), toSortOut: t.problems.map((p) => p.message) });
    // Too short a reach leaves every slope open, and says so.
    tell("Looking 1.5 m out", civil.slopeTieIn(ctx, { ...spec, maxDistance: m(1.5) }));
    const tie = civil.slopeTieIn(ctx, { ...spec, maxDistance: m(10), draw: true, level });
    tell("Looking 10 m out", tie);

    const lands = (tie.runs[0]?.points ?? []).map((p) => ({ x: mm(p.x), y: mm(p.y) }));
    const graded = civil.buildGradingSurface(ctx, { id: "tie-in-graded", name: "Pad and slopes", role: "proposed", linearUnit: "m", level, featureLineIds: [pad, ...tie.createdIds], outerBoundary: lands });
    const volume = civil.earthwork(ctx, { existingId: ground, proposedId: graded, cutShrinkFactor: 1, fillSwellFactor: 1 });
    ctx.report("Earthwork", volume.ok ? volume.run.values.filter((v) => ["compacted_fill_m3", "bank_cut_m3"].includes(v.key)).map((v) => `${v.label}: ${typeof v.value === "number" ? v.value.toFixed(2) : v.value} ${v.unit}`) : volume.reason);

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "SLOPE TIE-IN", discipline: "civil" });
    documents.placeCalcBlock(ctx, sheet, "civil.slope_tie_in", { x: mm(20), y: mm(20) }, { subjectId: pad, title: "PAD EDGE: SLOPES", options: { surfaceId: ground, side: "right", cutRun: 3, fillRun: 2, maxDistanceMm: 10_000 } });
  },
});
