/**
 * @jest-environment node
 *
 * Scan to walls, first slice (#2272): a linked LAS file read into a bounded sample under the unit and placement the
 * person stated, a plan cut, straight wall candidates fitted to it, and a deviation check. Synthetic clouds only.
 */
import { asElementId, fitHorizontalPlaneCandidates, fitWallCandidates, fitWallOpeningCandidates, readScanCloud, scanCut, scanLinkProblem, scanWallDeviation, ScanReadError, writeLas12, type ScanLink } from "../src";

const LINK: ScanLink = { id: "scan", label: "Test scan", digest: `sha384:${"0".repeat(96)}`, format: "las", units: "m", basis: { kind: "file_origin" } };

/** A seeded generator, so every cloud here is the same each run. */
function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const noise = (sigma: number) => sigma * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return { next, noise };
}

/** Points (m) on a vertical face along a line, every 50 mm and every 150 mm up to 2.55 m, with 2 mm noise. */
function face(r: ReturnType<typeof seeded>, x0: number, y0: number, x1: number, y1: number, out: [number, number, number][]) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  for (let z = 0.15; z < 2.6; z += 0.15) {
    for (let s = 0; s <= len + 1e-9; s += 0.05) {
      const f = s / len;
      out.push([x0 + (x1 - x0) * f + r.noise(0.002), y0 + (y1 - y0) * f + r.noise(0.002), z + r.noise(0.002)]);
    }
  }
}

function wall(r: ReturnType<typeof seeded>, x0: number, y0: number, x1: number, y1: number, thickness: number, out: [number, number, number][]) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const nx = -(y1 - y0) / len * thickness / 2;
  const ny = (x1 - x0) / len * thickness / 2;
  face(r, x0 + nx, y0 + ny, x1 + nx, y1 + ny, out);
  face(r, x0 - nx, y0 - ny, x1 - nx, y1 - ny, out);
}

const cloudOf = (points: [number, number, number][], link: Partial<ScanLink> = {}) => readScanCloud(writeLas12(points), { ...LINK, ...link });
const cutAt = (points: [number, number, number][]) => scanCut(cloudOf(points).points, 1200, 100);

