/**
 * @jest-environment node
 *
 * #2290 in the kit: `building.stackFloors` stacks bands of storeys from a plan
 * outline into ordinary slabs in a group of their own, insets a tower band,
 * refuses an outline that crosses itself and a group that already holds an
 * option, and reports the fit in a parcel's zoning envelope without trimming.
 * `civil.massingFit` checks an option drawn by hand the same way.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, gatedRecordFeatures, insetPlanOutline, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "@permitzip/bim-pack-civil";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, civil, defineScript, runScript, searchReference, sliceModel, units, type StackedOption } from "../src";

const FT = 304.8;
const ft = units.ft;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [xy(x0, y0), xy(x1, y0), xy(x1, y1), xy(x0, y1)];
const set = PackSet.create([CIVIL_PACK]);
const sf = (m: { kind: string } | null | undefined) => (m ? Math.round(units.in_(m as never, "ft2")) : null);
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

let n = 0;
async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, seed: readonly Command[] = []) {
  const modelId = `massing-kit-${++n}`;
  bindModelPacks(modelId, set);
  let start: ModelState = { modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of seed) {
    const result = withUpgradePolicy(() => true, () => executeCommand(start, command));
    if (!result.ok) throw new Error(result.error.message);
    start = result.model;
  }
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  return await runScript(script, { slice: sliceModel(start, reads, [], FEATURES), values: {}, scriptHash: `sha256:${modelId}`, packs: set });
}

async function refusal(body: (ctx: Ctx) => void): Promise<string> {
  try {
    await run(body);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return "not refused";
}

/** A 200 × 120 ft lot storing FAR 2, its setback zone 10..190 × 15..100 ft. */
function lot(ctx: Ctx) {
  const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  civil.siteZone(ctx, { id: "lot", name: "Lot M", purpose: "civil.parcel", level, outline: rect(0, 0, 200, 120) });
  civil.siteZone(ctx, { id: "lot-setback", name: "Lot M setbacks", purpose: "civil.setback", level, outline: rect(10, 15, 190, 100) });
  civil.setZoningRequirements(ctx, "lot", { maxFar: 2 });
  return level;
}
const controls = {
  maxHeight: { value: ft(75), source: "Test table, height", verified: true },
  maxFar: { fromParcel: true as const, verified: true },
  maxCoveragePct: { value: 60, source: "Test table, coverage", verified: true },
};

