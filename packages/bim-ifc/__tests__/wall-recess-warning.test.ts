/** @jest-environment node */
import type { ModelState, Wall, WallCut } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportIfc, readStep } from "../src";
import { PROJECT, ofType } from "./a13a-ifc-support";

const recess = (id: string, over: object = {}): WallCut => ({ id, kind: "recess", face: "left", fromMm: 1000, toMm: 2000, bottomMm: 500, topMm: 1500, depthMm: 100, ...over });

function exportWith(cuts: readonly WallCut[] | null) {
  const m = twoLevels();
  m.ok({ type: "create_element", kind: "wall", elementId: "w", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
  const wall = m.head.elements.w as Wall;
  const model: ModelState = cuts ? { ...m.head, elements: { ...m.head.elements, w: { ...wall, cuts } } } : m.head;
  const { text, report } = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-23T00:00:00" });
  const file = readStep(text);
  const recessOpenings = ofType(file, "IFCOPENINGELEMENT").filter((e) => e.args[8]?.kind === "enum" && e.args[8].value === "RECESS");
  return { text, report, recessOpenings, voids: ofType(file, "IFCRELVOIDSELEMENT"), said: report.warnings.filter((w) => w.includes("recess")) };
}

describe("a wall with recesses in the IFC file", () => {
  it("writes each fitted recess as an IfcOpeningElement (RECESS) voiding the wall with no warning", () => {
    const one = exportWith([recess("a")]);
    expect(one.said).toEqual([]);
    expect(one.recessOpenings).toHaveLength(1);
    expect(one.voids).toHaveLength(1);
    expect(one.report.approximated.filter((a) => a.kind === "without_recesses")).toEqual([]);

    const two = exportWith([recess("a"), recess("b", { fromMm: 3000, toMm: 3500 })]);
    expect(two.said).toEqual([]);
    expect(two.recessOpenings).toHaveLength(2);
    expect(two.voids).toHaveLength(2);
  });

  it("writes no recess opening for a wall without one, or whose recess isn't cut", () => {
    const none = exportWith(null);
    expect(none.said).toEqual([]);
    expect(none.recessOpenings).toEqual([]);
    const unfit = exportWith([recess("a", { depthMm: 199 })]);
    expect(unfit.said).toEqual([]);
    expect(unfit.recessOpenings).toEqual([]);
  });
});
