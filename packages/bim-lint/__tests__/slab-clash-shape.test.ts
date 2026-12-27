/**
 * @jest-environment node
 *
 * A slab's clash body is its drawn footprint on its own level: a cut-out
 * corner and an opening are open air, the concrete round them still
 * clashes, and the slab hangs below the level it was drawn on (by id; the
 * level its partition names only when it carries no level of its own).
 */
import { commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, elementShape, LintEngine, measurePair, prismConvex } from "../src";
import { measureSlabPair } from "../src/geometry/slab-overlap";
import { IndexState } from "../src/index-state";

type Pt = { x: number; y: number };
const points = (coords: ReadonlyArray<readonly [number, number]>): Pt[] => coords.map(([x, y]) => ({ x, y }));
const OUTER = points([[0, 0], [3000, 0], [3000, 3000], [0, 3000]]);
const NOTCH = points([[0, 0], [3000, 0], [3000, 1000], [1000, 1000], [1000, 3000], [0, 3000]]);
const HOLE = points([[1000, 1000], [2500, 1000], [2500, 2500], [1000, 2500]]);
const PARTITION = { level: "Datum", zone: "sample", discipline: "mechanical" } as const;
const EVERYWHERE = { min: { x: -1e7, y: -1e7, z: -1e7 }, max: { x: 1e7, y: 1e7, z: 1e7 } };

function apply(model: ModelState, command: unknown): ModelState {
  const result = withUpgradePolicy(
    () => true,
    () => executeCommand(model, commandSchema.parse(command)),
  );
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.model;
}

