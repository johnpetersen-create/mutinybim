/**
 * @jest-environment node
 *
 * Lookups that file elements by plan cell: ceilings, slab and ceiling edges that
 * follow a moved wall, linked models, drawing footprints, and the walls of an
 * imported file. A coordinate far enough off (a damaged corner at 1e21 mm) is in a
 * cell whose number can't be counted past, so going through the cells never ended.
 *
 * `inCells` counts what each of those loops does once a cell, and stops it. A time limit stops a loop that does nothing.
 */
import { runInNewContext } from "node:vm";
import { asElementId, buildLinkedReferenceIndex, buildViewPickIndex, carryRevision, ceilingHeightAt, ceilingsAlong, ceilingsAt, ceilingsOnLevel, linkedItemsNear, pickAt, type BimElement, type LinkedReferenceElement, type ModelState, type Vec2, type ViewElement } from "../src";
import { hostFinder } from "../src/import/host-from-shape";
import type { ImportProduct } from "../src/import/types";
import { carryJoinedEndsOfMove } from "../src/joins/carry";
import { TrackedReader } from "../src/model";
import { withPackSet } from "../src/packs";
import { boundarySegmentsNear } from "../src/spaces/boundaries/boundary-index";
import { spacesAtPoint } from "../src/spaces/space-index";
import { BUILTINS, L1, modelWith, wall } from "./a13b-fixtures";
import { TEST_RULES } from "./d16-linked-fixtures";

const FAR = 1e21;
/** Doubles this far off are 131,072 apart, so this is the narrowest thing that has a width there. */
const STEP = 2 ** 17;
/** Where the last cell is that a loop can still count up from, for a cell size. */
const edge = (cellMm: number) => -(2 ** 53) * cellMm;

/** Runs `read`, and throws when it adds to lists and reads maps more than `most` times, or takes 5 seconds. */
function inCells<T>(read: () => T, most = 200_000): T {
  const { push } = Array.prototype;
  const { get } = Map.prototype;
  let done = 0;
  const count = () => {
    done += 1;
    if (done > most) throw new Error(`Still going after ${most} cells.`);
  };
  Array.prototype.push = function (this: unknown[], ...items: unknown[]) {
    count();
    return push.apply(this, items);
  };
  Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
    count();
    return get.call(this, key);
  };
  try {
    return runInNewContext("read()", { read }, { timeout: 5000 }) as T;
  } finally {
    Array.prototype.push = push;
    Map.prototype.get = get;
  }
}

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const ids = (list: readonly { readonly id: string }[]) => list.map((e) => e.id);
const record = (el: unknown) => el as BimElement;

