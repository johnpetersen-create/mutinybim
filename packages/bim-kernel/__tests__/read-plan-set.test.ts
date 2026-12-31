/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Issue #2260 Later Step 4:
 * Multi-level plan set reader (`readPlanSet`):
 * - Reads multiple level-hosted PDF/CAD underlays in one call ordered by elevation.
 * - Reports exact per-level grid residuals (`maxMm`, `rmsMm`, `perPointMm`, `withinLimit`, `limitMm`)
 *   reusing `registerPlanVectors` without duplicating geometry logic.
 * - Flags shifted/misaligned upper-level sheets via `exceededLevelIds` and `verticalAlignment`.
 * - Refuses empty/oversized sets, duplicates, unknown levels/underlays, and wrong-level hosts.
 * - Strictly read-only (mutates nothing).
 */
import {
  DEFAULT_SETTINGS,
  MAX_PLAN_SET_SHEETS,
  asElementId,
  asRevision,
  executeCommand,
  readPlanSet,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type UnderlayVectorData,
} from "../src";

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function arcSegs(cx: number, cy: number, r: number, a0Deg: number, a1Deg: number, layerIdx: number, steps = 8): Array<[number, number, number, number, number]> {
  const out: Array<[number, number, number, number, number]> = [];
  for (let i = 0; i < steps; i++) {
    const t0 = ((a0Deg + ((a1Deg - a0Deg) * i) / steps) * Math.PI) / 180;
    const t1 = ((a0Deg + ((a1Deg - a0Deg) * (i + 1)) / steps) * Math.PI) / 180;
    out.push([cx + r * Math.cos(t0), cy + r * Math.sin(t0), cx + r * Math.cos(t1), cy + r * Math.sin(t1), layerIdx]);
  }
  return out;
}

/** 6000 x 4000 mm room (200 mm walls) with 1 swing door + 1 glazed window + 1 label, optionally shifted in X/Y or rotated. */
function roomVectors(opts: {
  readonly k: number;
  readonly shiftXMm?: number;
  readonly shiftYMm?: number;
  readonly rotateDeg?: number;
  readonly label?: string;
  readonly cadUnit?: "mm" | "m";
}): UnderlayVectorData {
  const { k, shiftXMm = 0, shiftYMm = 0, rotateDeg = 0, label = "ROOM", cadUnit } = opts;
  const rad = (rotateDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const tx = (x: number, y: number): [number, number] => {
    const rx = x * c - y * s + shiftXMm;
    const ry = x * s + y * c + shiftYMm;
    return [rx / k, ry / k];
  };
  const seg = (x1: number, y1: number, x2: number, y2: number, layerIdx: number): [number, number, number, number, number] => {
    const [ax, ay] = tx(x1, y1);
    const [bx, by] = tx(x2, y2);
    return [ax, ay, bx, by, layerIdx];
  };
  const rawArc = arcSegs(1000, 100, 900, 0, 90, 1);
  const arc = rawArc.map(([x1, y1, x2, y2, l]) => seg(x1, y1, x2, y2, l));
  const [lx, ly] = tx(3000, 2000);
  const segments: Array<[number, number, number, number, number]> = [
    // South wall (y=0), door break x=1000..1900
    seg(-100, -100, 1000, -100, 0), seg(1900, -100, 6100, -100, 0),
    seg(100, 100, 1000, 100, 0), seg(1900, 100, 5900, 100, 0),
    seg(1000, -100, 1000, 100, 0), seg(1900, -100, 1900, 100, 0),
    ...arc,
    seg(1000, 100, 1000, 1000, 1),
    // North wall (y=4000), window break x=2200..3800
    seg(-100, 4100, 2200, 4100, 0), seg(3800, 4100, 6100, 4100, 0),
    seg(100, 3900, 2200, 3900, 0), seg(3800, 3900, 5900, 3900, 0),
    seg(2200, 3900, 2200, 4100, 2), seg(3800, 3900, 3800, 4100, 2),
    seg(2200, 3985, 3800, 3985, 2), seg(2200, 4015, 3800, 4015, 2),
    // East & West walls
    seg(6100, -100, 6100, 4100, 0), seg(5900, 100, 5900, 3900, 0),
    seg(-100, -100, -100, 4100, 0), seg(100, 100, 100, 3900, 0),
  ];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x1, y1, x2, y2] of segments) {
    minX = Math.min(minX, x1, x2);
    minY = Math.min(minY, y1, y2);
    maxX = Math.max(maxX, x1, x2);
    maxY = Math.max(maxY, y1, y2);
  }
  return {
    ...(cadUnit ? { cadUnit } : {}),
    layers: [{ name: "A-WALL", visible: true }, { name: "A-DOOR", visible: true }, { name: "A-GLAZ", visible: true }],
    segments,
    bounds: { minX, minY, maxX, maxY },
    texts: [{ x: lx, y: ly, text: label, height: 150 / k, layerIndex: 0 }],
  };
}

