/** @jest-environment node */
import { asElementId, builtinRegistryBuilder, pipeRow, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readStep } from "../src";
import { syntheticModel, PROJECT_ID, TIME_STAMP } from "./c5i-model";
import { ofType, ref, refs, text } from "./a13a-ifc-support";
import { IfcText, hostModel } from "./i9-fixtures";

it.each([
  [{ shape: "rect", width: 12 * 25.4, height: 8 * 25.4 }, "304.8x203.2 mm Supply Air 1", { NominalDiameterOrWidth: 304.8, NominalHeight: 203.2 }],
  [{ shape: "rect", width: 400, height: 300 }, "400x300 mm Supply Air 1", { NominalDiameterOrWidth: 400, NominalHeight: 300 }],
  [{ shape: "round", diameter: 250 }, "250 mm round Supply Air 1", { NominalDiameterOrWidth: 250 }],
  [{ shape: "oval", width: 500, height: 200 }, "500x200 mm oval Supply Air 1", { NominalDiameterOrWidth: 500, NominalHeight: 200 }],
] satisfies [RunSize, string, Record<string, number>][])("exports %j with a name and standard dimensions", (size, name, expected) => {
  const run: RunSegment = { id: asElementId("sample-run"), kind: "run_segment", version: 1, authoredRev: {},
    domain: "duct", systemId: asElementId("sys-sa"), levelId: asElementId("lvl-1"),
    start: { x: 0, y: 0, z: 1000 }, end: { x: 2000, y: 0, z: 1000 }, size, flow: 2000, links: {}, branches: [] };
  const out = exportIfc({ model: syntheticModel([run]), project: { id: PROJECT_ID, name: "Synthetic runs" }, timeStamp: TIME_STAMP });
  const file = readStep(out.text);
  const entity = ofType(file, "IFCDUCTSEGMENT").find((e) => text(e, 0) === out.report.globalIds[run.id]);
  if (!entity) throw new Error("Missing run");
  expect(text(entity, 2)).toBe(name);
  const setIds = ofType(file, "IFCRELDEFINESBYPROPERTIES").filter((r) => refs(r, 4).includes(entity.id)).map((r) => ref(r, 5));
  const set = setIds.map((id) => file.entities.get(id)).find((e) => text(e, 2) === "Pset_DuctSegmentTypeCommon");
  if (!set) throw new Error("Missing duct dimensions");
  const props = refs(set, 4).map((id) => file.entities.get(id));
  expect(Object.fromEntries(props.map((p) => {
    const value = p?.args[2];
    expect(value?.kind === "typed" ? value.type : null).toBe("IFCPOSITIVELENGTHMEASURE");
    return [text(p, 0), value?.kind === "typed" && value.value.kind === "number" ? value.value.value : null];
  }))).toEqual(expected);
  // Dimension values use the file's project length unit, millimetres.
  expect(ofType(file, "IFCSIUNIT").some((u) => text(u, 1) === "LENGTHUNIT" && text(u, 2) === "MILLI" && text(u, 3) === "METRE")).toBe(true);
});

