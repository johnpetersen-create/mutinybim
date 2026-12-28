// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Paint for the faces rooms show. The figures below are worked by hand from a 5.8 × 3.8 m room, 3 m high, and from two
 * 2.8 × 3.8 m rooms either side of one partition.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { measure, measureIn } from "@permitzip/bim-units";
import { wallPaintReview, wallPaintTakeoff, withUpgradePolicy, type BimElement, type FinishRecipe, type ModelState, type Vec2, type WallPaintOptions, type WallPaintTakeoff } from "../src";
import { withModelStatePacks } from "../src/packs";
import { executeSpaceDesignCommand } from "../src/spaces/space-commands";
import { modelWith, wall, box, L1 } from "./a13b-fixtures";

beforeAll(() => { installFirstPartyAddOns(); });

const TILE = "architecture.ceramic_tile";
const PAINT = "architecture.plaster_warm";
const p = (x: number, y: number): Vec2 => ({ x, y });
const run = <T>(model: ModelState, fn: () => T): T => withModelStatePacks(model, () => withUpgradePolicy(() => true, fn));
const edit = (model: ModelState, elements: Record<string, unknown>): ModelState => ({ ...model, elements: { ...model.elements, ...(elements as Record<string, BimElement>) } });
const change = (model: ModelState, id: string, values: Record<string, unknown>): ModelState => edit(model, { [id]: { ...model.elements[id], ...values } });
const door = (id: string, hostId: string, offset: number, width = 1000, height = 2000): BimElement =>
  ({ id, kind: "opening", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, hostId, openingType: "door", offset, width, height, values: { "opening.sill_mm": 0 } }) as unknown as BimElement;

function rooms(walls: readonly BimElement[], seeds: Readonly<Record<string, Vec2>>, extra: readonly BimElement[] = []): ModelState {
  let model = modelWith(walls);
  for (const [id, seed] of Object.entries(seeds)) {
    const made = run(model, () => executeSpaceDesignCommand(model, { type: "place_space_in_walls", spaceId: id, levelId: L1, seed, number: id, name: id }));
    if (!made.ok) throw new Error(made.error.message);
    model = made.model;
  }
  return edit(model, Object.fromEntries(extra.map((e) => [e.id, e])));
}
const painted = (walls: readonly BimElement[], materialId = PAINT) => walls.map((w) => ({ ...w, values: { "material.id": materialId } }) as BimElement);

const litres = (v: number) => measure("volume", v, "L");
const sqm = (v: number) => measure("area", v, "m2");
const pct = (v: number) => measure("ratio", v, "%");
const TOPCOAT = { product: "Eggshell", coats: 2, coverage: { area: sqm(10), volume: litres(1) }, waste: pct(10), containerVolume: litres(5) };
const PRIMER = { product: "Primer", coats: 1, coverage: { area: sqm(12), volume: litres(1) }, waste: pct(0), containerVolume: litres(4) };
const recipe = (id: string, more: Partial<FinishRecipe> = {}): FinishRecipe => ({ id, revision: "1", source: "Example inputs", products: [TOPCOAT], ...more });
const WALL = recipe("wall", { materialId: PAINT });

const take = (model: ModelState, options: WallPaintOptions): WallPaintTakeoff => run(model, () => wallPaintTakeoff(model, options));
const L = (m: { readonly value: number } | null | undefined): number => (m ? m.value * 1000 : NaN);

const ONE = rooms(painted(box("w", 0, 0, 6000, 4000)), { r: p(3000, 2000) }, [door("d", "w-s", 3000)]);
/** West sees the partition's left side in tile, east its right side in paint. */
const TWO = rooms([...painted(box("w", 0, 0, 6000, 4000)), wall("mid", p(3000, 0), p(3000, 4000), { values: { "material.exterior_id": TILE, "material.interior_id": PAINT, "material.exterior_side": "left" } })],
  { west: p(1000, 2000), east: p(5000, 2000) }, [door("d", "mid", 2000)]);

