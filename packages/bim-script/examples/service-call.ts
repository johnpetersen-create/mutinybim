// SPDX-License-Identifier: Apache-2.0
/**
 * Two rooftop units behind one screen, and someone who has to service them.
 *
 * They start at their truck with a ladder, a tool bag and a spare motor, carry
 * what one person can, get up on the roof and open the unit. The first unit
 * has room, and its fault also shows on a control by the back door, so the end
 * of the game compares a trip up the ladder with a look inside. The second
 * stands 14 in. from the screen: whoever tries it finds out, and the script
 * already says so, with what is in the way.
 *
 * Open the view "Service RTU-1", start a walk, and play. In your own model,
 * keep only the calls of games.serviceCall, with your equipment's ids: run them
 * again after the design has changed. For a saved game that generated props,
 * first review and explicitly clean up those props, or use a fresh game id;
 * a saved game binding cannot establish ownership of a physical record.
 * Run it: `npm run example -- service-call`.
 */
import { building, defineScript, equipment, games, parts, units, type ServiceStep } from "@permitzip/bim-script";

const { mm, ft } = units, inches = units.in;

/** 84 in. long, 48 in. deep, 42 in. high, with its access panel on hinges on the long south side. */
function rooftopUnit() {
  const unit = parts.part("Rooftop unit", { type: "Side access, one panel", category: "mechanical_equipment" });
  unit.instanceParam("panel", { label: "Access panel angle", kind: "angle", min: 0, max: 120, default: 0 });
  unit.box({ length: inches(84), width: inches(47), height: inches(42) }, { y: inches(0.5), id: "case" });
  unit.box({ length: inches(30), width: inches(1), height: inches(36) }, { x: inches(-22), y: inches(-23.5), base: inches(3), id: "panel" });
  unit.mechanism({
    bodies: [{ id: "panel", name: "Access panel", features: ["panel"] }],
    joints: [{ kind: "revolute", id: "hinge", name: "Panel hinge", parent: "ground", child: "panel", axis: { at: { x: -37 * 25.4, y: -24 * 25.4, z: 0 }, along: "z" }, value: { formula: "-panel" } }],
    closures: [],
  });
  unit.interaction({ id: "panel", name: "The access panel", trigger: "use", body: "panel", seconds: 0.8, states: [{ name: "Shut", action: "Shut", values: { panel: 0 } }, { name: "Open", action: "Open", values: { panel: 90 } }] });
  return unit;
}

