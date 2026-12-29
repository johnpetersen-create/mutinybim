/**
 * @jest-environment node
 *
 * checks.clearanceEvidence beside a wall with a recess (issue #2365): the clash check takes wall that a recess leaves
 * thin as 12.8 mm thick, but the gap reported is the one to the wall as it is.
 */
import { wallCutsOf, withUpgradePolicy, type BimElement, type RunSize, type Wall, type WallRecess } from "@permitzip/bim-kernel";
import { clearanceEvidence, clearanceReadings, DEFAULT_LINT_CONFIG, elementShape, LintEngine, type Convex } from "../src";
import { Model, SUPPLY } from "./fixtures";

const recess = (over: Partial<WallRecess> = {}): WallRecess => ({ id: "r", kind: "recess", face: "left", fromMm: 0, toMm: 8000, bottomMm: 500, topMm: 2000, depthMm: 100, ...over });
const SQUARE: RunSize = { shape: "rect", width: 50, height: 50 };

/** An 8 m wall along x, 200 thick, its left face at y = 100, and a level duct along it with its middle at (y, z). */
function model(cuts: readonly WallRecess[], y: number, z = 1250, size: RunSize = SQUARE, over: Partial<Wall> = {}): Model {
  const m = new Model();
  withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } } }));
  m.put({ ...(m.head.elements.w as Wall), ...over, cuts } as BimElement);
  m.ok({ type: "route_run", idPrefix: "d", levelId: "lvl-1", domain: "duct", size, elevationMm: z, system: SUPPLY, points: [{ x: 500, y }, { x: 7500, y }] });
  return m;
}
const evidence = (m: Model) => {
  const both = [clearanceEvidence(m.head.elements, "d-s1", "w"), clearanceEvidence(m.head.elements, "w", "d-s1")] as const;
  for (const key of ["status", "gapMm", "leastMm", "overlapMm", "note"] as const) expect(both[1][key]).toEqual(both[0][key]);
  return both[0];
};

