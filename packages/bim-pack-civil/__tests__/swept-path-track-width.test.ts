/** @jest-environment node */
import { asElementId } from "@permitzip/bim-kernel";
import { PackSet, runPackCalc, withPackSet } from "@permitzip/bim-pack";
import { qty } from "@permitzip/bim-units";
import { CIVIL_PACK, evaluateSweptPathTerrain, gradingSurfaceRecord, solveVehicleSweptPath, type DesignVehicleSpec, type TinFace } from "../src";

// Synthetic: a flat road that drops 360 mm along one straight edge on the vehicle's right.
const set = PackSet.create([CIVIL_PACK]);
const surfaceId = "drive";
const FT = 304.8;
const path = [{ x: 0, y: 0 }, { x: 3000, y: 0 }];
function road(edgeMm: number) {
  const line: readonly (readonly [number, number])[] = [[5000, 0], [edgeMm, 0], [edgeMm - 2, -360], [-5000, -360]];
  const points = line.flatMap(([y, z], i) => [-45000, 45000].map((x) => ({
    id: `${i}/${x}`, easting: qty("length", x, "mm"), northing: qty("length", y, "mm"), elevation: qty("length", z, "mm"),
  })));
  const faces: TinFace[] = [0, 2, 4].flatMap((a) => [{ a, b: a + 2, c: a + 3 }, { a, b: a + 3, c: a + 1 }]);
  return gradingSurfaceRecord(asElementId(surfaceId), { id: surfaceId, name: surfaceId, role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm", points, faces });
}
// The body is 2600 mm wide, so the default puts the wheels 0.88 x 2600 = 2288 mm apart, 1144 mm off center.
const truck = (trackMm?: number): DesignVehicleSpec => ({
  id: "box", name: "Box", widthFt: 2600 / FT, wheelbaseFt: 4000 / FT, frontOverhangFt: 1200 / FT, rearOverhangFt: 2000 / FT,
  maxSteerAngleDeg: 28, maxCrossSlopePct: 5, ...(trackMm === undefined ? {} : { trackWidthFt: trackMm / FT }),
});
const check = (edgeMm: number, vehicle: DesignVehicleSpec) => withPackSet(set, () =>
  evaluateSweptPathTerrain(solveVehicleSweptPath(path, vehicle), { drive: road(edgeMm) }, { surfaceId }));

test("without a track width the wheels stay at 0.88 of the body width", () => {
  expect(check(-1150, truck()).status).toBe("PASS");
  expect(check(-1140, truck()).status).toBe("CONFLICT");
});

test("wheels 2000 mm apart stay 100 mm clear of the drop", () => {
  expect(check(-1100, truck(2000)).status).toBe("PASS");
});

test("wheels 2500 mm apart run 50 mm past the edge", () => {
  expect(check(-1200, truck(2500)).status).toBe("CONFLICT");
});

test("a trailer uses its own track width", () => {
  const trailer = { kingpinOffsetFt: 0, wheelbaseFt: 6000 / FT, frontOverhangFt: 0, rearOverhangFt: 1000 / FT, widthFt: 2600 / FT };
  const bodies = (trackWidthFt?: number) => new Set(check(-1200, {
    ...truck(2000), trailer: trackWidthFt === undefined ? trailer : { ...trailer, trackWidthFt },
  }).conflicts.map((c) => c.body));
  expect(bodies()).toEqual(new Set());
  expect(bodies(2500 / FT)).toEqual(new Set(["trailer"]));
});

test("the plan tire tracks follow the given track width", () => {
  const gap = (vehicle: DesignVehicleSpec) => {
    const r = solveVehicleSweptPath(path, vehicle);
    return (r.leftTireTrackMm[0]?.y ?? NaN) - (r.rightTireTrackMm[0]?.y ?? NaN);
  };
  expect(gap(truck(2000))).toBeCloseTo(2000);
  expect(gap(truck())).toBeCloseTo(2288);
});

const calc = (vehicle: DesignVehicleSpec) => runPackCalc(set, {
  calc: "civil.swept_path", inputs: { vehicle, centerlineFt: [{ xFt: 0, yFt: 0 }, { xFt: 10, yFt: 0 }] },
});

test("the calc says which wheel spacing it used, and when it is assumed", () => {
  const detail = (vehicle: DesignVehicleSpec) => {
    const r = calc(vehicle);
    if (!r.ok) throw new Error(r.reason);
    return r.run.steps[0]?.detail ?? "";
  };
  expect(detail({ ...truck(), widthFt: 8, trackWidthFt: 6.5 })).toContain("wheel spacing 6.5',");
  expect(detail({ ...truck(), widthFt: 8 })).toContain("wheel spacing 7.04' assumed (0.88 of width),");
});

test("wheels wider apart than the body are refused, so none can cross unchecked ground", () => {
  expect(calc(truck(2600)).ok).toBe(true);
  const r = calc(truck(3000));
  expect(r.ok ? "" : r.reason).toContain("Wheel spacing can't be more than the body width");
  expect(() => check(-5000, truck(3000))).toThrow(/no wider apart than the body/);
});

const badTracks: readonly unknown[] = ["7", true, null, -1, 0, 0.01, Infinity, NaN, 100];
test.each(badTracks)("direct solve and terrain reject malformed track %s", trackWidthFt => {
  const vehicle = { ...truck(), trackWidthFt } as DesignVehicleSpec;
  expect(() => solveVehicleSweptPath(path, vehicle)).toThrow();
  // The terrain entry also accepts a supplied result; do not trust track data on it.
  const forged = { ...solveVehicleSweptPath(path, truck()), vehicle };
  expect(() => withPackSet(set, () => evaluateSweptPathTerrain(forged, { drive: road(-5000) }, { surfaceId }))).toThrow();
  expect(calc(vehicle).ok).toBe(false);
  const trailer = { kingpinOffsetFt: 0, wheelbaseFt: 6000 / FT, frontOverhangFt: 0, rearOverhangFt: 1000 / FT, widthFt: 2600 / FT, trackWidthFt } as NonNullable<DesignVehicleSpec["trailer"]>;
  const combination = { ...truck(), trailer };
  expect(() => solveVehicleSweptPath(path, combination)).toThrow();
  const forgedTrailer = { ...solveVehicleSweptPath(path, { ...truck(), trailer: { ...trailer, trackWidthFt: 6 } }), vehicle: combination };
  expect(() => withPackSet(set, () => evaluateSweptPathTerrain(forgedTrailer, { drive: road(-5000) }, { surfaceId }))).toThrow();
  expect(calc(combination).ok).toBe(false);
});

// Both false verdict directions on the same profile family, with all four
// wheels at equal support elevation. The rib is 125 mm; flat support is zero;
// rut support is -75 mm. 170 mm clearance gives +45 or -30 mm.
function ruttedGround(offset: number, gap = false) {
  const half = [[0, 125], [180, 0], [offset - 80, 0], [offset - 40, -75], [offset + 40, -75], [offset + 80, 0], [4000, 0]];
  const rows = [...half.slice(1).reverse().map(([y, z]) => [-y!, z!]), ...half];
  const points = rows.flatMap(([y, z], i) => [-18000, 18000].map(x => ({
    id: `${i}/${x}`, easting: qty("length", x, "mm"), northing: qty("length", y!, "mm"), elevation: qty("length", z!, "mm"),
  })));
  const faces: TinFace[] = rows.slice(1).flatMap((_, j) => {
    const a = 2 * j, b = a + 1, c = a + 2, d = a + 3;
    return gap && j === 5 ? [] : [{ a, b, c: d }, { a, b: d, c }];
  });
  return gradingSurfaceRecord(asElementId(surfaceId), { id: surfaceId, name: surfaceId, role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm", points, faces });
}
test.each([900, 1100])("declared wheel spacing reverses the inferred verdict in %d mm rut offsets", offset => {
  const base = { ...truck(), widthFt: 2500 / FT, maxCrossSlopePct: undefined, groundClearanceMm: 170 };
  const p = [{ x: 0, y: 0 }, { x: 1500, y: 0 }];
  const implied = solveVehicleSweptPath(p, base);
  const measured = solveVehicleSweptPath(p, { ...base, trackWidthFt: 1800 / FT });
  expect(measured.bodyEnvelopeMm).toEqual(implied.bodyEnvelopeMm);
  expect(measured.clearanceEnvelopeMm).toEqual(implied.clearanceEnvelopeMm);
  for (const [r, wanted] of [[implied, offset === 900 ? 45 : -30], [measured, offset === 900 ? -30 : 45]] as const) {
    const out = withPackSet(set, () => evaluateSweptPathTerrain(r, { drive: ruttedGround(offset) }, { surfaceId }));
    expect(out.status).toBe(wanted > 0 ? "PASS" : "CONFLICT");
    expect(out.stations.length).toBe(6);
    for (const station of out.stations) expect(station.tractor?.breakOverMarginMm).toBeCloseTo(wanted);
    const missing = withPackSet(set, () => evaluateSweptPathTerrain(r, { drive: ruttedGround(offset, true) }, { surfaceId }));
    expect(missing.status).toBe("NOT_EVALUATED");
    expect(missing.stations.every(s => s.tractor?.breakOverMarginMm == null)).toBe(true);
  }
});
