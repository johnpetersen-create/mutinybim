// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { asElementId, lengthText, surfacesAt, structureAboveAt, wallHeadStations, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { element, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding, type RuleParamValue } from "../src";

const RULE = "wall-top-structure-gap";
const IN = 25.4;
const FT = 304.8;
/** Level 2 sits 10 ft over Level 1; the walls run 20 ft east along y = 0. */
const STOREY = 10 * FT;
const LINE = { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } } as const;
const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
/** A floor plate well past the wall in every direction. */
const PLATE = box(-2 * FT, -6 * FT, 22 * FT, 6 * FT);

type Over = "slab" | "roof" | "none";

function fixture({ over = "slab", topOffsetIn = -10, holes, slabOutline = PLATE }: { over?: Over; topOffsetIn?: number; holes?: Vec2[][]; slabOutline?: Vec2[] } = {}) {
  const m = twoLevels("wall-top-gap");
  m.ok({ type: "update_level", levelId: "L2", elevationMm: STOREY });
  if (over === "slab") {
    m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L2", values: { mark: "S-2" },
      placement: { kind: "area", outline: slabOutline, ...(holes ? { holes } : {}) }, size: { thicknessMm: 8 * IN } });
  }
  if (over === "roof") {
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L2",
      placement: { kind: "area", outline: PLATE }, size: { thicknessMm: 10 * IN }, values: { "architecture.roof_form": "flat" } });
  }
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: LINE, values: { mark: "P-1" },
    size: { thicknessMm: 4.875 * IN }, topLevelId: "L2", topOffsetMm: topOffsetIn * IN });
  return m;
}

function check(model: ModelState, params?: Readonly<Record<string, RuleParamValue>>, units: "imperial" | "metric" = "imperial"): Finding[] {
  const engine = new LintEngine();
  const head = { ...model, settings: { ...model.settings, unitSystem: units } };
  engine.build(head);
  const config = { ...DEFAULT_LINT_CONFIG, ...(params ? { rule_overrides: { [RULE]: { params } } } : {}) };
  return engine.check({ config }).filter((f) => f.rule === RULE);
}

