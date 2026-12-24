// SPDX-License-Identifier: Apache-2.0
/**
 * Change what using something does while people walk through the model.
 *
 * Two ordinary doors and a push button. The first door closes by itself, as
 * one with a closer does. The second can't be opened by hand: the button
 * opens it, and it calls itself "Office door".
 *
 * `use` lists what people can use, changes it on any door or part, and tries
 * it out without a viewer. Playing never edits the model.
 *
 * Run it: `npm run example -- walk-uses`.
 */
import { building, defineScript, equipment, parts, units, use } from "@permitzip/bim-script";

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed two doors people can use in a walk, and a button that opens one of them." },
  // Anything in the model may answer a signal, so use.play reads all of it.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const button = parts.part("Push button", { type: "Wall button", category: "generic" });
    button.instanceParam("press", { label: "Press depth", kind: "length", min: 0, max: 12, default: 0 });
    button.instanceParam("link", { label: "Works with", kind: "text", default: "" });
    button.box({ length: mm(120), width: mm(20), height: mm(120) }, { id: "plate" });
    button.box({ length: mm(60), width: mm(30), height: mm(60) }, { y: mm(-20), base: mm(30), id: "cap" });
    button.mechanism({
      bodies: [{ id: "cap", name: "Cap", features: ["cap"] }],
      joints: [{ kind: "prismatic", id: "travel", name: "Cap travel", parent: "ground", child: "cap", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" }, value: { param: "press" } }],
      closures: [],
    });
    button.interaction({ id: "press", name: "Door button", trigger: "use", signal: "link", seconds: 0.08, returnAfterSeconds: 0.1, states: [{ name: "Out", values: { press: 0 } }, { name: "In", action: "Press", values: { press: 12 } }] });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.door-button", definition: button.build() }] });

    const level = building.level(ctx, { name: "Two doors", elevation: mm(0) });
    building.floor(ctx, { level, points: [at(-500, -3000), at(6500, -3000), at(6500, 3000), at(-500, 3000)], thickness: mm(150) });
    const wall = building.wall(ctx, { level, from: at(0, 0), to: at(6000, 0), thickness: mm(150), height: mm(2700) });
    const hall = building.door(ctx, { wall, along: mm(1500), width: mm(914), height: mm(2134), mark: "D-1" });
    const office = building.door(ctx, { wall, along: mm(4500), width: mm(914), height: mm(2134), mark: "D-2" });
    const press = equipment.place(ctx, { level, type: "example.door-button", mark: "B-1", at: at(3600, -90), height: mm(1050), values: { link: "office door" } });

    use.set(ctx, hall, { returnAfterSeconds: 4 });
    use.set(ctx, office, { byHand: false, name: "Office door", hears: "office door", returnAfterSeconds: 6 });
    ctx.report("What people can use", use.list(ctx));

    const pressed = use.play(ctx, [{ element: press, wait: 2 }]);
    ctx.report("Two seconds after the button", pressed.events);
    if (!pressed.events.some((e) => e.element === office && e.state === "Open")) throw new Error("The button should open the office door.");
    const later = use.play(ctx, [{ element: press }, { element: hall, wait: 12 }]);
    ctx.report("Twelve seconds after both", later.changed);
    if (later.changed.length > 0) throw new Error("Both doors should have closed by themselves.");
    ctx.label("Place two doors and a button: press W in 3D, then E");
  },
});