it("exports material and nominal dimensions for a pipe with no mapped field or system", () => {
  const model = syntheticModel();
  const original = model.elements["duct-1"];
  if (original?.kind !== "run_segment") throw new Error("Missing fixture run");
  const pipe: RunSegment = { ...original, domain: "pipe", systemId: asElementId("missing"), size: { shape: "pipe", nominalMm: 50.8, material: "copper", spec: "type_l" } };
  const second: RunSegment = { ...pipe, id: asElementId("second-pipe") };
  const out = exportIfc({ model: { ...model, elements: { ...model.elements, [pipe.id]: pipe, [second.id]: second } },
    project: { id: PROJECT_ID, name: "Synthetic pipe" }, timeStamp: TIME_STAMP });
  const file = readStep(out.text);
  const entity = ofType(file, "IFCPIPESEGMENT").find((e) => text(e, 0) === out.report.globalIds[pipe.id]);
  if (!entity) throw new Error("Missing pipe");
  expect(text(entity, 2)).toMatch(/^50.8 mm /);
  const sets = ofType(file, "IFCRELDEFINESBYPROPERTIES").filter((r) => refs(r, 4).includes(entity.id))
    .map((r) => file.entities.get(ref(r, 5)));
  expect(sets.some((set) => text(set, 2) === "Pset_DuctSegmentTypeCommon")).toBe(false);
  const dimensions = sets.find((set) => text(set, 2) === "MutinyBIM_Run");
  if (!dimensions) throw new Error("Missing pipe dimensions");
  const props = refs(dimensions, 4).map((id) => file.entities.get(id));
  expect(props.find((p) => text(p, 0) === "diameter")?.args[2]).toEqual({ kind: "typed", type: "IFCPOSITIVELENGTHMEASURE", value: { kind: "number", value: 50.8 } });
  expect(props.find((p) => text(p, 0) === "material")?.args[2]).toEqual({ kind: "typed", type: "IFCLABEL", value: { kind: "string", value: "copper" } });
  expect(props.find((p) => text(p, 0) === "spec")?.args[2]).toEqual({ kind: "typed", type: "IFCLABEL", value: { kind: "string", value: "type_l" } });
  const standard = sets.find((set) => text(set, 2) === "Pset_PipeSegmentTypeCommon");
  if (!standard) throw new Error("Missing standard pipe dimensions");
  const nominal = file.entities.get(refs(standard, 4)[0] ?? -1);
  expect(text(nominal, 0)).toBe("NominalDiameter");
  expect(nominal?.args[2]).toEqual({ kind: "typed", type: "IFCPOSITIVELENGTHMEASURE", value: { kind: "number", value: 50.8 } });
  const relations = ofType(file, "IFCRELASSOCIATESMATERIAL");
  expect(relations).toHaveLength(1);
  const relation = relations[0]!;
  expect(refs(relation, 4)).toHaveLength(2);
  expect(refs(relation, 4)).toContain(entity.id);
  const material = file.entities.get(ref(relation, 5));
  expect(material?.type).toBe("IFCMATERIAL");
  expect(text(material, 0)).toBe("Copper tube, type L");
});

function foreignCopperPipe(outsideMm: number, source: "property" | "outside diameter", label = "Copper - Type L", storedSpec?: string, storedMaterial?: string) {
  const t = IfcText.start("ft");
  const storey = "Level 1";
  t.storey(storey, 0);
  const body = t.body([t.extrude(t.circle(outsideMm / 2 / 304.8), 5, t.axis3([0, 0, 0], [1, 0, 0], [0, 1, 0]))]);
  const pipe = t.product(storey, "IFCPIPESEGMENT", "Cold-water run", [0, 0, 5], body, ".RIGIDSEGMENT.");
  t.assign(t.system("Domestic Cold Water", "DOMESTICCOLDWATER"), [pipe]);
  const material = t.add("IFCMATERIAL", `'${label}',$,$`);
  if (storedSpec || storedMaterial) t.pset("MutinyBIM_Run", [pipe], {
    ...(storedSpec ? { spec: storedSpec } : {}),
    ...(storedMaterial ? { material: storedMaterial } : {}),
  });
  t.add("IFCRELASSOCIATESMATERIAL", `${t.guid()},$,$,$,(#${pipe}),#${material}`);
  if (source === "property") {
    // The file uses feet. One inch nominal is 1/12 ft and Type L has a 1⅛-inch (28.575 mm) OD.
    const nominal = t.add("IFCPROPERTYSINGLEVALUE", "'NominalDiameter',$,IFCPOSITIVELENGTHMEASURE(0.083333333333333333),$");
    const set = t.add("IFCPROPERTYSET", `${t.guid()},$,'Pset_PipeSegmentTypeCommon',$,(#${nominal})`);
    t.add("IFCRELDEFINESBYPROPERTIES", `${t.guid()},$,$,$,(#${pipe}),#${set}`);
  }
  const input = t.text();
  if (storedSpec || storedMaterial) expect(input).toContain("MutinyBIM_Run");
  else expect(input).not.toContain("MutinyBIM_Run");
  return importIfc(input, { model: hostModel(), referenceId: "ref", sourceKey: "external", sourceId: "external", label: "External pipe", disciplines: ["plumbing"] });
}

