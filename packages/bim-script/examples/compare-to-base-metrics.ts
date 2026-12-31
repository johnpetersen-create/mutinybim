// SPDX-License-Identifier: Apache-2.0
/**
 * Compare saved design option branches against their shared saved base on
 * energy, quantities, first cost and EN 15978 A1–A3 embodied carbon (#2353 / #2262).
 *
 * Declare `reads.compareToBase` with `metrics: true` so the host reads each
 * branch through its own authorized reader, verifies direct lineage and saved
 * head, strips private notes, and passes sanitized snapshots to
 * `branches.compareToBaseMetrics`.
 *
 * - An option branched from another revision (`lineage`), saved again since
 *   (`saved_head`), or unread (`unavailable`) stays `not_comparable` and is
 *   never evaluated for energy, cost or carbon.
 * - Your price book (`cost.source`) and A1–A3 carbon factors (`carbon.source`)
 *   stay in memory in this script and are never stored in the model.
 * - Any metric that cannot run reports `notCompared` with the exact reason,
 *   never zero. Ranking is per metric with no blended score.
 * - Read-only: creates, merges and publishes nothing.
 *
 * Run it: `npm run example -- compare-to-base-metrics --showcase`
 */
import { branches, defineScript, type CostSourceDef, type DesignOptionCarbonSource } from "@permitzip/bim-script";

const DOUBLE_WINDOW = "showcase-window-sill-type";
const TRIPLE_WINDOW = "opt-window-triple";

/** Illustrative private price book — stays in memory only, never stored in the model. */
const priceBook: CostSourceDef = {
  id: "branch-options-estimate",
  party: { kind: "owner", id: "owner-1", label: "Owner" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () =>
    [
      [DOUBLE_WINDOW, 80_000],
      [TRIPLE_WINDOW, 120_000],
    ].map(([typeId, minor]) => ({
      typeId: String(typeId),
      unitRate: { minor: Number(minor), currency: "USD" },
      measure: "qto.count",
      per: "ea",
      provenance: { ownedBy: { party: "owner-1" }, source: "branch-options-estimate", date: "2026-12-01" },
    })),
};

/** Illustrative private EN 15978 A1–A3 embodied carbon factors — stays in memory only. */
const carbonFactors: DesignOptionCarbonSource = {
  id: "branch-options-epd",
  label: "Illustrative window A1–A3 EPD",
  effectiveDate: "2026-12-01",
  factors: [
    { id: "epd-double", typeId: DOUBLE_WINDOW, kgCo2ePerUnit: 180, per: "ea", measure: "qto.count", source: "Illustrative EPD" },
    { id: "epd-triple", typeId: TRIPLE_WINDOW, kgCo2ePerUnit: 240, per: "ea", measure: "qto.count", source: "Illustrative EPD" },
  ],
};

export default defineScript({
  kind: "layout",
  reads: {
    compareToBase: {
      base: { lineageId: "main", versionId: "design-base", revision: 14 },
      options: [
        { id: "west", saved: { lineageId: "west-layout", versionId: "west-review", revision: 20 } },
        { id: "east", saved: { lineageId: "east-layout", versionId: "east-review", revision: 22 } },
      ],
      elementIds: ["sp-103", "d-101", "w-l1-s-west", "sp-104"],
      interfaces: [
        { id: "route", label: "Receiving route", elementIds: ["sp-103", "d-101", "w-l1-s-west"] },
        { id: "studio", label: "East studio", elementIds: ["sp-104"] },
      ],
      metrics: true,
    },
  },
  parameters: {},
  run(ctx) {
    const result = branches.compareToBaseMetrics(ctx, {
      metrics: ["energy", "quantities", "cost", "carbon"],
      cost: { source: priceBook },
      carbon: { source: carbonFactors },
      options: [
        {
          id: "west",
          title: "West envelope upgrade",
          requirements: [{ id: "R-1", statement: "Keep the receiving route clear", reference: "Design brief, note 4" }],
          reviewRoles: [{ id: "arch", role: "Architecture reviewer", forInterfaceIds: ["route"] }],
        },
        {
          id: "east",
          title: "East studio layout",
          reviewRoles: [{ id: "mech", role: "Mechanical reviewer", forInterfaceIds: ["studio"] }],
        },
      ],
    });
    if (result.state !== "compared") {
      ctx.report("Option branch metrics not compared", {
        reason: result.reason,
        ...(result.problem ? { problem: result.problem } : {}),
      });
      return;
    }
    const usd = (minor: number) => `$${(minor / 100).toLocaleString("en-US")}`;
    ctx.report("Option branches: energy, cost and embodied carbon", {
      base: result.base,
      metrics: result.metrics,
      baseline: {
        euiKbtuFt2: result.baseline.energy ? Number(result.baseline.energy.siteEuiKbtuPerFt2Yr.toFixed(2)) : "not compared",
        firstCost: result.baseline.cost ? usd(result.baseline.cost.totalMinor) : "not compared",
        notCompared: result.baseline.notCompared.map((n) => `${n.metric}: ${n.reason}`),
      },
      options: result.options.map((o) =>
        o.state === "compared"
          ? {
              id: o.id,
              title: o.title,
              added: o.added,
              removed: o.removed,
              changed: o.changed,
              touches: o.interfaces.filter((g) => g.state !== "unchanged").map((g) => `${g.label}: ${g.state}`),
              euiKbtuFt2: o.energy ? Number(o.energy.siteEuiKbtuPerFt2Yr.toFixed(2)) : "not compared",
              costDelta: o.cost ? usd(o.cost.deltaMinor) : "not compared",
              carbonDeltaKgCo2e: o.carbon ? o.carbon.deltaKgCo2e : "not compared",
              notCompared: o.notCompared.map((n) => `${n.metric}: ${n.reason}`),
            }
          : { id: o.id, title: o.title, notCompared: o.reason },
      ),
      rankedBy: result.rankedBy,
      warnings: result.warnings,
    });
  },
});
