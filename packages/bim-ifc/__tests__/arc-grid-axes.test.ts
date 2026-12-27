/**
 * @jest-environment node
 *
 * Arc grid lines in IFC: a ring is an `IfcGridAxis` on its circle, whole or
 * trimmed to the sweep it is drawn over. Before, every axis was the straight
 * line between its ends, and a full ring had no length and was left out.
 */
import { danglingReferences, exportIfc, readStep, type ReadEntity, type StepFile } from "../src";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { num, ofType, PROJECT, ref, refs, text } from "./a13a-ifc-support";

const C = { x: 30_000, y: 20_000 };
const at = (r: number, deg: number) => ({ x: C.x + r * Math.cos((deg * Math.PI) / 180), y: C.y + r * Math.sin((deg * Math.PI) / 180) });
const ring = (m: Log, elementId: string, radiusMm: number, startAngleDeg = 0, sweepDeg = 360) => m.ok({ type: "create_element", elementId, kind: "grid", levelId: "L1", placement: { kind: "arc", center: C, radiusMm, startAngleDeg, sweepDeg } });
const straight = (m: Log, elementId: string, start: object, end: object) => m.ok({ type: "create_element", elementId, kind: "grid", levelId: "L1", placement: { kind: "line", start, end } });

function exported(m: Log) {
  const out = exportIfc({ model: m.head, project: PROJECT, timeStamp: "2026-12-22T00:00:00" });
  const file = readStep(out.text);
  expect(danglingReferences(file)).toEqual([]);
  return { file, warnings: out.report.warnings.filter((w) => /grid/i.test(w)) };
}
const tags = (file: StepFile, grid: ReadEntity, i: number) => refs(grid, i).map((id) => text(file.entities.get(id), 0));
const curve = (file: StepFile, tag: string): ReadEntity => {
  const axis = ofType(file, "IFCGRIDAXIS").find((a) => text(a, 0) === tag);
  const c = axis && file.entities.get(ref(axis, 1));
  if (!c) throw new Error(`no axis ${tag}`);
  return c;
};
const pointAt = (file: StepFile, id: number) => {
  const items = file.entities.get(id)?.args[0];
  return items?.kind === "list" ? items.items.map((t) => (t.kind === "number" ? t.value : NaN)) : [];
};

describe("arc grid lines in IFC", () => {
  it("rings and radials are one radial IfcGrid, each ring on its own circle", () => {
    const m = twoLevels("ring-grid");
    ring(m, "ga", 6000, 20, 140);
    ring(m, "gb", 9000);
    for (const [i, deg] of [0, 45, 90, 200].entries()) straight(m, `g${i}`, C, at(12_000, deg));
    const { file, warnings } = exported(m);
    expect(warnings).toEqual([]);
    const [grid] = ofType(file, "IFCGRID");
    if (!grid) throw new Error("no IfcGrid");
    expect(tags(file, grid, 8)).toEqual(["A", "B"]);
    expect(refs(grid, 7)).toHaveLength(4);
    expect(text(grid, 10)).toBe("RADIAL");
    const full = curve(file, "B");
    expect(full.type).toBe("IFCCIRCLE");
    expect(num(full, 1)).toBeCloseTo(9000, 1);
    const part = curve(file, "A");
    expect(part.type).toBe("IFCTRIMMEDCURVE");
    const circle = file.entities.get(ref(part, 0));
    expect(circle?.type).toBe("IFCCIRCLE");
    expect(num(circle, 1)).toBeCloseTo(6000, 1);
    const [trim1, trim2] = [refs(part, 1), refs(part, 2)].map((r) => pointAt(file, r[0] ?? -1));
    expect(Math.hypot(trim1![0]! - at(6000, 20).x, trim1![1]! - at(6000, 20).y)).toBeLessThan(0.01);
    expect(Math.hypot(trim2![0]! - at(6000, 160).x, trim2![1]! - at(6000, 160).y)).toBeLessThan(0.01);
    expect(text(part, 4)).toBe("CARTESIAN");
  });

  it("an arc beside a square grid joins its V lines and leaves the U and V split as it was", () => {
    const m = twoLevels();
    straight(m, "g1", { x: 0, y: 0 }, { x: 0, y: 9000 });
    straight(m, "g2", { x: 6000, y: 0 }, { x: 6000, y: 9000 });
    straight(m, "gA", { x: 0, y: 0 }, { x: 9000, y: 0 });
    ring(m, "bay", 5000, -90, 180);
    const { file } = exported(m);
    const [grid] = ofType(file, "IFCGRID");
    expect(tags(file, grid!, 7)).toEqual(["1", "2"]);
    expect(tags(file, grid!, 8)).toEqual(["A", "B"]);
    expect(text(grid!, 10)).toBe("IRREGULAR");
  });

  it("rings alone are kept as named reference curves, and the report says why", () => {
    const m = twoLevels();
    ring(m, "ga", 6000);
    ring(m, "gb", 9000, 0, -200);
    const { file, warnings } = exported(m);
    expect(ofType(file, "IFCGRID")).toHaveLength(0);
    expect(ofType(file, "IFCANNOTATION").map((a) => text(a, 2))).toEqual(["Grid A", "Grid B"]);
    expect(ofType(file, "IFCCIRCLE")).toHaveLength(2);
    expect(ofType(file, "IFCTRIMMEDCURVE")).toHaveLength(1);
    expect(warnings.join(" ")).toContain("are all arcs");
  });
});
