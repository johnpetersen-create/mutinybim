// SPDX-License-Identifier: Apache-2.0
/**
 * A flat roof with no way up but a ladder, and more to bring than one person
 * carries at once.
 *
 * The ladder's type says that it leans: carry it to the wall, look up at the
 * edge and press E to stand it there, then walk into it to climb. The bag and
 * the motor go one in each hand by their handles, on a second trip. The bag's
 * type says where its handle is and that it is flat, so the fingers close on
 * its sides. The motor's says nothing, and its handle is found by its shape.
 *
 * It asks both questions without a walk too: does the ladder get someone up
 * there, and how many trips is it.
 *
 * Run it: `npm run example -- ladder-and-trips`. Then open the view "Get it on
 * the roof" and press W.
 */
import { building, defineScript, equipment, games, parts, units, type PartBuilder } from "@permitzip/bim-script";

const { mm, ft } = units;
const WIDE = 450;

/** Rails and rungs, drawn standing straight up. */
function ladder(feet: number): PartBuilder {
  const made = parts.part("Ladder", { type: `${feet} ft`, category: "generic" }), length = feet * 304.8;
  for (const [i, x] of [-1, 1].entries()) made.box({ length: mm(30), width: mm(75), height: ft(feet) }, { x: mm(x * (WIDE / 2 - 15)), id: `rail_${i}`, material: "#c9ccd1" });
  for (let z = 300, i = 0; z < length - 100; z += 305, i++) made.box({ length: mm(WIDE - 60), width: mm(35), height: mm(30) }, { base: mm(z), id: `rung_${i}`, material: "#c9ccd1" });
  return made.leans({ length: ft(feet) });
}

function box(name: string, [long, deep, high]: readonly [number, number, number], color: string): PartBuilder {
  const made = parts.part(name, { type: "To carry", category: "generic" });
  made.box({ length: mm(long), width: mm(deep), height: mm(high) }, { id: "body", material: color });
  return made;
}

/** A box with a handle over the middle of it. */
function withHandle(name: string, size: readonly [number, number, number], color: string): PartBuilder {
  const made = box(name, size, color), half = size[0] * 0.3, top = size[2];
  for (const [i, x] of [-half, half].entries()) made.box({ length: mm(20), width: mm(20), height: mm(70) }, { x: mm(x), base: mm(top), id: `post_${i}`, material: "#24272b" });
  return made.box({ length: mm(2 * half + 20), width: mm(34), height: mm(18) }, { base: mm(top + 70), id: "handle", material: "#24272b" });
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Made a roof to get a tool bag and a fan motor up to, two ladders and a game of doing it." },
  reads: { levels: true, kinds: ["slab"] },
  parameters: { roofFt: { type: "number", default: 12, min: 8, max: 20, label: "Roof height, ft" } },
  run(ctx, { roofFt }) {
    // The middle of the handle, the side the palm goes on, the way it runs, and its section: 34 mm wide and 18 mm deep.
    const bagType = withHandle("Tool bag", [450, 230, 260], "#8a5a2b").interaction({ id: "carry", name: "Handle", trigger: "carry", grip: { kind: "bar", at: [mm(0), mm(0), mm(339)], out: [0, 0, 1], along: [1, 0, 0], thickness: mm(34), depth: mm(18) } });
    const types = { "ladder-20": ladder(20), "ladder-10": ladder(10), bag: bagType, motor: withHandle("Fan motor", [330, 200, 250], "#2f5f8f"), compressor: box("Compressor", [360, 360, 480], "#24272b") };
    ctx.edit({ type: "save_part_types", types: Object.entries(types).map(([name, part]) => ({ typeId: `example.trips-${name}`, definition: part.build() })) });

    // North of the floors already here, so it never lands in a building.
    const north = Math.max(0, ...ctx.model.ofKind("slab").flatMap(({ outline }) => outline.map(({ y }) => y + 20_000)));
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(north + y) });
    const yard = building.level(ctx, { name: "Ladder yard", elevation: ft(0) }), roof = building.level(ctx, { name: "Ladder roof", elevation: ft(roofFt) });
    const shell = [at(0, 0), at(8000, 0), at(8000, 6000), at(0, 6000)] as const;
    building.floor(ctx, { level: yard, points: [at(-9000, -8000), at(10_000, -8000), at(10_000, 8000), at(-9000, 8000)], thickness: mm(100) });
    shell.forEach((from, i) => building.wall(ctx, { level: yard, from, to: shell[(i + 1) % shell.length] ?? from, thickness: mm(200), height: mm(roofFt * 304.8 - 200) }));
    building.floor(ctx, { level: roof, points: [...shell], thickness: mm(200) });

    // A ladder lies on its edge, and people take it by the middle.
    const lay = (feet: 10 | 20, x: number, y: number) =>
      ({ part: equipment.place(ctx, { level: yard, type: `example.trips-ladder-${feet}`, mark: `${feet} ft ladder`, at: at(x + feet * 152.4, y), mount: "on_side", height: mm(WIDE / 2) }), at: at(x, y), hands: 2, kg: feet * 0.9 });
    const set = (type: "bag" | "motor" | "compressor", mark: string, x: number, y: number) => equipment.place(ctx, { level: yard, type: `example.trips-${type}`, mark, at: at(x, y) });
    const long = lay(20, -4500, -3900), short = lay(10, -4500, -4700);
    const bag = { part: set("bag", "Tool bag", -5400, -5400), kg: 8 }, motor = { part: set("motor", "Fan motor", -4500, -5400), kg: 12 }, compressor = { part: set("compressor", "Compressor", -3600, -5400), hands: 2, kg: 45 };

    ctx.report("Ladders", ([["20 ft", long], ["10 ft", short]] as const).map(([ladder, { part }]) => { const { reaches, problems } = games.lean(ctx, { part, rise: ft(roofFt) }); return { ladder, reaches, problems: problems.map((p) => p.says) }; }));
    const carried = (thing: { readonly part: typeof bag.part; readonly hands?: number; readonly kg: number }) => ({ part: thing.part, kg: thing.kg, ...(thing.hands === undefined ? {} : { hands: thing.hands }) });
    const { trips, never } = games.trips(ctx, { things: [long, bag, motor, compressor].map(carried) });
    ctx.report("Trips", trips.map((trip) => [...trip]));
    ctx.report("Not alone", never.map((n) => n.says));

    games.save(ctx, {
      name: "Carry it up", intro: "The fan on the roof needs a new motor. Everything is by the truck, and there is no way up but a ladder.",
      level: yard, places: { truck: { ...at(-4500, -3200), radius: mm(3000) }, work: { ...at(4000, 3000), level: roof, radius: mm(1500) } },
      roles: [{ id: "mechanic", name: "Mechanic", start: "truck", many: 4 }],
      items: [long, short, bag, motor, compressor],
      // Two hands and 23 kg (50 lb), unless you say otherwise.
      carries: {},
      objectives: [
        { id: "bag", label: "Bring the tool bag up", role: "mechanic", points: 10, kind: "bring", part: bag.part, at: "work" },
        { id: "motor", label: "Bring the fan motor up", role: "mechanic", points: 10, kind: "bring", part: motor.part, at: "work" },
      ],
    });
    ctx.label("A ladder to stand up and climb, and two trips to the roof");
  },
});
