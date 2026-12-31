// SPDX-License-Identifier: Apache-2.0
/**
 * How design risk moves across saved versions (#2282, Later Step 1).
 *
 * Save a version named "Issue 1" in the Versions panel, resolve or add work,
 * then save "Issue 2". This script reads the risk trend across those saved
 * versions with `checks.riskTrend`: per room, per level, and for unlocated
 * findings, reporting counts by source, density (per 1,000 sf or per 100 m²),
 * signed deltas (`deltaTotal`, `deltaBySource`, `deltaDensity`), and direction
 * (`down`, `up`, `unchanged`, `new`, `resolved`). There is no single composite
 * risk score: ranking stays the reader's call.
 *
 * When the model server has no saved versions (for example a fresh Showcase
 * run), the script explains why and runs a self-contained two-milestone
 * comparison on an isolated sample level using explicit `{ snapshots }`.
 *
 * Run locally with `npm run example -- design-risk-trend`.
 */
import { building, checks, defineScript, documents, routes, units, type RiskTrendReport } from "@permitzip/bim-script";

const { ft } = units;
const X0 = 1100;
const at = (x: number, y: number) => ({ x: ft(X0 + x), y: ft(y) });
const square = (x: number, y: number) => [at(x, y), at(x + 20, y), at(x + 20, y + 20), at(x, y + 20)];

export default defineScript({
  kind: "layout",
  reads: {
    levels: true,
    kinds: ["room", "space", "question", "run_segment", "run_fitting", "mep_system"],
    riskTrend: { versions: ["Issue 1", "Issue 2"] },
  },
  parameters: {},
  run(ctx) {
    ctx.label("Track how clashes and open questions trend across milestones");
    ctx.note({ publicNote: "Evaluated risk report counts, densities, and signed deltas across milestones with checks.riskTrend." });

    let trend: RiskTrendReport;
    try {
      trend = checks.riskTrend(ctx, { versions: ["Issue 1", "Issue 2"] });
      ctx.report("Saved versions", { read: true, milestones: trend.milestones.map((m) => ({ label: m.label, revision: m.revision, total: m.total })) });
    } catch (err) {
      ctx.report("Saved versions", { read: false, reason: err instanceof Error ? err.message : String(err) });
      const level = building.level(ctx, { id: "risk-trend-level", name: "Risk trend sample level", elevation: ft(440) });
      building.room(ctx, { level, number: "T-1", name: "Plant", outline: square(0, 0) });
      building.room(ctx, { level, number: "T-2", name: "Store", outline: square(20, 0) });
      building.room(ctx, { level, number: "T-3", name: "Office", outline: square(40, 0) });

      const size = routes.rect(units.in(20), units.in(12));
      const cross = (tag: string, x: number, y: number) => {
        const supply = routes.along(ctx, { level, domain: "duct", size, system: { id: `risk-trend-supply-${tag}`, kind: "supply_air", name: `Supply ${tag}` }, height: ft(9), points: [at(x - 4, y), at(x + 4, y)] });
        const ret = routes.along(ctx, { level, domain: "duct", size, system: { id: `risk-trend-return-${tag}`, kind: "return_air", name: `Return ${tag}` }, height: ft(9), points: [at(x, y - 4), at(x, y + 4)] });
        return { supplySeg: supply.segment(1), returnSeg: ret.segment(1) };
      };
      const first = cross("a", 6, 6);
      const second = cross("b", 14, 14);
      documents.addQuestion(ctx, { id: "risk-trend-q1", text: "Can the supply duct drop 6 in. in the plant room?", askOf: "Mechanical", elementIds: [first.supplySeg] });
      documents.addQuestion(ctx, { id: "risk-trend-q2", text: "Is the store ceiling at 9 ft?", askOf: "Architect", point: { levelId: level, position: { x: (X0 + 30) * 304.8, y: 10 * 304.8 } } });

      // Milestone 1: Plant has 2 clashes + 1 question (3 total, 7.5/1,000 sf); Store has 1 question (2.5/1,000 sf); Office has 0.
      const issue1 = checks.riskReport(ctx, { levels: [level], clashes: { types: ["hard"] } });

      // Revision: resolve the second Plant crossing, answer the Store ceiling question, and open a new question in Office.
      ctx.edit({ type: "delete_elements", ids: [second.supplySeg, second.returnSeg], policy: "refuse" });
      ctx.edit({ type: "answer_question", questionId: "risk-trend-q2", answer: "Confirmed 9 ft AFF." });
      documents.addQuestion(ctx, { id: "risk-trend-q3", text: "Confirm diffuser grid alignment in Office?", askOf: "Architect", point: { levelId: level, position: { x: (X0 + 50) * 304.8, y: 10 * 304.8 } } });

      // Milestone 2: Plant drops to 1 clash + 1 question (2 total, 5.0/1,000 sf); Store resolves to 0; Office is new (1 total, 2.5/1,000 sf).
      const issue2 = checks.riskReport(ctx, { levels: [level], clashes: { types: ["hard"] } });

      trend = checks.riskTrend(ctx, {
        snapshots: [
          { label: "Sample Issue 1", revision: 1, report: issue1 },
          { label: "Sample Issue 2", revision: 2, report: issue2 },
        ],
      });
    }

    ctx.report("Risk trend by room", {
      milestones: trend.milestones.map((m) => ({ label: m.label, revision: m.revision, total: m.total, totals: m.totals })),
      overall: trend.overall,
      buckets: trend.buckets.map((b) => ({
        where: b.roomNumber ? `${b.roomNumber} ${b.roomName}` : `${b.levelName} (no room)`,
        status: b.status,
        direction: b.direction,
        latestTotal: b.latestTotal,
        netDeltaTotal: b.netDeltaTotal,
        latestDensity: b.latestDensity,
        netDeltaDensity: b.netDeltaDensity,
        netDeltaBySource: b.netDeltaBySource,
      })),
    });
    ctx.report("Risk trend by level", trend.levels);
  },
});
