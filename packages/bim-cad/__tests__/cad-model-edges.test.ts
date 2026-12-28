/** @jest-environment node */
/** Splitting a flat face into triangles adds edges the object doesn't have. A drawing must not show them. */
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { DwgReader, DxfReader, Face3D, Insert, Line } from "@node-projects/acad-ts";
import { exportDwg, exportDxf, parseCadFile } from "../src";

function box(): ModelState {
  return withUpgradePolicy(() => true, () => {
    let m: ModelState = { modelId: "box", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const commands: Command[] = [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } }, size: { thicknessMm: 200, heightMm: 3000 } },
    ];
    for (const command of commands) {
      const done = executeCommand(m, command);
      if (!done.ok) throw new Error(done.error.message);
      m = done.model;
    }
    return m;
  });
}

const entities = (mode: "2d" | "3d") => [...(DwgReader.readFromStream(new Uint8Array(exportDwg(box(), { kind: "elements", ids: [asElementId("w")] }, { unit: "mm", mode }).bytes).buffer).entities ?? [])];

it("draws a wall seen from above as its outline, with no diagonals", () => {
  const lines = entities("2d").filter((e): e is Line => e instanceof Line);
  expect(lines.length).toBeGreaterThanOrEqual(4);
  expect(lines.filter((l) => Math.abs(l.startPoint.x - l.endPoint.x) > 1e-3 && Math.abs(l.startPoint.y - l.endPoint.y) > 1e-3)).toEqual([]);
});

it("hides a 3D face's edge where the surface goes on flat", () => {
  const faces = entities("3d").filter((e): e is Face3D => e instanceof Face3D);
  expect(faces.length).toBeGreaterThanOrEqual(12);
  const slanted: boolean[] = [];
  const straight: boolean[] = [];
  for (const f of faces) {
    const edges = [[f.firstCorner, f.secondCorner, 1], [f.secondCorner, f.thirdCorner, 2], [f.thirdCorner, f.firstCorner, 8]] as const;
    for (const [a, b, bit] of edges) {
      const axes = [a.x - b.x, a.y - b.y, a.z - b.z].filter((d) => Math.abs(d) > 1e-6).length;
      (axes > 1 ? slanted : straight).push((f.flags & bit) !== 0);
    }
  }
  expect(slanted.every(Boolean)).toBe(true);
  expect(straight.some((hidden) => !hidden)).toBe(true);
});

it("links a 3D export back in without the hidden edges", () => {
  const { bytes } = exportDwg(box(), { kind: "elements", ids: [asElementId("w")] }, { unit: "mm", mode: "3d" });
  const { segments, segments3d = [] } = parseCadFile(bytes, { fileName: "wall.dwg" }).vectors;
  const runs = [...segments.map(([x1, y1, x2, y2]) => [x1 - x2, y1 - y2]), ...segments3d.map(([x1, y1, z1, x2, y2, z2]) => [x1 - x2, y1 - y2, z1 - z2])];
  expect(runs.length).toBeGreaterThanOrEqual(12);
  expect(runs.filter((run) => run.filter((d) => Math.abs(d) > 1e-3).length > 1)).toEqual([]);
});

it.each(["dwg", "dxf"] as const)("reuses the same 3D wall at two locations in %s and keeps a shorter wall distinct", (format) => {
  const model = withUpgradePolicy(() => true, () => {
    let m = box();
    for (const [elementId, x, y, length] of [["copy", 1000, 5000, 4000], ["short", 1000, 9000, 3000]] as const) {
      const done = executeCommand(m, { type: "create_element", elementId, kind: "wall", levelId: "L1",
        placement: { kind: "line", start: { x, y }, end: { x: x + length, y } }, size: { thicknessMm: 200, heightMm: 3000 } });
      if (!done.ok) throw new Error(done.error.message);
      m = done.model;
    }
    return m;
  });
  const { bytes } = (format === "dwg" ? exportDwg : exportDxf)(model, { kind: "level", levelId: asElementId("L1") }, { unit: "mm" });
  const doc = format === "dwg" ? DwgReader.readFromStream(new Uint8Array(bytes).buffer) : DxfReader.readFromStream(bytes);
  const objects = [...(doc.modelSpace?.entities ?? [])];
  const copies = objects.filter((e): e is Insert => e instanceof Insert).sort((a, b) => a.insertPoint.y - b.insertPoint.y);
  expect(copies).toHaveLength(2);
  const [a, b] = copies;
  if (!a?.block || !b) throw new Error("Expected two inserts sharing a block");
  expect(a.block).toBe(b.block);
  expect(a.block.entities.count).toBeGreaterThanOrEqual(12);
  expect(b.insertPoint.x - a.insertPoint.x).toBeCloseTo(1000);
  expect(b.insertPoint.y - a.insertPoint.y).toBeCloseTo(5000);
  expect(objects.some((e) => e instanceof Face3D && e.firstCorner.y > 8800)).toBe(true);
});
