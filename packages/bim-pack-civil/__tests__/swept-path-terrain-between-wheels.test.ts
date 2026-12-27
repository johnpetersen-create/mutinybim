/** @jest-environment node */
import { asElementId } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { qty } from "@permitzip/bim-units";
import { CIVIL_PACK, DESIGN_VEHICLES, evaluateSweptPathTerrain, gradingSurfaceRecord, solveVehicleSweptPath, type TinFace } from "../src";
import { gradingSurfaceQuery } from "../src/surfaces";
import { footprintRise } from "../src/swept-footprint";

const set = PackSet.create([CIVIL_PACK]);
const surfaceId = "drive";
const vehicle = { ...DESIGN_VEHICLES.su_30, groundClearanceMm: 250 };
// SU-30 is 8 ft wide. The check samples y = 0 and y = +/-1073 mm (0.88 x 8 ft / 2), plus the bumper corners.

/** Strips running the whole length of the path. Each entry is [y, z] in mm. gap leaves one strip out. */
function strips(line: readonly (readonly [number, number])[], gap?: number, trailerOnly = false) {
  const points = line.flatMap(([y, z], i) => [-45000, trailerOnly ? -10000 : 10000].map((x) => ({
    id: `${i}/${x}`, easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", z, "mm"),
  })));
  const faces: TinFace[] = [];
  for (let i = 0; i < line.length - 1; i++) {
    if (i === gap) continue;
    const a = 2 * i;
    faces.push({ a, b: a + 1, c: a + 3 }, { a, b: a + 3, c: a + 2 });
  }
  if (trailerOnly) {
    const a = points.length;
    for (const y of [-5000, 5000]) for (const x of [-10000, 10000]) {
      points.push({ id: "flat/" + points.length, easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", 0, "mm") });
    }
    faces.push({ a, b: a + 1, c: a + 3 }, { a, b: a + 3, c: a + 2 });
  }
  return gradingSurfaceRecord(asElementId(surfaceId), { id: surfaceId, name: surfaceId, role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm", points, faces });
}
const ridge = (y: number) => strips([[-5000, 0], [y - 200, 0], [y, 400], [y + 200, 0], [5000, 0]]);
const slot = (y: number) => strips([[-5000, 0], [y - 125, 0], [y + 125, 0], [5000, 0]], 1);
const check = (drive: ReturnType<typeof strips>) => withPackSet(set, () =>
  evaluateSweptPathTerrain(solveVehicleSweptPath([{ x: 0, y: 0 }, { x: 600, y: 0 }], vehicle), { drive }, { surfaceId }));

test("control: flat ground passes", () => expect(check(strips([[-5000, 0], [5000, 0]])).status).toBe("PASS"));
test("control: a 400 mm ridge under the centre line high-centres on 250 mm of clearance", () => {
  const r = check(ridge(0));
  expect(r.status).toBe("CONFLICT");
  expect(r.conflicts[0]).toMatchObject({ kind: "high_centred" });
  expect(r.conflicts[0]?.marginMm).toBeCloseTo(-150);
});
test("control: a 250 mm slot under the centre line is not evaluated", () => expect(check(slot(0)).status).toBe("NOT_EVALUATED"));
test("control: the same ridge and slot 3 m to the side do not matter", () => {
  expect(check(ridge(3000)).status).toBe("PASS");
  expect(check(slot(3000)).status).toBe("PASS");
});

test.each([-600, -400, 400, 600])("the same ridge %i mm off centre still high-centres", (y) => {
  const r = check(ridge(y));
  expect(r.conflicts.some((c) => c.kind === "high_centred")).toBe(true);
  expect(r.conflicts[0]?.marginMm).toBeCloseTo(-150);
});
test.each([-600, -400, 400, 600])("the same slot %i mm off centre is not a plain pass", (y) => expect(check(slot(y)).status).toBe("NOT_EVALUATED"));

test("a narrow slot under only the trailer invalidates coverage", () => {
  const drive = strips([[-5000, 0], [523, 0], [525, 0], [5000, 0]], 1, true);
  const result = withPackSet(set, () => evaluateSweptPathTerrain(
    solveVehicleSweptPath([{ x: 0, y: 0 }, { x: 600, y: 0 }], DESIGN_VEHICLES.wb_67),
    { drive }, { surfaceId, groundClearanceMm: 250 },
  ));
  expect(result.status).toBe("NOT_EVALUATED");
  expect(result.conflicts[0]).toMatchObject({ body: "trailer", kind: "off_surface" });
});

function surface(xyz: readonly (readonly [number, number, number])[], faces: TinFace[]) {
  const points = xyz.map(([x, y, z], i) => ({
    id: String(i), easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", z, "mm"),
  }));
  return gradingSurfaceRecord(asElementId(surfaceId), { id: surfaceId, name: surfaceId, role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm", points, faces });
}

function patchedDrive(height: number, patchFirst: boolean, y = 350) {
  const flat = [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }];
  const patch = [{ a: 4, b: 5, c: 6 }, { a: 4, b: 6, c: 7 }];
  return surface([
    [-8500, -1700, 0], [2100, -1700, 0], [2100, 1700, 0], [-8500, 1700, 0],
    [-3700, y, 0], [-3200, y, 0], [-3200, y + 140, height], [-3700, y + 140, height],
  ], patchFirst ? [...patch, ...flat] : [...flat, ...patch]);
}

test.each([true, false])("overlapping ground of different heights cannot establish a margin (patch first %s)", first => {
  const r = check(patchedDrive(400, first));
  expect(r.status).toBe("NOT_EVALUATED");
  expect(r.conflicts[0]).toMatchObject({ kind: "ambiguous_surface", marginMm: null });
  expect(check(patchedDrive(0, first)).status).toBe("PASS");
  expect(check(patchedDrive(400, first, 1400)).status).toBe("PASS");
});

test("the peak difference can be inside a diagonal, with zero rise at its endpoints", () => {
  const record = surface([[0, -500, 0], [1000, -500, 0], [0, 500, 0], [1000, 500, -1000]],
    [{ a: 0, b: 1, c: 2 }, { a: 1, b: 3, c: 2 }]);
  const tin = gradingSurfaceQuery(record);
  if (!tin) throw new Error("Expected valid ground");
  // On the diagonal x + y + 500 = 1000, rise is x (1000 - x) / 10000, peaking at x = 500.
  const rise = footprintRise(tin, { x: 0, y: 0 }, 0, 1000, 500, 0, 0, p => -p.x * (p.y + 500) / 10000);
  expect(rise).toBeCloseTo(25);
});

test("reuses the immutable grading index but invalidates on same-ID surface replacement", () => {
  const flat = patchedDrive(0, false);
  const first = gradingSurfaceQuery(flat);
  expect(gradingSurfaceQuery(flat)).toBe(first);
  expect(gradingSurfaceQuery(patchedDrive(400, false))).not.toBe(first);
});

test("repeated faces cannot supply the area missing from a gap", () => {
  const block = (a: number) => [{ a, b: a + 1, c: a + 2 }, { a, b: a + 2, c: a + 3 }];
  const ground = surface([
    [-8500, -1700, 0], [2100, -1700, 0], [2100, 400, 0], [-8500, 400, 0],
    [-8500, 402, 0], [2100, 402, 0], [2100, 1700, 0], [-8500, 1700, 0],
  ], [...block(0), ...block(4), ...block(0), ...block(4)]);
  expect(check(ground).status).toBe("NOT_EVALUATED");
});

test.each([[0, 20_000_000], [5_840_000_000, 20_000]])("rotated complete ground stays covered near easting %d mm", (origin, size) => {
  const coords = [-size, 0, size], c = Math.cos(0.05), s = Math.sin(0.05);
  const faces: TinFace[] = [];
  for (const a of [0, 1, 3, 4]) faces.push({ a, b: a + 3, c: a + 4 }, { a, b: a + 4, c: a + 1 });
  const points = coords.flatMap(x => coords.map((y): [number, number, number] =>
    [origin + x * c - y * s, origin / 3 + x * s + y * c, x * 0.03 - y * 0.004]));
  const drive = surface(points, faces);
  for (let i = 0; i < 10; i++) {
    const route = [0, 600].map(x => ({ x: origin + x * Math.cos(i * 0.673), y: origin / 3 + x * Math.sin(i * 0.673) }));
    const result = withPackSet(set, () => evaluateSweptPathTerrain(solveVehicleSweptPath(route, vehicle), { drive }, { surfaceId }));
    expect(result.status).toBe("PASS");
    expect(result.stations[0]?.tractor?.breakOverMarginMm).toBeCloseTo(250, 3);
  }
});

function gradedSlot(slope: number, gap: boolean, disagree = false, crossSlope = 0, gapStart = 400) {
  const xy: [number, number][] = [
    [-12000, -5000], [12000, -5000], [12000, gapStart], [-12000, gapStart],
    [-12000, gapStart + 2], [12000, gapStart + 2], [12000, 5000], [-12000, 5000],
  ];
  const xyz: [number, number, number][] = xy.map(([x, y]) => [x, y, x * slope + y * crossSlope]);
  const faces = [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }, { a: 4, b: 5, c: 6 }, { a: 4, b: 6, c: 7 }];
  if (!gap) faces.push({ a: 3, b: 2, c: 5 }, { a: 3, b: 5, c: 4 });
  if (disagree) {
    // Overlap only behind the rear axle, after the axle-to-axle gap in evaluation order.
    for (const [x, y] of [[-7890, -200], [-7600, -200], [-7600, 200], [-7890, 200]] as const) xyz.push([x, y, x * slope + y * crossSlope + 40]);
    faces.push({ a: 8, b: 9, c: 10 }, { a: 8, b: 10, c: 11 });
  }
  return surface(xyz, faces);
}
function checkGrade(drive: ReturnType<typeof gradedSlot>) {
  return withPackSet(set, () => evaluateSweptPathTerrain(
    solveVehicleSweptPath([{ x: 0, y: 0 }, { x: 600, y: 0 }], vehicle),
    { drive }, { surfaceId, maxGradePct: 5, maxCrossSlopePct: 5 },
  ));
}

test.each([
  [0.1, 0, "grade_exceeded", -304.8],
  [-0.1, 0, "grade_exceeded", -304.8],
  [0, 0.1, "cross_slope_exceeded", -107.2896],
  [0, -0.1, "cross_slope_exceeded", -107.2896],
] as const)("keeps wheel grades (%s along, %s cross) and an off-wheel coverage gap at the same pose", (slope, crossSlope, kind, margin) => {
  const r = checkGrade(gradedSlot(slope, true, false, crossSlope));
  const station = r.stations[0];
  expect(station?.evaluated).toBe(false);
  expect(r.pass).toBe(false);
  expect(r.status).toBe("CONFLICT");
  const samePose = r.conflicts.filter(c => c.stationMm === station?.stationMm && c.body === "tractor");
  expect(samePose).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind }),
    expect.objectContaining({ kind: "off_surface", marginMm: null }),
  ]));
  expect(samePose.find(c => c.kind === kind)?.marginMm).toBeCloseTo(margin);
  expect(r.peakGradePct).toBeNull(); // Existing aggregate is over fully evaluated stations only.
  expect(checkGrade(gradedSlot(0.02, true)).status).toBe("NOT_EVALUATED");
  const known = checkGrade(gradedSlot(slope, false, false, crossSlope));
  expect(known.stations[0]?.evaluated).toBe(true);
  expect(known.status).toBe("CONFLICT");
  expect(known.conflicts.some(c => c.kind === "off_surface")).toBe(false);
});

test("does not promote a partial grade when the same footprint also contains conflicting ground", () => {
  const r = checkGrade(gradedSlot(0.10, true, true));
  const findings = r.conflicts.filter(c => c.stationMm === r.stations[0]?.stationMm);
  expect(findings).toEqual([expect.objectContaining({ kind: "ambiguous_surface", marginMm: null })]);
  expect(r.pass).toBe(false);
});

test("a slot on the centre probe preserves measured wheel grades but a missing wheel cannot supply one", () => {
  const between = checkGrade(gradedSlot(0.10, true, false, 0, -1));
  expect(between.status).toBe("CONFLICT");
  expect(between.conflicts.filter(c => c.stationMm === 0).map(c => c.kind)).toEqual(["grade_exceeded", "off_surface"]);
  expect(between.peakGradePct).toBeNull();
  const wheel = checkGrade(gradedSlot(0.10, true, false, 0, 1072));
  expect(wheel.status).toBe("NOT_EVALUATED");
  expect(wheel.conflicts.every(c => c.kind === "off_surface")).toBe(true);
});
