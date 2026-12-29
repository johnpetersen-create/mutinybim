// SPDX-License-Identifier: Apache-2.0
/** Use the E-104 HP-1 span only as a length template for new, ordinary two-wire branches. */
import { defineScript, electrical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["run_segment", "determination"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find("hp1-raceway-s1")) {
      ctx.report("Missing length template", "Run this example on Showcase or point each group at measured conduit segments in a model with recorded NEC.");
      return;
    }
    const ids = ["A", "B", "C", "D"];
    const group = (names: string[], size: string, metric: number) => ({
      segmentIds: ["hp1-raceway-s1"], metric, circuits: names.map(id => ({ id, size })),
    });
    const study = electrical.compareRacewayCosts(ctx, {
      currency: "USD", rateSource: "Synthetic example in cents, no market prices", wastePct: 10,
      ambientC: 40, terminalC: 60, maxDropPct: 3,
      circuits: ids.map(id => ({ id, loadA: 12, breakerA: 20, volts: 120, powerFactor: 1 })),
      wire: [
        { size: "12", materialMinorPerM: 100, laborMinorPerM: 50 },
        { size: "10", materialMinorPerM: 200, laborMinorPerM: 60 },
      ],
      emt: [
        { metric: 16, materialMinorPerM: 200, laborMinorPerM: 100 },
        { metric: 27, materialMinorPerM: 400, laborMinorPerM: 150 },
      ],
      alternatives: [
        { id: "bundled", hardwareMinor: 400, laborMinor: 500, groups: [group(ids, "12", 27)] },
        { id: "upsized", hardwareMinor: 400, laborMinor: 500, groups: [group(ids, "10", 27)] },
        { id: "split", hardwareMinor: 600, laborMinor: 900,
          groups: [group(ids.slice(0, 2), "12", 16), group(ids.slice(2), "12", 16)] },
      ],
    });
    ctx.report("Installed cost screen", { winner: study.winner, edition: study.edition, basis: study.basis });
    ctx.report("Alternatives", study.alternatives.map(a => ({ id: a.id, issues: a.issues, total: a.total, groups: a.groups })));
  },
});
