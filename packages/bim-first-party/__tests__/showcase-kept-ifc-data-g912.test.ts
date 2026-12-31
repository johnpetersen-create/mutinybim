/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-912: a partition that came in from an IFC file, converted to a native wall, keeps every property set and
 * quantity set the file gave it, and the sheet's table is read from them.
 */
import { DEFAULT_PHASE_ID, executeCommand, ifcImportsOf, keptQuantitiesHold, keptSetsCurrent, keptSetsOf, sheetProof, validateModel, type ModelState } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { KEPT_IFC_DATA_SHOWCASE_SHEET, KEPT_IFC_DATA_WALL_ID } from "../src/seed/showcase-kept-ifc-data";
import { LEFT_OUT_JOINT_DUCT_ID, LEFT_OUT_JOINT_SHORT_ID } from "../src/seed/showcase-left-out-joint";

const model: ModelState = createShowcaseDemoModel("showcase-g912");

it("lands the imported partition as a native wall that keeps its file's sets, its quantities still current", () => {
  const wall = model.elements[KEPT_IFC_DATA_WALL_ID];
  expect(wall?.kind).toBe("wall");
  if (!wall) throw new Error("no wall");
  expect(Reflect.get(wall, "provenance")).toMatchObject({ ifcGlobalId: "2kEpT0dQX3x8vUa1Lr5wQe", source: "showcase-ifc-partition" });
  expect(keptSetsOf(wall, model.elements).map((s) => [s.name, s.kind, s.properties.length])).toEqual([
    ["Pset_ManufacturerTypeInformation", "properties", 2],
    ["Pset_WallCommon", "properties", 3],
    ["Pset_FieldData", "properties", 5],
    ["Qto_WallBaseQuantities", "quantities", 5],
  ]);
  expect(keptSetsCurrent(wall, model.elements)).toBe(true);
});

it("keeps its quantities current when its level is renamed, as the table's note says", () => {
  // The wall and the levels alone: other things on that level are locked, or governed by a decision.
  const elements = Object.fromEntries(Object.entries(model.elements).filter(([id, e]) => e.kind === "level" || id === KEPT_IFC_DATA_WALL_ID));
  const alone: ModelState = { ...model, elements, connections: [] };
  const level = Object.values(elements).find((e) => e.kind === "level" && e.name === elements[KEPT_IFC_DATA_WALL_ID]?.partition?.level);
  if (!level) throw new Error("the wall is on no level");
  const renamed = executeCommand(alone, { type: "update_level", levelId: level.id, name: "Ground floor" });
  if (!renamed.ok) throw new Error(JSON.stringify(renamed.error));
  const wall = renamed.model.elements[KEPT_IFC_DATA_WALL_ID];
  if (!wall) throw new Error("no wall");
  expect(wall.partition?.level).toBe("Ground floor");
  expect(keptSetsCurrent(wall, renamed.model.elements)).toBe(true);
  expect(JSON.stringify(model.elements["view-g912-kept-ifc-data"])).toContain("Renaming its level, or changing its group, phase or construction stage, is no edit of it.");
});

it("keeps its quantities when it is given a phase, as the table's note says", () => {
  const demolished = executeCommand(model, { type: "demolish_elements", ids: [KEPT_IFC_DATA_WALL_ID], phaseId: DEFAULT_PHASE_ID });
  if (!demolished.ok) throw new Error(JSON.stringify(demolished.error));
  const wall = demolished.model.elements[KEPT_IFC_DATA_WALL_ID];
  if (!wall) throw new Error("no wall");
  expect(keptQuantitiesHold(wall, demolished.model.elements)).toBe(true);
  // The strict check still sees that something was changed on it.
  expect(keptSetsCurrent(wall, demolished.model.elements)).toBe(false);
});

it("puts G-912 in the sheet list with the table of the wall's kept data on it", () => {
  const sheet = model.elements[KEPT_IFC_DATA_SHOWCASE_SHEET];
  expect(sheet).toMatchObject({ kind: "sheet", number: "G-912" });
  expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-912")).toHaveLength(1);
  const table = model.elements["view-g912-kept-ifc-data"];
  const rows = Reflect.get(Reflect.get(Reflect.get(Reflect.get(table ?? {}, "props") ?? {}, "scheduleV2") ?? {}, "source") ?? {}, "rows") as Record<string, string>[];
  expect(rows).toHaveLength(15);
  expect(rows).toContainEqual({ set: "Pset_FieldData", kind: "Property set", property: "TransmissionLoss", form: "Table", value: "125 Hz → 36; 500 Hz → 48; 2000 Hz → 56" });
  expect(rows).toContainEqual({ set: "Pset_FieldData", kind: "Property set", property: "InstallTolerance", form: "Range", value: "-3 to 3 mm" });
  expect(rows).toContainEqual({ set: "Qto_WallBaseQuantities", kind: "Quantity set", property: "NetSideArea", form: "Quantity (area)", value: "11.148 m2" });
});

it("shows which file it was imported from, read from the record the import left", () => {
  expect(ifcImportsOf(model.elements)).toHaveLength(1);
  const table = model.elements["view-g912-ifc-import"];
  const rows = Reflect.get(Reflect.get(Reflect.get(Reflect.get(table ?? {}, "props") ?? {}, "scheduleV2") ?? {}, "source") ?? {}, "rows") as Record<string, string>[];
  expect(rows).toEqual([
    { fact: "Linked model", value: "Partition from another tool" },
    { fact: "Schema", value: "IFC4" },
    { fact: "Digest (SHA-384)", value: expect.stringMatching(/^sha384:[0-9a-f]{24}…$/) },
    { fact: "Link moved by", value: "-200 m, 250 m, 0 m, turned 0°" },
    { fact: "Storeys went on", value: "Level 1" },
    { fact: "Objects still here", value: "1" },
  ]);
});

it("shows an imported duct whose short neighbour stays linked, its own quantities still current", () => {
  const duct = model.elements[LEFT_OUT_JOINT_DUCT_ID];
  expect(duct).toMatchObject({ kind: "run_segment", links: {} });
  expect(model.elements[LEFT_OUT_JOINT_SHORT_ID]).toBeUndefined();
  expect(duct && keptQuantitiesHold(duct, model.elements)).toBe(true);
  const rows = Reflect.get(Reflect.get(Reflect.get(Reflect.get(model.elements["view-g912-left-out-joint"] ?? {}, "props") ?? {}, "scheduleV2") ?? {}, "source") ?? {}, "rows");
  expect(rows).toEqual([
    { fact: "Length in the file", value: "3000 mm" },
    { fact: "Joined to the short piece", value: "No, left open" },
    { fact: "Quantities still current", value: "Yes" },
  ]);
});

it("leaves the model valid", () => {
  const issues = validateModel(model).filter((i) => i.elementIds?.some((id) => id === KEPT_IFC_DATA_WALL_ID || id === LEFT_OUT_JOINT_DUCT_ID || id.includes("g912")));
  expect(issues).toEqual([]);
  expect(sheetProof(model, KEPT_IFC_DATA_SHOWCASE_SHEET).findings).toEqual([]);
});
