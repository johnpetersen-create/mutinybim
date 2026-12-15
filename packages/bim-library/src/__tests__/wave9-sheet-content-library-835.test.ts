/**
 * @jest-environment node
 *
 * Wave 9 (#835.4): Sheet-content library schemas (`spec_sheet`,
 * `detail_assembly`, `standard_legend`), built-in starter items in
 * `AEC_LIBRARY`, and `bundleItems` / `bundleWithItems` / `FileLibraryProvider`
 * round-trip validation.
 */
import { fieldProviderRegistry } from "@permitzip/bim-kernel";
import { bimFormulaEngine, bimUnitsCatalog } from "../bim-formula";
import {
  AEC_LIBRARY,
  BUILTIN_LEGEND_ELECTRICAL_ID,
  BUILTIN_LEGEND_MECHANICAL_ID,
  BUILTIN_LEGEND_PLUMBING_ID,
  BUILTIN_SPEC_SHEETS,
  BUILTIN_SPEC_SHEET_ELECTRICAL_ID,
  BUILTIN_SPEC_SHEET_MECHANICAL_ID,
  BUILTIN_SPEC_SHEET_PLUMBING_ID,
  BUILTIN_STANDARD_LEGENDS,
  builtinLibrarySource,
} from "../builtin/aec";
import { FileLibraryProvider } from "../file-provider";
import {
  detailAssemblyItemSchema,
  specSheetItemSchema,
  standardLegendItemSchema,
} from "../items/sheet-items";
import {
  ITEM_SECTIONS,
  ITEM_TYPE_LABELS,
  LIBRARY_ITEM_TYPES,
  libraryBundleSchema,
  makeItem,
  parseItem,
} from "../schema";
import { bundleItems, bundleWithItems, loadBundle } from "../validate";

