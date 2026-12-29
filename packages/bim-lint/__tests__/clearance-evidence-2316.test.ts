/** @jest-environment node */
// checks.clearanceEvidence (#2316): the numbers behind one pair's clearance, read the way clash-soft reads it.
import { commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState, type RunSize } from "@permitzip/bim-kernel";
import { clearanceEvidence, clearanceReadings, elementShape, measurePair } from "../src";
import { measureSlabPair } from "../src/geometry/slab-overlap";
import { FT, IN, Model, RETURN, SUPPLY, rulesFired } from "./fixtures";

const ROUND: RunSize = { shape: "round", diameter: 24 * IN };
const RECT: RunSize = { shape: "rect", width: 24 * IN, height: 24 * IN };
const R = 12 * IN;
const FACET = R * (1 - Math.cos(Math.PI / 12));

function diagonalPair(size: RunSize, gapMm: number): Model {
  const m = new Model();
  const centres = size.shape === "rect" ? gapMm + 2 * R * Math.SQRT2 : gapMm + 2 * R;
  const step = centres / Math.SQRT2 / FT;
  m.duct("sa", SUPPLY, [[0, 10], [40, 10]], 9, size);
  m.duct("ra", RETURN, [[0, 10 + step], [40, 10 + step]], 9 - step, size);
  return m;
}

describe("clearanceEvidence", () => {
  it("shows why a round pair the corners clear is still reported: the least gap is inside the clearance", () => {
    const m = diagonalPair(ROUND, 15);
    expect(rulesFired(m.head, []).get("clash-soft")).toHaveLength(1);
    const e = clearanceEvidence(m.head.elements, "sa-s1", "ra-s1");
    expect(e).toMatchObject({ status: "measured", clearanceMm: 25.4, first: { read: "sampled", role: "service" }, second: { read: "sampled" } });
    expect(e.first.facetMm).toBeCloseTo(FACET, 1);
    expect(e.gapMm!).toBeGreaterThan(25.4);
    expect(e.leastMm!).toBeLessThan(25.4);
    expect(e.leastMm!).toBeLessThanOrEqual(e.gapMm!);
    expect(e.note).toMatch(/between the least and the measured gap/);
  });

  it("shows why a round pair passes: even the least gap clears", () => {
    const m = diagonalPair(ROUND, 30);
    expect(rulesFired(m.head, []).get("clash-soft") ?? []).toEqual([]);
    const e = clearanceEvidence(m.head.elements, "sa-s1", "ra-s1");
    expect(e.status).toBe("measured");
    expect(e.leastMm!).toBeGreaterThanOrEqual(25.4);
  });

  it("reads rectangular sections as exact, the least equal to the gap", () => {
    const e = clearanceEvidence(diagonalPair(RECT, 20).head.elements, "sa-s1", "ra-s1");
    expect(e).toMatchObject({ status: "measured", first: { read: "exact" }, second: { read: "exact" } });
    expect(e.first.facetMm).toBeUndefined();
    expect(e.gapMm).toBeCloseTo(20, 1);
    expect(e.leastMm).toBe(e.gapMm);
  });

  it("gives the overlap depth where the solids overlap", () => {
    const m = new Model();
    m.duct("sa", SUPPLY, [[0, 10], [40, 10]], 9, RECT);
    m.duct("ra", RETURN, [[20, 0], [20, 20]], 9, RECT);
    const e = clearanceEvidence(m.head.elements, "sa-s1", "ra-s1");
    expect(e).toMatchObject({ status: "measured", gapMm: 0, leastMm: 0 });
    expect(e.overlapMm!).toBeGreaterThan(0);
  });

  it("holds the pair to a different clearance when asked", () => {
    const e = clearanceEvidence(diagonalPair(RECT, 20).head.elements, "sa-s1", "ra-s1", { softClearanceMm: 10 });
    expect(e.clearanceMm).toBe(10);
  });

  it("says when a pair is not measured: the same element, an element with no body, or pieces joined end to end", () => {
    const m = new Model();
    m.duct("sa", SUPPLY, [[0, 10], [20, 10], [20, 30]], 9, RECT);
    const ids = Object.keys(m.head.elements).filter((id) => id.startsWith("sa-"));
    expect(clearanceEvidence(m.head.elements, "sa-s1", "sa-s1")).toMatchObject({ status: "unsupported", clearanceMm: null });
    expect(clearanceEvidence(m.head.elements, "sa-s1", "lvl-1")).toMatchObject({ status: "unsupported", second: { read: "none" } });
    const fitting = ids.find((id) => m.head.elements[id]?.kind === "run_fitting");
    if (fitting) expect(clearanceEvidence(m.head.elements, "sa-s1", fitting)).toMatchObject({ status: "unsupported", note: expect.stringMatching(/joined end to end/) });
  });

  it("measures a duct under a sloped floor on the floor's own plane, held to the structure clearance", () => {
    // The issue's first slice asked for a sloped slab to be reported as not checked. Main already measures a sloped
    // floor exactly (its one plane, its thickness plumb, #1221), so the read says measured and exact.
    const m = new Model();
    const outline = [{ x: 0, y: 0 }, { x: 12_000, y: 0 }, { x: 12_000, y: 6_000 }, { x: 0, y: 6_000 }];
    withUpgradePolicy(() => true, () => m.ok({ type: "create_element", elementId: "ramp", levelId: "lvl-1", kind: "slab", size: { thicknessMm: 200 }, baseOffsetMm: 3_000, placement: { kind: "area", outline, slope: { directionDeg: 0, rise: 0.05 } } } as unknown as Command));
    const half = 12 * IN;
    const edgeX = 3_048 - half;
    const undersideAtEdge = 2_800 + 0.05 * edgeX;
    m.duct("sa", SUPPLY, [[10, 2], [10, 18]], (undersideAtEdge - 40 - half) / FT, RECT);
    const e = clearanceEvidence(m.head.elements, "sa-s1", "ramp");
    expect(e).toMatchObject({ status: "measured", clearanceMm: 50.8, first: { read: "exact", role: "service" }, second: { read: "exact", role: "structure" } });
    expect(e.gapMm!).toBeCloseTo(40, 0);
    expect(e.leastMm).toBe(e.gapMm);
  });

  it("keeps the gap at full precision, so a pair the check reports a hair inside the clearance does not read as passing", () => {
    const m = new Model();
    const gap = 25.399;
    m.duct("sa", SUPPLY, [[0, 10], [40, 10]], 9, RECT);
    m.duct("ra", RETURN, [[0, 10 + (24 * IN + gap) / FT], [40, 10 + (24 * IN + gap) / FT]], 9, RECT);
    expect(rulesFired(m.head, []).get("clash-soft")).toHaveLength(1);
    const e = clearanceEvidence(m.head.elements, "sa-s1", "ra-s1");
    expect(e).toMatchObject({ status: "measured", clearanceMm: 25.4 });
    expect(e.leastMm!).toBeLessThan(25.4);
    expect(e.leastMm!).toBeCloseTo(gap, 6);
    expect(e.gapMm).toBe(e.leastMm);
  });
});

