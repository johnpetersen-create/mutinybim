// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, asRevision, lengthText, type ModelState, type SurfaceBinding, type Vec2 } from "@permitzip/bim-kernel";
import { element, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, evaluateWallSlabContact, LintEngine, lintEdit, type Finding } from "../src";

const FLOOR = "wall-floor-junction-clearance";
const ROOF = "wall-junction-clearance";
const TOP_SLAB = "wall-top-slab-clearance";
const TOP_TARGET = "wall-junction-target";
const SLAB_ID = asElementId("slab");
const LINE = { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } as const;
const rectangle = (startX = -500, startY = -500): Vec2[] => [
  { x: startX, y: startY }, { x: 6500, y: startY }, { x: 6500, y: 1000 }, { x: startX, y: 1000 },
];

function fixture({ outline = rectangle(), baseSurface = { to: "floor", elementId: SLAB_ID }, topSurface }: {
  outline?: Vec2[]; baseSurface?: SurfaceBinding | null; topSurface?: SurfaceBinding;
} = {}) {
  const m = twoLevels();
  m.ok({ type: "update_level", levelId: "L1", elevationMm: 3500 });
  m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L2",
    placement: { kind: "area", outline }, size: { thicknessMm: 200 } });
  if (topSurface?.to === "roof") {
    m.ok({ type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 7500 });
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L3",
      placement: { kind: "area", outline: rectangle() } });
  }
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: LINE,
    size: { thicknessMm: 200 }, baseSurface: baseSurface ?? undefined, topSurface });
  m.head = { ...m.head, settings: { ...m.head.settings, unitSystem: "metric" } };
  return m;
}

/** A stored profile may diverge from the binding in an imported or stale snapshot. Heights are relative to L1. */
function withStoredBase(model: ModelState, stations: readonly [number, number][], topMm = 2500): ModelState {
  const wall = element(model, "wall");
  if (wall.kind !== "wall") throw new Error("Expected the fixture's wall");
  const bodyProfile = stations.map(([atMm, baseMm]) => ({ atMm, baseMm, topMm }));
  return { ...model, elements: { ...model.elements, wall: { ...wall, bodyProfile } } };
}

function check(model: ModelState, toleranceIn = DEFAULT_LINT_CONFIG.tolerance_in) {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, tolerance_in: toleranceIn } });
}

function floor(findings: readonly Finding[]) {
  return findings.filter(f => f.rule === FLOOR);
}

function marker(hit: Finding, xMm: number, yMm: number, zMm: number) {
  expect(hit.at.level).toBe("Level 1");
  expect(hit.at.x_ft * 304.8).toBeCloseTo(xMm, 2);
  expect(hit.at.y_ft * 304.8).toBeCloseTo(yMm, 2);
  expect(hit.at.z_ft * 304.8).toBeCloseTo(zMm, 2);
}

