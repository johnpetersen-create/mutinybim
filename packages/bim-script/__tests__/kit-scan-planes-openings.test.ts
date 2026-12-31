/**
 * @jest-environment node
 *
 * #2272 (Later Step 1): horizontal planes (floors/ceilings) and wall openings (doors/windows) fitted from linked
 * point clouds. Read-only, deterministic, strict option checking, and reads.pointClouds gate.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { showcaseScanCloud } from "@permitzip/bim-first-party/seed";
import {
  DEFAULT_SETTINGS,
  asRevision,
  executeCommand,
  readScanCloud,
  withUpgradePolicy,
  writeLas12,
  type ModelState,
  type ScanCloud,
  type ScanLink,
} from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { PROTOCOL_FEATURES, SERVER_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import {
  building,
  defineScript,
  modelSliceSchema,
  runScript,
  sliceModel,
  units,
  type HorizontalPlaneCandidate,
  type ScriptOutput,
  type WallOpeningsReport,
} from "../src";

installFirstPartyAddOns();

const allFeatures = [...new Set([...SERVER_FEATURES, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
const features = new Set<string>(allFeatures);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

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

/**
 * Synthetic 6 m × 4 m room (x: 0..6 m, y: 0..4 m, z: 0..2.8 m):
 * - Floor plane at z = 0 (extends across x: 0..6, y: 0..4, including right through the doorway)
 * - Ceiling plane at z = 2.8 m
 * - South wall (y = 0, x: 0..6 m, 200 mm thick) with:
 *     - Door gap: x ∈ [1.0, 1.9] m (width 900 mm, centre 1450 mm), z ∈ [0, 2.1] m
 *     - Window gap: x ∈ [3.2, 4.4] m (width 1200 mm, centre 3800 mm), z ∈ [0.9, 2.1] m
 * - North wall (y = 4 m, solid)
 * - West wall (x = 0, solid)
 * - East wall (x = 6 m, with a full-height cased opening at y ∈ [1.5, 2.5] m, z ∈ [0, 2.8] m)
 */
function buildSyntheticRoomCloud(): ScanCloud {
  const r = seeded(227201);
  const pts: [number, number, number][] = [];
  const put = (x: number, y: number, z: number) => pts.push([x + r.noise(0.002), y + r.noise(0.002), z + r.noise(0.002)]);

  // Floor at z = 0 and ceiling at z = 2.8 m on a 200 mm grid.
  for (const z of [0, 2.8]) {
    for (let x = 0.0; x <= 6.0 + 1e-9; x += 0.2) {
      for (let y = 0.0; y <= 4.0 + 1e-9; y += 0.2) {
        put(x, y, z);
      }
    }
  }

  // Helper for a vertical wall face along X at y, with rectangular holes [x0, x1, z0, z1].
  const faceX = (y: number, x0: number, x1: number, holes: readonly (readonly [number, number, number, number])[] = []) => {
    for (let z = 0.05; z <= 2.75 + 1e-9; z += 0.1) {
      for (let x = x0; x <= x1 + 1e-9; x += 0.08) {
        if (holes.some(([a, b, zb, zt]) => x > a && x < b && z >= zb && z < zt)) continue;
        put(x, y, z);
      }
    }
  };
  const faceY = (x: number, y0: number, y1: number, holes: readonly (readonly [number, number, number, number])[] = []) => {
    for (let z = 0.05; z <= 2.75 + 1e-9; z += 0.1) {
      for (let y = y0; y <= y1 + 1e-9; y += 0.08) {
        if (holes.some(([a, b, zb, zt]) => y > a && y < b && z >= zb && z < zt)) continue;
        put(x, y, z);
      }
    }
  };

  // South wall (y = 0, thickness 200 mm → faces at y = -0.1 and y = +0.1) with door + window.
  const southHoles: [number, number, number, number][] = [
    [1.0, 1.9, 0.0, 2.1],
    [3.2, 4.4, 0.9, 2.1],
  ];
  faceX(-0.1, 0, 6.0, southHoles);
  faceX(0.1, 0, 6.0, southHoles);

  // North wall (y = 4.0, solid).
  faceX(3.9, 0, 6.0);
  faceX(4.1, 0, 6.0);

  // West wall (x = 0, solid).
  faceY(-0.1, 0, 4.0);
  faceY(0.1, 0, 4.0);

  // East wall (x = 6.0, full-height opening from y = 1.5 to y = 2.5 with no header).
  const eastHoles: [number, number, number, number][] = [[1.5, 2.5, 0.0, 2.8]];
  faceY(5.9, 0, 4.0, eastHoles);
  faceY(6.1, 0, 4.0, eastHoles);

  const link: ScanLink = {
    id: "room-scan",
    label: "Synthetic room with floor, ceiling, door and window",
    digest: `sha384:${"a".repeat(96)}`,
    format: "las",
    units: "m",
    basis: { kind: "file_origin" },
    synthetic: true,
  };
  return readScanCloud(writeLas12(pts), link);
}

