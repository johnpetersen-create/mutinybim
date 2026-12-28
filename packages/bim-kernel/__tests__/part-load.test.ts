/** @jest-environment node */
import { exampleFoldingLeaves, forkLoadOf, liftRefusal, MAX_SAID_LOADS, partDefinition, partTypeDefinitionSchema, partTypeIssues, saidLoadsSchema, type ForksAndLoad } from "../src";

/** Forks 1,000 long whose tips are 900 past the near side of a load 1,000 deep and 1,200 wide. */
const UNDER: ForksAndLoad = { forks: [{ tipMm: 900, leftMm: -250 }, { tipMm: 900, leftMm: 250 }], load: { ahead: [0, 1000], left: [-600, 600] }, askewDeg: 0, tiltDeg: 0 };

describe("when forks lift a load", () => {
  it.each<[string, Partial<ForksAndLoad>, ReturnType<typeof liftRefusal>]>([
    ["well under it", {}, null],
    ["two thirds in", { forks: [{ tipMm: 667, leftMm: -250 }, { tipMm: 667, leftMm: 250 }] }, null],
    ["just short of that", { forks: [{ tipMm: 666, leftMm: -250 }, { tipMm: 900, leftMm: 250 }] }, "short"],
    ["150 off its middle", { load: { ahead: [0, 1000], left: [-450, 750] } }, null],
    ["151 off", { load: { ahead: [0, 1000], left: [-449, 751] } }, "aside"],
    ["one fork beside it", { load: { ahead: [0, 1000], left: [-200, 200] } }, "aside"],
    ["5 degrees round", { askewDeg: 5 }, null],
    ["more", { askewDeg: 5.1 }, "askew"],
    ["leaning 1", { tiltDeg: 1 }, null],
    ["leaning more", { tiltDeg: 1.1 }, "tilted"],
    ["as heavy as it lifts", { massKg: 2000, capacityKg: 2000 }, null],
    ["heavier", { massKg: 2001, capacityKg: 2000 }, "heavy"],
    ["of no stated weight", { capacityKg: 2000 }, null],
    // What can't be worked out is never a yes.
    ["nowhere", { load: { ahead: [NaN, NaN], left: [-600, 600] } }, "short"],
    ["at no angle", { askewDeg: NaN }, "askew"],
  ])("%s", (_, change, expected) => expect(liftRefusal({ ...UNDER, ...change })).toBe(expected));
});

it("is declared on a part, and forks name a body the truck has", () => {
  const crate = (massKg: number) => partDefinition("Test", {
    typeName: "Crate", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, 0, 50], size: [100, 100, 100] }], symbol: [],
    tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" }, behaviors: [{ kind: "load", massKg }],
  });
  expect(forkLoadOf(crate(400))).toMatchObject({ massKg: 400 });
  expect(partTypeDefinitionSchema.safeParse(crate(400)).success).toBe(true);
  expect(partTypeDefinitionSchema.safeParse(crate(-1)).success).toBe(false);
  const odd = exampleFoldingLeaves();
  const said = (body: string) => partTypeIssues({ ...odd, behaviors: [{ kind: "drive", name: "Truck", seat: { x: 0, y: 0, z: 0 }, topSpeedMmPerSec: 1000, accelerationMmPerSec2: 1000, turnDegPerSec: 60, forks: { body } }] }).map(({ message }) => message).join();
  expect(said("tines")).toContain("Truck's fork is on the body tines");
  expect(said("ground")).not.toContain("fork is on");
});

it("hears only places that turn and move, and no more than a few", () => {
  const at = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 6, 7, 1];
  const ok = (loads: unknown) => saidLoadsSchema.safeParse(loads).success;
  expect(ok([{ id: "crate", on: true, at, when: 5 }])).toBe(true);
  // Rounding a rotation is fine. A non-affine last row changes the scale of a point with its position.
  for (const [index, value] of [[3, 0.0005], [7, -0.0005], [11, 0.0005], [15, 1.0005]] as const) {
    expect(ok([{ id: "crate", at: at.map((n, i) => i === index ? value : n), when: 5 }])).toBe(false);
  }
  const c = Math.round(Math.SQRT1_2 * 1e6) / 1e6;
  expect(ok([{ id: "crate", at: [1, 0, 0, 0, 0, c, c, 0, 0, -c, c, 0, 5, 6, 7, 1], when: 5 }])).toBe(true);
  // Without when it was moved nobody could tell which word is the later.
  expect(ok([{ id: "crate", on: true, at }])).toBe(false);
  expect(ok([{ id: "crate", at: at.map((n, i) => (i < 12 ? 2 * n : n)), when: 5 }])).toBe(false);
  expect(ok([{ id: "crate", at: at.map((n, i) => (i === 1 ? -n : n)), when: 5 }])).toBe(false);
  // determinant +1 alone does not prove the third basis is perpendicular.
  expect(ok([{ id: "crate", at: at.map((n, i) => (i === 8 ? 0.5 : n)), when: 5 }])).toBe(false);
  expect(ok([{ id: "crate", at: at.map((n, i) => (i === 9 ? 0.5 : n)), when: 5 }])).toBe(false);
  expect(ok([{ id: "crate", at: at.map((n, i) => (i === 12 ? 1e12 : n)), when: 5 }])).toBe(false);
  expect(ok(Array.from({ length: MAX_SAID_LOADS + 1 }, () => ({ id: "crate", at, when: 5 })))).toBe(false);
});
