// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { DEFAULT_PHASE_ID, asRevision, displayContextOf, displayResolver, lengthText, surfaceBoundPlacement, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { element, twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit, type Finding } from "../src";

const TARGET = "wall-junction-target";
const COVERAGE = "wall-junction-coverage";
const CLEARANCE = "wall-junction-clearance";
const LINE = { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } as const;
function rectangle(fromX: number, fromY = -500): Vec2[] {
  return [{ x: fromX, y: fromY }, { x: 6500, y: fromY }, { x: 6500, y: 1000 }, { x: fromX, y: 1000 }];
}
function addRoof(log: Log, id = "roof", outline = rectangle(-500)) {
  log.ok({ type: "create_element", kind: "architecture.roof", elementId: id, levelId: "L2", placement: { kind: "area", outline } });
}
function addWall(log: Log, id = "wall", offsetMm = 0, to = "roof") {
  log.ok({ type: "create_element", kind: "wall", elementId: id, levelId: "L1", placement: LINE, topSurface: { to, elementId: "roof", offsetMm } });
}
function junctions(findings: readonly Finding[]) {
  return findings.filter(f => f.rule.startsWith("wall-junction-"));
}
function check(model: ModelState, toleranceIn = DEFAULT_LINT_CONFIG.tolerance_in) {
  const engine = new LintEngine();
  engine.build(model);
  return junctions(engine.check({ config: { ...DEFAULT_LINT_CONFIG, tolerance_in: toleranceIn } }));
}
function expectOne(findings: readonly Finding[], rule: string): Finding {
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ rule, elementIds: ["roof", "wall"] });
  expect(findings[0]!.fix).toBeUndefined();
  return findings[0]!;
}

/** Reproduce an imported or stale stored body without re-running the native attachment solver. */
function withStoredTop(model: ModelState, stations: readonly [number, number][]): ModelState {
  const wall = element(model, "wall");
  if (wall.kind !== "wall") throw new Error("Expected the fixture's wall");
  const bodyProfile = stations.map(([atMm, topMm]) => ({ atMm, baseMm: 0, topMm }));
  return { ...model, elements: { ...model.elements, wall: { ...wall, bodyProfile, height: Math.max(...bodyProfile.map(p => p.topMm)) } } };
}

function expectMarker(hit: Finding, xMm: number, yMm: number, zMm: number): void {
  expect(hit.at.x_ft * 304.8).toBeCloseTo(xMm, 2);
  expect(hit.at.y_ft * 304.8).toBeCloseTo(yMm, 2);
  expect(hit.at.z_ft * 304.8).toBeCloseTo(zMm, 2);
}

