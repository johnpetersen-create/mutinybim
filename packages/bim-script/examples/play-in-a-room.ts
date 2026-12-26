// SPDX-License-Identifier: Apache-2.0
/**
 * Make a room something people can play with, in one script.
 *
 * Somebody walking in a bare room asks: "Put a door here, a little caretaker who walks through it, and a chest that
 * opens when anyone comes close. And show it on the sheet." This is the whole answer: a door, a character with a look
 * of its own, a part that reacts, and the plan and sheet that say so.
 *
 * The room is made here so the script runs in an empty model. In a real one, read the level and the wall instead.
 *
 * Run it: `npm run example -- play-in-a-room`. In the editor, open Caretaker's round, press W and walk to the chest.
 */
import { building, defineScript, documents, equipment, games, parts, units, type PartBuilder } from "@permitzip/bim-script";

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

/** A character is a part with an avatar: anything you can shape, with a value that moves it. This one bobs as it goes. */
function caretaker(): PartBuilder {
  const one = parts.part("Caretaker", { type: "Round, in overalls", category: "generic" });
  one.instanceParam("bob", { label: "Bob", kind: "length", min: 0, max: 80, default: 0 });
  one.cylinder({ diameter: mm(420), height: mm(700) }, { base: mm(120), id: "overalls", material: one.material({ id: "overalls", color: "#2f6fb5" }) });
  one.cylinder({ diameter: mm(300), height: mm(280) }, { base: mm(850), id: "head", material: one.material({ id: "face", color: "#f0c9a4" }) });
  one.cylinder({ diameter: mm(340), height: mm(60) }, { base: mm(1130), id: "cap", material: one.material({ id: "cap", color: "#d9482b" }) });
  one.mechanism({
    bodies: [{ id: "body", name: "Body", features: ["overalls", "head", "cap"] }],
    joints: [{ kind: "prismatic", id: "up", name: "Bob", parent: "ground", child: "body", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "bob" } }],
    closures: [],
  });
  return one.avatar({
    eyeHeight: mm(1000),
    motions: [
      { when: "still", seconds: 3, poses: [{ values: { bob: 0 } }, { values: { bob: 15 } }] },
      { when: "walk", stride: mm(700), poses: [{ values: { bob: 0 } }, { values: { bob: 70 } }] },
    ],
  });
}

/** A chest with a lid. People open it by hand, and a rule can open it too. */
function chest(): PartBuilder {
  const box = parts.part("Toy chest", { type: "900 wide", category: "generic" });
  box.instanceParam("lid", { label: "Lid angle", kind: "angle", min: 0, max: 100, default: 0 });
  box.box({ length: mm(900), width: mm(500), height: mm(450) }, { id: "case" });
  box.box({ length: mm(900), width: mm(500), height: mm(60) }, { base: mm(450), id: "lid" });
  box.mechanism({
    bodies: [{ id: "lid", name: "Lid", features: ["lid"] }],
    joints: [{ kind: "revolute", id: "hinge", name: "Lid hinge", parent: "ground", child: "lid", axis: { at: { x: 0, y: 250, z: 450 }, along: "x" }, value: { formula: "-lid" } }],
    closures: [],
  });
  box.interaction({ id: "lid", name: "Toy chest", trigger: "use", body: "lid", seconds: 0.6, states: [{ name: "Shut", action: "Shut", values: { lid: 0 } }, { name: "Open", action: "Open", values: { lid: 100 } }] });
  return box;
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Added a door, a caretaker who walks a round through it, and a toy chest that opens when someone comes close. The plan and its sheet show the door and the chest." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    // The bare room, cut in two by a wall.
    const level = building.level(ctx, { name: "Playroom", elevation: mm(0) });
    building.floor(ctx, { level, points: [at(0, 0), at(8000, 0), at(8000, 6000), at(0, 6000)], thickness: mm(150) });
    const wall = (from: ReturnType<typeof at>, to: ReturnType<typeof at>) => building.wall(ctx, { level, from, to, thickness: mm(150), height: mm(2700) });
    wall(at(0, 0), at(8000, 0)); wall(at(8000, 0), at(8000, 6000)); wall(at(8000, 6000), at(0, 6000)); wall(at(0, 6000), at(0, 0));
    const middle = wall(at(4000, 0), at(4000, 6000));

    // The door. It can be opened by hand like any other, and stands open for whoever walks up to it.
    const door = building.door(ctx, { wall: middle, along: mm(3000), width: mm(914), height: mm(2134), mark: "P-1" });

    ctx.edit({ type: "save_part_types", types: [
      { typeId: "example.caretaker", definition: caretaker().build() },
      { typeId: "example.toy-chest", definition: chest().build() },
    ] });
    const toys = equipment.place(ctx, { level, type: "example.toy-chest", mark: "Toy chest", at: at(6800, 5300) });

    // What everyone does is data on a 3D view: nobody has to win anything, and no script runs while they play.
    const round = games.save(ctx, {
      name: "Caretaker's round",
      intro: "Follow the caretaker, or go and see what is in the chest.",
      level,
      parts: { door, toys },
      places: { desk: at(1000, 3000), window: at(6800, 1200), stop: at(6800, 4300), byChest: { part: "toys", ...at(0, 0), radius: mm(1200) }, doorway: { ...at(4000, 3000), radius: mm(1300) } },
      roles: [
        { id: "you", name: "Visitor", start: at(1200, 1200), many: 8 },
        { id: "caretaker", name: "Caretaker", start: "desk", npc: true, avatar: "example.caretaker", does: [
          { kind: "patrol", places: ["window", "stop"] }, { kind: "say", text: "All in order" }, { kind: "wait", seconds: 4 }, { kind: "patrol", places: ["desk"] },
        ] },
      ],
      // One person leaving must not shut the lid on someone still there. Count the caretaker too.
      counters: [{ id: "nearby" }],
      rules: [
        { id: "door-opens", when: { kind: "enter", place: "doorway" }, do: { kind: "set", part: "door", interaction: "door", state: "Open" } },
        { id: "chest-opens", when: { kind: "enter", place: "byChest" }, do: [{ kind: "count", counter: "nearby", by: 1 }, { kind: "set", part: "toys", interaction: "lid", state: "Open" }, { kind: "sound", sound: "chime", place: "byChest" }] },
        { id: "step-away", when: { kind: "leave", place: "byChest" }, do: { kind: "count", counter: "nearby", by: -1 } },
        { id: "chest-shuts", when: { kind: "counter", counter: "nearby", atMost: 0 }, do: { kind: "set", part: "toys", interaction: "lid", state: "Shut" } },
      ],
      // Through the door, not through the wall.
      aisles: [[at(1000, 3000), at(6800, 3000)], [at(6800, 1200), at(6800, 4300)]],
    });

    // The drawings say the same thing: they are views of the model, so there is nothing to draw twice.
    const plan = documents.planView(ctx, { level, name: "Playroom plan", scale: 50 });
    const sheet = documents.sheet(ctx, { number: "A-901", name: "PLAYROOM", discipline: "architecture" });
    documents.place(ctx, sheet, plan, { x: mm(300), y: mm(250) });

    // Try it before anyone walks in: does the caretaker get to the chest, and does it open?
    const played = games.simulate(ctx, round, { maxSeconds: 30 });
    ctx.report("What happened in 30 seconds", played.log);
    ctx.label("Add a door, a caretaker and a toy chest, and show them on A-901");
  },
});