describe("one wall face", () => {
  it("takes the door out of the face and works the paint and cans by hand", () => {
    const t = take(ONE, { recipes: [WALL], faces: [{ wallId: "w-s", spaceId: "r" }] });
    // 5.8 × 3 = 17.4 less a 1 × 2 door = 15.4 m². 15.4 × 2 ÷ 10 = 3.08 L, and 10 % more is 3.388 L: one 5 L can.
    expect(t.rows).toHaveLength(1);
    expect(t.rows[0]).toMatchObject({ wallId: "w-s", roomNumber: "r", recipeId: "wall", recipeFrom: "material", openings: [{ elementId: "d", areaM2: expect.closeTo(2, 9) }] });
    expect(measureIn(t.rows[0]!.grossArea, "m2")).toBeCloseTo(17.4, 9);
    expect(measureIn(t.rows[0]!.netArea!, "m2")).toBeCloseTo(15.4, 9);
    const [line] = t.products;
    expect([L(line?.appliedVolume), L(line?.wasteVolume), L(line?.requiredVolume)]).toEqual([3.08, 0.308, 3.388].map((v) => expect.closeTo(v, 9)));
    expect(line?.containers).toMatchObject({ count: 1 });
    expect(L(line?.containers?.leftoverVolume)).toBeCloseTo(1.612, 9);
    expect(t.complete).toBe(true);
  });

  it("counts a face once however often it is chosen, and takes the recipe the choice names", () => {
    const [one, twice] = [[{ wallId: "w-s", recipeId: "other" }], [{ wallId: "w-s", recipeId: "other" }, { wallId: "w-s", side: "left" as const }, { wallId: "w-s", side: "left" as const }]]
      .map((faces) => take(ONE, { recipes: [WALL, recipe("other", { products: [{ ...TOPCOAT, product: "Dark red" }] })], faces }));
    expect(one?.rows).toMatchObject([{ recipeId: "other", recipeFrom: "face" }]);
    expect(twice?.products).toEqual(one?.products);
    expect(one?.products.map((x) => x.product)).toEqual(["Dark red"]);
  });

  it("ignores unrelated rooms when finding a wall, but reports rooms explicitly selected", () => {
    const model = edit(ONE, { drawn: { ...ONE.elements.r, id: "drawn", bounds: { kind: "none" } } });
    const spec = { recipes: [WALL], faces: [{ wallId: "w-s" }] };
    const expected = take(ONE, spec);
    expect(expected.complete).toBe(true);
    expect(take(model, spec)).toEqual(expected);
    const gap = { complete: false, notRead: [{ spaceId: "drawn", reason: "no_wall_edges" }] };
    expect(take(model, { recipes: [WALL] })).toMatchObject(gap);
    expect(take(model, { ...spec, spaceIds: ["r", "drawn"] })).toMatchObject(gap);
    expect(take(model, { ...spec, faces: [...spec.faces, { wallId: "w-n", spaceId: "drawn" }] })).toMatchObject(gap);
  });

  it("reports an open room only when its last boundary includes the wall being sought", () => {
    const west = TWO.elements.west;
    if (west?.kind !== "space" || west.bounds.kind !== "bounded") throw new Error("Expected a bounded west room");
    const model = change(TWO, "west", { bounds: { ...west.bounds, open: { near: p(0, 0) } } });
    const east = { recipes: [WALL], faces: [{ wallId: "w-e" }] };
    expect(take(model, east)).toEqual(take(TWO, east));
    expect(take(model, { recipes: [WALL], faces: [{ wallId: "mid" }] })).toMatchObject({
      complete: false, notRead: [{ spaceId: "west", reason: "walls_open" }],
    });
  });

  it("does not know an outside face or a wall that isn't there: it says which it didn't find", () => {
    const side = take(ONE, { recipes: [WALL] }).rows.find((r) => r.wallId === "w-s")!.side;
    const outside = { wallId: "w-s", side: side === "left" ? "right" as const : "left" as const };
    const t = take(ONE, { recipes: [WALL], faces: [outside, { wallId: "gone" }] });
    expect(t).toMatchObject({ rows: [], products: [], facesNotFound: [outside, { wallId: "gone" }], complete: false });
  });
});

