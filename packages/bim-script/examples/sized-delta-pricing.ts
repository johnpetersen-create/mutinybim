// SPDX-License-Identifier: Apache-2.0
// npm run example -- sized-delta-pricing
import { cost, defineScript, type CostSourceDef } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const classification = { system: "firm:cost_codes", code: "PL" };
    const book: CostSourceDef = {
      id: "estimate",
      party: { kind: "gc", id: "gc-1", label: "Sample GC" },
      basis: "estimate",
      currency: "USD",
      effectiveDate: "2026-12-01",
      visibility: { kind: "party_only" },
      rates: () => [{
        classification, measure: "qto.length", per: "ft", unitRate: { minor: 1500, currency: "USD" },
        provenance: { ownedBy: { party: "gc-1" }, source: "Sample rates", date: "2026-12-01" },
      }],
    };
    // The group alone cannot distinguish a literal PL|2210 from PL sized 2210.
    const row = { group: "code:firm:cost_codes:PL|2210", measure: "qto.length", delta: 40, unit: "ft" };
    const priced = cost.priceDelta(ctx, [
      { ...row, classification, label: "PL size 2210" },
      { ...row, label: "Legacy PL|2210" },
    ], book.id, book.party.id, { sources: [book] });
    ctx.report("Change order", { coverage: priced.coverage, total: priced.total, unpriced: priced.noRate });
  },
});
