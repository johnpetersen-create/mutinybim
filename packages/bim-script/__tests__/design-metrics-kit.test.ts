/**
 * @jest-environment node
 *
 * #2295 in the kit: `documents.designMetrics` reads gross area by use and
 * level, counts and a cost under the script's own rates; it refuses a slice
 * that isn't the whole model (incomplete, or complete but one area);
 * `documents.designMetricsChange` compares two reads like for like; and
 * `documents.designMetricsSchedule` prints the same figures live.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, documents, kitDeclarations, runScript, searchReference, sliceModel, units, type DesignMetricsRead } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
const { ft } = units;
const usd = (dollars: number) => ({ minor: Math.round(dollars * 100), currency: "USD" });
const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: ft(x0), y: ft(y0) },
  { x: ft(x1), y: ft(y0) },
  { x: ft(x1), y: ft(y1) },
  { x: ft(x0), y: ft(y1) },
];
const RATES = { currency: "USD", uses: { residential: { hardCost: { amount: usd(200), per: "ft2" } } } };
const sf = (m: { value: number }) => Math.round(m.value / (0.3048 * 0.3048));

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { modelId: "design-metrics-kit", revision: 1 as Revision, elements: { L1: level }, connections: [], settings: DEFAULT_SETTINGS };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

async function refused(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, areaOnly = false): Promise<string> {
  try {
    await run((ctx) => {
      body(ctx);
      ctx.report("unreached", true);
    }, reads, areaOnly);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

async function run(body: (ctx: Ctx) => void, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, areaOnly = false) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  return runScript(script, { slice: sliceModel(baseModel(), reads, [], FEATURES, {}, areaOnly ? { areaOnly: true } : {}), values: {}, scriptHash: "sha256:design-metrics-kit" });
}

const floors = (ctx: Ctx) => {
  const res = building.floor(ctx, { level: "L1", points: rect(0, 0, 100, 50), thickness: units.in(10), occupancy: "residential" });
  building.floor(ctx, { level: "L1", points: rect(0, 50, 100, 60), thickness: units.in(10) });
  return res;
};

describe("design metrics in the kit (#2295)", () => {
  it("reads area by use and level and prices it with the script's rates, naming the floor with no use", async () => {
    let m: DesignMetricsRead | undefined;
    const out = await run((ctx) => {
      floors(ctx);
      m = documents.designMetrics(ctx, { cost: RATES });
      ctx.report("done", true);
    });
    expect(sf(m!.grossArea.total)).toBe(6_000);
    expect(m!.grossArea.byUse.map((u) => [u.use, sf(u.area)])).toEqual([["residential", 5_000]]);
    expect(m!.grossArea.untagged.count).toBe(1);
    expect(m!.grossArea.byLevel.map((l) => [l.level, sf(l.area)])).toEqual([["Level 1", 6_000]]);
    expect(m!.cost).toMatchObject({ state: "priced", from: "rates", total: usd(1_000_000), coverage: "partial", unpriced: [{ what: "floors with no use" }] });
    // The rates are the script's: no edit stores them.
    expect(JSON.stringify(out)).not.toContain("hardCost");
  });

  it("prices only what the job builds when a floor was there before it", async () => {
    let m: DesignMetricsRead | undefined;
    await run((ctx) => {
      floors(ctx);
      const old = building.floor(ctx, { level: "L1", points: rect(200, 0, 300, 50), thickness: units.in(10), occupancy: "residential" });
      ctx.edit({ type: "set_element_phases", ids: [old], phaseCreated: "phase-existing" });
      m = documents.designMetrics(ctx, { cost: RATES });
      ctx.report("done", true);
    });
    expect([sf(m!.grossArea.total), sf(m!.grossArea.existing.area), m!.grossArea.existing.count]).toEqual([11_000, 5_000, 1]);
    expect(m!.cost).toMatchObject({ total: usd(1_000_000), byUse: [{ use: "residential" }] });
  });

  it("without a cost basis says so in words; empty uses price nothing and name every use", async () => {
    let plain: DesignMetricsRead | undefined;
    let empty: DesignMetricsRead | undefined;
    await run((ctx) => {
      floors(ctx);
      plain = documents.designMetrics(ctx);
      empty = documents.designMetrics(ctx, { cost: { currency: "USD", uses: {} } });
      ctx.report("done", true);
    });
    expect(plain!.cost).toMatchObject({ state: "not_bound", message: expect.stringMatching(/No cost basis/) });
    expect(empty!.cost).toMatchObject({ state: "priced", coverage: "unpriced", total: usd(0) });
  });

  it("refuses a slice that isn't the whole model: incomplete, or complete but one area", async () => {
    expect(await refused((ctx) => void documents.designMetrics(ctx), { kinds: ["slab"] })).toMatch(/reads: \{ all: true \}/);
    expect(await refused((ctx) => void documents.designMetrics(ctx), { all: true }, true)).toMatch(/whole model/);
  });

  it("refuses bad options in words: unknown keys, an empty use key, bad rates, a price list without a reader", async () => {
    const tries: readonly ((ctx: Ctx) => unknown)[] = [
      (ctx) => documents.designMetrics(ctx, { occupancy: "x" } as never),
      (ctx) => documents.designMetrics(ctx, { occupancyKey: "" }),
      (ctx) => documents.designMetrics(ctx, { cost: { currency: "USD", uses: { residential: { hardCost: { amount: usd(1), per: "unit" } } } } }),
      (ctx) => documents.designMetrics(ctx, { cost: { source: "firm:budget", reader: "" } }),
      (ctx) => documents.designMetrics(ctx, { cost: { source: "firm:nowhere", reader: "owner" } }),
      (ctx) => documents.designMetricsSchedule(ctx, { title: "x" } as never),
    ];
    const words = [/isn't an option/, /occupancyKey/, /area unit/, /source id and the reader/, /documents.designMetrics:/, /isn't an option/];
    for (const [i, t] of tries.entries()) {
      expect(await refused((ctx) => void t(ctx))).toMatch(words[i]!);
    }
  });

  it("compares a read before and after an edit; a different rate withholds the cost change", async () => {
    let change: ReturnType<typeof documents.designMetricsChange> | undefined;
    let other: ReturnType<typeof documents.designMetricsChange> | undefined;
    await run((ctx) => {
      const res = floors(ctx);
      const before = documents.designMetrics(ctx, { cost: RATES });
      const placed = ctx.model.find(res) as { placement?: object } | undefined;
      const mm = rect(0, 0, 100, 40).map((p) => ({ x: units.in_(p.x, "mm"), y: units.in_(p.y, "mm") }));
      ctx.edit({ type: "set_element_placement", elementId: res, placement: { ...placed?.placement, kind: "area", levelId: "L1", outline: mm } as never });
      const after = documents.designMetrics(ctx, { cost: RATES });
      change = documents.designMetricsChange(before, after);
      other = documents.designMetricsChange(before, documents.designMetrics(ctx, { cost: { currency: "USD", uses: { residential: { hardCost: { amount: usd(300), per: "ft2" } } } } }));
      ctx.report("done", true);
    });
    if ("withheld" in change!.grossArea || "withheld" in change!.cost) throw new Error("expected a change");
    expect(sf(change!.grossArea.total)).toBe(-1_000);
    expect(change!.cost.amount).toEqual(usd(-200_000));
    expect(other!.cost).toMatchObject({ withheld: expect.stringMatching(/different bases/) });
  });

  it("makes a live design metrics form schedule (its rows print from the model; see the Showcase sheet test)", async () => {
    let view: string | undefined;
    let found: unknown;
    await run((ctx) => {
      floors(ctx);
      view = documents.designMetricsSchedule(ctx, { id: "view-metrics", name: "Metrics" });
      found = ctx.model.find(view);
    });
    expect(view).toBe("view-metrics");
    expect(JSON.stringify(found)).toContain("architecture.design_metrics");
  });

  it("is in the reference and the declarations", () => {
    expect(searchReference("gross area by use").some((h) => h.name === "documents.designMetrics")).toBe(true);
    expect(searchReference("embodied carbon").some((h) => h.name === "documents.designMetrics")).toBe(true);
    expect(searchReference("energy stale").some((h) => h.name === "documents.designMetrics")).toBe(true);
    expect(kitDeclarations()).toContain("designMetrics(");
    expect(kitDeclarations()).toContain("DesignMetricsCostInput");
    expect(kitDeclarations()).toContain("DesignMetricsCarbon");
    expect(kitDeclarations()).toContain("DesignMetricsEnergy");
  });

  it("keeps material factors and quantity delta factors distinct in the script declarations", () => {
    const declarations = kitDeclarations();
    for (const prefix of ["Carbon", "DeltaCarbon"]) {
      for (const kind of ["Module", "Factor", "FactorSourceDef"]) {
        const definition = new RegExp(`(?:type|interface) ${prefix}${kind}\\b`, "g");
        expect(declarations.match(definition)).toHaveLength(1);
      }
    }
    expect(declarations).toContain("carbon?: CarbonFactorSourceDef");
    expect(declarations).toContain("source: DeltaCarbonFactorSourceDef");
  });

  it("estimates session-only A1-A3 carbon and reports energy freshness without writing factors to the model", async () => {
    let before: DesignMetricsRead | undefined;
    let after: DesignMetricsRead | undefined;
    let change: ReturnType<typeof documents.designMetricsChange> | undefined;
    const carbonSource = {
      id: "kit-carbon",
      name: "Kit Carbon",
      version: "1.0",
      illustrative: true,
      factors: () => [{ id: "f-conc", materialId: "architecture.concrete_slab", declaredUnit: "kg" as const, kgCo2ePerUnit: 0.14, source: "Illustrative", sourceVersion: "1.0" }],
    };
    const out = await run((ctx) => {
      const res = building.floor(ctx, { level: "L1", points: rect(0, 0, 100, 50), thickness: units.in(10), occupancy: "residential", values: { "material.id": "architecture.concrete_slab" } });
      ctx.edit({
        type: "save_analysis_result",
        subjectId: "L1",
        analysis: "energy.annual",
        source: "simulation",
        engine: "EnergyPlus",
        engineVersion: "26.1",
        ranAt: "2026-12-20T12:00:00.000Z",
        watchedIds: [res],
        watchedKinds: ["slab"],
        values: [{ key: "building", mode: "annual", quantity: "site_eui", value: 120, unit: "kWh/m2" }],
      });
      before = documents.designMetrics(ctx, { cost: RATES, carbon: carbonSource });
      const placed = ctx.model.find(res) as { placement?: object } | undefined;
      const mm = rect(0, 0, 100, 60).map((p) => ({ x: units.in_(p.x, "mm"), y: units.in_(p.y, "mm") }));
      ctx.edit({ type: "set_element_placement", elementId: res, placement: { ...placed?.placement, kind: "area", levelId: "L1", outline: mm } as never });
      after = documents.designMetrics(ctx, { cost: RATES, carbon: carbonSource });
      change = documents.designMetricsChange(before, after);
      ctx.report("done", true);
    });
    expect(before!.carbon).toMatchObject({ state: "estimated", coverage: "complete" });
    expect(before!.energy).toMatchObject({ state: "recorded", freshness: "current", siteEui: { value: 120, unit: "kWh/m2" } });
    expect(after!.energy).toMatchObject({ state: "recorded", freshness: "stale" });
    if ("withheld" in change!.carbon) throw new Error("expected carbon delta");
    expect(change!.carbon.kgCo2e).toBeGreaterThan(0);
    // Carbon factors stay in the script and never enter the model edits.
    expect(JSON.stringify(out)).not.toContain("kit-carbon");
  });

  it("refuses invalid carbon factor sources in plain words", async () => {
    expect(await refused((ctx) => void documents.designMetrics(ctx, { carbon: { id: "", name: "Bad", version: "1", factors: () => [] } }))).toMatch(/non-empty id/);
  });
});