describe("wall base clearance to an explicitly named slab", () => {
  it.each([0, 50, -50])("accepts native placement with a planned %i mm offset", (offsetMm) => {
    const m = fixture({ baseSurface: { to: "floor", elementId: SLAB_ID, offsetMm } });
    expect(element(m.head, "wall")).toMatchObject({ placement: { startOffsetMm: 500 + offsetMm } });
    expect(floor(check(m.head, 0))).toEqual([]);
  });

  it("reports an unplanned 50 mm gap at the wall base in either model unit system", () => {
    const m = fixture();
    const model = withStoredBase(m.head, [[0, 550], [6000, 550]]);
    for (const units of ["metric", "imperial"] as const) {
      const [hit, ...others] = floor(check({ ...model, settings: { ...model.settings, unitSystem: units } }));
      expect(others).toEqual([]);
      expect(hit).toMatchObject({ rule: FLOOR, severity: "warning", elementIds: ["slab", "wall"],
        message: `Wall base is ${lengthText(50, units)} above the slab top at station ${lengthText(0, units)} (${lengthText(50, units)} too high, planned ${lengthText(0, units)}).` });
      expect(hit?.fix).toBeUndefined();
      marker(hit!, 0, 0, 4050);
    }
    expect(floor(check(model, 2))).toEqual([]);
  });

  it("reports actual overlap and planned gap with opposite directions", () => {
    const m = fixture({ baseSurface: { to: "floor", elementId: SLAB_ID, face: "underside", offsetMm: 50 } });
    const model = withStoredBase(m.head, [[0, 250], [6000, 300]]);
    const [hit] = floor(check(model));
    expect(hit?.message).toContain("50 mm below the slab underside");
    expect(hit?.message).toContain("planned 50 mm above");
    marker(hit!, 0, 0, 3750);
  });

  it("uses the slab edge as its marker and does not infer a height outside the slab", () => {
    const m = fixture({ outline: rectangle(2000, 75) });
    const model = withStoredBase(m.head, [[0, 1200], [2000, 500], [4500, 450], [6000, 500]]);
    const [hit] = floor(check(model));
    expect(hit?.message).toBe(`Wall base is 50 mm below the slab top at its edge, station ${lengthText(4500, "metric")} (50 mm too low, planned 0 mm).`);
    marker(hit!, 4500, 75, 3950);

    const uncovered = fixture({ outline: rectangle(-500, 101) });
    expect(floor(check(withStoredBase(uncovered.head, [[0, 550], [6000, 550]])))).toEqual([]);
  });

  it("names both positions while they fit in the message, and otherwise the larger deviation", () => {
    // The base is 120 mm low at station 0 and 140 mm high at station 6000.
    const [both, ...rest] = floor(check(withStoredBase(fixture().head, [[0, 380], [6000, 640]])));
    expect(rest).toEqual([]);
    expect(both?.message).toBe(`Wall base is 140 mm above the slab top at station ${lengthText(6000, "metric")} (140 mm too high, planned 0 mm). Also 120 mm below the slab top at station 0 mm.`);
    marker(both!, 6000, 0, 4140);

    // At a slab edge, against the underside and in imperial lengths, both positions would run past the end of the message.
    const edge = fixture({ outline: rectangle(-500, 75), baseSurface: { to: "floor", elementId: SLAB_ID, face: "underside", offsetMm: -40 } });
    const imperial = (mm: number) => lengthText(mm, "imperial");
    const low = withStoredBase(edge.head, [[0, 100], [6000, 400]]);
    const high = withStoredBase(edge.head, [[0, 440], [6000, 120]]);
    for (const [stored, deviation, error, other, baseMm] of [
      [low, `${imperial(200)} below`, `${imperial(160)} too low`, "high", 3600], [high, `${imperial(140)} above`, `${imperial(180)} too high`, "low", 3940],
    ] as const) {
      const [hit, ...others] = floor(check({ ...stored, settings: { ...stored.settings, unitSystem: "imperial" } }));
      expect(others).toEqual([]);
      expect(hit?.message).toBe(`Wall base is ${deviation} the slab underside at its edge, station ${imperial(0)} (${error}, planned ${imperial(40)} below). Also too ${other} elsewhere.`);
      expect(hit!.message.length).toBeLessThanOrEqual(160);
      marker(hit!, 0, 75, baseMm);
    }
  });

  it("shows a deviation that rounds to the planned offset in finer units", () => {
    const m = fixture({ baseSurface: { to: "floor", elementId: SLAB_ID, offsetMm: 100 } });
    const model = withStoredBase(m.head, [[0, 600.4], [6000, 600.4]]);
    const [hit, ...others] = floor(check(model, 0));
    expect(others).toEqual([]);
    expect(hit?.message).toBe("Wall base is 100.4 mm above the slab top at station 0 mm (0.4 mm too high, planned 100 mm above).");
    expect(floor(check(model))).toEqual([]);
  });

  it("does not run for automatic floor selection or a non-slab binding target", () => {
    const model = withStoredBase(fixture().head, [[0, 550], [6000, 550]]);
    const wall = element(model, "wall");
    if (wall.kind !== "wall" || wall.placement?.kind !== "line") throw new Error("Expected a line-placed wall");
    for (const baseSurface of [{ to: "floor" }, { to: "floor", elementId: asElementId("L2") }] as const) {
      const placement = { ...wall.placement, baseSurface };
      expect(floor(check({ ...model, elements: { ...model.elements, wall: { ...wall, placement } } }))).toEqual([]);
    }
  });

  it("can independently report the same wall's base and top", () => {
    const m = fixture({ topSurface: { to: "roof", elementId: asElementId("roof") } });
    const model = withStoredBase(m.head, [[0, 550], [6000, 550]], 3950);
    const findings = check(model).filter(f => f.rule === FLOOR || f.rule === ROOF);
    expect(findings).toHaveLength(2);
    const top = findings.find(f => f.rule === ROOF);
    const base = findings.find(f => f.rule === FLOOR);
    expect(top?.elementIds).toEqual(["roof", "wall"]);
    expect(base?.elementIds).toEqual(["slab", "wall"]);
    marker(top!, 0, 0, 7450);
    marker(base!, 0, 0, 4050);
  });

  it("checks edits to the target level and resolves the finding after deleting the target slab", () => {
    const m = fixture();
    const initial = m.head;
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 4050 });
    const stale = { ...m.head, elements: { ...m.head.elements, wall: element(initial, "wall") } };
    const engine = new LintEngine();
    engine.build(initial);
    engine.advance(stale, ["L2"]);
    const hits = floor(engine.run({ box: null, documents: [], changed: ["L2"] }, { config: DEFAULT_LINT_CONFIG, previous: initial }));
    expect(hits).toEqual(floor(check(stale)));
    expect(hits[0]?.message).toContain("50 mm below");

    m.ok({ type: "delete_elements", ids: ["slab"], policy: "disconnect" });
    const after = { ...m.head, elements: { ...m.head.elements, wall: element(stale, "wall") } };
    const result = lintEdit(engine, { before: stale, after, changedIds: ["slab"], options: { config: DEFAULT_LINT_CONFIG }, budgetMs: Infinity });
    expect(result.status).toBe("ok");
    expect(result.resolved).toContain(hits[0]?.id);
    expect(result.new).not.toContainEqual(expect.objectContaining({ rule: FLOOR }));
  });

  it("checks a slab-only plan edit in a narrow incremental scope", () => {
    const m = fixture();
    const before = withStoredBase(m.head, [[0, 550], [6000, 550]]);
    const engine = new LintEngine();
    engine.build(before);
    expect(floor(check(before))).toHaveLength(1);

    const offAxis = fixture({ outline: rectangle(-500, 101) });
    const after = { ...before, revision: asRevision(before.revision + 1), elements: { ...before.elements, slab: element(offAxis.head, "slab") } };
    engine.advance(after, ["slab"]);
    const scope = { box: null, documents: [], changed: ["slab"] };
    expect(floor(engine.run(scope, { config: DEFAULT_LINT_CONFIG, previous: before }))).toEqual([]);

    const restored = { ...before, revision: asRevision(after.revision + 1) };
    engine.advance(restored, ["slab"]);
    expect(floor(engine.run(scope, { config: DEFAULT_LINT_CONFIG, previous: after }))).toEqual(floor(check(before)));
  });
});