describe("the gap to a recessed wall", () => {
  // The back of the recess is at y = 100 - depth, and the duct's near side at y = 5.
  it.each([[190, 95], [195, 100], [192.5, 97.5]])("is the one to the wall as it is, %s mm deep", (depthMm, gap) => {
    const e = evidence(model([recess({ depthMm })], 30));
    expect(e).toMatchObject({ status: "measured", second: { read: "exact" } });
    expect(e.gapMm).toBeCloseTo(gap, 6);
    // What the check goes by: the wall left is taken as 12.8 mm thick.
    expect(e.leastMm).toBeCloseTo(gap - (12.8 - (200 - depthMm)), 6);
    expect(e.thinWall).toBe(true);
    expect(e.note).toContain("The gap is to the wall as it is.");
    expect(e.note).not.toContain("round");
  });

  it("is exact, and also the least, where enough wall is left or no recess is near", () => {
    for (const [m, gap] of [[model([recess({ depthMm: 180 })], 30), 85], [model([recess({ depthMm: 195, toMm: 300 })], 200), 75]] as const) {
      const e = evidence(m);
      expect(e.gapMm).toBeCloseTo(gap, 6);
      expect(e.leastMm).toBe(e.gapMm);
      expect(e.thinWall).toBeUndefined();
      expect(e.note).toBe("Measured on both solids: the gap is exact.");
    }
  });

  it("is the same in the nearest readings, which still list what the check lists", () => {
    // 50 mm off, just inside the 50.8 mm to structure; and 53 mm off, which only the thicker wall brings inside it.
    for (const [y, gap] of [[-20, 50], [-17, 53]] as const) {
      const [near] = clearanceReadings(model([recess({ depthMm: 195 })], y).head.elements, "d-s1").readings;
      expect(near).toMatchObject({ id: "w", thinWall: true });
      expect(near?.gapMm).toBeCloseTo(gap, 6);
      expect(near?.leastMm).toBeCloseTo(gap - 7.8, 6);
    }
    expect(clearanceReadings(model([recess({ depthMm: 195 })], -10).head.elements, "d-s1").readings).toEqual([]);
  });

  it("says that a duct touches thin wall that it touches, and how deep one in it goes", () => {
    // Points are kept to 0.001 mm: these meet exactly, just not, and just past.
    for (const depthMm of [190, 190 + 1 / 7, 190.4 + 3 / 70]) {
      const touching = evidence(model([recess({ depthMm })], 125 - depthMm));
      expect(touching).toMatchObject({ status: "measured", leastMm: 0 });
      expect(touching.gapMm).toBeCloseTo(0, 2);
      expect(touching.overlapMm).toBeUndefined();
    }
    // 1 mm into the 10 mm left: the check goes by 3.8 mm, and the words say so.
    const shallow = evidence(model([recess({ depthMm: 190 })], -66));
    expect(shallow).toMatchObject({ gapMm: 0, leastMm: 0, thinWall: true });
    expect(shallow.overlapMm).toBeCloseTo(1, 6);
    expect(shallow.note).toMatch(/^The solids overlap by 1 mm\..* goes by 3\.8 mm\.$/);
    const inside = evidence(model([recess()], -20));
    expect(inside).toMatchObject({ gapMm: 0, leastMm: 0 });
    expect(inside.overlapMm).toBeCloseTo(45, 6);
    expect(inside.note).toBe("The solids overlap by 45 mm.");
  });

  it("keeps the round section's own range beside it", () => {
    const round = evidence(model([recess({ depthMm: 195 })], 30, 1250, { shape: "round", diameter: 50 }));
    expect(round.first.read).toBe("sampled");
    expect(round.note).toContain("the real gap can be a little less");
    // The real gap is 100 mm; the corners stand up to 0.9 mm inside the curve.
    expect(round.gapMm!).toBeGreaterThanOrEqual(100 - 1e-6);
    expect(round.gapMm!).toBeLessThan(101);
    expect(round.leastMm!).toBeLessThanOrEqual(92.2 + 1e-6);
  });

  it("is only a least where the wall has more recesses than the check can follow", () => {
    const cuts = Array.from({ length: 64 }, (_, i) => recess({ id: `r${i}`, face: i % 2 ? "left" : "right", fromMm: 100 + i * 60, toMm: 160 + i * 97, bottomMm: 40 + ((i * 37) % 61) * 40, topMm: 120 + ((i * 37) % 61) * 40, depthMm: 20 + i }));
    const e = evidence(model(cuts, 200));
    expect(e).toMatchObject({ status: "broad_phase_only", gapMm: 75 });
    expect(e.leastMm).toBeUndefined();
    expect(e.note).toContain("the real gap is at least 75 mm");
  });

  it("is right beside a seam, where recesses in opposite faces meet", () => {
    // Left recess below 1250, right one above, both half through: the wall steps at the seam.
    const cuts = [recess({ id: "a", topMm: 1250 }), recess({ id: "b", face: "right", bottomMm: 1250 })];
    // Under the seam the wall is y -100..0; the duct's near side is at y = 40, its top at the seam.
    const e = evidence(model(cuts, 65, 1225));
    // The upper half stands at y 0..100, right over the duct, so it touches.
    expect(e.gapMm).toBeCloseTo(0, 6);
    const lower = evidence(model(cuts, 65, 1205));
    expect(lower.gapMm).toBeCloseTo(20, 6);
    expect(lower.leastMm).toBeCloseTo(13.5, 6);
  });
});