describe("explicit wall-to-roof attachments in default lint", () => {
  it("reports the uncovered 0–2500 mm of the named roof even when a different roof covers the wall", () => {
    const m = twoLevels();
    addRoof(m, "roof", rectangle(2500));
    addRoof(m, "other-roof");
    addWall(m);
    const hit = expectOne(check(m.head), COVERAGE);
    const miss = lengthText(2500, "imperial");
    const zero = lengthText(0, "imperial");
    expect(hit.message).toContain(`misses ${miss} of the wall top in plan`);
    expect(hit.message).toContain(`stations ${zero}–${miss}`);
    const metricModel: ModelState = { ...m.head, settings: { ...m.head.settings, unitSystem: "metric" } };
    const metricHit = expectOne(check(metricModel), COVERAGE);
    expect(metricHit.message).toContain(`misses ${lengthText(2500, "metric")} of the wall top in plan`);
    expect(hit.message).not.toMatch(/\d+ mm (?:above|below)/);
    expect(hit.at.x_ft * 304.8).toBeGreaterThanOrEqual(0);
    expect(hit.at.x_ft * 304.8).toBeLessThanOrEqual(2500);
  });

  it("checks inside a concave roof's outline when the wall ends and the midpoint are covered", () => {
    const m = twoLevels();
    addRoof(m, "roof", [{ x: -500, y: -500 }, { x: 900, y: -500 }, { x: 900, y: 400 }, { x: 1600, y: 400 },
      { x: 1600, y: -500 }, { x: 6500, y: -500 }, { x: 6500, y: 1000 }, { x: -500, y: 1000 }]);
    addWall(m, "wall", 0, "structure");
    const hit = expectOne(check(m.head), COVERAGE);
    expect(hit.message).toContain(lengthText(700, "imperial"));
    expect(hit.message).toContain(`${lengthText(900, "imperial")}–${lengthText(1600, "imperial")}`);
    expect(hit.at.x_ft * 304.8).toBeGreaterThanOrEqual(900);
    expect(hit.at.x_ft * 304.8).toBeLessThanOrEqual(1600);
  });

  it.each([
    { scenario: "the span rounds to zero", start: 0, end: 0.4, tolerance: 0.01,
      metric: ['0.4 mm', 'stations 0 mm–0.4 mm'], imperial: ['0.016"', 'stations 0"–0.016"'] },
    { scenario: "only the stations round together", start: 126.58, end: 127.42, tolerance: 0.01,
      metric: ['0.8 mm', 'stations 126.6 mm–127.4 mm'], imperial: ['0.033"', 'stations 4.983"–5.017"'] },
    { scenario: "even the finer display rounds a positive span to zero", start: 100.103, end: 100.109, tolerance: 0,
      metric: ['less than 0.1 mm', 'near station 100.1 mm'], imperial: ['less than 0.001"', 'near station 3.941"'] },
  ])("describes a small uncovered span when $scenario", ({ start, end, tolerance, metric, imperial }) => {
    const m = twoLevels();
    const outline = [{ x: -500, y: -500 }, { x: start, y: -500 }, { x: start, y: 400 }, { x: end, y: 400 },
      { x: end, y: -500 }, { x: 6500, y: -500 }, { x: 6500, y: 1000 }, { x: -500, y: 1000 }];
    addRoof(m, "roof", outline);
    addWall(m);
    for (const [unitSystem, [span, location]] of [["metric", metric], ["imperial", imperial]] as const) {
      const model = { ...m.head, settings: { ...m.head.settings, unitSystem } };
      expect(check(model)).toEqual([]);
      expect(expectOne(check(model, tolerance), COVERAGE).message).toBe(`Bound roof misses ${span} of the wall top in plan (${location}).`);
    }
  });

  it("rechecks the wall when only the named roof's footprint changes", () => {
    const m = twoLevels();
    addRoof(m);
    addWall(m);
    const full = m.head;
    const shortRoof = twoLevels();
    addRoof(shortRoof, "roof", rectangle(2500));
    const short = { ...full, revision: asRevision(full.revision + 1), elements: { ...full.elements, roof: element(shortRoof.head, "roof") } };
    const engine = new LintEngine();
    engine.build(full);
    const scope = { box: null, documents: [], changed: ["roof"] };
    engine.advance(short, scope.changed);
    const changed = junctions(engine.run(scope, { config: DEFAULT_LINT_CONFIG, previous: full }));
    expectOne(changed, COVERAGE);
    expect(changed).toEqual(check(short));
    const repaired = { ...full, revision: asRevision(short.revision + 1) };
    engine.advance(repaired, scope.changed);
    expect(junctions(engine.run(scope, { config: DEFAULT_LINT_CONFIG, previous: short }))).toEqual([]);
    expect(check(repaired)).toEqual([]);
  });

  it.each([0, -150])("preserves a %i mm offset and accepts contact at the footprint edge after raising the roof", (offsetMm) => {
    const m = twoLevels();
    addRoof(m, "roof", rectangle(-500, 0));
    addWall(m, "wall", offsetMm);
    expect(element(m.head, "wall")).toMatchObject({ height: 4000 + offsetMm });
    expect(check(m.head)).toEqual([]);
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 4150 });
    const wall = element(m.head, "wall");
    if (wall.kind !== "wall" || wall.placement?.kind !== "line") throw new Error("Expected the fixture's line-placed wall");
    expect(wall.height).toBe(4150 + offsetMm);
    expect(wall.placement.topSurface?.offsetMm ?? 0).toBe(offsetMm);
    expect(check(m.head)).toEqual([]);
  });

  it("leaves a 150 mm fixed-height gap, automatic roof selection, and a short bound slab outside the roof checks until the slab is deleted", () => {
    const m = twoLevels();
    addRoof(m);
    m.ok({ type: "create_element", kind: "wall", elementId: "fixed", levelId: "L1", placement: LINE, size: { heightMm: 3850 } });
    m.ok({ type: "create_element", kind: "wall", elementId: "automatic", levelId: "L1", placement: LINE, topSurface: { to: "roof", offsetMm: -150 } });
    m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L2", placement: { kind: "area", outline: rectangle(2500) }, size: { thicknessMm: 200 } });
    m.ok({ type: "create_element", kind: "wall", elementId: "slab-wall", levelId: "L1", placement: LINE, topSurface: { to: "structure", elementId: "slab" } });
    expect(element(m.head, "fixed")).toMatchObject({ height: 3850 });
    expect(element(m.head, "automatic")).toMatchObject({ height: 3850 });
    expect(check(m.head)).toEqual([]);
    m.ok({ type: "delete_elements", ids: ["slab"], policy: "disconnect" });
    expect(element(m.head, "slab-wall")).toMatchObject({ placement: { topSurface: { to: "structure", elementId: "slab" } } });
    // The record no longer says what the structure was, so the finding names no kind.
    expect(check(m.head)).toEqual([expect.objectContaining({
      rule: TARGET, severity: "warning", elementIds: ["slab", "slab-wall"],
      message: "The element this wall top was attached to is missing. Choose a new target.",
    })]);
  });

  it("keeps a phase-hidden roof as an existing target", () => {
    const m = twoLevels();
    addRoof(m);
    addWall(m);
    m.ok({ type: "set_element_phases", ids: ["roof"], phaseCreated: "phase-existing", phaseDemolished: DEFAULT_PHASE_ID });
    m.ok({ type: "create_view", viewId: "completed", name: "As completed", viewType: "floor_plan", props: { level: "L1", phaseId: DEFAULT_PHASE_ID, phaseFilterId: "pf-complete" } });
    const view = element(m.head, "completed");
    if (view.kind !== "view") throw new Error("Expected the fixture's completed-phase view");
    const display = displayResolver(m.head, displayContextOf(view));
    expect(display(element(m.head, "roof")).visible).toBe(false);
    expect(display(element(m.head, "wall")).visible).toBe(true);
    expect(check(m.head)).toEqual([]);
  });

  it("finds the 150 mm gap at an off-centre gable ridge on a raised storey", () => {
    const m = twoLevels();
    m.ok({ type: "update_level", levelId: "L1", elevationMm: 3000 });
    const outline = [{ x: -4000, y: -1000 }, { x: 7000, y: -1000 }, { x: 7000, y: 1000 }, { x: -4000, y: 1000 }];
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L2", placement: { kind: "area", outline },
      values: { "architecture.roof_form": "gable", "architecture.slope_direction_deg": 0, "architecture.slope_rise": 0.1 } });
    addWall(m, "wall", 0, "structure");
    // Bound now, the wall peaks under the ridge (x=1500, 4550 above zero): nothing to report.
    expect(element(m.head, "wall")).toMatchObject({ bodyProfile: [{ atMm: 0, topMm: 1400 }, { atMm: 1500, topMm: 1550 }, { atMm: 6000, topMm: 1100 }] });
    expect(check(m.head)).toEqual([]);
    // A top saved before the binder found an off-centre ridge (ends and middle only) is at 4400 there.
    const stale = withStoredTop(m.head, [[0, 1400], [3000, 1400], [6000, 1100]]);
    for (const units of ["metric", "imperial"] as const) {
      const model = { ...stale, settings: { ...stale.settings, unitSystem: units } };
      const hit = expectOne(check(model), CLEARANCE);
      expect(hit.severity).toBe("warning");
      expect(hit.message).toContain(`${lengthText(150, units)} below`);
      expect(hit.message).toContain(`station ${lengthText(1500, units)}`);
      expectMarker(hit, 1500, 0, 4400);
    }
  });

  it.each([
    { offsetMm: 0, wallTopMm: 3963, actualMm: 37, intendedMm: 0 },
    { offsetMm: -150, wallTopMm: 3813, actualMm: 187, intendedMm: 150 },
  ])("reports the roof-edge gap of a freshly bound wall with offset $offsetMm mm", ({ offsetMm, wallTopMm, actualMm, intendedMm }) => {
    const m = twoLevels();
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L2",
      placement: { kind: "area", outline: rectangle(-500, 75) },
      values: { "architecture.slope_direction_deg": 90, "architecture.slope_rise": 0.5 } });
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: LINE,
      size: { thicknessMm: 200 }, topSurface: { to: "roof", elementId: "roof", offsetMm } });
    // The binder samples the axis at y=0. Only the outer 25 mm of this wall is under the roof, whose edge is at z=4000.
    const wall = element(m.head, "wall");
    expect(wall).toMatchObject({ height: wallTopMm, placement: { topSurface: { to: "roof", elementId: "roof" } } });
    expect(surfaceBoundPlacement(wall)?.topSurface?.offsetMm ?? 0).toBe(offsetMm);
    const model: ModelState = { ...m.head, settings: { ...m.head.settings, unitSystem: "metric" } };
    const hit = expectOne(check(model), CLEARANCE);
    expect(hit.severity).toBe("warning");
    expectMarker(hit, 0, 75, wallTopMm);
    const intended = intendedMm === 0 ? "0 mm" : `${intendedMm} mm below`;
    expect(hit.message).toBe(`Wall top relative to roof underside (intended ${intended}). Measured ${actualMm} mm below at the roof edge, station 0 mm.`);
  });

  it("names both positions at a roof edge while they fit in the message, and otherwise the larger deviation", () => {
    const m = twoLevels();
    // The roof stops 80 mm short of the wall axis along stations 0–3000 and covers the axis from there on.
    const outline = [{ x: -500, y: 80 }, { x: 3000, y: 80 }, { x: 3000, y: -500 }, { x: 6500, y: -500 }, { x: 6500, y: 1000 }, { x: -500, y: 1000 }];
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L2", placement: { kind: "area", outline },
      values: { "architecture.slope_direction_deg": 90, "architecture.slope_rise": 0.5 } });
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: LINE,
      size: { thicknessMm: 200 }, topSurface: { to: "roof", elementId: "roof" } });
    const intro = (units: "metric" | "imperial") => `Wall top relative to roof underside (intended ${lengthText(0, units)}). Measured`;
    const imperial = (mm: number) => lengthText(mm, "imperial");

    // The roof is at 4290 on its edge and at 4250 over the axis: 140 mm low at station 0, 100 mm high at station 6000.
    const low = withStoredTop(m.head, [[0, 4150], [6000, 4350]]);
    const metric = expectOne(check({ ...low, settings: { ...low.settings, unitSystem: "metric" } }), CLEARANCE);
    expect(metric.message).toBe(`${intro("metric")} 140 mm below at the roof edge, station 0 mm and 100 mm above on the wall axis, station ${lengthText(6000, "metric")}.`);
    expectMarker(metric, 0, 80, 4150);

    // Imperial lengths are longer. Both positions would run past the end of the message, so the larger one stays.
    const high = withStoredTop(m.head, [[0, 4450], [6000, 4150]]);
    for (const [model, deviation, other, topMm] of [[low, `${imperial(140)} below`, "high", 4150], [high, `${imperial(160)} above`, "low", 4450]] as const) {
      const hit = expectOne(check(model), CLEARANCE);
      expect(hit.message).toBe(`${intro("imperial")} ${deviation} at the roof edge, station ${imperial(0)}; too ${other} elsewhere.`);
      expect(hit.message.length).toBeLessThanOrEqual(160);
      expectMarker(hit, 0, 80, topMm);
    }
  });

  it("reports both directions against the saved offset, even where an over-height wall still clears the roof", () => {
    const m = twoLevels();
    addRoof(m);
    addWall(m, "wall", -150);
    // Intended top is 3850. At x=4200 the wall still clears the roof by 50 mm but is 100 mm too tall.
    const model = withStoredTop(m.head, [[0, 3850], [1200, 3800], [4200, 3950], [6000, 3850]]);
    const hit = expectOne(check(model), CLEARANCE);
    expect(hit.message).toContain(`${lengthText(50, "imperial")} below at station ${lengthText(1200, "imperial")}`);
    expect(hit.message).toContain(`${lengthText(100, "imperial")} above at station ${lengthText(4200, "imperial")}`);
    expectMarker(hit, 4200, 0, 3950);
  });

  it("measures vertical deviations only inside the named roof's covered spans", () => {
    const m = twoLevels();
    addRoof(m, "roof", rectangle(2500));
    addRoof(m, "other-roof");
    addWall(m);
    const onlyOutside = withStoredTop(m.head, [[0, 3400], [2500, 4000], [6000, 4000]]);
    expectOne(check(onlyOutside), COVERAGE);
    const alsoInside = withStoredTop(m.head, [[0, 3400], [2500, 4000], [4800, 4050], [6000, 4000]]);
    const findings = check(alsoInside);
    expect(findings.map(f => f.rule).sort()).toEqual([CLEARANCE, COVERAGE].sort());
    const hit = expectOne(findings.filter(f => f.rule === CLEARANCE), CLEARANCE);
    expect(hit.message).toContain(`${lengthText(50, "imperial")} above`);
    expect(hit.message).not.toContain("below");
    expectMarker(hit, 4800, 0, 4050);
  });

  it("uses the chosen top face and tolerance, and rechecks after only the target level moves", () => {
    const m = twoLevels();
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L2",
      placement: { kind: "area", outline: rectangle(-500) }, size: { thicknessMm: 200 } });
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: LINE,
      topSurface: { to: "roof", elementId: "roof", face: "top" } });
    const initial = m.head;
    expect(element(initial, "wall")).toMatchObject({ height: 4200 });
    expect(check(initial, 0)).toEqual([]);
    const engine = new LintEngine();
    engine.build(initial);
    m.ok({ type: "update_level", levelId: "L2", elevationMm: 4050.8 });
    const stale = { ...m.head, elements: { ...m.head.elements, wall: element(initial, "wall") } };
    expect(check(stale, 2)).toEqual([]);
    const afterEdit = (next: ModelState, previous: ModelState, changed: string[]) => {
      engine.advance(next, changed);
      return junctions(engine.run({ box: null, documents: [], changed }, { config: DEFAULT_LINT_CONFIG, previous }));
    };
    const changed = afterEdit(stale, initial, ["L2"]);
    expectOne(changed, CLEARANCE);
    expect(changed).toEqual(check(stale));
    const repaired = { ...m.head, revision: asRevision(stale.revision + 1) };
    expect(afterEdit(repaired, stale, ["wall"])).toEqual([]);
    expect(check(repaired)).toEqual([]);
  });

  it("finds the deleted roof incrementally and clears after the wall is attached to a replacement", () => {
    const m = twoLevels();
    addRoof(m);
    addRoof(m, "other-roof");
    addWall(m);
    const initial = m.head;
    const engine = new LintEngine();
    engine.build(initial);
    m.ok({ type: "delete_elements", ids: ["roof"], policy: "disconnect" });
    const missing = m.head;
    engine.advance(missing, ["roof"]);
    const scope = (changed: string[]) => ({ box: null, documents: [], changed });
    const afterDelete = junctions(engine.run(scope(["roof"]), { config: DEFAULT_LINT_CONFIG, previous: initial }));
    expectOne(afterDelete, TARGET);
    expect(afterDelete).toEqual(check(missing));
    const wall = element(missing, "wall");
    if (wall.kind !== "wall" || wall.placement?.kind !== "line") throw new Error("Expected the fixture's attached wall");
    expect(wall.placement.topSurface?.elementId).toBe("roof");
    m.ok({ type: "set_element_placement", elementId: "wall", placement: { ...wall.placement, topSurface: { to: "roof", elementId: "other-roof" } } });
    engine.advance(m.head, ["wall"]);
    expect(junctions(engine.run(scope(["wall"]), { config: DEFAULT_LINT_CONFIG, previous: missing }))).toEqual([]);
    expect(check(m.head)).toEqual([]);
  });
});

