/**
 * @jest-environment node
 *
 * civil.plantingLayout: a preview changes nothing, `create` places schedule-ready plants on stable ids, a second
 * run adds none, and a layout that would strand an earlier one is refused.
 */
import { DEFAULT_SETTINGS, type ModelState, type PartInstance, type Revision } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK, evaluateLandscaping } from "@permitzip/bim-pack-civil";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checkScriptOutput, checkScriptSource, kitExample, civil, defineScript, runScript, sliceModel, units, type CivilPlantingLayout, type CivilPlantingLayoutSpec, type ScriptContext } from "../src";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const { features } = serverProtocol();
const set = PackSet.create([CIVIL_PACK]);
let n = 0;

async function apply(start: ModelState | null, run: (ctx: ScriptContext) => void): Promise<ModelState> {
  const modelId = start?.modelId ?? `planting-${++n}`;
  bindModelPacks(modelId, set);
  const from: ModelState = start ?? { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { run(ctx); ctx.report("done", true); } });
  const out = await runScript(script, { slice: sliceModel(from, script.manifest.reads, [], features), scriptHash: `sha256:${modelId}`, values: {}, packs: set });
  if (out.kind !== "edits") return from;
  let after: ModelState | null = null;
  const checked = withPackSet(set, () => checkScriptOutput(from, out, { features, onAfterEdits: (m) => { after = m; } }));
  if (!checked.ok || !after) throw new Error(`script refused: ${JSON.stringify(checked).slice(0, 800)}`);
  return after;
}

/** A 16 x 12 ft landscape bed zone on L1. */
function zoneBed(ctx: ScriptContext): void {
  building.level(ctx, { name: "Level 1", elevation: ft(0), id: "L1" });
  const p = (x: number, y: number) => ({ x: x * 304.8, y: y * 304.8 });
  ctx.edit({ type: "create_zone", zoneId: "bed", name: "Entry bed", purpose: "civil.landscape_bed", outline: { levelId: "L1", outline: [p(0, 0), p(16, 0), p(16, 12), p(0, 12)] } });
}
const spec = { bed: "bed", plant: { species: "ornamental_grass", mark: "MC" }, spacing: ft(4), edgeSetback: ft(2), pattern: "square" } satisfies CivilPlantingLayoutSpec;
const grass = (model: ModelState): PartInstance[] => Object.values(model.elements).filter((el): el is PartInstance => el.kind === "part" && el.id.startsWith("bed-ornamental-grass-"));