describe("a soft clash beside thin wall at a recess", () => {
  const found = (y: number, size: RunSize = SQUARE) => {
    const engine = new LintEngine();
    // 5 mm of wall is left, its near side at y = -95.
    engine.build(model([recess({ depthMm: 195 })], y, 1250, size).head);
    return engine.check({ config: DEFAULT_LINT_CONFIG, ids: ["d-s1"] }).filter((f) => f.rule.startsWith("clash")).map((f) => [f.rule, f.message, f.fix?.hint]);
  };
  const why = "; the check takes the wall at a recess as a little thicker than it is)";

  it.each([
    // The check itself reads an overlap of 4.8 mm here, so it asks for 55.6 mm more room.
    ["3 mm off", -67, `is 0.118" from wall Wall (clearance 0'-2"${why}`, `0'-2 1/4"`],
    ["touching it", -70, `touches wall Wall (clearance 0'-2"${why}`, `0'-2 5/16"`],
    ["2 mm into it", -72, `overlaps wall Wall by 0.079" (clearance 0'-2"${why}`, `0'-2 7/16"`],
    ["53 mm off, which only the check's wall makes too close", -17, `may be too close to wall Wall: 1.78" to 2.087" (clearance 0'-2"${why}`, `0'-0 1/4"`],
  ])("gives the real figure for a duct %s", (_where, y, words, room) => {
    const [only, ...more] = found(y);
    expect(more).toEqual([]);
    expect(only?.[0]).toBe("clash-soft");
    expect(only?.[1]).toContain(words);
    expect(only?.[2]).toContain(room);
  });

  it("is worded as ever where the check's wall is the real one", () => {
    const engine = new LintEngine();
    engine.build(model([recess()], 35).head);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG, ids: ["d-s1"] }).filter((f) => f.rule === "clash-soft").map((f) => f.message)).toEqual([expect.stringMatching(/is 0\.394" from wall Wall \(clearance 0'-2"\)$/)]);
  });
});

it("reads just the wall that is left", () => {
  let seed = 11;
  const rnd = (a: number, b: number) => { seed = (seed * 16807) % 2147483647; return a + (seed / 2147483647) * (b - a); };
  const holds = (c: Convex, p: { x: number; y: number; z: number }): boolean => c.normals.every((n) => {
    const at = (q: { x: number; y: number; z: number }) => q.x * n.x + q.y * n.y + q.z * n.z;
    const all = c.points.map(at);
    return at(p) >= Math.min(...all) - 1e-6 && at(p) <= Math.max(...all) + 1e-6;
  });
  let solid = 0, open = 0;
  for (let k = 0; k < 40; k++) {
    const cuts = Array.from({ length: 1 + (k % 7) }, (_, i) => {
      const fromMm = rnd(-300, 7000), bottomMm = rnd(-300, 2600);
      return recess({ id: `r${i}`, face: rnd(0, 1) < 0.6 ? "left" : "right", fromMm, toMm: fromMm + rnd(20, 2500), bottomMm, topMm: bottomMm + rnd(20, 1800), depthMm: rnd(5, 194) });
    });
    const slope = k % 3 === 0 ? { bodyProfile: [{ atMm: 0, baseMm: rnd(-300, 200), topMm: 2600 }, { atMm: 3500, baseMm: 0, topMm: 3400 }, { atMm: 8000, baseMm: rnd(-200, 300), topMm: 2900 }] } : {};
    const { elements } = model(cuts, 5000, 1250, SQUARE, slope as Partial<Wall>).head;
    const wall = elements.w as Wall;
    const { cuts: _cuts, ...uncut } = wall;
    const shape = elementShape(elements, wall, () => 0);
    const pieces = (shape?.asItIs ?? shape?.pieces)?.() ?? [];
    const whole = elementShape(elements, uncut, () => 0)?.pieces() ?? [];
    const { recesses } = wallCutsOf(elements, wall);
    for (let i = 0; i < 300; i++) {
      const p = { x: rnd(0, 8000), y: rnd(-100, 100), z: rnd(-300, 3400) };
      if (!whole.some((c) => holds(c, p))) continue;
      const past = (r: (typeof recesses)[number]) => Math.min(p.x - r.a, r.b - p.x, p.z - r.footMm - r.lo, r.footMm + r.hi - p.z, r.side * p.y - 100 + r.depthMm);
      const depth = Math.max(...recesses.map(past));
      // Slivers under 0.1 mm are left out, so a point that near an edge says nothing.
      if (Math.abs(depth) < 0.2) continue;
      const got = pieces.some((c) => holds(c, p));
      if (depth > 0) open++; else solid++;
      expect(got).toBe(depth < 0);
    }
  }
  expect(solid).toBeGreaterThan(3000);
  expect(open).toBeGreaterThan(500);
});