describe("ceilings", () => {
  const ceiling = (id: string, outline: readonly Vec2[], heightMm = 2700) => record({ id, kind: "ceiling", version: 1, authoredRev: {}, levelId: L1, outline, form: "flat", heightMm });
  const near = [ceiling("b", rect(0, 0, 6000, 4000)), ceiling("a", rect(-7000, -3000, 12_000, 4000), 2400)];
  const at = { x: 1000, y: 1000 };

  it.each([
    ["far off", rect(FAR, 0, FAR + STEP, 4000)],
    ["far off both ways", rect(-FAR, 0, FAR, 4000)],
    ["at infinity", rect(0, Infinity, 4000, Infinity)],
  ])("finds one stored %s, and the ones near the building", (_, outline) => {
    const { elements } = modelWith([ceiling("damaged", outline), ...near]);
    expect(inCells(() => ids(ceilingsOnLevel(elements, L1)))).toContain("damaged");
    expect(inCells(() => ceilingsAt(elements, L1, at)).map((c) => c.ceilingId).slice(0, 1)).toEqual(["a"]);
    expect(inCells(() => ids(ceilingsAlong(elements, L1, at, { x: 5000, y: 1000 }, 100)))).toEqual(expect.arrayContaining(["a", "b", "damaged"]));
  });

  it("one with a corner that isn't a number hides nothing", () => {
    for (const bad of [{ x: NaN, y: 0 }, { x: 0, y: NaN }]) {
      const { elements } = modelWith([ceiling("damaged", [bad, ...rect(0, 0, 6000, 4000)]), ...near]);
      expect(inCells(() => ceilingHeightAt(elements, L1, at))?.ceilingId).toBe("a");
      expect(inCells(() => ceilingsAt(elements, L1, at)).map((c) => c.ceilingId)).toEqual(["a", "b"]);
    }
  });

  it("can be moved far off and back", () => {
    const start = modelWith([...near, ceiling("c", rect(0, 5000, 4000, 9000))]).elements;
    const over = (elements: ModelState["elements"], p: Vec2) => inCells(() => ceilingsAt(elements, L1, p)).map((c) => c.ceilingId);
    expect(over(start, { x: 1000, y: 6000 })).toEqual(["c"]);
    const gone = { ...start, c: ceiling("c", rect(FAR, 5000, FAR + STEP, 9000)) };
    inCells(() => carryRevision(start, gone, ["c"]));
    expect(over(gone, { x: 1000, y: 6000 })).toEqual([]);
    const back = { ...gone, c: start.c as BimElement };
    inCells(() => carryRevision(gone, back, ["c"]));
    expect(over(back, { x: 1000, y: 6000 })).toEqual(["c"]);
  });

  it("a line far off is answered with every ceiling on the level", () => {
    const { elements } = modelWith(near);
    expect(inCells(() => ids(ceilingsAlong(elements, L1, { x: FAR, y: 0 }, { x: FAR, y: 3000 }, 100)))).toEqual(["b", "a"]);
  });

  it("a line of a width that isn't a number finds no ordinary ceiling, as before", () => {
    const { elements } = modelWith(near);
    for (const y of [2500, FAR]) expect(inCells(() => ids(ceilingsAlong(elements, L1, { x: 90_000, y: 500 }, { x: 90_000, y }, NaN)))).toEqual([]);
  });

  it("an endless line of a negative width ends, and an ordinary one is near only the wide ceilings, as before", () => {
    const { elements } = modelWith([...near, ceiling("wide", rect(-100_000, -100_000, 100_000, 100_000))]);
    const along = (y: number) => inCells(() => ids(ceilingsAlong(elements, L1, at, { x: at.x, y }, -5000)));
    expect(along(FAR)).toEqual(["wide", "b", "a"]);
    expect(along(3000)).toEqual(["wide"]);
  });

  it("reads the last cells that can be counted as before, in the same order", () => {
    const x = edge(5000);
    const { elements } = modelWith([ceiling("edge", rect(x, 0, x + 8192, 4000)), ...near, ceiling("wide", rect(-100_000, -100_000, 100_000, 100_000))]);
    expect(inCells(() => ids(ceilingsOnLevel(elements, L1)))).toEqual(["wide", "edge", "b", "a"]);
    expect(inCells(() => ids(ceilingsAlong(elements, L1, { x, y: 0 }, { x, y: 3000 }, 100)))).toEqual(["wide", "edge"]);
  });

  it("reads an ordinary level as before, in the same order", () => {
    const { elements } = modelWith([...near, ceiling("wide", rect(-100_000, -100_000, 100_000, 100_000), 3000), ceiling("off", rect(30_000, 0, 34_000, 4000))]);
    expect(ceilingsAt(elements, L1, at).map((c) => c.ceilingId)).toEqual(["a", "b", "wide"]);
    expect(ids(ceilingsAlong(elements, L1, { x: -6000, y: 1000 }, { x: 5000, y: 1000 }, 100))).toEqual(["wide", "a", "b"]);
    expect(ids(ceilingsOnLevel(elements, L1))).toEqual(["wide", "b", "a", "off"]);
  });
});