it.each(["property", "outside diameter"] as const)("imports a foreign copper pipe using its %s", (source) => {
  const plan = foreignCopperPipe(source === "property" ? 28.575 : 22.225, source);
  expect(plan.report.pipeSizeReview?.total ?? 0).toBe(0);
  const converted = plan.records.find((e) => e.kind === "run_segment");
  const expectedNominalMm = source === "property" ? 25.4 : 19.05;
  expect(converted?.size).toEqual({ shape: "pipe", material: "copper", spec: "type_l", nominalMm: expect.closeTo(expectedNominalMm, 8) });
});

it.each([
  ["K", "type_k", 1.651],
  ["L", "type_l", 1.143],
  ["M", "type_m", 0.813],
] as const)("preserves the Type %s wall at the same ¾-inch copper outside diameter", (type, spec, wallMm) => {
  const plan = foreignCopperPipe(22.225, "outside diameter", `Copper - Type ${type}`);
  const size = plan.records.find((e) => e.kind === "run_segment")?.size;
  if (size?.shape !== "pipe") throw new Error("Missing editable pipe");
  expect(size.spec).toBe(spec);
  expect(pipeRow(size)).toMatchObject({ odMm: 22.225, wallMm });
});

it("keeps a named product even when a stored material is present without a spec", () => {
  const plan = foreignCopperPipe(22.225, "outside diameter", "Copper - Type K", undefined, "copper");
  const size = plan.records.find((e) => e.kind === "run_segment")?.size;
  if (size?.shape !== "pipe") throw new Error("Missing editable pipe");
  expect(pipeRow(size)).toMatchObject({ odMm: 22.225, wallMm: 1.651 });
  expect(size.spec).toBe("type_k");
});

it("keeps the native default implicit when its material and readable product agree", () => {
  const plan = foreignCopperPipe(22.225, "outside diameter", "Copper - Type L", undefined, "copper");
  const size = plan.records.find((e) => e.kind === "run_segment")?.size;
  if (size?.shape !== "pipe") throw new Error("Missing editable pipe");
  expect(pipeRow(size)).toMatchObject({ odMm: 22.225, wallMm: 1.143 });
  expect(size.spec).toBeUndefined();
});

it.each([
  ["copper", "type_l"],
  ["pvc", undefined],
] as const)("keeps Type K linked when the stored product disagrees (%s, %s)", (material, spec) => {
  const conflict = foreignCopperPipe(22.225, "outside diameter", "Copper - Type K", spec, material);
  expect(conflict.records.some((e) => e.kind === "run_segment")).toBe(false);
  expect(conflict.report.classes.flatMap((c) => c.linked)).toContainEqual({ reason: "its material labels disagree", count: 1 });
});

it("keeps conflicting and unrecognized copper spec labels linked", () => {
  const conflict = foreignCopperPipe(22.225, "outside diameter", "Copper - Type K", "type_l");
  expect(conflict.records.some((e) => e.kind === "run_segment")).toBe(false);
  expect(conflict.report.classes.flatMap((c) => c.linked)).toContainEqual({ reason: "its material labels disagree", count: 1 });
  const unknown = foreignCopperPipe(22.225, "outside diameter", "Copper + Type K");
  expect(unknown.records.some((e) => e.kind === "run_segment")).toBe(false);
});

it("keeps a one-inch nominal property on a ¾-inch Type L body linked instead of widening or silently resizing it", () => {
  // This same 22.225 mm sweep identifies ¾-inch tubing only when no nominal is stated.
  const plan = foreignCopperPipe(22.225, "property");
  expect(plan.records.some((e) => e.kind === "run_segment")).toBe(false);
  expect(plan.report.classes.flatMap((c) => c.linked)).toContainEqual({
    reason: "its stated nominal diameter doesn't match how wide the file draws it", count: 1,
  });
  expect(plan.report.pipeSizeReview?.total ?? 0).toBe(0);
});

