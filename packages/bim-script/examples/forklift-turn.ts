// SPDX-License-Identifier: Apache-2.0
/**
 * Will a forklift's tail hit the rack when it turns into the next aisle?
 *
 * A forklift steers with its rear wheels, so its tail swings away from the turn.
 * Measure the truck from the middle of its front axle, which doesn't steer: x is
 * ahead (the forks), y is left. Turning left, the counterweight swings right.
 *
 * The same left turn is checked twice, from two lines through the aisle. The
 * truck's sizes are made up but close to a 2.5 tonne truck's.
 *
 * Run it: `npm run example -- forklift-turn`.
 */
import { building, checks, defineScript, equipment, parts, units, type VehicleCheckSpec } from "@permitzip/bim-script";

const mm = units.mm;
const span = (from: number, to: number) => [mm(from), mm(to)] as const;

const truck: VehicleCheckSpec["vehicle"] = {
  wheelbase: mm(1650),
  maxSteerDeg: 75,
  pieces: [
    // Pieces start above the floor: touching counts as contact.
    { id: "forks", x: span(450, 1520), y: span(-300, 300), z: span(10, 50) },
    { id: "mast", x: span(230, 450), y: span(-500, 500), z: span(100, 2100) },
    { id: "chassis", x: span(-1900, 230), y: span(-560, 560), z: span(100, 960) },
    { id: "counterweight", x: span(-2100, -1450), y: span(-570, 570), z: span(200, 1050) },
    { id: "overhead guard", x: span(-1520, 180), y: span(-540, 540), z: span(960, 2150) },
  ],
};

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Checked a forklift's left turn beside a pallet rack, from two lines through the aisle." },
  // A check that hasn't read everything can't say what is in the way.
  reads: { all: true },
  parameters: {},
  async run(ctx) {
    const rack = parts.part("Rack bay", { type: "2700 x 1000", category: "generic" });
    rack.box({ length: mm(2700), width: mm(1000), height: mm(4200) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.rack-bay", definition: rack.build() }] });
    const level = building.level(ctx, { name: "Warehouse", elevation: mm(0) });
    // The rack's face is 1,000 mm to the right of the first line.
    const { id: rackId } = equipment.place(ctx, { level, type: "example.rack-bay", mark: "Rack R-1", at: { x: mm(2000), y: mm(-1500) } });

    for (const [line, y] of [["near the rack", 0], ["400 mm farther from it", 400]] as const) {
      const answer = await checks.move(ctx, {
        kind: "vehicle", vehicle: truck, levelId: level,
        start: { x: mm(1000), y: mm(y), headingDeg: 0 },
        segments: [
          { kind: "straight", length: mm(1500) },
          { kind: "arc", radius: mm(1800), side: "left", deg: 90 },
          { kind: "straight", length: mm(1000) },
        ],
      });
      const hit = answer.contacts[0];
      ctx.report(`Left turn, ${line}`, {
        // Until the host can say which linked models are attached, a drive that hits nothing reads "not-proven".
        state: answer.state,
        hits: hit ? `The ${hit.piece} meets ${hit.obstacleId === rackId ? "Rack R-1" : hit.obstacleId}.` : "Nothing found in the way.",
        provenApartBeforeMm: hit?.clearBeforeMm ?? null, surelyTouchingByMm: hit?.touchesByMm ?? null,
        notSettled: answer.unresolved, assumes: answer.assumes,
      });
    }
    ctx.label("Check a forklift's turn beside a rack");
  },
});
