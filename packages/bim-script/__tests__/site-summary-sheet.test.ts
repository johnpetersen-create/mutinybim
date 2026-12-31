/** @jest-environment node */
import { serverProtocol } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, type ModelState, type Revision, type ScenarioOverlay } from "@permitzip/bim-kernel";
import { bindModelPacks, PackSet } from "@permitzip/bim-pack";
import { ARCHITECTURE_PACK } from "@permitzip/bim-pack-architecture";
import { CIVIL_PACK, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "@permitzip/bim-pack-civil";
import { THERMAL_PACK } from "@permitzip/bim-pack-thermal";
import { SITE_SUMMARY_CONTROLS } from "@permitzip/bim-pack-development";
import { building, checks, defineScript, documents, drafting, runScript, sliceModel, units } from "../src";

it("refuses a site summary that runs off the page before adding the sheet, then prints a shorter retry", async () => {
  const packs = PackSet.create([CIVIL_PACK]);
  const model: ModelState = { modelId: "site-summary-layout", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  bindModelPacks(model.modelId, packs);
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const levelId = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      ctx.edit({
        type: "create_zone", zoneId: "lot", name: "Lot 1", purpose: SITE_LAYOUT_CLASS.parcel,
        outline: { levelId, outline: [{ x: 0, y: 0 }, { x: 30000, y: 0 }, { x: 30000, y: 30000 }, { x: 0, y: 30000 }] },
      });
      const render = (source: string) => documents.siteSummarySheet(ctx, {
        id: "summary", number: "G-011", parcelId: "lot",
        sources: Object.fromEntries(SITE_SUMMARY_CONTROLS.map((key) => [key, { source }])),
      });
      // These rows satisfy the individual note limits but cannot fit together on one page.
      try {
        render(("W".repeat(150) + " ").repeat(17));
      } catch (error) {
        ctx.report("refusal", error instanceof Error ? error.message : String(error));
      }
      const page = render("Table 4.2 ".repeat(25));
      ctx.report("proof", documents.proofSheet(ctx, page.sheetId).counts);
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), scriptHash: "sha256:site-summary-layout", values: {}, packs });
  if (result.kind !== "edits") throw new Error(`Expected the shorter summary to fit, got ${result.kind}`);
  expect(result.report?.find((r) => r.label === "refusal")?.value).toContain("does not fit on one sheet");
  expect(result.report?.find((r) => r.label === "proof")?.value).toMatchObject({ collision: 0, note_overhang: 0 });
});

