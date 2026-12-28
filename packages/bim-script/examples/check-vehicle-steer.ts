// SPDX-License-Identifier: Apache-2.0
/** Declared rectangles, not objects or routes read from a model. */
import { units, checks, defineScript, type VehicleSteerInput } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Replay a declared vehicle turn beside two posts." },
  reads: {},
  parameters: {},
  async run(ctx) {
    const spin = {
      kind: "differential", start: { x: units.mm(0), y: units.mm(0), yaw: 0 }, body: [units.mm(-400), units.mm(400), units.mm(-100), units.mm(100)],
      wheelRadius: units.mm(300), track: units.mm(600), maxTurningDiameter: units.mm(900),
      program: [{ duration: Math.PI / 2, left: -1, right: 1 }], obstacles: [],
    } satisfies VehicleSteerInput;
    for (const obstacle of [
      { id: "remote-post", rect: [units.mm(900), units.mm(950), units.mm(900), units.mm(950)] },
      { id: "diagonal-post", rect: [units.mm(245), units.mm(255), units.mm(245), units.mm(255)] },
    ] as const) {
      const input = { ...spin, obstacles: [obstacle] };
      const { witness } = await checks.vehicleSteer(input);
      const { check } = await checks.vehicleSteer(input, { witness });
      ctx.report(obstacle.id, check.ok ? { verdict: check.verdict, turning: check.turning, clearRange: check.clearRange } : { rejected: check.reason });
    }
  },
});