describe("wall top clearance to an explicitly named overhead slab", () => {
  const topSurface = { to: "structure", elementId: SLAB_ID, offsetMm: -20 } as const;
  const topHits = (findings: readonly Finding[]) => findings.filter(f => f.rule === TOP_SLAB);

  it("reports the observed clearance, planned offset and error at the stored wall top", () => {
    const m = fixture({ baseSurface: null, topSurface });
    expect(topHits(check(m.head, 0))).toEqual([]);
    // The slab underside is at 3800 mm. The stored top is at 3730 mm, 50 mm below the intended 3780 mm.
    const model = withStoredBase(m.head, [[0, 0], [6000, 0]], 230);
    for (const units of ["metric", "imperial"] as const) {
      const findings = check({ ...model, settings: { ...model.settings, unitSystem: units } });
      const [hit, ...others] = topHits(findings);
      const length = (mm: number) => lengthText(mm, units);
      expect(others).toEqual([]);
      expect(hit).toMatchObject({ severity: "warning", elementIds: ["slab", "wall"],
        message: `Wall top is ${length(70)} below the slab underside at station ${length(0)} (${length(50)} too low, planned ${length(20)} below).` });
      expect(hit?.fix).toBeUndefined();
      marker(hit!, 0, 0, 3730);
      expect(findings.filter(f => f.rule === ROOF || f.rule === FLOOR)).toEqual([]);
    }
    expect(topHits(check(model, 50 / 25.4))).toEqual([]);
  });

  it("respects an explicit top face and positive offset, and marks the edge where it was measured", () => {
    const m = fixture({ baseSurface: null, topSurface: { ...topSurface, face: "top", offsetMm: 10 }, outline: rectangle(2000, 75) });
    const model = withStoredBase(m.head, [[0, 0], [6000, 0]], 560);
    const [hit] = topHits(check(model));
    expect(hit?.message).toBe(`Wall top is 60 mm above the slab top at its edge, station ${lengthText(2000, "metric")} (50 mm too high, planned 10 mm above).`);
    marker(hit!, 2000, 75, 4060);
  });

  it("does not infer an attachment, and reports a deleted structure as a missing target, not as a slab", () => {
    const m = fixture({ baseSurface: null, topSurface });
    const stale = withStoredBase(m.head, [[0, 0], [6000, 0]], 230);
    const wall = element(stale, "wall");
    if (wall.kind !== "wall" || wall.placement?.kind !== "line") throw new Error("Expected a line-placed wall");
    const placement = wall.placement;
    const topFindings = (binding: SurfaceBinding | undefined) => {
      const model = { ...stale, elements: { ...stale.elements, wall: { ...wall, placement: { ...placement, topSurface: binding } } } };
      return check(model).filter(f => f.rule === TOP_SLAB || f.rule === TOP_TARGET);
    };
    expect(topFindings(undefined)).toEqual([]);
    expect(topFindings({ to: "structure" })).toEqual([]);
    expect(topFindings({ to: "structure", elementId: asElementId("deleted") })).toEqual([expect.objectContaining({
      rule: TOP_TARGET, elementIds: ["deleted", "wall"],
      message: "The element this wall top was attached to is missing. Choose a new target.",
    })]);
  });

  it("resolves and restores the finding on slab-only edits in a narrow incremental scope", () => {
    const m = fixture({ baseSurface: null, topSurface });
    const stale = withStoredBase(m.head, [[0, 0], [6000, 0]], 230);
    const engine = new LintEngine();
    engine.build(stale);
    const [hit] = topHits(engine.check({ config: DEFAULT_LINT_CONFIG }));
    expect(hit).toBeDefined();

    m.ok({ type: "delete_elements", ids: [SLAB_ID], policy: "disconnect" });
    const deleted = { ...m.head, elements: { ...m.head.elements, wall: element(stale, "wall") } };
    const result = lintEdit(engine, { before: stale, after: deleted, changedIds: [SLAB_ID], options: { config: DEFAULT_LINT_CONFIG }, budgetMs: Infinity });
    expect(result.resolved).toContain(hit!.id);
    expect(result.new.filter(f => f.rule === TOP_TARGET).map(f => f.msg))
      .toEqual(["The element this wall top was attached to is missing. Choose a new target."]);
    const restored = { ...stale, revision: asRevision(deleted.revision + 1) };
    const restoredResult = lintEdit(engine, { before: deleted, after: restored, changedIds: [SLAB_ID], options: { config: DEFAULT_LINT_CONFIG }, budgetMs: Infinity });
    expect(restoredResult.new.filter(f => f.rule === TOP_SLAB)).toEqual([
      { rule: TOP_SLAB, ids: hit!.elementIds, sev: "warning", msg: hit!.message },
    ]);
  });
});

