/** @jest-environment node */
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { IN, Model, config, engineFor } from "./fixtures";

it("allows the short leg between two vent elbows but catches a separate vent through the bend", () => {
  const m = new Model();
  const vent = {
    type: "route_run", domain: "pipe", levelId: "lvl-1",
    system: { id: "vent", kind: "vent", name: "Vent" },
    size: { shape: "pipe", nominalMm: 2 * IN, material: "pvc" },
  } as const;
  const clashes = () => engineFor(m.head).check({ config: config(), onlyRules: ["clash-self", "clash-soft"] });
  withUpgradePolicy(() => true, () => {
    // Two quarter bends 151 mm apart leave less than an inch between
    // each swept bend and the opposite leg of this joined offset.
    m.ok({ ...vent, idPrefix: "offset", elevationMm: 2000, points: [
      { x: -1500, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 151 }, { x: 0, y: 151, elevationMm: 1300 },
    ] });
    expect(clashes()).toEqual([]);
    m.ok({ ...vent, idPrefix: "cross", elevationMm: 1500, points: [
      { x: -20, y: 20 }, { x: -20, y: 20, elevationMm: 2500 },
    ] });
    expect(clashes()).toContainEqual(expect.objectContaining({
      rule: "clash-self", elementIds: expect.arrayContaining(["offset-f1", "cross-s1"]),
    }));
  });
});

function copperCorner(x: number, y: number, radius = 6) {
  const m = new Model();
  const pipe = {
    type: "route_run", domain: "pipe", levelId: "lvl-1",
    size: { shape: "pipe", nominalMm: IN, material: "copper" },
  } as const;
  m.ok({
    ...pipe, idPrefix: "turn", system: { id: "hw", kind: "domestic_hot_water", name: "Hot water" },
    elevationMm: 2000, points: [{ x: -1000, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1000 }],
    fittings: { pipe_elbow_90: { family: "pipe.water.elbow_90_lr", params: { joint: "sweat", r_over_d: radius } } },
  });
  m.ok({
    ...pipe, idPrefix: "riser", system: { id: "cw", kind: "domestic_cold_water", name: "Cold water" },
    elevationMm: 500, points: [{ x, y }, { x, y, elevationMm: 3000 }],
  });
  return m;
}

const hard = { config: config(), onlyRules: ["clash-hard"] };

it("checks a swept elbow without extending both straight pipes into the empty corner", () => {
  // A 1.125 in OD tube at 6D turns on a 171.45 mm radius. The corner
  // lies 71 mm from the bend centreline and the arc crosses (-50, 50).
  expect(engineFor(copperCorner(-2, 2).head).check(hard)).toEqual([]);
  expect(engineFor(copperCorner(-50, 50).head).check(hard)).toMatchObject([
    { elementIds: expect.arrayContaining(["turn-f1", "riser-s1"]) },
  ]);
  expect(engineFor(copperCorner(-320, 0).head).check(hard)).toMatchObject([
    { elementIds: expect.arrayContaining(["turn-s1", "riser-s1"]) },
  ]);
});

it("refreshes the adjacent straight after changing only the elbow radius", () => {
  const m = copperCorner(-49, 0, 1);
  const engine = engineFor(m.head);
  expect(engine.check(hard)).toContainEqual(expect.objectContaining({ elementIds: expect.arrayContaining(["turn-s1", "riser-s1"]) }));
  const before = m.head;
  const ids = m.ok({ type: "swap_fitting", fittingId: "turn-f1", family: "pipe.water.elbow_90_lr", params: { r_over_d: 6 } });
  expect(ids).toEqual(["turn-f1"]);
  expect(engine.withTypedInstances(ids, before, m.head)).toEqual(expect.arrayContaining(["turn-s1", "turn-s2"]));
  engine.advance(m.head, ids);
  expect(engine.check(hard)).toEqual([]);
});