describe("spaces and room boundaries", () => {
  it("read the last cells that can be counted as before", () => {
    const x = edge(5000);
    const space = (id: string, outline: readonly Vec2[]) => record({ id, kind: "space", version: 1, authoredRev: {}, levelId: L1, number: id, name: id, bounds: { kind: "outline", levelId: L1, outline } });
    const line = (id: string, at: number) => record({ id, kind: "space_separator", version: 1, authoredRev: {}, levelId: L1, start: { x: at, y: 0 }, end: { x: at, y: 3000 } });
    const { elements } = modelWith([space("large", rect(x, -2_000_000, x + 16_384, 2_000_000)), space("small", rect(x, 0, x + 16_384, 4000)), line("edge", x), line("near", 0), line("off", 90_000)]);
    expect(inCells(() => ids(spacesAtPoint(elements, L1, { x: x + 8192, y: 1000 })))).toEqual(["large", "small"]);
    // A line filed apart from the grid comes back from every read.
    expect(inCells(() => withPackSet(BUILTINS, () => boundarySegmentsNear(elements, L1, { minX: -100, minY: 0, maxX: 100, maxY: 100 }))).map((s) => s.elementId)).toEqual(["edge", "near"]);
  });
});

describe("slab edges that follow a moved wall", () => {
  const slab = (id: string, outline: readonly Vec2[]) => record({ id, kind: "slab", version: 1, authoredRev: {}, levelId: L1, outline, thickness: 200 });
  /** Moves the walls and returns the slabs that followed, in order, with their outlines. */
  const move = (extra: readonly BimElement[], moved: Readonly<Record<string, Vec2>>, most?: number) => moveIn(modelWith(extra), moved, most);
  const moveIn = (model: ModelState, moved: Readonly<Record<string, Vec2>>, most?: number) => withPackSet(BUILTINS, () => {
    const working = { ...model.elements };
    for (const [id, d] of Object.entries(moved)) {
      const w = working[id];
      if (w?.kind !== "wall") throw new Error(`no wall ${id}`);
      working[id] = { ...w, start: { x: w.start.x + d.x, y: w.start.y + d.y }, end: { x: w.end.x + d.x, y: w.end.y + d.y } };
    }
    const touched: string[] = [];
    inCells(() => carryJoinedEndsOfMove(model, new TrackedReader(model), working, { add: (id) => touched.push(id) }, [], new Map(Object.entries(moved))), most);
    return touched.map((id) => {
      const el = working[id];
      return [id, el?.kind === "slab" ? el.outline : null] as const;
    });
  });
  const w = wall("w", { x: 6000, y: 0 }, { x: 6000, y: 4000 });
  const s = slab("s", rect(0, 0, 6000, 4000));
  const followed = rect(0, 0, 6500, 4000);
  const by = { x: 500, y: 0 };

  it("a slab stored far off doesn't stop the one at the wall from following", () => {
    expect(move([w, slab("damaged", rect(FAR, 0, FAR + STEP, 4000)), s], { w: by })).toEqual([["s", followed]]);
  });

  it("a wall far off still carries the slab beside it", () => {
    const far = wall("far", { x: FAR, y: 0 }, { x: FAR, y: 4000 });
    const beside = slab("beside", rect(FAR, 0, FAR + STEP, 4000));
    expect(move([far, beside, s], { far: { x: -STEP, y: 0 } })).toEqual([["beside", rect(FAR - STEP, 0, FAR + STEP, 4000)]]);
  });

  it("a wall with one damaged end still carries the slab along it, and its neighbour's", () => {
    const long = wall("long", { x: 0, y: 0 }, { x: FAR, y: 0 });
    const south = slab("south", rect(0, 0, 3_000_000, 4000));
    expect(move([w, long, s, south], { w: by, long: { x: 0, y: -500 } }).map(([id]) => id)).toEqual(["south", "s"]);
  });

  it("a wall over more cells than are read one by one carries its slabs in the order it comes to them, as before", () => {
    const diagonal = wall("diagonal", { x: 1000, y: 1000 }, { x: 1_025_000, y: 1_025_000 });
    const triangle = (id: string, at: number) => slab(id, [{ x: at, y: at }, { x: at + 3000, y: at + 3000 }, { x: at + 3000, y: at }]);
    // The line joins read every cell of the wall too.
    expect(move([diagonal, triangle("farther", 25_000), triangle("nearer", 5000), triangle("off", 2_000_000)], { diagonal: { x: 0, y: 500 } }, 2_000_000).map(([id]) => id)).toEqual(["nearer", "farther"]);
  });

  it("an edited or removed slab is carried from where it is now, not where it was", () => {
    const at = (id: string, xy: number) => slab(id, [{ x: xy, y: xy }, { x: xy + 3000, y: xy + 3000 }, { x: xy + 3000, y: xy }]);
    const diagonal = (id: string, to: number) => wall(id, { x: 1000, y: 1000 }, { x: to, y: to });
    const start = modelWith([diagonal("long", 1_025_000), diagonal("short", 60_000), at("a", 5000), at("b", 25_000), at("gone", 9000)]);
    const carried = (model: ModelState, id: string) => moveIn(model, { [id]: { x: 0, y: 500 } }, 2_000_000).map(([slabId]) => slabId).filter((slabId) => slabId !== "long" && slabId !== "short");
    for (const id of ["long", "short"]) expect(carried(start, id)).toEqual(["a", "gone", "b"]);
    const { gone: _, ...rest } = start.elements;
    const next = { ...start, elements: { ...rest, a: at("a", 45_000) } };
    withPackSet(BUILTINS, () => carryRevision(start.elements, next.elements, ["a", "gone"]));
    for (const id of ["long", "short"]) expect(carried(next, id)).toEqual(["b", "a"]);
    const back = { ...start, elements: { ...next.elements, a: at("a", 5000), gone: at("gone", 25_000) } };
    withPackSet(BUILTINS, () => carryRevision(next.elements, back.elements, ["a", "gone"]));
    for (const id of ["long", "short"]) expect(carried(back, id)).toEqual(["a", "b", "gone"]);
  });

  it("reads the last cells that can be counted as before, in the same order", () => {
    const x = edge(4000);
    const beside = (id: string, y: number) => slab(id, rect(x, y, x + 8192, y + 4000));
    expect(move([wall("far", { x, y: 0 }, { x, y: 20_000 }), beside("high", 13_000), beside("low", 1000)], { far: { x: -8192, y: 0 } }).map(([id]) => id)).toEqual(["low", "high"]);
  });

  it.each([
    ["an end", { start: { x: NaN, y: 0 } }],
    ["a thickness", { thickness: NaN }],
  ])("a wall without %s that is a number leaves every slab as it is", (_, damage) => {
    const bad = wall("bad", { x: 6000, y: 0 }, { x: 6000, y: 4000 }, damage);
    const wide = slab("wide", rect(0, -200_000, 400_000, 200_000));
    expect(move([w, bad, s, wide], { bad: by })).toEqual([]);
    expect(move([w, bad, s, wide], { w: by, bad: by })).toEqual([["s", followed]]);
  });

  it("carries ordinary slabs as before, in the same order", () => {
    const north = slab("north", rect(6000, 0, 9000, 4000));
    const wide = slab("wide", rect(6000, -200_000, 400_000, 200_000));
    expect(move([w, north, wide, s, slab("off", rect(20_000, 0, 24_000, 4000))], { w: by })).toEqual([
      ["wide", rect(6500, -200_000, 400_000, 200_000).map((p, i) => (i === 0 || i === 3 ? { ...p, x: 6500 } : p))],
      ["north", rect(6500, 0, 9000, 4000)],
      ["s", followed],
    ]);
  });
});