describe("reading a linked LAS file", () => {
  it("reads LAS 1.2 under the stated unit and placement, citing no coordinate system it doesn't carry", () => {
    const points: [number, number, number][] = [[1, 2, 3], [1.5, 2, 3], [4, 5, 0.25]];
    const cloud = readScanCloud(writeLas12(points), { ...LINK, basis: { kind: "stated", translationMm: { x: 1000, y: -500, z: 100 }, rotationDeg: 90 } });
    expect(cloud).toMatchObject({ version: "1.2", pointFormat: 0, pointCount: 3, units: "m", crs: { records: [], wkt: null, interpreted: false } });
    // Turned 90° about the origin, then moved: (1, 2) m becomes (-2000 + 1000, 1000 - 500) mm.
    expect(cloud.points.slice(0, 3)).toEqual([-1000, 500, 3100]);
    expect(cloud.headerBounds).toEqual({ min: [1, 2, 0.25], max: [4, 5, 3] });
  });

  it("takes the unit the person states, never one from the file", () => {
    const inFeet = cloudOf([[10, 0, 0]], { units: "ft" });
    expect(inFeet.points[0]).toBeCloseTo(3048, 1);
    const inMm = cloudOf([[10, 0, 0]], { units: "mm" });
    expect(inMm.points[0]).toBe(10);
  });

  it("refuses a link without a stated unit or placement, or with a digest that isn't sha384", () => {
    expect(scanLinkProblem({ ...LINK, units: undefined as never })).toMatch(/state the unit/);
    expect(scanLinkProblem({ ...LINK, basis: undefined as never })).toMatch(/how it sits in the model/);
    expect(scanLinkProblem({ ...LINK, digest: "sha256:abc" })).toMatch(/sha384/);
    expect(() => readScanCloud(writeLas12([[0, 0, 0]]), { ...LINK, units: "yards" as never })).toThrow(ScanReadError);
  });

  it("refuses LAZ, files that aren't LAS and scans landing far from the model", () => {
    const laz = writeLas12([[0, 0, 0]]);
    laz[104] = 0x80;
    expect(() => readScanCloud(laz, LINK)).toThrow(/compressed \(LAZ\)/);
    expect(() => readScanCloud(new TextEncoder().encode("x y z\n0 0 0\n".padEnd(300, " ")), LINK)).toThrow(/not a LAS file/);
    expect(() => readScanCloud(writeLas12([[500_000, 4_000_000, 10]]), LINK)).toThrow(/100 km/);
  });

  it("cites a WKT coordinate system record as written and reads nothing from it", () => {
    const base = writeLas12([[1, 1, 1]]);
    const wkt = 'PROJCS["Example",UNIT["metre",1]]';
    const vlr = new Uint8Array(54 + wkt.length + 1);
    vlr.set(new TextEncoder().encode("LASF_Projection"), 2);
    new DataView(vlr.buffer).setUint16(18, 2112, true);
    new DataView(vlr.buffer).setUint16(20, wkt.length + 1, true);
    vlr.set(new TextEncoder().encode(wkt), 54);
    const file = new Uint8Array(base.length + vlr.length);
    file.set(base.subarray(0, 227));
    file.set(vlr, 227);
    file.set(base.subarray(227), 227 + vlr.length);
    const v = new DataView(file.buffer);
    v.setUint32(96, 227 + vlr.length, true);
    v.setUint32(100, 1, true);
    const cloud = readScanCloud(file, { ...LINK, units: "mm" });
    expect(cloud.crs).toEqual({ records: [{ where: "vlr", recordId: 2112, bytes: wkt.length + 1 }], wkt, interpreted: false });
    // The WKT says metres; the person said mm, and mm is what's used.
    expect(cloud.points.slice(0, 3)).toEqual([1, 1, 1]);
  });

  it("rebuckets repeatedly when only the last point exceeds the sample cap", () => {
    const points: [number, number, number][] = [];
    for (let x = 0; x <= 100; x++) points.push([x, 0, 0]);
    const cloud = readScanCloud(writeLas12(points), LINK, { samplePoints: 100 });
    expect(cloud.pointCount).toBe(101);
    expect(cloud.points.length).toBeLessThanOrEqual(3 * 100);
    expect(cloud.voxelMm).toBe(1280);
  });

  it("keeps the sample within its cap by coarsening the spacing", () => {
    const r = seeded(1);
    const points: [number, number, number][] = [];
    for (let i = 0; i < 5000; i++) points.push([r.next() * 10, r.next() * 10, r.next() * 3]);
    const cloud = readScanCloud(writeLas12(points), LINK, { samplePoints: 500 });
    expect(cloud.points.length / 3).toBeLessThanOrEqual(500);
    expect(cloud.voxelMm).toBeGreaterThan(20);
    expect(cloud.pointCount).toBe(5000);
  });
});

