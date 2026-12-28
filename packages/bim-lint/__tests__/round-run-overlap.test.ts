/** @jest-environment node */
import { cylinderOverlap } from "../src/geometry/convex";
import { clearanceReadings, inspectClashDecision, type LinkedModelIndex } from "../src";
import { config, engineFor, Model, RETURN, SUPPLY } from "./fixtures";

function findings(m: Model) {
  return engineFor(m.head, []).check({ config: config() }).filter(f => f.rule.startsWith("clash-"));
}

// A wrapped return duct ends beside a plumb supply. At the return's centre
// height its nearest corner in plan is (−4, 29), inside the 30 mm radius.
function byRiser(shortMm: number, topMm = 3500) {
  const m = new Model();
  m.ok({
    type: "route_run", idPrefix: "up", levelId: "lvl-1", domain: "duct",
    size: { shape: "round", diameter: 60 }, system: SUPPLY, elevationMm: 500,
    points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: topMm }],
  });
  m.ok({
    type: "route_run", idPrefix: "side", levelId: "lvl-1", domain: "duct",
    size: { shape: "round", diameter: 40 }, insulation: { kind: "wrap", thicknessMm: 10 },
    system: RETURN, elevationMm: 2000, points: [{ x: -1000, y: 59 }, { x: -shortMm, y: 59 }],
  });
  return m;
}

it("finds the wrapped end inside the riser in either order, including direct inspection", async () => {
  const m = byRiser(4);
  // 30 − hypot(4, 29) = 0.725 mm. The two inscribed polygons leave a gap.
  expect(findings(m)).toMatchObject([{
    rule: "clash-hard", severity: "error", elementIds: expect.arrayContaining(["up-s1", "side-s1"]),
    message: expect.stringContaining('0.029"'),
  }]);
  const { decision } = await inspectClashDecision(m.head, {
    subjectId: "side-s1", obstacleId: "up-s1", sequence: 0, commandId: "place", actor: "reviewer",
  });
  expect(decision.verdict).toBe("blocked");
  expect(clearanceReadings(m.head.elements, "side-s1").readings).toMatchObject([{ id: "up-s1", gapMm: 0 }]);
});

it("does not extend a square end, round it into a capsule or extend the riser", () => {
  expect(clearanceReadings(byRiser(8).head.elements, "side-s1").readings[0]!.gapMm).toBeGreaterThan(0);
  // hypot(8, 29) > 30 even though the centreline ends are less than 55 mm apart.
  expect(findings(byRiser(8))).toMatchObject([{ rule: "clash-soft" }]);
  expect(findings(byRiser(4, 1960))).toMatchObject([{ rule: "clash-soft" }]);
});

it("distinguishes a parallel self clash from tangency and end contact", () => {
  function parallel(y: number, x = 0) {
    const m = new Model();
    for (const [idPrefix, start, offset, elevationMm] of [["a", 0, 0, 2000], ["b", x, y, 2028]] as const) {
      m.ok({
        type: "route_run", idPrefix, levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 100 },
        system: SUPPLY, elevationMm, points: [{ x: start, y: offset }, { x: start + 1000, y: offset }],
      });
    }
    return findings(m);
  }
  // Centre spacing hypot(95, 28) = 99.04 mm. At 96 mm to the side the spacing is exactly 100 mm.
  expect(parallel(95)).toMatchObject([{ rule: "clash-self", severity: "error" }]);
  expect(parallel(96)).toMatchObject([{ rule: "clash-soft" }]);
  expect(parallel(95, 1000)).toMatchObject([{ rule: "clash-soft" }]);
});

it("uses the pipe catalogue and outer jacket, keeping the contact epsilon", () => {
  // 2 in copper and 1 in copper with 1/2 in wrap both have OD 2.125 in.
  function pipes(shortMm: number) {
    const m = new Model();
    m.ok({
      type: "route_run", idPrefix: "hot", levelId: "lvl-1", domain: "pipe",
      size: { shape: "pipe", nominalMm: 25.4, material: "copper" }, insulation: { kind: "wrap", thicknessMm: 12.7 },
      system: { id: "hw", kind: "domestic_hot_water", name: "Hot" }, elevationMm: 1200,
      points: [{ x: shortMm, y: 53 }, { x: 1000, y: 53 }],
    });
    m.ok({
      type: "route_run", idPrefix: "cold", levelId: "lvl-1", domain: "pipe",
      size: { shape: "pipe", nominalMm: 50.8, material: "copper" },
      system: { id: "cw", kind: "domestic_cold_water", name: "Cold" }, elevationMm: 2500,
      points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 0 }],
    });
    return findings(m);
  }
  // At 5 mm the overlap is 0.50 mm. At 7 mm it is only 0.05 mm.
  expect(pipes(5)).toMatchObject([{ rule: "clash-hard", severity: "error" }]);
  expect(pipes(7)).toMatchObject([{ rule: "clash-soft", severity: "warning" }]);
});

