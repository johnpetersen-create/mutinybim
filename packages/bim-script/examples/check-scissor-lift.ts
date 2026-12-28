// SPDX-License-Identifier: Apache-2.0
/** A synthetic section on G-446. These checks do not measure the playable lift. */
import { checks, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Check the platform and ram of a declared scissor lift." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const rad = (degrees: number) => units.in_(units.of("angle", degrees, "deg"), "rad");
    // With a 400 mm minimum the ram fits at both endpoints but is too short near 45 degrees.
    for (const [label, minLength, beamX] of [
      ["200 mm minimum", 0.2, 0.8],
      ["400 mm minimum", 0.4, 0.8],
      ["Beam over deck", 0.2, 0.2],
    ] as const) {
      const input = {
        stages: 1, armLengthM: 1, baseHeightM: 0, deckOffsetM: 0, atM: 0, angleRad: [rad(20), rad(70)],
        ram: { baseM: [0.5, 0.5], alongM: 1, offM: 0, lengthM: [minLength, 1] },
        deck: [{ id: "deck", centerM: [0, 0], halfM: [0.5, 0.05] }],
        obstacles: [{ id: "beam", centerM: [beamX, 0.8], halfM: [0.1, 0.05] }],
      } as const;
      const { witness } = await checks.scissorLift(input);
      const { check } = await checks.scissorLift(input, { witness });
      ctx.report(label, check.status === "ok" ? check.verdict : check.reason);
    }
  },
});
