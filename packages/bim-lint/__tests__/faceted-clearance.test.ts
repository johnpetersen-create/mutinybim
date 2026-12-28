/** @jest-environment node */
// Round and oval sections are measured as 12-sided rings whose corners sit on the curve, so the
// flats fall short of the real surface by up to r(1 - cos 15°). A measured gap is then only the
// most the real gap can be. Near the clearance the check must say so rather than pass the pair.
import { withUpgradePolicy, type RunSize } from "@permitzip/bim-kernel";
import { clearanceGap, clearanceReadings, elementShape, linkedStraightSolid, prismConvex } from "../src";
import { FT, IN, Model, RETURN, SUPPLY, rulesFired } from "./fixtures";

const ROUND: RunSize = { shape: "round", diameter: 24 * IN };
const RECT: RunSize = { shape: "rect", width: 24 * IN, height: 24 * IN };
const R = 12 * IN;
const FACET = R * (1 - Math.cos(Math.PI / 12));

/** Two parallel ducts, the second offset down and sideways at 45 degrees so their real faces are `gapMm` apart. */
function diagonalPair(size: RunSize, gapMm: number): Model {
  const m = new Model();
  const centres = size.shape === "rect" ? gapMm + 2 * R * Math.SQRT2 : gapMm + 2 * R;
  const step = centres / Math.SQRT2 / FT;
  m.duct("sa", SUPPLY, [[0, 10], [40, 10]], 9, size);
  m.duct("ra", RETURN, [[0, 10 + step], [40, 10 + step]], 9 - step, size);
  return m;
}

/** Two parallel ducts side by side in plan, at one height: the nearest real points are ring corners. */
function sidePair(gapMm: number): Model {
  const m = new Model();
  const step = (gapMm + 2 * R) / FT;
  m.duct("sa", SUPPLY, [[0, 10], [40, 10]], 9, ROUND);
  m.duct("ra", RETURN, [[0, 10 + step], [40, 10 + step]], 9, ROUND);
  return m;
}

const soft = (m: Model) => rulesFired(m.head, []).get("clash-soft") ?? [];

