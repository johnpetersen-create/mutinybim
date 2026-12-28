// SPDX-License-Identifier: Apache-2.0
/** On G-454, compare two proposed spring-return mechanisms for a lever. Reports the difference between a closed slot and one too short to hold its pin. Changes nothing. These are declared inputs only. */
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Check a spring return and its crank pin." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const input = {
      range: [0, 1] as const, radiusMm: 40, pinRadiusMm: 5, slotHalfLengthMm: 50, slotHalfWidthMm: 6,
      strokeMm: [-1, 41] as const, preloadN: 12, rateNPerMm: 0.2, maxReturnTorqueNm: 0.7, maxDepth: 8,
    };
    for (const slotHalfLengthMm of [50, 42]) {
      const slot = { ...input, slotHalfLengthMm };
      const { witness } = await checks.heldTrack(slot);
      const { check } = await checks.heldTrack(slot, { witness });
      ctx.report("Slot half-length " + slotHalfLengthMm + " mm", check.ok ? check.verdict : check.reason);
    }
  },
});
