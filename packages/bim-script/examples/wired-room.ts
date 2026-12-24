// SPDX-License-Identifier: Apache-2.0
/**
 * A room that works as it is wired.
 *
 * A panel feeds two lights with a wall switch, and a door with a motor. Walk
 * up to the switch in 3D and press E, and the lights it shares a switch leg
 * with go out. Open the panel's circuit 3 and the door stays put. A light
 * over the door follows the door itself, which no wiring says: a script
 * made that link with `use.follow`.
 *
 * `effects` asks the same thing without a viewer: what follows this breaker,
 * and what changes when these are turned off in this order.
 *
 * It shows how the design is connected. It is no load calculation and no
 * safety check.
 *
 * Run it: `npm run example -- wired-room`.
 */
import { building, defineScript, effects, equipment, parts, units, use } from "@permitzip/bim-script";

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a panel, a switch with two lights, and a power door, and wired them." },
  // The links can lead anywhere, so effects reads the whole model.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    // needsSupply: the motor moves it, so without power it stays where it is.
    const door = parts.part("Power door", { type: "Sliding 1200", category: "generic" });
    door.instanceParam("open", { label: "Distance open", kind: "length", min: 0, max: 1200, default: 0 });
    door.box({ length: mm(2500), width: mm(60), height: mm(150) }, { x: mm(600), y: mm(60), base: mm(2180), id: "track" });
    door.box({ length: mm(1280), width: mm(50), height: mm(2160) }, { base: mm(20), id: "leaf" });
    door.connector("top", { id: "power", label: "Door motor", domain: "electrical", systemKind: "power", shape: "none", voltage: 277, poles: 1 });
    door.mechanism({
      bodies: [{ id: "leaf", name: "Leaf", features: ["leaf"] }],
      joints: [{ kind: "prismatic", id: "track", name: "Track", parent: "ground", child: "leaf", axis: { at: { x: 0, y: 0, z: 0 }, along: "x" }, value: { param: "open" } }],
      closures: [],
    });
    door.interaction({ id: "slide", name: "Power door", trigger: "use", seconds: 1.4, needsSupply: true, states: [{ name: "Shut", action: "Shut", values: { open: 0 } }, { name: "Open", action: "Open", values: { open: 1200 } }] });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.power-door", definition: door.build() }] });

    const level = building.level(ctx, { name: "Wired room", elevation: mm(0) });
    building.floor(ctx, { level, points: [at(-500, -500), at(7500, -500), at(7500, 5500), at(-500, 5500)], thickness: mm(150) });
    const panel = equipment.place(ctx, { level, type: "builtin:panelboard-225-480@3", mark: "LP-1", at: at(1200, 4800), values: { panel_name: "LP-1" } });
    const wallSwitch = equipment.place(ctx, { level, type: "builtin:switch-single-pole@1", mark: "S-1", at: at(2400, 4900), height: mm(1100) });
    const lights = [1800, 5400].map((x, i) => equipment.place(ctx, { level, type: "builtin:troffer-2x4-led-em@1", mark: `L-${i + 1}`, at: at(x, 2500), height: mm(2700) }));
    const powerDoor = equipment.place(ctx, { level, type: "example.power-door", mark: "D-1", at: at(6900, 2000), rotationDeg: 90 });

    const doorLight = equipment.place(ctx, { level, type: "builtin:downlight-6-led@1", mark: "L-3", at: at(6200, 2000), height: mm(2700) });
    use.follow(ctx, doorLight, powerDoor);

    // What the walk reads: two circuits, and one switch leg shared by the switch and its lights.
    ctx.edit({ type: "create_service_link", linkId: "wired-lights", sourceId: panel.id, positions: [1], members: lights.map((l) => ({ elementId: l.id })), electrical: { ratingA: 20 }, description: "Room lights" });
    ctx.edit({ type: "create_service_link", linkId: "wired-door", sourceId: panel.id, positions: [3], members: [{ elementId: powerDoor.id }], electrical: { ratingA: 20 }, description: "Power door" });
    equipment.controlZone(ctx, { leg: "a", controllers: [wallSwitch], loads: lights });

    ctx.report("What people can turn off", effects.handles(ctx));
    ctx.report("What circuit 1 feeds", effects.feeds(ctx, { part: panel, position: 1 }));
    ctx.report("Switch off", effects.simulate(ctx, [{ part: wallSwitch, turn: "off" }]).changed);
    const outcome = effects.simulate(ctx, [{ part: panel, position: 1, turn: "off" }, { part: panel, position: 3, turn: "off" }, { part: panel, position: 1, turn: "on" }]);
    ctx.report("Circuit 3 off", outcome.changed);
    if (outcome.changed.length !== 1 || outcome.changed[0]?.part !== powerDoor.id) throw new Error("Only the door should have lost its power.");
    // The same with the things people use: the door stays shut without its circuit, and opens with it.
    const played = use.play(ctx, [{ element: panel, use: "electrical:way:wired-door", to: "Off" }, { element: powerDoor }, { element: panel, use: "electrical:way:wired-door", to: "On" }, { element: powerDoor, wait: 2 }]);
    ctx.report("Tried in order", played);
    if (played.stopped.length !== 1 || played.events.length !== 3) throw new Error("The door should have opened only once its circuit was back on.");
    ctx.label("Place a wired room: press W in 3D, then E at the switch, the panel or the door");
  },
});