/** A small display whose cover flips up. */
function control() {
  const box = parts.part("Unit control", { type: "Inside, with fault display", category: "generic" });
  box.instanceParam("cover", { label: "Cover angle", kind: "angle", min: 0, max: 110, default: 0 });
  box.box({ length: mm(200), width: mm(40), height: mm(140) }, { id: "case" });
  box.box({ length: mm(190), width: mm(8), height: mm(130) }, { y: mm(-24), base: mm(5), id: "cover" });
  box.mechanism({
    bodies: [{ id: "cover", name: "Cover", features: ["cover"] }],
    joints: [{ kind: "revolute", id: "hinge", name: "Cover hinge", parent: "ground", child: "cover", axis: { at: { x: 0, y: -20, z: 135 }, along: "x" }, value: { formula: "-cover" } }],
    closures: [],
  });
  box.interaction({ id: "cover", name: "The control's cover", trigger: "use", body: "cover", seconds: 0.4, states: [{ name: "Shut", action: "Shut", values: { cover: 0 } }, { name: "Open", action: "Open", values: { cover: 100 } }] });
  return box;
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Made two games of servicing the rooftop units behind the screen, and listed what keeps the second one from being serviced." },
  // Anything in the model could be in the way.
  reads: { all: true },
  parameters: { gap: { type: "number", default: 14, min: 0, max: 60, label: "RTU-2 to the screen, in." } },
  async run(ctx, { gap }) {
    const yard = building.level(ctx, { name: "Service yard", elevation: ft(0) }), roof = building.level(ctx, { name: "Service roof", elevation: ft(12) });
    // North of whatever is on the ground, so it never lands in a building.
    const north = 100_000, at = (x: number, y: number) => ({ x: inches(x), y: mm(north + y * 25.4) });
    const shell = [at(0, 0), at(300, 0), at(300, 200), at(0, 200)] as const;
    building.floor(ctx, { level: yard, points: [at(-300, -300), at(500, -300), at(500, 300), at(-300, 300)], thickness: mm(100) });
    shell.forEach((from, i) => building.wall(ctx, { level: yard, from, to: shell[(i + 1) % shell.length] ?? from, thickness: inches(8), height: ft(11) }));
    building.floor(ctx, { level: roof, points: [...shell], thickness: inches(8) });

    const screen = parts.part("Roof screen", { type: "20 ft x 6 ft", category: "generic" });
    screen.box({ length: ft(20), width: inches(4), height: ft(6) });
    ctx.edit({ type: "save_part_types", types: [
      { typeId: "example.call-unit", definition: rooftopUnit().build() }, { typeId: "example.call-screen", definition: screen.build() }, { typeId: "example.call-control", definition: control().build() },
    ] });
    // The screen's near face is 40 in. in from the south edge.
    equipment.place(ctx, { level: roof, type: "example.call-screen", mark: "the screen", at: at(150, 38) });
    const [first, second] = ([["RTU-1", 80, 40], ["RTU-2", 220, gap]] as const).map(([mark, x, off]) =>
      equipment.place(ctx, { level: roof, type: "example.call-unit", mark, at: at(x, 40 + off + 24) }));
    const inside = equipment.place(ctx, { level: yard, type: "example.call-control", mark: "TC-1", at: at(-30, 4), height: mm(1350) });
    if (!first || !second) return;

    // The same question wherever the fault shows.
    const decide = (x: number, y: number, level: string): ServiceStep => ({
      label: "Decide what is wrong", at: { ...at(x, y), level },
      decide: [
        { says: "Low on refrigerant", because: "The pressures read normal. Look at what isn't turning." },
        { says: "The fan motor has failed", right: true, because: "The fan is called for, has power and isn't turning." },
        { says: "The filter is dirty", because: "It is clean. That would slow the air, not stop the fan." },
      ],
    });
    const things = [{ name: "Extension ladder", ladder: ft(20) }, { name: "Tool bag", kg: 8 }, { name: "Spare fan motor", kg: 12 }];
    const from = { ...at(-160, -160), level: yard };
    const one = await games.serviceCall(ctx, {
      name: "Service RTU-1", intro: "RTU-1 isn't cooling. Find out why, on the roof or at the control by the back door.", from, things,
      ways: [
        { label: "On the roof", needs: ["Extension ladder", "Tool bag"], steps: [
          // `needs` only counts the trips. This step is what makes them bring the bag.
          { label: "Bring the tool bag up to RTU-1", bring: "Tool bag", to: { ...at(25, 115), level: roof } },
          { label: "Open RTU-1", open: first, use: "panel" }, decide(140, 90, roof),
        ] },
        { label: "At the control by the back door", needs: [], steps: [{ label: "Look at the control by the back door", open: inside, use: "cover" }, decide(-60, -10, yard)] },
      ],
    });
    const two = await games.serviceCall(ctx, {
      name: "Service RTU-2", intro: "Put a new fan motor in RTU-2.", from, things,
      ways: [{ label: "On the roof", needs: things.map((t) => t.name), steps: [{ label: "Open RTU-2", open: second, use: "panel" }, { label: "Bring the motor to it", bring: "Spare fan motor", to: { ...at(150, 80), level: roof } }] }],
    });
    for (const [name, call] of [["RTU-1", one], ["RTU-2", two]] as const) {
      ctx.report(`${name} ways`, call.ways.map(({ label, possible, trips }) => ({ label, possible, trips: trips.length })));
      // The list to fix the design from: what it needs, what there is, and what is in the way.
      ctx.report(`${name} stopped by`, call.stops.map(({ says, needsMm, hasMm, elementIds, steps }) => ({ says, needsMm: Math.round(needsMm ?? 0), hasMm: Math.round(hasMm ?? 0), elementIds: [...elementIds], steps: [...steps] })));
      ctx.report(`${name} not checked`, call.notChecked.map(({ says }) => says));
    }
    ctx.label("Two rooftop units to service, and what is in the way");
  },
});
