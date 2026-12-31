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
import { building, civil, cost, defineScript, runScript, searchReference, sliceModel, units, type StackedOption } from "../src";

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

    it("prices only what the job builds, and never shows an option that was already there as costing nothing", async () => {
      await run((ctx) => {
        const mixed = twoOptions(ctx);
        const rates = priced({ retail: { hardCost: { amount: usd(210), per: "ft2" } }, residential: { hardCost: { amount: usd(200), per: "ft2" } } });
        ctx.edit({ type: "set_element_phases", ids: [mixed.bands[0]!.slabIds[0]!], phaseCreated: "phase-existing" });
        const [part] = civil.compareMassing(ctx, "lot", { options: ["mixed"], controls, proForma: rates }).rows;
        expect(part!.cost!.hardCost.minor).toBe(6_000 * 200 * 100);
        ctx.edit({ type: "set_element_phases", ids: [mixed.bands[1]!.slabIds[0]!], phaseCreated: "phase-existing" });
        const [all] = civil.compareMassing(ctx, "lot", { options: ["mixed"], controls, proForma: rates }).rows;
        expect(all!.cost).toBeNull();
        expect(all!.notAvailable).toContainEqual({ column: "cost", reason: expect.stringContaining("there before the job") });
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
    expect(searchReference("courtyard massing option").slice(0, 5).map((r) => r.name)).toContain("building.stackFloors");
    expect(searchReference("multi-building massing option").slice(0, 5).map((r) => r.name)).toContain("building.stackFloors");
  });

  describe("courtyard massing shapes (#2290)", () => {
    it("cuts full-height courtyard holes from floors and roof, measuring net area and open footprint coverage", async () => {
      await run((ctx) => {
        const level = lot(ctx);
        // 160 x 80 = 12,800 sf outer; two disjoint holes: 40 x 30 (1,200 sf) + 30 x 30 (900 sf) = 2,100 sf -> 10,700 sf net.
        const courtA = rect(35, 35, 75, 65);
        const courtB = rect(115, 35, 145, 65);
        const opt = building.stackFloors(ctx, {
          outline: rect(20, 18, 180, 98),
          holes: [courtA, courtB],
          level,
          group: "opt-court",
          bands: [{ storeys: 3, use: "residential", floorToFloor: ft(11) }],
          envelope: { parcel: "lot", controls },
        });
        expect(opt.envelope).toBe("inside");
        expect(opt.bands[0]).toMatchObject({ holeCount: 2 });
        expect(sf(opt.bands[0]!.floorArea)).toBe(10_700);
        expect(sf(opt.grossArea)).toBe(32_100);
        expect(sf(opt.fit!.grossArea)).toBe(32_100);
        // Open courtyard is subtracted from lot coverage footprint.
        expect(sf(opt.fit!.footprint)).toBe(10_700);
        // Both floor slabs and roof slab carry the real courtyard cutouts readable by building.planArea.
        const floorArea = building.planArea(ctx, opt.slabIds[0]!);
        expect(floorArea.holes).toHaveLength(2);
        expect(sf(floorArea.netArea)).toBe(10_700);
        const roofArea = building.planArea(ctx, opt.roofId!);
        expect(roofArea.holes).toHaveLength(2);
        expect(sf(roofArea.netArea)).toBe(10_700);
      });
    });

    it("supports a solid podium under courtyard upper bands, and band holes: [] overriding outline holes", async () => {
      await run((ctx) => {
        const level = lot(ctx);
        const outer = rect(20, 18, 180, 98); // 12,800 sf
        const court = rect(70, 43, 130, 73); // 1,800 sf -> 11,000 sf net
        const podiumCourt = building.stackFloors(ctx, {
          outline: outer,
          level,
          group: "opt-podium-court",
          bands: [
            { storeys: 1, use: "retail", floorToFloor: ft(15) },
            { storeys: 3, use: "residential", floorToFloor: ft(11), holes: [court] },
          ],
          envelope: { parcel: "lot", controls },
        });
        expect(podiumCourt.bands.map((b) => [b.use, b.holeCount, sf(b.floorArea)])).toEqual([
          ["retail", 0, 12_800],
          ["residential", 1, 11_000],
        ]);
        expect(sf(podiumCourt.grossArea)).toBe(12_800 + 3 * 11_000);
        expect(sf(podiumCourt.fit!.grossArea)).toBe(45_800);
        // Solid ground podium covers the full 12,800 sf footprint.
        expect(sf(podiumCourt.fit!.footprint)).toBe(12_800);
        expect(building.planArea(ctx, podiumCourt.roofId!).holes).toHaveLength(1);

        // Ground courtyard spanned by a solid top floor via holes: [].
        const bridged = building.stackFloors(ctx, {
          outline: outer,
          holes: [court],
          level,
          group: "opt-bridge",
          bands: [
            { storeys: 1, use: "retail", floorToFloor: ft(15) },
            { storeys: 1, use: "office", floorToFloor: ft(12), holes: [] },
          ],
          envelope: { parcel: "lot", controls },
        });
        expect(bridged.bands.map((b) => [b.holeCount, sf(b.floorArea)])).toEqual([[1, 11_000], [0, 12_800]]);
        expect(sf(bridged.fit!.footprint)).toBe(12_800);
        expect(building.planArea(ctx, bridged.roofId!).holes).toHaveLength(0);
      });
    });

    it("preserves courtyard holes on high floors placed beyond CREATE_MAX_BASE_OFFSET_MM", async () => {
      await run((ctx) => {
        const level = lot(ctx);
        const opt = building.stackFloors(ctx, {
          outline: rect(20, 18, 180, 98),
          holes: [rect(70, 43, 130, 73)],
          level,
          group: "opt-tall-court",
          bands: [{ storeys: 34, use: "office", floorToFloor: units.mm(3000) }],
        });
        const topFloor = building.planArea(ctx, opt.slabIds[33]!);
        const roof = building.planArea(ctx, opt.roofId!);
        expect(topFloor.holes).toHaveLength(1);
        expect(sf(topFloor.netArea)).toBe(11_000);
        expect(roof.holes).toHaveLength(1);
      });
    });

    it("refuses out-of-bounds, touching, overlapping, or inset-breached courtyard holes before writing anything", async () => {
      const outside = await refusal((ctx) => {
        building.stackFloors(ctx, {
          outline: rect(20, 20, 100, 80),
          holes: [rect(90, 30, 110, 60)],
          level: lot(ctx),
          group: "bad-out",
          bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }],
        });
      });
      expect(outside).toMatch(/strictly inside the outline/);

      const touching = await refusal((ctx) => {
        building.stackFloors(ctx, {
          outline: rect(20, 20, 100, 80),
          holes: [rect(20, 30, 50, 60)],
          level: lot(ctx),
          group: "bad-touch",
          bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }],
        });
      });
      expect(touching).toMatch(/strictly inside the outline/);

      const overlapping = await refusal((ctx) => {
        building.stackFloors(ctx, {
          outline: rect(20, 20, 120, 80),
          holes: [rect(30, 30, 70, 70), rect(60, 30, 100, 70)],
          level: lot(ctx),
          group: "bad-overlap",
          bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }],
        });
      });
      expect(overlapping).toMatch(/holes 1 and 2 overlap/);

      const insetHitsHole = await refusal((ctx) => {
        building.stackFloors(ctx, {
          outline: rect(20, 20, 120, 80),
          holes: [rect(35, 35, 105, 65)],
          level: lot(ctx),
          group: "bad-inset-hole",
          bands: [
            { storeys: 1, use: "retail", floorToFloor: ft(14) },
            { storeys: 2, use: "residential", floorToFloor: ft(11), inset: ft(20) },
          ],
        });
      });
      expect(insetHitsHole).toMatch(/band 2.*strictly inside.*explicit holes/i);
    });
  });

  describe("multi-building massing shapes (#2290)", () => {
    it("stages multiple buildings into one group, tags development.building, checks combined coverage/FAR/height/setbacks, and breaks down proForma by building", async () => {
      const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
      await run((ctx) => {
        const level = lot(ctx);
        // West: 75 x 70 = 5,250 sf with 25 x 20 = 500 sf courtyard on residential floors (4,750 sf net)
        // East: 70 x 70 = 4,900 sf, 4 storeys at 11 ft (different floor-to-floor from West's 15 + 3x11)
        const campus = building.stackFloors(ctx, {
          level,
          group: "opt-campus",
          groupName: "Two-building campus",
          buildings: [
            {
              name: "West Building",
              outline: rect(15, 20, 90, 90),
              bands: [
                { storeys: 1, use: "retail", floorToFloor: ft(15) },
                { storeys: 3, use: "residential", floorToFloor: ft(11), holes: [rect(40, 45, 65, 65)] },
              ],
            },
            {
              name: "East Building",
              outline: rect(115, 20, 185, 90),
              bands: [
                { storeys: 4, use: "residential", floorToFloor: ft(12) },
              ],
            },
          ],
          target: units.of("area", 35_000, "ft2"),
          envelope: { parcel: "lot", controls },
        });
        expect(campus.envelope).toBe("inside");
        expect(campus.buildings).toHaveLength(2);
        expect(campus.roofIds).toHaveLength(2);
        expect(campus.roofId).toBe(campus.roofIds[0]);
        expect(campus.slabIds).toHaveLength(8);
        // Both buildings are 4 storeys even though floor-to-floor heights differ (15+11+11+11 vs 12+12+12+12).
        expect(campus.storeys).toBe(4);
        expect(campus.fit!.storeys).toBe(4);
        expect(units.in_(campus.height, "ft")).toBeCloseTo(48);
        expect(units.in_(campus.fit!.height!, "ft")).toBeCloseTo(48);
        // West gross: 5,250 + 3*4,750 = 19,500; East gross: 4*4,900 = 19,600 -> total 39,100 sf.
        expect(sf(campus.buildings[0]!.grossArea)).toBe(19_500);
        expect(sf(campus.buildings[1]!.grossArea)).toBe(19_600);
        expect(sf(campus.grossArea)).toBe(39_100);
        expect(sf(campus.fit!.grossArea)).toBe(39_100);
        // Combined lot coverage footprint: West podium 5,250 + East 4,900 = 10,150 sf.
        expect(sf(campus.fit!.footprint)).toBe(10_150);
        // Every slab carries development.building so proForma columns: "building" splits cleanly.
        expect(ctx.model.get(campus.buildings[0]!.slabIds[0]!)).toMatchObject({ values: { "development.building": "West Building" } });
        expect(ctx.model.get(campus.buildings[1]!.slabIds[0]!)).toMatchObject({ values: { "development.building": "East Building" } });

        const pf = cost.proForma(ctx, {
          currency: "USD",
          columns: "building",
          groups: [campus.group],
          ignore: ["struct.roof_ordinary"],
          capRate: 0.05,
          vacancy: 0.05,
          opex: { shareOfIncome: 0.3 },
          softCostShare: 0.2,
          uses: {
            retail: { hardCost: { amount: usd(200), per: "ft2" } },
            residential: { hardCost: { amount: usd(180), per: "ft2" } },
          },
        });
        expect(pf.columns.map((c) => [c.label, sf(c.gsf)])).toEqual([
          ["East Building", 19_600],
          ["West Building", 19_500],
        ]);

        // Side-by-side comparison with a single courtyard option works seamlessly.
        const court = building.stackFloors(ctx, {
          outline: rect(20, 18, 180, 98),
          holes: [rect(70, 43, 130, 73)],
          level,
          group: "opt-single-court",
          bands: [{ storeys: 3, use: "residential", floorToFloor: ft(11) }],
        });
        const cmp = civil.compareMassing(ctx, "lot", {
          options: [court.group, campus.group],
          controls,
          target: units.of("area", 35_000, "ft2"),
          proForma: {
            currency: "USD", columns: "none", capRate: 0.05, vacancy: 0.05, opex: { shareOfIncome: 0.3 }, softCostShare: 0.2,
            uses: { retail: { hardCost: { amount: usd(200), per: "ft2" } }, residential: { hardCost: { amount: usd(180), per: "ft2" } } },
          },
        });
        expect(cmp.rows.map((r) => [r.option, sf(r.grossArea), sf(r.footprint), r.storeys, r.envelope])).toEqual([
          ["opt-single-court", 33_000, 11_000, 3, "inside"],
          ["opt-campus", 39_100, 10_150, 4, "inside"],
        ]);
        expect(cmp.rows[0]!.cost).not.toBeNull();
        expect(cmp.rows[1]!.cost).not.toBeNull();
      });
    });

    it("reports setback and height breaches on the offending building without trimming", async () => {
      await run((ctx) => {
        const level = lot(ctx);
        // Setback zone is 10..190 x 15..100, height cap 75 ft.
        // West is inside; East extends 5 ft past east setback (to x=195) and tops out at 84 ft (9 ft over).
        const opt = building.stackFloors(ctx, {
          level,
          group: "opt-breach-campus",
          buildings: [
            {
              name: "West Low",
              outline: rect(15, 20, 75, 80),
              bands: [{ storeys: 2, use: "retail", floorToFloor: ft(15) }],
            },
            {
              name: "East Tall",
              outline: rect(155, 20, 195, 80),
              bands: [{ storeys: 7, use: "residential", floorToFloor: ft(12) }],
            },
          ],
          envelope: { parcel: "lot", controls },
        });
        expect(opt.envelope).toBe("outside");
        const by = Object.fromEntries(opt.breaches.map((b) => [b.control, b]));
        expect(by.setbacks).toBeDefined();
        // Only East Tall's 7 floors breach setbacks (5 x 60 = 300 sf per floor = 2,100 sf total).
        expect(by.setbacks!.elementIds).toEqual(opt.buildings[1]!.slabIds);
        expect(sf(by.setbacks!.over)).toBe(7 * 300);
        expect(by.height).toBeDefined();
        expect(units.in_(by.height!.over!, "ft")).toBeCloseTo(9);
        expect(by.height!.elementIds).toEqual([opt.buildings[1]!.roofId]);
      });
    });

    it("refuses mixing outline/bands with buildings, empty buildings, duplicate names, and unknown building keys", async () => {
      const both = await refusal((ctx) => {
        building.stackFloors(ctx, {
          outline: rect(15, 20, 80, 80),
          bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }],
          buildings: [{ name: "A", outline: rect(15, 20, 80, 80), bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }] }],
          level: lot(ctx),
          group: "g-both",
        });
      });
      expect(both).toMatch(/not both/);

      const empty = await refusal((ctx) => {
        building.stackFloors(ctx, { buildings: [], level: lot(ctx), group: "g-empty" });
      });
      expect(empty).toMatch(/at least one building/);

      const dup = await refusal((ctx) => {
        building.stackFloors(ctx, {
          level: lot(ctx),
          group: "g-dup",
          buildings: [
            { name: "Tower", outline: rect(15, 20, 60, 80), bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }] },
            { name: "Tower", outline: rect(80, 20, 125, 80), bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }] },
          ],
        });
      });
      expect(dup).toMatch(/used more than once/);

      const typo = await refusal((ctx) => {
        building.stackFloors(ctx, {
          level: lot(ctx),
          group: "g-typo",
          buildings: [{ name: "A", outline: rect(15, 20, 60, 80), bands: [{ storeys: 1, use: "office", floorToFloor: ft(12) }], rof: false } as never],
        });
      });
      expect(typo).toMatch(/"rof".*"roof"/);
    });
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
