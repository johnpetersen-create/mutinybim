// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- path-network
 * Reviews a main walk and its branch over uneven ground, then changes the paving and reads its quantity again.
 * The slope and width limits are made up for the example. Give your project's own, with where they come from.
 */
import { building, civil, defineScript, units, type CivilPathReviewSpec } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Review two joined sample walks over uneven ground: slopes, joins, missing paving and quantities." });
    const level = building.level(ctx, { name: "Path network level", elevation: ft(0), buildingStory: false });
    // Flat to x = 40 ft, then it rises 4 ft in the next 40 ft.
    const spots = [[-10, -40, 0], [40, -40, 0], [80, -40, 4], [80, 40, 4], [40, 40, 0], [-10, 40, 0]].map(([x = 0, y = 0, z = 0], i) =>
      civil.spotElevation(ctx, { id: ctx.id(`spot-${i}`), role: "grade", basis: "design", level, x: ft(x), y: ft(y), elevation: ft(z) }));
    const ground = civil.buildGradingSurface(ctx, { name: "Path network ground", role: "proposed", level, featureLineIds: [], spotElevationIds: spots });

    const pave = (mark: string, x0: number, y0: number, x1: number, y1: number): string =>
      building.floor(ctx, { level, id: ctx.id(mark), mark, classId: "civil.site_surface", points: [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)], thickness: inch(4), baseOffset: inch(4) });
    const main = pave("PATH-MAIN", 0, -3, 70, 3);
    // Stops 6 ft short of the branch's far end.
    const branch = pave("PATH-BRANCH", 17.5, 3, 22.5, 24);

    const network: CivilPathReviewSpec = {
      surface: ground, paving: [main, branch],
      paths: [{ id: "Main", line: [at(0, 0), at(40, 0), at(70, 0)], width: ft(6) }, { id: "Branch", line: [at(20, 0), at(20, 30)], width: ft(5) }],
      limits: { runningPct: 5, crossPct: 2, width: ft(5), source: "Made up for this example" },
    };
    const before = civil.pathReview(ctx, network);
    ctx.report("Lengths", before.legs.map((l) => `${l.path} ${l.leg}: ${l.status}${l.problems.length ? ` (${l.problems.join(", ")})` : ""}`));
    ctx.report("Loose ends", before.ends.filter((e) => e.joins.length === 0).map((e) => `${e.path} ${e.end}`));

    const rest = pave("PATH-BRANCH-END", 17.5, 24, 22.5, 30);
    const after = civil.pathReview(ctx, { ...network, paving: [main, branch, rest] });
    const cubicYards = (r: typeof before) => Number((r.paving.reduce((sum, p) => sum + p.volumeMm3, 0) / 764_554_857.984).toFixed(2));
    ctx.report("Paving, cubic yards", { before: cubicYards(before), after: cubicYards(after) });
    ctx.label("Walks reviewed against the ground and their paving");
  },
});
