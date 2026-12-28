/** @jest-environment node */
import { sweptDiskPathLengthMm, type SweptDiskPath } from "@permitzip/bim-kernel";
import { GeometryWriter } from "../src/geometry";
import { GeometryReader, IDENTITY } from "../src/import/geometry";
import { readStep } from "../src/read";
import { serializeStep, StepGraph } from "../src/step";

function write(path: SweptDiskPath) {
  const graph = new StepGraph();
  const writer = new GeometryWriter(graph, graph.add("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", []));
  const shape = writer.sweptDisks([path]);
  if (!shape) throw new Error("Missing swept disk body");
  const text = serializeStep({
    description: [""], implementationLevel: "2;1", fileName: "arcs.ifc", timeStamp: "2026-01-01T00:00:00",
    author: [""], organization: [""], preprocessor: "", originatingSystem: "", authorization: "", schemas: ["IFC4X3_ADD2"],
  }, graph);
  const segments = text.match(/IFC(?:LINE|ARC)INDEX\(\([\d,]+\)\)/g);
  const read = () => {
    const body = new GeometryReader(readStep(text), 1).readShape({ kind: "ref", id: shape.ref }, IDENTITY);
    expect(body.unread).toBeNull();
    expect(body.sweptDisks).toHaveLength(1);
    return body.sweptDisks[0]!;
  };
  return { segments, read };
}

// Vertical circle, radius 1 m. A negative sweep reverses the stations.
const circle = (sweep: number, count: number) => Array.from({ length: count + 1 }, (_, i) => ({
  x: 1000 * Math.cos(i * sweep / count), y: 120, z: 1000 * Math.sin(i * sweep / count),
}));

it.each([0.002, 0.004, 0.005, 1000.004])("preserves a %s mm straight hollow sweep across two STEP cycles", length => {
  const pointsMm = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: length }];
  const path = { radiusMm: 8, innerRadiusMm: 4, pointsMm };
  expect(write(write(path).read()).read()).toMatchObject(path);
});

it("keeps straight leads and adjacent circular spans compact across repeated STEP round trips", () => {
  const pointsMm = [
    { x: 1000, y: 120, z: -200 }, { x: 1000, y: 120, z: -100 },
    ...circle(Math.PI, 12), { x: -1000, y: 120, z: -300 },
  ];
  let path: SweptDiskPath = { pointsMm, radiusMm: 8, arcs: [
    { start: 2, end: 8, sweepRad: Math.PI / 2 }, { start: 8, end: 14, sweepRad: Math.PI / 2 },
  ] };
  for (let i = 0; i < 3; i++) {
    const result = write(path);
    expect(result.segments).toEqual(["IFCLINEINDEX((1,2,3))", "IFCARCINDEX((3,4,5))", "IFCARCINDEX((5,6,7))", "IFCLINEINDEX((7,8))"]);
    path = result.read();
    expect(path.arcs).toHaveLength(2);
    expect(path.closed).toBeFalsy();
    expect(sweptDiskPathLengthMm(path)).toBeCloseTo(500 + 1000 * Math.PI, 6);
  }
});

it.each([false, true])("splits an odd-sampled full turn into two semicircles with one seam (repeated endpoint %s)", (repeated) => {
  const ring = circle(-2 * Math.PI, 11);
  const pointsMm = repeated ? ring : ring.slice(0, -1);
  let path: SweptDiskPath = { pointsMm, radiusMm: 8, closed: true, arcs: [{ start: 0, end: 11, sweepRad: 2 * Math.PI }] };
  for (let i = 0; i < 3; i++) {
    const result = write(path);
    expect(result.segments).toEqual(["IFCARCINDEX((1,2,3))", "IFCARCINDEX((3,4,1))"]);
    path = result.read();
    expect(path.closed).toBe(true);
    expect(path.arcs).toHaveLength(2);
    expect(path.arcs![0]!.sweepRad).toBeCloseTo(Math.PI, 9);
    expect(path.pointsMm[1]!.z).toBeLessThan(0);
    expect(sweptDiskPathLengthMm(path)).toBeCloseTo(2000 * Math.PI, 6);
  }
});

it("closes a mixed path with just its one straight return", () => {
  const result = write({ pointsMm: circle(3 * Math.PI / 2, 18), radiusMm: 8, closed: true, arcs: [{ start: 0, end: 18, sweepRad: 3 * Math.PI / 2 }] });
  expect(result.segments).toEqual(["IFCARCINDEX((1,2,3))", "IFCLINEINDEX((3,1))"]);
  const disk = result.read();
  expect(disk.closed).toBe(true);
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(1500 * Math.PI + 1000 * Math.SQRT2, 6);
});

it.each([0.0001, 0.0005, 359.9995])("preserves the gap and length of an open %f degree trim", (degrees) => {
  const sweepRad = degrees * Math.PI / 180;
  const count = degrees < 1 ? 3 : 24;
  const result = write({ pointsMm: circle(sweepRad, count), radiusMm: 8, arcs: [{ start: 0, end: count, sweepRad }] });
  expect(result.segments).toEqual(["IFCARCINDEX((1,2,3))"]);
  const disk = result.read();
  expect(disk.closed).toBeFalsy();
  expect(disk.arcs).toHaveLength(1);
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(1000 * sweepRad, 6);
  expect(write(disk).segments).toEqual(result.segments);
});

it("exports edited stations as straight edges when the arc evidence is stale", () => {
  const pointsMm = circle(Math.PI / 2, 6);
  pointsMm[3]!.y += 25;
  const result = write({ pointsMm, radiusMm: 8, arcs: [{ start: 0, end: 6, sweepRad: Math.PI / 2 }] });
  expect(result.segments).toEqual(["IFCLINEINDEX((1,2,3,4,5,6,7))"]);
});

it("commits no STEP entities when a later bar cannot be represented", () => {
  const graph = new StepGraph();
  const writer = new GeometryWriter(graph, graph.add("IFCGEOMETRICREPRESENTATIONSUBCONTEXT", []));
  const a = { x: 0, y: 0, z: 0 }, b = { ...a, x: 400 }, c = { ...b, y: 300 };
  const path = { radiusMm: 8, pointsMm: [a, b, c] };
  const before = graph.size;
  expect(writer.sweptDisks([])).toBeNull();
  for (const broken of [
    { ...path, pointsMm: [a, { ...b, y: NaN }, c] },
    { ...path, pointsMm: [a, a] },
    { ...path, innerRadiusMm: 7.999999999999999 },
    { ...path, filletRadiusMm: 0.0011 },
  ]) {
    expect(writer.sweptDisks([path, broken])).toBeNull();
    expect(graph.size).toBe(before);
  }
});

it.each([0, 40])("closes a rectangular tie with a single return edge and %s mm fillets", filletRadiusMm => {
  const tie = { pointsMm: [[0, 0], [600, 0], [600, 500], [0, 500]].map(([x, y]) => ({ x: x!, y: y!, z: 10 })),
    radiusMm: 6, closed: true, filletRadiusMm };
  const disk = write(tie).read();
  expect(disk.closed).toBe(true);
  expect(sweptDiskPathLengthMm(disk)).toBeCloseTo(2200 - (8 - 2 * Math.PI) * filletRadiusMm, 4);
});
