import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const mm = units.mm;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a trampoline, a panelboard, a push button and a lever that open a gate, and a pole to climb, all to use while walking." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    // Stand on the bed and it throws you 2.4 m up. Crouch to stop.
    const trampoline = parts.part("Trampoline", { type: "3000 round", category: "generic" });
    trampoline.instanceParam("sag", { label: "Bed sag", kind: "length", min: 0, max: 120, default: 0 });
    trampoline.cylinder({ diameter: mm(3200), height: mm(60) }, { base: mm(0), id: "base" });
    trampoline.cylinder({ diameter: mm(2900), height: mm(20) }, { base: mm(190), id: "bed" });
    trampoline.mechanism({
      bodies: [{ id: "mat", name: "Mat", features: ["bed"] }],
      joints: [{ kind: "prismatic", id: "spring", name: "Springs", parent: "ground", child: "mat", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { formula: "-sag" } }],
      closures: [],
    });
    trampoline.interaction({
      id: "bounce", name: "Trampoline", trigger: "stand", body: "mat", bounce: mm(2400), seconds: 0.12, returnAfterSeconds: 0,
      states: [{ name: "Flat", values: { sag: 0 } }, { name: "Pressed", values: { sag: 120 } }],
    });

    // Open the door, then throw any of its breakers.
    const panel = parts.part("Panelboard", { type: "6 circuit", category: "electrical_equipment" });
    panel.instanceParam("door", { label: "Door angle", kind: "angle", min: 0, max: 110, default: 0 });
    panel.box({ length: mm(500), width: mm(110), height: mm(760) }, { y: mm(-65), base: mm(1000), id: "tub" });
    panel.box({ length: mm(500), width: mm(15), height: mm(760) }, { y: mm(20), base: mm(1000), id: "leaf" });
    const circuits = [1, 2, 3, 4, 5, 6];
    for (const n of circuits) {
      panel.instanceParam(`ckt_${n}`, { label: `Circuit ${n} handle`, kind: "length", min: -14, max: 14, default: 14 });
      panel.box({ length: mm(70), width: mm(18), height: mm(36) }, { x: mm(n % 2 ? -60 : 60), y: mm(-1), base: mm(1500 - 90 * Math.floor((n - 1) / 2)), id: `handle_${n}` });
    }
    panel.mechanism({
      bodies: [{ id: "door", name: "Door", features: ["leaf"] }, ...circuits.map((n) => ({ id: `breaker_${n}`, name: `Breaker ${n}`, features: [`handle_${n}`] }))],
      joints: [
        { kind: "revolute", id: "hinge", name: "Door hinge", parent: "ground", child: "door", axis: { at: { x: 250, y: 27, z: 0 }, along: "z" }, value: { formula: "-door" } },
        ...circuits.map((n) => ({ kind: "prismatic" as const, id: `throw_${n}`, name: `Breaker ${n} throw`, parent: "ground", child: `breaker_${n}`, axis: { at: { x: 0, y: 0, z: 0 }, along: "x" as const }, value: { param: `ckt_${n}` } })),
      ],
      closures: [],
    });
    panel.interaction({ id: "door", name: "Panel door", trigger: "use", body: "door", seconds: 0.6, states: [{ name: "Closed", action: "Close", values: { door: 0 } }, { name: "Open", action: "Open", values: { door: 110 } }] });
    for (const n of circuits) {
      panel.interaction({ id: `breaker_${n}`, name: `Breaker ${n}`, trigger: "use", body: `breaker_${n}`, seconds: 0.08, states: [{ name: "On", action: "Switch on", values: { [`ckt_${n}`]: 14 } }, { name: "Off", action: "Switch off", values: { [`ckt_${n}`]: -14 } }] });
    }

    // Parts with the same link name work together: the button opens and shuts the gate.
    const button = parts.part("Push button", { type: "Pedestal", category: "generic" });
    button.instanceParam("press", { label: "Press depth", kind: "length", min: 0, max: 18, default: 0 });
    button.instanceParam("link", { label: "Works with", kind: "text", default: "" });
    button.box({ length: mm(180), width: mm(180), height: mm(1000) }, { id: "post" });
    button.cylinder({ diameter: mm(90), height: mm(30) }, { base: mm(1000), id: "cap" });
    button.mechanism({
      bodies: [{ id: "cap", name: "Cap", features: ["cap"] }],
      joints: [{ kind: "prismatic", id: "travel", name: "Cap travel", parent: "ground", child: "cap", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { formula: "-press" } }],
      closures: [],
    });
    button.interaction({ id: "press", name: "Button", trigger: "use", signal: "link", seconds: 0.08, returnAfterSeconds: 0.1, states: [{ name: "Up", values: { press: 0 } }, { name: "Down", action: "Press", values: { press: 18 } }] });

    // So does this lever. Its grip puts the walker's hand near the top; without one, the hand goes by the shape of what moves.
    const lever = parts.part("Throw lever", { type: "Pedestal", category: "generic" });
    lever.instanceParam("lean", { label: "Lean", kind: "angle", min: -28, max: 28, default: 28 });
    lever.instanceParam("link", { label: "Works with", kind: "text", default: "" });
    lever.box({ length: mm(220), width: mm(180), height: mm(820) }, { id: "post" });
    lever.cylinder({ diameter: mm(26), height: mm(370) }, { base: mm(830), id: "arm" });
    lever.mechanism({
      bodies: [{ id: "lever", name: "Lever", features: ["arm"] }],
      joints: [{ kind: "revolute", id: "pivot", name: "Pivot", parent: "ground", child: "lever", axis: { at: { x: 0, y: 0, z: 780 }, along: "x" }, value: { param: "lean" } }],
      closures: [],
    });
    lever.interaction({
      id: "throw", name: "Gate lever", trigger: "use", body: "lever", signal: "link", seconds: 0.35,
      grip: { kind: "lever", at: [mm(0), mm(0), mm(1140)], out: [0, -1, 0], along: [0, 0, 1], thickness: mm(26) },
      states: [{ name: "Back", action: "Pull back", values: { lean: 28 } }, { name: "Thrown", action: "Throw", values: { lean: -28 } }],
    });

    // Walk into this one and up you go. Hands find rungs and blocks by themselves; this grip says to close round it, anywhere along it.
    const pole = parts.part("Climbing pole", { type: "44 round", category: "generic" });
    pole.cylinder({ diameter: mm(44), height: mm(3600) }, { id: "pole" });
    pole.interaction({ id: "climb", name: "Climbing pole", trigger: "climb", grip: { kind: "bar", at: [mm(0), mm(0), mm(1500)], out: [0, -1, 0], along: [0, 0, 1], thickness: mm(44) } });

    // How a walker's hand will take hold of each, seen from where they'd stand.
    ctx.report("How a hand uses them", {
      "panel door": parts.grip(panel.build(), { interaction: "door", eye: [mm(0), mm(900), mm(1650)] })?.grip.kind ?? "none",
      breaker: parts.grip(panel.build(), { interaction: "breaker_1", eye: [mm(0), mm(900), mm(1650)] })?.grip.kind ?? "none",
      button: parts.grip(button.build(), { interaction: "press", eye: [mm(0), mm(-600), mm(1650)] })?.grip.kind ?? "none",
      lever: parts.grip(lever.build(), { interaction: "throw", eye: [mm(0), mm(-600), mm(1650)] })?.grip.kind ?? "none",
      pole: parts.grip(pole.build(), { interaction: "climb", eye: [mm(0), mm(-400), mm(1650)] })?.grip.kind ?? "none",
    });

    const gate = parts.part("Lift gate", { type: "2400 wide", category: "generic" });
    gate.instanceParam("raise", { label: "Height raised", kind: "length", min: 0, max: 2300, default: 0 });
    gate.instanceParam("link", { label: "Works with", kind: "text", default: "" });
    for (const x of [-1275, 1275]) gate.box({ length: mm(150), width: mm(150), height: mm(4600) }, { x: mm(x) });
    gate.box({ length: mm(2400), width: mm(60), height: mm(2200) }, { base: mm(20), id: "panel" });
    gate.mechanism({
      bodies: [{ id: "panel", name: "Panel", features: ["panel"] }],
      joints: [{ kind: "prismatic", id: "guides", name: "Side guides", parent: "ground", child: "panel", axis: { at: { x: 0, y: 0, z: 0 }, along: "z" }, value: { param: "raise" } }],
      closures: [],
    });
    gate.interaction({ id: "gate", name: "Gate", trigger: "signal", signal: "link", seconds: 1.5, states: [{ name: "Shut", values: { raise: 0 } }, { name: "Open", values: { raise: 2300 } }] });

    ctx.edit({
      type: "save_part_types",
      types: [
        { typeId: "example.trampoline", definition: trampoline.build() },
        { typeId: "example.playable-panel", definition: panel.build() },
        { typeId: "example.push-button", definition: button.build() },
        { typeId: "example.throw-lever", definition: lever.build() },
        { typeId: "example.lift-gate", definition: gate.build() },
        { typeId: "example.climbing-pole", definition: pole.build() },
      ],
    });
    const level = building.level(ctx, { name: "Play yard", elevation: mm(0) });
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    building.floor(ctx, { level, points: [at(-3000, -4000), at(9000, -4000), at(9000, 6000), at(-3000, 6000)], thickness: mm(150) });
    equipment.place(ctx, { level, type: "example.trampoline", mark: "PLAY-1", at: at(0, 2000) });
    equipment.place(ctx, { level, type: "example.playable-panel", mark: "PLAY-2", at: at(3000, 4000), rotationDeg: 180 });
    equipment.place(ctx, { level, type: "example.push-button", mark: "PLAY-3", at: at(4400, 0), values: { link: "yard gate" } });
    equipment.place(ctx, { level, type: "example.throw-lever", mark: "PLAY-5", at: at(5200, 0), values: { link: "yard gate" } });
    equipment.place(ctx, { level, type: "example.lift-gate", mark: "PLAY-4", at: at(6000, 2000), values: { link: "yard gate" } });
    equipment.place(ctx, { level, type: "example.climbing-pole", mark: "PLAY-6", at: at(8200, 2000) });
    ctx.label("Place six parts to use while walking: press W in 3D, then E");
  },
});
