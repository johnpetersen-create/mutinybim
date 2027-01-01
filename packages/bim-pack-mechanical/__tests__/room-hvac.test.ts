/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from "@permitzip/bim-kernel";
import { K15Model, lib } from "../../bim-kernel/__tests__/k15-fixtures";
import { roomHVAC, roomTerminalsRead } from "../src/airflow/room-terminals";

const area = "mechanical.effective_area";
const temperature = "mechanical.supply_temperature";
const dims = { "mechanical.clear_width": 200, "mechanical.clear_depth": 350 };

function office() {
  const m = new K15Model();
  const levelId = "lvl-1";
  const outline = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }];
  m.ok({ type: "create_space", spaces: [
    { spaceId: "room", levelId, number: "101", name: "Office", outline, ceilingHeightMm: 2700 },
  ] });
  m.place("s", lib("builtin:supply-diffuser-24@1"), 1000, 1800, 2700, "SD", 90);
  m.place("r", lib("builtin:return-grille-24@1"), 2200, 1800, 2700, "RG");
  m.place("e", lib("builtin:exhaust-grille-12@1"), 3200, 1800, 2700, "EG");
  m.place("unit", lib("builtin:rtu-5-ton@3"), 6500, 1800, 3400, "RTU");
  for (const [id, airflow] of [["s", 300], ["r", 220], ["e", 80]] as const) {
    m.ok({ type: "set_parameters", id, scope: "instance", values: { airflow } });
  }
  const set = (id: string, values: Record<string, number | null>) =>
    m.ok({ type: "set_element_values", elementIds: [id], values });
  set("s", dims);
  set("r", dims);
  set("e", { [area]: 0.04 });
  set("unit", { [temperature]: 13 });
  return { m, set, read: () => roomHVAC(m.head, "room") };
}

test("reads authored openings, a serving unit and its outdoor flow through a complete read", () => {
  const { m, read } = office();
  m.ok({ type: "create_zone", zoneId: "zone", purpose: "thermal", name: "Serving", spaceIds: ["room"], servedBy: "unit" });
  const before = canonicalJson(m.head);
  const hvac = read();
  expect(hvac.issues).toEqual([]);
  expect(hvac.modelTerminals).toEqual([
    { id: "e", clearSizeM: [0.2, 0.2] },
    { id: "r", clearSizeM: [0.2, expect.closeTo(0.35, 9)] },
    { id: "s", clearSizeM: [expect.closeTo(0.35, 9), 0.2], temperatureK: 286.15 },
  ]);
  const source = hvac.sources.find(row => row.id === "s");
  expect(source).toMatchObject({ handlerId: "unit", temperatureSource: "unit." + temperature });
  expect(source?.supplyM3s).toBeCloseTo(0.94389, 5);
  expect(source?.outdoorM3s).toBeCloseTo(0.18878, 5);
  expect(hvac.sources[0]?.openingSource).toContain("equivalent square");
  expect(hvac.sources[0]?.handlerId).toBeUndefined();
  expect(roomTerminalsRead.run(m.head, { spaceId: "room" }, { complete: true, holdsAll: () => true })).toMatchObject({ hvac });
  expect(canonicalJson(m.head)).toBe(before);
});

test("service links supply equipment data and downstream supply conditions take precedence", () => {
  const { m, set, read } = office();
  expect(read().modelTerminals).toBeUndefined();
  m.ok({ type: "create_service_link", linkId: "link", adapter: "mechanical", sourceId: "unit", sourcePort: "supply",
    members: [{ elementId: "s", connector: "neck" }], design: { mechanical: { flowCfm: 300 } } });
  expect(read().modelTerminals?.find(t => t.id === "s")?.temperatureK).toBe(286.15);
  set("s", { [temperature]: 16 });
  expect(read().modelTerminals?.find(t => t.id === "s")?.temperatureK).toBe(289.15);
  expect(read().sources.find(t => t.id === "s")).toMatchObject({ handlerId: "unit", temperatureSource: "s." + temperature });
});

test("refuses ambiguous service and missing or conflicting project facts without substituting plate or neck sizes", () => {
  const { m, set, read } = office();
  m.place("second", lib("builtin:rtu-5-ton@3"), 9000, 1800, 3400, "Other");
  m.ok({ type: "create_zone", zoneId: "a", purpose: "thermal", name: "First", spaceIds: ["room"], servedBy: "unit" });
  m.ok({ type: "create_zone", zoneId: "b", purpose: "ventilation", name: "Second", spaceIds: ["room"], servedBy: "second" });
  set("s", { [area]: 0.03 });
  set("r", { "mechanical.clear_width": 900 });
  set("e", { [area]: null });
  const result = read();
  expect(result.modelTerminals).toBeUndefined();
  expect(result.issues.join(" ")).toMatch(/several possible handlers/);
  expect(result.issues.join(" ")).toMatch(/conflicting clear/);
  expect(result.issues.join(" ")).toMatch(/within the ceiling plate/);
  expect(result.issues.join(" ")).toMatch(/e needs both/);
});

test("reads a documented equipment temperature in Fahrenheit and rejects conflicting conditions", () => {
  const { m, set, read } = office();
  m.ok({ type: "create_zone", zoneId: "zone", purpose: "thermal", name: "Serving", spaceIds: ["room"], servedBy: "unit" });
  set("unit", { [temperature]: null });
  const unit = m.part("unit");
  const type = m.head.elements[unit.typeId];
  if (type?.kind !== "part_type") throw Error("Missing unit type");
  const def = type.definition;
  m.head = { ...m.head, elements: { ...m.head.elements, [type.id]: { ...type, definition: {
    ...def, typeValues: { ...def.typeValues, supply_temp_f: 59 },
    typeParams: [...def.typeParams, { name: "supply_temp_f", label: "Discharge °F", kind: "number" }],
  } } } };
  expect(read().modelTerminals?.find(t => t.id === "s")?.temperatureK).toBeCloseTo(288.15);
  set("unit", { [temperature]: 10 });
  expect(read().issues.join(" ")).toMatch(/Reconcile/);
  expect(read().modelTerminals).toBeUndefined();
});
