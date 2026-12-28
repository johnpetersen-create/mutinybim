/**
 * @jest-environment node
 *
 * `building.ratings`: fire, smoke and sound ratings read the same way (the
 * element, then its type), and a door type swap reports what it loses.
 * Idea #213 (one barrier registry): a wall and a door with fire and sound
 * ratings; a fire-only door swap keeps the fire rating and reports the STC
 * it drops.
 *
 * Fails before the change: `building.ratings` didn't exist, and sound was not
 * a rating kind (only a free-text parameter), so no swap could report it.
 */
import { DEFAULT_SETTINGS, ELEMENT_TYPES_FEATURE, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, runScript, sliceModel, units } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

beforeAll(() => installFirstPartyAddOns());

const empty: ModelState = { modelId: "ratings-script", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const FEATURES = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE, ELEMENT_TYPES_FEATURE];

async function run(body: Parameters<typeof defineScript>[0]["run"]) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["wall", "opening", "element_type"] }, parameters: {}, run: body });
  const out = await runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:building-ratings" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}: ${JSON.stringify(out)}`);
  return Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value])) as Record<string, unknown>;
}

describe("building.ratings", () => {
  it("reads fire and sound on a wall and a door, and a fire-only door swap reports the STC it loses", async () => {
    const reports = await run((ctx) => {
      building.level(ctx, { name: "Level 1", elevation: units.ft(0), id: "L1" });
      ctx.edit({ type: "create_element_type", typeId: "wt-1h-stc50", name: "1 h partition STC 50", forKinds: ["wall"], values: { "arch.fire_resistance": 1, "architecture.acoustic_rating": "STC 50" } });
      ctx.edit({ type: "create_element_type", typeId: "dt-45-stc46", name: "HM door 45 min STC 46", forKinds: ["opening"], values: { "arch.fire_rating": "45 min", "architecture.acoustic_rating": "STC 46" } });
      ctx.edit({ type: "create_element_type", typeId: "dt-45", name: "HM door 45 min", forKinds: ["opening"], values: { "arch.fire_rating": "45 min" } });
      ctx.edit({ type: "create_element_type", typeId: "dt-20-stc40", name: "Wood door 20 min STC 40", forKinds: ["opening"], values: { "arch.fire_rating": "20 min", "architecture.acoustic_rating": "STC 40" } });
      const wall = building.wall(ctx, { id: "w1", level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) }, typeId: "wt-1h-stc50" });
      const door = building.door(ctx, { id: "d1", wall, along: units.ft(6), width: units.in(36), height: units.in(84), typeId: "dt-45-stc46" });
      ctx.report("wall", building.ratings(ctx, wall));
      ctx.report("door", building.ratings(ctx, door));
      ctx.report("fireOnlySwap", building.ratings(ctx, door, { typeId: "dt-45" }));
      ctx.report("lowerSwap", building.ratings(ctx, door, { typeId: "dt-20-stc40" }));
      ctx.report("sameSwap", building.ratings(ctx, door, { typeId: "dt-45-stc46" }));
    });
    const texts = (r: unknown) => Object.fromEntries((r as { ratings: { kind: string; text: string | null }[] }).ratings.map((x) => [x.kind, x.text]));
    expect(texts(reports.wall)).toMatchObject({ fire_resistance: "1-hour", acoustic: "STC 50" });
    expect(texts(reports.door)).toMatchObject({ fire_resistance: "45-minute", acoustic: "STC 46" });

    const swap = reports.fireOnlySwap as { ratings: { kind: string; after: number | null; lost: boolean; lowered: boolean }[]; losses: string[] };
    expect(swap.ratings.find((r) => r.kind === "fire_resistance")).toMatchObject({ after: 0.75, lost: false, lowered: false });
    expect(swap.ratings.find((r) => r.kind === "acoustic")).toMatchObject({ after: null, lost: true });
    expect(swap.losses).toEqual(['Sound transmission class: STC 46 now, none with "HM door 45 min".']);

    expect((reports.lowerSwap as { losses: string[] }).losses).toEqual([
      'Fire resistance: 45-minute now, 20-minute with "Wood door 20 min STC 40".',
      'Sound transmission class: STC 46 now, STC 40 with "Wood door 20 min STC 40".',
    ]);
    expect((reports.sameSwap as { losses: string[] }).losses).toEqual([]);
  });

  it("an instance's own rating outlives the swap, and an unknown type or option is refused in words", async () => {
    const reports = await run((ctx) => {
      building.level(ctx, { name: "Level 1", elevation: units.ft(0), id: "L1" });
      ctx.edit({ type: "create_element_type", typeId: "dt-45", name: "HM door 45 min", forKinds: ["opening"], values: { "arch.fire_rating": "45 min" } });
      const wall = building.wall(ctx, { id: "w1", level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) } });
      const door = building.door(ctx, { id: "d1", wall, along: units.ft(6), width: units.in(36), height: units.in(84), typeId: "dt-45", values: { "architecture.acoustic_rating": "STC 35" } });
      ctx.report("noType", building.ratings(ctx, door, { typeId: null }).losses);
      let missing = "";
      try { building.ratings(ctx, door, { typeId: "nope" }); } catch (e) { missing = (e as Error).message; }
      ctx.report("missing", missing);
      let typo = "";
      try { building.ratings(ctx, door, { typeID: "dt-45" } as never); } catch (e) { typo = (e as Error).message; }
      ctx.report("typo", typo);
    });
    expect(reports.noType).toEqual(["Fire resistance: 45-minute now, none with no type."]);
    expect(reports.missing).toMatch(/No element type "nope"/);
    expect(reports.typo).toMatch(/Unknown building\.ratings option "typeID"/);
  });

  it("compares with a starter type, and refuses a type the swap could not take, an empty typeId and a type passed as the element", async () => {
    const reports = await run((ctx) => {
      building.level(ctx, { name: "Level 1", elevation: units.ft(0), id: "L1" });
      ctx.edit({ type: "create_element_type", typeId: "dt-45-stc46", name: "HM door 45 min STC 46", forKinds: ["opening"], values: { "arch.fire_rating": "45 min", "architecture.acoustic_rating": "STC 46" } });
      ctx.edit({ type: "create_element_type", typeId: "wt-1h", name: "1 h partition", forKinds: ["wall"], values: { "arch.fire_resistance": 1 } });
      const wall = building.wall(ctx, { id: "w1", level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) } });
      const door = building.door(ctx, { id: "d1", wall, along: units.ft(6), width: units.in(36), height: units.in(84), typeId: "dt-45-stc46" });
      ctx.report("starter", building.ratings(ctx, door, { typeId: "architecture.type.door_single_flush_3070" }).losses);
      const refusal = (f: () => unknown) => { try { f(); return ""; } catch (e) { return (e as Error).message; } };
      ctx.report("window", refusal(() => building.ratings(ctx, door, { typeId: "architecture.type.window_fixed_3040" })));
      ctx.report("wallType", refusal(() => building.ratings(ctx, door, { typeId: "wt-1h" })));
      ctx.report("empty", refusal(() => building.ratings(ctx, door, { typeId: "" })));
      ctx.report("typeAsElement", refusal(() => building.ratings(ctx, "wt-1h")));
      ctx.report("nonType", refusal(() => building.ratings(ctx, door, { typeId: wall })));
      ctx.report("noElement", refusal(() => building.ratings(ctx, "nope")));
      // Nothing was retyped.
      ctx.report("typeAfter", ctx.model.get(door).kind === "opening" ? (ctx.model.get(door) as { typeId?: string }).typeId : null);
    });
    expect(reports.starter).toEqual([
      'Fire resistance: 45-minute now, none with "Single flush door 3\'-0\" x 7\'-0\"".',
      'Sound transmission class: STC 46 now, none with "Single flush door 3\'-0\" x 7\'-0\"".',
    ]);
    expect(reports.window).toMatch(/is a window type; d1 is a door/);
    expect(reports.wallType).toMatch(/1 h partition is a type for walls; d1 is a opening/);
    expect(reports.empty).toMatch(/typeId is a type id, or null for no type/);
    expect(reports.typeAsElement).toMatch(/"wt-1h" is a type, not an element/);
    expect(reports.nonType).toMatch(/"w1[^"]*" is a wall, not an element type/);
    expect(reports.noElement).toMatch(/No element "nope" in this read/);
    expect(reports.typeAfter).toBe("dt-45-stc46");
  });

  it("does not substitute a starter for a saved type outside a partial read", async () => {
    const m = twoLevels("ratings-unread-swap");
    const proposed = "architecture.type.door_single_flush_3070";
    m.ok({ type: "create_element_type", typeId: proposed, name: "Saved door", forKinds: ["opening"], values: { "arch.fire_rating": "60 min" } });
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 1500, side: 1, size: { widthMm: 900 }, mark: "D1" });
    const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["opening", "wall"] }, parameters: {}, run(ctx) {
      building.ratings(ctx, "d", { typeId: proposed });
    } });
    await expect(runScript(script, { slice: sliceModel(m.head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:ratings-missing-swap" })).rejects.toThrow(/outside this read/);
  });

  it("refuses, rather than reads as unrated, an element whose type the read left out", async () => {
    const m = twoLevels("ratings-partial");
    m.ok({ type: "create_element_type", typeId: "stc50", name: "Partition STC 50", forKinds: ["wall"], values: { "architecture.acoustic_rating": "STC 50" } });
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", typeId: "stc50", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    const read = async (kinds: string[]) => {
      const script = defineScript({ kind: "layout", reads: { levels: true, kinds }, parameters: {}, run: (ctx) => {
        let message = "";
        try { ctx.report("ratings", building.ratings(ctx, "w").ratings.find((r) => r.kind === "acoustic")?.text ?? null); } catch (e) { message = (e as Error).message; }
        ctx.report("refused", message);
      } });
      const out = await runScript(script, { slice: sliceModel(m.head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:building-ratings-partial" });
      if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
      return Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value])) as Record<string, unknown>;
    };
    const partial = await read(["wall"]);
    expect(partial.refused).toMatch(/w's type "stc50" is outside this read/);
    expect(partial.ratings).toBeUndefined();
    const whole = await read(["wall", "element_type"]);
    expect(whole).toMatchObject({ ratings: "STC 50", refused: "" });
  });
});