function linkUnderlay(
  model: ModelState,
  opts: {
    readonly id: string;
    readonly levelId: string;
    readonly name: string;
    readonly format: "pdf" | "dxf" | "dwg";
    readonly unit?: "mm" | "m";
    readonly vectors: UnderlayVectorData;
  },
): ModelState {
  return apply(model, {
    type: "place_underlay",
    underlayId: asElementId(opts.id),
    levelId: asElementId(opts.levelId),
    placement: { kind: "level", levelId: asElementId(opts.levelId) },
    source: { provider: "test", ref: `test://${opts.id}`, name: opts.name, format: opts.format, ...(opts.format === "pdf" ? { page: 1 } : {}) },
    calibration: opts.format === "pdf"
      ? { method: "stated_scale", scale: "1:50" }
      : { method: "cad_units", unit: opts.unit ?? "mm" },
    vectors: opts.vectors,
  });
}

function threeLevelModel(l2ShiftX = 0, l2RotateDeg = 0): ModelState {
  let m: ModelState = { modelId: "plan-set-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = apply(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = apply(m, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 });
  m = apply(m, { type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 7200 });
  const kPdf = (25.4 / 72) * 50;
  m = linkUnderlay(m, { id: "u-l1", levelId: "L1", name: "A-101.pdf", format: "pdf", vectors: roomVectors({ k: kPdf, label: "OFFICE 101" }) });
  m = linkUnderlay(m, { id: "u-l2", levelId: "L2", name: "A-102.dxf", format: "dxf", unit: "m", vectors: roomVectors({ k: 1000, shiftXMm: l2ShiftX, rotateDeg: l2RotateDeg, label: "OFFICE 201" }) });
  m = linkUnderlay(m, { id: "u-l3", levelId: "L3", name: "A-103.dwg", format: "dwg", unit: "mm", vectors: roomVectors({ k: 1, cadUnit: "mm", label: "OFFICE 301" }) });
  return m;
}

describe("readPlanSet kernel primitive (#2260)", () => {
  const kPdf = (25.4 / 72) * 50;
  const controlsAt = (k: number, p3DeltaXMm = 0) => [
    { sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } },
    { sheet: { x: 6000 / k, y: 0 }, modelMm: { x: 6000, y: 0 } },
    { sheet: { x: 0, y: 4000 / k }, modelMm: { x: p3DeltaXMm, y: 4000 } },
  ];
  const cropAt = (k: number) => ({ minX: -500 / k, minY: -500 / k, maxX: 7000 / k, maxY: 5000 / k });

  it("reads 3 levels (PDF, DXF, DWG) ordered by elevation with exact per-level residuals and stacked walls", () => {
    const model = threeLevelModel();
    const beforeKeys = Object.keys(model.elements).length;
    // Pass levels out of elevation order to prove deterministic ascending sort.
    const report = readPlanSet(model, {
      plans: [
        { level: "Level 3", underlayId: "u-l3", crop: cropAt(1), controls: controlsAt(1), layers: ["A-WALL"] },
        { level: "L1", underlayId: "u-l1", crop: cropAt(kPdf), controls: controlsAt(kPdf) },
        { level: "L2", underlayId: "u-l2", crop: cropAt(1000), controls: controlsAt(1000), layers: ["A-WALL"] },
      ],
      maxResidualMm: 2,
      stackToleranceMm: 150,
    });

    expect(Object.keys(model.elements).length).toBe(beforeKeys);
    expect(report.levels.map((lv) => [lv.levelId, lv.elevationMm, lv.underlayId])).toEqual([
      ["L1", 0, "u-l1"],
      ["L2", 3600, "u-l2"],
      ["L3", 7200, "u-l3"],
    ]);

    for (const lv of report.levels) {
      expect(lv.gridResidual.withinLimit).toBe(true);
      expect(lv.gridResidual.maxMm).toBe(0);
      expect(lv.gridResidual.rmsMm).toBe(0);
      expect(lv.gridResidual.perPointMm).toEqual([0, 0, 0]);
      expect(lv.gridResidual.limitMm).toBe(2);
      expect(lv.counts).toEqual({ walls: 4, highConfidenceWalls: 4, doors: 1, windows: 1, rooms: 1, notes: 0 });
      expect(lv.plan.levelId).toBe(lv.levelId);
      expect(lv.plan.underlayId).toBe(lv.underlayId);
    }

    expect(report.summary).toEqual({
      levelCount: 3,
      readyLevelCount: 3,
      exceededLevelIds: [],
      worstResidualMm: 0,
      worstLevelId: "L1",
      totalWalls: 12,
      totalHighConfidenceWalls: 12,
      totalDoors: 3,
      totalWindows: 3,
      totalRooms: 3,
      totalNotes: 0,
    });

    expect(report.verticalAlignment.stackToleranceMm).toBe(150);
    expect(report.verticalAlignment.pairs).toHaveLength(2);
    expect(report.verticalAlignment.totalStacked).toBe(8);
    expect(report.verticalAlignment.totalOffset).toBe(0);
    expect(report.verticalAlignment.totalUnmatched).toBe(0);
    expect(report.verticalAlignment.pairs[0]).toMatchObject({
      lowerLevelId: "L1",
      upperLevelId: "L2",
      stackedCount: 4,
      offsetCount: 0,
      maxOffsetMm: 0,
      maxAngleDiffDeg: 0,
    });
  });

  it("flags a deliberately shifted upper-level sheet in exceededLevelIds and verticalAlignment", () => {
    // Shift L2's walls by +400 mm in X and make L2's 3rd grid control miss by 30 mm.
    const model = threeLevelModel(400, 0);
    const report = readPlanSet(model, {
      plans: [
        { level: "L1", underlayId: "u-l1", crop: cropAt(kPdf), controls: controlsAt(kPdf) },
        { level: "L2", underlayId: "u-l2", crop: cropAt(1000), controls: controlsAt(1000, 30), layers: ["A-WALL"] },
        { level: "L3", underlayId: "u-l3", crop: cropAt(1), controls: controlsAt(1), layers: ["A-WALL"] },
      ],
      maxResidualMm: 2,
      stackToleranceMm: 150,
    });

    const l2 = report.levels[1]!;
    expect(l2.levelId).toBe("L2");
    expect(l2.gridResidual.withinLimit).toBe(false);
    expect(l2.gridResidual.maxMm).toBe(30);
    expect(l2.gridResidual.rmsMm).toBeCloseTo(Math.sqrt((30 * 30) / 3), 2);
    expect(l2.gridResidual.perPointMm).toEqual([0, 0, 30]);
    expect(l2.plan.notes.some((n) => n.reason.includes("Grid control residual"))).toBe(true);

    expect(report.summary.readyLevelCount).toBe(2);
    expect(report.summary.exceededLevelIds).toEqual(["L2"]);
    expect(report.summary.worstResidualMm).toBe(30);
    expect(report.summary.worstLevelId).toBe("L2");

    // Vertical walls shifted by 400 mm in X -> perpendicular offset 400 mm (> 150 mm stackToleranceMm).
    const l1ToL2 = report.verticalAlignment.pairs[0]!;
    expect(l1ToL2.offsetCount).toBe(2);
    expect(l1ToL2.stackedCount).toBe(2); // South & north walls shift collinearly along X (0 mm perpendicular offset)
    expect(l1ToL2.maxOffsetMm).toBe(400);
    expect(report.verticalAlignment.totalOffset).toBe(4); // L1->L2 (2) and L2->L3 (2)
  });

  it("flags a rotated upper-level sheet with angular delta in verticalAlignment", () => {
    const model = threeLevelModel(0, 6);
    const report = readPlanSet(model, {
      plans: [
        { level: "L1", underlayId: "u-l1", crop: cropAt(kPdf), controls: controlsAt(kPdf) },
        { level: "L2", underlayId: "u-l2", crop: { minX: -1, minY: -1, maxX: 8, maxY: 6 }, controls: controlsAt(1000), layers: ["A-WALL"] },
      ],
      maxResidualMm: 2,
      stackToleranceMm: 150,
    });

    const pair = report.verticalAlignment.pairs[0]!;
    expect(pair.offsetCount).toBe(4);
    expect(pair.stackedCount).toBe(0);
    expect(pair.maxAngleDiffDeg).toBeCloseTo(6, 0);
  });

  it("supports includeOpenings: false while keeping walls bridged", () => {
    const model = threeLevelModel();
    const report = readPlanSet(model, {
      plans: [
        { level: "L1", underlayId: "u-l1", crop: cropAt(kPdf), controls: controlsAt(kPdf) },
        { level: "L3", underlayId: "u-l3", crop: cropAt(1), controls: controlsAt(1), layers: ["A-WALL"], includeOpenings: true },
      ],
      includeOpenings: false,
    });
    expect(report.levels[0]!.counts).toMatchObject({ walls: 4, doors: 0, windows: 0 });
    expect(report.levels[1]!.counts).toMatchObject({ walls: 4, doors: 1, windows: 1 });
    expect(report.summary.totalDoors).toBe(1);
    expect(report.summary.totalWindows).toBe(1);
  });

  it("refuses empty plans, >32 sheets, duplicates, unknown levels/underlays, and wrong-level hosts", () => {
    const model = threeLevelModel();
    const shared = { crop: cropAt(1), controls: controlsAt(1) };

    expect(() => readPlanSet(model, { plans: [], ...shared })).toThrow(/at least one plan sheet/i);

    const tooMany = Array.from({ length: MAX_PLAN_SET_SHEETS + 1 }, (_, i) => ({ level: `L${i}`, underlayId: `u-${i}` }));
    expect(() => readPlanSet(model, { plans: tooMany, ...shared })).toThrow(/at most 32/i);

    // Duplicate level (one by id, one by name)
    expect(() => readPlanSet(model, {
      plans: [{ level: "L1", underlayId: "u-l1" }, { level: "Level 1", underlayId: "u-l2" }],
      ...shared,
    })).toThrow(/Duplicate level/i);

    // Duplicate underlay
    expect(() => readPlanSet(model, {
      plans: [{ level: "L1", underlayId: "u-l1" }, { level: "L2", underlayId: "u-l1" }],
      ...shared,
    })).toThrow(/Duplicate underlay/i);

    // Unknown level
    expect(() => readPlanSet(model, {
      plans: [{ level: "L99", underlayId: "u-l1" }],
      ...shared,
    })).toThrow(/Level "L99" was not found/i);

    // Unknown underlay
    expect(() => readPlanSet(model, {
      plans: [{ level: "L1", underlayId: "missing-u" }],
      ...shared,
    })).toThrow(/Underlay "missing-u"/i);

    // Underlay hosted on wrong level (Level 1's sheet passed for Level 2!)
    expect(() => readPlanSet(model, {
      plans: [{ level: "L2", underlayId: "u-l1" }],
      crop: cropAt(kPdf),
      controls: controlsAt(kPdf),
    })).toThrow(/hosted on level "Level 1 \(L1\)", not "Level 2" \(L2\)/i);

    // Missing crop
    expect(() => readPlanSet(model, {
      plans: [{ level: "L1", underlayId: "u-l1" }],
      controls: controlsAt(kPdf),
    })).toThrow(/needs a crop window/i);

    // Missing controls
    expect(() => readPlanSet(model, {
      plans: [{ level: "L1", underlayId: "u-l1" }],
      crop: cropAt(kPdf),
    })).toThrow(/needs at least three grid controls/i);

    // Underlay hosted on a reference plane (not a level)
    const uL3 = model.elements["u-l3"]!;
    const withRp: ModelState = {
      ...model,
      elements: {
        ...model.elements,
        "u-rp": {
          ...(uL3.kind === "drawing_underlay" ? uL3 : (() => { throw new Error("expected underlay"); })()),
          id: asElementId("u-rp"),
          placement: { kind: "reference_plane", referencePlaneId: asElementId("rp-1") },
        },
      },
    };
    expect(() => readPlanSet(withRp, {
      plans: [{ level: "L3", underlayId: "u-rp" }],
      ...shared,
    })).toThrow(/hosted on a reference plane, not a level/i);
  });
});