function buildCloudFromPoints(id: string, pts: [number, number, number][]): ScanCloud {
  const link: ScanLink = {
    id,
    label: id,
    digest: `sha384:${"b".repeat(96)}`,
    format: "las",
    units: "m",
    basis: { kind: "file_origin" },
    synthetic: true,
  };
  return readScanCloud(writeLas12(pts), link);
}

function makeModel(): ModelState {
  const empty: ModelState = { modelId: "scan-planes-openings", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const l1 = withFeatures(() => executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!l1.ok) throw new Error(l1.error.message);
  const l2 = withFeatures(() => executeCommand(l1.model, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 2800 }));
  if (!l2.ok) throw new Error(l2.error.message);
  return l2.model;
}

async function runWithClouds(clouds: readonly ScanCloud[], reads: ScriptReads, body: Parameters<typeof defineScript>[0]["run"]) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  const slice = modelSliceSchema.parse(sliceModel(makeModel(), script.manifest.reads, [], allFeatures, {}, { pointClouds: clouds }));
  const output = (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:scan-planes-openings" }))) as ScriptOutput;
  return { slice, output };
}

const roomCloud = buildSyntheticRoomCloud();
const showcaseCloud = showcaseScanCloud();

describe("building.fitHorizontalPlanes", () => {
  it("recovers floor (z = 0) and ceiling (z = 2800 mm) with areas, outlines, residuals, roles and confidence, with zero edits", async () => {
    const { output } = await runWithClouds([roomCloud], { levels: true, pointClouds: true }, (ctx) => {
      const planes = building.fitHorizontalPlanes(ctx, { link: "room-scan" });
      const repeat = building.fitHorizontalPlanes(ctx, { link: "room-scan" });
      expect(repeat).toEqual(planes);
      ctx.report("planes", planes);
    });

    // Read-only: never emits model edits.
    expect(output.kind === "edits" ? output.batches : []).toHaveLength(0);

    const planes = (output as { report?: { value: unknown }[] }).report?.[0]?.value as HorizontalPlaneCandidate[];
    expect(planes).toHaveLength(2);

    const [floor, ceiling] = planes;
    expect(floor!.role).toBe("floor");
    expect(Math.abs(floor!.elevationMm - 0)).toBeLessThanOrEqual(5);
    expect(Math.abs(units.in_(floor!.elevation, "mm") - floor!.elevationMm)).toBeLessThanOrEqual(0.01);
    expect(floor!.residualMm).toBeLessThan(8);
    expect(floor!.areaMm2).toBeGreaterThan(22_000_000);
    expect(floor!.areaMm2).toBeLessThan(26_000_000);
    expect(floor!.outline.length).toBeGreaterThanOrEqual(4);
    expect(floor!.confidence).toBeGreaterThan(0.75);
    expect(floor!.pointCount).toBeGreaterThan(400);

    expect(ceiling!.role).toBe("ceiling");
    expect(Math.abs(ceiling!.elevationMm - 2800)).toBeLessThanOrEqual(5);
    expect(ceiling!.residualMm).toBeLessThan(8);
    expect(ceiling!.areaMm2).toBeGreaterThan(22_000_000);
    expect(ceiling!.areaMm2).toBeLessThan(26_000_000);
    expect(ceiling!.outline.length).toBeGreaterThanOrEqual(4);
    expect(ceiling!.confidence).toBeGreaterThan(0.75);
  });

  it("returns outlines ready to pass straight into building.floor and building.ceiling", async () => {
    const { output } = await runWithClouds([roomCloud], { levels: true, pointClouds: true }, (ctx) => {
      const planes = building.fitHorizontalPlanes(ctx, { link: "room-scan" });
      const floorPlane = planes.find((p) => p.role === "floor")!;
      const ceilingPlane = planes.find((p) => p.role === "ceiling")!;
      const slabId = building.floor(ctx, { id: "scan-floor", level: "Level 1", points: floorPlane.outline, thickness: units.mm(200) });
      const ceilId = building.ceiling(ctx, { id: "scan-ceiling", level: "Level 1", outline: ceilingPlane.outline, height: ceilingPlane.elevation });
      ctx.report("placed", { slabId, ceilId });
    });
    expect(output.kind).toBe("edits");
    if (output.kind === "edits") expect(output.batches.length).toBeGreaterThan(0);
  });

  it("supports minElevation, maxElevation, level, minArea (Measure or number), minPoints, binHeight and gridCell", async () => {
    const { output } = await runWithClouds([roomCloud], { levels: true, pointClouds: true }, (ctx) => {
      const ceilingOnly = building.fitHorizontalPlanes(ctx, {
        link: "room-scan",
        level: "Level 2",
        minElevation: units.mm(-200),
        maxElevation: units.mm(200),
        binHeight: units.mm(50),
        minPoints: 50,
        minArea: units.of("area", 10, "m2"),
        gridCell: units.mm(250),
      });
      const noneTooBig = building.fitHorizontalPlanes(ctx, {
        link: "room-scan",
        minArea: 50_000_000, // 50 m² > 24 m² room
      });
      ctx.report("filtered", { ceilingOnly, noneTooBig });
    });
    const res = (output as { report?: { value: unknown }[] }).report?.[0]?.value as {
      ceilingOnly: HorizontalPlaneCandidate[];
      noneTooBig: HorizontalPlaneCandidate[];
    };
    expect(res.ceilingOnly).toHaveLength(1);
    expect(res.ceilingOnly[0]!.role).toBe("ceiling");
    expect(Math.abs(res.ceilingOnly[0]!.elevationMm - 2800)).toBeLessThanOrEqual(5);
    expect(res.noneTooBig).toEqual([]);
  });

  it("reports role as \"horizontal\" when vertical neighborhood is ambiguous (never silently guesses)", async () => {
    // Isolated single plane with no points above or below.
    const soloPts: [number, number, number][] = [];
    for (let x = 0; x <= 4; x += 0.2) for (let y = 0; y <= 3; y += 0.2) soloPts.push([x, y, 1.5]);
    const soloCloud = buildCloudFromPoints("solo-plane", soloPts);

    // Three evenly spaced planes (z = 0, 3, 6 m): bottom = floor, middle = horizontal, top = ceiling.
    const multiPts: [number, number, number][] = [];
    for (const z of [0, 3, 6]) {
      for (let x = 0; x <= 4; x += 0.2) for (let y = 0; y <= 3; y += 0.2) multiPts.push([x, y, z]);
    }
    const multiCloud = buildCloudFromPoints("multi-storey", multiPts);

    const { output } = await runWithClouds([soloCloud, multiCloud], { levels: true, pointClouds: true }, (ctx) => {
      const solo = building.fitHorizontalPlanes(ctx, { link: "solo-plane" });
      const multi = building.fitHorizontalPlanes(ctx, { link: "multi-storey" });
      ctx.report("roles", { solo: solo.map((p) => [p.elevationMm, p.role]), multi: multi.map((p) => [p.elevationMm, p.role]) });
    });
    const res = (output as { report?: { value: unknown }[] }).report?.[0]?.value as {
      solo: [number, string][];
      multi: [number, string][];
    };
    expect(res.solo).toEqual([[1500, "horizontal"]]);
    expect(res.multi).toEqual([[0, "floor"], [3000, "horizontal"], [6000, "ceiling"]]);
  });

  it("recovers floor (0 mm) and ceiling (2700 mm) on showcase-scan with zero false wall-row planes", async () => {
    const { output } = await runWithClouds([showcaseCloud], { levels: true, pointClouds: true }, (ctx) => {
      ctx.report("showcase", building.fitHorizontalPlanes(ctx, { link: "showcase-scan" }));
    });
    const planes = (output as { report?: { value: unknown }[] }).report?.[0]?.value as HorizontalPlaneCandidate[];
    expect(planes).toHaveLength(2);
    expect(planes[0]!.role).toBe("floor");
    expect(Math.abs(planes[0]!.elevationMm - 0)).toBeLessThanOrEqual(5);
    expect(planes[1]!.role).toBe("ceiling");
    expect(Math.abs(planes[1]!.elevationMm - 2700)).toBeLessThanOrEqual(5);
  });
});