const EMPTY: ModelState = { modelId: "example", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

interface Case {
  readonly outline: Pt[];
  readonly holes?: Pt[][];
  /** The duct's y in plan. By default it runs x 1600..1900, 100 mm square and 100 mm under the level. */
  readonly y: number;
  readonly roundDuct?: { readonly startX: number; readonly endX: number; readonly z?: number };
  readonly ductZ?: number;
  readonly ductEndZ?: number;
  readonly elevation?: number;
  /** Give the slab a partition that names its level, as older records carry. */
  readonly legacy?: boolean;
  /** Take the slab's level id away, so only the partition's level name places it. */
  readonly nameOnly?: boolean;
}

function build(c: Case): ModelState {
  let model = apply(EMPTY, { type: "create_level", levelId: "level", name: "Datum", elevationMm: c.elevation ?? 0 });
  model = apply(model, { type: "create_element", kind: "slab", elementId: "slab", levelId: "level", placement: { kind: "area", outline: c.outline, ...(c.holes ? { holes: c.holes } : {}) }, size: { thicknessMm: 200 } });
  const base = { version: 0, authoredRev: {} };
  // As drawn, the slab knows its level by id. A partition (which names the level) is only on records a class recognises, and on older ones.
  const { partition: _unnamed, ...drawn } = model.elements.slab as BimElement & { placement?: unknown; partition?: unknown };
  let slab = drawn as BimElement & { placement?: unknown };
  if (c.legacy || c.nameOnly) slab = { ...slab, partition: { ...PARTITION, discipline: "structure" } } as typeof slab;
  if (c.nameOnly) {
    const { placement: _dropped, ...flat } = slab;
    slab = flat as typeof slab;
  }
  const ductZ = c.ductZ ?? c.roundDuct?.z ?? -100;
  const elements = {
    ...model.elements,
    slab,
    system: { ...base, id: "system", kind: "mep_system", systemKind: "supply_air", domain: "duct", name: "Air" },
    duct: { ...base, id: "duct", kind: "run_segment", levelId: "level", systemId: "system", domain: "duct", partition: PARTITION, start: { x: c.roundDuct?.startX ?? 1600, y: c.y, z: ductZ }, end: { x: c.roundDuct?.endX ?? 1900, y: c.y, z: c.ductEndZ ?? ductZ }, size: c.roundDuct ? { shape: "round", diameter: 25 } : { shape: "rect", width: 100, height: 100 }, links: {}, branches: [], flow: 0 },
  } as unknown as ModelState["elements"];
  return { ...model, elements };
}

function slabDuctClashes(model: ModelState, config = DEFAULT_LINT_CONFIG): string[] {
  const lint = new LintEngine();
  lint.build(model);
  return lint
    .check({ config: { ...config, ruleset: "coordination" }, includeAccepted: true })
    .filter((f) => f.rule.startsWith("clash-") && f.elementIds.includes("slab") && f.elementIds.includes("duct"))
    .map((f) => f.rule);
}

describe("independent slab clearance controls", () => {
  it("still checks the real opening and concrete when a neighboring opening is unreadable", () => {
    const check = (y: number) => {
      const model = build({ outline: OUTER, holes: [HOLE], y });
      const slab = model.elements.slab;
      if (slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Missing slab placement");
      const placement = { ...slab.placement, holes: [null, HOLE] } as unknown as typeof slab.placement;
      return slabDuctClashes({ ...model, elements: { ...model.elements, slab: { ...slab, placement } } });
    };
    expect(check(1600)).toEqual([]);
    expect(check(500)).toContain("clash-hard");
  });

  it("cross-checks the volume of a sloped duct against raised solid and empty slab regions", () => {
    // At local x=1750 the 100 mm square duct is centered at z=-50.
    // Its section reaches 50*cos(arctan(200/300)) either side vertically,
    // wholly within the slab's [-200, 0]. The section and a neighbourhood
    // are strictly inside the material for y=500. At y=1600 this same
    // sweep stays farther from the notch/hole than the 2 in clearance.
    const reach = 50 * 300 / Math.hypot(300, 200);
    expect(-50 - reach).toBeGreaterThan(-200);
    expect(-50 + reach).toBeLessThan(0);
    const base = { elevation: 3000, ductZ: -150, ductEndZ: 50 };
    for (const shape of [{ outline: NOTCH }, { outline: OUTER, holes: [HOLE] }]) {
      expect(slabDuctClashes(build({ ...shape, ...base, y: 500 }))).toEqual(["clash-hard"]);
      expect(slabDuctClashes(build({ ...shape, ...base, y: 1600 }))).toEqual([]);
    }
    // Shift the same swept solid down. The highest point is now below
    // the slab bottom by more than clearance, even over solid plan area.
    expect(-200 - (50 - 400 + reach)).toBeGreaterThan(50.8);
    expect(slabDuctClashes(build({ outline: NOTCH, ...base, y: 500, ductZ: -550, ductEndZ: -350 }))).toEqual([]);
  });

  it("checks true axis-aligned separation and the strict tolerance boundaries", () => {
    const hard = 25;
    const clearance = 50;
    const config = { ...DEFAULT_LINT_CONFIG, tolerance_in: hard / 25.4, structure_clearance_in: clearance / 25.4 };
    const check = (depth: number) => {
      // The rectangular duct lies wholly over the slab. Its nearest face to
      // the slab is z=(50-depth)-50, so positive depth means penetration
      // and negative depth means a gap measured by the two facing planes.
      const model = build({ outline: OUTER, y: 500, ductZ: 50 - depth, elevation: 3000 });
      const { slab, duct } = model.elements;
      if (!slab || !duct) throw new Error("Missing clearance witness elements");
      const level = () => 3000;
      const a = elementShape(model.elements, duct, level);
      const b = elementShape(model.elements, slab, level);
      if (!a || !b) throw new Error("Missing clearance witness solids");
      const measured = measurePair(a.pieces(), b.pieces(), 60);
      if (depth < 0 && measured.kind === "gap") expect(measured.gapMm).toBeCloseTo(-depth, 7);
      else if (depth > 0 && measured.kind === "overlap") expect(measured.depthMm).toBeCloseTo(depth, 7);
      else throw new Error(`Unexpected closest-solid relationship ${measured.kind} at ${depth} mm`);
      return slabDuctClashes(model, config);
    };
    expect(check(hard - 0.001)).toEqual(["clash-soft"]);
    expect(check(hard)).toEqual(["clash-soft"]);
    expect(check(hard + 0.001)).toEqual(["clash-hard"]);
    expect(check(-clearance + 0.001)).toEqual(["clash-soft"]);
    expect(check(-clearance)).toEqual([]);
    expect(check(-clearance - 0.001)).toEqual([]);
  });
});

function slabZ(model: ModelState, elevation: number): [number, number] {
  const shape = elementShape(model.elements, model.elements.slab as BimElement, (name) => (name === "Datum" ? elevation : null));
  if (!shape) throw new Error("the slab has no body");
  return [shape.box.min.z, shape.box.max.z];
}

describe("slab clash body: footprint, openings and level", () => {
  it("a duct in the cut-out corner of an L-shaped slab, 550 mm clear of concrete, is no clash", () => {
    expect(slabDuctClashes(build({ outline: NOTCH, y: 1600 }))).toEqual([]);
  });

  it("a duct in an opening through the slab, 550 mm clear of concrete, is no clash", () => {
    expect(slabDuctClashes(build({ outline: OUTER, holes: [HOLE], y: 1600 }))).toEqual([]);
  });

  it("the same duct through the solid arm is a hard clash", () => {
    expect(slabDuctClashes(build({ outline: NOTCH, y: 500 }))).toEqual(["clash-hard"]);
  });

  it("the same duct through the concrete beside an opening is a hard clash", () => {
    expect(slabDuctClashes(build({ outline: OUTER, holes: [HOLE], y: 500 }))).toEqual(["clash-hard"]);
  });

  it.each([999, 1000, 1001])("a round duct through the solid arm at y = %i mm stays a hard clash", (y) => {
    expect(slabDuctClashes(build({ outline: NOTCH, y, roundDuct: { startX: 350, endX: 650 } }))).toEqual(["clash-hard"]);
  });

  it("measures the seam's overlap at the same depth as an unsplit solid", () => {
    const model = build({ outline: NOTCH, y: 1000, roundDuct: { startX: 350, endX: 650 } });
    const slab = model.elements.slab;
    const duct = model.elements.duct;
    if (slab?.kind !== "slab" || duct?.kind !== "run_segment") throw new Error("Missing test fixture");
    const slabShape = elementShape(model.elements, slab, () => 0)!;
    const ductShape = elementShape(model.elements, duct, () => 0)!;
    const measured = measureSlabPair(ductShape.pieces(), slabShape.pieces(), slab, slabShape.box, 50);
    const unsplit = measurePair(ductShape.pieces(), [prismConvex(OUTER, -200, 0)], 50);
    if (measured.kind !== "overlap" || unsplit.kind !== "overlap") throw new Error("Expected both bodies to overlap");
    expect(unsplit.depthMm).toBeGreaterThan(24);
    expect(measured.depthMm).toBeCloseTo(unsplit.depthMm, 6);
  });

  it("counts the solid part of a duct that crosses the seam beside a real cut-out corner", () => {
    expect(slabDuctClashes(build({ outline: NOTCH, y: 1000, roundDuct: { startX: 900, endX: 1100 } }))).toEqual(["clash-hard"]);
  });

  it("reports a soft clash for a duct that only enters material by half its diameter at the wall of an opening", () => {
    expect(slabDuctClashes(build({ outline: OUTER, holes: [HOLE], y: 1000, roundDuct: { startX: 1600, endX: 1900 } }))).toEqual(["clash-soft"]);
  });

  it("reports a soft clash for shallow overlap above an internal seam", () => {
    expect(slabDuctClashes(build({ outline: NOTCH, y: 1000, roundDuct: { startX: 350, endX: 650, z: 2 } }))).toEqual(["clash-soft"]);
  });

  it("a slab drawn on a level at +3,000 mm hangs from that level and clashes there", () => {
    const model = build({ outline: NOTCH, y: 500, elevation: 3000 });
    expect(slabZ(model, 3000)).toEqual([2800, 3000]);
    expect(slabDuctClashes(model)).toEqual(["clash-hard"]);
  });

  it("the raised slab that also names its level in its partition clashes the same", () => {
    const model = build({ outline: NOTCH, y: 500, elevation: 3000, legacy: true });
    expect(slabZ(model, 3000)).toEqual([2800, 3000]);
    expect(slabDuctClashes(model)).toEqual(["clash-hard"]);
  });

  it("an older slab with no level of its own is placed by the level its partition names", () => {
    const model = build({ outline: NOTCH, y: 500, elevation: 3000, nameOnly: true });
    expect(slabZ(model, 3000)).toEqual([2800, 3000]);
    expect(slabDuctClashes(model)).toEqual(["clash-hard"]);
    // In the cut-out it is still open air.
    expect(slabDuctClashes(build({ outline: NOTCH, y: 1600, elevation: 3000, nameOnly: true }))).toEqual([]);
  });

  it("a level id wins over a partition that names another level", () => {
    let model = build({ outline: NOTCH, y: 500, elevation: 3000, legacy: true });
    model = apply(model, { type: "create_level", levelId: "other", name: "Other", elevationMm: 9000 });
    const slab = { ...(model.elements.slab as BimElement), partition: { ...PARTITION, level: "Other" } } as BimElement;
    const shape = elementShape({ ...model.elements, slab }, slab, (name) => (name === "Other" ? 9000 : name === "Datum" ? 3000 : null));
    expect([shape?.box.min.z, shape?.box.max.z]).toEqual([2800, 3000]);
    expect(shape?.layer).toBeUndefined();
  });

  it("a slab whose level is unknown keeps its level name as a layer, at project zero", () => {
    const model = build({ outline: NOTCH, y: 500, nameOnly: true });
    const slab = { ...(model.elements.slab as BimElement), partition: { ...PARTITION, level: "Nowhere" } } as BimElement;
    const shape = elementShape(model.elements, slab, () => null);
    expect([shape?.box.min.z, shape?.box.max.z, shape?.layer]).toEqual([-200, 0, "Nowhere"]);
  });
});

describe("slab clash body: the pieces are the footprint", () => {
  const area = (pieces: ReturnType<NonNullable<ReturnType<typeof elementShape>>["pieces"]>): number => {
    let sum = 0;
    for (const piece of pieces) {
      // Each piece is an upright prism: its bottom ring is the first half of its points.
      const ring = piece.points.slice(0, piece.points.length / 2);
      let a = 0;
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!;
        const q = ring[(i + 1) % ring.length]!;
        a += p.x * q.y - q.x * p.y;
      }
      sum += Math.abs(a) / 2;
    }
    return sum;
  };
  const shapeOf = (c: Case) => {
    const model = build(c);
    const shape = elementShape(model.elements, model.elements.slab as BimElement, () => 0);
    if (!shape) throw new Error("the slab has no body");
    return shape;
  };
  const probe = (x: number, y: number) => prismConvex(points([[x - 5, y - 5], [x + 5, y - 5], [x + 5, y + 5], [x - 5, y + 5]]), -150, -50);

  it("a plain rectangle stays one piece with the same box", () => {
    const shape = shapeOf({ outline: OUTER, y: 0 });
    expect(shape.pieces()).toHaveLength(1);
    expect(shape.box).toEqual({ min: { x: 0, y: 0, z: -200 }, max: { x: 3000, y: 3000, z: 0 } });
  });

  it("an L is two pieces that cover the L and nothing else", () => {
    const shape = shapeOf({ outline: NOTCH, y: 0 });
    expect(shape.pieces()).toHaveLength(2);
    expect(area(shape.pieces())).toBeCloseTo(3000 * 3000 - 2000 * 2000, 3);
    expect(shape.box).toEqual({ min: { x: 0, y: 0, z: -200 }, max: { x: 3000, y: 3000, z: 0 } });
    expect(measurePair(shape.pieces(), [probe(500, 2500)], 1000).kind).toBe("overlap");
    expect(measurePair(shape.pieces(), [probe(2500, 500)], 1000).kind).toBe("overlap");
    expect(measurePair(shape.pieces(), [probe(2000, 2000)], 5000)).toEqual({ kind: "gap", gapMm: 995 });
  });

  it("the same L drawn clockwise is the same body", () => {
    const shape = shapeOf({ outline: [...NOTCH].reverse(), y: 0 });
    expect(area(shape.pieces())).toBeCloseTo(3000 * 3000 - 2000 * 2000, 3);
    expect(measurePair(shape.pieces(), [probe(2000, 2000)], 5000)).toEqual({ kind: "gap", gapMm: 995 });
  });

  it("a rectangle with an opening is four pieces round the opening", () => {
    const shape = shapeOf({ outline: OUTER, holes: [HOLE], y: 0 });
    expect(shape.pieces()).toHaveLength(4);
    expect(area(shape.pieces())).toBeCloseTo(3000 * 3000 - 1500 * 1500, 3);
    expect(measurePair(shape.pieces(), [probe(1750, 1750)], 5000)).toEqual({ kind: "gap", gapMm: 745 });
    for (const [x, y] of [[500, 1750], [2750, 1750], [1750, 500], [1750, 2750]] as const) expect(measurePair(shape.pieces(), [probe(x, y)], 1000).kind).toBe("overlap");
  });

  it("a skewed footprint with a skewed opening keeps its area", () => {
    const outline = points([[0, 0], [4000, 500], [5000, 3000], [2500, 2000], [500, 4000]]);
    const hole = points([[1500, 1000], [2500, 1200], [2000, 1800]]);
    const shape = shapeOf({ outline, holes: [hole], y: 0 });
    const ringArea = (r: Pt[]) => Math.abs(r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * p.y, 0)) / 2;
    expect(area(shape.pieces())).toBeCloseTo(ringArea(outline) - ringArea(hole), 3);
    expect(measurePair(shape.pieces(), [probe(2000, 1300)], 1000).kind).toBe("gap");
    expect(measurePair(shape.pieces(), [probe(3000, 3000)], 1000).kind).toBe("gap");
    expect(measurePair(shape.pieces(), [probe(1000, 1000)], 1000).kind).toBe("overlap");
  });

  it("the number of pieces grows with the corners, not with their square", () => {
    // A comb: every tooth a different height, so every tooth top is its own cut line.
    const teeth = 200;
    const comb: Pt[] = [{ x: 0, y: 0 }, { x: teeth * 200, y: 0 }, { x: teeth * 200, y: 500 }];
    for (let i = teeth - 1; i >= 0; i--) comb.push({ x: i * 200 + 100, y: 500 }, { x: i * 200 + 100, y: 1000 + i * 10 }, { x: i * 200, y: 1000 + i * 10 }, { x: i * 200, y: 500 });
    const slab = { id: "comb", kind: "slab", version: 0, authoredRev: {}, outline: comb, thickness: 200 } as unknown as BimElement;
    const shape = elementShape({ comb: slab } as unknown as ModelState["elements"], slab, () => 0);
    // The back of the comb and one piece per tooth; cutting every tooth at every other tooth's top would be about 20,000.
    expect(shape?.pieces()).toHaveLength(teeth + 1);
    expect(area(shape?.pieces() ?? [])).toBeCloseTo(teeth * 200 * 500 + Array.from({ length: teeth }, (_, i) => 100 * (500 + i * 10)).reduce((a, b) => a + b, 0), 3);
  });
});