describe("linked models", () => {
  const linked = (globalId: string, x0: number, x1: number, hull?: readonly number[]): LinkedReferenceElement => ({ globalId, name: globalId, ifcClass: "IFCWALL", box: [x0, 0, 0, x1, 200, 3000], ...(hull ? { hull } : {}) });
  const build = (...elements: LinkedReferenceElement[]) => inCells(() => buildLinkedReferenceIndex([{ modelId: "m", label: "Architect", elements }], TEST_RULES));
  const near = (index: ReturnType<typeof build>, x: number, reach = 300) => inCells(() => linkedItemsNear(index, { minX: x - reach, minY: -reach, maxX: x + reach, maxY: reach }, 1200)).map((i) => i.ref.globalId);

  it("finds an element far off, and the ones near the building", () => {
    const index = build(linked("damaged", FAR, FAR + STEP), linked("a", 0, 6000), linked("b", 6000, 12_000));
    expect(near(index, 6000)).toEqual(["damaged", "a", "b"]);
    expect(near(index, FAR)).toEqual(["damaged", "a", "b"]);
  });

  it("an element whose outline isn't all numbers is found by its box", () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      const index = build(linked("damaged", 0, 6000, [0, bad, 6000, bad, 6000, bad]), linked("a", 0, 6000));
      expect(near(index, 3000)).toEqual(["damaged", "a"]);
      expect(near(index, 90_000)).toEqual([]);
      expect(near(index, NaN)).toEqual([]);
      expect(index.items[0]?.outline).toEqual(rect(0, 0, 6000, 200));
    }
  });

  it("reads an ordinary model as before, in the same order", () => {
    const index = build(linked("wide", -2_000_000, 2_000_000), linked("b", 6000, 12_000), linked("a", -6000, 6000), linked("off", 90_000, 96_000));
    expect(near(index, 6000)).toEqual(["wide", "b", "a"]);
    expect(near(index, 0, 500_000)).toEqual(["wide", "b", "a", "off"]);
  });

  it("reads the last cells that can be counted as before, in the same order", () => {
    const x = edge(5000);
    const index = build(linked("edge", x, x + 8192), linked("wide", -2_000_000, 2_000_000), linked("a", 0, 6000));
    expect(near(index, x)).toEqual(["wide", "edge"]);
    expect(near(index, 3000)).toEqual(["wide", "a"]);
  });
});