it("imports a storm pipe with its registered pack material", () => {
  const model = syntheticModel();
  const run = model.elements["duct-1"];
  const system = model.elements["sys-gw"];
  if (run?.kind !== "run_segment" || system?.kind !== "mep_system") throw new Error("Missing fixture run or system");
  const storm = { ...system, name: "Storm (site)", systemKind: "civil.storm" };
  const pipe: RunSegment = { ...run, domain: "pipe", systemId: storm.id, links: {}, size: { shape: "pipe", nominalMm: 304.8, material: "pe", materialId: "civil.rcp" } };
  const out = exportIfc({ model: { ...model, elements: { ...model.elements, [pipe.id]: pipe, [storm.id]: storm } },
    project: { id: PROJECT_ID, name: "Storm pipe" }, timeStamp: TIME_STAMP });
  const file = readStep(out.text);
  expect(ofType(file, "IFCPIPESEGMENT").some((e) => text(e, 8) === "CULVERT")).toBe(true);
  expect(ofType(file, "IFCMATERIAL").some((e) => text(e, 0) === "Reinforced concrete pipe")).toBe(true);
  const plan = importIfc(out.text, { model: hostModel(), referenceId: "ref", sourceKey: "storm", sourceId: "storm", label: "Storm pipe", disciplines: ["civil"] });
  const id = plan.converted.get(out.report.globalIds[pipe.id]!);
  expect(plan.records.find((e) => e.id === id)).toMatchObject({ kind: "run_segment", domain: "pipe", size: pipe.size });

  const missingMaterial = out.text.replaceAll("'civil.rcp'", "'uninstalled.rcp'");
  const missing = importIfc(missingMaterial, { model: hostModel(), referenceId: "ref", sourceKey: "storm", sourceId: "storm", label: "Storm pipe", disciplines: ["civil"] });
  expect(missing.converted.has(out.report.globalIds[pipe.id]!)).toBe(false);
  expect(missing.report.classes.flatMap((c) => c.linked)).toContainEqual({
    reason: 'no material or product in this model matches its material "uninstalled.rcp"', count: 1,
  });
});

it.each([0, -100])("omits a nonpositive dimension (%s) from positive-length properties", (width) => {
  const model = syntheticModel();
  const original = model.elements["duct-1"];
  if (original?.kind !== "run_segment") throw new Error("Missing fixture run");
  const run: RunSegment = { ...original, size: { shape: "rect", width, height: 300 } };
  const out = exportIfc({ model: { ...model, elements: { ...model.elements, [run.id]: run } },
    project: { id: PROJECT_ID, name: "Synthetic invalid dimension" }, timeStamp: TIME_STAMP });
  const file = readStep(out.text);
  const dimensions = ofType(file, "IFCPROPERTYSINGLEVALUE").filter((p) => text(p, 0) === "NominalDiameterOrWidth");
  expect(dimensions).toHaveLength(0);
  const height = ofType(file, "IFCPROPERTYSINGLEVALUE").find((p) => text(p, 0) === "NominalHeight");
  expect(height?.args[2]).toEqual({ kind: "typed", type: "IFCPOSITIVELENGTHMEASURE", value: { kind: "number", value: 300 } });
});

it("honours a caller registry without the default provider's dimension mappings", () => {
  const out = exportIfc({ model: syntheticModel(), registry: builtinRegistryBuilder().build(),
    project: { id: PROJECT_ID, name: "Custom registry" }, timeStamp: TIME_STAMP });
  const file = readStep(out.text);
  const names = ofType(file, "IFCPROPERTYSET").map((p) => text(p, 2));
  expect(names).not.toContain("Pset_DuctSegmentTypeCommon");
  expect(names).toContain("MutinyBIM_Run");
});
