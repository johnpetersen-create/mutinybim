/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildViewScene, DEFAULT_SETTINGS, executeCommand, playCopy, withUpgradePolicy, type Command, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildCategoryRegistry, elementCategoryChain } from "@permitzip/bim-kernel/categories";
import { metalDeckChecks, structuralLoadPath } from "@permitzip/bim-pack-structural";
import { to } from "@permitzip/bim-units";

installFirstPartyAddOns();

const FT = 304.8;
const run = (model: ModelState, command: object): ModelState => withUpgradePolicy(() => true, () => {
  const result = executeCommand(model, command as Command);
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: (model.revision + 1) as Revision };
});

/** A 20 ft square canopy of bare deck on three beam lines 10 ft apart, spanning across them. */
function canopy(middle: readonly (readonly [number, number])[] = [[0, 20 * FT]]): ModelState {
  let model: ModelState = { modelId: "deck", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  model = run(model, { type: "create_level", levelId: "L1", name: "Canopy", elevationMm: 10 * FT });
  const beam = (i: number, x: number, start: number, end: number): void => {
    model = run(model, { type: "create_element", elementId: `b${i}`, levelId: "L1", kind: "beam", classId: "struct.beam_steel", placement: { kind: "line", start: { x: x * FT, y: start }, end: { x: x * FT, y: end } }, values: { "struct.section": "W10X12" } });
  };
  beam(0, 0, 0, 20 * FT);
  beam(2, 20, 0, 20 * FT);
  middle.forEach(([start, end], i) => beam(1 + 2 * i, 10, start, end));
  return run(model, { type: "create_element", elementId: "deck", levelId: "L1", kind: "slab", classId: "struct.metal_deck", size: { thicknessMm: 38.1 },
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT }, { x: 0, y: 20 * FT }], spanDirectionDeg: 0 },
    values: { "struct.occupancy": "struct.roof_ordinary", "struct.deck_profile": "1.5B", "struct.deck_gauge": "22" } });
}

it("is a deck of its own, not a slab", () => {
  const model = canopy();
  withModelStatePacks(model, () => {
    const chain = elementCategoryChain(model.elements, model.elements.deck!, buildCategoryRegistry());
    expect(chain[0]).toBe("struct.metal_deck");
    expect(chain).not.toContain("arch.slab");
  });
});

it("hands its roof live load to the beams it spans between", () => {
  const model = canopy();
  withModelStatePacks(model, () => {
    const beams = new Map(structuralLoadPath(model).beams.map((b) => [b.id as string, b]));
    const live = (id: string): number => to(beams.get(id)!.startReaction.live, "lbf");
    // 20 psf over a 10 ft strip on a 20 ft beam is 4000 lb, half to each end; an edge beam takes half as much.
    expect(live("b1")).toBeCloseTo(2000, 0);
    expect(live("b0")).toBeCloseTo(1000, 0);
  });
});

it("prints the bare deck note on a structural plan", () => {
  const model = canopy();
  const view: ViewElement = { id: "v" as ViewElement["id"], version: 1, authoredRev: {}, kind: "view", name: "Framing", viewType: "floor_plan", cropMin: { x: -1000, y: -1000 }, cropMax: { x: 8000, y: 8000 }, props: { level: "Canopy", discipline: "structure", scale: 48 } };
  const drawn = { ...model, elements: { ...model.elements, v: view } };
  const text = withModelStatePacks(drawn, () => buildViewScene(drawn, "v").scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" "));
  expect(text).toContain("1.5B");
  expect(text).toContain("MTL DECK");
});

const state = (model: ModelState, values: Record<string, string | number>): ModelState => run(model, { type: "set_element_values", elementIds: ["deck"], values });
const stated = { "struct.deck_self_weight": 2, "struct.deck_superimposed_dead": 8, "struct.deck_allowable_load": 40, "struct.deck_max_span": 10 * FT, "struct.deck_capacity_source": "Synthetic table for this test" };
const check = (model: ModelState) => withModelStatePacks(model, () => metalDeckChecks(model)[0]!);

it("counts its stated weight and superimposed dead load on the beams", () => {
  const dead = (model: ModelState): number => withModelStatePacks(model, () => to(structuralLoadPath(model).beams.find((b) => (b.id as string) === "b1")!.startReaction.dead, "lbf"));
  // 10 psf over the same 200 sq ft as the live load, half to each end, on top of what the beam weighs.
  expect(dead(state(canopy(), stated)) - dead(canopy())).toBeCloseTo(1000, 0);
});

it("checks its total load and span against the stated values, and says what it leaves out", () => {
  expect(check(state(canopy(), stated))).toMatchObject({ status: "ok", totalPsf: 30, spanMm: 10 * FT });
  expect(check(state(canopy(), stated)).why).toBe("Wind uplift and diaphragm shear are not checked.");
  expect(check(state(canopy(), { ...stated, "struct.deck_allowable_load": 25 }))).toMatchObject({ status: "over" });
  expect(check(state(canopy(), { ...stated, "struct.deck_max_span": 8 * FT }))).toMatchObject({ status: "over" });
});

