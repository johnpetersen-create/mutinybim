/** @jest-environment node */
import { resolveConnectors } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { kitDeclarations, parts, units, type ConnectorAtSpec } from "../src";

beforeAll(() => installFirstPartyAddOns());

const supply: ConnectorAtSpec = {
  id: "supply", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect",
  at: [units.mm(180), units.mm(240), units.mm(450)], facing: [3, 4, 0],
  width: units.mm(120), height: units.mm(80), flowDirection: "out", endType: "mechanical.flanged",
};
function make() {
  const b = parts.part("Test equipment", { type: "Synthetic", category: "mechanical_equipment" });
  b.cylinder({ diameter: units.mm(600), length: units.mm(900), axis: "z" });
  return b;
}

test("connectorAt constructs orthogonal frames for a radial opening and an explicitly rolled one", () => {
  const b = make();
  b.connectorAt(supply);
  b.connectorAt({ ...supply, id: "turned", widthAxis: [0, 0, 2] });
  b.connectorAt({ ...supply, id: "roof", facing: [0, 0, 2] });
  const [level, turned, roof] = b.build().connectors;
  expect(level).toMatchObject({ direction: [0.6, 0.8, 0], widthAxis: [-0.8, 0.6, 0], position: [180, 240, 450] });
  expect(turned).toMatchObject({ direction: [0.6, 0.8, 0], widthAxis: [0, 0, 1] });
  expect(roof).toMatchObject({ direction: [0, 0, 1], widthAxis: [0, 1, 0] });
});

test("face defaults remain compatible, width can be changed and connector metadata survives", () => {
  const b = make();
  const air = { id: "outside", label: "Outdoor air", domain: "duct", systemKind: "outside_air",
    shape: "rect", width: units.mm(120), height: units.mm(80), intake: "screen", values: { "demo.count": 2 } } as const;
  b.connector("bottom", air);
  b.connector("top", { ...air, id: "second", widthAxis: [1, 0, 0] });
  const [lower, upper] = b.build().connectors;
  expect(lower).toMatchObject({ direction: [0, 0, -1], widthAxis: [0, 1, 0], intake: "screen", values: { "demo.count": 2 } });
  expect(upper).toMatchObject({ direction: [0, 0, 1], widthAxis: [1, 0, 0] });
});

test("power keeps parameter bindings on both entry points, including a false continuous flag", () => {
  const b = make();
  const voltage = b.param("line_voltage", { label: "Voltage", value: 208 });
  const motorHp = b.param("motor_hp", { label: "Horsepower", value: 2 });
  const power = { id: "feed", label: "Motor", domain: "electrical", systemKind: "power", shape: "none",
    voltage, poles: 3, motorHp, loadClass: "motor", continuous: false } as const;
  b.connector("top", power);
  b.connectorAt({ ...power, id: "other", continuous: true, facing: "bottom", at: [units.mm(0), units.mm(0), units.mm(0)] });
  const def = b.build();
  expect(def.connectors[0]).toMatchObject({ voltage, motorHp, loadClass: "motor", continuous: false });
  const resolved = resolveConnectors({ ...def, typeValues: { ...def.typeValues, line_voltage: 480, motor_hp: 5 } });
  expect(resolved[1]).toMatchObject({ voltage: 480, motorHp: 5, poles: 3, loadClass: "motor", continuous: true });
});

test("invalid vectors are refused before adding a port", () => {
  const b = make();
  expect(() => b.connectorAt({ ...supply, facing: [0, 0, 0] })).toThrow(/nonzero/);
  expect(() => b.connectorAt({ ...supply, facing: [NaN, 0, 1] })).toThrow(/finite/);
  expect(() => b.connectorAt({ ...supply, widthAxis: [0, Infinity, 1] })).toThrow(/finite/);
  expect(() => b.connectorAt({ ...supply, widthAxis: [3, 4, 0] })).toThrow(/perpendicular/);
  expect(() => b.connectorAt({ ...supply, shape: "round", widthAxis: [0, 0, 1] })).toThrow(/rectangular/);
  expect(() => b.connectorAt({ ...supply, facing: "leftward" } as unknown as ConnectorAtSpec)).toThrow(/face/);
  expect(b.draft().connectors).toHaveLength(0);
});

test("the declarations shipped to kit users expose point frames and linked load data", () => {
  const types = kitDeclarations();
  expect(types).toContain("readonly facing: Face | readonly [number, number, number]");
  expect(types).toContain("readonly widthAxis?: readonly [number, number, number]");
  expect(types).toContain("readonly motorHp?: Dim");
});