describe("building.fitWallOpenings", () => {
  it("recovers door and window on a wall and excludes an unmeasured wall end from openings", async () => {
    const { output } = await runWithClouds([roomCloud], { levels: true, pointClouds: true }, (ctx) => {
      // Place south wall 2 m past the scanned room's east corner (0..8 m; scanned only 0..6 m).
      const wallId = building.wall(ctx, {
        id: "south-long",
        level: "Level 1",
        from: { x: units.m(0), y: units.m(0) },
        to: { x: units.m(8), y: units.m(0) },
        thickness: units.mm(200),
        height: units.m(2.8),
      });
      const fromPlaced = building.fitWallOpenings(ctx, { link: "room-scan", wall: wallId });
      // Same wall via inline numeric coordinates.
      const fromInline = building.fitWallOpenings(ctx, {
        link: "room-scan",
        wall: { from: { x: 0, y: 0 }, to: { x: 8000, y: 0 }, thicknessMm: 200, baseElevationMm: 0, heightMm: 2800 },
      });
      ctx.report("openings", { wallId, fromPlaced, fromInline });
    });

    const { wallId, fromPlaced, fromInline } = (output as { report?: { value: unknown }[] }).report?.[0]?.value as {
      wallId: string;
      fromPlaced: WallOpeningsReport;
      fromInline: WallOpeningsReport;
    };

    expect(fromPlaced.wallId).toBe(wallId);
    expect(fromInline.wallId).toBeNull();
    expect(fromInline.openings).toEqual(fromPlaced.openings);
    expect(fromInline.unmeasuredSpans).toEqual(fromPlaced.unmeasuredSpans);

    // Unmeasured end (6000..8000 mm) must be reported in unmeasuredSpans and NOT as an opening!
    expect(fromPlaced.coverage).toBeGreaterThan(0.7);
    expect(fromPlaced.coverage).toBeLessThan(0.8);
    expect(fromPlaced.unmeasuredSpans).toHaveLength(1);
    expect(fromPlaced.unmeasuredSpans[0]!.fromMm).toBeGreaterThan(5900);
    expect(fromPlaced.unmeasuredSpans[0]!.toMm).toBe(8000);

    // Exactly 2 openings: door first, then window.
    expect(fromPlaced.openings).toHaveLength(2);
    const [door, win] = fromPlaced.openings;

    // Door: x ∈ [1000, 1900], centre 1450 mm, width 900 mm, sill 0 mm, head 2100 mm, height 2100 mm.
    expect(door!.kind).toBe("door");
    expect(Math.abs(door!.alongMm - 1450)).toBeLessThanOrEqual(80);
    expect(Math.abs(door!.widthMm - 900)).toBeLessThanOrEqual(120);
    expect(door!.sillMm).toBeLessThanOrEqual(100);
    expect(Math.abs(door!.headMm - 2100)).toBeLessThanOrEqual(120);
    expect(Math.abs(door!.heightMm - 2100)).toBeLessThanOrEqual(120);
    expect(door!.confidence).toBeGreaterThan(0.65);
    expect(door!.surroundingPoints).toBeGreaterThan(20);
    expect(door!.gapPoints).toBe(0);

    // Window: x ∈ [3200, 4400], centre 3800 mm, width 1200 mm, sill 900 mm, head 2100 mm, height 1200 mm.
    expect(win!.kind).toBe("window");
    expect(Math.abs(win!.alongMm - 3800)).toBeLessThanOrEqual(80);
    expect(Math.abs(win!.widthMm - 1200)).toBeLessThanOrEqual(120);
    expect(Math.abs(win!.sillMm - 900)).toBeLessThanOrEqual(120);
    expect(Math.abs(win!.headMm - 2100)).toBeLessThanOrEqual(120);
    expect(Math.abs(win!.heightMm - 1200)).toBeLessThanOrEqual(160);
    expect(win!.confidence).toBeGreaterThan(0.65);
    expect(win!.surroundingPoints).toBeGreaterThan(20);
    expect(win!.gapPoints).toBe(0);
  });

  it("classifies a full-height gap without a header as \"opening\", reports solid walls as empty, and handles unscanned walls", async () => {
    const { output } = await runWithClouds([roomCloud], { levels: true, pointClouds: true }, (ctx) => {
      const east = building.fitWallOpenings(ctx, {
        link: "room-scan",
        wall: { from: { x: units.m(6), y: units.m(0) }, to: { x: units.m(6), y: units.m(4) }, thicknessMm: 200, heightMm: 2800 },
      });
      const north = building.fitWallOpenings(ctx, {
        link: "room-scan",
        wall: { from: { x: units.m(0), y: units.m(4) }, to: { x: units.m(6), y: units.m(4) }, thicknessMm: 200, heightMm: 2800 },
      });
      const nowhere = building.fitWallOpenings(ctx, {
        link: "room-scan",
        wall: { from: { x: units.m(20), y: units.m(20) }, to: { x: units.m(25), y: units.m(20) }, thicknessMm: 200, heightMm: 2800 },
      });
      ctx.report("cases", { east, north, nowhere });
    });

    const { east, north, nowhere } = (output as { report?: { value: unknown }[] }).report?.[0]?.value as {
      east: WallOpeningsReport;
      north: WallOpeningsReport;
      nowhere: WallOpeningsReport;
    };

    expect(east.openings).toHaveLength(1);
    expect(east.openings[0]!.kind).toBe("opening");
    expect(Math.abs(east.openings[0]!.alongMm - 2000)).toBeLessThanOrEqual(80);
    expect(Math.abs(east.openings[0]!.widthMm - 1000)).toBeLessThanOrEqual(120);

    expect(north.openings).toEqual([]);
    expect(north.coverage).toBe(1);
    expect(north.unmeasuredSpans).toEqual([]);

    expect(nowhere.openings).toEqual([]);
    expect(nowhere.pointCount).toBe(0);
    expect(nowhere.coverage).toBe(0);
    expect(nowhere.unmeasuredSpans).toEqual([{ fromMm: 0, toMm: 5000 }]);
  });

  it("detects the 900 mm partition door on showcase-scan", async () => {
    const { output } = await runWithClouds([showcaseCloud], { levels: true, pointClouds: true }, (ctx) => {
      const partition = building.fitWallOpenings(ctx, {
        link: "showcase-scan",
        wall: {
          from: { x: units.m(-56.5), y: units.m(92) },
          to: { x: units.m(-56.5), y: units.m(96) },
          thicknessMm: 100,
          heightMm: 2700,
        },
      });
      ctx.report("partition", partition);
    });
    const partition = (output as { report?: { value: unknown }[] }).report?.[0]?.value as WallOpeningsReport;
    expect(partition.openings).toHaveLength(1);
    const [door] = partition.openings;
    expect(door!.kind).toBe("door");
    expect(Math.abs(door!.alongMm - 1450)).toBeLessThanOrEqual(100);
    expect(Math.abs(door!.widthMm - 900)).toBeLessThanOrEqual(150);
    expect(door!.sillMm).toBe(0);
    expect(Math.abs(door!.headMm - 2100)).toBeLessThanOrEqual(150);
  });
});

