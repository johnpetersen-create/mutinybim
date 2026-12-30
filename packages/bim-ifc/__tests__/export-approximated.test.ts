/** @jest-environment node */
// @mutinybim-bare-kernel
/**
 * #2155: the IFC writer names each element it writes other than as the model has it (`approximated`), as it decides:
 * a proxy, an adjusted predefined type, a placeholder body, no body, or a modelled solid as triangles. The same list is
 * on the export row, so the read and the file's answer can't disagree.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { exportIfc } from "../src";
import { reportIfc } from "../src/export";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { PROJECT_ID, TIME_STAMP, syntheticModel } from "./c5i-model";

const options = { project: { id: PROJECT_ID, name: "Synthetic kitchen" }, timeStamp: TIME_STAMP };

function withLostWallClass() {
  const model = syntheticModel();
  const wall = model.elements["wall-1"];
  if (wall?.kind !== "wall") throw new Error("Expected a fixture wall");
  const second = asElementId("wall-2");
  return {
    ...model,
    elements: {
      ...model.elements,
      [wall.id]: { ...wall, classId: "arch.wall" },
      [second]: { ...wall, id: second, classId: "arch.wall", start: { x: 0, y: 4000 }, end: { x: 8000, y: 4000 } },
    },
  };
}

test("names each wall written as a proxy for a class the host lacks, with why, and never a wall it writes as IfcWall", () => {
  const lost = exportIfc({ ...options, model: withLostWallClass() }).report;
  const walls = lost.approximated.filter((a) => a.elementId.startsWith("wall-"));
  expect(walls).toEqual([
    { elementId: "wall-1", ifcClass: "IfcBuildingElementProxy", kind: "proxy", why: 'wall-1: written as IfcBuildingElementProxy because class "arch.wall" is unavailable' },
    { elementId: "wall-2", ifcClass: "IfcBuildingElementProxy", kind: "proxy", why: 'wall-2: written as IfcBuildingElementProxy because class "arch.wall" is unavailable' },
  ]);
  // Every element named is in the file, under the class the file counts, sorted by id; a warning gives the same words.
  for (const a of lost.approximated) {
    expect(lost.globalIds[a.elementId]).toBeDefined();
    expect(lost.byEntity[a.ifcClass]).toBeGreaterThan(0);
  }
  const ids = lost.approximated.map((a) => a.elementId);
  expect(ids).toEqual([...ids].sort());
  for (const a of lost.approximated) expect(a.why.startsWith(`${a.elementId}: `)).toBe(true);
  // A part whose one solid is a box is written as that box: nothing approximated.
  expect(lost.approximated.some((a) => a.elementId === "ahu-1")).toBe(false);

  installFirstPartyAddOns();
  const typed = exportIfc({ ...options, model: withLostWallClass() }).report;
  expect(typed.byEntity.IfcWall).toBe(2);
  expect(typed.approximated.some((a) => a.elementId.startsWith("wall-"))).toBe(false);
});

test("the report-only run and the export row give the same list as the file's own report", () => {
  installFirstPartyAddOns();
  const model = withLostWallClass();
  const written = exportIfc({ ...options, model }).report;
  expect(reportIfc({ ...options, model }).report.approximated).toEqual(written.approximated);
  const row = exportTo("ifc", { model, project: options.project, timeStamp: TIME_STAMP, scope: { kind: "model" } }).row;
  expect(row.schema).toBe("IFC4X3_ADD2");
  expect(row.coverage).toEqual(written.coverage);
  expect(row.approximated).toEqual(written.approximated.map((a) => ({ elementId: a.elementId, entity: a.ifcClass, kind: a.kind, why: a.why })));
});

test("identifies the ordinary swing door simplified to a box in both reports", () => {
  installFirstPartyAddOns();
  const m = twoLevels("plain-door-ifc");
  m.ok({ type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", size: { thicknessMm: 150, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "D1", hostId: "w1", s: 3000, side: 1, size: { widthMm: 800, heightMm: 2032 } });
  const input = { ...options, model: m.head };
  const report = exportIfc(input).report;
  expect(report.approximated).toContainEqual(expect.objectContaining({ elementId: "d1", ifcClass: "IfcDoor", kind: "placeholder_body" }));
  expect(reportIfc(input).report.approximated).toEqual(report.approximated);
});

test("a placed part whose type is missing is named once as having no body; a planned one keeps its own warning only", () => {
  const model = syntheticModel();
  const ahu = model.elements[asElementId("ahu-1")];
  const fryer = model.elements[asElementId("fryer-1")];
  if (ahu?.kind !== "part" || fryer?.kind !== "part") throw new Error("Expected the fixture parts");
  const lost = asElementId("pt-gone");
  const report = exportIfc({ ...options, model: { ...model, elements: { ...model.elements, [ahu.id]: { ...ahu, typeId: lost }, [fryer.id]: { ...fryer, typeId: lost } } } }).report;
  // Without its type no class recognises it, so it is a proxy too; its lost body is named once beside that.
  expect(report.approximated.filter((a) => a.elementId === "ahu-1" && a.kind !== "proxy")).toEqual([
    { elementId: "ahu-1", ifcClass: "IfcBuildingElementProxy", kind: "no_body", why: "ahu-1: its part type pt-gone is not in the model, so it has no body in the file" },
  ]);
  expect(report.warnings.filter((w) => w.startsWith("ahu-1:") && w.includes("part type"))).toEqual(["ahu-1: its part type pt-gone is not in the model, so it has no body in the file"]);
  // A planned part has no body by design: no body is approximated, and its missing type is still said once.
  expect(report.approximated.some((a) => a.elementId === "fryer-1" && a.kind !== "proxy")).toBe(false);
  expect(report.warnings.filter((w) => w.startsWith("fryer-1:") && w.includes("part type"))).toEqual(["fryer-1: its part type pt-gone is not in the model"]);
});

test("names a wall written whole without its recesses, in the words of its warning", () => {
  installFirstPartyAddOns();
  const typed = withLostWallClass();
  const wall = typed.elements["wall-1"];
  if (wall?.kind !== "wall") throw new Error("Expected a fixture wall");
  const cuts = [{ id: "r", kind: "recess" as const, face: "left" as const, fromMm: 1000, toMm: 2000, bottomMm: 500, topMm: 1500, depthMm: 50 }];
  const input = { ...options, model: { ...typed, elements: { ...typed.elements, [wall.id]: { ...wall, cuts } } } };
  const report = exportIfc(input).report;
  const why = "wall-1: its 1 recess (wall the model leaves out of its volume) is not in the file; the wall is written whole";
  expect(report.approximated.filter((a) => a.kind === "without_recesses")).toEqual([{ elementId: "wall-1", ifcClass: "IfcWall", kind: "without_recesses", why }]);
  expect(report.warnings.filter((w) => w === why)).toHaveLength(1);
  expect(reportIfc(input).report.approximated).toEqual(report.approximated);
});
