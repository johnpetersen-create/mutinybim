/** @jest-environment node */
import { necEdition, PERMITZIP_DESIGN_CRITERIA } from "@permitzip/bim-calc";
import { panelSchedule, parseVoltageSystem, proposeFeederType, voltageSystemFrom } from "@permitzip/bim-pack-electrical";
import { Building, distributionType, TRANSFORMER } from "../../bim-kernel/__tests__/fixtures/electrical-building";

function transformer(primary = 4160, phases = 3, wires = 3, system = "", secondary = 208, secondarySystem = "") {
  const b = new Building();
  b.ok({
    type: "place_part", partId: "tx", typeId: "type-tx", mark: "TX", levelId: "lvl-1", position: { x: 0, y: 0 },
    partType: {
      ...TRANSFORMER, typeName: "Test step-down",
      typeParams: [
        ...TRANSFORMER.typeParams,
        { name: "primary_phases", label: "Primary phases", kind: "number", unit: "count" },
        { name: "primary_wires", label: "Primary wires", kind: "number", unit: "count" },
        { name: "secondary_system", label: "Secondary system", kind: "text" },
        { name: "primary_system", label: "Primary system", kind: "text" },
      ],
      typeValues: { ...TRANSFORMER.typeValues, primary_voltage: primary, primary_phases: phases, primary_wires: wires, primary_system: system, secondary_voltage: secondary, secondary_system: secondarySystem },
      connectors: TRANSFORMER.connectors.map((c) => ({ ...c, voltage: { param: "primary_voltage" } })),
    },
  });
  return b;
}

describe("4160 V transformer primary", () => {
  it("traces a compatible secondary and still rejects a 480 V source and a mismatched secondary panel", () => {
    const b = transformer();
    expect(panelSchedule(b.head.elements, "tx")).toMatchObject({ supply: "4160 V 3-phase 3-wire", system: "120/208 V 3-phase 4-wire" });
    b.place("low", "panel208");
    b.place("high", "panel480");
    b.ok({ type: "create_service_link", linkId: "feed", sourceId: "tx", members: [{ elementId: "low" }] });
    expect(panelSchedule(b.head.elements, "low")?.fedBy?.sourceName).toBe("TX");
    expect(b.refused({ type: "create_service_link", linkId: "bad-in", sourceId: "high", members: [{ elementId: "tx" }] })).toMatch(/4160 V/);
    expect(b.refused({ type: "create_service_link", linkId: "bad-out", sourceId: "tx", members: [{ elementId: "high" }] })).toMatch(/480 V/);
    b.valid();
  });

  it("connects the same three-wire designation through switchgear and the transformer", () => {
    const b = transformer(4160, 3, 3, "4160 V 3P 3W");
    b.ok({
      type: "place_part", partId: "gear", typeId: "type-gear", mark: "MV", levelId: "lvl-1", position: { x: 3000, y: 0 },
      partType: distributionType("Switchgear", "MV", 4160, "3", 12, 600, "MLO", { voltage_system: "4160 V 3PH 3W" }),
    });
    b.ok({ type: "create_service_link", linkId: "incoming", sourceId: "gear", members: [{ elementId: "tx" }] });
    expect(panelSchedule(b.head.elements, "tx")).toMatchObject({ fedBy: { sourceName: "MV", ratingA: null }, system: "120/208 V 3-phase 4-wire" });
    b.valid();
  });

  it("reads a primary system label without expanding the general voltage table", () => {
    const b = transformer(4160, 3, 3, "4160 V 3PH 3W");
    expect(panelSchedule(b.head.elements, "tx")?.supply).toBe("4160 V 3-phase 3-wire");
    expect(voltageSystemFrom(4160, 3, 3)).toBeNull();
    expect(parseVoltageSystem("4160 V 3PH 3W")).toBeNull();
  });

  it.each<[number, number, number, string]>([
    [12470, 3, 3, "480 V 3PH 3W"], [4159, 3, 3, ""], [4161, 3, 3, ""], [4160, 1, 3, ""], [4160, 3, 4, ""],
    [4160, 3, 3, "4160 V 3PH 4W"], [4160, 3, 3, "4160 V 1PH 3W"],
    [480, 3, 3, "4160 V 3PH 3W"], [4160, 3, 3, "480 V 3PH 3W"],
  ])("rejects %d V, %d phases, %d wires, label '%s'", (volts, phases, wires, system) => {
    expect(panelSchedule(transformer(volts, phases, wires, system).head.elements, "tx")).toBeNull();
  });

  it("does not use a low-voltage label to hide a high-voltage secondary", () => {
    const b = transformer(4160, 3, 3, "4160 V 3PH 3W", 4160, "208Y/120 V 3PH 4W");
    expect(panelSchedule(b.head.elements, "tx")).toBeNull();
  });

  it("never proposes a low-voltage feeder for the primary", () => {
    const sizing = proposeFeederType(necEdition("2023"), PERMITZIP_DESIGN_CRITERIA, {
      system: { lineToLine: 4160, lineToNeutral: null, phases: 3, wires: 3 }, continuousA: 0, noncontinuousA: 15,
    });
    expect(sizing.entry).toBeNull();
    expect(sizing.refusal).toMatch(/1000 V/);
  });
});
