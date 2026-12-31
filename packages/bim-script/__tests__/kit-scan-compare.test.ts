/**
 * @jest-environment node
 *
 * #2272 (Later Step 2) feeding #2261: `building.compareScanToModel(ctx, spec)` compares a linked as-built point cloud
 * against modeled walls, slabs, and ceilings, detects unmodeled scan planes, and joins #2261 recorded reasons (or
 * explicit `"no recorded reason"`) onto out-of-tolerance elements. Read-only, deterministic, fail-closed validation.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { showcaseScanCloud } from "@permitzip/bim-first-party/seed";
import {
  DEFAULT_SETTINGS,
  NO_RECORDED_REASON,
  asElementId,
  asRevision,
  executeCommand,
  readScanCloud,
  withUpgradePolicy,
  writeLas12,
  type Command,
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
  type CompareScanToModelReport,
  type ScriptOutput,
} from "../src";

installFirstPartyAddOns();

const allFeatures = [...new Set([...SERVER_FEATURES, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
const features = new Set<string>(allFeatures);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);
const ACTOR = { id: "user-qc", name: "A. Reviewer", kind: "human" } as const;

function applyAll(initial: ModelState, commands: readonly Command[]): ModelState {
  let state = initial;
  for (const cmd of commands) {
    const res = withFeatures(() => executeCommand(state, cmd, { actor: ACTOR }));
    if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${JSON.stringify(res.error)}`);
    state = res.model;
  }
  return state;
}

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

function addWall(
  r: ReturnType<typeof seeded>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thicknessM: number,
  out: [number, number, number][],
  tiltTopM = 0,
) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  const nx = -(y1 - y0) / len;
  const ny = (x1 - x0) / len;
  const zMax = 2.7;
  for (const side of [-thicknessM / 2, thicknessM / 2]) {
    for (let z = 0.15; z <= zMax - 0.15 + 1e-9; z += 0.15) {
      const shift = side + tiltTopM * (z / zMax);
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
}

function addPlane(
  r: ReturnType<typeof seeded>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  zM: number,
  out: [number, number, number][],
) {
  for (let x = x0; x <= x1 + 1e-9; x += 0.2) {
    for (let y = y0; y <= y1 + 1e-9; y += 0.2) {
      out.push([x + r.noise(0.0015), y + r.noise(0.0015), zM + r.noise(0.0015)]);
    }
  }
}

function buildScenario(): { readonly model: ModelState; readonly cloud: ScanCloud } {
  const r = seeded(227220);
  const pts: [number, number, number][] = [];

  // Walls in scan:
  // w-match: (0, 0) -> (5, 0), 200 mm thick (matches model)
  addWall(r, 0, 0, 5, 0, 0.2, pts);
  // w-shift-noreason: modeled at y = 4 m, scanned at y = 4.06 m (+60 mm shift, no #2261 reason)
  addWall(r, 0, 4.06, 5, 4.06, 0.2, pts);
  // w-shift-question: modeled at y = 8 m, scanned at y = 8.06 m (+60 mm shift, HAS field_verify question)
  addWall(r, 0, 8.06, 5, 8.06, 0.2, pts);
  // w-shift-det: modeled at y = 12 m, scanned at y = 12.055 m (+55 mm shift, HAS determination with privateNote)
  addWall(r, 0, 12.055, 5, 12.055, 0.2, pts);
  // w-tilt: modeled plumb at y = 16 m, leans +45 mm at top
  addWall(r, 0, 16, 5, 16, 0.2, pts, 0.045);
  // Unmodeled as-built partition at x = 9 m, y: 0..3.5 m, 120 mm thick
  addWall(r, 9, 0, 9, 3.5, 0.12, pts);

  // Horizontal surfaces in scan:
  // slab-match: x 0..5, y 0..4 at z = 0 (matches)
  addPlane(r, 0.2, 0.2, 4.8, 3.8, 0, pts);
  // ceil-match: x 0..5, y 0..4 at z = 2.7 m (matches)
  addPlane(r, 0.2, 0.2, 4.8, 3.8, 2.7, pts);
  // slab-high40: modeled at z = 0 over x 0..5, y 5..7.5, scanned at z = +0.04 m (+40 mm high!)
  addPlane(r, 0.2, 5.2, 4.8, 7.3, 0.04, pts);

  const link: ScanLink = {
    id: "asbuilt-scan",
    label: "Synthetic as-built site scan",
    digest: `sha384:${"d".repeat(96)}`,
    format: "las",
    units: "m",
    basis: { kind: "file_origin" },
    synthetic: true,
  };
  const cloud = readScanCloud(writeLas12(pts), link);

  const base: ModelState = {
    modelId: "scan-compare-model",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" },
  };
  const L1 = asElementId("L1");
  const L2 = asElementId("L2");

  const model = applyAll(base, [
    { type: "create_level", levelId: L1, name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: L2, name: "Level 2", elevationMm: 3000 },
    { type: "create_element", elementId: asElementId("w-match"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-1" } },
    { type: "create_element", elementId: asElementId("w-shift-noreason"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 5000, y: 4000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-2" } },
    { type: "create_element", elementId: asElementId("w-shift-question"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 8000 }, end: { x: 5000, y: 8000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-3" } },
    { type: "create_element", elementId: asElementId("w-shift-det"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 12000 }, end: { x: 5000, y: 12000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-4" } },
    { type: "create_element", elementId: asElementId("w-tilt"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 16000 }, end: { x: 5000, y: 16000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-5" } },
    { type: "create_element", elementId: asElementId("w-unscanned"), kind: "wall", levelId: L1, placement: { kind: "line", start: { x: 0, y: 30000 }, end: { x: 5000, y: 30000 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-6" } },
    { type: "create_element", elementId: asElementId("w-l2"), kind: "wall", levelId: L2, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, size: { thicknessMm: 200, heightMm: 2700 }, values: { mark: "W-L2" } },
    {
      type: "create_element",
      elementId: asElementId("slab-match"),
      kind: "slab",
      levelId: L1,
      placement: { kind: "area", levelId: L1, outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }], offsetMm: 0, vertical: "top" },
      size: { thicknessMm: 200 },
      values: { mark: "S-1" },
    },
    {
      type: "create_element",
      elementId: asElementId("slab-high40"),
      kind: "slab",
      levelId: L1,
      placement: { kind: "area", levelId: L1, outline: [{ x: 0, y: 5000 }, { x: 5000, y: 5000 }, { x: 5000, y: 7500 }, { x: 0, y: 7500 }], offsetMm: 0, vertical: "top" },
      size: { thicknessMm: 200 },
      values: { mark: "S-2" },
    },
    {
      type: "create_ceiling",
      ceilings: [{
        ceilingId: asElementId("ceil-match"),
        levelId: L1,
        outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }],
        heightMm: 2700,
        form: "flat",
      }],
    },
    // #2261 field_verify question linked to w-shift-question
    {
      type: "add_question",
      questions: [{
        questionId: "fv-w3",
        type: "field_verify",
        number: "FV-3",
        askOf: "Superintendent",
        text: "Shifted W-3 north 60 mm to clear existing floor drain.",
        anchor: { elementIds: [asElementId("w-shift-question")] },
      }],
    },
    { type: "answer_question", questionId: "fv-w3", answer: "Verified in field.", at: "2026-12-01T12:00:00.000Z" },
    // #2261 determination linked to w-shift-det (with privateNote that must NEVER leak!)
    {
      type: "record_determination",
      determinationId: "det-w4",
      subject: { kind: "element", id: asElementId("w-shift-det") },
      key: "field.wall_alignment",
      value: "+55 mm",
      title: "Accept +55 mm shift on W-4",
      reasoning: "Aligned with existing column face per field verification.",
      privateNote: "CONFIDENTIAL INTERNAL NOTE DO NOT LEAK",
      decidedBy: "A. Engineer",
      decidedAt: "2026-12-02T12:00:00.000Z",
      confidence: "high",
    },
    // A space element to test non-envelope elementIds refusal.
    {
      type: "create_space",
      spaces: [{
        spaceId: asElementId("rm-101"),
        levelId: L1,
        number: "101",
        name: "Room 101",
        outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }],
      }],
    },
  ] as Command[]);

  return { model, cloud };
}

async function runOn(
  model: ModelState,
  clouds: readonly ScanCloud[],
  reads: ScriptReads,
  body: Parameters<typeof defineScript>[0]["run"],
) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  const slice = modelSliceSchema.parse(sliceModel(model, script.manifest.reads, [], allFeatures, {}, { pointClouds: clouds }));
  const output = (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:scan-compare" }))) as ScriptOutput;
  return { slice, output };
}

const scenario = buildScenario();
const showcaseCloud = showcaseScanCloud();

describe("building.compareScanToModel (#2272 later step 2 feeding #2261)", () => {
  it("compares walls, slabs, and ceilings, attaches #2261 reasons or 'no recorded reason', finds unmodeled planes, and stays read-only", async () => {
    const { output } = await runOn(scenario.model, [scenario.cloud], { all: true, pointClouds: true }, (ctx) => {
      const report = building.compareScanToModel(ctx, {
        scan: "asbuilt-scan",
        level: "Level 1",
        tolerance: units.mm(15),
        searchBand: units.mm(250),
      });
      ctx.report("compare", report);
    });

    // Strictly read-only: zero model edits!
    expect(output.kind === "edits" ? output.batches : []).toHaveLength(0);

    const report = (output as { report?: { value: unknown }[] }).report?.[0]?.value as CompareScanToModelReport;
    expect(report.scan).toBe("asbuilt-scan");
    expect(report.toleranceMm).toBe(15);
    expect(units.in_(report.tolerance, "mm")).toBeCloseTo(15, 2);
    expect(report.searchBandMm).toBe(250);
    expect(report.include).toEqual(["wall", "slab", "ceiling"]);

    // Level 2 wall must be excluded by level: "Level 1".
    const byId = new Map(report.elements.map((e) => [e.elementId, e]));
    expect(byId.has("w-l2")).toBe(false);
    expect(report.counts.total).toBe(9);

    // 1. Matching wall, slab, ceiling
    expect(byId.get("w-match")).toMatchObject({ status: "matches", reasonStatus: "not_applicable", hasRecordedReason: false });
    expect(Math.abs(units.in_(byId.get("w-match")!.signedOffset!, "mm"))).toBeLessThan(3);
    expect(byId.get("slab-match")).toMatchObject({ status: "matches", kind: "slab", reasonStatus: "not_applicable" });
    expect(byId.get("ceil-match")).toMatchObject({ status: "matches", kind: "ceiling", reasonStatus: "not_applicable" });

    // 2. Shifted +60 mm wall WITHOUT #2261 reason -> explicit "no recorded reason"
    const noReason = byId.get("w-shift-noreason")!;
    expect(noReason.status).toBe("out_of_tolerance");
    expect(Math.abs(noReason.signedOffsetMm! - 60)).toBeLessThan(3);
    expect(noReason.hasRecordedReason).toBe(false);
    expect(noReason.reasonStatus).toBe(NO_RECORDED_REASON);
    expect(noReason.reasonSummary).toBe(NO_RECORDED_REASON);
    expect(noReason.reasons).toEqual([]);

    // 3. Shifted +60 mm wall WITH linked #2261 field_verify question
    const withQ = byId.get("w-shift-question")!;
    expect(withQ.status).toBe("out_of_tolerance");
    expect(Math.abs(withQ.signedOffsetMm! - 60)).toBeLessThan(3);
    expect(withQ.hasRecordedReason).toBe(true);
    expect(withQ.reasonStatus).toBe("recorded");
    expect(withQ.reasons).toHaveLength(1);
    expect(withQ.reasons[0]).toMatchObject({ kind: "question", label: "FV-3", recordType: "field_verify", status: "answered" });
    expect(withQ.reasonSummary).toContain("FV-3");

    // 4. Shifted +55 mm wall WITH linked #2261 determination (privateNote MUST NOT LEAK!)
    const withDet = byId.get("w-shift-det")!;
    expect(withDet.status).toBe("out_of_tolerance");
    expect(Math.abs(withDet.signedOffsetMm! - 55)).toBeLessThan(3);
    expect(withDet.hasRecordedReason).toBe(true);
    expect(withDet.reasonStatus).toBe("recorded");
    expect(withDet.reasons).toHaveLength(1);
    expect(withDet.reasons[0]).toMatchObject({ kind: "determination", id: "det-w4" });
    expect(JSON.stringify(report)).not.toContain("CONFIDENTIAL INTERNAL NOTE DO NOT LEAK");

    // 5. Out-of-plumb tilted wall
    const tilted = byId.get("w-tilt")!;
    expect(tilted.status).toBe("out_of_tolerance");
    expect(Math.abs(tilted.outOfPlumbMm! - 45)).toBeLessThan(4);
    expect(Math.abs(units.in_(tilted.outOfPlumb!, "mm") - tilted.outOfPlumbMm!)).toBeLessThan(0.1);
    expect(tilted.reasonStatus).toBe(NO_RECORDED_REASON);

    // 6. Slab with +40 mm elevation offset
    const highSlab = byId.get("slab-high40")!;
    expect(highSlab.status).toBe("out_of_tolerance");
    expect(Math.abs(highSlab.elevationOffsetMm! - 40)).toBeLessThan(3);
    expect(Math.abs(units.in_(highSlab.elevationOffset!, "mm") - highSlab.elevationOffsetMm!)).toBeLessThan(0.1);
    expect(highSlab.reasonStatus).toBe(NO_RECORDED_REASON);

    // 7. Unscanned / occluded wall -> "unverified" (NEVER "missing" or "demolished"!)
    const unverified = byId.get("w-unscanned")!;
    expect(unverified.status).toBe("unverified");
    expect(unverified.pointCount).toBe(0);
    expect(unverified.signedOffset).toBeNull();
    expect(unverified.reasonStatus).toBe("not_applicable");

    // 8. Unmodeled as-built partition surfaced in unmodeledPlanes
    expect(report.unmodeledPlanes.some((p) => p.orientation === "vertical" && Math.abs(units.in_(p.from.x, "mm") - 9000) < 30)).toBe(true);

    // 9. Counts check out exactly
    expect(report.counts).toMatchObject({
      total: 9,
      matches: 3,
      outOfTolerance: 5,
      unverified: 1,
      withRecordedReason: 2,
      withoutRecordedReason: 3,
    });
    expect(report.counts.unmodeled).toBe(report.unmodeledPlanes.length);
    expect(report.notes.some((n) => n.includes("unverified"))).toBe(true);
    expect(report.notes.some((n) => n.includes("no recorded reason"))).toBe(true);
  });

  it("supports elementIds, include, includeUnmodeled: false, includeReasons: false, and maxTolerance", async () => {
    const { output } = await runOn(scenario.model, [scenario.cloud], { all: true, pointClouds: true }, (ctx) => {
      const subset = building.compareScanToModel(ctx, {
        scan: "asbuilt-scan",
        elementIds: ["w-match", "w-shift-question"],
        include: ["wall"],
        includeUnmodeled: false,
        includeReasons: false,
        maxTolerance: units.mm(25),
      });
      ctx.report("subset", subset);
    });

    const subset = (output as { report?: { value: unknown }[] }).report?.[0]?.value as CompareScanToModelReport;
    expect(subset.elements.map((e) => e.elementId)).toEqual(["w-match", "w-shift-question"]);
    expect(subset.unmodeledPlanes).toEqual([]);
    expect(subset.maxToleranceMm).toBe(25);
    expect(subset.counts.withRecordedReason).toBe(0);
    expect(subset.counts.withoutRecordedReason).toBe(0);
    expect(subset.elements.every((e) => e.reasonStatus === "not_checked" && e.reasons.length === 0)).toBe(true);
  });

  it("surfaces the bowed east wall on showcase-scan when compared at tight tolerance", async () => {
    const empty: ModelState = { modelId: "showcase-compare", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const base = applyAll(empty, [{ type: "create_level", levelId: asElementId("L1"), name: "Level 1", elevationMm: 0 }]);
    const { output } = await runOn(base, [showcaseCloud], { levels: true, pointClouds: true }, (ctx) => {
      const cut = building.scanSlice(ctx, { link: "showcase-scan", level: "Level 1", at: units.m(1.2), thickness: units.mm(100) });
      const walls = building.fitWalls(ctx, cut).filter((c) => c.thickness !== null).map((c, i) =>
        building.wall(ctx, { id: `sc-w-${i + 1}`, level: "Level 1", from: c.from, to: c.to, thickness: c.thickness!, height: units.m(2.7) }),
      );
      const report = building.compareScanToModel(ctx, {
        scan: "showcase-scan",
        include: ["wall"],
        elementIds: walls,
        tolerance: units.mm(8),
        maxTolerance: units.mm(8),
        includeUnmodeled: false,
      });
      ctx.report("showcase", report);
    });
    const report = (output as { report?: { value: unknown }[] }).report?.[0]?.value as CompareScanToModelReport;
    expect(report.counts.total).toBeGreaterThanOrEqual(4);
    expect(report.counts.matches).toBeGreaterThanOrEqual(1);
    expect(report.counts.outOfTolerance).toBeGreaterThanOrEqual(1);
  });

  it("fails closed on missing reads.pointClouds, missing scan, searchBand < tolerance, unknown options, and invalid targets", async () => {
    await expect(runOn(scenario.model, [scenario.cloud], { all: true }, (ctx) => {
      building.compareScanToModel(ctx, { scan: "asbuilt-scan" });
    })).rejects.toThrow(/Declare reads: \{ pointClouds: true \}/);

    await expect(runOn(scenario.model, [scenario.cloud], { all: true, pointClouds: true }, (ctx) => {
      building.compareScanToModel(ctx, { scan: "missing-scan" });
    })).rejects.toThrow(/No linked point cloud/);

    await expect(runOn(scenario.model, [scenario.cloud], { all: true, pointClouds: true }, (ctx) => {
      building.compareScanToModel(ctx, { scan: "asbuilt-scan", tolerance: units.mm(50), searchBand: units.mm(25) });
    })).rejects.toThrow(/searchBand cannot be less than tolerance/);

    await expect(runOn(scenario.model, [scenario.cloud], { all: true, pointClouds: true }, (ctx) => {
      building.compareScanToModel(ctx, { scan: "asbuilt-scan", tolerance: units.mm(30), maxTolerance: units.mm(15) });
    })).rejects.toThrow(/maxTolerance cannot be less than tolerance/);

    await expect(runOn(scenario.model, [scenario.cloud], { all: true, pointClouds: true }, (ctx) => {
      building.compareScanToModel(ctx, { scan: "asbuilt-scan", tolerence: units.mm(15) } as never);
    })).rejects.toThrow(/tolerence/);

    await expect(runOn(scenario.model, [scenario.cloud], { all: true, pointClouds: true }, (ctx) => {
      building.compareScanToModel(ctx, { scan: "asbuilt-scan", level: "Nonexistent Level" });
    })).rejects.toThrow(/isn't a level|no level/);

    await expect(runOn(scenario.model, [scenario.cloud], { all: true, pointClouds: true }, (ctx) => {
      building.compareScanToModel(ctx, { scan: "asbuilt-scan", elementIds: ["rm-101"] });
    })).rejects.toThrow(/only wall, slab, and ceiling are supported/);

    await expect(runOn(scenario.model, [scenario.cloud], { all: true, pointClouds: true }, (ctx) => {
      building.compareScanToModel(ctx, { scan: "asbuilt-scan", include: ["door" as never] });
    })).rejects.toThrow(/unknown include kind/);
  });
});
