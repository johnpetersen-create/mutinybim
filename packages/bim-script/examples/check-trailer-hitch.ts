// SPDX-License-Identifier: Apache-2.0
/** The declared paths on G-477: how far a centered trailer folds at its hitch. The angle only, not what the trailer sweeps. */
import { checks, defineScript, type TrailerHitchInput } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Check how far a trailer folds at its hitch." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const forward: TrailerHitchInput = {
      trailerAxleDistanceM: 8, initialAngleRad: [0.1, 0.1], limitRad: 0.3,
      segments: [{ signedLengthM: 10, curvaturePerM: 0 }],
    };
    const cases: readonly (readonly [string, TrailerHitchInput])[] = [
      ["Pull forward", forward],
      ["Back up, then pull forward", { ...forward, segments: [{ signedLengthM: -12, curvaturePerM: 0 }, { signedLengthM: 12, curvaturePerM: 0 }] }],
      ["Start at the limit", { ...forward, initialAngleRad: [0.3, 0.3] }],
    ];
    for (const [name, input] of cases) {
      const { witness } = await checks.trailerHitch(input);
      const { check } = await checks.trailerHitch(input, { witness });
      ctx.report(name, check.status === "accepted" ? check.verdict : check.reason);
    }
  },
});