describe("clearance between round sections measured as 12-sided rings", () => {
  it("reports a pair the rings show clear but whose real faces are inside the clearance, as a range", () => {
    // Real gap 15 mm, inside the 1 in. (25.4 mm) clearance. The rings measure 15 + 2 x 10.4 = 35.8 mm.
    const m = diagonalPair(ROUND, 15);
    const hits = soft(m);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/may be too close to (Supply|Return) Air 1 .*: 0\.59\d?" to 1\.40\d?" \(clearance 0'-1"; round sections measured as 12-sided\)/);
    expect(rulesFired(m.head, []).get("clash-hard") ?? []).toEqual([]);
  });

  it("passes a pair when even the least possible real gap clears the clearance", () => {
    // Real gap 30 mm. The rings measure about 50.8 mm, and the least it can be is the real 30 mm.
    expect(50.8 - 2 * FACET).toBeGreaterThan(25.4);
    expect(soft(diagonalPair(ROUND, 30))).toEqual([]);
    // 26 mm is past the clearance but within both facets of it: read again on what surely holds the ducts, it passes.
    expect(26 - 2 * FACET).toBeLessThan(25.4);
    expect(soft(diagonalPair(ROUND, 26))).toEqual([]);
  });

  it("reads a pair exactly where the corners are the nearest real points, at the clearance boundary", () => {
    // Stored run points are whole micrometres, so test just past the boundary.
    expect(soft(sidePair(25.45))).toEqual([]);
    const inside = soft(sidePair(25));
    expect(inside).toHaveLength(1);
    expect(inside[0]).toMatch(/is 0\.98\d?" from/);
    expect(inside[0]).not.toMatch(/may be too close/);
  });

  it("keeps rectangular sections exact: a 30 mm gap passes and a 20 mm gap is reported as measured", () => {
    expect(soft(diagonalPair(RECT, 30))).toEqual([]);
    const hits = soft(diagonalPair(RECT, 20));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/is 0\.787" from (Supply|Return) Air 1/);
    expect(hits[0]).not.toMatch(/may be too close/);
  });

  it("reports an oval run the rings show clear, as a range", () => {
    const m = new Model();
    const oval: RunSize = { shape: "oval", width: 30 * IN, height: 14 * IN };
    // The flat oval's straight top is 7 in. above its axis. The ring's top is an ellipse corner,
    // and its flats beside it fall short of the straight top.
    m.duct("sa", SUPPLY, [[0, 10], [40, 10]], 9, oval);
    // A rectangular duct above, its underside 20 mm over the oval's top, 10 in. to one side of the axis.
    const sideFt = 10 * IN / FT;
    m.duct("ra", RETURN, [[0, 10 + sideFt], [40, 10 + sideFt]], 9 + (7 * IN + 20 + 6 * IN) / FT, { shape: "rect", width: 4 * IN, height: 12 * IN });
    const hits = soft(m);
    expect(hits).toHaveLength(1);
    // Real gap 20 mm, at the end of the straight top. The ellipse ring there is about 27 mm lower.
    const range = /may be too close to .*: ([\d.]+)" to ([\d.]+)"/.exec(hits[0] ?? "");
    expect(range).not.toBeNull();
    expect(Number(range![1]) * IN).toBeLessThanOrEqual(20 + 0.5);
    expect(Number(range![2]) * IN).toBeGreaterThan(25.4);
  });
});

describe("the shared clearance reading (clearanceGap)", () => {
  const shapeOf = (m: Model, id: string) => elementShape(m.head.elements, m.head.elements[id]!, () => 0)!.pieces();
  /** A 1 in. EMT conduit (1.163 in. outside), along X at 2700 mm, as `routes.suggestConduit` measures it. */
  function conduit(): Model {
    const m = new Model();
    m.ok({
      type: "route_run", idPrefix: "c", levelId: "lvl-1", domain: "conduit",
      size: { shape: "conduit", tradeSizeMm: 25.4, conduitType: "emt" }, system: { id: "pw", kind: "power", name: "Power" },
      elevationMm: 2700, points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }],
    } as never);
    return m;
  }
  const box = (y0: number, z0: number) => [prismConvex([{ x: 2800, y: y0 }, { x: 3200, y: y0 }, { x: 3200, y: 500 }, { x: 2800, y: 500 }], z0, 3600)];
  const radius = 1.163 * IN / 2;

  it("keeps a linked pipe's curved surface in the clearance when both rings appear clear", () => {
    // The nearest points lie halfway between consecutive corners on both 12-sided rings.
    const run = (offset: number) => {
      const p = linkedStraightSolid({ from: [0, offset, offset], to: [4000, offset, offset], shape: "round", widthMm: 2 * R, heightMm: 2 * R });
      if (!p) throw new Error("missing straight pipe");
      return p;
    };
    const reading = clearanceGap([run(0)], [run((2 * R + 15) / Math.SQRT2)], IN);
    if (reading.kind !== "gap") throw new Error("the linked pipes have a 15 mm gap");
    expect(reading.gapMm).toBeGreaterThan(IN);
    expect(reading.leastMm).toBeLessThanOrEqual(15 + 1e-6);
  });

  it("keeps a linked column 99.79 mm from a round conduit inside a 100 mm clearance", () => {
    const pieces = shapeOf(conduit(), "c-s1");
    // The column's nearest edge is (y 110, z 2732): hypot(110, 32) - 14.77 = 99.79 mm from the conduit's outside.
    const real = Math.hypot(110, 32) - radius;
    expect(real).toBeCloseTo(99.79, 2);
    const g = clearanceGap(pieces, box(110, 2732), 100);
    expect(g.kind).toBe("gap");
    if (g.kind !== "gap") return;
    expect(g.gapMm).toBeGreaterThan(100);
    expect(g.leastMm).toBeLessThanOrEqual(real + 1e-3);
    expect(g.leastMm).toBeLessThan(100);
  });

  it("brackets the real gap all round a round conduit, and is exact face on", () => {
    const pieces = shapeOf(conduit(), "c-s1");
    // A 2 mm block about 100 mm past the conduit's outside, at each angle round its axis.
    for (let deg = 0; deg < 360; deg += 3) {
      const a = (deg * Math.PI) / 180, d = radius + 101;
      const cy = Math.cos(a) * d, cz = Math.sin(a) * d;
      const block = [prismConvex([{ x: 2800, y: cy - 1 }, { x: 3200, y: cy - 1 }, { x: 3200, y: cy + 1 }, { x: 2800, y: cy + 1 }], 2700 + cz - 1, 2700 + cz + 1)];
      // The block's nearest point to the axis, in the section plane.
      const ny = Math.max(Math.abs(cy) - 1, 0), nz = Math.max(Math.abs(cz) - 1, 0);
      const real = Math.hypot(ny, nz) - radius;
      const g = clearanceGap(pieces, block, 100);
      if (g.kind !== "gap") throw new Error(`overlap at ${deg}`);
      // The catalogue outside diameter is stored to a tenth of a micrometre, so allow a micrometre either way.
      expect(g.leastMm).toBeLessThanOrEqual(real + 1e-3);
      expect(g.gapMm).toBeGreaterThanOrEqual(real - 1e-3);
      expect(g.gapMm - g.leastMm).toBeLessThanOrEqual(radius * (1 - Math.cos(Math.PI / 12)) + 1e-6);
    }
    // Straight below: the block's face is tangent to the polygon that holds the conduit, so the range closes.
    const below = clearanceGap(pieces, [prismConvex([{ x: 2800, y: -300 }, { x: 3200, y: -300 }, { x: 3200, y: 300 }, { x: 2800, y: 300 }], 2000, 2700 - radius - 100)], 100);
    expect(below).toMatchObject({ kind: "gap" });
    if (below.kind === "gap") {
      expect(below.gapMm).toBeCloseTo(100, 3);
      expect(below.leastMm).toBeCloseTo(100, 3);
    }
  });
});