describe("an unbound wall top short of the structure over it", () => {
  it("reports a level-tied partition 2 in. under an 8 in. slab, in the model's units", () => {
    const m = fixture();
    for (const units of ["imperial", "metric"] as const) {
      const [hit, ...rest] = check(m.head, undefined, units);
      expect(rest).toEqual([]);
      expect(hit).toMatchObject({
        rule: RULE, severity: "warning", elementIds: ["slab", "wall"],
        message: `Wall P-1 stops ${lengthText(2 * IN, units)} short of the underside of slab S-2 over it, ${lengthText((20 * FT) / 12, units)} from its start. Attach its top to the structure above.`,
      });
      if (units === "imperial") expect(hit!.message).not.toMatch(/\bmm\b/);
      expect(hit!.at.level).toBe("Level 1");
      expect(hit!.at.z_ft * FT).toBeCloseTo(STOREY - 10 * IN, 1);
    }
  });

  it("stays quiet when the top meets or enters the slab, and within the fit-up allowance", () => {
    expect(check(fixture({ topOffsetIn: -8 }).head)).toEqual([]);
    expect(check(fixture({ topOffsetIn: 0 }).head)).toEqual([]);
    expect(check(fixture({ topOffsetIn: -8.25 }).head)).toEqual([]);
    expect(check(fixture({ topOffsetIn: -8.75 }).head)).toHaveLength(1);
    // A project that allows 3 in. of fit-up keeps the 2 in. slot.
    expect(check(fixture().head, { min_gap_in: 3 })).toEqual([]);
  });

  it("keeps an exact two-inch gap outside the minimum and inside the maximum", () => {
    const m = fixture();
    expect(check(m.head, { min_gap_in: 2 })).toEqual([]);
    expect(check(m.head, { min_gap_in: 1.999 })).toHaveLength(1);
    expect(check(m.head, { max_gap_in: 2 })).toHaveLength(1);
    expect(check(m.head, { max_gap_in: 1.999 })).toEqual([]);
  });

  it("leaves a deliberate low wall alone, up to the maximum gap", () => {
    const low = fixture({ topOffsetIn: -44 }).head; // 36 in. under the slab
    expect(check(low)).toEqual([]);
    expect(check(low, { max_gap_in: 48 })).toHaveLength(1);
  });

  it("reports a 10 in. slot under a flat roof built up from its level", () => {
    const [hit, ...rest] = check(fixture({ over: "roof" }).head);
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ elementIds: ["roof", "wall"] });
    expect(hit!.message).toContain(`stops ${lengthText(10 * IN, "imperial")} short of the underside of roof roof over it`);
  });

  it("does not report a sloped roof, or a wall with nothing over it", () => {
    const m = fixture({ over: "none" });
    expect(check(m.head)).toEqual([]);
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "roof", levelId: "L2",
      placement: { kind: "area", outline: PLATE }, values: { "architecture.roof_form": "shed", "architecture.slope_direction_deg": 90, "architecture.slope_rise": 0.05 } });
    // Over the wall the shed's underside is inside the reported range; only its slope keeps it out.
    const stations = wallHeadStations(m.head, element(m.head, "wall") as never);
    expect(stations.length).toBeGreaterThan(0);
    for (const s of stations) {
      expect(s).toMatchObject({ structureFlat: false, structure: { element: { id: "roof" } } });
      expect(s.gapMm).toBeGreaterThan(0.5 * IN);
      expect(s.gapMm).toBeLessThan(24 * IN);
    }
    expect(check(m.head)).toEqual([]);
  });

  it("leaves a wall whose top is attached to the structure to the bound-wall checks", () => {
    const m = fixture();
    m.ok({ type: "set_element_placement", elementId: "wall", placement: { ...LINE, levelId: "L1", startOffsetMm: 0, endOffsetMm: 0, lateral: "center", vertical: "bottom", topSurface: { to: "structure" } } });
    expect(element(m.head, "wall")).toMatchObject({ height: Math.round(STOREY - 8 * IN) });
    expect(wallHeadStations(m.head, element(m.head, "wall") as never)).toEqual([]);
    expect(check(m.head)).toEqual([]);
  });

  it("does not read a slab opening as structure, and still reports the stretch under solid slab", () => {
    // An opening over the whole wall: nothing over it.
    const whole = fixture({ holes: [box(-1 * FT, -3 * FT, 21 * FT, 3 * FT).reverse()] });
    expect(check(whole.head)).toEqual([]);
    // An opening over the west half: the east half is still 2 in. short.
    const half = fixture({ holes: [box(-1 * FT, -3 * FT, 10 * FT, 3 * FT).reverse()] });
    const [hit] = check(half.head);
    expect(hit?.at.x_ft).toBeGreaterThan(10);
  });

  it("reports only the side under the slab when the slab edge runs along the wall", () => {
    // The slab's south edge is 1 in. north of the wall axis: only the wall's north face is under it.
    const m = fixture({ slabOutline: box(-2 * FT, 1 * IN, 22 * FT, 6 * FT) });
    const [hit] = check(m.head);
    expect(hit?.at.y_ft).toBeGreaterThan(0);
  });

  it("does not report a wall under a beam or precast tee that hangs into the slot", () => {
    const m = fixture();
    // Its bottom is 9 in. under Level 2: between the wall top (10 in. under) and the slab underside (8 in. under).
    m.ok({ type: "create_element", kind: "beam", elementId: "beam", levelId: "L2", placement: LINE, size: { widthMm: 12 * IN, depthMm: 9 * IN } });
    expect(check(m.head)).toEqual([]);
    // A beam above the slab's underside (inside the slab) leaves the slot open.
    const flush = fixture();
    flush.ok({ type: "create_element", kind: "beam", elementId: "beam", levelId: "L2", placement: LINE, size: { widthMm: 12 * IN, depthMm: 6 * IN } });
    expect(check(flush.head)).toHaveLength(1);
    // A beam that crosses the wall only covers the stretch under it; the rest is still short.
    const crossing = fixture();
    crossing.ok({ type: "create_element", kind: "beam", elementId: "beam", levelId: "L2",
      placement: { kind: "line", start: { x: 10 * FT, y: -6 * FT }, end: { x: 10 * FT, y: 6 * FT } }, size: { widthMm: 12 * IN, depthMm: 18 * IN } });
    expect(check(crossing.head)).toHaveLength(1);
  });

  // Joists cross the wall at xsFt. The slab underside is 8 in. under Level 2 and the wall top is 2 in. lower.
  function joists(xsFt: readonly number[], depthIn: number, options: { holes?: Vec2[][]; skewFt?: number; riseIn?: number; slabOutline?: Vec2[] } = {}) {
    const { holes, skewFt = 0, riseIn = 0, slabOutline = PLATE } = options;
    const m = fixture({ holes, slabOutline });
    for (const x of xsFt) m.ok({ type: "create_element", kind: "beam", elementId: `j${x}`, levelId: "L2",
      placement: { kind: "line", start: { x: (x - skewFt) * FT, y: -6 * FT }, end: { x: (x + skewFt) * FT, y: 6 * FT } }, size: { widthMm: 1.5 * IN, depthMm: depthIn * IN },
      baseOffsetMm: -riseIn * IN / 2, endOffsetMm: riseIn * IN / 2 });
    return check(m.head);
  }

  it("takes the space between joists that rest on the wall as filled, not the wall beyond them", () => {
    const all = Array.from({ length: 11 }, (_, i) => 2 * i);
    expect(joists(all, 10)).toEqual([]);
    // Joists over the west half only: the east half is open.
    const [open, ...rest] = joists(all.slice(0, 6), 10);
    expect(rest).toEqual([]);
    expect(open?.at.x_ft).toBeGreaterThan(12);
    // Joists that stop an inch over the wall top rest on nothing.
    expect(joists(all, 9)).toHaveLength(1);
  });

  const acrossWall = (fromFt: number, toFt: number) => [box(fromFt * FT, -2 * FT, toFt * FT, 2 * FT).reverse()];
  const wideBay = [0, 3, 6, 7, 13, 14, 17, 20];

  it("reports the unsupported end only where there is still slab beyond the opening", () => {
    const xs = [3, 6, 9, 12, 15, 18];
    expect(joists(xs, 10, { holes: acrossWall(-1, 1.2) })).toEqual([]);
    const gaps = joists(xs, 10, { holes: acrossWall(-1, 0.6) });
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.at.x_ft).toBeGreaterThan(0.6);
    expect(gaps[0]!.at.x_ft).toBeLessThan(1);
  });

  it("reports the same unsupported end at the outer slab edge as at an opening", () => {
    const gaps = joists([3, 6, 9, 12, 15, 18], 10, { slabOutline: box(0.6 * FT, -6 * FT, 22 * FT, 6 * FT) });
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.at.x_ft).toBeGreaterThan(0.6);
    expect(gaps[0]!.at.x_ft).toBeLessThan(1);
  });

  it("keeps the same measurements under an intact slab when a higher floor has a hole", () => {
    const m = fixture();
    const readings = () => wallHeadStations(m.head, element(m.head, "wall") as never).map((s) => s.stationMm);
    const baseline = readings();
    expect(baseline).toHaveLength(6);
    m.ok({ type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 2 * STOREY });
    m.ok({ type: "create_element", kind: "slab", elementId: "high", levelId: "L3",
      placement: { kind: "area", outline: PLATE, holes: acrossWall(0.5, 1) }, size: { thicknessMm: 8 * IN } });
    expect(readings()).toEqual(baseline);
    m.ok({ type: "set_element_phases", ids: ["high"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    expect(readings()).toEqual(baseline);
  });

  it("finds solid slab beside an opening in a wide bay even when the midpoint is open", () => {
    expect(joists(wideBay, 10, { holes: acrossWall(9, 11) })).toEqual([]);
    const gaps = joists(wideBay, 10, { holes: acrossWall(9.4, 10.6) });
    expect(gaps).toHaveLength(1);
    const fromCentre = Math.abs(gaps[0]!.at.x_ft - 10);
    expect(fromCentre).toBeGreaterThan(0.6);
    expect(fromCentre).toBeLessThan(1);
  });

  it("still checks the end when the first regular station lies in an opening", () => {
    const gaps = joists([3, 6, 9, 12, 15, 18], 10, { holes: acrossWall(1.4, 1.9) });
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.at.x_ft).toBeLessThan(1);
  });

  it("checks solid material when another opening masks the first fallback point", () => {
    const holes = [...acrossWall(0.6, 0.8), ...acrossWall(1.4, 1.9)];
    const gaps = joists([3, 6, 9, 12, 15, 18], 10, { holes });
    expect(gaps).toHaveLength(1);
    const x = gaps[0]!.at.x_ft;
    expect(x < 0.6 || (x > 0.8 && x < 1)).toBe(true);
  });

  it("finds the slab left between repeated two-inch slots", () => {
    // Each 40 inch interval still has 34 inches of slab above the wall.
    const holes = Array.from({ length: 6 }, (_, i) => [9.5, 20, 30.5].map((centre) =>
      box((40 * i + centre - 1) * IN, -FT, (40 * i + centre + 1) * IN, FT).reverse())).flat();
    expect(check(fixture({ holes }).head)).toHaveLength(1);
  });

  it("measures an inclined joist at the wall, clear of either remote end", () => {
    const xs = [1, 4, 7, 10, 13, 16, 19];
    // Four inches of rise in twelve feet leaves less than a tenth of an inch of rise each side of the axis.
    expect(joists(xs, 9, { riseIn: 4 })).toHaveLength(1);
    expect(joists(xs, 10, { riseIn: 4 })).toEqual([]);
  });

  it("counts only the part of a skewed joist over the wall", () => {
    expect(joists([1, 4, 7, 10, 13, 16, 19], 10, { skewFt: 5 })).toEqual([]);
    expect(joists(wideBay, 10, { skewFt: 5 })).toHaveLength(1);
  });

  it("finds the open half of the slot under a rising beam", () => {
    const m = fixture();
    // The underside rises from 9 to 7 inches below L2, crossing the slab underside at 10 ft.
    m.ok({ type: "create_element", kind: "beam", elementId: "beam", levelId: "L2", placement: LINE,
      size: { widthMm: 12 * IN, depthMm: 9 * IN }, endOffsetMm: 2 * IN });
    const findings = check(m.head);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.at?.x_ft).toBeCloseTo(20 * 7 / 12, 4);
  });

  it("measures against the same face a top bound to the structure runs to", () => {
    const m = fixture();
    const [station] = wallHeadStations(m.head, element(m.head, "wall") as never);
    const at = surfacesAt(m.head, { point: station!.point, levelId: asElementId("L1") });
    expect(at.ok && at.structureAbove?.elevationMm).toBe(station!.structure.elevationMm);
    expect(structureAboveAt(m.head, station!.point, 0)?.element.id).toBe("slab");
    expect(station!.gapMm).toBeCloseTo(2 * IN, 6);
  });
});