describe("massing options in the kit (#2290)", () => {
  it("keeps high floors at their real elevations and fits every generated label", async () => {
    await run(ctx => {
      const level = lot(ctx);
      const stacked = building.stackFloors(ctx, {
        outline: rect(15, 18, 185, 98), level, group: "high", groupName: "A".repeat(120),
        bands: [{ storeys: 34, use: "office".repeat(20), floorToFloor: units.mm(3000) }], envelope: { parcel: "lot", controls },
      });
      expect(stacked.storeys).toBe(34);
      expect(units.in_(stacked.height, "mm")).toBe(102000);
      expect(ctx.model.get(stacked.roofId ?? "")).toMatchObject({ placement: { offsetMm: 102000 } });
      expect(stacked.envelope).toBe("outside");
    });
  });

  it("stacks bands into slabs with their use, a roof on top, and an inset tower", async () => {
    let option: StackedOption | undefined;
    const out = await run((ctx) => {
      const level = lot(ctx);
      option = building.stackFloors(ctx, {
        outline: rect(15, 18, 185, 98), level, group: "opt-tower", groupName: "Podium and tower",
        bands: [{ storeys: 2, use: "retail", floorToFloor: ft(16) }, { storeys: 5, use: "residential", floorToFloor: ft(11), inset: ft(25) }],
        target: units.of("area", 45_000, "ft2"),
        envelope: { parcel: "lot", controls },
      });
    });
    expect(out.kind).toBe("edits");
    const o = option!;
    expect(o.storeys).toBe(7);
    expect(o.slabIds).toHaveLength(7);
    expect(o.roofId).not.toBeNull();
    expect(o.bands.map((b) => [b.use, b.storeys, sf(b.floorArea)])).toEqual([["retail", 2, 13_600], ["residential", 5, 3_600]]);
    expect(sf(o.grossArea)).toBe(2 * 13_600 + 5 * 3_600);
    expect(units.in_(o.height, "ft")).toBeCloseTo(32 + 55);
    expect(o.target).toMatchObject({ met: true });
    // 87 ft is 12 ft over the 75 ft cap: reported, not trimmed.
    expect(o.envelope).toBe("outside");
    expect(o.breaches.map((b) => b.control)).toEqual(["height"]);
    expect(units.in_(o.breaches[0]!.over!, "ft")).toBeCloseTo(12);
    expect(o.fit).toMatchObject({ state: "checked", storeys: 7, roofIds: [o.roofId] });
    expect(sf(o.fit!.grossArea)).toBe(sf(o.grossArea));
    type Step = { type: string; kind?: string; values?: Record<string, unknown>; baseOffsetMm?: number };
    const edits = (out as unknown as { batches: { commands?: Step[] }[] }).batches.flatMap((b) => b.commands ?? []);
    const slabs = edits.filter((e) => e.type === "create_element" && e.kind === "slab");
    expect(slabs.map((s) => s.values?.["struct.occupancy"])).toEqual(["retail", "retail", ...Array(5).fill("residential"), "struct.roof_ordinary"]);
    expect(slabs.map((s) => Math.round((s.baseOffsetMm ?? 0) / FT))).toEqual([0, 16, 32, 43, 54, 65, 76, 87]);
  });

  it("rejects roof uses before writing floors and counts only the two real storeys against FAR", async () => {
    await run((ctx) => {
      const level = lot(ctx);
      const spec = {
        level, group: "two-storeys", outline: rect(20, 20, 20 + 10_000 / FT, 20 + 10_000 / FT),
        envelope: { parcel: "lot", controls: {
          ...controls, maxFar: { value: 150e6 / (200 * 120 * FT * FT), source: "150 m² allowance", verified: true },
        } },
      };
      const floor = { use: "office", storeys: 1, floorToFloor: ft(12) };
      for (const use of ["struct.roof_ordinary", "  struct.roof_custom  "]) {
        expect(() => building.stackFloors(ctx, { ...spec, bands: [floor, { ...floor, use }] })).toThrow(/band 2.*reserved for roofs/);
      }
      // Reusing the group proves that no earlier floor was left behind.
      const option = building.stackFloors(ctx, { ...spec, bands: [floor, floor] });
      expect(option.roofId).not.toBeNull();
      expect(option.fit?.roofIds).toEqual([option.roofId]);
      expect(units.in_(option.grossArea, "m2")).toBeCloseTo(200);
      expect(units.in_(option.fit!.grossArea!, "m2")).toBeCloseTo(200);
      expect(option.breaches.map(b => b.control)).toEqual(["far"]);
      expect(units.in_(option.breaches[0]!.over!, "m2")).toBeCloseTo(50);
    });
  });

  it("reports an L inside the envelope, and a bar without an envelope as unknown", async () => {
    const got: StackedOption[] = [];
    await run((ctx) => {
      const level = lot(ctx);
      got.push(building.stackFloors(ctx, {
        outline: [xy(15, 20), xy(175, 20), xy(175, 95), xy(115, 95), xy(115, 60), xy(15, 60)], level, group: "opt-l",
        bands: [{ storeys: 1, use: "retail", floorToFloor: ft(15) }, { storeys: 4, use: "residential", floorToFloor: ft(11) }],
        envelope: { parcel: "lot", controls },
      }));
      got.push(building.stackFloors(ctx, { outline: rect(20, 30, 180, 90), level, group: "opt-bar", bands: [{ storeys: 3, use: "office", floorToFloor: ft(13) }], roof: false }));
    });
    expect(got[0]).toMatchObject({ envelope: "inside", breaches: [] });
    expect(sf(got[0]!.grossArea)).toBe(5 * 8_500);
    expect(got[1]).toMatchObject({ envelope: "unknown", fit: null, roofId: null });
    expect(units.in_(got[1]!.height, "ft")).toBeCloseTo(26);
  });

  it("requires a complete membership check before reusing an option group, even without an envelope", async () => {
    const seed: Command[] = [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "create_group", groupId: "old", name: "Existing option" },
      { type: "create_element", elementId: "existing", kind: "slab", levelId: "L1", size: { thicknessMm: 200 },
        placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }] } },
      { type: "assign_elements_to_group", groupId: "old", ids: ["existing"] },
    ];
    const stack = (group: string) => (ctx: Ctx) => {
      building.stackFloors(ctx, { outline: rect(0, 0, 40, 40), level: "L1", group, bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }] });
    };
    const partial: Parameters<typeof defineScript>[0]["reads"] = { levels: true, kinds: ["organization"] };
    await expect(run(stack("old"), partial, seed)).rejects.toThrow(/needs a complete working model/);
    await expect(run(stack("old"), { all: true }, seed)).rejects.toThrow(/group "old" already holds 1 element/);
    const fresh = await run(stack("new"), partial, seed);
    if (fresh.kind !== "edits") throw new Error("Expected the new option to produce edits");
    expect(fresh.batches.flatMap(batch => batch.commands)).toContainEqual(expect.objectContaining({ type: "assign_elements_to_group", groupId: "new" }));
    await expect(run(stack("old"), { all: true }, seed.slice(0, 2))).resolves.toHaveProperty("batches");
  });

  it("refuses a self-crossing outline, a too-deep inset and a group that already holds an option, before writing", async () => {
    const bow = await refusal((ctx) => {
      building.stackFloors(ctx, { outline: [xy(0, 0), xy(50, 50), xy(50, 0), xy(0, 50)], level: building.level(ctx, { name: "Level 1", elevation: ft(0) }), group: "g", bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }] });
    });
    expect(bow).toMatch(/outline can't be built on: edges \d and \d cross each other/);
    const deep = await refusal((ctx) => {
      building.stackFloors(ctx, { outline: rect(0, 0, 40, 40), level: building.level(ctx, { name: "Level 1", elevation: ft(0) }), group: "g", bands: [{ storeys: 1, use: "office", floorToFloor: ft(12), inset: ft(25) }] });
    });
    expect(deep).toMatch(/band 1: An inset of .* is too deep/);
    const twice = await refusal((ctx) => {
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const spec = { outline: rect(0, 0, 40, 40), level, group: "g", bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }] };
      building.stackFloors(ctx, spec);
      building.stackFloors(ctx, spec);
    });
    expect(twice).toMatch(/group "g" already holds 2 elements/);
    const typo = await refusal((ctx) => {
      building.stackFloors(ctx, { outline: rect(0, 0, 40, 40), level: "Level 1", group: "g", bands: [{ storeys: 1, use: "office", floorToFloor: ft(12), insett: ft(2) } as never] });
    });
    expect(typo).toMatch(/"insett".*"inset"/);
  });

  it("checks an option drawn by hand with civil.massingFit, and refuses a level-limited read", async () => {
    let fit: ReturnType<typeof civil.massingFit> | undefined;
    await run((ctx) => {
      const level = lot(ctx);
      ctx.edit({ type: "create_group", groupId: "hand", name: "Drawn by hand" });
      const a = building.floor(ctx, { level, points: rect(5, 20, 100, 90), thickness: units.mm(300), occupancy: "office" });
      ctx.edit({ type: "assign_elements_to_group", groupId: "hand", ids: [a] });
      fit = civil.massingFit(ctx, "lot", { group: "hand", controls });
    });
    expect(fit).toMatchObject({ envelope: "outside" });
    expect(fit!.breaches[0]).toMatchObject({ control: "setbacks" });
    expect(sf(fit!.breaches[0]!.over)).toBe(5 * 70);
    expect(fit!.breaches[0]!.regions).toHaveLength(1);
  });

  it("refuses a misspelled comparison option before placing a live table", async () => {
    const spec = { options: ["homes"], targte: units.of("area", 12_000, "ft2") };
    const message = await refusal((ctx) => civil.placeMassingComparison(ctx, "sheet", xy(1, 1), "lot", spec));
    expect(message).toMatch(/Unknown civil.placeMassingComparison option "targte".*"target"/);
  });

  describe("civil.compareMassing with proForma", () => {
    const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
    const priced = (uses: Record<string, unknown>) => ({ currency: "USD", columns: "none" as const, capRate: 0.05, vacancy: 0.05, opex: { shareOfIncome: 0.3 }, softCostShare: 0.2, uses: uses as never });
    /** Option "mixed" has a retail floor under a residential one; option "homes" is residential only. */
    function twoOptions(ctx: Ctx) {
      const level = lot(ctx);
      const mixed = building.stackFloors(ctx, { outline: rect(20, 30, 120, 90), level, group: "mixed", bands: [{ storeys: 1, use: "retail", floorToFloor: ft(15) }, { storeys: 1, use: "residential", floorToFloor: ft(11) }] });
      building.stackFloors(ctx, { outline: rect(20, 30, 120, 90), level, group: "homes", bands: [{ storeys: 2, use: "residential", floorToFloor: ft(11) }] });
      return mixed;
    }

    it("leaves the cost out, saying why, when a use in the option has no hardCost, and keeps an explicit zero rate", async () => {
      let noRate: ReturnType<typeof civil.compareMassing> | undefined;
      let zeroRate: ReturnType<typeof civil.compareMassing> | undefined;
      await run((ctx) => {
        twoOptions(ctx);
        noRate = civil.compareMassing(ctx, "lot", { options: ["mixed", "homes"], controls, proForma: priced({
          retail: { rent: { amount: usd(30), per: "ft2", period: "year" } },
          residential: { hardCost: { amount: usd(200), per: "ft2" } },
        }) });
        zeroRate = civil.compareMassing(ctx, "lot", { options: ["mixed", "homes"], controls, proForma: priced({
          retail: { hardCost: { amount: usd(0), per: "ft2" } },
          residential: { hardCost: { amount: usd(200), per: "ft2" } },
        }) });
      });
      const [mixed, homes] = noRate!.rows;
      expect(mixed!.cost).toBeNull();
      expect(mixed!.notAvailable.filter((n) => n.column === "cost")).toEqual([{ column: "cost", reason: expect.stringContaining("no hardCost (retail)") }]);
      expect(homes!.cost).not.toBeNull();
      expect(homes!.cost!.hardCost.minor).toBe(2 * 6_000 * 200 * 100);
      expect(zeroRate!.rows[0]!.cost).not.toBeNull();
      expect(zeroRate!.rows[0]!.cost!.hardCost.minor).toBe(6_000 * 200 * 100);
      expect(zeroRate!.rows[0]!.notAvailable.filter((n) => n.column === "cost")).toEqual([]);
    });

    it("withholds a partial cost for an unmapped floor or a per-unit rate without a count", async () => {
      await run((ctx) => {
        twoOptions(ctx);
        const [mixed, homes] = civil.compareMassing(ctx, "lot", { options: ["mixed", "homes"], controls, proForma: priced({
          residential: { hardCost: { amount: usd(200), per: "ft2" } },
        }) }).rows;
        expect(mixed!.cost).toBeNull();
        expect(mixed!.notAvailable).toContainEqual({ column: "cost", reason: expect.stringContaining("retail") });
        expect(homes!.cost!.hardCost.minor).toBe(2 * 6_000 * 200 * 100);
        const [missing] = civil.compareMassing(ctx, "lot", { options: ["homes"], controls, proForma: priced({
          residential: { hardCost: { amount: usd(200000), per: "unit" } },
        }) }).rows;
        expect(missing!.cost).toBeNull();
        expect(missing!.notAvailable).toContainEqual({ column: "cost", reason: expect.stringMatching(/residential.*units/) });
        const [rentOnly] = civil.compareMassing(ctx, "lot", { options: ["homes"], controls, proForma: priced({
          residential: { hardCost: { amount: usd(200), per: "ft2" }, rent: { amount: usd(1000), per: "unit", period: "month" } },
        }) }).rows;
        expect(rentOnly!.cost!.hardCost.minor).toBe(2 * 6_000 * 200 * 100);
      });
    });

    it("keeps dwelling counts independent of a missing parking count", async () => {
      await run((ctx) => {
        const mixed = twoOptions(ctx);
        ctx.edit({ type: "set_element_values", elementIds: [mixed.bands[1]!.slabIds[0]!], values: { "development.unit_type": "2BR" } });
        ctx.edit({ type: "set_element_values", elementIds: [mixed.roofId!], values: { "development.parking_stalls": 3 } });
        const [row] = civil.compareMassing(ctx, "lot", { options: ["mixed"], controls, proForma: priced({
          retail: { hardCost: { amount: usd(210), per: "ft2" } },
          residential: { hardCost: { amount: usd(200000), per: "unit" } },
        }) }).rows;
        expect(row!.units).toBe(1);
        expect(row!.cost!.hardCost.minor).toBe((6_000 * 210 + 200000) * 100);
        expect(row!.notAvailable).toEqual([]);
      });
    });

    it("leaves the units out, saying why, when some modelled dwellings could not be given a use", async () => {
      let cmp: ReturnType<typeof civil.compareMassing> | undefined;
      await run((ctx) => {
        const mixed = twoOptions(ctx);
        // One dwelling on the residential floor, one on the roof, which carries no priced use.
        ctx.edit({ type: "set_element_values", elementIds: [mixed.bands[1]!.slabIds[0]!], values: { "development.unit_type": "2BR" } });
        ctx.edit({ type: "set_element_values", elementIds: [mixed.roofId!], values: { "development.unit_type": "2BR" } });
        // Two possible unit rates leave the roof unit unassigned. Its cost cannot be inferred.
        const [perUnit] = civil.compareMassing(ctx, "lot", { options: ["mixed"], controls, proForma: priced({
          retail: { hardCost: { amount: usd(210), per: "ft2" } },
          residential: { hardCost: { amount: usd(200000), per: "unit" } },
          studio: { hardCost: { amount: usd(150000), per: "unit" } },
        }) }).rows;
        expect(perUnit!.cost).toBeNull();
        expect(perUnit!.notAvailable).toContainEqual({ column: "cost", reason: expect.stringContaining("1 dwelling unit could not be given a use") });
        cmp = civil.compareMassing(ctx, "lot", { options: ["mixed"], controls, proForma: priced({
          retail: { hardCost: { amount: usd(210), per: "ft2" } },
          residential: { hardCost: { amount: usd(200), per: "ft2" } },
        }) });
      });
      const row = cmp!.rows[0]!;
      expect(row.units).toBeNull();
      expect(row.notAvailable).toEqual([{ column: "units", reason: expect.stringContaining("1 dwelling unit could not be given a use") }]);
      expect(row.cost).not.toBeNull();
    });
  });

  it("is searchable in the reference", () => {
    expect(searchReference("compare gross floor area", 3).map((r) => r.name)).toContain("civil.compareMassing");
    expect(searchReference("stack floors massing option").slice(0, 5).map((r) => r.name)).toContain("building.stackFloors");
    expect(searchReference("massing fit zoning envelope").slice(0, 5).map((r) => r.name)).toContain("civil.massingFit");
  });

  it("insets an L at its reflex corner", () => {
    const L = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 40, y: 60 }, { x: 40, y: 100 }, { x: 0, y: 100 }];
    const r = insetPlanOutline(L, 10);
    expect(r).toEqual({ ok: true, points: [{ x: 10, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 50 }, { x: 30, y: 50 }, { x: 30, y: 90 }, { x: 10, y: 90 }] });
    expect(insetPlanOutline([...L].reverse(), 10)).toMatchObject({ ok: true });
    expect(insetPlanOutline(L, 0)).toEqual({ ok: true, points: L });
    expect(insetPlanOutline(L, -1)).toMatchObject({ ok: false });
    expect(insetPlanOutline(L, 25)).toMatchObject({ ok: false, message: expect.stringContaining("too deep") });
  });
});