describe("what a pointer is over in a drawing", () => {
  const view = (crop: number): ViewElement => ({ id: asElementId("v"), kind: "view", version: 1, authoredRev: {}, name: "Plan", viewType: "floor_plan", cropMin: { x: -crop, y: -crop }, cropMax: { x: crop, y: crop }, props: { level: "Level 1", scale: 96 } });
  const huge = view(1e23);
  const model = (...walls: BimElement[]) => modelWith([huge, ...walls]);
  const a = wall("a", { x: 0, y: 0 }, { x: 6000, y: 0 });
  const b = wall("b", { x: 0, y: 4000 }, { x: 6000, y: 4000 });
  const far = wall("far", { x: FAR, y: 0 }, { x: FAR + STEP, y: 0 });

  it("picks near the building, and far off, when an element is stored far off", () => {
    const index = inCells(() => buildViewPickIndex(model(far, a, b), huge));
    expect(inCells(() => pickAt(index, { x: 3000, y: 0 }, 50))).toEqual(["a"]);
    expect(inCells(() => pickAt(index, { x: FAR, y: 0 }, 50))).toEqual(["far"]);
  });

  it("follows an element moved far off and back", () => {
    const start = model(a, b);
    const gone = { ...start, elements: { ...start.elements, b: { ...far, id: b.id } as BimElement } };
    const at = { x: 3000, y: 4000 };
    const first = buildViewPickIndex(start, huge);
    expect(pickAt(first, at, 50)).toEqual(["b"]);
    const second = inCells(() => buildViewPickIndex(gone, huge, first, ["b"]));
    expect(inCells(() => pickAt(second, at, 50))).toEqual([]);
    const third = inCells(() => buildViewPickIndex(start, huge, second, ["b"]));
    expect(inCells(() => pickAt(third, at, 50))).toEqual(["b"]);
  });

  it("two elements far off that share an id can both be removed", () => {
    const start = model(a);
    const twins = { ...start, elements: { ...start.elements, one: far, two: { ...far } } };
    const first = inCells(() => buildViewPickIndex(twins, huge));
    const second = inCells(() => buildViewPickIndex(start, huge, first, ["one", "two"]));
    expect(inCells(() => pickAt(second, { x: 3000, y: 0 }, 50))).toEqual(["a"]);
    expect(second.big.size).toBe(0);
  });

  it("answers a pointer zoomed so far out that its tolerance covers everything", () => {
    const index = buildViewPickIndex(model(a, b), huge);
    for (const tolerance of [1e12, FAR, Infinity]) expect(inCells(() => pickAt(index, { x: 3000, y: 0 }, tolerance))).toEqual(["a", "b"]);
  });

  it("a tolerance over more cells than are read one by one gives equal picks in the order it comes to them, as before", () => {
    const right = wall("right", { x: 3000, y: 0 }, { x: 5000, y: 0 }, { thickness: 2000 });
    const left = wall("left", { x: -5000, y: 0 }, { x: -3000, y: 0 }, { thickness: 2000 });
    expect(inCells(() => pickAt(buildViewPickIndex(model(right, left), huge), { x: 0, y: 0 }, 256_000), 1_000_000)).toEqual(["left", "right"]);
  });

  it("a pointer or an element that isn't at a real place picks nothing and hides nothing", () => {
    const index = inCells(() => buildViewPickIndex(model(wall("bad", { x: NaN, y: 0 }, { x: 6000, y: 0 }), a, b), huge));
    expect(inCells(() => pickAt(index, { x: 3000, y: 0 }, 50))).toEqual(["a"]);
    for (const x of [NaN, Infinity]) expect(inCells(() => pickAt(index, { x, y: 0 }, 50))).toEqual([]);
  });

  it("reads the last cells that can be counted as before, in the same order", () => {
    const x = edge(2000);
    const at = (id: string, y: number) => wall(id, { x, y }, { x: x + 4096, y }, { thickness: 2000 });
    const index = inCells(() => buildViewPickIndex(model(at("high", 4000), at("low", -4000)), huge));
    expect(inCells(() => pickAt(index, { x, y: 0 }, 4000))).toEqual(["low", "high"]);
  });

  it("picks in an ordinary view as before, in the same order", () => {
    const plain = view(50_000);
    const m = modelWith([plain, b, wall("a2", { x: 0, y: 0 }, { x: 6000, y: 0 }), a, wall("long", { x: -40_000, y: -40_000 }, { x: 40_000, y: 40_000 })]);
    const index = buildViewPickIndex(m, plain);
    expect(pickAt(index, { x: 3000, y: 0 }, 50)).toEqual(["a2", "a"]);
    expect(pickAt(index, { x: 3000, y: 2000 }, 3000)).toEqual(["a2", "a", "b", "long"]);
  });
});

