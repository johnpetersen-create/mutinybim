/**
 * @jest-environment node
 *
 * Regression tests for ELECTRICAL_ELEMENT_ROW_FACTS (#310):
 * - Area-scoped slices where a circuit or feeder's served members are missing
 *   omit `connected_load_va` rather than publishing a partial total.
 * - Circuits (and upstream feeders) containing HP-only motors omit
 *   `connected_load_va` rather than reporting 0 or an understated total.
 */
import type { ConnectionTypeEntry, ModelState } from "@permitzip/bim-kernel";
import { ELECTRICAL_ELEMENT_ROW_FACTS } from "../src/planned-row-facts";
import { loadType, referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const E05: ConnectionTypeEntry = {
  type: "connection_type",
  designator: "E.05",
  description: "Reach-in freezer",
  connection: "5-20R receptacle",
  loadVa: 1320,
  voltage: 120,
  poles: 1,
  loadClass: "kitchen",
  continuous: false,
  comments: "",
};

const factsOf = (model: ModelState, elementId: string) =>
  (ELECTRICAL_ELEMENT_ROW_FACTS.run(model, { elementId }) as { facts: Record<string, string | number | boolean> } | null)?.facts;

describe("ELECTRICAL_ELEMENT_ROW_FACTS load completeness (#310)", () => {
  it("reports complete connected_load_va when all members are present, and omits it on a partial area slice", () => {
    const b = referenceDistribution();
    b.place("r1", "receptacle", { voltage: 120, load_va: 180 });
    b.place("r2", "receptacle", { voltage: 120, load_va: 180 });
    b.ok({ type: "create_service_link", linkId: "c1", sourceId: "l1", positions: [1], members: [{ elementId: "r1" }, { elementId: "r2" }] });

    expect(factsOf(b.head, "c1")).toMatchObject({ role: "branch circuit", source: "panel L1", positions: "slot 1", connected_load_va: 360 });

    const { r2: _removed, ...slicedElements } = b.head.elements;
    const sliced: ModelState = { ...b.head, elements: slicedElements };
    const slicedFacts = factsOf(sliced, "c1");
    expect(slicedFacts?.connected_load_va).toBeUndefined();
    expect(slicedFacts?.connected_load).toMatch(/partial area slice/i);

    // Upstream feeder to L1 is also partial when a downstream circuit member is missing from the slice.
    const feederFacts = factsOf(sliced, "f-l1");
    expect(feederFacts?.connected_load_va).toBeUndefined();
    expect(feederFacts?.connected_load).toMatch(/partial area slice/i);
  });

  it("omits connected_load_va on a feeder when the fed panel is outside the slice", () => {
    const b = referenceDistribution();
    const { h1: _removed, ...slicedElements } = b.head.elements;
    const sliced: ModelState = { ...b.head, elements: slicedElements };
    const feederFacts = factsOf(sliced, "f-h1");
    expect(feederFacts?.connected_load_va).toBeUndefined();
    expect(feederFacts?.connected_load).toMatch(/partial area slice/i);
  });

  it("does not report connected_load_va: 0 for HP-only motor circuits or understate their upstream feeder", () => {
    const b = referenceDistribution();
    b.ok({ type: "save_catalog_entry", entry: { ...E05, designator: "M.10", loadVa: 0, motorHp: 10, voltage: 480, poles: 3, loadClass: "motor" } });
    b.place("pump", "mech3", { voltage: 480, connection_type: "M.10" }, "P-1");
    b.ok({ type: "create_service_link", linkId: "c-pump", sourceId: "h1", members: [{ elementId: "pump" }] });

    // Also test a part-parameter HP-only motor (motor_hp, no connection type, no VA).
    const motorDef = loadType("Exhaust fan", "mechanical_equipment", 3);
    b.ok({
      type: "place_part",
      partId: "fan",
      typeId: "motor3",
      partType: { ...motorDef, instanceParams: [...motorDef.instanceParams, { name: "motor_hp", label: "Motor HP", kind: "number", unit: "hp", min: 0 }] },
      levelId: "lvl-1",
      position: { x: 2000, y: 2000 },
      mark: "EF-1",
      values: { voltage: 480, motor_hp: 5, load_va: 0 }, // Zero VA does not override unresolved HP.
    });
    b.ok({ type: "create_service_link", linkId: "c-fan", sourceId: "h1", members: [{ elementId: "fan" }] });

    // Add a regular 480 V load on H1 so the feeder carries both resolved VA and unresolved HP.
    b.place("heater", "mech3", { voltage: 480, load_va: 2400 }, "UH-1");
    b.ok({ type: "create_service_link", linkId: "c-heater", sourceId: "h1", members: [{ elementId: "heater" }] });

    const pumpFacts = factsOf(b.head, "c-pump");
    expect(pumpFacts?.connected_load_va).toBeUndefined();
    expect(pumpFacts?.connected_load).toBe("10 hp motor load (pass nec_edition to electrical.loads for motor table VA)");

    const fanFacts = factsOf(b.head, "c-fan");
    expect(fanFacts?.connected_load_va).toBeUndefined();
    expect(fanFacts?.connected_load).toBe("5 hp motor load (pass nec_edition to electrical.loads for motor table VA)");

    const heaterFacts = factsOf(b.head, "c-heater");
    expect(heaterFacts?.connected_load_va).toBe(2400);

    const feederFacts = factsOf(b.head, "f-h1");
    expect(feederFacts?.connected_load_va).toBeUndefined();
    expect(feederFacts?.connected_load).toBe("2400 VA + 15 hp motor load (pass nec_edition to electrical.loads for motor table VA)");
  });
});

describe("connected load evidence (#1145)", () => {
  it("propagates unrated devices to a feeder but counts an unused breaker as zero", () => {
    const b = referenceDistribution();
    b.place("r", "receptacle", { voltage: 120, load_va: 180 });
    b.ok({ type: "create_service_link", linkId: "known", sourceId: "l1", positions: [1], members: [{ elementId: "r" }] });
    b.ok({ type: "create_service_link", linkId: "unknown", sourceId: "l1", positions: [3], members: [] });
    expect(factsOf(b.head, "known")).toMatchObject({ connected_load_complete: true, connected_load_va: 180 });
    expect(factsOf(b.head, "unknown")).toMatchObject({ connected_load_complete: true, connected_load_va: 0 });
    expect(factsOf(b.head, "f-l1")).toMatchObject({ connected_load_complete: true, connected_load_va: 180 });
    b.place("unrated", "receptacle", { voltage: 120 });
    b.ok({ type: "add_link_members", linkId: "unknown", members: [{ elementId: "unrated" }] });
    for (const id of ["unknown", "f-l1"]) {
      const facts = factsOf(b.head, id);
      expect(facts).toMatchObject({ connected_load_complete: false, unquantified_loads: 1 });
      expect(facts?.connected_load_va).toBeUndefined();
    }
  });

  it("counts a directly assigned load with no circuits or a spare and still refuses an unrated device", () => {
    const b = referenceDistribution();
    const feeders = ["f-l1", "f-t1"];
    const expectUnknown = () => {
      for (const id of feeders) {
        const facts = factsOf(b.head, id);
        expect(facts).toMatchObject({ connected_load_complete: false, unquantified_loads: 1 });
        expect(facts?.connected_load_va).toBeUndefined();
      }
    };
    expectUnknown();
    b.ok({ type: "create_load", loads: [{ id: "direct", service: "power", servedBy: "l1", values: { va: 1200 } }] });
    for (const id of feeders) {
      expect(factsOf(b.head, id)).toMatchObject({ connected_load_complete: true, connected_load_va: 1200 });
    }
    b.ok({ type: "create_service_link", linkId: "unknown", sourceId: "l1", positions: [1], members: [], electrical: { ratingA: 20 } });
    for (const id of feeders) {
      expect(factsOf(b.head, id)).toMatchObject({ connected_load_complete: true, connected_load_va: 1200 });
    }
    b.place("unrated", "receptacle", { voltage: 120 });
    b.ok({ type: "add_link_members", linkId: "unknown", members: [{ elementId: "unrated" }] });
    expectUnknown();
  });

  it.each([true, false])("distinguishes an explicit type zero from a fallback default (entered=%s)", (entered) => {
    const b = referenceDistribution();
    const def = loadType("Equipment", "mechanical_equipment", 1);
    b.ok({
      type: "place_part", partId: "device", typeId: "custom",
      partType: {
        ...def,
        typeParams: def.instanceParams.filter((p) => p.name === "load_va"),
        instanceParams: def.instanceParams.filter((p) => p.name !== "load_va"),
        typeValues: entered ? { load_va: 0 } : {},
      },
      levelId: "lvl-1", position: { x: 2000, y: 2000 }, values: { voltage: 120 },
    });
    b.ok({ type: "create_service_link", linkId: "c", sourceId: "l1", positions: [1], members: [{ elementId: "device" }] });
    for (const id of ["c", "f-l1"]) {
      const facts = factsOf(b.head, id);
      expect(facts?.connected_load_complete).toBe(entered);
      expect(facts?.connected_load_va).toBe(entered ? 0 : undefined);
    }
  });

  it("retains an explicitly entered zero", () => {
    const b = referenceDistribution();
    b.place("r", "receptacle", { voltage: 120, load_va: 0 });
    b.ok({ type: "create_service_link", linkId: "c", sourceId: "l1", positions: [1], members: [{ elementId: "r" }] });
    expect(factsOf(b.head, "c")).toMatchObject({ connected_load_complete: true, connected_load_va: 0 });
  });
});