describe("clearanceReadings: what a sheet prints for one element", () => {
  it("prints zero gap for overlapping round ducts even when the sampled flats are apart", () => {
    // 609.6 mm across the two radii, 594.6 mm between axes. At 45 degrees
    // the flats still have 2 × FACET − 15 ≈ 5.77 mm between them.
    const m = diagonalPair(ROUND, -15);
    expect(rulesFired(m.head, []).get("clash-hard")).toHaveLength(1);
    for (const id of ["ra-s1", "sa-s1"]) {
      expect(clearanceReadings(m.head.elements, id).readings).toMatchObject([{ gapMm: 0, leastMm: 0 }]);
    }
  });

  it("keeps touching barrels distinct from a penetrating pair for route checks", () => {
    const gap = (mm: number) => {
      const { elements } = sidePair(mm).head;
      const pieces = (id: string) => elementShape(elements, elements[id]!, () => 0)!.pieces();
      return clearanceGap(pieces("ra-s1"), pieces("sa-s1"), 25.4);
    };
    expect(gap(0)).toMatchObject({ kind: "gap", gapMm: 0, leastMm: 0 });
    expect(gap(-1)).toEqual({ kind: "overlap" });
  });

  it("gives the same range as the check, the least first, and nothing past the clearance", () => {
    const m = diagonalPair(ROUND, 15);
    const { readings, unread } = clearanceReadings(m.head.elements, "ra-s1");
    expect(unread).toEqual([]);
    expect(readings).toHaveLength(1);
    expect(readings[0]).toMatchObject({ id: "sa-s1", clearanceMm: 25.4 });
    expect(readings[0]!.leastMm).toBeCloseTo(15, 2);
    expect(readings[0]!.gapMm).toBeGreaterThan(25.4);
    expect(clearanceReadings(diagonalPair(ROUND, 30).head.elements, "ra-s1").readings).toEqual([]);
  });

  it("is empty, not an error, for an id that isn't in the model, and says how far a plain gap is", () => {
    expect(clearanceReadings(diagonalPair(ROUND, 15).head.elements, "no-such-run")).toEqual({ readings: [], unread: [] });
    const [rect] = clearanceReadings(diagonalPair(RECT, 20).head.elements, "ra-s1").readings;
    expect(rect!.gapMm).toBeCloseTo(20, 2);
    expect(rect!.leastMm).toBe(rect!.gapMm);
  });

  it("holds each pair to its own clearance as given", () => {
    const m = diagonalPair(ROUND, 15);
    expect(clearanceReadings(m.head.elements, "ra-s1", { softClearanceMm: 10 }).readings).toEqual([]);
    expect(clearanceReadings(m.head.elements, "ra-s1", { softClearanceMm: 50 }).readings[0]).toMatchObject({ clearanceMm: 50 });
  });
});

