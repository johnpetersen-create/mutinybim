/** @jest-environment node */
import type { ModelState, Wall, WallCut } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportIfc } from "../src";
import { PROJECT } from "./a13a-ifc-support";

const recess = (id: string, over: object = {}): WallCut => ({ id, kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 500, topMm: 1500, depthMm: 100, ...over });

function exportWith(cuts: readonly WallCut[] | null) {
  const m = twoLevels();
  m.ok({ type: "create_element", kind: "wall", elementId: "w", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  const wall = m.head.elements.w as Wall;
  const model: ModelState = cuts ? { ...m.head, elements: { ...m.head.elements, w: { ...wall, cuts } } } : m.head;
  const { text, report } = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-23T00:00:00" });
  return { text, said: report.warnings.filter((w) => w.includes("recess")) };
}

describe("a wall with recesses in the IFC file", () => {
  it("says they aren't in the file, which holds the whole wall", () => {
    expect(exportWith([recess("a")]).said).toEqual(["w: its 1 recess (wall the model leaves out of its volume) is not in the file; the wall is written whole"]);
    expect(exportWith([recess("a"), recess("b", { fromMm: 3000, toMm: 3500 })]).said).toEqual(["w: its 2 recesses (wall the model leaves out of its volume) are not in the file; the wall is written whole"]);
  });

  it("says nothing for a wall without one, or whose recess isn't cut", () => {
    expect(exportWith(null).said).toEqual([]);
    expect(exportWith([recess("a", { depthMm: 199 })]).said).toEqual([]);
  });
});
