// SPDX-License-Identifier: Apache-2.0
/**
 * Stand equipment on a curb over a slab or a roof, and change it afterwards.
 *
 * The script pours a floor slab and places two heaters on it. DEMO-WH-1 stands on the slab. DEMO-WH-2 stands on an
 * 18 in. stand: `onSlab` names the slab and `curb` the height between the slab top and the base of the unit.
 * The base is seated at the slab top plus the curb, and the stand is drawn under the unit's footprint and
 * stored on the part (`curbMm`), so it survives save and reopen and is read by the placement checks. Then
 * `equipment.setHost` lowers DEMO-WH-2's stand to 12 in. and takes DEMO-WH-1's host off the slab.
 *
 * This states how high a unit stands. It does not say what holds it up: the stand's strength, the anchorage,
 * any pan under the unit, and the clearances around it are the engineer's, and the 18 in. and 12 in. here are
 * figures for the example, not a requirement.
 *
 * A roof takes equipment the same way: give its id to `onSlab`. DEMO-RTU-1 stands on a 14 in. curb over a flat roof.
 * DEMO-RTU-2 stands on the same curb over a roof that rises 1 in 4: its base is the height of the slope at the unit's
 * origin plus the curb. The curb is drawn level, so where it meets the slope is a detail to draw.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server ("run this script"), or
 * `npm run example -- equipment-curb`.
 */
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

// Keep this example clear of the Showcase building.
const at = (x: number, y: number) => ({ x: units.ft(1000 + x), y: units.ft(900 + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Compare slab hosting and an adjustable water heater stand on a sample floor, and rooftop units on a flat and a pitched roof, away from the building." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const slab = building.floor(ctx, { level, points: [at(-5, -5), at(30, -5), at(30, 20), at(-5, 20)], thickness: units.in(6) });

    // Two roofs 12 ft up beside the slab: one flat, one pitched.
    const roof = (x: number, slopeRise?: number) => building.roof(ctx, {
      level, points: [at(x, 0), at(x + 20, 0), at(x + 20, 20), at(x, 20)], thickness: units.in(10), baseOffset: units.ft(12),
      ...(slopeRise === undefined ? { form: "flat" } : { form: "shed", slopeRise, slopeDirectionDeg: 90 }),
    });
    const unit = (x: number, onSlab: string, mark: string) => equipment.place(ctx, { level, type: "builtin:rtu-5-ton@1", at: at(x + 10, 10), onSlab, curb: units.in(14), mark });
    const flat = unit(40, roof(40), "DEMO-RTU-1");
    const pitched = unit(70, roof(70, 0.25), "DEMO-RTU-2");
    // Flat: 12 ft + 10 in. + 14 in. = 14 ft. Pitched: 10 ft up a 1 in 4 slope is 2.5 ft more.
    for (const [mark, placed] of [["DEMO-RTU-1", flat], ["DEMO-RTU-2", pitched]] as const) {
      ctx.report(`${mark} base above the level, ft`, units.in_(parts.placement(ctx, placed.id).base, "ft"));
    }

    const wh1 = equipment.place(ctx, { level, type: "builtin:plumbing-water-heater-electric-tank@1", at: at(5, 8), onSlab: slab, mark: "DEMO-WH-1" });
    const wh2 = equipment.place(ctx, { level, type: "builtin:plumbing-water-heater-electric-tank@1", at: at(15, 8), onSlab: slab, curb: units.in(18), mark: "DEMO-WH-2" });

    // Change the stand afterwards, and take a unit off the slab.
    equipment.setHost(ctx, { parts: wh2, onSlab: slab, curb: units.in(12) });
    equipment.setHost(ctx, { parts: wh1, onSlab: null });
    ctx.label("DEMO-WH-2 stands on a 12 in. stand over the slab; DEMO-WH-1 is no longer hosted; DEMO-RTU-1 and DEMO-RTU-2 stand on curbs over their roofs.");
  },
});