it("is not checked without a source, and never passes on values nobody gave", () => {
  const { "struct.deck_capacity_source": _source, ...unsourced } = stated;
  expect(check(state(canopy(), unsourced))).toMatchObject({ status: "not_checked" });
  expect(check(canopy())).toMatchObject({ status: "not_checked", totalPsf: null });
});

it("does not let a short beam shorten the span where it doesn't reach", () => {
  const model = run(state(canopy(), { ...stated, "struct.deck_max_span": 8 * FT }), { type: "create_element", elementId: "stub", levelId: "L1", kind: "beam", classId: "struct.beam_steel", placement: { kind: "line", start: { x: 5 * FT, y: 0 }, end: { x: 5 * FT, y: 4 * FT } }, values: { "struct.section": "W8X10" } });
  expect(check(model)).toMatchObject({ status: "over", spanMm: 10 * FT });
});

it("keeps all 400 square feet of deck load where the middle support ends halfway", () => {
  const bare = canopy([[0, 10 * FT]]);
  const reactions = (model: ModelState) => withModelStatePacks(model, () => structuralLoadPath(model).beams);
  const loaded = reactions(state(bare, stated));
  const sum = (beams: typeof loaded, kind: "dead" | "live") => beams.reduce((v, b) =>
    v + to(b.startReaction[kind], "lbf") + to(b.endReaction[kind], "lbf"), 0);
  // The two full beams each carry 150 ft², the short beam 100 ft².
  expect(sum(loaded, "live")).toBeCloseTo(8000, 0);
  expect(sum(loaded, "dead") - sum(reactions(bare), "dead")).toBeCloseTo(4000, 0);
  expect(loaded.map(b => Math.round(sum([b], "live"))).sort()).toEqual([2000, 3000, 3000]);
});

it.each([
  ["near", [0, 10], [1250, 1750]],
  ["far", [10, 20], [1750, 1250]],
] as const)("gives each end of an edge beam its own share when the middle support stops at the %s half", (_, [from, to_], ends) => {
  let model = canopy([[from * FT, to_ * FT]]);
  for (const [i, x] of [0, 20].entries()) for (const [j, y] of [0, 20].entries()) {
    model = run(model, { type: "create_level", levelId: `G${i}${j}`, name: `Ground ${i}${j}`, elevationMm: 0 });
    model = run(model, { type: "create_element", elementId: `c${i}${j}`, levelId: `G${i}${j}`, kind: "column", classId: "struct.column_steel", placement: { kind: "point", position: { x: x * FT, y: y * FT } }, size: { x: 100, y: 100 }, topLevelId: "L1" });
  }
  const path = withModelStatePacks(model, () => structuralLoadPath(model));
  for (const [i, id] of ["b0", "b2"].entries()) {
    const beam = path.beams.find((b) => b.id === id)!;
    expect(to(beam.startReaction.live, "lbf")).toBeCloseTo(ends[0], 0);
    expect(to(beam.endReaction.live, "lbf")).toBeCloseTo(ends[1], 0);
    for (const [j, share] of ends.entries()) expect(to(path.columns.find((c) => c.id === `c${i}${j}`)!.load.live, "lbf")).toBeCloseTo(share, 0);
  }
});

it("checks a 250 mm interior break in the middle support even with edge tolerance", () => {
  const interrupted = canopy([[0, 10 * FT], [10 * FT + 250, 20 * FT]]);
  expect(check(state(interrupted, stated))).toMatchObject({ status: "over", spanMm: 20 * FT });
  expect(check(state(canopy([[250, 20 * FT]]), stated))).toMatchObject({ status: "ok", spanMm: 10 * FT });
});

it("distinguishes missing superimposed dead load from a stated zero", () => {
  const { "struct.deck_superimposed_dead": _dead, ...rest } = stated;
  const missing = state(canopy(), rest);
  const zero = state(canopy(), { ...rest, "struct.deck_superimposed_dead": 0 });
  expect(check(missing)).toMatchObject({ status: "not_checked", totalPsf: null, why: expect.stringContaining("superimposed dead") });
  expect(check(zero)).toMatchObject({ status: "ok", totalPsf: 22 });
  const problems = (m: ModelState) => withModelStatePacks(m, () => structuralLoadPath(m).problems.join(" "));
  expect(problems(missing)).toContain("superimposed dead");
  expect(problems(zero)).not.toContain("superimposed dead");
});

it("shares only the canonical flute and gauge a guest needs to draw the deck", () => {
  const copy = (profile: string, gauge: string) => {
    const model = state(canopy(), { ...stated, "struct.deck_profile": profile, "struct.deck_gauge": gauge });
    const guest = withModelStatePacks(model, () => playCopy(model).model);
    const deck = guest.elements.deck;
    if (deck?.kind !== "slab") throw new Error("Missing guest deck");
    return deck.values;
  };
  expect(copy("1.5 b", " 18 ")).toEqual({ "struct.deck_profile": "1.5B", "struct.deck_gauge": "18" });
  expect(copy("1.5B", "project note")).toEqual({ "struct.deck_profile": "1.5B", "struct.deck_gauge": "22" });
  expect(copy("custom profile", "project note")).toEqual({});
});
