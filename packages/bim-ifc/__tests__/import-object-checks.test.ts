// SPDX-License-Identifier: Apache-2.0
import { asElementId, importObjectCheckRows, importObjectSourceReads, landImport, planIfcImport, type ImportObjectCheck, type ModelState } from "@permitzip/bim-kernel";
import { readIfcSource } from "../src/import";
import { IfcText, hostModel } from "./i9-fixtures";

/** #2339: the receipt's class, storey, system and slab checks, read from IFC text and compared to the landed records. */
function land(text: string, model: ModelState) {
  const source = readIfcSource(text, { sourceId: "ver-1", label: "Checks", disciplines: ["architecture"], collectObjectEvidence: true });
  const plan = planIfcImport(source, { model, referenceId: "ref-1", sourceKey: "v1" });
  const landed = landImport(model, plan.records);
  const rows = importObjectCheckRows(plan, landed.model);
  const byName = (name: string) => rows.find((row) => row.name === name);
  const check = (name: string, field: ImportObjectCheck["field"]) => byName(name)?.objectChecks?.find((c) => c.field === field);
  return { source, plan, landed: landed.model, rows, byName, check };
}

function building(): { text: string } {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  t.wall("Level 1", "Wall A", [0, 0], 6000, 200, 3000);
  t.product("Level 1", "IFCSLAB", "Floor", [0, 0, -250], t.body([t.extrude(t.polygon([[0, 0], [6000, 0], [6000, 5000], [0, 5000]]), 250)]), ".FLOOR.");
  // Lowered by 300 below its level's floor: a slab whose top doesn't sit where a native slab on that level would.
  t.product("Level 1", "IFCSLAB", "Sunken slab", [8000, 0, -550], t.body([t.extrude(t.rect(2000, 2000, [1000, 1000]), 250)]), ".FLOOR.");
  const supply = t.system("Supply Air 1", "AIRCONDITIONING");
  const duct = t.product("Level 1", "IFCDUCTSEGMENT", "Duct 1", [0, 1000, 2800], t.body([t.extrude(t.rect(400, 300), 5000, t.axis3([0, 0, 0], [1, 0, 0], [0, 1, 0]))]), ".RIGIDSEGMENT.");
  t.assign(supply, [duct]);
  return { text: t.text() };
}

it("reads the class, one explicit storey and one direct system from the file", () => {
  const { source } = land(building().text, hostModel([]));
  const wall = source.products.find((p) => p.name === "Wall A");
  const duct = source.products.find((p) => p.name === "Duct 1");
  const storey = source.storeys.find((s) => s.name === "Level 1");
  expect(wall?.verifiedStoreyId).toBe(storey?.sourceId);
  expect(duct?.verifiedSystemId).toBe(source.groups.find((g) => g.name === "Supply Air 1")?.sourceId);
  expect(source.products.find((p) => p.name === "Floor")?.measuredSlabBody).toBe(true);
});

it("reports Preserved when the landed records keep the class, storey and system", () => {
  const { check } = land(building().text, hostModel([]));
  expect(check("Wall A", "class")).toMatchObject({ outcome: "preserved", sourceValue: { kind: "ifc-entity", value: "IfcWall" } });
  // A new level made from the storey carries its GlobalId.
  expect(check("Wall A", "storey")?.outcome).toBe("preserved");
  expect(check("Duct 1", "system")?.outcome).toBe("preserved");
  expect(check("Floor", "slab_thickness")).toMatchObject({ outcome: "preserved", sourceValue: { kind: "length", value: 250 } });
  expect(check("Floor", "slab_bottom")).toMatchObject({ outcome: "preserved", sourceValue: { kind: "length", value: -250 } });
  // A wall has no system or slab checks.
  expect(check("Wall A", "system")).toBeUndefined();
  expect(check("Wall A", "slab_bottom")).toBeUndefined();
});

it("reports a level matched only by name and height as Not carried, never as the storey", () => {
  const { check } = land(building().text, hostModel());
  expect(check("Wall A", "storey")).toMatchObject({ outcome: "not-carried", branchValue: null });
  expect(check("Wall A", "class")?.outcome).toBe("preserved");
});