describe("gates and strict option validation", () => {
  it("enforces reads: { pointClouds: true } for both fitHorizontalPlanes and fitWallOpenings", async () => {
    await expect(runWithClouds([roomCloud], { levels: true }, (ctx) => {
      building.fitHorizontalPlanes(ctx, { link: "room-scan" });
    })).rejects.toThrow(/Declare reads: \{ pointClouds: true \}/);

    await expect(runWithClouds([roomCloud], { levels: true }, (ctx) => {
      building.fitWallOpenings(ctx, {
        link: "room-scan",
        wall: { from: { x: 0, y: 0 }, to: { x: 6000, y: 0 } },
      });
    })).rejects.toThrow(/Declare reads: \{ pointClouds: true \}/);
  });

  it("rejects unknown or misspelt options via assertKnownOptions", async () => {
    await expect(runWithClouds([roomCloud], { levels: true, pointClouds: true }, (ctx) => {
      building.fitHorizontalPlanes(ctx, { link: "room-scan", binHieght: units.mm(40) } as never);
    })).rejects.toThrow(/binHieght/);

    await expect(runWithClouds([roomCloud], { levels: true, pointClouds: true }, (ctx) => {
      building.fitWallOpenings(ctx, {
        link: "room-scan",
        wall: { from: { x: 0, y: 0 }, to: { x: 6000, y: 0 } },
        minWdith: units.mm(600),
      } as never);
    })).rejects.toThrow(/minWdith/);

    await expect(runWithClouds([roomCloud], { levels: true, pointClouds: true }, (ctx) => {
      building.fitWallOpenings(ctx, {
        link: "room-scan",
        wall: { from: { x: 0, y: 0 }, to: { x: 6000, y: 0 }, thicknesMm: 200 } as never,
      });
    })).rejects.toThrow(/thicknesMm/);
  });
});
