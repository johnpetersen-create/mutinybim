/** @jest-environment node */
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { querySurfaceElevation, querySurfaceElevations } from "@permitzip/bim-pack/runtime";
import { CIVIL_PACK } from "../src/pack";
import { gradingSurfaceQuery } from "../src/surfaces";

const SET = PackSet.create([CIVIL_PACK]);
const FT = 304.8;
const edgeFt = 100.004;
const id = asElementId("gs-roundoff");
const orientations = [
  { name: "maximum x", swap: false, sign: 1 },
  { name: "minimum x", swap: false, sign: -1 },
  { name: "maximum y", swap: true, sign: 1 },
  { name: "minimum y", swap: true, sign: -1 },
] as const;

function fixture(swap: boolean, sign: number) {
  const transform = (x: number, y: number) => swap ? { x: y, y: sign * x } : { x: sign * x, y };
  const vertices = [[edgeFt - 10, 0], [edgeFt, 0], [edgeFt - 10, 10]] as const;
  const points = vertices.map(([x, y], i) => {
    const p = transform(x, y);
    return { id: String(i), easting: p.x, northing: p.y, elevation: 5 };
  });
  const surface = {
    id, kind: "civil.grading_surface", name: "Synthetic triangle", role: "existing",
    linearUnit: "ft", points, faces: [{ a: 0, b: 1, c: 2 }],
  } as unknown as BimElement;
  const inMm = (x: number, y: number) => transform(x * FT, y * FT);
  return { surface, elements: { [id]: surface }, transform, inMm };
}

it.each(orientations)("retains a unit-converted terrain boundary at $name", ({ swap, sign }) => withPackSet(SET, () => {
  const { surface, elements, inMm } = fixture(swap, sign);
  const point = inMm(edgeFt, 0);
  const evaluator = gradingSurfaceQuery(surface)!;
  const box = evaluator.boundsMm();
  const coord = swap ? point.y : point.x;
  const limit = swap ? (sign > 0 ? box.maxY : box.minY) : (sign > 0 ? box.maxX : box.minX);
  // Prove the independently computed coordinate actually lies just outside the rounded AABB.
  expect(sign * (coord - limit)).toBeGreaterThan(0);
  expect(evaluator.elevationAt(point.x, point.y)).toBeCloseTo(5 * FT, 8);
  expect(querySurfaceElevation(elements, point.x, point.y, { elementId: id })?.elevationMm).toBeCloseTo(5 * FT, 8);
  expect(querySurfaceElevations(elements, [point], { elementId: id })[0]?.elevationMm).toBeCloseTo(5 * FT, 8);
}));

it.each(orientations)("keeps unsupported terrain unknown at $name", ({ swap, sign }) => withPackSet(SET, () => {
  const { elements, transform, inMm } = fixture(swap, sign);
  const points = [
    transform(edgeFt * FT + 0.01, 0), // physically outside the AABB
    transform(edgeFt * FT - 1, 9 * FT), // inside the AABB, outside the triangle
    inMm(edgeFt - 2, 1), // supported interior control
  ];
  const samples = querySurfaceElevations(elements, points, { elementId: id });
  expect(samples[0]).toBeNull();
  expect(samples[1]).toBeNull();
  expect(samples[2]?.elevationMm).toBeCloseTo(5 * FT, 8);
  for (const p of points.slice(0, 2)) expect(querySurfaceElevation(elements, p.x, p.y, { elementId: id })).toBeNull();
}));

it("keeps the roundoff cap at large survey northings", () => withPackSet(SET, () => {
  const north = 9_000_000;
  const points = [
    { id: "a", easting: 0, northing: north, elevation: 5 },
    { id: "b", easting: 10, northing: north, elevation: 6 },
    { id: "c", easting: 0, northing: north - 10, elevation: 5 },
  ];
  const surface = {
    id, kind: "civil.grading_surface", name: "Survey triangle", role: "existing",
    linearUnit: "m", points, faces: [{ a: 0, b: 1, c: 2 }],
  } as unknown as BimElement;
  const elements = { [id]: surface };
  const edge = { x: 5_000, y: north * 1_000 };
  // Adding the cap to this northing rounds up to the next representable
  // coordinate, almost twice the allowed gap.
  const outside = { x: edge.x, y: edge.y + 1e-6 };
  expect(outside.y - edge.y).toBeGreaterThan(1e-6);
  const [onEdge, beyond] = querySurfaceElevations(elements, [edge, outside], { elementId: id });
  expect(onEdge?.elevationMm).toBeCloseTo(5_500, 8);
  expect(beyond).toBeNull();
  expect(querySurfaceElevation(elements, outside.x, outside.y, { elementId: id })).toBeNull();
}));