describe("many faces", () => {
  it("paints each side of a partition with its own finish", () => {
    const t = take(TWO, { recipes: [WALL, recipe("tiled", { materialId: TILE, products: [{ ...PRIMER, product: "Tile primer" }] })], faces: [{ wallId: "mid" }] });
    expect(t.rows.map((r) => [r.spaceId, r.recipeId, r.netArea?.value])).toEqual([["east", "wall", expect.closeTo(9.4, 9)], ["west", "tiled", expect.closeTo(9.4, 9)]]);
    expect(t.products.map((x) => [x.product, L(x.requiredVolume)])).toEqual([["Eggshell", expect.closeTo(9.4 * 0.2 * 1.1, 9)], ["Tile primer", expect.closeTo(9.4 / 12, 9)]]);
  });

  it("rounds a product's cans once over every room and recipe that uses it", () => {
    const feature = recipe("feature", { products: [PRIMER, { ...TOPCOAT, product: "Dark red" }] });
    const both = { ...WALL, products: [PRIMER, TOPCOAT] };
    // The room's perimeter is 19.2 m, so 57.6 m² gross and 55.6 m² net. The north wall, 17.4 m², is the feature.
    const t = take(ONE, { recipes: [both, feature], faces: [{ wallId: "w-n", recipeId: "feature" }, { wallId: "w-s" }, { wallId: "w-e" }, { wallId: "w-w" }] });
    const primer = t.products[0];
    expect(primer?.product).toBe("Primer");
    expect(primer?.uses.map((u) => [u.recipeId, u.layer, u.netArea.value])).toEqual([["wall", 1, expect.closeTo(38.2, 9)], ["feature", 1, expect.closeTo(17.4, 9)]]);
    // 55.6 ÷ 12 = 4.633 L: two 4 L cans. Rounding each recipe alone would also be 1 + 1, so check a smaller can too.
    expect(L(primer?.requiredVolume)).toBeCloseTo(55.6 / 12, 9);
    expect(primer?.containers?.count).toBe(2);
    const small = { ...PRIMER, containerVolume: litres(1) };
    const s = take(ONE, { recipes: [{ ...both, products: [small] }, { ...feature, products: [small] }], faces: [{ wallId: "w-n", recipeId: "feature" }, { wallId: "w-s" }, { wallId: "w-e" }, { wallId: "w-w" }] });
    // Alone they need 3.183 and 1.45 L, so 4 + 2 cans. Together, 5.
    expect(s.products[0]?.containers?.count).toBe(5);
  });

  it("does not count a room and the part of it that is also a room twice", () => {
    const part = { ...ONE.elements.r, id: "part", number: "part" };
    const t = take(edit(ONE, { part }), { recipes: [WALL] });
    expect(t.rows).toHaveLength(8);
    expect(t.rows.every((r) => r.gap === "shown_by_two_rooms")).toBe(true);
    expect(t.rows[0]?.alsoShownBy).toEqual(["r"]);
    expect(t).toMatchObject({ products: [], complete: false });
    expect(take(edit(ONE, { part }), { recipes: [WALL], spaceIds: ["r"] }).complete).toBe(true);
  });
});

