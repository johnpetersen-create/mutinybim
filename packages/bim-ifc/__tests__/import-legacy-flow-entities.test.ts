/**
 * @jest-environment node
 *
 * IFC2X3 had no IfcPipeSegment, IfcSanitaryTerminal or IfcValve occurrence:
 * a file writes the general entity (IfcFlowSegment, IfcFlowTerminal,
 * IfcFlowController…) and says what it is by its type object
 * (IfcPipeSegmentType, IfcSanitaryTerminalType, IfcValveType…). IFC4 made
 * each of those types an occurrence entity of its own. The reader took the
 * general entity as written, so a rainwater pipe typed IfcPipeSegmentType
 * stayed linked as "Risers can't be edited here yet". It now reads the
 * product as the entity its type names, and still knows the general one.
 */
import { checkImportedObject, importObjectCheckRows, landImport, planIfcImport } from "@permitzip/bim-kernel";
import { importIfc, readIfcSource } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

const IFC2X3 = (text: string) => text.replace("FILE_SCHEMA(('IFC4'));", "FILE_SCHEMA(('IFC2X3'));");

/** One 3 m vertical 100 mm pipe, written as an IFC2X3 IfcFlowSegment, typed by `typeEntity` when given. */
function onePipe(typeEntity?: string) {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const shape = t.body([t.extrude(t.circle(50), 3000)]);
  const pipe = t.product("Level 1", "IFCFLOWSEGMENT", "hwa afvoer", [500, 500, 0], shape);
  if (typeEntity) t.type(typeEntity, "04 Zink", [pipe]);
  return IFC2X3(t.text());
}

/** One 600 x 400 x 800 mm box written as an IFC2X3 IfcFlowTerminal typed by `typeEntity`. */
function oneTerminal(typeEntity: string) {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const shape = t.body([t.extrude(t.rect(600, 400), 800)]);
  const terminal = t.product("Level 1", "IFCFLOWTERMINAL", "Lavatory", [1000, 1000, 0], shape);
  t.type(typeEntity, "Lavatory 600", [terminal]);
  return IFC2X3(t.text());
}

const read = (text: string) => readIfcSource(text, { sourceId: "v1", label: "Other tool", disciplines: ["architecture"] }).products;
const plan = (text: string) => importIfc(text, { model: hostModel(), referenceId: "ref", sourceKey: "flow", sourceId: "v1", label: "Other tool", disciplines: ["architecture"] });

describe("importIfc: an IFC2X3 flow element whose type says what it is", () => {
  it("reads an IfcFlowSegment typed IfcPipeSegmentType as a pipe segment, still a flow segment", () => {
    const [p] = read(onePipe("IFCPIPESEGMENTTYPE"));
    expect(p?.entity).toBe("IfcPipeSegment");
    expect(p?.generalEntities).toContain("IfcFlowSegment");
  });

  it("doesn't call that pipe a riser", () => {
    const report = plan(onePipe("IFCPIPESEGMENTTYPE")).report;
    expect(report.classes.find((c) => c.label === "Risers")).toBeUndefined();
    expect(report.classes.find((c) => c.label === "Pipe")).toBeDefined();
  });

  it("keeps an IfcFlowSegment with no type, or a type that says nothing more, as written", () => {
    expect(read(onePipe())[0]?.entity).toBe("IfcFlowSegment");
    expect(read(onePipe("IFCFLOWSEGMENTTYPE"))[0]?.entity).toBe("IfcFlowSegment");
  });

  it("doesn't take a type that isn't a kind of the product's entity", () => {
    // A pump's type on a flow segment is a mistake in the file, not a pump.
    expect(read(onePipe("IFCPUMPTYPE"))[0]?.entity).toBe("IfcFlowSegment");
  });

  it("brings in an IfcFlowTerminal typed IfcSanitaryTerminalType as a plumbing fixture", () => {
    const result = plan(oneTerminal("IFCSANITARYTERMINALTYPE"));
    expect(result.records.filter((r) => r.kind === "part")).toHaveLength(1);
    expect(result.report.classes.find((c) => c.label === "Plumbing fixtures")).toMatchObject({ converted: 1, linked: [] });
  });

  it("reports the actual IFC2X3 terminal occurrence and keeps the inferred subtype for conversion only", () => {
    const model = hostModel([]);
    const source = readIfcSource(oneTerminal("IFCSANITARYTERMINALTYPE"), {
      sourceId: "ver-1", label: "Legacy terminal", disciplines: ["plumbing"], collectObjectEvidence: true,
    });
    expect(source.products[0]).toMatchObject({ entity: "IfcSanitaryTerminal", writtenEntity: "IfcFlowTerminal" });
    const proposal = planIfcImport(source, { model, referenceId: "ref", sourceKey: "legacy" });
    const landed = landImport(model, proposal.records).model;
    const [receipt] = importObjectCheckRows(proposal, landed);
    expect(receipt?.entity).toBe("IfcFlowTerminal");
    const element = receipt && landed.elements[receipt.elementId];
    if (element?.kind !== "part") throw new Error("Missing landed terminal");
    const check = checkImportedObject({ entity: "IfcFlowTerminal" }, element, landed)?.find((c) => c.field === "class");
    expect(check).toMatchObject({ sourceValue: { value: "IfcFlowTerminal" }, outcome: "changed" });
    expect(receipt?.objectChecks?.find((c) => c.field === "class")).toEqual(check);
  });

  it("maps both occurrences of one legacy diffuser type to the same native type", () => {
    const t = IfcText.start();
    t.storey("Level 1", 0);
    const box = t.body([t.extrude(t.rect(600, 600), 150)]);
    const left = t.product("Level 1", "IFCFLOWTERMINAL", "Supply A", [900, 900, 2500], box);
    const right = t.product("Level 1", "IFCFLOWTERMINAL", "Supply B", [4100, 900, 2500], box);
    t.type("IFCAIRTERMINALTYPE", "Ceiling diffuser", [left, right], "DIFFUSER");

    const { records } = plan(IFC2X3(t.text()));
    const parts = records.filter((r) => r.kind === "part");
    const types = records.filter((r) => r.kind === "part_type");
    expect(types).toHaveLength(1);
    expect(types[0]?.definition.category).toBe("air_terminal");
    expect(parts).toHaveLength(2);
    expect(new Set(parts.map((r) => r.typeId))).toEqual(new Set([types[0]?.id]));
  });

  it("leaves an IfcFlowTerminal typed only IfcDistributionElementType as written", () => {
    // Revit's IFC2X3 export types its plumbing fixtures this way: the file doesn't say what they are.
    expect(read(oneTerminal("IFCDISTRIBUTIONELEMENTTYPE"))[0]?.entity).toBe("IfcFlowTerminal");
  });
});