describe("clearance schedule and clash pairs", () => {
  it("excludes legs sharing a fitting, and their own fitting", () => {
    const m = new Model();
    m.duct("loop", SUPPLY, [[0, 10], [20, 10], [20, 30]], 9, RECT);
    expect(m.head.elements["loop-s2"]?.kind).toBe("run_segment");
    expect(clearanceReadings(m.head.elements, "loop-s1")).toEqual({ readings: [], unread: [] });
  });

  it("does not compare a replacement with a run removed in that phase", () => {
    const m = sidePair(5);
    expect(clearanceReadings(m.head.elements, "ra-s1").readings).toHaveLength(1);
    m.ok({ type: "set_element_phases", ids: ["sa-s1"], phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    expect(clearanceReadings(m.head.elements, "ra-s1")).toEqual({ readings: [], unread: [] });
  });

  it("does not report a missing part type or a nearby unknown elevation as clear", () => {
    const m = new Model();
    m.duct("sa", SUPPLY, [[0, 0], [20, 0]], 9, ROUND);
    m.placeDiffuser("outlet", { x: 1000, y: 0 });
    const el = m.head.elements.outlet;
    if (el?.kind !== "part") throw new Error("Missing outlet");
    const elements = { ...m.head.elements };
    delete elements[el.typeId];
    expect(clearanceReadings(elements, "sa-s1").unread).toEqual(["outlet"]);
    withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "post", kind: "column", levelId: "lvl-1", placement: { kind: "point", position: { x: 1000, y: 0 } }, size: { widthMm: 300, depthMm: 300, heightMm: 3000 } }));
    const post = m.head.elements.post;
    if (post?.kind !== "column" || !post.partition) throw new Error("Missing post");
    const lost = { ...post, partition: { ...post.partition, level: "gone" } };
    expect(clearanceReadings({ ...elements, post: lost }, "sa-s1").unread).toEqual(["outlet", "post"]);
  });
});

it("reads the projected 10-inch collar as part of the 12-inch host's branch", () => {
  const m = new Model();
  const duct = { type: "route_run", domain: "duct", levelId: "lvl-1", elevationMm: 3150, system: SUPPLY } as const;
  withUpgradePolicy(() => true, () => {
    m.ok({ ...duct, idPrefix: "main", size: { shape: "round", diameter: 12 * IN }, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] });
    m.ok({ ...duct, idPrefix: "branch", from: { kind: "run_branch", segmentId: "main-s1" },
      size: { shape: "round", diameter: 10 * IN }, points: [{ x: 2000, y: 0 }, { x: 2000, y: 1500 }] });
  });
  const tap = m.head.elements["branch-f1"];
  if (tap?.kind !== "run_fitting") throw new Error("Missing collar");
  const collar = { ...tap, family: "duct.tap.straight" };
  const shape = elementShape({ ...m.head.elements, [tap.id]: collar }, collar, () => 0);
  if (!shape) throw new Error("Missing collar body");
  expect(shape.box.min.y).toBeLessThanOrEqual(Math.sqrt(6 ** 2 - 5 ** 2) * IN + 1e-5);
  expect(shape.pieces()[0]?.facetMm).toBeGreaterThan(6.06);
});