it("reports a slab that lands at another height as Changed", () => {
  const { plan, landed, check } = land(building().text, hostModel());
  expect(check("Sunken slab", "slab_bottom")).toMatchObject({ outcome: "preserved", sourceValue: { value: -550 } });
  const level = landed.elements.L1;
  if (level?.kind !== "level") throw new Error("Missing imported level");
  const moved = importObjectCheckRows(plan, { ...landed, elements: { ...landed.elements, L1: { ...level, elevationMm: 75 } } });
  expect(moved.find((r) => r.name === "Sunken slab")?.objectChecks?.find((c) => c.field === "slab_bottom"))
    .toMatchObject({ outcome: "changed", sourceValue: { value: -550 }, branchValue: { value: -475 } });
});

it("refuses an ambiguous level name for a measurement but respects an explicit level id", () => {
  const { plan, landed } = land(building().text, hostModel());
  const level = landed.elements.L1;
  if (level?.kind !== "level") throw new Error("Missing level");
  const duplicate = { ...level, id: asElementId("also-L1"), elevationMm: 550 };
  const bottom = (elements: ModelState["elements"], name: string) =>
    importObjectCheckRows(plan, { ...landed, elements }).find((r) => r.name === name)?.objectChecks?.find((c) => c.field === "slab_bottom");
  const both = { ...landed.elements, [duplicate.id]: duplicate };
  expect(bottom(both, "Floor")).toMatchObject({ outcome: "not-carried", branchValue: null });
  expect(bottom(both, "Sunken slab")).toMatchObject({ outcome: "preserved", branchValue: { value: -550 } });
  const missing = { ...both };
  delete missing.L1;
  expect(bottom(missing, "Sunken slab")).toMatchObject({ outcome: "not-carried", branchValue: null });
});

it("leaves a storey stated twice, a system assigned twice and a sloped slab Unread", () => {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  const level2 = t.storey("Level 2", 3500);
  const wall = t.wall("Level 1", "Twice", [0, 0], 4000, 200, 3000);
  t.add("IFCRELCONTAINEDINSPATIALSTRUCTURE", `${t.guid()},$,$,$,(#${wall}),#${level2}`);
  const a = t.system("Supply A", "AIRCONDITIONING");
  const b = t.system("Supply B", "AIRCONDITIONING");
  const duct = t.product("Level 1", "IFCDUCTSEGMENT", "Shared duct", [0, 1000, 2800], t.body([t.extrude(t.rect(400, 300), 5000, t.axis3([0, 0, 0], [1, 0, 0], [0, 1, 0]))]), ".RIGIDSEGMENT.");
  t.assign(a, [duct]);
  t.assign(b, [duct]);
  t.product("Level 1", "IFCSLAB", "Ramp", [0, 6000, 0], t.body([t.extrude(t.polygon([[0, 0], [4000, 0], [4000, 3000], [0, 3000]]), 200, null, [0.2, 0, 1])]), ".FLOOR.");
  const { source, check } = land(t.text(), hostModel([]));
  expect(source.products.find((p) => p.name === "Twice")?.verifiedStoreyId).toBeUndefined();
  expect(source.products.find((p) => p.name === "Shared duct")?.verifiedSystemId).toBeUndefined();
  expect(check("Twice", "storey")).toMatchObject({ outcome: "unread", sourceValue: null });
  const ductSystem = check("Shared duct", "system");
  if (ductSystem) expect(ductSystem.outcome).toBe("unread");
  const prism = source.products.find((p) => p.name === "Ramp");
  if (!prism) throw new Error("Missing ramp source");
  expect(importObjectSourceReads(prism)).toMatchObject({ slabBottomMm: null, slabThicknessMm: null });
  const ramp = check("Ramp", "slab_bottom");
  if (ramp) expect(ramp.outcome).toBe("unread");
});