/** Mike's replay: two disjoint 100 × 100 ft lots, lot A chosen, a seven-stall parking bay drawn only on lot B. */
describe("parking on a parcel summary", () => {
  const FT = 304.8;
  const square = (x0: number) => [{ x: x0 * FT, y: 0 }, { x: (x0 + 100) * FT, y: 0 }, { x: (x0 + 100) * FT, y: 100 * FT }, { x: x0 * FT, y: 100 * FT }];
  const summaryOf = async (layout: "empty" | "both" | "outside" | "unlocated" | "notched" | "inside", greenX?: number) => {
    const packs = PackSet.create([CIVIL_PACK]);
    const model: ModelState = { modelId: `site-summary-lots-${layout}`, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    bindModelPacks(model.modelId, packs);
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const levelId = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
        // Every bay vertex and its centre lie inside this lot, but the lower edge crosses the notch.
        const lot = layout === "notched" ? [
          [0, 0], [18, 0], [18, 15], [22, 15], [22, 0], [100, 0], [100, 100], [0, 100],
        ].map(([x, y]) => ({ x: x! * FT, y: y! * FT })) : square(0);
        ctx.edit({ type: "create_zone", zoneId: "lot-a", name: "Lot A", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId, outline: lot } });
        ctx.edit({ type: "set_element_values", elementIds: ["lot-a"], values: { [SITE_LAYOUT_PARAM.parkingRatioPer1000Sf]: 0, [SITE_LAYOUT_PARAM.minOpenSpacePct]: 20, [SITE_LAYOUT_PARAM.maxImperviousPct]: 75 } } as never);
        if (greenX !== undefined) {
          // 50 × 40 ft is exactly 20% of the 100 × 100 ft lot, but only when it belongs to this lot.
          const outline = ([[0, 0], [50, 0], [50, 40], [0, 40]] as const).map(([x, y]) => ({ x: (greenX + x) * FT, y: (10 + y) * FT }));
          ctx.edit({ type: "create_zone", zoneId: "green", name: "Lawn", purpose: SITE_LAYOUT_CLASS.openSpace, outline: { levelId, outline } });
        }
        if (layout === "both") {
          ctx.edit({ type: "create_zone", zoneId: "lot-b", name: "Lot B", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId, outline: square(200) } });
        }
        if (layout !== "empty") {
          const x = layout === "outside" || layout === "both" ? 210 : 10;
          const outline = [{ x: x * FT, y: 10 * FT }, { x: (x + 50) * FT, y: 10 * FT }, { x: (x + 50) * FT, y: 30 * FT }, { x: x * FT, y: 30 * FT }];
          ctx.edit({
            type: "create_zone", zoneId: "bay-b", name: "Bay B", purpose: SITE_LAYOUT_CLASS.parkingBay,
            ...(layout === "unlocated" ? {} : { outline: { levelId, outline } }),
          });
          ctx.edit({ type: "set_element_values", elementIds: ["bay-b"], values: { [SITE_LAYOUT_PARAM.stallCount]: 7 } } as never);
        }
        const verified = Object.fromEntries(SITE_SUMMARY_CONTROLS.map((key) => [key, { source: "Zoning code 4.2, table B", verified: true }]));
        const page = documents.siteSummarySheet(ctx, { id: "summary", number: "G-011", parcelId: "lot-a", sources: verified });
        ctx.report("summary", { parcel: page.parcel, blocks: page.blocks });
      },
    });
    const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), scriptHash: `sha256:site-summary-lots-${layout}`, values: {}, packs });
    if (result.kind !== "edits") throw new Error(`Expected a summary sheet, got ${result.kind}`);
    return result.report?.find((r) => r.label === "summary")?.value as { parcel: { id: string } | null; blocks: readonly { name: string; title: string; state: string; rows: readonly { key: string; value: string; result: string | null; state: string }[]; notes: readonly string[] }[] };
  };

  it.each(["outside", "notched", "unlocated"] as const)("withholds comparisons for a bay that is %s", async (layout) => {
    const page = await summaryOf(layout);
    const zoning = page.blocks[0]!;
    for (const key of ["parking", "ada", "impervious", "openSpace"]) {
      expect(zoning.rows.find((row) => row.key === key)?.result).toBeNull();
    }
    expect(zoning.rows.find((row) => row.key === "parking")?.value).not.toContain("7");
    expect(zoning.notes.join(" ")).toContain("parking bay");
    expect(page.blocks[1]?.title).toBe("Yield (whole model)");
    expect(page.blocks[1]?.rows.find((row) => row.key === "stalls")?.value).toBe("7");
    expect(page.blocks[2]?.title).toBe("Cost (whole model)");
  });

  it("only compares dedicated open space inside the parcel", async () => {
    const result = async (x: number) => (await summaryOf("empty", x)).blocks[0]?.rows.find((row) => row.key === "openSpace")?.result;
    expect(await result(10)).toBe("meets");
    expect(await result(210)).toBeNull();
    expect(await result(70)).toBeNull();
  });

  it("counts a bay wholly inside one parcel", async () => {
    const page = await summaryOf("inside");
    expect(page.blocks[0]?.rows.find((r) => r.key === "parking")).toMatchObject({ value: "7 provided", result: "meets" });
    expect(page.blocks[1]?.title).toBe("Yield");
  });

  it("never reports another lot's parking as the chosen lot's", async () => {
    // Lot A alone: its parking comparison is worked, with no stalls drawn on it.
    const alone = await summaryOf("empty");
    const aloneParking = alone.blocks.find((b) => b.name === "zoning")?.rows.find((r) => r.key === "parking");
    expect(aloneParking).toMatchObject({ value: "0 provided" });

    // With lot B's bay drawn, lot A's sheet makes no parking claim: the civil read counts stalls across the model.
    const both = await summaryOf("both");
    expect(both.parcel?.id).toBe("lot-a");
    const zoning = both.blocks.find((b) => b.name === "zoning");
    expect(zoning).toMatchObject({ state: "not_set", rows: [] });
    expect(zoning?.notes.join(" ")).toContain("Multiple parcels");
    const yieldBlock = both.blocks.find((b) => b.name === "yield");
    expect(yieldBlock?.title).toBe("Yield (whole model)");
    for (const block of both.blocks.filter((b) => !b.title.includes("whole model"))) {
      for (const row of block.rows) expect(row.value).not.toMatch(/\b7\b/);
    }
  });
});

