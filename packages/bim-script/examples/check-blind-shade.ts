// SPDX-License-Identifier: Apache-2.0
/** Declared blind section: fit, height shortfall and outer-envelope overlap. No model edits. */
import { checks, defineScript, units, type FlexPaveInput } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Compare a proposed blind with a lower height limit and a projected obstacle." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const mm = units.mm;
    const blind: FlexPaveInput = { kind: "blind", driver: [[0, 8], [0, 1]], obstacles: [[[mm(100), mm(120)], [mm(0), mm(200)]]],
      folds: 8, layer: mm(4), foldReach: mm(22), deployed: mm(200), halfDepth: mm(16), allowance: mm(1), heightLimit: mm(52), maxDepth: 4 };
    const shade: FlexPaveInput = { kind: "shade", driver: [[mm(15), mm(22)], [mm(120), mm(130)]], obstacles: [[[mm(50), mm(70)], [mm(0), mm(200)]]],
      folds: 1, layer: mm(0), foldReach: mm(0), deployed: mm(0), halfDepth: mm(12), allowance: mm(2), heightLimit: mm(130), maxDepth: 4 };
    const cases: readonly [string, FlexPaveInput][] = [
      ["Space meets", blind], ["40 mm interior", { ...blind, heightLimit: mm(40) }],
      ["40 mm end only", { ...blind, driver: [[8,8],[0,1]], heightLimit: mm(40) }],
      ["Outer envelope only", { ...blind, obstacles: [[[mm(0), mm(3)], [mm(0), mm(3)]]] }], ["Pleated shade meets", shade],
      ["Crossed rails", { ...shade, driver: [[mm(15),mm(22)],[mm(5),mm(10)]] }],
    ];
    for (const [label, input] of cases) {
      const { witness } = await checks.blindShade(input);
      const { check } = await checks.blindShade(input, { witness });
      ctx.report(label, check.ok ? { verdict: check.verdict, stop: check.stop } : { rejected: check.reason });
    }
  },
});