describe("the wall an imported door is in", () => {
  type Corner = readonly [x: number, y: number, z: number];
  const point = ([x, y, z]: Corner) => ({ x, y, z });
  const product = (sourceId: string, min: Corner, max: Corner, sized = true) => ({
    sourceId, overall: sized ? { width: 900, height: 2100 } : { width: null, height: null }, placement: null,
    geometry: { extrusions: [], bounds: { min: point(min), max: point(max) }, unread: null },
  }) as unknown as ImportProduct;
  const level = modelWith([]).elements[L1];
  const native: Record<string, BimElement> = { w: wall("w", { x: 0, y: 0 }, { x: 6000, y: 0 }) };
  const w = product("w", [0, -100, 0], [6000, 100, 3000]);
  const door = product("door", [2000, -50, 0], [2900, 50, 2100]);
  const find = (walls: readonly ImportProduct[], opening: ImportProduct, openings: readonly ImportProduct[] = []) => {
    if (level?.kind !== "level") throw new Error("no level");
    return inCells(() => hostFinder(walls, () => level, (id) => native[id] ?? null, openings)(opening));
  };
  const found = expect.objectContaining({ sourceId: "w" });

  it("is found when another wall is far off", () => {
    expect(find([product("far", [FAR, 0, 0], [FAR, 6000, 3000]), w], door)).toEqual(found);
  });

  it("is found when the wall itself is far off", () => {
    expect(find([product("far", [FAR, 0, 0], [FAR, 6000, 3000]), w], product("d", [FAR, 2000, 0], [FAR, 2900, 2100]))).toEqual(expect.objectContaining({ linked: "far" }));
  });

  it("a door far off is in no wall", () => {
    expect(find([w], product("d", [FAR, 0, 0], [FAR, 900, 2100]))).toEqual({ reason: expect.stringMatching(/isn't inside a wall/) });
  });

  const EDGE = edge(2000);
  it.each([EDGE, FAR])("a piece beside a sized door is part of its frame however far off they are: %d", (x) => {
    native.along = wall("along", { x, y: 0 }, { x, y: 6000 });
    const jamb = product("jamb", [x, 1950, 0], [x, 2000, 2100], false);
    const beside = product("d", [x, 2000, 0], [x, 2900, 2100]);
    const along = product("along", [x, 0, 0], [x, 6000, 3000]);
    expect(find([along], jamb, [beside])).toEqual({ reason: expect.stringMatching(/part of that one's frame/) });
    expect(find([along], jamb)).toEqual(expect.objectContaining({ sourceId: "along" }));
  });

  it("a door far off that stands in front of its wall says so, as before", () => {
    const step = 4096;
    native.front = wall("front", { x: EDGE, y: 0 }, { x: EDGE + 10 * step, y: 0 });
    const walls = [product("front", [EDGE, -100, 0], [EDGE + 10 * step, 100, 3000]), product("back", [EDGE + step, 350, 0], [EDGE + 2 * step, 550, 3000])];
    expect(find(walls, product("d", [EDGE + step, 150, 0], [EDGE + 2 * step, 250, 2100]))).toEqual({ reason: expect.stringMatching(/in front of its wall/) });
  });

  it("a sized door as large as a building has no frame pieces, as before", () => {
    const strip = product("strip", [1950, -50, 0], [2000, 50, 2100], false);
    expect(find([w], strip, [product("d", [0, 0, 0], [100_000, 100_000, 2100])])).toEqual(found);
    expect(find([w], strip, [product("d", [0, 0, 0], [100_000, 100_000, 2100]), door])).toEqual({ reason: expect.stringMatching(/part of that one's frame/) });
  });

  it("a piece that is far off one way and not a number the other ends", () => {
    expect(find([w], product("bad", [0, NaN, 0], [FAR, 50, 2100], false), [door])).toEqual({ reason: expect.stringMatching(/isn't inside a wall/) });
  });

  it.each<[Corner, Corner]>([[[0, Infinity, 0], [FAR, Infinity, 2100]], [[Infinity, 0, 0], [Infinity, FAR, 2100]]])("one that is far off one way and at infinity the other ends: %j", (min, max) => {
    const nowhere = { reason: expect.stringMatching(/isn't inside a wall/) };
    expect(find([w], product("bad", min, max), [door])).toEqual(nowhere);
    expect(find([w], product("bad", min, max, false), [door])).toEqual(nowhere);
    const jamb = product("jamb", [1950, -50, 0], [2000, 50, 2100], false);
    expect(find([w], jamb, [product("bad", min, max), door])).toEqual({ reason: expect.stringMatching(/part of that one's frame/) });
    expect(find([w, product("bad wall", min, max)], door)).toEqual(found);
  });

  describe("a second wall on the same line", () => {
    const twin = (min: Corner, max: Corner) => product("twin", min, max);
    const two = { reason: expect.stringMatching(/inside 2 walls/) };
    beforeAll(() => {
      native.twin = wall("twin", { x: 0, y: 0 }, { x: 6000, y: 0 });
    });

    it.each<[Corner, Corner]>([
      [[NaN, -100, 0], [6000, 100, 3000]], [[0, NaN, 0], [6000, 100, 3000]], [[Infinity, -100, 0], [6000, 100, 3000]], [[0, Infinity, 0], [6000, 100, 3000]],
    ])("doesn't count with a box that starts at nowhere, as before: %j", (min, max) => {
      expect(find([w, twin(min, max)], door)).toEqual(found);
    });

    it("doesn't count with a box that starts and ends at infinity", () => {
      expect(find([w, twin([Infinity, -100, 0], [Infinity, 100, 3000])], door)).toEqual(found);
    });

    it.each<[Corner, Corner]>([
      [[0, -100, 0], [6000, 100, 3000]], [[-Infinity, -100, 0], [6000, 100, 3000]], [[0, -100, 0], [Infinity, 100, 3000]], [[0, -100, -Infinity], [6000, 100, 3000]], [[0, -100, NaN], [6000, 100, NaN]],
    ])("counts where its record says it is when its box reaches round the door, as before: %j", (min, max) => {
      expect(find([w, twin(min, max)], door)).toEqual(two);
      expect(find([twin(min, max)], door)).toEqual(expect.objectContaining({ sourceId: "twin" }));
    });
  });

  it("a linked wall with no real height hides neither the wall a door is in nor the one it stands in front of", () => {
    native.leaf = wall("leaf", { x: 0, y: 0 }, { x: 6000, y: 0 });
    const inFront = product("d", [2000, 150, 0], [2900, 250, 2100]);
    const back = product("back", [2000, 350, 0], [2900, 550, 3000]);
    const leaf = product("leaf", [0, -100, 0], [6000, 100, 3000]);
    for (const z of [NaN, Infinity]) {
      expect(find([product("bad", [0, -100, 0], [6000, 100, z]), w], door)).toEqual(found);
      expect(find([product("bad", [0, -90, 0], [6000, 100, z]), leaf, back], inFront)).toEqual({ reason: expect.stringMatching(/in front of its wall/) });
      expect(find([leaf, product("bad back", [2000, 350, 0], [2900, 550, z])], inFront)).toEqual({ reason: expect.stringMatching(/isn't inside a wall/) });
    }
  });

  it("a sized door whose box ends before it starts has no frame pieces, and ends", () => {
    const strip = product("strip", [1950, -50, 0], [2000, 50, 2100], false);
    expect(find([w], strip, [product("d", [0, 6000, 0], [FAR, 0, 2100]), door])).toEqual({ reason: expect.stringMatching(/part of that one's frame/) });
    expect(find([w], product("d", [0, 6000, 0], [FAR, 0, 2100], false), [door])).toEqual({ reason: expect.stringMatching(/isn't inside a wall/) });
  });

  it("a wall as large as a number can be still holds a door, as before", () => {
    expect(find([product("vast", [0, -100, 0], [1e308, 1e308, 3000])], door)).toEqual(expect.objectContaining({ linked: "vast" }));
  });

  it.each([NaN, Infinity, -Infinity])("is found when another wall's box has a corner at %d", (bad) => {
    for (const other of [product("bad", [bad, -100, 0], [6000, 100, 3000]), product("bad", [0, -100, 0], [bad, 100, 3000]), product("bad", [bad, bad, 0], [bad, bad, 3000])]) expect(find([other, w], door)).toEqual(found);
  });

  it("is found as before in an ordinary file", () => {
    expect(find([product("off", [0, 5000, 0], [6000, 5200, 3000]), w], door)).toEqual(found);
    expect(find([product("off", [0, 5000, 0], [6000, 5200, 3000]), w], product("d", [2000, 5050, 0], [2900, 5150, 2100]))).toEqual(expect.objectContaining({ linked: "off" }));
    expect(find([w], product("d", [2000, 9000, 0], [2900, 9100, 2100]))).toEqual({ reason: expect.stringMatching(/isn't inside a wall/) });
  });
});
