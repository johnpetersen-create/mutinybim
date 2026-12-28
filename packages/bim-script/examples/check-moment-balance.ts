// SPDX-License-Identifier: Apache-2.0
/** Static moment at a hinged deck. The lip is held at a declared relative angle. */
import { checks, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Compare opening moment margins for a hinged deck with a spring." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const angle = units.in_(units.of("angle", 60, "deg"), "rad");
    for (const limitNm of [5, 6]) {
      // Isolate the spring by declaring no external load. Its stiffness is 100 N·m per radian.
      const input = {
        deckAngleRad: [angle, angle], lipAngleRad: [0, 0], lipDirection: "up",
        deckLengthM: 1, deckComM: 0.5, lipComM: 0.2, payloadOffsetM: 0.75,
        deckWeightN: [0, 0], lipWeightN: [0, 0], payloadN: [0, 0],
        preloadNm: [110, 110], stiffnessNmPerRad: [100, 100], resistanceNm: [0, 0], limitNm, maxDepth: 5,
      } as const;
      const { witness } = await checks.momentBalance(input);
      const { check } = await checks.momentBalance(input, { witness });
      ctx.report("Margin of " + limitNm + " N.m", check.status === "ok" ? check.verdict : check.reason);
    }
  },
});