describe("clearanceEvidence on a slab and on stand-ins, as the clash check measures them", () => {
  type Pt = { x: number; y: number };
  const NOTCH: Pt[] = [[0, 0], [3000, 0], [3000, 1000], [1000, 1000], [1000, 3000], [0, 3000]].map(([x, y]) => ({ x: x!, y: y! }));
  const apply = (model: ModelState, command: unknown): ModelState => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.model;
  };
  /** A 25 mm round duct crossing the internal seam of an L-shaped slab (as slab-clash-shape.test.ts). */
  function seam(values?: Record<string, unknown>): ModelState {
    const empty: ModelState = { modelId: "evidence-seam", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    let model = apply(empty, { type: "create_level", levelId: "level", name: "Datum", elevationMm: 0 });
    model = apply(model, { type: "create_element", kind: "slab", elementId: "slab", levelId: "level", placement: { kind: "area", outline: NOTCH }, size: { thicknessMm: 200 } });
    const base = { version: 0, authoredRev: {} };
    const slab = { ...model.elements.slab, ...(values ? { values } : {}) } as BimElement;
    const elements = {
      ...model.elements, slab,
      system: { ...base, id: "system", kind: "mep_system", systemKind: "supply_air", domain: "duct", name: "Air" },
      duct: { ...base, id: "duct", kind: "run_segment", levelId: "level", systemId: "system", domain: "duct", start: { x: 350, y: 1000, z: -100 }, end: { x: 650, y: 1000, z: -100 }, size: { shape: "round", diameter: 25 }, links: {}, branches: [], flow: 0 },
    } as unknown as ModelState["elements"];
    return { ...model, elements };
  }

  it("measures a duct across a slab's internal seam on the continuous slab, either way round", () => {
    const model = seam();
    const slab = model.elements.slab as BimElement & { kind: "slab" };
    const slabShape = elementShape(model.elements, slab, () => 0)!, ductShape = elementShape(model.elements, model.elements.duct!, () => 0)!;
    const whole = measureSlabPair(ductShape.pieces(), slabShape.pieces(), slab, slabShape.box, Infinity);
    const raw = measurePair(ductShape.pieces(), slabShape.pieces(), Infinity);
    if (whole.kind !== "overlap" || raw.kind !== "overlap") throw new Error("Expected the duct to overlap the slab");
    // The pieces alone read the seam as shallower: the evidence must not.
    expect(raw.depthMm).toBeLessThan(whole.depthMm - 5);
    for (const [a, b] of [["duct", "slab"], ["slab", "duct"]] as const) {
      const e = clearanceEvidence(model.elements, a, b);
      expect(e.status).toBe("measured");
      expect(e.overlapMm!).toBeCloseTo(whole.depthMm, 6);
      expect(clearanceReadings(model.elements, a).readings).toMatchObject([{ id: b, gapMm: 0, clearanceMm: e.clearanceMm }]);
    }
  });

  it("leaves an analytical stand-in out, as the clash check does, on either side", () => {
    const model = seam({ "analytical.stand_in": true });
    for (const [a, b] of [["duct", "slab"], ["slab", "duct"]] as const) {
      expect(clearanceEvidence(model.elements, a, b)).toMatchObject({ status: "unsupported", clearanceMm: null, note: expect.stringMatching(/stand-in/) });
      expect(clearanceReadings(model.elements, a)).toEqual({ readings: [], unread: [] });
    }
  });
});
