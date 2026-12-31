/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  asElementId,
  type BimElement,
  type ModelState,
  type Question,
  type Revision,
} from "@permitzip/bim-kernel";
import {
  MAX_RISK_TREND_VERSIONS,
  evaluateRiskReport,
  evaluateRiskTrend,
  openQuestionsOf,
  riskSpatialSnapshotOf,
  trendDirectionOf,
  type Finding,
} from "../src";

const FT = 304.8;
const square = (xFt: number, yFt: number) => [
  { x: xFt * FT, y: yFt * FT },
  { x: (xFt + 20) * FT, y: yFt * FT },
  { x: (xFt + 20) * FT, y: (yFt + 20) * FT },
  { x: xFt * FT, y: (yFt + 20) * FT },
];

function levelEl(id: string, name: string, elevFt = 0): BimElement {
  return { id: asElementId(id), kind: "level", version: 1, authoredRev: {}, name, elevationMm: elevFt * FT } as unknown as BimElement;
}

function roomEl(id: string, levelId: string, number: string, name: string, xFt: number, yFt = 0): BimElement {
  return { id: asElementId(id), kind: "room", version: 1, authoredRev: {}, levelId: asElementId(levelId), number, name, outline: square(xFt, yFt) } as unknown as BimElement;
}

function questionEl(id: string, levelId: string, xFt: number, yFt: number, status: "open" | "answered" = "open"): BimElement {
  return {
    id: asElementId(id),
    kind: "question",
    version: 1,
    authoredRev: {},
    number: id.toUpperCase(),
    type: "question",
    status,
    text: `Check ${id}`,
    askOf: "Mechanical",
    anchor: { elementIds: [], point: { levelId: asElementId(levelId), position: { x: xFt * FT, y: yFt * FT } } },
  } as unknown as BimElement;
}

function modelOf(elements: readonly BimElement[], revision = 1, units: "imperial" | "metric" = "imperial"): ModelState {
  return {
    modelId: "trend-test",
    revision: revision as Revision,
    elements: Object.fromEntries(elements.map((e) => [e.id, e])),
    connections: [],
    settings: { ...DEFAULT_SETTINGS, unitSystem: units },
  };
}

function finding(id: string, level: string, xFt: number, yFt: number, rule = "clash-hard"): Finding {
  return {
    id,
    rule,
    severity: "error",
    elementIds: [],
    at: { level, x_ft: xFt, y_ft: yFt, z_ft: 9, hasPoint: level !== "" },
    message: `Finding ${id}`,
  };
}

