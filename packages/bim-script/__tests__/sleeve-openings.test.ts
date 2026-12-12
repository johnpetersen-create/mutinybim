/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  hostVoidsOf,
  planGapsOf,
  ELEMENTS_CORE_FEATURE,
  ELEMENTS_CREATE_FEATURE,
  WALLS_TOP_CONSTRAINT_FEATURE,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units } from "../src";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const center = point(2000, 1500);

async function apply(model: ModelState, run: (ctx: Parameters<typeof building.floorOpening>[0]) => void) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["wall", "slab", "opening"] }, parameters: {}, run });
  const out = await runScript(script, {
    slice: sliceModel(model, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE]),
    values: {},
    scriptHash: "sha256:sleeve-openings",
  });
  if (out.kind !== "edits") throw new Error("Expected opening edits");
  withUpgradePolicy(() => true, () => {
    for (const batch of out.batches) {
      const result = executeCommand(model, batch);
      if (!result.ok) throw new Error(result.error.message);
      model = { ...result.model, revision: (model.revision + 1) as Revision };
    }
  });
  return model;
}

describe("service openings on existing hosts", () => {
  let initial: ModelState;
  let wall: string;
  beforeAll(async () => {
    installFirstPartyAddOns();
    initial = await apply({ modelId: "sleeve", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, (ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      wall = building.wall(ctx, { level, from: point(0, 0), to: point(6000, 0), height: units.mm(3000), thickness: units.mm(200) });
      building.floor(ctx, {
        id: "deck", level, thickness: units.mm(150), spanDirectionDeg: 90,
        points: [point(0, 0), point(6000, 0), point(6000, 5000), point(0, 5000)],
        holes: [[point(500, 500), point(1000, 500), point(1000, 1000), point(500, 1000)]],
      });
    });
  });

  it("slices the chord of a circular wall bore at the plan cut", async () => {
    const result = await apply(initial, (ctx) => {
      const cut = { wall, along: units.mm(2500), sill: units.mm(900), diameter: units.mm(200) };
      expect(() => building.wallOpening(ctx, { ...cut, width: units.mm(50) })).toThrow(/diameter/);
      building.wallOpening(ctx, cut);
    });
    expect(hostVoidsOf(result.elements, wall)[0]?.profile).toHaveLength(64);
    const gap = (z: number) => planGapsOf(result.elements, wall, z)[0]!;
    expect(gap(1000).b - gap(1000).a).toBeCloseTo(200, 2);
    expect(gap(1080).b - gap(1080).a).toBeCloseTo(120, 0);
    expect(gap(1110)).toBeUndefined();
  });

  it("retains the stair void and first sleeve when a second opening is cut in one script", async () => {
    const result = await apply(initial, (ctx) => {
      expect(building.floorOpening(ctx, { floor: "deck", center, diameter: units.mm(150) })).toBe("deck");
      building.floorOpening(ctx, { floor: "deck", center: point(4000, 3000), width: units.mm(400), depth: units.mm(200) });
      building.wallOpening(ctx, { id: "wall-cut", wall, along: units.mm(2500), sill: units.mm(1800), width: units.mm(200), height: units.mm(250) });
    });
    expect(result.elements["wall-cut"]).toMatchObject({
      kind: "opening", hostId: wall, openingType: "opening", offset: 2500, width: 200, height: 250,
      values: { "opening.sill_mm": 1800 },
    });
    const floor = result.elements.deck;
    const original = initial.elements.deck;
    if (floor?.kind !== "slab" || original?.kind !== "slab" || floor.placement?.kind !== "area" || original.placement?.kind !== "area") throw new Error("Missing deck");
    const holes = floor.placement.holes!;
    expect(holes).toHaveLength(3);
    expect(original.placement.holes).toHaveLength(1);
    expect(holes[0]).toEqual(original.placement.holes![0]);
    expect(floor.placement.outline).toEqual(original.placement.outline);
    expect(floor.placement.spanDirectionDeg).toBe(90);
    const bore = holes[1]!;
    expect(bore.length).toBeGreaterThan(8);
    for (const [i, a] of bore.entries()) {
      const b = bore[(i + 1) % bore.length]!;
      const chordDistance = Math.abs((a.x - 2000) * (b.y - 1500) - (a.y - 1500) * (b.x - 2000)) / Math.hypot(b.x - a.x, b.y - a.y);
      expect(chordDistance).toBeCloseTo(75, 1);
    }
    expect(holes[2]).toEqual(expect.arrayContaining([{ x: 3800, y: 2900 }, { x: 4200, y: 3100 }]));
  });

  it("rejects ambiguous or incomplete sizes and wrong host kinds", async () => {
    await apply(initial, (ctx) => {
      const cut = { floor: "deck", center, diameter: units.mm(150) };
      expect(() => building.floorOpening(ctx, { ...cut, width: units.mm(50) })).toThrow(/diameter/i);
      expect(() => building.floorOpening(ctx, { ...cut, diameter: units.mm(0) })).toThrow(/positive/i);
      expect(() => building.floorOpening(ctx, { ...cut, floor: wall })).toThrow(/slab/i);
      expect(() => building.wallOpening(ctx, { wall, along: units.mm(600), width: units.mm(120) })).toThrow(/height/i);
      building.floorOpening(ctx, cut);
    });
  });
});
