/**
 * @jest-environment node
 *
 * An IfcCovering's predefined type says what it is: a ceiling, flooring,
 * cladding, insulation, a coping. One with none set, on itself or on its type,
 * says nothing, and the importer took every such covering as a ceiling: floor
 * tiles, facade insulation, flashings, wall tiles and sills went through the
 * ceiling rule, and a strip of wall tiles came in as a ceiling. A covering
 * with no predefined type is no ceiling: no class takes it, so it comes in as
 * a generic model, a box of its size that keeps its entity; one whose type
 * says CEILING is still a ceiling.
 */
import type { BimElement } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

const ofKind = <K extends BimElement["kind"]>(els: readonly BimElement[], kind: K) => els.filter((e): e is Extract<BimElement, { kind: K }> => e.kind === kind);

/** One flat 4 m x 3 m board, 10 mm thick, 1.2 m above Level 1: the shape a ceiling would come in from. */
function oneBoard(predefined: string, typed?: string) {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const shape = t.body([t.extrude(t.polygon([[0, 0], [4000, 0], [4000, 3000], [0, 3000]]), 10, t.axis3([0, 0, 1200]))]);
  const board = t.product("Level 1", "IFCCOVERING", "wandtegelwerk", [0, 0, 0], shape, predefined);
  if (typed) t.type("IFCCOVERINGTYPE", "Board", [board], typed);
  return importIfc(t.text(), { model: hostModel(), referenceId: "ref", sourceKey: "cov", sourceId: "v1", label: "Other tool", disciplines: ["architecture"] });
}

describe("importIfc: a covering with no predefined type", () => {
  it.each([
    ["left out", "$"],
    ["NOTDEFINED", ".NOTDEFINED."],
  ])("isn't taken as a ceiling when its predefined type is %s: it comes in as a generic box", (_name, predefined) => {
    const plan = oneBoard(predefined);
    expect(ofKind(plan.records, "ceiling")).toEqual([]);
    expect(plan.report.classes.find((c) => c.label === "Ceilings")).toBeUndefined();
    expect(plan.report.classes.find((c) => c.classId === "gen.generic_model")).toMatchObject({ converted: 1, linked: [] });
    expect(ofKind(plan.records, "part_type").map((t) => t.definition.source)).toEqual([{ kind: "ifc", entity: "IfcCovering", exportClass: { occurrence: predefined === "$" ? null : "NOTDEFINED", type: "NOTDEFINED" }, typeName: "wandtegelwerk", boundingBoxGeometry: true }]);
  });

  it("is a ceiling when its type says CEILING", () => {
    const plan = oneBoard(".NOTDEFINED.", "CEILING");
    expect(ofKind(plan.records, "ceiling")).toHaveLength(1);
    expect(plan.report.classes.find((c) => c.label === "Ceilings")).toEqual({ classId: "arch.ceiling", label: "Ceilings", converted: 1, linked: [] });
  });

  it("is still a ceiling when it says CEILING itself", () => {
    const plan = oneBoard(".CEILING.");
    expect(ofKind(plan.records, "ceiling")).toHaveLength(1);
  });
});
