/**
 * @jest-environment node
 *
 * PartBuilder connectors take one voltage or every nameplate voltage of a
 * dual-rated device (`voltage: [208, 230]`). A list is stored as its highest
 * in `voltage`, so a reader that knows only one voltage still has the
 * nameplate, plus the list in the connector value `electrical.rated_voltages`.
 */
import { parts, units } from "../src";

const unit = () => {
  const b = parts.part("Air handler", { type: "2 ton", category: "mechanical_equipment" });
  b.box({ length: units.in(21), width: units.in(21), height: units.in(45) });
  return b;
};

describe("PartBuilder electrical connector voltage", () => {
  it("stores a dual rating as the highest voltage plus the list of ratings", () => {
    const b = unit();
    b.connector("top", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: [230, 208], poles: 2 });
    b.connectorAt({ id: "aux", label: "Aux", domain: "electrical", systemKind: "power", shape: "none", voltage: [208, 230, 208], poles: 2, at: [units.in(0), units.in(0), units.in(10)], facing: "front" });
    const [power, aux] = b.build().connectors;
    expect(power).toMatchObject({ voltage: 230, poles: 2, values: { "electrical.rated_voltages": "208/230" } });
    expect(aux).toMatchObject({ voltage: 230, values: { "electrical.rated_voltages": "208/230" } });
  });

  it("retains parameter bindings and additional values alongside nameplate ratings", () => {
    const b = unit();
    const voltage = b.param("supply_volts", { label: "Supply voltage", value: 277 });
    b.connector("top", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage });
    b.connector("back", { id: "aux", label: "Auxiliary", domain: "electrical", systemKind: "power", shape: "none", voltage: [24, 48], values: { "electrical.notes": "Control" } });
    const [supply, aux] = b.build().connectors;
    expect(supply?.voltage).toEqual({ param: "supply_volts" });
    expect(aux?.values).toEqual({ "electrical.rated_voltages": "24/48", "electrical.notes": "Control" });
  });

  it("keeps one voltage as it was, with no connector values", () => {
    const b = unit();
    b.connector("top", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: 208, poles: 2 });
    b.connector("front", { id: "one", label: "One", domain: "electrical", systemKind: "power", shape: "none", voltage: [277], poles: 1 });
    const [power, one] = b.build().connectors;
    expect(power).toEqual(expect.objectContaining({ voltage: 208 }));
    expect(power?.values).toBeUndefined();
    expect(one?.voltage).toBe(277);
    expect(one?.values).toBeUndefined();
  });

  it("refuses an empty list or a voltage that isn't volts", () => {
    expect(() => unit().connector("top", { id: "p", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: [] })).toThrow(/list of them for a dual-rated device/);
    expect(() => unit().connector("top", { id: "p", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: [208, -1] })).toThrow(/voltage -1 isn't a number of volts/);
    expect(() => unit().connector("top", { id: "p", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: [208, undefined as unknown as number] })).toThrow(/voltage undefined isn't a number of volts/);
  });
});
