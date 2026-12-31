/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 *
 * #2272 (Later Step 2): pure geometric comparison of a linked point cloud against modeled walls, slabs, and ceilings,
 * plus detection of strong unmodeled scan planes. Synthetic clouds only.
 */
import {
  compareScanToSurfaces,
  readScanCloud,
  writeLas12,
  type ScanCompareSurfaceInput,
  type ScanCompareWallInput,
  type ScanLink,
} from "../src";

const LINK: ScanLink = {
  id: "scan-compare-test",
  label: "Synthetic scan compare test",
  digest: `sha384:${"c".repeat(96)}`,
  format: "las",
  units: "m",
  basis: { kind: "file_origin" },
  synthetic: true,
};

function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const noise = (sigma: number) => sigma * Math.sqrt(-2 * Math.log(Math.max(1e-9, 1 - next()))) * Math.cos(2 * Math.PI * next());
  return { next, noise };
}

function addWallFace(
  r: ReturnType<typeof seeded>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  out: [number, number, number][],
  opts: { readonly tiltTopM?: number; readonly zMaxM?: number } = {},
) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const nx = -(y1 - y0) / len;
  const ny = (x1 - x0) / len;
  const zMax = opts.zMaxM ?? 2.7;
  const tiltTop = opts.tiltTopM ?? 0;
  for (let z = 0.15; z <= zMax - 0.15 + 1e-9; z += 0.15) {
    const shift = tiltTop * (z / zMax);
    for (let s = 0; s <= len + 1e-9; s += 0.08) {
      const f = s / len;
      out.push([
        x0 + (x1 - x0) * f + nx * shift + r.noise(0.0015),
        y0 + (y1 - y0) * f + ny * shift + r.noise(0.0015),
        z + r.noise(0.0015),
      ]);
    }
  }
}

function addTwoFaceWall(
  r: ReturnType<typeof seeded>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thicknessM: number,
  out: [number, number, number][],
  opts: { readonly tiltTopM?: number; readonly zMaxM?: number } = {},
) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const nx = (-(y1 - y0) / len) * (thicknessM / 2);
  const ny = ((x1 - x0) / len) * (thicknessM / 2);
  addWallFace(r, x0 + nx, y0 + ny, x1 + nx, y1 + ny, out, opts);
  addWallFace(r, x0 - nx, y0 - ny, x1 - nx, y1 - ny, out, opts);
}

function addHorizontalPlane(
  r: ReturnType<typeof seeded>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  zAt: (x: number, y: number) => number,
  out: [number, number, number][],
  stepM = 0.2,
) {
  for (let x = x0; x <= x1 + 1e-9; x += stepM) {
    for (let y = y0; y <= y1 + 1e-9; y += stepM) {
      out.push([x + r.noise(0.0015), y + r.noise(0.0015), zAt(x, y) + r.noise(0.0015)]);
    }
  }
}

const cloudOf = (pts: [number, number, number][]) => readScanCloud(writeLas12(pts), LINK);

