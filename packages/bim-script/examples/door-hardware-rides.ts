// SPDX-License-Identifier: Apache-2.0
/**
 * Take a door's hardware along when it opens in a walk.
 *
 * Many models keep an overhead door's hardware as one part on the wall. The
 * hinges and struts are on the door and go up with it. The track angles and
 * the spring are on the building and stay. `PartBuilder.rides` says so for
 * the spring here; the rest is told from where each piece sits.
 *
 * The counterweight is on no door. `use.ride` ties this one to the door.
 *
 * Run it: `npm run example -- door-hardware-rides`.
 */
import { building, defineScript, equipment, parts, units, use } from "@permitzip/bim-script";

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const DOOR = { width: 2438, height: 2134, sections: 4 };

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed an overhead door whose hinges and struts go up with it in a walk, while its track angles and spring stay." },
  // Any part in the model may go along with the door, so use.riders reads all of it.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const kit = parts.part("Overhead door hardware", { type: "Hardware, 8 ft by 7 ft door", category: "generic", hosting: "wall_face" });
    const section = DOOR.height / DOOR.sections;
    // On a wall face, y runs from the wall into the room.
    for (const n of [1, 2, 3]) {
      kit.box({ length: mm(80), width: mm(14), height: mm(90) }, { y: mm(7), base: mm(n * section - 45), id: `hinge_${n}` });
      kit.box({ length: mm(DOOR.width - 120), width: mm(60), height: mm(55) }, { y: mm(30), base: mm(n * section + 380), id: `strut_${n}` });
    }
    for (const side of [-1, 1]) kit.box({ length: mm(60), width: mm(40), height: mm(2600) }, { x: mm(side * (DOOR.width / 2 + 60)), y: mm(20), base: mm(0), id: side < 0 ? "angle_left" : "angle_right" });
    kit.box({ length: mm(DOOR.width), width: mm(100), height: mm(100) }, { y: mm(110), base: mm(2480), id: "spring" });
    kit.param("opening_accessory", { label: "Opening accessory", value: true });
    kit.rides({ body: "spring", stays: true });

    const weight = parts.part("Counterweight", { type: "Counterweight", category: "generic" });
    weight.box({ length: mm(150), width: mm(150), height: mm(400) }, { id: "block" });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.overhead-hardware", definition: kit.build() }, { typeId: "example.counterweight", definition: weight.build() }] });

    const level = building.level(ctx, { name: "Garage", elevation: mm(0) });
    building.floor(ctx, { level, points: [at(-500, -3000), at(6500, -3000), at(6500, 4000), at(-500, 4000)], thickness: mm(150) });
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(6000, 0), thickness: mm(150), height: mm(3200) });
    const door = building.sectionalDoor(ctx, { wall, along: mm(3000), width: mm(DOOR.width), height: mm(DOOR.height), mark: "OH-1", trackRadiusIn: 12, liftType: "standard", sections: DOOR.sections });
    const hardware = equipment.place(ctx, { level, type: "example.overhead-hardware", mark: "OH-1H", onWall: { wall, along: mm(3000), side: 1 }, height: mm(0) });
    const block = equipment.place(ctx, { level, type: "example.counterweight", mark: "CW-1", at: at(5200, 400), height: mm(300) });

    const before = use.riders(ctx, door);
    ctx.report("Goes along with the door", before);
    if (!before.some((r) => r.element === hardware.id)) throw new Error("The hardware should go along with its door.");
    use.ride(ctx, block, { on: door, piece: "section_1" });
    const after = use.riders(ctx, door);
    ctx.report("With the counterweight", after);
    if (after.length !== 2) throw new Error("The counterweight should go along too.");
    ctx.label("Place an overhead door and its hardware: press W in 3D, then E");
  },
});
