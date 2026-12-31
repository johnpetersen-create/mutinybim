// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  executeCommand,
  readScanCloud,
  withUpgradePolicy,
  writeLas12,
  type Command,
  type ModelState,
  type Revision,
  type ScanCloud,
  type ScanLink,
} from "@permitzip/bim-kernel";
import {
  compareScannedServicesInZone,
  elementShape,
  SERVICES_SCAN_COMPARE_NOTE,
  ServicesInZoneError,
  ServicesScanCompareError,
} from "@permitzip/bim-lint";

installFirstPartyAddOns();

const FT = 304.8;
const IN = 25.4;

function apply(model: ModelState, ...commands: Command[]): ModelState {
  return withUpgradePolicy(
    () => true,
    () => {
      let current = model;
      for (const cmd of commands) {
        const res = executeCommand(current, cmd);
        if (!res.ok) throw new Error(`${cmd.type}: ${res.error.message}`);
        current = { ...res.model, revision: (current.revision + 1) as Revision };
      }
      return current;
    },
  );
}

function emptyModel(): ModelState {
  return { modelId: "lint-scan-compare", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

/** Build a verified ScanCloud from model-mm points through the kernel's own LAS writer + `readScanCloud` registration path. */
function scanFromMmPoints(
  pointsMm: readonly (readonly [number, number, number])[],
  options: {
    readonly id?: string;
    readonly translationMm?: { readonly x: number; readonly y: number; readonly z: number };
    readonly rotationDeg?: number;
    readonly voxelMm?: number;
  } = {},
): ScanCloud {
  const tx = options.translationMm?.x ?? 0;
  const ty = options.translationMm?.y ?? 0;
  const tz = options.translationMm?.z ?? 0;
  const rad = ((options.rotationDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(-rad);
  const sin = Math.sin(-rad);
  // Inverse-transform model mm into file metres so `readScanCloud` exercises the real kernel transform.
  const filePointsM: [number, number, number][] = pointsMm.map(([x, y, z]) => {
    const dx = x - tx;
    const dy = y - ty;
    const dz = z - tz;
    const fx = dx * cos - dy * sin;
    const fy = dx * sin + dy * cos;
    return [fx / 1000, fy / 1000, dz / 1000];
  });
  const bytes = writeLas12(filePointsM, { generator: "services-scan-compare.test" });
  const digest = `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
  const link: ScanLink = {
    id: options.id ?? "test-scan",
    label: "Synthetic test scan",
    digest,
    format: "las",
    units: "m",
    basis:
      tx === 0 && ty === 0 && tz === 0 && (options.rotationDeg ?? 0) === 0
        ? { kind: "file_origin" }
        : { kind: "stated", translationMm: { x: tx, y: ty, z: tz }, rotationDeg: options.rotationDeg ?? 0 },
    synthetic: true,
  };
  return readScanCloud(bytes, link, { voxelMm: options.voxelMm ?? 10 });
}

/** Sample cylindrical surface points along an X-axis run from x0..x1 centered at (cy, cz) with radius r (all mm). */
function cylinderPointsAlongX(x0: number, x1: number, cy: number, cz: number, r: number, stepMm = 40): [number, number, number][] {
  const pts: [number, number, number][] = [];
  const angles = [0, Math.PI / 3, (2 * Math.PI) / 3, Math.PI, (4 * Math.PI) / 3, (5 * Math.PI) / 3];
  for (let x = x0; x <= x1; x += stepMm) {
    for (const a of angles) {
      pts.push([x, cy + r * Math.cos(a), cz + r * Math.sin(a)]);
    }
  }
  return pts;
}

/** Sample vertical cylindrical surface points along Z from z0..z1 centered at (cx, cy) with radius r (all mm). */
function cylinderPointsAlongZ(cx: number, cy: number, z0: number, z1: number, r: number, stepMm = 40): [number, number, number][] {
  const pts: [number, number, number][] = [];
  const angles = [0, Math.PI / 3, (2 * Math.PI) / 3, Math.PI, (4 * Math.PI) / 3, (5 * Math.PI) / 3];
  for (let z = z0; z <= z1; z += stepMm) {
    for (const a of angles) {
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a), z]);
    }
  }
  return pts;
}

function buildWallServicesModel(): ModelState {
  // 200 mm thick wall along X from 0 to 6000 mm at y = 0 (faces at y = -100 and y = +100).
  return apply(
    emptyModel(),
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "create_element",
      elementId: "wall-1",
      levelId: "L1",
      kind: "wall",
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
      size: { thicknessMm: 200, heightMm: 3000 },
    },
    // Confirmed 1 in. copper pipe running vertically inside wall at x = 1500, y = 0, z = 400..2600
    {
      type: "route_run",
      idPrefix: "pipe-ok",
      levelId: "L1",
      domain: "pipe",
      system: { id: "sys-dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
      size: { shape: "pipe", nominalMm: 25, material: "copper" },
      elevationMm: 400,
      points: [
        { x: 1500, y: 0, elevationMm: 400 },
        { x: 1500, y: 0, elevationMm: 2600 },
      ],
    },
    // Shifted 6 in. round duct running horizontally along X behind the wall's left (+y) face: modeled at y = 260, z = 1500, x = 2200..3600
    {
      type: "route_run",
      idPrefix: "duct-shifted",
      levelId: "L1",
      domain: "duct",
      system: { id: "sys-sa", kind: "supply_air", name: "Supply air" },
      size: { shape: "round", diameter: 6 * IN },
      elevationMm: 1500,
      points: [
        { x: 2200, y: 260 },
        { x: 3600, y: 260 },
      ],
    },
    // Concealed 3/4 in. conduit inside wall at x = 4800, y = 0, z = 500..2500 (will get 0 scan points -> unverified)
    {
      type: "route_run",
      idPrefix: "conduit-hidden",
      levelId: "L1",
      domain: "conduit",
      system: { id: "sys-pwr", kind: "power", name: "Power" },
      size: { shape: "conduit", tradeSizeMm: 0.75 * IN, conduitType: "emt" },
      elevationMm: 500,
      points: [
        { x: 4800, y: 0, elevationMm: 500 },
        { x: 4800, y: 0, elevationMm: 2500 },
      ],
    },
  );
}

describe("compareScannedServicesInZone (@permitzip/bim-lint)", () => {
  it("classifies confirmed pipe, shifted 6 in. duct (120 mm offset), concealed conduit (unverified), and unmodeled cluster while ignoring host wall faces", () => {
    const model = buildWallServicesModel();
    const pts: [number, number, number][] = [];

    // 1. Host wall face drywall points at y = -100 and y = +100 (must be ignored — never trigger shifted or unmodeled!)
    for (let x = 500; x <= 5500; x += 80) {
      for (let z = 600; z <= 2200; z += 120) {
        pts.push([x, -100, z]);
        pts.push([x, 100, z]);
      }
    }

    // 2. Confirmed pipe at x = 1500, y = 0, z = 900..1800 (1 in. copper OD ~28.6 mm -> radius 14.3 mm, +5 mm off center in x)
    pts.push(...cylinderPointsAlongZ(1505, 0, 900, 1800, 14.3, 45));

    // 3. Shifted 6 in. duct (radius ~76.2 mm): modeled at y = 260, z = 1500; scanned at y = 260, z = 1620 (+120 mm shift in Z!)
    //    Note: its lower rim at z = 1543.8 grazes inside the modeled duct's upper rim (1576.2) — must STILL classify as shifted!
    pts.push(...cylinderPointsAlongX(2400, 3400, 260, 1620, 76.2, 50));

    // 4. Concealed conduit at x = 4800 gets 0 scan points (plus 2 stray noise points < minPoints = 5 elsewhere)
    pts.push([4800, 0, 1200], [4805, 0, 1250]);

    // 5. Unmodeled pipe inside the cut zone at x = 4000, y = 0, z = 1000..1600
    pts.push(...cylinderPointsAlongZ(4000, 0, 1000, 1600, 16, 40));

    // 6. Unrelated cluster OUTSIDE the cut zone (at x = 5800, outside region 500..5200, inside searchRadius) — must NOT be reported in unmodeled
    pts.push(...cylinderPointsAlongZ(5450, 0, 1000, 1400, 16, 40));

    // Exercise kernel registration transform (translation + 30 deg rotation) via readScanCloud!
    const scan = scanFromMmPoints(pts, {
      id: "field-scan-01",
      translationMm: { x: 12000, y: -4500, z: 300 },
      rotationDeg: 30,
      voxelMm: 10,
    });

    const result = compareScannedServicesInZone(model, {
      zone: {
        wall: "wall-1",
        face: "right",
        region: { fromMm: 500, toMm: 5200, bottomMm: 600, topMm: 2200 },
        behindMm: 300,
        marginMm: 0,
      },
      scan,
      toleranceMm: 25,
      searchRadiusMm: 300,
      minPoints: 5,
    });

    expect(result.note).toBe(SERVICES_SCAN_COMPARE_NOTE);
    expect(result.scan.linkId).toBe("field-scan-01");
    expect(result.scan.pointsInZone).toBeGreaterThan(100);
    expect(result.counts).toEqual({ confirmed: 1, shifted: 1, unverified: 1, unmodeled: 1 });

    const confirmed = result.services.find((s) => s.service.id.startsWith("pipe-ok"));
    expect(confirmed).toBeDefined();
    expect(confirmed!.status).toBe("confirmed");
    expect(confirmed!.pointCount).toBeGreaterThanOrEqual(30);
    expect(confirmed!.meanDeviationMm).not.toBeNull();
    expect(confirmed!.meanDeviationMm!).toBeLessThanOrEqual(10);
    expect(confirmed!.maxDeviationMm!).toBeLessThanOrEqual(25);
    expect(confirmed!.shiftDistanceMm).toBeNull();
    expect(confirmed!.offsetMm).not.toBeNull();
    expect(Math.abs(confirmed!.offsetMm!.dx - 5)).toBeLessThan(3);

    const shifted = result.services.find((s) => s.service.id.startsWith("duct-shifted"));
    expect(shifted).toBeDefined();
    expect(shifted!.status).toBe("shifted");
    expect(shifted!.pointCount).toBeGreaterThanOrEqual(30);
    expect(shifted!.shiftDistanceMm).not.toBeNull();
    expect(Math.abs(shifted!.shiftDistanceMm! - 120)).toBeLessThan(10);
    expect(shifted!.offsetMm).not.toBeNull();
    expect(Math.abs(shifted!.offsetMm!.dz - 120)).toBeLessThan(10);
    expect(shifted!.scannedCenterMm).not.toBeNull();
    expect(shifted!.message).toMatch(/NOT where the model says/i);

    const unverified = result.services.find((s) => s.service.id.startsWith("conduit-hidden"));
    expect(unverified).toBeDefined();
    expect(unverified!.status).toBe("unverified");
    expect(unverified!.pointCount).toBe(2);
    expect(unverified!.meanDeviationMm).toBeNull();
    expect(unverified!.shiftDistanceMm).toBeNull();
    expect(unverified!.offsetMm).toBeNull();
    expect(unverified!.message).toMatch(/never assume absent/i);
    expect(unverified!.message).not.toMatch(/is absent|missing from site|safe to cut/i);

    expect(result.unmodeled).toHaveLength(1);
    const unmodeled = result.unmodeled[0]!;
    expect(unmodeled.id).toBe("unmodeled-1");
    expect(unmodeled.pointCount).toBeGreaterThanOrEqual(30);
    expect(Math.abs(unmodeled.centerMm.x - 4000)).toBeLessThan(20);
    expect(Math.abs(unmodeled.centerMm.y)).toBeLessThan(20);
    expect(unmodeled.warning).toMatch(/unmodeled/i);
  });

  it("detects a shifted small pipe displaced 120 mm along Y with exact shift distance and offset vector", () => {
    const model = apply(
      emptyModel(),
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      {
        type: "route_run",
        idPrefix: "pipe-y",
        levelId: "L1",
        domain: "pipe",
        system: { id: "sys-hw", kind: "domestic_hot_water", name: "Domestic hot water" },
        size: { shape: "pipe", nominalMm: 25, material: "copper" },
        elevationMm: 1200,
        points: [
          { x: 1000, y: 500 },
          { x: 2000, y: 500 },
        ],
      },
    );
    // Scanned pipe shifted +120 mm along Y (centered at y = 620, z = 1200)
    const scan = scanFromMmPoints(cylinderPointsAlongX(1100, 1900, 620, 1200, 14.3, 40));
    const result = compareScannedServicesInZone(model, {
      zone: { box: { min: { x: 900, y: 300, z: 1000 }, max: { x: 2100, y: 700, z: 1400 } }, marginMm: 0 },
      scan,
      toleranceMm: 25,
      searchRadiusMm: 300,
      minPoints: 5,
    });
    expect(result.counts).toEqual({ confirmed: 0, shifted: 1, unverified: 0, unmodeled: 0 });
    const s = result.services[0]!;
    expect(s.status).toBe("shifted");
    expect(Math.abs(s.shiftDistanceMm! - 120)).toBeLessThan(3);
    expect(Math.abs(s.offsetMm!.dy - 120)).toBeLessThan(3);
    expect(Math.abs(s.offsetMm!.dx)).toBeLessThan(3);
    expect(Math.abs(s.offsetMm!.dz)).toBeLessThan(3);
  });

  it("ignores floor slab top/bottom face points while reporting an unmodeled pipe through the slab", () => {
    const model = apply(
      emptyModel(),
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 10 * FT },
      {
        type: "create_element",
        elementId: "slab-2",
        levelId: "L2",
        kind: "slab",
        placement: {
          kind: "area",
          outline: [
            { x: 0, y: 0 },
            { x: 4000, y: 0 },
            { x: 4000, y: 4000 },
            { x: 0, y: 4000 },
          ],
        },
        size: { thicknessMm: 200 },
      },
    );
    const slabTop = 10 * FT;
    const slabBot = slabTop - 200;
    const pts: [number, number, number][] = [];
    // Dense floor top and bottom face scan points
    for (let x = 500; x <= 3500; x += 100) {
      for (let y = 500; y <= 3500; y += 100) {
        pts.push([x, y, slabTop]);
        pts.push([x, y, slabBot]);
      }
    }
    // Unmodeled vertical pipe running through the slab cavity at (2000, 2000)
    pts.push(...cylinderPointsAlongZ(2000, 2000, slabBot + 25, slabTop - 25, 20, 25));

    const result = compareScannedServicesInZone(model, {
      zone: { floor: "slab-2", face: "top", marginMm: 0 },
      scan: scanFromMmPoints(pts),
      toleranceMm: 25,
      searchRadiusMm: 250,
      minPoints: 5,
    });

    expect(result.counts).toEqual({ confirmed: 0, shifted: 0, unverified: 0, unmodeled: 1 });
    expect(Math.abs(result.unmodeled[0]!.centerMm.x - 2000)).toBeLessThan(15);
    expect(Math.abs(result.unmodeled[0]!.centerMm.y - 2000)).toBeLessThan(15);
  });

  it("preserves notChecked when a service's geometry cannot be read", () => {
    const model = buildWallServicesModel();
    const scan = scanFromMmPoints([[1500, 0, 1200], [1510, 0, 1210], [1520, 0, 1220]]);
    const result = compareScannedServicesInZone(
      model,
      { zone: { wall: "wall-1", marginMm: 0 }, scan },
      {
        readShape: (elements, el, levels, onError) => {
          if (el.kind === "run_segment" && el.id.startsWith("conduit-hidden")) {
            throw new Error("corrupt conduit profile");
          }
          return elementShape(elements, el, levels, onError);
        },
      },
    );
    expect(result.notChecked).toEqual([
      expect.objectContaining({
        id: expect.stringMatching(/^conduit-hidden/),
        reason: expect.stringContaining("corrupt conduit profile"),
      }),
    ]);
  });

  it("fails closed on invalid or uncalibrated scans and bad thresholds", () => {
    const model = buildWallServicesModel();
    const validScan = scanFromMmPoints([[1500, 0, 1200]]);
    const zone = { wall: "wall-1" } as const;

    expect(() => compareScannedServicesInZone(model, { zone, scan: undefined as never })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone, scan: { ...validScan, points: [] } })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone, scan: { ...validScan, points: [1, 2] } })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone, scan: { ...validScan, points: [1, Number.NaN, 3] } })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone, scan: { ...validScan, basis: { kind: "stated", translationMm: { x: Number.NaN, y: 0, z: 0 }, rotationDeg: 0 } } })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone, scan: validScan, toleranceMm: 0 })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone, scan: validScan, toleranceMm: -5 })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone, scan: validScan, toleranceMm: 50, searchRadiusMm: 25 })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone, scan: validScan, minPoints: 0 })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone, scan: validScan, minPoints: 2.5 })).toThrow(ServicesScanCompareError);
    expect(() => compareScannedServicesInZone(model, { zone: { wall: "no-such-wall" }, scan: validScan })).toThrow(ServicesInZoneError);
  });
});