describe("Wave 9 #835.4 — Sheet-content library schemas & built-in bundle", () => {
  it("registers spec_sheet, detail_assembly, and standard_legend in schema metadata", () => {
    expect(ITEM_SECTIONS.spec_sheet).toBe("specSheets");
    expect(ITEM_SECTIONS.detail_assembly).toBe("detailAssemblies");
    expect(ITEM_SECTIONS.standard_legend).toBe("standardLegends");
    expect(LIBRARY_ITEM_TYPES).toEqual(
      expect.arrayContaining(["spec_sheet", "detail_assembly", "standard_legend"]),
    );
    expect(ITEM_TYPE_LABELS.spec_sheet).toBe("Specification sheet");
    expect(ITEM_TYPE_LABELS.detail_assembly).toBe("Detail assembly");
    expect(ITEM_TYPE_LABELS.standard_legend).toBe("Standard legend");
  });

  it("enforces strict Zod validation for specSheetItemSchema, detailAssemblyItemSchema, and standardLegendItemSchema", () => {
    const validSpec = specSheetItemSchema.safeParse({
      id: "firm:spec_sheet:hvac_23",
      revision: 1,
      key: "firm:spec_sheet:hvac_23",
      name: "Firm Division 23 Specs",
      discipline: "mechanical",
      csiDivision: "23",
      definition: { kind: "spec_sheet", sections: [{ csiNumber: "23 05 00", heading: "GENERAL", clauses: ["Comply with IMC."] }] },
    });
    expect(validSpec.success).toBe(true);

    // Extra unknown field refused by .strict()
    const badSpec = specSheetItemSchema.safeParse({
      id: "firm:spec_sheet:bad",
      revision: 1,
      key: "firm:spec_sheet:bad",
      name: "Bad",
      definition: {},
      extraField: true,
    });
    expect(badSpec.success).toBe(false);

    // Detail assembly requires either assemblyId or definition
    const missingRef = detailAssemblyItemSchema.safeParse({
      id: "firm:detail:empty",
      revision: 1,
      key: "firm:detail:empty",
      name: "Missing ref",
    });
    expect(missingRef.success).toBe(false);

    const validDetail = detailAssemblyItemSchema.safeParse({
      id: "firm:detail:takeoff",
      revision: 1,
      key: "firm:detail:takeoff",
      name: "45° Takeoff",
      discipline: "mechanical",
      assemblyId: "mechanical.duct_branch_takeoff_45",
      defaultScale: 12,
    });
    expect(validDetail.success).toBe(true);

    // Standard legend enforces LegendTableSpec shape
    const badLegend = standardLegendItemSchema.safeParse({
      id: "firm:legend:bad",
      revision: 1,
      key: "firm:legend:bad",
      name: "Bad legend",
      definition: { kind: "keynotes" },
    });
    expect(badLegend.success).toBe(false);

    const validLegend = standardLegendItemSchema.safeParse({
      id: "firm:legend:elec",
      revision: 1,
      key: "firm:legend:elec",
      name: "Firm Electrical Legend",
      discipline: "electrical",
      title: "ELECTRICAL SYMBOLS",
      definition: { kind: "legend", discipline: "electrical", includeSystems: true, columns: 2 },
    });
    expect(validLegend.success).toBe(true);
  });

  it("ships starter CSI spec sheets and discipline legends in AEC_LIBRARY and loads cleanly via FileLibraryProvider", async () => {
    expect(BUILTIN_SPEC_SHEETS.map((s) => s.id)).toEqual([
      BUILTIN_SPEC_SHEET_MECHANICAL_ID,
      BUILTIN_SPEC_SHEET_ELECTRICAL_ID,
      BUILTIN_SPEC_SHEET_PLUMBING_ID,
    ]);
    expect(BUILTIN_STANDARD_LEGENDS.map((l) => l.id)).toEqual([
      BUILTIN_LEGEND_MECHANICAL_ID,
      BUILTIN_LEGEND_ELECTRICAL_ID,
      BUILTIN_LEGEND_PLUMBING_ID,
    ]);

    const provider = new FileLibraryProvider({
      sources: [builtinLibrarySource()],
      env: { formula: bimFormulaEngine, units: bimUnitsCatalog, registry: fieldProviderRegistry() },
    });
    await provider.load();

    const specs = await provider.list("builtin", { type: "spec_sheet" });
    expect(specs.map((s) => s.id)).toEqual(BUILTIN_SPEC_SHEETS.map((s) => s.id));

    const legends = await provider.list("builtin", { type: "standard_legend" });
    expect(legends.map((l) => l.id)).toEqual(BUILTIN_STANDARD_LEGENDS.map((l) => l.id));

    const mechSpec = await provider.get(BUILTIN_SPEC_SHEET_MECHANICAL_ID);
    expect(mechSpec.type).toBe("spec_sheet");
    expect(mechSpec.body.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("round-trips specSheets, detailAssemblies, and standardLegends through bundleItems, bundleWithItems, and parseItem", () => {
    const rawBundle = {
      ...AEC_LIBRARY,
      detailAssemblies: [
        {
          id: "aec:detail_assembly:takeoff_45",
          revision: 1,
          key: "aec:detail_assembly:takeoff_45",
          name: "45° Branch Takeoff",
          discipline: "mechanical",
          category: "duct_fittings",
          assemblyId: "mechanical.duct_branch_takeoff_45",
          defaultScale: 12,
        },
      ],
    };

    const parsed = libraryBundleSchema.parse(rawBundle);
    const items = bundleItems(parsed);
    const rebuilt = bundleWithItems(parsed, items);

    expect(rebuilt.specSheets).toEqual(parsed.specSheets);
    expect(rebuilt.detailAssemblies).toEqual(parsed.detailAssemblies);
    expect(rebuilt.standardLegends).toEqual(parsed.standardLegends);

    const loaded = loadBundle(rebuilt, {
      formula: bimFormulaEngine,
      units: bimUnitsCatalog,
      registry: fieldProviderRegistry(),
    });
    expect(loaded.ok).toBe(true);

    const single = parseItem(makeItem("detail_assembly", parsed.detailAssemblies[0]!));
    expect(single.ok).toBe(true);
  });
});
