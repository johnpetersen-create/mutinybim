/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #218: plants beside a path, and mulch for beds. Every spacing, plant and depth is made up for the test. */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, pathPoints, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, civil, defineScript, runScript, sliceModel, units, type CivilMulchSpec, type CivilPlantingAlongSpec, type ScriptContext, type ScriptDefinition } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/planting-along";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "planting-along", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<unknown[]> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  const out = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:planting-along" }));
  return (out.report ?? []).map((r) => r.value);
}
const { m, mm } = units;
const p = (x: number, y: number) => ({ x: m(x), y: m(y) });
const make = (body: (ctx: ScriptContext, level: string) => void) => run(defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) { body(ctx, building.level(ctx, { name: "Site", elevation: m(10), buildingStory: false })); ctx.report("Done", true); },
}));
const spec = (level: string, more: Partial<CivilPlantingAlongSpec> = {}): CivilPlantingAlongSpec => ({
  name: "row", level, path: [p(0, 0), p(10, 0)], side: "left", offset: m(1), spacing: m(3), ground: "level", plant: { species: "ornamental_grass", mark: "OG" }, ...more,
});

describe("pathPoints", () => {
  const straight = { path: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }], sides: ["left", "right"] as const, offsetMm: 1000, spacingMm: 3000, endSetbackMm: 0, maxPoints: 100 };
  const places = (s: Parameters<typeof pathPoints>[0]) => {
    const r = pathPoints(s);
    if (!r.ok) throw new Error(r.problem);
    return r.points;
  };
  it("shares the length left over between the ends", () => {
    // 10 m holds 3 gaps of 3 m. The 1 m left over is 0.5 m at each end.
    expect(places(straight).map((q) => [q.side, q.number, q.at.x, q.at.y])).toEqual([
      ["left", 1, 500, 1000], ["left", 2, 3500, 1000], ["left", 3, 6500, 1000], ["left", 4, 9500, 1000],
      ["right", 1, 500, -1000], ["right", 2, 3500, -1000], ["right", 3, 6500, -1000], ["right", 4, 9500, -1000],
    ]);
  });
  it("gives the same places for the path walked the other way", () => {
    const bent = { ...straight, path: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 16_000, y: 8000 }] };
    const key = (list: ReturnType<typeof places>) => list.map((q) => `${q.at.x},${q.at.y}`).sort();
    expect(key(places({ ...bent, path: [...bent.path].reverse() }))).toEqual(key(places(bent)));
  });
  it("marks a place that a bend brings too near the path", () => {
    const hairpin = places({ ...straight, sides: ["left"], path: [{ x: 0, y: 0 }, { x: 10_000, y: 0 }, { x: 10_000, y: 1500 }, { x: 0, y: 1500 }] });
    expect(hairpin.some((q) => q.nearPath)).toBe(true);
    expect(places(straight).some((q) => q.nearPath)).toBe(false);
  });
  it.each([
    [{ path: [{ x: 0, y: 0 }] }, /two or more/], [{ path: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }, /same place/], [{ offsetMm: 0 }, /offset/], [{ spacingMm: 0 }, /spacing/],
    [{ endSetbackMm: -1 }, /negative/], [{ endSetbackMm: 5001 }, /shorter/], [{ maxPoints: 7 }, /8 places/],
  ])("refuses %j", (more, words) => {
    expect(pathPoints({ ...straight, ...more })).toMatchObject({ ok: false, problem: expect.stringMatching(words) });
  });
});