describe("fitting walls to a cut", () => {
  it("fits one straight 200 mm wall with noise to its centre line", () => {
    const r = seeded(2);
    const pts: [number, number, number][] = [];
    wall(r, 0, 0, 5, 0, 0.2, pts);
    const [fit, ...rest] = fitWallCandidates(cutAt(pts));
    expect(rest).toEqual([]);
    expect(fit).toMatchObject({ faces: 2, thicknessMm: 200 });
    expect(Math.abs(fit!.start.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(fit!.end.y)).toBeLessThanOrEqual(2);
    expect(fit!.lengthMm).toBeGreaterThan(4950);
    expect(fit!.residualMm).toBeLessThan(4);
    expect(fit!.confidence).toBeGreaterThan(0.6);
  });

  it("fits both walls of a corner, meeting near the corner", () => {
    const r = seeded(3);
    const pts: [number, number, number][] = [];
    // Outer faces run to the outer corner, inner faces stop at the inner one.
    face(r, -0.1, -0.1, 4, -0.1, pts);
    face(r, 0.1, 0.1, 4, 0.1, pts);
    face(r, -0.1, -0.1, -0.1, 3, pts);
    face(r, 0.1, 0.1, 0.1, 3, pts);
    const fits = fitWallCandidates(cutAt(pts));
    expect(fits).toHaveLength(2);
    expect(fits.map((f) => [f.faces, Math.abs((f.thicknessMm ?? 0) - 200) <= 3])).toEqual([[2, true], [2, true]]);
    for (const f of fits) expect(Math.min(Math.hypot(f.start.x, f.start.y), Math.hypot(f.end.x, f.end.y))).toBeLessThan(60);
  });

  it("fits a thin partition and keeps it apart from the thick wall beside it", () => {
    const r = seeded(4);
    const pts: [number, number, number][] = [];
    wall(r, 0, 0, 4, 0, 0.2, pts);
    wall(r, 0, 2, 4, 2, 0.075, pts);
    const fits = fitWallCandidates(cutAt(pts));
    expect(fits.map((f) => f.thicknessMm).sort()).toEqual([200, 75]);
  });

  it("offers one face, with no thickness, when the scan saw one side", () => {
    const r = seeded(5);
    const pts: [number, number, number][] = [];
    face(r, 0, 0, 3, 0, pts);
    const [fit] = fitWallCandidates(cutAt(pts));
    expect(fit).toMatchObject({ faces: 1, thicknessMm: null });
    expect(fit!.confidence).toBeLessThanOrEqual(0.5);
  });

  it("finds no walls in a cloud of a floor and scattered clutter", () => {
    const r = seeded(6);
    const pts: [number, number, number][] = [];
    for (let x = 0; x < 5; x += 0.2) for (let y = 0; y < 4; y += 0.2) pts.push([x, y, 0]);
    for (let i = 0; i < 400; i++) pts.push([r.next() * 5, r.next() * 4, 1.15 + r.next() * 0.1]);
    expect(fitWallCandidates(cutAt(pts))).toEqual([]);
  });

  it("splits a wall at a door and is the same every run", () => {
    const r = seeded(7);
    const pts: [number, number, number][] = [];
    wall(r, 0, 0, 1.5, 0, 0.1, pts);
    wall(r, 2.4, 0, 4, 0, 0.1, pts);
    const cut = cutAt(pts);
    const fits = fitWallCandidates(cut);
    expect(fits.map((f) => f.lengthMm > 1400)).toEqual([true, true]);
    expect(fitWallCandidates(cut)).toEqual(fits);
  });
});

describe("deviation from the scan", () => {
  it("measures only the part of the face present at a station on a sloped wall", () => {
    const wall = { id: "slope", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200,
      baseMm: 5000, topMm: 9000, profile: [{ atMm: 0, baseMm: 5000, topMm: 7000 }, { atMm: 4000, baseMm: 5000, topMm: 9000 }] };
    expect(scanWallDeviation([500, 100, 8000], [wall], 10)[0]).toMatchObject({ status: "no_points" });
    expect(scanWallDeviation([3500, 100, 8000], [wall], 10)[0]).toMatchObject({ status: "within", pointCount: 1 });
  });

  it("applies the search radius on both sides of each face, including the boundary", () => {
    const walls = [{ id: "wide", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 400, baseMm: 0, topMm: 2700 }];
    const check = (...offsets: number[]) => scanWallDeviation(offsets.flatMap((y) => [1000, y, 1200]), walls, 10, { searchMm: 50 })[0];
    expect(check(0, 149, -149, 251, -251)).toMatchObject({ status: "no_points", pointCount: 0 });
    expect(check(150, -150, 250, -250)).toMatchObject({ status: "beyond", pointCount: 4, meanMm: 50, maxMm: 50 });
    expect(check(0, 200, -200)).toMatchObject({ status: "within", pointCount: 2, maxMm: 0 });
  });

  it("says a straight wall is within tolerance and a bowed one isn't", () => {
    const r = seeded(8);
    const pts: [number, number, number][] = [];
    wall(r, 0, 0, 4, 0, 0.2, pts);
    // A wall 3 m away whose faces bow 15 mm at the middle.
    for (const side of [-0.1, 0.1]) {
      for (let z = 0.15; z < 2.6; z += 0.15) for (let s = 0; s <= 4; s += 0.05) pts.push([s, 3 + side + 0.015 * Math.sin((Math.PI * s) / 4), z]);
    }
    const cloud = cloudOf(pts);
    const walls = [
      { id: "straight", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200, baseMm: 0, topMm: 2700 },
      { id: "bowed", start: { x: 0, y: 3000 }, end: { x: 4000, y: 3000 }, thicknessMm: 200, baseMm: 0, topMm: 2700 },
      { id: "nowhere", start: { x: 0, y: 9000 }, end: { x: 4000, y: 9000 }, thicknessMm: 200, baseMm: 0, topMm: 2700 },
    ];
    const [straight, bowed, nowhere] = scanWallDeviation(cloud.points, walls, 10);
    expect(straight).toMatchObject({ wallId: "straight", status: "within", beyondTolerance: 0 });
    expect(straight!.maxMm).toBeLessThan(10);
    expect(bowed).toMatchObject({ wallId: "bowed", status: "beyond" });
    expect(bowed!.maxMm).toBeGreaterThan(14);
    expect(nowhere).toEqual({ wallId: "nowhere", pointCount: 0, meanMm: null, maxMm: null, p95Mm: null, beyondTolerance: 0, status: "no_points", measuredMm: 0, unmeasured: [{ fromMm: 0, toMm: 4000 }], facesSeen: 0 });
    expect(straight).toMatchObject({ measuredMm: 4000, unmeasured: [], facesSeen: 2 });
  });

  // #238: a sliver of matching points must not read as a wall the scan agrees with.
  describe("lengths the scan didn't measure", () => {
    const placed = { id: "w", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200, baseMm: 0, topMm: 2700 };
    const at = (from: number, to: number, y = 100) => Array.from({ length: Math.round((to - from) / 50) + 1 }, (_, i) => [from + 50 * i, y, 1200]).flat();
    const check = (points: number[], wall = placed, gapMm?: number) => scanWallDeviation(points, [wall], 10, gapMm === undefined ? {} : { gapMm })[0];

    it("lists what is past the end of a partial scan, from the wall's start", () => {
      expect(check(at(0, 400))).toMatchObject({ status: "within", measuredMm: 400, unmeasured: [{ fromMm: 400, toMm: 4000 }], facesSeen: 1 });
      const reversed = { ...placed, start: placed.end, end: placed.start };
      expect(check(at(0, 400), reversed)).toMatchObject({ measuredMm: 400, unmeasured: [{ fromMm: 0, toMm: 3600 }] });
    });

    it("lists a hidden middle and both hidden ends", () => {
      expect(check([...at(500, 1500), ...at(2500, 3500)])).toMatchObject({ measuredMm: 2000,
        unmeasured: [{ fromMm: 0, toMm: 500 }, { fromMm: 1500, toMm: 2500 }, { fromMm: 3500, toMm: 4000 }] });
    });

    it("counts a length seen from either side, at any height", () => {
      expect(check([...at(0, 2000), ...at(2000, 4000, -100)])).toMatchObject({ unmeasured: [], measuredMm: 4000, facesSeen: 2 });
    });

    it("takes a gap of exactly the limit as measured and a longer one as not", () => {
      const points = [...at(0, 1000), ...at(1250, 4000)];
      expect(check(points)).toMatchObject({ unmeasured: [] });
      expect(check(points, placed, 249)).toMatchObject({ unmeasured: [{ fromMm: 1000, toMm: 1250 }] });
    });

    it("uses both faces and stations of the arc, with no credit for a point past the end", () => {
      const path = { kind: "path", levelId: asElementId("L1"), start: placed.start, startStationMm: 7000,
        segments: [{ kind: "arc", to: placed.end, bulge: 1 }], offsetMm: 0, lateral: "center" } as const;
      // Radius 2 m semicircle, thickness 200 mm. Stations run from 0 to 2π m.
      const points = [0, 100, 1200, 2000, -1900, 1200, 2000, -2100, 1100];
      const [row] = scanWallDeviation(points, [{ ...placed, path }], 10);
      expect(row).toMatchObject({ status: "within", pointCount: 2, facesSeen: 2, measuredMm: 0,
        unmeasured: [{ fromMm: 0, toMm: 3142 }, { fromMm: 3142, toMm: 6283 }] });
    });

    it("totals observed spans before rounding the displayed gap endpoints", () => {
      const points = [500, 1500, 2500, 3500].flatMap((x) => [x + 0.49, 100, 1200, x + 50.51, 100, 1200]);
      expect(check(points)?.measuredMm).toBe(200);
    });

    it("leaves the distances and the status as they were", () => {
      expect(check(at(0, 400, 130))).toMatchObject({ status: "beyond", pointCount: 9, meanMm: 30, maxMm: 30, beyondTolerance: 9 });
    });
  });
});

describe("fitting horizontal planes and wall openings", () => {
  it("fits floor and ceiling planes sorted by elevation while ignoring vertical wall scanlines", () => {
    const r = seeded(22);
    const pts: [number, number, number][] = [];
    for (const z of [0, 2.8]) {
      for (let x = 0; x <= 4; x += 0.2) for (let y = 0; y <= 3; y += 0.2) pts.push([x, y, z + r.noise(0.002)]);
    }
    wall(r, 0, 0, 4, 0, 0.2, pts);
    wall(r, 0, 3, 4, 3, 0.2, pts);
    const cloud = cloudOf(pts);
    const planes = fitHorizontalPlaneCandidates(cloud.points);
    expect(planes).toHaveLength(2);
    expect(planes[0]).toMatchObject({ role: "floor" });
    expect(Math.abs(planes[0]!.elevationMm)).toBeLessThanOrEqual(5);
    expect(planes[1]).toMatchObject({ role: "ceiling" });
    expect(Math.abs(planes[1]!.elevationMm - 2800)).toBeLessThanOrEqual(5);
    expect(fitHorizontalPlaneCandidates(cloud.points)).toEqual(planes);
  });

  it("fits door and window gaps in a wall and excludes unmeasured ends", () => {
    const pts: number[] = [];
    for (let z = 50; z <= 2750; z += 100) {
      for (let x = 0; x <= 6000; x += 80) {
        if (x > 1000 && x < 1900 && z < 2100) continue; // door
        if (x > 3200 && x < 4400 && z >= 900 && z < 2100) continue; // window
        pts.push(x, -100, z, x, 100, z);
      }
    }
    const fit = fitWallOpeningCandidates(pts, {
      start: { x: 0, y: 0 }, end: { x: 8000, y: 0 }, thicknessMm: 200, baseElevationMm: 0, heightMm: 2800,
    });
    expect(fit.unmeasuredSpans).toEqual([{ fromMm: 6000, toMm: 8000 }]);
    expect(fit.openings.map((o) => o.kind)).toEqual(["door", "window"]);
    expect(fit.openings[0]!.sillMm).toBe(0);
    expect(fit.openings[1]!.sillMm).toBeGreaterThan(750);
  });
});
