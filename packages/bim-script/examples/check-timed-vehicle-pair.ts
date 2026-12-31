// SPDX-License-Identifier: Apache-2.0
/** Delayed and simultaneous straight crossings of two declared vehicles.
 * Reads only the two saved starts; changes nothing. The shapes and clock are declared. */
import { checks, defineScript, units, type TimedVehicleSpec } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Two machines crossing on a shared clock." },
  reads: { kinds: ["part"] },
  parameters: {},
  async run(ctx) {
    const { mm, m } = units;
    const saved = ctx.model.ofKind("part");
    const find = (mark: string, typeId: string) => {
      const matches = saved.filter(p => p.mark === mark && p.typeId === typeId);
      return matches.length === 1 ? matches[0] : undefined;
    };
    const left = find("CLOCK-A", "showcase-clock-a-type"), right = find("CLOCK-B", "showcase-clock-b-type");
    if (!left || !right || left.levelId !== right.levelId) {
      ctx.report("Open G-471", "Use the two named start boxes on Showcase sheet G-471, on one level.");
      return;
    }
    // The boxes and schedules are declared (not a complete model-body read).
    const spec = (p: NonNullable<typeof left>, startS = 0): TimedVehicleSpec | null => {
      const pos = p.position, heading = p.rotationDeg, offset = p.offsetMm, id = p.mark;
      if (typeof id !== "string" || !pos || typeof pos !== "object" || !("x" in pos && "y" in pos) ||
          typeof pos.x !== "number" || typeof pos.y !== "number" || typeof heading !== "number" || typeof offset !== "number") return null;
      return { id, pieces: [{ id, x: [m(-1), m(1)], y: [mm(-500), mm(500)], z: [mm(offset), mm(offset + 1000)] }],
        start: { x: mm(pos.x), y: mm(pos.y), headingDeg: heading }, startS,
        legs: [{ kind: "straight", length: m(10), speed: units.of("velocity", 1, "m/s") }] };
    };
    const a = spec(left), b = spec(right), delayed = spec(right, 5);
    if (!a || !b || !delayed) { ctx.report("Check saved starts", "The declared axle poses are unavailable."); return; }
    const report = async (label: string, first: TimedVehicleSpec, second: TimedVehicleSpec) => {
      const input = [first, second] as const;
      const { witness } = await checks.timedVehiclePair(input);
      const { check } = await checks.timedVehiclePair(input, { witness });
      ctx.report(label, check.ok ? check.answer : check.reason);
    };
    await report("B starts at 5 s", a, delayed);
    await report("B starts at 0 s", a, b);

    // Use the saved paths again, replacing only the declared height bands above the level.
    // Keep the two units distinct all the way into the checker.
    const band = (vehicle: TimedVehicleSpec, z: TimedVehicleSpec["pieces"][number]["z"]): TimedVehicleSpec =>
      ({ ...vehicle, pieces: vehicle.pieces.map(piece => ({ ...piece, z })) });
    const low = band(a, [mm(0), units.in(3)]);
    for (const bottom of [76.2, 76.201]) {
      await report("A top 3 in / B underside " + bottom + " mm", low, band(b, [mm(bottom), mm(1000)]));
    }
  },
});
