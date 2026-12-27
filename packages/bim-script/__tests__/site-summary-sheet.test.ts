/** @jest-environment node */
import { serverProtocol } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { bindModelPacks, PackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "@permitzip/bim-pack-civil";
import { SITE_SUMMARY_CONTROLS } from "@permitzip/bim-pack-development";
import { building, defineScript, documents, runScript, sliceModel, units } from "../src";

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
