// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import { compareRacewayCosts } from "@permitzip/bim-pack-electrical";

// E-104. Rates and loads are fictional. HP-1 supplies a length only.
export function showcaseRacewayCost(model: ModelState): string {
  const ids = ["A", "B", "C", "D"];
  const group = (names: string[], size: string, metric: number) => ({
    segmentIds: ["hp1-raceway-s1"], metric, circuits: names.map(id => ({ id, size })),
  });
  const study = compareRacewayCosts(model, {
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
  return "refused" in study || !study.winner
    ? "Check inputs for the raceway-cost example."
    : `Branch example at seed • ${study.winner} wins with sample rates. Run raceway-cost.`;
}
