// SPDX-License-Identifier: Apache-2.0
/** Proposed cord between two G-451 plan locations at the same height.
 * Recheck after moving either mark. Hardware ratings are separate inputs. */
import { checks, defineScript, type RoutedTensionFixture } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Compared a proposed cord with the span on G-451." },
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const parts = ctx.model.ofKind("part");
    function anchor(mark: string) {
      const matches = parts.filter(p => p.mark === mark);
      const p = matches.length === 1 ? matches[0]?.position : undefined;
      if (!p || typeof p !== "object" || !("x" in p && "y" in p) || typeof p.x !== "number" || typeof p.y !== "number") return null;
      return { frame: -1, point: [p.x / 1000, p.y / 1000, 0] as const };
    }
    const a = anchor("ARM-A"), b = anchor("PEG-A");
    if (!a || !b) {
      ctx.report("Check the anchors", "Use one ARM-A and one PEG-A in Showcase.");
      return;
    }
    const fixture = (capN: number): RoutedTensionFixture => ({
      graph: {
        drivers: [{ id: "Take up m", range: [0, 0.04] }], joints: [], seed: [], constraints: [],
        rows: [], bodies: [], pairs: [], excludeAdjacent: false, maxDepth: 6, maxLeaves: 64,
      },
      members: [{
        id: "Cord", route: { kind: "eyes", anchors: [a, b] }, mode: "taut",
        freeM: [0.6, 0.61], stiffnessNPerM: [100, 120], capN,
        takeUp: { baseM: 0, driver: 0, mPerUnit: 1 }, takeUpLimitsM: [-0.01, 0.05],
      }],
    });
    const { receipt, verdict } = await checks.routedTension(fixture(15));
    const replay = await checks.routedTension(fixture(15), { receipt });
    const changed = await checks.routedTension(fixture(8), { receipt });
    ctx.report("Proposed cord", { verdict, replay: replay.verdict, changedLimit: changed.verdict });
  },
});
