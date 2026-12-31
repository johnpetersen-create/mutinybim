// SPDX-License-Identifier: Apache-2.0
/**
 * The details that often turn into RFIs, counted by category and level. A
 * sample bay on a level of its own: a partition that stops 2 ft under the slab
 * over it, and an 18 ft supply duct left open at one end with no declared
 * support. checks.constructability runs the constructability rule set, counts
 * each finding once, says which rules ran and what it could not judge, and the
 * script raises a question on the first finding with documents.addQuestion.
 *
 * With `showcase` on, it builds nothing and reviews Level 1 of the Showcase
 * (sheet G-955 draws the same review live).
 *
 * These are coordination and buildability findings, not a code check.
 * Run locally with `npm run example -- constructability-review`.
 */
import { building, checks, defineScript, documents, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
// Plan in feet, clear of anything else in the model.
const at = (x: number, y: number) => ({ x: ft(2800 + x), y: ft(2800 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    showcase: { type: "boolean", label: "Review Showcase Level 1 instead of building a sample bay", default: false },
  },
  run(ctx, { showcase }) {
    let level: string;
    if (showcase) {
      ctx.label("Review Showcase Level 1 for details that often become RFIs");
      level = "Level 1";
    } else {
      ctx.label("Build a sample bay and review it for details that often become RFIs");
      ctx.note({ publicNote: "Add a sample bay with a partition short of the slab and an open duct end, then count the constructability findings and ask about the first." });
      level = building.level(ctx, { name: "Constructability sample", elevation: ft(600) });
      const above = building.level(ctx, { name: "Constructability sample above", elevation: ft(612) });
      building.floor(ctx, { level: above, points: rect(0, 0, 30, 20), thickness: inch(8), mark: "SAMPLE SLAB" });
      building.wall(ctx, { level, from: at(5, 2), to: at(5, 18), thickness: inch(5), height: ft(10) });
      routes.along(ctx, { level, domain: "duct", size: routes.rect(inch(14), inch(10)), system: { id: "cr-supply", kind: "supply_air", name: "Sample supply" }, height: ft(9), points: [at(8, 10), at(26, 10)] });
    }

    const review = checks.constructability(ctx, { levels: [level], maxFindings: 20 });
    ctx.report("Constructability: counts", { total: review.total, byCategory: review.byCategory, byLevel: review.byLevel.map((r) => [r.level, r.total]), outside: review.outside });
    ctx.report("Constructability: area-weighted density", {
      unitBasis: review.areaRisk.unitBasis,
      byLevel: review.areaRisk.byLevel.map((b) => ({ level: b.levelName, total: b.total, area: b.area, density: b.density })),
      byRoom: review.areaRisk.byRoom.slice(0, 10).map((b) => ({ key: b.key, room: b.roomName ?? null, total: b.total, area: b.area, density: b.density })),
      unlocated: review.areaRisk.unlocated.total,
    });
    ctx.report("Constructability: findings", review.findings.map((f) => `${f.category} | ${f.rule} | ${f.elementIds.join(", ")} | ${f.message}`));
    // A zero is only as good as what ran: rules with nothing to check, and elements no rule could judge.
    ctx.report("Constructability: what it could not judge", {
      notRun: review.rules.filter((r) => r.state !== "ran").map((r) => `${r.rule}: ${r.state}${r.why ? ` (${r.why})` : ""}`),
      notChecked: review.notChecked.map((n) => `${n.rule}: ${n.message}`),
      unread: review.unread?.message ?? null,
    });

    const first = review.findings[0];
    if (!showcase && first) {
      documents.addQuestion(ctx, { text: `Constructability (${first.category}): ${first.message}`, askOf: "Architect", elementIds: [...first.elementIds] });
    }
  },
});