describe("wall head measurements follow the structure and its phases", () => {
  it("ignores a demolished slab and can see a replacement above it", () => {
    const m = fixture();
    m.ok({ type: "set_element_phases", ids: ["slab"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    expect(check(m.head)).toEqual([]);
    m.ok({ type: "create_element", kind: "architecture.roof", elementId: "replacement", levelId: "L2",
      placement: { kind: "area", outline: PLATE }, size: { thicknessMm: 10 * IN }, values: { "architecture.roof_form": "flat" } });
    expect(check(m.head).map((f) => f.elementIds)).toEqual([["replacement", "wall"]]);
  });

  it("a temporary wall still meets its own phase, but cannot meet a later slab", () => {
    const m = fixture();
    m.ok({ type: "create_phase", phaseId: "later", name: "Later" });
    m.ok({ type: "set_element_phases", ids: ["wall"], phaseCreated: "phase-new", phaseDemolished: "phase-new" });
    expect(check(m.head)).toHaveLength(1);
    m.ok({ type: "set_element_phases", ids: ["slab"], phaseCreated: "later" });
    expect(check(m.head)).toEqual([]);
  });

  it("a removed or future beam cannot cover the wall head for its whole service interval", () => {
    const m = fixture();
    m.ok({ type: "create_phase", phaseId: "later", name: "Later" });
    m.ok({ type: "create_element", kind: "beam", elementId: "beam", levelId: "L2", placement: LINE, size: { widthMm: 12 * IN, depthMm: 9 * IN } });
    expect(check(m.head)).toEqual([]);
    m.ok({ type: "set_element_phases", ids: ["beam"], phaseCreated: "later" });
    expect(check(m.head)).toHaveLength(1);
    m.ok({ type: "set_element_phases", ids: ["beam"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    expect(check(m.head)).toHaveLength(1);
  });

  it("reads the near slab edge even if a higher floor spans the shaft over the axis", () => {
    const m = fixture({ holes: [box(-FT, -2 * FT, 21 * FT, IN).reverse()] });
    m.ok({ type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 2 * STOREY });
    m.ok({ type: "create_element", kind: "slab", elementId: "high", levelId: "L3",
      placement: { kind: "area", outline: PLATE }, size: { thicknessMm: 8 * IN } });
    const [hit] = check(m.head);
    expect(hit?.elementIds).toEqual(["slab", "wall"]);
    expect(hit?.at.y_ft).toBeGreaterThan(1 / 12);
  });

  it("adds a fixed wall's raised base to its height above a nonzero level", () => {
    const m = twoLevels("raised-wall");
    m.ok({ type: "update_level", levelId: "L1", elevationMm: 900 });
    m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L2", placement: { kind: "area", outline: PLATE }, size: { thicknessMm: 200 } });
    m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "L1", placement: LINE,
      size: { thicknessMm: 125, heightMm: 2700 } });
    m.ok({ type: "set_element_placement", elementId: "wall",
      placement: { ...LINE, levelId: "L1", startOffsetMm: 150, endOffsetMm: 150, lateral: "center", vertical: "bottom" } });
    const [hit] = check(m.head, undefined, "metric");
    expect(hit?.message).toContain("50 mm");
    expect(hit!.at.z_ft * FT).toBeCloseTo(3750, 1);
  });
});
