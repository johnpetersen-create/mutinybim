// SPDX-License-Identifier: Apache-2.0
import { builtinFormTemplate, evaluateFormSchedule, fieldText, measureElement } from "@permitzip/bim-kernel";
import { referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

test("a spare keeps its breaker and poles without implying branch wiring", () => {
  const b = referenceDistribution();
  b.ok({ type: "create_service_link", linkId: "spare", sourceId: "l1", positions: [1], members: [], electrical: { ratingA: 20 } });
  b.ok({ type: "create_service_link", linkId: "reserved", sourceId: "l1", positions: [3, 5], description: "Reserved", members: [], electrical: { ratingA: 30 } });
  b.place("outlet", "receptacle", { voltage: 120, load_va: 180 });
  b.ok({ type: "create_service_link", linkId: "active", sourceId: "l1", positions: [2], members: [{ elementId: "outlet" }], electrical: { ratingA: 20 } });
  b.ok({ type: "create_service_link", linkId: "future", sourceId: "l1", positions: [4], description: "Future", members: [],
    electrical: { ratingA: 20, conductors: { sets: 1, material: "al", phaseSize: "10", groundSize: "10" } } });

  const rules = "nec-2023";
  const form = evaluateFormSchedule(b.head, { kind: "panel", elementId: "l1", template: builtinFormTemplate("panel"), rules });
  const [first, second] = form.grid.rows;
  // CKT, DESCRIPTION, NOTES, WIRE, TYPE, BKR, P. Even slots read right to left.
  expect(first?.slice(0, 7)).toEqual(["1", "SPARE", "", "", "", "20", "1"]);
  expect(second?.slice(0, 7)).toEqual(["3", "Reserved", "", "", "", "30", "2"]);
  expect(first?.slice(-7).reverse().slice(3)).toEqual(["2#12, #12 G", "CU", "20", "1"]);
  expect(second?.slice(-7).reverse().slice(3)).toEqual(["2#10, #10 G", "AL", "20", "1"]);

  for (const path of ["conductors", "wire", "wire_size", "material"]) {
    expect(fieldText(b.head.elements, "spare", path, { rules })).toBe("");
    expect(fieldText(b.head.elements, "f-h1", path, { rules })).not.toBe("");
  }
});

test("a run length alone does not add wire to a spare's takeoff", () => {
  const b = referenceDistribution();
  b.ok({ type: "create_service_link", linkId: "spare", sourceId: "l1", positions: [1], members: [], electrical: { ratingA: 20, lengthFt: 10 } });
  b.ok({ type: "create_service_link", linkId: "future", sourceId: "l1", positions: [2], members: [],
    electrical: { ratingA: 20, lengthFt: 10, conductors: { sets: 1, material: "cu", phaseSize: "10", neutralSize: "10", groundSize: "10" } } });

  const spare = measureElement(b.head.elements, b.el("spare"));
  expect(spare?.sizeGroup).toBeNull();
  expect(spare?.values).toEqual({ "qto.count": 1, "qto.length": 3.048 });
  const future = measureElement(b.head.elements, b.el("future"));
  expect(future?.sizeGroup).toBe("#10 CU");
  expect(future?.values["qto.conductor_length"]).toBeCloseTo(6.096);
  expect(future?.values["qto.ground_length"]).toBeCloseTo(3.048);
});