describe("slab surfaces and the index follow the level the slab was drawn on", () => {
  const surfaces = (state: IndexState) =>
    state.surfaceGrid
      .query(EVERYWHERE)
      .map((slot) => state.surfaceAt(slot))
      .filter((s): s is NonNullable<typeof s> => s !== undefined)
      .map((s) => ({ key: s.key, bottom: s.bottom, top: s.top }));

  it("a slab drawn on a raised level is a floor at that level", () => {
    const model = build({ outline: NOTCH, y: 500, elevation: 3000 });
    const state = new IndexState(model.elements);
    state.buildAll();
    expect(surfaces(state)).toEqual([{ key: "slab", bottom: 2800, top: 3000 }]);
  });

  it("moving the level moves the slab's body and floor with it", () => {
    const before = build({ outline: NOTCH, y: 500 });
    const state = new IndexState(before.elements);
    state.buildAll();
    expect(state.body("slab")?.box.max.z).toBe(0);
    const after = apply(before, { type: "update_level", levelId: "level", elevationMm: 3000 });
    state.apply(after.elements, ["level"]);
    expect([state.body("slab")?.box.min.z, state.body("slab")?.box.max.z]).toEqual([2800, 3000]);
    expect(surfaces(state)).toEqual([{ key: "slab", bottom: 2800, top: 3000 }]);
  });

  it("renaming the level leaves a slab drawn on it where it is", () => {
    const before = build({ outline: NOTCH, y: 500, elevation: 3000, legacy: true });
    const state = new IndexState(before.elements);
    state.buildAll();
    const after = apply(before, { type: "update_level", levelId: "level", name: "Podium" });
    state.apply(after.elements, ["level"]);
    const fresh = new IndexState(after.elements);
    fresh.buildAll();
    for (const s of [state, fresh]) {
      expect([s.body("slab")?.box.min.z, s.body("slab")?.box.max.z, s.body("slab")?.layer]).toEqual([2800, 3000, null]);
      expect(surfaces(s)).toEqual([{ key: "slab", bottom: 2800, top: 3000 }]);
    }
  });

  it("a restored level at zero replaces the slab's assumed level", () => {
    const model = build({ outline: NOTCH, y: 500 });
    const { level: _missing, ...withoutLevel } = model.elements;
    const state = new IndexState(withoutLevel);
    state.buildAll();
    expect(state.body("slab")?.layer).toBe("");
    state.apply(model.elements, ["level"]);
    expect(state.body("slab")?.layer).toBeNull();
    expect(state.body("slab")?.box.max.z).toBe(0);
  });
});
