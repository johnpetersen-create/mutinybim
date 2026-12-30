// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, equipment, parts, units, use } from "@permitzip/bim-script";

// npm run example -- walk-water
// Walk up to the fixture in 3D. Press E to run water, then wait for the automatic stop.
export default defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Place a demonstration tap on a separate floor to check the stream, splash and automatic shutoff in Walk." });
    const mm = units.mm;
    const b = parts.part("Tap demonstrator", { type: "Timed", category: "generic" });
    b.box({ length: mm(400), width: mm(350), height: mm(40) }, { base: mm(760) });
    b.cylinder({ diameter: mm(40), height: mm(240) }, { base: mm(800), y: mm(125) });
    b.cylinder({ diameter: mm(30), length: mm(160), axis: "y" }, { y: mm(55), z: mm(1035) });
    b.cylinder({ diameter: mm(28), height: mm(40) }, { base: mm(996) });
    b.instanceParam("valve", { kind: "length", label: "Valve travel", min: 0, max: 4, default: 0 });
    b.cylinder({ diameter: mm(30), height: mm(16) }, { id: "cap", base: mm(1050), y: mm(125) });
    b.mechanism({
      bodies: [{ id: "button", name: "Button", features: ["cap"] }],
      joints: [{ kind: "prismatic", id: "travel", parent: "ground", child: "button", name: "Travel",
        axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { formula: "-valve" } }],
      closures: [],
    });
    b.interaction({
      id: "wash", name: "Tap", trigger: "use", seconds: 0.2, returnAfterSeconds: 20,
      states: [{ name: "Off", values: { valve: 0 } }, { name: "On", values: { valve: 4 } }],
      waterJet: { param: "valve", from: [mm(0), mm(0), mm(996)], to: [mm(0), mm(0), mm(800)],
        diameter: mm(8), flightSeconds: 0.15 },
    });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.timed-tap", definition: b.build() }] });
    const level = building.level(ctx, { name: "Water demo", elevation: mm(0) });
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    building.floor(ctx, { level, points: [at(-1800, -1800), at(1800, -1800), at(1800, 1800), at(-1800, 1800)], thickness: mm(100) });
    const tap = equipment.place(ctx, { level, type: "example.timed-tap", mark: "Tap", at: at(0, 0) });
    ctx.label("Place a timed tap to use while walking in 3D");
    ctx.report("Tap actions", use.list(ctx, tap).map(action => action.name));
  },
});
