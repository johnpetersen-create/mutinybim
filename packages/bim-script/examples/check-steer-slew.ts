// SPDX-License-Identifier: Apache-2.0
/** The declared outlines on G-474: a loader that folds at its hinge with its front axle still. No actual vehicle or site is measured. */
import { checks, defineScript, type SteerSlewInput } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Check a loader that steers where it stands." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const loader: SteerSlewInput = {
      axleSpanMm: 500, frontBody: [0, 1600, -50, 50], rearBody: [-850, 0, -50, 50],
      hingeLimitRad: 0.61, legs: [{ toRad: Math.PI / 6, durationS: 2 }, { toRad: 0, durationS: 2 }], obstacles: [],
    };
    const cases: readonly (readonly [string, SteerSlewInput])[] = [
      ["Open yard", loader],
      ["Post in the turn", { ...loader, obstacles: [{ id: "post", rect: [954.316, 974.316, 254.754, 274.754] }] }],
      // The block's side lies exactly on the body's side.
      ["Block against the side", { ...loader, legs: [{ toRad: 0, durationS: 2 }], obstacles: [{ id: "block", rect: [980, 1010, 50, 70] }] }],
      // 1.25 mm clear at the closest corner.
      ["Plate past the bumper", {
        axleSpanMm: 500, frontBody: [0, 1000, -50, 50], rearBody: [-500, 0, -10, 10],
        hingeLimitRad: 0.2, legs: [{ toRad: 0.1, durationS: 1 }], obstacles: [{ id: "plate", rect: [503.12695378575745, 504, -100, 100] }],
      }],
    ];
    for (const [name, input] of cases) {
      const { witness } = await checks.steerSlew(input);
      const { check } = await checks.steerSlew(input, { witness });
      ctx.report(name, check.ok ? check.verdict : check.reason);
    }
  },
});