describe("compareScanToSurfaces (#2272 later step 2)", () => {
  it("classifies matching, shifted (+60 mm), thickness-changed, out-of-plumb, single-face, and unverified walls accurately", () => {
    const r = seeded(227210);
    const pts: [number, number, number][] = [];

    // 1. Matching 200 mm wall along X at y = 0, x: 0..4 m.
    addTwoFaceWall(r, 0, 0, 4, 0, 0.2, pts);

    // 2. Shifted +60 mm (+Y, left normal) 200 mm wall modeled at y = 4 m, scanned at y = 4.06 m.
    addTwoFaceWall(r, 0, 4.06, 4, 4.06, 0.2, pts);

    // 3. Thin 100 mm partition shifted +80 mm (> half thickness!) modeled at y = 8 m, scanned at y = 8.08 m.
    addTwoFaceWall(r, 0, 8.08, 4, 8.08, 0.1, pts);

    // 4. Out-of-plumb wall modeled plumb at y = 12 m, leans +45 mm at top (z = 2.7 m).
    addTwoFaceWall(r, 0, 12, 4, 12, 0.2, pts, { tiltTopM: 0.045, zMaxM: 2.7 });

    // 5. Thickness-changed wall modeled 200 mm at y = 16 m, scanned 240 mm thick (centered).
    addTwoFaceWall(r, 0, 16, 4, 16, 0.24, pts);

    // 6. Single-face scanned wall modeled at y = 20 m, only +Y face scanned shifted +50 mm (at y = 20.15 m).
    addWallFace(r, 0, 20.15, 4, 20.15, pts);

    // 7. Unmodeled as-built partition at x = 8 m, y: 0..3 m, 120 mm thick.
    addTwoFaceWall(r, 8, 0, 8, 3, 0.12, pts);

    const cloud = cloudOf(pts);
    const walls: ScanCompareWallInput[] = [
      { id: "w-match", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200, baseMm: 0, topMm: 2700 },
      { id: "w-shift60", start: { x: 0, y: 4000 }, end: { x: 4000, y: 4000 }, thicknessMm: 200, baseMm: 0, topMm: 2700 },
      { id: "w-thin80", start: { x: 0, y: 8000 }, end: { x: 4000, y: 8000 }, thicknessMm: 100, baseMm: 0, topMm: 2700 },
      { id: "w-tilt", start: { x: 0, y: 12000 }, end: { x: 4000, y: 12000 }, thicknessMm: 200, baseMm: 0, topMm: 2700 },
      { id: "w-thick", start: { x: 0, y: 16000 }, end: { x: 4000, y: 16000 }, thicknessMm: 200, baseMm: 0, topMm: 2700 },
      { id: "w-oneface", start: { x: 0, y: 20000 }, end: { x: 4000, y: 20000 }, thicknessMm: 200, baseMm: 0, topMm: 2700 },
      { id: "w-unscanned", start: { x: 0, y: 30000 }, end: { x: 4000, y: 30000 }, thicknessMm: 200, baseMm: 0, topMm: 2700 },
    ];

    const res = compareScanToSurfaces(cloud.points, walls, [], { toleranceMm: 15, searchBandMm: 250, minPoints: 10 });
    expect(compareScanToSurfaces(cloud.points, walls, [], { toleranceMm: 15, searchBandMm: 250, minPoints: 10 })).toEqual(res);

    const byId = new Map(res.elements.map((e) => [e.elementId, e]));

    const match = byId.get("w-match")!;
    expect(match.status).toBe("matches");
    expect(match.facesSeen).toBe(2);
    expect(Math.abs(match.signedOffsetMm!)).toBeLessThan(3);
    expect(match.rmsDeviationMm!).toBeLessThan(4);
    expect(match.coverage).toBeGreaterThan(0.95);
    expect(Math.abs(match.measuredThicknessMm! - 200)).toBeLessThan(3);
    expect(Math.abs(match.thicknessDeltaMm!)).toBeLessThan(3);
    expect(Math.abs(match.outOfPlumbMm!)).toBeLessThan(4);

    const shift60 = byId.get("w-shift60")!;
    expect(shift60.status).toBe("out_of_tolerance");
    expect(shift60.facesSeen).toBe(2);
    expect(Math.abs(shift60.signedOffsetMm! - 60)).toBeLessThan(3);
    expect(Math.abs(shift60.rmsDeviationMm! - 60)).toBeLessThan(3);
    expect(Math.abs(shift60.measuredThicknessMm! - 200)).toBeLessThan(3);

    const thin80 = byId.get("w-thin80")!;
    expect(thin80.status).toBe("out_of_tolerance");
    expect(thin80.facesSeen).toBe(2);
    expect(Math.abs(thin80.signedOffsetMm! - 80)).toBeLessThan(3);
    expect(Math.abs(thin80.measuredThicknessMm! - 100)).toBeLessThan(3);

    const tilt = byId.get("w-tilt")!;
    expect(tilt.status).toBe("out_of_tolerance");
    expect(tilt.outOfPlumbMm).not.toBeNull();
    expect(Math.abs(tilt.outOfPlumbMm! - 45)).toBeLessThan(4);

    const thick = byId.get("w-thick")!;
    expect(thick.status).toBe("out_of_tolerance");
    expect(thick.facesSeen).toBe(2);
    expect(Math.abs(thick.measuredThicknessMm! - 240)).toBeLessThan(3);
    expect(Math.abs(thick.thicknessDeltaMm! - 40)).toBeLessThan(3);
    expect(Math.abs(thick.rmsDeviationMm! - 20)).toBeLessThan(3);

    const oneFace = byId.get("w-oneface")!;
    expect(oneFace.status).toBe("out_of_tolerance");
    expect(oneFace.facesSeen).toBe(1);
    expect(oneFace.measuredThicknessMm).toBeNull();
    expect(oneFace.thicknessDeltaMm).toBeNull();
    expect(Math.abs(oneFace.signedOffsetMm! - 50)).toBeLessThan(3);

    const unscanned = byId.get("w-unscanned")!;
    expect(unscanned.status).toBe("unverified");
    expect(unscanned.pointCount).toBe(0);
    expect(unscanned.coverage).toBe(0);
    expect(unscanned.signedOffsetMm).toBeNull();
    expect(unscanned.rmsDeviationMm).toBeNull();
    expect(unscanned.maxDeviationMm).toBeNull();

    // Unmodeled partition at x = 8000 mm surfaced cleanly!
    const verticalUnmodeled = res.unmodeledPlanes.filter((p) => p.orientation === "vertical");
    expect(verticalUnmodeled).toHaveLength(1);
    expect(Math.abs(verticalUnmodeled[0]!.start.x - 8000)).toBeLessThan(30);
    expect(Math.abs(verticalUnmodeled[0]!.lengthMm - 3000)).toBeLessThan(150);
  });

  it("compares flat slabs, shifted slabs (+40 mm), sloped slabs, and ceilings without vertical wall-point pollution", () => {
    const r = seeded(227211);
    const pts: [number, number, number][] = [];

    // Room 1 (x: 0..6 m, y: 0..4 m): flat floor at z = 0, ceiling at z = 2.7 m, plus standing interior partition at x = 3 m!
    addHorizontalPlane(r, 0.2, 0.2, 5.8, 3.8, () => 0, pts);
    addHorizontalPlane(r, 0.2, 0.2, 5.8, 3.8, () => 2.7, pts);
    addTwoFaceWall(r, 3.0, 0.2, 3.0, 3.8, 0.1, pts);

    // Room 2 (x: 8..12 m, y: 0..4 m): slab built +40 mm high (z = 0.04 m) and unmodeled ceiling at z = 2.9 m.
    addHorizontalPlane(r, 8.2, 0.2, 11.8, 3.8, () => 0.04, pts);
    addHorizontalPlane(r, 8.2, 0.2, 11.8, 3.8, () => 2.9, pts);

    // Ramp slab (x: 0..4 m, y: 6..9 m): rises 5% along +X from z = 0 at x = 0.
    addHorizontalPlane(r, 0.2, 6.2, 3.8, 8.8, (x) => 0.05 * x, pts);

    const cloud = cloudOf(pts);
    const surfaces: ScanCompareSurfaceInput[] = [
      {
        id: "slab-match",
        kind: "slab",
        outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }],
        elevationMm: 0,
      },
      {
        id: "ceil-match",
        kind: "ceiling",
        outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }],
        elevationMm: 2700,
      },
      {
        id: "slab-high40",
        kind: "slab",
        outline: [{ x: 8000, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 4000 }, { x: 8000, y: 4000 }],
        elevationMm: 0,
      },
      {
        id: "slab-ramp",
        kind: "slab",
        outline: [{ x: 0, y: 6000 }, { x: 4000, y: 6000 }, { x: 4000, y: 9000 }, { x: 0, y: 9000 }],
        elevationMm: 0,
        tilt: { at: { x: 0, y: 6000 }, rise: { x: 0.05, y: 0 } },
      },
      {
        id: "ceil-unscanned",
        kind: "ceiling",
        outline: [{ x: 20000, y: 20000 }, { x: 24000, y: 20000 }, { x: 24000, y: 24000 }, { x: 20000, y: 24000 }],
        elevationMm: 2700,
      },
    ];

    const res = compareScanToSurfaces(cloud.points, [], surfaces, { toleranceMm: 15, searchBandMm: 250, minPoints: 10 });
    const byId = new Map(res.elements.map((e) => [e.elementId, e]));

    // Standing partition inside Room 1 must NOT pollute slab-match or ceil-match!
    const slabMatch = byId.get("slab-match")!;
    expect(slabMatch.status).toBe("matches");
    expect(Math.abs(slabMatch.elevationOffsetMm!)).toBeLessThan(3);
    expect(slabMatch.rmsDeviationMm!).toBeLessThan(4);

    const ceilMatch = byId.get("ceil-match")!;
    expect(ceilMatch.status).toBe("matches");
    expect(Math.abs(ceilMatch.elevationOffsetMm!)).toBeLessThan(3);
    expect(ceilMatch.rmsDeviationMm!).toBeLessThan(4);

    const slabHigh = byId.get("slab-high40")!;
    expect(slabHigh.status).toBe("out_of_tolerance");
    expect(Math.abs(slabHigh.elevationOffsetMm! - 40)).toBeLessThan(3);
    expect(Math.abs(slabHigh.rmsDeviationMm! - 40)).toBeLessThan(3);

    const ramp = byId.get("slab-ramp")!;
    expect(ramp.status).toBe("matches");
    expect(Math.abs(ramp.elevationOffsetMm!)).toBeLessThan(3);

    const unscanned = byId.get("ceil-unscanned")!;
    expect(unscanned.status).toBe("unverified");
    expect(unscanned.pointCount).toBe(0);
    expect(unscanned.elevationOffsetMm).toBeNull();

    // Unmodeled ceiling at z = 2900 mm over Room 2 is detected!
    const horizUnmodeled = res.unmodeledPlanes.filter((p) => p.orientation === "horizontal");
    expect(horizUnmodeled.some((p) => Math.abs(p.elevationMm - 2900) <= 15)).toBe(true);
  });
});