describe("what isn't known", () => {
  it("lists the face and leaves it out of the paint", () => {
    const none = take(change(ONE, "w-n", { values: {} }), { recipes: [WALL] });
    expect(none.rows.find((r) => r.wallId === "w-n")).toMatchObject({ gap: "material_not_told", materialProblem: "none_assigned", recipeId: null });
    const tile = take(change(ONE, "w-n", { values: { "material.id": TILE } }), { recipes: [WALL] });
    expect(tile.rows.find((r) => r.wallId === "w-n")).toMatchObject({ gap: "no_recipe", material: { materialId: TILE } });
    const lost = take(change(ONE, "d", { width: Number.NaN }), { recipes: [WALL] });
    expect(lost.rows.find((r) => r.wallId === "w-s")).toMatchObject({ gap: "net_area_not_known", netArea: null, unplacedOpenings: ["d"] });
    for (const t of [none, tile, lost]) {
      expect(t.complete).toBe(false);
      expect(t.products[0]?.uses[0]?.netArea.value).toBeCloseTo(t === lost ? 57.6 - 17.4 : 55.6 - 17.4, 9);
    }
  });

  it("does not work a product whose recipe leaves a figure out, and names the figure", () => {
    const { coverage: _coverage, waste: _waste, ...bare } = TOPCOAT;
    const t = take(ONE, { recipes: [{ ...WALL, products: [PRIMER, bare] }] });
    expect(t.products.map((x) => [x.product, x.requiredVolume === null, x.uses[0]?.missing])).toEqual([["Primer", false, []], ["Eggshell", true, ["coverage", "waste"]]]);
    expect(t.products[1]).not.toHaveProperty("containers");
    expect(t.complete).toBe(false);
  });

  it.each<[string, WallPaintOptions, RegExp]>([
    ["no recipes", { recipes: [] }, /at least one recipe/],
    ["no source", { recipes: [{ ...WALL, source: " " }] }, /needs a source/],
    ["a repeated id", { recipes: [WALL, recipe("wall")] }, /Two recipes have the id "wall"/],
    ["two recipes for one material", { recipes: [WALL, recipe("b", { materialId: PAINT })] }, /both name the material/],
    ["a length for a coverage", { recipes: [{ ...WALL, products: [{ ...TOPCOAT, coverage: { area: measure("length", 1, "m"), volume: litres(1) } }] }] }, /Recipe "wall": "Eggshell": coverage.area must be an area/],
    ["half a coat", { recipes: [{ ...WALL, products: [{ ...TOPCOAT, coats: 1.5 }] }] }, /coats must be a whole number/],
    ["a product twice in one recipe", { recipes: [{ ...WALL, products: [TOPCOAT, { ...TOPCOAT, product: " eggshell" }] }] }, /twice/],
    ["one product in two sizes", { recipes: [WALL, recipe("b", { products: [{ ...TOPCOAT, containerVolume: litres(1) }] })] }, /different container sizes/],
    ["an unknown recipe on a face", { recipes: [WALL], faces: [{ wallId: "w-s", recipeId: "x" }] }, /isn't in recipes/],
    ["two recipes on one face", { recipes: [WALL, recipe("b")], faces: [{ wallId: "w-s", recipeId: "wall" }, { wallId: "w-s", recipeId: "b" }] }, /given two recipes/],
    ["an empty choice", { recipes: [WALL], faces: [] }, /at least one wall face/],
  ])("refuses %s", (_what, options, message) => {
    expect(() => take(ONE, options)).toThrow(message);
  });
});

describe("a saved takeoff", () => {
  const options = { recipes: [WALL] };
  const saved = JSON.parse(JSON.stringify(take(ONE, options))) as WallPaintTakeoff;

  it("is current while the walls are, whatever else in the model changes", () => {
    expect(wallPaintReview(saved, take(ONE, options))).toEqual({ status: "current", rows: [], recipes: [] });
    const elsewhere = edit(ONE, { far: wall("far", p(20000, 0), p(24000, 0)) });
    expect(wallPaintReview(saved, take(elsewhere, options)).status).toBe("current");
  });

  it("rejects a changed comparison result even when it carries the saved digest", () => {
    expect(() => wallPaintReview(saved, { ...saved, complete: false })).toThrow(/completion flag/);
    expect(() => wallPaintReview(saved, { ...saved, products: [] })).toThrow(/doesn't match its own digest/);
  });

  it("is stale once a wall is raised, a door widened or a finish changed, and names only that face", () => {
    const raised = wallPaintReview(saved, take(change(ONE, "w-n", { height: 3500 }), options));
    expect(raised).toMatchObject({ status: "stale", rows: [{ wallId: "w-n", change: "changed" }], recipes: [] });
    expect([raised.rows[0]?.netAreaBefore?.value, raised.rows[0]?.netAreaNow?.value]).toEqual([expect.closeTo(17.4, 9), expect.closeTo(20.3, 9)]);
    expect(wallPaintReview(saved, take(change(ONE, "d", { width: 1200 }), options)).rows).toMatchObject([{ wallId: "w-s" }]);
    expect(wallPaintReview(saved, take(change(ONE, "w-e", { values: { "material.id": TILE } }), options)).rows).toMatchObject([{ wallId: "w-e" }]);
  });

  it("is stale once a recipe changes, even one whose revision was not moved on", () => {
    const thinner = { ...WALL, products: [{ ...TOPCOAT, coverage: { area: sqm(9), volume: litres(1) } }] };
    expect(wallPaintReview(saved, take(ONE, { recipes: [thinner] }))).toMatchObject({ status: "stale", rows: [], recipes: [{ id: "wall", revisionBefore: "1", revisionNow: "1" }] });
  });

  it("refuses a change to the completion flag alone, in either direction", () => {
    const incomplete = take(ONE, { recipes: [recipe("unmatched")] });
    expect(incomplete.complete).toBe(false);
    expect(wallPaintReview(incomplete, incomplete).status).toBe("current");
    expect(() => wallPaintReview({ ...incomplete, complete: true }, incomplete)).toThrow(/completion flag/);
    expect(() => wallPaintReview({ ...saved, complete: false }, saved)).toThrow(/completion flag/);
  });

  it("refuses one edited after it was worked", () => {
    const [first, ...rest] = saved.products;
    expect(() => wallPaintReview({ ...saved, products: [{ ...first!, requiredVolume: litres(1) }, ...rest] }, take(ONE, options))).toThrow(/doesn't match its own digest/);
  });
});