describe("evaluateRiskTrend (#2282)", () => {
  it("classifies all five trend directions cleanly", () => {
    expect(trendDirectionOf(0, 2)).toBe("new");
    expect(trendDirectionOf(3, 0)).toBe("resolved");
    expect(trendDirectionOf(2, 4)).toBe("up");
    expect(trendDirectionOf(4, 1)).toBe("down");
    expect(trendDirectionOf(2, 2)).toBe("unchanged");
    expect(trendDirectionOf(0, 0)).toBe("unchanged");
  });

  it("tracks per-bucket and per-level counts, density, signed deltas, directions, lifecycle statuses, and unlocated findings across milestones", () => {
    // Milestone 1: Plant (2 clashes + 1 question = 3), Store (1 question = 1), Unlocated (1 clash).
    const m1 = modelOf([
      levelEl("L1", "Level 1", 0),
      levelEl("L2", "Level 2", 14),
      roomEl("r-plant", "L1", "101", "Plant", 0),
      roomEl("r-store", "L1", "102", "Store", 20),
      questionEl("q-plant", "L1", 5, 5),
      questionEl("q-store", "L1", 25, 5),
    ], 1);
    const f1 = [
      finding("c-p1", "L1", 6, 6),
      finding("c-p2", "L1", 10, 10),
      finding("c-unloc", "", 0, 0),
    ];

    // Milestone 2: Plant drops to 1 clash + 1 question (2), Store clears to 0 (still exists!), Office added with 1 question, L2 gets 1 level-only clash.
    const m2 = modelOf([
      levelEl("L1", "Level 1", 0),
      levelEl("L2", "Level 2", 14),
      roomEl("r-plant", "L1", "101", "Plant", 0),
      roomEl("r-store", "L1", "102", "Store", 20),
      roomEl("r-office", "L1", "103", "Office", 40),
      questionEl("q-plant", "L1", 5, 5),
      questionEl("q-store", "L1", 25, 5, "answered"),
      questionEl("q-office", "L1", 45, 5),
    ], 4);
    const f2 = [
      finding("c-p1", "L1", 6, 6),
      finding("c-l2", "L2", 10, 10),
    ];

    // Milestone 3: Store deleted, Plant rises back to 3 (2 clashes + 1 question), Office unchanged at 1, Unlocated gets 2 clashes.
    const m3 = modelOf([
      levelEl("L1", "Level 1", 0),
      levelEl("L2", "Level 2", 14),
      roomEl("r-plant", "L1", "101", "Plant", 0),
      roomEl("r-office", "L1", "103", "Office", 40),
      questionEl("q-plant", "L1", 5, 5),
      questionEl("q-office", "L1", 45, 5),
    ], 7);
    const f3 = [
      finding("c-p1", "L1", 6, 6),
      finding("c-p3", "L1", 12, 12),
      finding("c-unloc-1", "", 0, 0),
      finding("c-unloc-2", "", 0, 0),
    ];

    const snap = (label: string, versionId: string, m: ModelState, fs: readonly Finding[]) => ({
      label,
      versionId,
      revision: m.revision,
      report: evaluateRiskReport(m, [{ source: "clashes", findings: fs }], openQuestionsOf(m)),
      spatial: riskSpatialSnapshotOf(m),
    });

    const trend = evaluateRiskTrend([
      snap("Issue 1", "v1", m1, f1),
      snap("Issue 2", "v2", m2, f2),
      snap("Issue 3", "v3", m3, f3),
    ]);

    expect(trend.bucket).toBe("room");
    expect(trend.units).toBe("imperial");
    expect(trend.densityPer).toBe("1,000 sf");
    expect(trend.sources).toEqual(["clashes", "questions:open"]);
    expect(trend.milestones.map((m) => [m.label, m.revision, m.total])).toEqual([
      ["Issue 1", 1, 5],
      ["Issue 2", 4, 4],
      ["Issue 3", 7, 6],
    ]);
    // No composite risk score anywhere on the report or buckets.
    expect("score" in trend).toBe(false);
    expect("riskScore" in trend).toBe(false);

    const byKey = Object.fromEntries(trend.buckets.map((b) => [b.key, b]));

    // Plant: kept, 3 -> 2 (down, -2.5 density) -> 3 (up, +2.5 density), net unchanged (0).
    expect(byKey["room:r-plant"]).toMatchObject({
      status: "kept",
      latestTotal: 3,
      latestDensity: 7.5,
      netDeltaTotal: 0,
      netDeltaDensity: 0,
      direction: "unchanged",
    });
    expect(byKey["room:r-plant"]!.points.map((p) => [p.total, p.deltaTotal, p.deltaDensity, p.direction])).toEqual([
      [3, null, null, null],
      [2, -1, -2.5, "down"],
      [3, 1, 2.5, "up"],
    ]);
    expect(byKey["room:r-plant"]!.points[1]!.deltaBySource).toEqual({ clashes: -1, "questions:open": 0 });

    // Store: existed at Issue 1 (1, density 2.5) -> cleared at Issue 2 (still present, area 400, density 0, deltaDensity -2.5, resolved) -> removed at Issue 3 (present false, area null, density null).
    expect(byKey["room:r-store"]).toMatchObject({
      status: "removed",
      latestTotal: 0,
      latestDensity: null,
      netDeltaTotal: -1,
      netDeltaDensity: null,
      direction: "resolved",
    });
    expect(byKey["room:r-store"]!.points.map((p) => [p.present, p.area, p.total, p.deltaDensity, p.direction])).toEqual([
      [true, 400, 1, null, null],
      [true, 400, 0, -2.5, "resolved"],
      [false, null, 0, null, "unchanged"],
    ]);

    // Office: added at Issue 2 (new), unchanged at Issue 3.
    expect(byKey["room:r-office"]).toMatchObject({
      status: "added",
      latestTotal: 1,
      latestDensity: 2.5,
      netDeltaTotal: 1,
      netDeltaDensity: null,
      direction: "new",
    });
    expect(byKey["room:r-office"]!.points.map((p) => [p.present, p.total, p.direction])).toEqual([
      [false, 0, null],
      [true, 1, "new"],
      [true, 1, "unchanged"],
    ]);

    // Level rollups: L1 has 4 (800 sf -> 5.0) -> 3 (1200 sf -> 2.5) -> 4 (800 sf -> 5.0).
    const l1 = trend.levels.find((l) => l.levelId === "L1");
    expect(l1).toMatchObject({
      latestTotal: 4,
      latestDensity: 5,
      netDeltaTotal: 0,
      netDeltaDensity: 0,
      direction: "unchanged",
    });
    expect(l1!.points.map((p) => [p.total, p.area, p.density?.total, p.deltaDensity])).toEqual([
      [4, 800, 5, null],
      [3, 1200, 2.5, -2.5],
      [4, 800, 5, 2.5],
    ]);

    // Unlocated trend: 1 -> 0 (resolved) -> 2 (new), net +1 (up).
    expect(trend.unlocated).toMatchObject({
      latestTotal: 2,
      netDeltaTotal: 1,
      netDeltaBySource: { clashes: 1, "questions:open": 0 },
      direction: "up",
    });
    expect(trend.unlocated.points.map((p) => [p.total, p.deltaTotal, p.direction])).toEqual([
      [1, null, null],
      [0, -1, "resolved"],
      [2, 2, "new"],
    ]);
  });

  it("supports metric units (per 100 m²) and level-bucketed reports without spatial metadata", () => {
    const m1 = modelOf([levelEl("L1", "Level 1"), roomEl("r1", "L1", "101", "Room", 0)], 1, "metric");
    const m2 = modelOf([levelEl("L1", "Level 1"), roomEl("r1", "L1", "101", "Room", 0)], 2, "metric");
    const r1 = evaluateRiskReport(m1, [{ source: "clashes", findings: [finding("f1", "L1", 5, 5), finding("f2", "L1", 8, 8)] }], [] as Question[], { bucket: "level", units: "metric" });
    const r2 = evaluateRiskReport(m2, [{ source: "clashes", findings: [finding("f1", "L1", 5, 5)] }], [] as Question[], { bucket: "level", units: "metric" });
    const trend = evaluateRiskTrend([
      { label: "SD", revision: 1, report: r1 },
      { label: "DD", revision: 2, report: r2 },
    ]);
    expect(trend.units).toBe("metric");
    expect(trend.densityPer).toBe("100 m²");
    expect(trend.buckets[0]).toMatchObject({
      key: "level:L1",
      latestTotal: 1,
      netDeltaTotal: -1,
      direction: "down",
    });
    expect(trend.buckets[0]!.netDeltaDensity).toBeLessThan(0);
  });

  it("refuses invalid inputs and mismatched report shapes in plain words", () => {
    const m = modelOf([levelEl("L1", "Level 1")], 1);
    const roomReport = evaluateRiskReport(m, [], []);
    const levelReport = evaluateRiskReport(m, [], [], { bucket: "level" });
    const metricReport = evaluateRiskReport(m, [], [], { units: "metric" });

    expect(() => evaluateRiskTrend([])).toThrow(/at least one milestone/i);
    expect(() =>
      evaluateRiskTrend(Array.from({ length: MAX_RISK_TREND_VERSIONS + 1 }, (_, i) => ({ label: `V${i}`, revision: i, report: roomReport }))),
    ).toThrow(/at most 10 versions/);
    expect(() =>
      evaluateRiskTrend([
        { label: "A", revision: 1, report: roomReport },
        { label: "B", revision: 2, report: levelReport },
      ]),
    ).toThrow(/same bucket kind/);
    expect(() =>
      evaluateRiskTrend([
        { label: "A", revision: 1, report: roomReport },
        { label: "B", revision: 2, report: metricReport },
      ]),
    ).toThrow(/same units/);
    expect(() => evaluateRiskTrend([{ label: " ", revision: 1, report: roomReport }])).toThrow(/non-empty label/);
    expect(() => evaluateRiskTrend([{ label: "A", revision: -1, report: roomReport }])).toThrow(/whole revision number/);
    expect(() => evaluateRiskTrend([{ label: "A", revision: 1, report: roomReport }], { maxBuckets: 0 })).toThrow(/maxBuckets/);
  });
});
