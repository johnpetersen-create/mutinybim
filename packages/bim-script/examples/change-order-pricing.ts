// SPDX-License-Identifier: Apache-2.0
// Price one change order's shared quantity lines with two parties' private books, without editing the model.
// npm run example -- change-order-pricing
import { cost, defineScript, type CostSourceDef } from "@permitzip/bim-script";

// The change order carries quantities only (the Showcase's PCO-001, and an old switchboard to take out); each party prices it with its own book.
const deltas = [
  { group: "code:firm:csi_2018:26 25 00", measure: "qto.length", unit: "ft", delta: 184, label: "+184 ft of 26 25 00 (2N overhead busway)" },
  { group: "code:firm:csi_2018:23 64 26", measure: "qto.count", unit: "ea", delta: 2, label: "+2 ea of 23 64 26 (300 kW CRAH units)" },
  { group: "code:firm:csi_2018:23 21 13", measure: "qto.length", unit: "ft", delta: 140, label: "+140 ft of 23 21 13 (CHW header piping)" },
  { group: "code:firm:csi_2018:26 24 00", work: "demolition" as const, measure: "qto.count", unit: "ea", delta: 1, label: "+1 ea of 26 24 00 to demolish (old switchboard)" },
  // `parts` says how much of the line is in each system, so a rate for one system can price it. `cost.quantityChange` lines carry it.
  { group: "class:mep.pipe", measure: "qto.length", unit: "ft", delta: 60, label: "+60 ft of pipe", parts: [
    { classId: "mep.pipe", systemId: "sys-dcw", systemKind: "domestic_cold_water", typeId: null, stageId: null, sizeGroup: null, delta: 40, label: "+40 ft of pipe (Domestic Cold Water)" },
    { classId: "mep.pipe", systemId: "sys-san", systemKind: "sanitary", typeId: null, stageId: null, sizeGroup: null, delta: 20, label: "+20 ft of pipe (Sanitary)" },
  ] },
];

function book(id: string, party: { kind: "owner" | "gc"; id: string; label: string }, rates: Array<[code: string, measure: string, per: string, minor: number, work?: "demolition"]>, coldWaterPipePerFt?: number): CostSourceDef {
  return {
    id,
    party,
    basis: party.kind === "gc" ? "contract" : "estimate",
    currency: "USD",
    effectiveDate: "2026-12-01",
    visibility: { kind: "party_only" },
    rates: () => [
      ...rates.map(([code, measure, per, minor, work]) => ({
        ...(work ? { work } : {}),
        classification: { system: "firm:csi_2018", code },
        unitRate: { minor, currency: "USD" },
        measure,
        per,
        provenance: { ownedBy: { party: party.id }, source: id, date: "2026-12-01" },
      })),
      ...(coldWaterPipePerFt === undefined ? [] : [{
        classId: "mep.pipe",
        systemKind: "domestic_cold_water",
        unitRate: { minor: coldWaterPipePerFt, currency: "USD" },
        measure: "qto.length",
        per: "ft",
        provenance: { ownedBy: { party: party.id }, source: id, date: "2026-12-01" },
      }]),
    ],
  };
}

// Synthetic rates. The owner's estimate has no rate for 23 21 13, and only a new-work rate for 26 24 00; the GC's bid has both, and rates cold-water pipe but not sanitary.
const ownerEstimate = book("owner-estimate", { kind: "owner", id: "owner-1", label: "Campus Owner" }, [
  ["26 25 00", "qto.length", "ft", 42_000],
  ["23 64 26", "qto.count", "ea", 6_800_000],
  ["26 24 00", "qto.count", "ea", 8_500_000],
]);
const gcBid = book("gc-bid", { kind: "gc", id: "gc-1", label: "Apex GC" }, [
  ["26 25 00", "qto.length", "ft", 40_500],
  ["23 64 26", "qto.count", "ea", 6_650_000],
  ["23 21 13", "qto.length", "ft", 19_200],
  ["26 24 00", "qto.count", "ea", 450_000, "demolition"],
], 3_400);

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // Each party reads only its own book: the owner can't price with the GC's, and the other way round.
    const owner = cost.priceDelta(ctx, deltas, "owner-estimate", "owner-1", { sources: [ownerEstimate, gcBid] });
    const gc = cost.priceDelta(ctx, deltas, "gc-bid", "gc-1", { sources: [ownerEstimate, gcBid] });
    for (const [who, priced] of [["Owner estimate", owner], ["GC bid", gc]] as const) {
      ctx.report(who, {
        // "complete", "partial" (some lines have no price) or "unpriced" (none do): read this before the total.
        coverage: priced.coverage.status,
        total: priced.total,
        lines: priced.lines.map((l) => ({ line: l.label, amount: l.amount })),
        // Never $0: a line the book can't price is named, and left out of the total.
        noPrice: priced.noRate.map((l) => l.label),
      });
    }
  },
});