it("doesn't read storey or system evidence on an ordinary import", () => {
  const source = readIfcSource(building().text, { sourceId: "ver-1", label: "Checks", disciplines: ["architecture"] });
  expect(source.products.some((p) => p.verifiedStoreyId || p.verifiedSystemId || p.measuredSlabBody)).toBe(false);
});

it("does not mistake a deduplicated storey or an IFC site used as a level for one explicit building storey", () => {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  t.wall("Level 1", "Wall", [0, 0], 6000, 200, 3000);
  const text = t.text();
  const storey = land(text, hostModel([])).source.storeys[0]!;
  const duplicate = text.replace("DATA;", `DATA;\n#9001=IFCBUILDINGSTOREY('${storey.sourceId}',$,'Duplicate',$,$,$,$,$,.ELEMENT.,0.);`);
  const also = text.replace("ENDSEC;\nEND-ISO", `#9001=IFCBUILDINGSTOREY('${storey.sourceId}',$,'Duplicate',$,$,$,$,$,.ELEMENT.,0.);\nENDSEC;\nEND-ISO`);
  for (const file of [duplicate, also, text.replace("IFCBUILDINGSTOREY", "IFCSITE")]) {
    const { source, check } = land(file, hostModel());
    expect(source.products[0]?.verifiedStoreyId).toBeUndefined();
    expect(check("Wall", "storey")).toMatchObject({ outcome: "unread", sourceValue: null });
  }
});

it("keeps ambiguous, replaced and aggregate children out of exact object comparisons", () => {
  const text = building().text;
  const { plan, landed, byName } = land(text, hostModel([]));
  const wall = byName("Wall A")!;
  const original = landed.elements[wall.elementId]!;
  const changed = (other: typeof original) => importObjectCheckRows({ ...plan, objectEvidence: { total: 1, rows: [wall] } },
    { ...landed, elements: { ...landed.elements, [other.id]: other } });
  expect(changed({ ...original, id: asElementId("same-source") })).toEqual([]);
  expect(changed({ ...original, provenance: { source: "ver-1", ifcGlobalId: wall.sourceId, ifcReferenceId: "different-file" } } as typeof original)).toEqual([]);
  expect(importObjectCheckRows({ ...plan, objectEvidence: { total: 1, rows: [{ ...wall, sourceId: "child" }] } }, landed)).toEqual([]);
  const duplicate = text.replace("DATA;", `DATA;\n#9001=IFCWALL('${wall.sourceId}',$,'Duplicate',$,$,$,$,$,.STANDARD.);`);
  expect(land(duplicate, hostModel([])).byName("Wall A")).toBeUndefined();
});

it("requires the run's own linked file even when two references use the same version identifier", () => {
  const { plan, landed, byName } = land(building().text, hostModel([]));
  const duct = landed.elements[byName("Duct 1")!.elementId];
  if (duct?.kind !== "run_segment") throw new Error("Missing imported duct");
  const system = landed.elements[duct.systemId];
  if (system?.kind !== "mep_system") throw new Error("Missing imported system");
  const other = { ...system, provenance: { ...system.provenance, ifcReferenceId: "other-reference" } };
  const rows = importObjectCheckRows(plan, { ...landed, elements: { ...landed.elements, [system.id]: other } });
  expect(rows.find((r) => r.name === "Duct 1")?.objectChecks?.find((c) => c.field === "system"))
    .toMatchObject({ outcome: "not-carried", branchValue: null });
});

it("compares an actual IFC2X3 wall standard case as G-934 presents it", () => {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  t.wall("Level 1", "Wall A", [0, 0], 6000, 200, 3000);
  const text = t.text().replace("FILE_SCHEMA(('IFC4'));", "FILE_SCHEMA(('IFC2X3'));")
    .replace("=IFCWALL(", "=IFCWALLSTANDARDCASE(").replace(",$,.STANDARD.);", ",$);");
  const { byName, check } = land(text, hostModel());
  expect(byName("Wall A")?.entity).toBe("IfcWallStandardCase");
  expect(check("Wall A", "class")).toMatchObject({
    outcome: "changed", sourceValue: { value: "IfcWallStandardCase" }, branchValue: { value: "IfcWall" },
  });
});