describe("site summary carbon, options, metric and in-place refresh", () => {
  it("prints metric A1–A3 carbon and side-by-side options, then refreshes in place cleanly with 0 proof collisions", async () => {
    const packs = PackSet.create([ARCHITECTURE_PACK, CIVIL_PACK, THERMAL_PACK]);
    const model: ModelState = { modelId: "site-summary-full", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    bindModelPacks(model.modelId, packs);

    const optA: ScenarioOverlay = {
      scenario: { id: "opt_glazing", label: "High-Perf Glazing", kind: "alternative" },
      selectors: [{ where: { classId: "arch.window" }, values: { "architecture.shgc": 0.25 } }],
    };
    const optB: ScenarioOverlay = {
      scenario: { id: "opt_envelope", label: "Thick Envelope", kind: "alternative" },
      selectors: [{ where: { classId: "arch.window" }, values: { "architecture.shgc": 0.35 } }],
    };

    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const levelId = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
        ctx.edit({
          type: "create_zone", zoneId: "lot", name: "Lot 1", purpose: SITE_LAYOUT_CLASS.parcel,
          outline: { levelId, outline: [{ x: 0, y: 0 }, { x: 40000, y: 0 }, { x: 40000, y: 30000 }, { x: 0, y: 30000 }] },
        });
        ctx.edit({
          type: "set_element_values",
          elementIds: ["lot"],
          values: { [SITE_LAYOUT_PARAM.maxFar]: 2.0, [SITE_LAYOUT_PARAM.frontSetbackFt]: 20 },
        } as never);
        const slabOutline = [{ x: 5000, y: 5000 }, { x: 25000, y: 5000 }, { x: 25000, y: 20000 }, { x: 5000, y: 20000 }];
        building.floor(ctx, { id: "floor-1", level: levelId, points: slabOutline.map((p) => ({ x: units.mm(p.x), y: units.mm(p.y) })), thickness: units.mm(216) });
        ctx.edit({
          type: "set_element_values",
          elementIds: ["floor-1"],
          values: { "material.layer_set": "architecture.floor_terrazzo_on_concrete" },
        } as never);

        const carbon = {
          source: "Illustrative EPD Table",
          version: "v1",
          verified: false,
          factors: {
            "architecture.concrete_slab": { kgCO2ePerUnit: 0.14, declaredUnit: "kg" as const, densityKgPerM3: 2400 },
            "architecture.terrazzo": { kgCO2ePerUnit: 0.18, declaredUnit: "kg" as const, densityKgPerM3: 2200 },
            "architecture.plaster_warm": { kgCO2ePerUnit: 0.12, declaredUnit: "kg" as const, densityKgPerM3: 1400 },
          },
        };

        // 1. Create initial metric site summary with carbon + 2 options
        const first = documents.siteSummarySheet(ctx, {
          id: "sheet-sum",
          number: "G-012",
          name: "SITE SUMMARY METRIC",
          parcelId: "lot",
          sources: { far: { source: "Code 4.2", verified: true }, setbacks: { source: "Code 4.5", verified: true } },
          carbon,
          options: { options: [optA, optB], metrics: ["energy", "quantities", "cost"] },
          units: "metric",
        });

        // Add an unrelated user annotation on the same sheet — refresh must preserve it.
        drafting.note(ctx, { view: first.sheetId, at: { x: units.mm(650), y: units.mm(540) }, width: units.mm(120), text: "User note preserved" });

        const proof1 = documents.proofSheet(ctx, first.sheetId);

        // 2. Refresh in place removing options, switching to imperial
        const second = documents.siteSummarySheet(ctx, {
          number: "G-012",
          parcelId: "lot",
          sources: { far: { source: "Code 4.2", verified: true }, setbacks: { source: "Code 4.5", verified: true } },
          carbon,
          units: "imperial",
          refresh: true,
        });

        // 3. Refresh in place again re-adding options (must avoid tombstone id collision!)
        const third = documents.siteSummarySheet(ctx, {
          number: "G-012",
          parcelId: "lot",
          sources: { far: { source: "Code 4.2", verified: true }, setbacks: { source: "Code 4.5", verified: true } },
          carbon,
          options: { options: [optA, optB], metrics: ["energy", "quantities", "cost"] },
          units: "metric",
          refresh: true,
        });

        const proof3 = documents.proofSheet(ctx, third.sheetId);
        ctx.report("first", { sheetId: first.sheetId, refreshed: first.refreshed, units: first.units, blocks: first.blocks.map((b) => ({ name: b.name, state: b.state, rows: b.rows.map((r) => [r.key, r.value]) })) });
        ctx.report("second", { sheetId: second.sheetId, refreshed: second.refreshed, units: second.units, blockNames: second.blocks.map((b) => b.name) });
        ctx.report("third", { sheetId: third.sheetId, refreshed: third.refreshed, units: third.units, blockNames: third.blocks.map((b) => b.name) });
        ctx.report("proof1", proof1.counts);
        ctx.report("proof3", proof3.counts);
      },
    });

    const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), scriptHash: "sha256:site-summary-full", values: {}, packs });
    if (result.kind !== "edits") throw new Error(`Expected edits, got ${result.kind}`);
    const rep = (label: string) => result.report?.find((r) => r.label === label)?.value as Record<string, unknown>;
    expect(rep("first")).toMatchObject({ sheetId: "sheet-sum", refreshed: false, units: "metric" });
    const firstBlocks = (rep("first").blocks as { name: string; state: string; rows: [string, string][] }[]);
    expect(firstBlocks.map((b) => b.name)).toEqual(["zoning", "yield", "cost", "carbon", "options"]);
    expect(firstBlocks.find((b) => b.name === "yield")?.rows[0]?.[1]).toContain("m²");
    expect(firstBlocks.find((b) => b.name === "carbon")?.rows[0]?.[1]).toMatch(/tCO2e|kgCO2e/);
    expect(firstBlocks.find((b) => b.name === "carbon")?.rows[1]?.[1]).toContain("kgCO2e/m²");
    expect(rep("second")).toMatchObject({ sheetId: "sheet-sum", refreshed: true, units: "imperial", blockNames: ["zoning", "yield", "cost", "carbon"] });
    expect(rep("third")).toMatchObject({ sheetId: "sheet-sum", refreshed: true, units: "metric", blockNames: ["zoning", "yield", "cost", "carbon", "options"] });
    expect(rep("proof1")).toMatchObject({ collision: 0, note_overhang: 0, title_block_overflow: 0 });
    expect(rep("proof3")).toMatchObject({ collision: 0, note_overhang: 0, title_block_overflow: 0 });
    // Exactly one create_sheet command (never duplicated on refresh).
    const allCommands = result.batches.flatMap((b) => b.commands);
    expect(allCommands.filter((c) => c.type === "create_sheet")).toHaveLength(1);
    expect(allCommands.some((c) => c.type === "edit_text_note")).toBe(true);
    expect(allCommands.some((c) => c.type === "delete_text_note")).toBe(true);
  });

  it("prints the A1 to A3 carbon that the option comparison itself worked out, and no other stage's", async () => {
    const packs = PackSet.create([ARCHITECTURE_PACK, CIVIL_PACK, THERMAL_PACK]);
    const model: ModelState = { modelId: "site-summary-option-carbon", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    bindModelPacks(model.modelId, packs);
    const option: ScenarioOverlay = { scenario: { id: "opt", label: "Other glass", kind: "alternative" }, selectors: [{ where: { classId: "arch.window" }, values: { "architecture.shgc": 0.25 } }] };
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const levelId = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
        const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
        ctx.edit({ type: "create_zone", zoneId: "lot", name: "Lot 1", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId, outline: [{ x: 0, y: 0 }, { x: 40000, y: 0 }, { x: 40000, y: 30000 }, { x: 0, y: 30000 }] } });
        building.floor(ctx, { id: "floor-1", level: levelId, points: [at(5000, 5000), at(25000, 5000), at(25000, 20000), at(5000, 20000)], thickness: units.mm(216) });
        ctx.edit({ type: "set_element_values", elementIds: ["floor-1"], values: { "material.layer_set": "architecture.floor_terrazzo_on_concrete" } } as never);
        const spec = (module?: string) => ({
          options: [option], metrics: ["carbon" as const],
          // 300 m² of floor at 10 kg each.
          carbon: { source: { id: "Made-up table", ...(module ? { module } : {}), factors: [{ materialId: "architecture.concrete_slab", kgCo2ePerUnit: 10, per: "m2", source: "Made up" }] } },
        });
        const carbonRow = (number: string, options: Parameters<typeof documents.siteSummarySheet>[1]["options"]) => documents.siteSummarySheet(ctx, { id: number, number, parcelId: "lot", ...(options ? { options } : {}) })
          .blocks.find((b) => b.name === "options")?.rows.find((r) => r.key.includes("carbon"));
        ctx.report("asked", carbonRow("G-021", spec()) ?? null);
        ctx.report("given", carbonRow("G-022", checks.compareOptions(ctx, spec())) ?? null);
        // A site factor source still owns the raw overlay columns when both inputs are present (#4639).
        const own = documents.siteSummarySheet(ctx, {
          id: "G-024", number: "G-024", parcelId: "lot", options: spec(),
          carbon: { source: "Site table", factors: { "architecture.concrete_slab": { kgCO2ePerUnit: 2, declaredUnit: "m2" } } },
        });
        ctx.report("site override", own.blocks.find((b) => b.name === "options")?.rows.find((r) => r.key === "embodied_carbon") ?? null);
        ctx.report("whole life", carbonRow("G-023", spec("A1-C4")) ?? null);
      },
    });
    const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features), scriptHash: "sha256:site-summary-option-carbon", values: {}, packs });
    if (result.kind !== "edits") throw new Error(JSON.stringify(result));
    const row = (label: string) => result.report?.find((r) => r.label === label)?.value as { value: string; state: string; source: string };
    // The other layers have no factor, so the total is there and not called complete.
    for (const label of ["asked", "given"]) expect(row(label)).toMatchObject({ value: expect.stringMatching(/^Baseline: 3(,000|\.0+)? ?\w*CO2e.* \| Other glass: 3/i), state: "unverified", source: "Made-up table" });
    expect(row("site override")).toMatchObject({ values: ["600 kgCO2e", "600 kgCO2e"], source: "Site table", state: "unverified" });
    expect(row("whole life")).toMatchObject({ value: "Baseline: Not estimated | Other glass: Not estimated", state: "not_estimated" });
  });
});
