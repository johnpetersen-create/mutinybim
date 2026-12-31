/**
 * Bid package award & change-order ledger with scope-drift check (#2284, step 3).
 *
 * Tracks an awarded HVAC package's baseline quantities, an approved change
 * order, a proposed (pending) change order, and a rejected change order using
 * `cost.bidPackageLedger`. Compares revised contract quantities (`baseline +
 * approved COs`) against the live model to surface unaccounted scope drift,
 * and evaluates optional private in-memory pricing without storing any money
 * in the model.
 *
 * Run it: npm run example -- bid-package-ledger --showcase
 */
import { cost, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  notes: { publicNote: "Evaluates a bid package award and change-order ledger with in-memory private pricing. Writes nothing to the model." },
  parameters: {
    system: { type: "text", label: "Code system", default: "firm:csi_2018", maxLength: 80 },
    phaseId: { type: "text", label: "Phase (blank: every phase after Existing)", default: "phase-2-data-center", maxLength: 80 },
    prefix: { type: "text", label: "Package code prefix", default: "23", maxLength: 40 },
  },
  run(ctx, { system, phaseId, prefix }) {
    const reader = "showcase-estimator";
    const provenance = { ownedBy: { party: reader }, source: "in-memory award rate book", date: "2026-12-01" };
    const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
    const rate = (code: string, measure: string, per: string, dollars: number) => ({
      classification: { system, code },
      measure,
      per,
      unitRate: usd(dollars),
      provenance,
    });
    const privateBook = {
      id: "bp23-contract-rates",
      party: { kind: "gc" as const, id: reader, label: "Showcase estimator" },
      basis: "contract" as const,
      currency: "USD",
      effectiveDate: "2026-12-01",
      visibility: { kind: "party_only" as const },
      rates: () => [
        rate("23 64 26", "qto.length", "ft", 320),
        rate("23 74 00", "qto.count", "ea", 24_250),
      ],
    };

    const hvac = { id: "BP-23", label: "HVAC", system, codes: [prefix] };
    let baseOptions: { phaseId?: string } = phaseId.trim() !== "" ? { phaseId: phaseId.trim() } : {};
    let split;
    try {
      split = cost.bidPackages(ctx, [hvac], baseOptions);
    } catch (err) {
      if (baseOptions.phaseId === undefined || !String(err).includes("no phase")) throw err;
      ctx.report("Phase", `This model has no phase ${baseOptions.phaseId}: the whole job is evaluated instead.`);
      baseOptions = {};
      split = cost.bidPackages(ctx, [hvac], baseOptions);
    }
    const pkg = split.packages[0]!;

    const ledger = cost.bidPackageLedger(
      ctx,
      [
        {
          package: pkg,
          status: "awarded",
          awardedTo: "Northstar Mechanical Co.",
          awardDate: "2026-11-15",
          changeOrders: [
            {
              id: "co-001",
              number: "CO-001",
              title: "Extend chilled-water loop to Row C",
              status: "approved",
              date: "2026-12-02",
              reason: "Owner added cooling rack capacity in data hall.",
              lines: [{ code: "23 64 26", measure: "qto.length", deltaQuantity: 40, unit: "ft" }],
            },
            {
              id: "co-002",
              number: "CO-002",
              title: "Add standby CRAH unit",
              status: "proposed",
              date: "2026-12-10",
              reason: "Pending redundancy review for N+1 backup unit.",
              lines: [{ code: "23 74 00", measure: "qto.count", deltaQuantity: 1, unit: "ea" }],
            },
            {
              id: "co-003",
              number: "CO-003",
              title: "Alternate piping routing (withdrawn)",
              status: "rejected",
              date: "2026-12-12",
              reason: "Superseded by direct ceiling-rack run.",
              lines: [{ code: "23 64 26", measure: "qto.length", deltaQuantity: 75, unit: "ft" }],
            },
          ],
        },
      ],
      {
        ...baseOptions,
        pricing: {
          sourceId: privateBook.id,
          reader,
          sources: [privateBook],
        },
      },
    );

    const entry = ledger.packages[0]!;
    ctx.report("Award & Change Orders", {
      package: `${entry.package.id} ${entry.package.label}`,
      status: entry.status,
      awardedTo: entry.awardedTo,
      awardDate: entry.awardDate,
      approvedCOs: entry.approvedChangeOrders.map((c) => c.number),
      pendingCOs: entry.pendingChangeOrders.map((c) => c.number),
      rejectedCOs: entry.rejectedChangeOrders.map((c) => c.number),
      scopeDriftLines: entry.unaccountedModelDelta.length,
    });
    ctx.report("Private In-Memory Valuation", {
      currency: entry.pricing?.currency,
      baselineMinor: entry.pricing?.baseline?.total?.minor ?? null,
      approvedChangeOrdersMinor: entry.pricing?.approvedChangeOrders?.total?.minor ?? null,
      revisedContractMinor: entry.pricing?.revisedContract?.total?.minor ?? null,
      pendingExposureMinor: entry.pricing?.pendingChangeOrders?.total?.minor ?? null,
      unpricedBaselineLines: entry.pricing?.baseline?.unpricedLines.map((u) => u.label) ?? [],
    });
    ctx.label(
      `${entry.package.id} (${entry.status}): ${entry.approvedChangeOrders.length} approved CO, ` +
      `${entry.pendingChangeOrders.length} pending CO, ${entry.rejectedChangeOrders.length} rejected CO, ` +
      `${entry.unaccountedModelDelta.length} drift line(s)`,
    );
  },
});
