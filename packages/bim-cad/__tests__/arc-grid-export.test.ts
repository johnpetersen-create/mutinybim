/**
 * @jest-environment node
 *
 * An arc grid line leaves in DXF and DWG as a CAD arc or circle on A-GRID,
 * not as the straight line between its ends. Straight ones stay lines.
 */
import { Arc, Circle, DwgReader, DxfReader, Line, type CadDocument } from "@node-projects/acad-ts";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportDwg, exportDxf } from "../src";

const MM_PER_INCH = 25.4;
const grid = (elementId: string, placement: object) => ({ type: "create_element", elementId, kind: "grid", levelId: "L1", placement });
const ring = (elementId: string, radiusMm: number, startAngleDeg: number, sweepDeg: number) => grid(elementId, { kind: "arc", center: { x: 10_000, y: 5000 }, radiusMm, startAngleDeg, sweepDeg });

function model() {
  const m = twoLevels("ring-grid");
  m.ok(ring("ga", 2540, 30, 200));
  m.ok(ring("gb", 5080, 10, -90));
  m.ok(ring("gc", 7620, 0, 360));
  m.ok(grid("g1", { kind: "line", start: { x: 10_000, y: 5000 }, end: { x: 10_000, y: 15_000 } }));
  return m.head;
}

describe("arc grid lines in CAD files", () => {
  it.each([
    ["dxf", (): CadDocument => DxfReader.readFromStream(exportDxf(model()).bytes)],
    ["dwg", (): CadDocument => DwgReader.readFromStream(new Uint8Array(exportDwg(model()).bytes).buffer)],
  ] as const)("%s: rings are arcs and a circle at their radius, the radial is a line", (_format, read) => {
    const onGrid = [...(read().entities ?? [])].filter((e) => e.layer?.name === "A-GRID");
    const arcs = onGrid.flatMap((e) => (e instanceof Arc ? [e] : []));
    const circles = onGrid.flatMap((e) => (e instanceof Circle && !(e instanceof Arc) ? [e] : []));
    const lines = onGrid.flatMap((e) => (e instanceof Line ? [e] : []));
    expect([arcs.length, circles.length, lines.length]).toEqual([2, 1, 1]);
    const deg = (a: number) => Math.round(((a * 180) / Math.PI) * 1000) / 1000;
    const shapes = arcs.map((a) => [Math.round(a.radius * MM_PER_INCH), deg(a.startAngle), deg(a.endAngle)]).sort((p, q) => p[0]! - q[0]!);
    // Counter-clockwise whichever way it was drawn: 10° back to -80° is 280° round to 10°.
    expect(shapes).toEqual([[2540, 30, 230], [5080, 280, 10]]);
    expect(circles[0]!.radius * MM_PER_INCH).toBeCloseTo(7620, 1);
    // The radial starts at the rings' centre.
    expect(circles[0]!.center.x).toBeCloseTo(lines[0]!.startPoint.x, 3);
    expect(circles[0]!.center.y).toBeCloseTo(lines[0]!.startPoint.y, 3);
  });
});