const BASE_TARGET = "wall-junction-base-target";

describe("explicit wall base attachments in default lint (#561)", () => {
  function buildBase() {
    const m = twoLevels();
    for (const elementId of ["slab", "replacement"]) {
      m.ok({ type: "create_element", kind: "slab", elementId, levelId: "L1",
        placement: { kind: "area", outline: rectangle(-500) }, size: { thicknessMm: 200 } });
    }
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L2", placement: LINE,
      baseSurface: { to: "floor", elementId: "slab" } });
    m.ok({ type: "create_element", kind: "wall", elementId: "auto-wall", levelId: "L1", placement: LINE,
      baseSurface: { to: "floor" } });
    return m;
  }

  it("leaves automatic selection and an existing cross-storey target clear", () => {
    const m = buildBase();
    expect(check(m.head)).toEqual([]);
    const engine = new LintEngine();
    engine.build(m.head);
    expect(junctions(engine.check({ config: DEFAULT_LINT_CONFIG, level: "Level 2" }))).toEqual([]);
  });

  it("warns at the wall start without moving it when the explicit support is deleted", () => {
    const m = buildBase();
    const before = m.head;
    m.ok({ type: "delete_elements", ids: ["slab"], policy: "disconnect" });
    const after = m.head;
    expect(element(after, "wall")).toEqual(element(before, "wall"));
    const findings = check(after);
    expect(findings).toEqual([expect.objectContaining({
      rule: BASE_TARGET, severity: "warning", elementIds: ["slab", "wall"],
      at: { level: "Level 2", x_ft: 0, y_ft: 0, z_ft: 13.12336 },
    })]);
    expect(findings[0]!.fix).toBeUndefined();
    const engine = new LintEngine();
    engine.build(after);
    expect(junctions(engine.check({ config: DEFAULT_LINT_CONFIG, level: "Level 2" }))).toEqual(findings);
    expect(junctions(engine.check({ config: DEFAULT_LINT_CONFIG, level: "Level 1" }))).toEqual([]);
  });

  it("finds a deleted target even with no scope box, then clears it on reattachment", () => {
    const m = buildBase();
    const before = m.head;
    const engine = new LintEngine();
    engine.build(before);
    m.ok({ type: "delete_elements", ids: ["slab"], policy: "disconnect" });
    const missing = m.head;
    const block = lintEdit(engine, { before, after: missing, changedIds: ["slab"],
      options: { config: DEFAULT_LINT_CONFIG }, budgetMs: 10_000 });
    expect(block.status).toBe("ok");
    expect(block.new.filter(f => f.rule === BASE_TARGET)).toEqual([
      expect.objectContaining({ rule: BASE_TARGET, sev: "warning", ids: ["slab", "wall"] }),
    ]);
    const scoped = engine.run({ box: null, documents: [], changed: ["slab"] },
      { config: DEFAULT_LINT_CONFIG, previous: before });
    expect(junctions(scoped)).toEqual(check(missing));
    const wall = element(missing, "wall");
    if (wall.kind !== "wall" || wall.placement?.kind !== "line") throw new Error("Expected a line-placed wall");
    m.ok({ type: "set_element_placement", elementId: "wall",
      placement: { ...wall.placement, baseSurface: { to: "floor", elementId: "replacement" } } });
    const restored = lintEdit(engine, { before: missing, after: m.head, changedIds: ["wall"],
      options: { config: DEFAULT_LINT_CONFIG }, budgetMs: 10_000 });
    expect(restored.status).toBe("ok");
    expect(restored.resolved).toContain(check(missing)[0]!.id);
    expect(check(m.head)).toEqual([]);
  });
});