describe("civil.plantingLayout", () => {
  it("previews by default: every place, and no plant", async () => {
    let r: CivilPlantingLayout | undefined;
    const model = await apply(null, (ctx) => { zoneBed(ctx); r = civil.plantingLayout(ctx, spec); });
    expect(r).toMatchObject({ count: 12, open: 12, taken: 0, created: [], outOfPlace: [] });
    expect(r?.spacingMm).toBeCloseTo(1219.2, 6);
    expect(r?.places[0]).toEqual({ id: "bed-ornamental-grass-r1c1", row: 1, column: 1, xMm: 609.6, yMm: 609.6, status: "open" });
    expect(grass(model)).toHaveLength(0);
  });

  it("places schedule-ready plants, and a later run places none", async () => {
    const planted = await apply(null, (ctx) => { zoneBed(ctx); civil.plantingLayout(ctx, { ...spec, create: true, schedule: { container: "#3 Cont." } }); });
    expect(grass(planted)).toHaveLength(12);
    expect(evaluateLandscaping(planted).plantSchedule).toMatchObject([{ botanicalName: "Muhlenbergia capillaris", commonName: "Pink Muhly Grass", category: "shrub", container: "#3 Cont.", quantity: 12 }]);
    let r: CivilPlantingLayout | undefined;
    const again = await apply(planted, (ctx) => { r = civil.plantingLayout(ctx, { ...spec, create: true }); });
    expect(r).toMatchObject({ count: 12, open: 0, taken: 12, created: [], outOfPlace: [] });
    expect(grass(again)).toHaveLength(12);
  });

  it("puts back only what was deleted, and leaves room beside a plant someone else placed", async () => {
    const planted = await apply(null, (ctx) => {
      zoneBed(ctx);
      civil.plant(ctx, { species: "foxtail_palm", level: "L1", at: at(2, 3), id: "palm" });
      const r = civil.plantingLayout(ctx, { ...spec, create: true });
      expect(r.places.filter((p) => p.status === "taken").map((p) => [p.id, p.takenBy])).toEqual([["bed-ornamental-grass-r1c1", "palm"], ["bed-ornamental-grass-r2c1", "palm"]]);
    });
    expect(grass(planted)).toHaveLength(10);
    await apply(planted, (ctx) => {
      ctx.edit({ type: "delete_elements", ids: ["bed-ornamental-grass-r3c4"], policy: "refuse" });
      expect(civil.plantingLayout(ctx, { ...spec, create: true }).created).toEqual(["bed-ornamental-grass-r3c4"]);
    });
  });

  it("refuses to strand an earlier layout, and lets a second one under another name fill what is free", async () => {
    const planted = await apply(null, (ctx) => { zoneBed(ctx); civil.plantingLayout(ctx, { ...spec, create: true }); });
    await apply(planted, (ctx) => {
      const wider = { ...spec, spacing: ft(6) };
      expect(civil.plantingLayout(ctx, wider).outOfPlace.length).toBeGreaterThan(0);
      expect(() => civil.plantingLayout(ctx, { ...wider, create: true })).toThrow(/earlier "ornamental-grass" layout/);
      const other = civil.plantingLayout(ctx, { ...spec, name: "Second", create: true });
      expect(other).toMatchObject({ name: "second", created: [], taken: 12 });
    });
  });

  it("finds a plant moved to another level, and refuses rather than reuse its id", async () => {
    const planted = await apply(null, (ctx) => { zoneBed(ctx); building.level(ctx, { name: "Level 2", elevation: ft(12), id: "L2" }); civil.plantingLayout(ctx, { ...spec, create: true }); });
    const id = "bed-ornamental-grass-r2c2";
    const moved = (change: object): ModelState => ({ ...planted, elements: { ...planted.elements, [id]: { ...planted.elements[id], ...change } as PartInstance } });
    // The same place in plan, a level up. Then a part with the id that is no longer a plant.
    for (const model of [moved({ levelId: "L2" }), moved({ typeId: "bench", classId: "civil.bench" })]) {
      await apply(model, (ctx) => {
        expect(civil.plantingLayout(ctx, spec)).toMatchObject({ outOfPlace: [id], open: 1 });
        expect(() => civil.plantingLayout(ctx, { ...spec, create: true })).toThrow(new RegExp(`out of place in this one \\(${id}\\).*Nothing was placed`));
      });
    }
    await apply(planted, (ctx) => expect(civil.plantingLayout(ctx, { ...spec, create: true })).toMatchObject({ outOfPlace: [], created: [], taken: 12 }));
  });

  it("scatters by a seed, places nothing twice and refills only what was deleted", async () => {
    const scattered = { ...spec, scatter: { distance: ft(1), seed: 11 }, create: true } satisfies CivilPlantingLayoutSpec;
    let first = 0;
    const planted = await apply(null, (ctx) => { zoneBed(ctx); first = civil.plantingLayout(ctx, scattered).created.length; });
    expect(grass(planted)).toHaveLength(first);
    await apply(planted, (ctx) => {
      expect(() => civil.plantingLayout(ctx, { ...scattered, scatter: null as unknown as typeof scattered.scatter })).toThrow(/scatter/);
      expect(civil.plantingLayout(ctx, scattered)).toMatchObject({ created: [], outOfPlace: [], taken: first });
      const id = grass(planted)[0]!.id;
      ctx.edit({ type: "delete_elements", ids: [id], policy: "refuse" });
      expect(civil.plantingLayout(ctx, scattered).created).toEqual([id]);
    });
    await apply(planted, (ctx) => expect(() => civil.plantingLayout(ctx, { ...scattered, scatter: { distance: ft(1), seed: 12 } })).toThrow(/out of place/));
  });

  it("refuses a zone that isn't a landscape bed", async () => {
    await apply(null, (ctx) => {
      zoneBed(ctx);
      const p = (x: number, y: number) => ({ x: x * 304.8, y: y * 304.8 });
      for (const [zoneId, purpose] of [["lot", "civil.parcel"], ["fz", "fire_area"]] as const) {
        ctx.edit({ type: "create_zone", zoneId, name: zoneId, purpose, outline: { levelId: "L1", outline: [p(0, 0), p(16, 0), p(16, 12), p(0, 12)] } });
        for (const create of [false, true]) expect(() => civil.plantingLayout(ctx, { ...spec, bed: zoneId, create })).toThrow(/isn't a landscape bed.*civil\.landscape_bed/);
      }
    });
  });

  it("rejects placement and misspelled schedule options passed through variables before preview or creation", async () => {
    const model = await apply(null, (ctx) => {
      zoneBed(ctx);
      civil.groundcover(ctx, { level: "L1", id: "other", points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)] });
      const plant = { ...spec.plant, onSlab: "other" };
      const schedule = { container: "#3 Cont.", botancialName: "test" };
      for (const create of [false, true]) {
        expect(() => civil.plantingLayout(ctx, { ...spec, plant, create })).toThrow(/plantingLayout\.plant option "onSlab"/);
        for (const extra of [{ at: at(1, 1) }, { level: "L1" }, { id: "chosen" }]) {
          const supplied = { ...spec.plant, ...extra };
          expect(() => civil.plantingLayout(ctx, { ...spec, plant: supplied, create })).toThrow(/plantingLayout\.plant option/);
        }
        expect(() => civil.plantingLayout(ctx, { ...spec, schedule, create })).toThrow(/plantingLayout\.schedule option "botancialName".*botanicalName/);
      }
      expect(civil.plantingLayout(ctx, spec).open).toBe(12);
      civil.plant(ctx, { ...plant, level: "L1", at: at(2, 2), id: "single" });
    });
    expect(grass(model)).toHaveLength(0);
    expect(model.elements.single).toMatchObject({ kind: "part", host: { kind: "slab", elementId: "other" } });
  });

  it("leaves out a slab's holes and stands the plants on the slab", async () => {
    const model = await apply(null, (ctx) => {
      building.level(ctx, { name: "Level 1", elevation: ft(0), id: "L1" });
      civil.groundcover(ctx, { level: "L1", id: "bed", points: [at(0, 0), at(16, 0), at(16, 12), at(0, 12)], holes: [[at(5, 5), at(7, 5), at(7, 7), at(5, 7)]] });
      expect(civil.plantingLayout(ctx, { ...spec, create: true })).toMatchObject({ count: 11 });
      expect(() => civil.plantingLayout(ctx, { ...spec, height: ft(1) })).toThrow(/stand on its top/);
    });
    expect(grass(model)[0]?.host).toMatchObject({ kind: "slab", elementId: "bed" });
  });

  it("refuses too many plants, a palm with no category, a hedge, an unknown bed and a bare number", async () => {
    await apply(null, (ctx) => {
      zoneBed(ctx);
      const trying = (over: object) => () => civil.plantingLayout(ctx, { ...spec, ...over });
      expect(trying({ maxPlants: 11 })).toThrow(/more than 11 plants fit.*Nothing was placed/);
      expect(trying({ maxPlants: 5000 })).toThrow(/1 to 2000/);
      expect(trying({ plant: { species: "royal_palm" } })).toThrow(/schedule.category/);
      expect(trying({ plant: { species: "royal_palm", plantHeight: ft(3) }, schedule: { category: "ornamental_tree" } })).toThrow(/doesn't take plantHeight/);
      expect(trying({ plant: { species: "clipped_hedge" } })).toThrow(/continuous run/);
      expect(trying({ bed: "nowhere" })).toThrow(/no element "nowhere"/);
      expect(trying({ bed: "L1" })).toThrow(/landscape bed zone/);
      expect(trying({ spacing: 4 })).toThrow(/length with a unit/);
      expect(trying({ spacing: ft(0) })).toThrow(/more than zero/);
      expect(trying({ pattern: "hex" })).toThrow(/square.*triangular/);
      expect(trying({ exclusions: [[at(0, 0), at(1, 1)]] })).toThrow(/exclusion 1/);
      expect(trying({ colour: "red" })).toThrow(/colour/);
    });
  });

  const mixed = (over: Partial<CivilPlantingLayoutSpec> = {}): CivilPlantingLayoutSpec => ({
    bed: "bed", spacing: ft(4), edgeSetback: ft(2), pattern: "square", groupSize: 2,
    mix: [
      { plant: { species: "ornamental_grass", mark: "MC" }, weight: 50 },
      { plant: { species: "tropical_shrub", mark: "TS" }, weight: 25 },
      { plant: { species: "ornamental_grass", plantHeight: ft(1.5), mark: "LG" }, weight: 25, schedule: { botanicalName: "Liriope muscari", commonName: "Lilyturf" } },
    ],
    ...over,
  });

  it("shares the places of a mix by weight, and schedules each plant", async () => {
    let r: CivilPlantingLayout | undefined;
    const planted = await apply(null, (ctx) => { zoneBed(ctx); r = civil.plantingLayout(ctx, mixed({ create: true })); });
    // 12 places at 50/25/25.
    expect(r?.mix).toEqual([{ plant: "MC", count: 6, open: 6 }, { plant: "TS", count: 3, open: 3 }, { plant: "LG", count: 3, open: 3 }]);
    expect(r?.name).toBe("mix");
    expect(new Set(r?.created).size).toBe(12);
    const rows = evaluateLandscaping(planted).plantSchedule.map((row) => [row.botanicalName, row.quantity, row.elementIds.length]);
    expect(rows).toEqual(expect.arrayContaining([["Muhlenbergia capillaris", 6, 6], ["Liriope muscari", 3, 3]]));
    // A second run has nothing to do, and fills a gap with the plant that is missing.
    const id = r?.places.find((p) => p.plant === "LG")?.id ?? "";
    let again: CivilPlantingLayout | undefined;
    await apply(planted, (ctx) => { again = civil.plantingLayout(ctx, mixed({ create: true })); });
    const retry = (over: Partial<CivilPlantingLayoutSpec>) => apply(planted, (ctx) => { civil.plantingLayout(ctx, mixed(over)); });
    await expect(retry({ mix: mixed().mix?.map((k) => ({ ...k, schedule: { category: "invalid" as never } })) ?? [] })).rejects.toThrow(/Plant category is one of/);
    await expect(retry({ groupSize: 0 })).rejects.toThrow(/group size/);
    await expect(retry({ mix: mixed().mix?.map((k) => ({ ...k, weight: 0 })) ?? [] })).rejects.toThrow(/weight/);
    await expect(retry({ mix: mixed().mix?.map((k) => ({ ...k, plant: { ...k.plant, mark: " " } })) ?? [] })).rejects.toThrow(/nonempty name/);
    await expect(retry({ mix: mixed().mix?.map((k) => ({ ...k, plant: { ...k.plant, plantHeight: ft(-1) } })) ?? [] })).rejects.toThrow(/positive/);
    expect(again).toMatchObject({ open: 0, created: [] });
    await apply(planted, (ctx) => { ctx.edit({ type: "delete_elements", ids: [id], policy: "refuse" }); again = civil.plantingLayout(ctx, mixed({ create: true })); });
    expect(again?.created).toEqual([id]);
    expect(again?.places.find((p) => p.id === id)?.plant).toBe("LG");
  });

  it.each([
    [{ mix: undefined }, /give plant for one plant, or mix for several/],
    [{ plant: { species: "ornamental_grass" as const } }, /give plant for one plant, or mix for several/],
    [{ schedule: { container: "#3" } }, /give each plant its own schedule/],
    [{ spacing: ft(12) }, /places are too few for this mix/],
    [{ mix: [{ plant: { species: "ornamental_grass" as const }, weight: 1 }, { plant: { species: "ornamental_grass" as const }, weight: 1 }] }, /each kind needs its own name/],
    [{ mix: [{ plant: { species: "ornamental_grass" as const, mark: "A" }, weight: 9 }, { plant: { species: "ornamental_grass" as const, mark: "B" }, weight: 1, atLeast: 5 }] }, /B gets 1 of at least 5/],
  ])("refuses a mix it can't plant: %#", async (over, message) => {
    await expect(apply(null, (ctx) => { zoneBed(ctx); civil.plantingLayout(ctx, mixed({ create: true, ...over } as Partial<CivilPlantingLayoutSpec>)); })).rejects.toThrow(message);
  });
});

it("checks the published planting mix with an explicit scatter specification", () => {
  const example = kitExample("planting-mix");
  if (!example) throw new Error("Missing planting mix example");
  expect(example.source).toContain("layout: CivilPlantingLayoutSpec");
  expect(checkScriptSource(example.source)).toEqual([]);
});
