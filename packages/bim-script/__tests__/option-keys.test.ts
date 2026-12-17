/** @jest-environment node */
import { building, equipment, routes, units, type ScriptContext } from "../src";

const dummyCtx = { edit: jest.fn() } as unknown as ScriptContext;

describe("shared assertKnownOptions across script-kit authoring helpers", () => {
  it("refuses misspelled options on building.wall, building.door, building.window, equipment.place, and routes.along", () => {
    expect(() =>
      building.wall(dummyCtx, { level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(10), y: units.ft(0) }, heigth: units.ft(10) } as unknown as Parameters<typeof building.wall>[1]),
    ).toThrow(/Unknown wall option "heigth"/);

    expect(() =>
      building.door(dummyCtx, { wall: "w1", along: units.ft(4), widht: units.ft(3) } as unknown as Parameters<typeof building.door>[1]),
    ).toThrow(/Unknown door option "widht"/);

    expect(() =>
      building.window(dummyCtx, { wall: "w1", along: units.ft(4), silll: units.ft(3) } as unknown as Parameters<typeof building.window>[1]),
    ).toThrow(/Unknown window option "silll"/);

    expect(() =>
      equipment.place(dummyCtx, { level: "L1", type: "t1", at: { x: units.ft(1), y: units.ft(1) }, rotDeg: 90 } as unknown as Parameters<typeof equipment.place>[1]),
    ).toThrow(/Unknown equipment\.place option "rotDeg"/);

    expect(() =>
      routes.along(dummyCtx, {
        level: "L1", domain: "duct", size: routes.round(units.in(10)),
        system: { id: "sa", kind: "supply_air" },
        points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(10), y: units.ft(0) }],
        slop: { rise: units.in(0.25), per: units.ft(1) },
      } as unknown as Parameters<typeof routes.along>[1]),
    ).toThrow(/Unknown routes\.along option "slop"/);
  });
});