describe("Issue #416: evaluateWallSlabContact lint evaluator", () => {
  it("distinguishes explicit required contact spans from ordinary elevation bindings without false positives", () => {
    const m = fixture({ outline: rectangle(-500, -500).map((p, i) => (i === 1 || i === 2 ? { x: 4500, y: p.y } : p)) });
    const report = evaluateWallSlabContact(m.head, [
      { wallId: "wall", slabId: "slab", span: "full", intent: "contact_required" },
      { wallId: "wall", slabId: "slab", span: { startMm: 0, endMm: 4500 }, intent: "contact_required" },
      { wallId: "wall", slabId: "slab", span: "full", intent: "elevation_only" },
    ]);
    expect(report.summary).toEqual({
      total: 3, clear: 1, gap: 1, not_required: 1, not_verified: 0, complete: true, allClear: false,
    });
    expect(report.items[0]).toMatchObject({
      status: "gap",
      coverageRatio: 0.75,
      unsupportedSpans: [{ kind: "beyond_edge", startMm: 4500, endMm: 6000, lengthMm: 1500, maxGapMm: 0 }],
    });
    expect(report.items[1]).toMatchObject({ status: "clear", coverageRatio: 1 });
    expect(report.items[2]).toMatchObject({
      status: "not_required",
      intent: "elevation_only",
      bindingKind: "named_elevation_binding",
      coverageRatio: 0.75,
    });
  });
});
