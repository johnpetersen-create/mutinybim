/** @jest-environment node */
import { parts, units } from "../src";

function lever() {
  const b = parts.part("Lever", { type: "Post", category: "generic" });
  b.instanceParam("lean", { label: "Lean", kind: "angle", min: -28, max: 28, default: 28 });
  b.box({ length: units.mm(220), width: units.mm(180), height: units.mm(820) });
  b.cylinder({ diameter: units.mm(26), height: units.mm(370) }, { base: units.mm(830), id: "arm" });
  b.mechanism({
    bodies: [{ id: "lever", name: "Lever", features: ["arm"] }],
    joints: [{ kind: "revolute", id: "pivot", name: "Pivot", parent: "ground", child: "lever", axis: { at: { x: 0, y: 0, z: 780 }, along: "x" }, value: { param: "lean" } }],
    closures: [],
  });
  return b;
}
const states = [{ name: "Back", values: { lean: 28 } }, { name: "Thrown", values: { lean: -28 } }];
const eye = [units.mm(0), units.mm(-600), units.mm(1650)] as const;

it("shows a script the grip that will be used: worked out, or its own", () => {
  const guessed = parts.grip(lever().interaction({ id: "throw", name: "Lever", trigger: "use", states }).build(), { interaction: "throw", eye });
  expect(guessed).toMatchObject({ body: "lever", grip: { kind: "lever", along: [0, 0, 1], thicknessMm: 26 } });
  const own = parts.grip(lever().interaction({ id: "throw", name: "Lever", trigger: "use", states, grip: { kind: "acme.wheel", at: [units.mm(0), units.mm(0), units.mm(1140)], out: [0, -1, 0] } }).build(), { interaction: "throw", from: "Thrown", eye });
  expect(own).toEqual({ body: "lever", grip: { kind: "acme.wheel", at: [0, 0, 1140], out: [0, -1, 0] } });
});

it("names what the part does have when asked for something else", () => {
  const built = lever().interaction({ id: "throw", name: "Lever", trigger: "use", states }).build();
  expect(() => parts.grip(built, { interaction: "push", eye })).toThrow(/It has throw/);
  expect(() => parts.grip(built, { interaction: "throw", from: "Off", eye })).toThrow(/It has Back, Thrown/);
});

it("shows the grip on a level from where it stands, and names what it takes", () => {
  const level = { param: "lean", min: -28, max: 28, step: 56, start: -28 };
  const built = lever().interaction({ id: "throw", name: "Lever", trigger: "use", level }).build();
  // The part's own lean, 28, is already its limit: a hand still takes the lever.
  expect(parts.grip(built, { interaction: "throw", eye })).toMatchObject({ body: "lever", grip: { kind: "lever" } });
  expect(parts.grip(built, { interaction: "throw", eye, from: -28 })).toMatchObject({ body: "lever", grip: { kind: "lever" } });
  expect(() => parts.grip(built, { interaction: "throw", eye, from: 40 })).toThrow(/from -28 to 28/);
  expect(() => parts.grip(built, { interaction: "throw", eye, from: "Back" })).toThrow(/from -28 to 28/);
  const stated = lever().interaction({ id: "throw", name: "Lever", trigger: "use", states }).build();
  expect(() => parts.grip(stated, { interaction: "throw", eye, turn: "down" })).toThrow(/goes round its states/);
  expect(() => parts.grip(stated, { interaction: "throw", eye, from: 1 })).toThrow(/It has Back, Thrown/);
});

it("finds the hold on something to climb that has no joints", () => {
  const { mm } = units;
  const facing = (z: number) => [mm(0), mm(-20), mm(z)] as const;
  const pole = parts.part("Pole", { type: "44 round", category: "generic" });
  pole.cylinder({ diameter: mm(44), height: mm(3600) }, { id: "pole" });
  pole.interaction({ id: "climb", name: "Pole", trigger: "climb", grip: { kind: "bar", at: [mm(0), mm(0), mm(1500)], out: [0, -1, 0], along: [0, 0, 1], thickness: mm(44) } });
  for (const z of [900, 2000]) expect(parts.grip(pole.build(), { interaction: "climb", eye, facing: facing(z) })?.grip).toMatchObject({ kind: "bar", at: [0, 0, z], thicknessMm: 44 });
  // Never past its end.
  expect(parts.grip(pole.build(), { interaction: "climb", eye, facing: facing(9000) })?.grip.at[2]).toBeLessThanOrEqual(3600);
  // A net says nothing, so the strand nearest what they face is held.
  const net = parts.part("Net", { type: "1200 wide", category: "generic" });
  for (let i = 1; i <= 6; i++) net.box({ length: mm(1200), width: mm(20), height: mm(20) }, { base: mm(300 * i), id: `across_${i}` });
  net.interaction({ id: "climb", name: "Net", trigger: "climb" });
  const strand = parts.grip(net.build(), { interaction: "climb", eye, facing: [mm(130), mm(-10), mm(1520)] })?.grip;
  expect(strand).toMatchObject({ kind: "bar", along: [1, 0, 0] });
  expect(strand?.at[2]).toBeCloseTo(1510, 0);
});
