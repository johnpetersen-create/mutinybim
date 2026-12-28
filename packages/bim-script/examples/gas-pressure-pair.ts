/** Synthetic input validation only. Run with npm run example -- gas-pressure-pair. */
import { defineScript, plumbing } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["plumbing.size_gas"] },
  parameters: {},
  run(ctx) {
    const inlet = { value: 2, unit: "psi" } as const;
    for (const value of [1, 20, 40]) {
      const drop = { value, unit: "psi" } as const;
      const pair = plumbing.gasPressurePair(inlet, drop);
      // Exercise the calculation independently, including its own input refusal.
      const result = ctx.calc({ calc: "plumbing.size_gas", state: "VA", inputs: {
        gas: "natural", material: "sch40", basis: "equation", inlet, drop,
        segments: [{ id: "sample", parent: null, length_ft: 80, load_mbh: 150 }],
      } });
      ctx.report(value + " psi drop", { pair, sizing: result.ok ? "calculated" : "refused",
        reason: result.ok ? null : result.reason });
    }
  },
});
