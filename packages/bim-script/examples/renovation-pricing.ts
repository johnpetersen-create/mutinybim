// SPDX-License-Identifier: Apache-2.0
/**
 * Price a renovation in phases: existing walls stay, a partition comes out in Phase 1, new walls go in in Phase 2.
 *
 * `cost.price` prices work, not what is already there. New work takes the book's normal rates, demolished work takes
 * the rates marked `work: "demolition"`, and existing work that stays is listed in `existing` with no price. Demolition
 * the book has no rate for is named as unpriced, never $0. `phaseId` prices one phase alone.
 *
 * Run: npm run example -- renovation-pricing
 */
import { building, cost, defineScript, units, type CostSourceDef } from "@permitzip/bim-script";

const ft = units.ft;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const ESTIMATOR = "estimator-1";

// Synthetic rates, held in the script: nothing is written to the model.
const byWallLength = { classId: "arch.wall", measure: "qto.length", per: "ft", provenance: { ownedBy: { party: ESTIMATOR }, source: "renovation-book", date: "2026-12-01" } };
const book = (id: string, withDemolition: boolean): CostSourceDef => ({
  id,
  party: { kind: "gc", id: ESTIMATOR, label: "Estimator" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () => [
    { ...byWallLength, unitRate: { minor: 18_000, currency: "USD" } },
    ...(withDemolition ? [{ ...byWallLength, work: "demolition" as const, unitRate: { minor: 3_500, currency: "USD" } }] : []),
  ],
});

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Price a renovation: demolition in Phase 1, new walls in Phase 2");
    ctx.note({ publicNote: "Draw two existing walls, take a partition out in Phase 1, build a new wall in Phase 2, and price the work by phase." });
    const level = building.level(ctx, { name: "Renovation pricing L1", elevation: ft(0) });
    const wall = (id: string, from: { x: number; y: number }, to: { x: number; y: number }) =>
      building.wall(ctx, { id, level, from, to, thickness: units.in(6), height: ft(10) });
    const existing = [wall("price-south", xy(0, 0), xy(40, 0)), wall("price-north", xy(0, 30), xy(40, 30))];
    const partition = wall("price-partition", xy(0, 10), xy(20, 10));
    const added = wall("price-new", xy(0, 20), xy(30, 20));

    building.setPhases(ctx, [...existing, partition], { created: "Existing" });
    const phase1 = building.createPhase(ctx, { name: "Phase 1", after: "Existing" });
    const phase2 = building.createPhase(ctx, { name: "Phase 2", after: phase1 });
    building.setPhases(ctx, [partition], { demolished: phase1 });
    building.setPhases(ctx, [added], { created: phase2 });

    const sources = [book("full-book", true), book("new-work-only", false)];
    for (const [label, sourceId, phaseId] of [
      ["Whole job", "full-book", undefined],
      ["Phase 1 only", "full-book", phase1],
      ["Whole job, no demolition rate", "new-work-only", undefined],
    ] as const) {
      const priced = cost.price(ctx, sourceId, ESTIMATOR, { sources, phaseId });
      ctx.report(label, {
        coverage: priced.coverage.status,
        total: priced.total,
        lines: priced.lines.map((l) => ({ work: l.work ?? "new", code: l.code, amount: l.amount })),
        noRate: priced.noRate.map((l) => `${l.work ?? "new"}: ${l.code}`),
        existing: (priced.existing ?? []).map((l) => `${l.elementCount} × ${l.code}`),
      });
    }
  },
});