it("checks the fitted outside of a linked round pipe against a native duct", () => {
  const m = new Model();
  m.ok({
    type: "route_run", idPrefix: "air", levelId: "lvl-1", domain: "duct", system: SUPPLY,
    size: { shape: "round", diameter: 600 }, elevationMm: 2000, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }],
  });
  function check(gapMm: number, include = true) {
    // A 45° offset puts the closest points halfway between the sampled corners.
    const y = (600 + gapMm) / Math.SQRT2, z = 2000 - y;
    const link: LinkedModelIndex = {
      modelId: "water", label: "Water", discipline: "mep", storeys: [],
      elements: [{
        globalId: "main", name: "Water main", ifcClass: "IFCPIPESEGMENT", kind: "mep", storey: null,
        box: [500, y - 300, z - 300, 3500, y + 300, z + 300],
        straight: { from: [500, y, z], to: [3500, y, z], shape: "round", widthMm: 600, heightMm: 600 },
      }],
    };
    return engineFor(m.head, [link]).check({ config: config({ include_linked: include }) }).filter(f => f.rule.startsWith("clash-"));
  }
  // 600 − 585 = 15 mm of overlap, while the two inscribed rings leave over 5 mm of space.
  expect(check(-15)).toMatchObject([{ rule: "clash-hard", message: expect.stringContaining('0.591"') }]);
  expect(check(15)).toMatchObject([{ rule: "clash-soft" }]);
  expect(check(-15, false)).toEqual([]);
});

it("indexes the fitted pipe past its rotated octagonal mesh and respects the clearance filter", () => {
  const m = new Model();
  m.ok({
    type: "route_run", idPrefix: "air", levelId: "lvl-1", domain: "duct", system: SUPPLY,
    size: { shape: "round", diameter: 600 }, elevationMm: 2000, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }],
  });
  const half = 600 * Math.cos(Math.PI / 8);
  function check(y: number) {
    const link: LinkedModelIndex = {
      modelId: "water", label: "Water", discipline: "mep", storeys: [],
      elements: [{
        globalId: "main", name: "Water main", ifcClass: "IFCPIPESEGMENT", kind: "mep", storey: null,
        box: [500, y - half, 2000 - half, 3500, y + half, 2000 + half],
        straight: { from: [500, y, 2000], to: [3500, y, 2000], shape: "round", widthMm: 1200, heightMm: 1200 },
      }],
    };
    return engineFor(m.head, [link]).check({ config: config({ include_linked: true, soft_clearance_in: 1 }) }).filter(f => f.rule.startsWith("clash-"));
  }
  // The vertices leave 30.67 mm of space. The cylinders overlap by 15 mm.
  expect(check(885)).toMatchObject([{ rule: "clash-hard", message: expect.stringContaining('0.591"') }]);
  expect(check(915)).toMatchObject([{ rule: "clash-soft" }]);
  expect(check(960)).toEqual([]);
});

it("preserves shallow overlaps after rotating and translating the plan", () => {
  const c = Math.cos(0.37), s = Math.sin(0.37);
  const point = (x: number, y: number, z = 0) => ({ x: c * x - s * y + 1083, y: s * x + c * y - 397, z });
  const a = { from: point(0, 0), to: point(1000, 0), radiusMm: 50 };
  const parallel = { from: point(0, 99.5), to: point(750, 99.5), radiusMm: 50 };
  const perpendicular = { from: point(500, 0, 99.5), to: point(500, 750, 99.5), radiusMm: 50 };
  for (const other of [parallel, perpendicular]) {
    for (const hit of [cylinderOverlap(a, other), cylinderOverlap(other, a)]) {
      expect(hit?.kind === "overlap" && hit.depthMm).toBeCloseTo(0.5, 8);
    }
  }
  expect(cylinderOverlap(a, { ...parallel, to: point(750, 99.51) })).toBeUndefined();
});