describe("civil.plantingAlong", () => {
  it("runs its example: the bench and the missing ground stay empty, and a second run plants nothing", async () => {
    const [left, planted, mulch] = await run(example) as [string[], { placed: number; mix: string[]; placedByASecondRun: number }, unknown];
    expect(left.filter((s) => s.includes("excluded"))).toEqual(["path-row-right-3: excluded"]);
    expect(left.filter((s) => s.includes("no_ground")).length).toBeGreaterThan(0);
    // 110 ft of path, less 5 ft at each end, holds 11 places a side.
    expect(planted.placed).toBe(22 - left.length);
    expect(planted.placedByASecondRun).toBe(0);
    // 20 ft x 9 ft x 3 in. is 45 cu ft, or 1.67 cu yd.
    expect(mulch).toEqual({ cubicYards: 1.67, toOrder: 1.83 });
  });

  it("changes nothing until asked, then stands each plant on the ground", async () => {
    await make((ctx, level) => {
      const spots = [[-5, -5, 10], [15, -5, 12], [15, 5, 12], [-5, 5, 10]].map(([x = 0, y = 0, z = 0], i) => civil.spotElevation(ctx, { id: `s${i}`, role: "grade", basis: "design", level, x: m(x), y: m(y), elevation: m(z) }));
      const surface = civil.buildGradingSurface(ctx, { name: "Ground", role: "proposed", level, featureLineIds: [], spotElevationIds: spots });
      const row = spec(level, { ground: { surface } });
      expect(civil.plantingAlong(ctx, row)).toMatchObject({ open: 4, created: [] });
      expect(ctx.model.find("row-left-1")).toBeUndefined();
      expect(civil.plantingAlong(ctx, { ...row, create: true }).created).toHaveLength(4);
      // The ground rises 0.1 m for each metre east, from the level at x = -5 m.
      expect(ctx.model.find("row-left-1")).toMatchObject({ position: { x: 500, y: 1000 }, offsetMm: 550, classId: "civil.plant" });
      expect(ctx.model.find("row-left-4")).toMatchObject({ position: { x: 9500, y: 1000 }, offsetMm: 1450 });
      // The same row on the level is a different one: its plants would be in the air.
      expect(civil.plantingAlong(ctx, spec(level)).outOfPlace).toHaveLength(4);
    });
  });

  it("leaves a moved plant alone: it is named, and a new run is refused whole", async () => {
    await make((ctx, level) => {
      civil.plantingAlong(ctx, spec(level, { create: true }));
      ctx.edit({ type: "move_elements", ids: ["row-left-2"], delta: { x: 0, y: 700 } });
      expect(civil.plantingAlong(ctx, spec(level)).outOfPlace).toEqual(["row-left-2"]);
      expect(() => civil.plantingAlong(ctx, spec(level, { create: true }))).toThrow(/row-left-2.*moved them on purpose.*Nothing was placed/);
      expect(ctx.model.find("row-left-2")).toMatchObject({ position: { x: 3500, y: 1700 } });
      // A shorter path still has the first place, and none of the others.
      expect(civil.plantingAlong(ctx, spec(level, { path: [p(0, 0), p(4, 0)] })).outOfPlace).toEqual(["row-left-2", "row-left-3", "row-left-4"]);
    });
  });

  it("keeps clear of a plant that is already there, and fills a gap with the same plant", async () => {
    await make((ctx, level) => {
      const palm = civil.plant(ctx, { level, species: "foxtail_palm", at: p(3.5, 2), mark: "FP" });
      expect(civil.plantingAlong(ctx, spec(level)).places.map((q) => q.takenBy ?? q.status)).toEqual(["open", palm.id, "open", "open"]);
      const { plant: _plant, ...rest } = spec(level);
      const mixed: CivilPlantingAlongSpec = { ...rest, side: "right", mix: [{ plant: { species: "ornamental_grass", mark: "A" }, weight: 1 }, { plant: { species: "tropical_shrub", mark: "B" }, weight: 1 }] };
      const first = civil.plantingAlong(ctx, { ...mixed, create: true });
      ctx.edit({ type: "delete_elements", ids: ["row-right-3"], policy: "disconnect" });
      const second = civil.plantingAlong(ctx, { ...mixed, create: true });
      expect(second.created).toEqual(["row-right-3"]);
      expect(second.places.map((q) => q.plant)).toEqual(first.places.map((q) => q.plant));
    });
  });

  it.each([
    [{ side: "up" }, /"left", "right" or "both"/], [{ name: "--" }, /letter or a digit/], [{ offset: mm(0) }, /offset must be more than 0/], [{ ground: { surface: "nope" } }, /no surface "nope"/],
    [{ ground: undefined }, /ground is "level"/], [{ gap: 1 }, /gap/], [{ maxPlants: 3 }, /more than 3.*Nothing was placed/], [{ exclusions: [[p(0, 0), p(1, 0)]] }, /three or more corners/],
  ])("refuses %j and leaves the model as it was", async (more, words) => {
    await make((ctx, level) => {
      expect(() => civil.plantingAlong(ctx, { ...spec(level), create: true, ...(more as object) })).toThrow(words);
      expect(ctx.model.find("row-left-1")).toBeUndefined();
    });
  });
});

describe("civil.mulch", () => {
  it("takes out holes, adds beds up and refuses what it can't measure", async () => {
    await make((ctx, level) => {
      const bed = civil.groundcover(ctx, { level, id: "bed", species: "Mulch", points: [p(0, 0), p(4, 0), p(4, 5), p(0, 5)] });
      ctx.edit({ type: "set_element_placement", elementId: bed, placement: { kind: "area", levelId: level, outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 5000 }, { x: 0, y: 5000 }], holes: [[{ x: 1000, y: 1000 }, { x: 3000, y: 1000 }, { x: 3000, y: 2000 }, { x: 1000, y: 2000 }]], offsetMm: 0, vertical: "top" } });
      const second = civil.groundcover(ctx, { level, id: "bed-2", species: "Mulch", points: [p(10, 0), p(12, 0), p(12, 1), p(10, 1)] });
      const got = civil.mulch(ctx, { beds: [bed, second], depth: mm(100), extra: 0.1 });
      expect(got.beds.map((b) => Number(b.areaM2.toFixed(6)))).toEqual([18, 2]);
      expect([got.volumeM3, got.withExtraM3].map((v) => Number(v.toFixed(6)))).toEqual([2, 2.2]);
      const ask = (more: object) => () => civil.mulch(ctx, { beds: [bed], depth: mm(100), ...more } as CivilMulchSpec);
      expect(ask({ depth: mm(0) })).toThrow(/more than 0/);
      expect(ask({ beds: [] })).toThrow(/one or more/);
      expect(ask({ beds: [bed, bed] })).toThrow(/twice/);
      expect(ask({ beds: ["none"] })).toThrow(/no element "none"/);
      expect(ask({ extra: 2 })).toThrow(/0 to 1/);
    });
  });
  it("is found by what people ask", () => {
    expect(searchReference("mulch volume", 5).map((h) => h.name)).toContain("civil.mulch");
    expect(searchReference("plants along a path", 5).map((h) => h.name)).toContain("civil.plantingAlong");
  });
});
