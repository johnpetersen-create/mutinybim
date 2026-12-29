/**
 * Bids leveled within one bid package (#2284, Showcase G-971).
 *
 * Levels two HVAC bids with cost.compareBids, first against the whole phase
 * and then within the HVAC bid package alone (scope: one of the packages
 * cost.bidPackages returned). Against the whole phase, every other trade's
 * code reads as a gap in an HVAC bid, and the gap that matters is lost among
 * them. Within the package only its elements are priced and checked, so what
 * is left are the HVAC lines a bid really left out or priced only in part.
 *
 * The two bids are made-up price books held by this script: they are not
 * stored in the model, and nothing is written. The defaults use the Showcase's
 * Building B (the data center phase) and its CSI MasterFormat codes; bid B
 * has no rate for the cooling machines, so it prices the 23 64 26 line in part.
 *
 * Run it: npm run example -- bids-per-package --showcase
 */
import { cost, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  notes: { publicNote: "Levels two made-up HVAC bids within the HVAC bid package. Nothing is stored." },
  parameters: {
    system: { type: "text", label: "Code system", default: "firm:csi_2018", maxLength: 80 },
    phaseId: { type: "text", label: "Phase (blank: every phase after Existing)", default: "phase-2-data-center", maxLength: 80 },
    prefix: { type: "text", label: "HVAC code prefix", default: "23", maxLength: 40 },
  },
  run(ctx, { system, phaseId, prefix }) {
    const reader = "showcase-estimator";
    const party = { kind: "gc" as const, id: reader, label: "Showcase estimator" };
    const provenance = { ownedBy: { party: reader }, source: "made-up HVAC bids", date: "2026-12-01" };
    const usd = (dollars: number) => ({ minor: dollars * 100, currency: "USD" });
    const rate = (code: string, measure: string, per: string, dollars: number, classId?: string) => ({
      classification: { system, code }, measure, per, unitRate: usd(dollars), provenance, ...(classId !== undefined ? { classId } : {}),
    });
    const bid = (id: string, rates: ReturnType<typeof rate>[]) => ({
      id, party: { ...party, label: id }, basis: "bid" as const, currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" as const }, rates: () => rates,
    });
    // Made-up rates. Bid B prices the cooling pipe and leaves out the machines on the same code.
    const sources = [
      bid("hvac-a", [rate("23 64 26", "qto.length", "ft", 320), rate("23 64 26", "qto.count", "ea", 68_000, "mep.mechanical_equipment"), rate("23 74 00", "qto.count", "ea", 24_250)]),
      bid("hvac-b", [rate("23 64 26", "qto.length", "ft", 295), rate("23 74 00", "qto.count", "ea", 23_900)]),
    ];

    const hvac = { id: "BP-23", label: "HVAC", system, codes: [prefix] };
    let options: { phaseId?: string } = phaseId.trim() !== "" ? { phaseId: phaseId.trim() } : {};
    let split;
    try {
      split = cost.bidPackages(ctx, [hvac], options);
    } catch (err) {
      // A model without that phase (a new one) is leveled for the whole job instead, and the report says so.
      if (options.phaseId === undefined || !String(err).includes("no phase")) throw err;
      ctx.report("Phase", `This model has no phase ${options.phaseId}: the whole job is leveled instead.`);
      options = {};
      split = cost.bidPackages(ctx, [hvac], options);
    }
    const [pkg] = split.packages;
    if (!pkg) throw new Error("The HVAC package was not split.");

    const ids = sources.map((s) => s.id);
    const whole = cost.compareBids(ctx, ids, reader, { ...options, sources });
    const within = cost.compareBids(ctx, ids, reader, { ...options, sources, scope: pkg });
    const gap = (g: (typeof within.scopeGaps)[number]) => ({ code: `${g.system}:${g.code}${g.work ? " (demolition)" : ""}`, missingIn: g.missingInSources, partialIn: g.partialInSources ?? [] });
    ctx.report("Against the whole phase", { gaps: whole.scopeGaps.length, codes: whole.scopeGaps.map((g) => g.code) });
    ctx.report("Within the HVAC package", {
      package: within.scope ? { id: within.scope.packageId, label: within.scope.label, elements: within.scope.elementIds.length, unmatchedCodes: within.scope.unmatchedCodes } : null,
      lines: within.lines.map((l) => ({ code: l.code, measure: l.measure, quantity: Math.round(l.quantity * 10) / 10, per: l.per, low: l.lowestSourceId, missingIn: l.missingInSources })),
      gaps: within.scopeGaps.map(gap),
    });
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
    ctx.label(`HVAC bids within ${pkg.id}: ${plural(within.scopeGaps.length, "gap")} (${plural(whole.scopeGaps.length, "gap")} against the whole phase), ${plural(within.scope?.elementIds.length ?? 0, "element")} priced`);
  },
});
