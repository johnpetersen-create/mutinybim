/**
 * @jest-environment node
 */
import {
  BUILTIN_FIRM_STARTER_RULE_TABLES,
  FileLibraryProvider,
  LIBRARY_ITEM_TYPES,
  bundleItems,
  bundleWithItems,
  contentHashOf,
  libraryBundleSchema,
  makeItem,
  parseItem,
  starterRuleTableFromItem,
  starterRuleTableItemBody,
} from "@permitzip/bim-library";
import { bimFormulaEngine, bimUnitsCatalog } from "../src/bim-formula";

describe("starter_rule_table firm library items (#2264)", () => {
  it("registers starter_rule_table in LIBRARY_ITEM_TYPES and validates built-in starter rule tables", () => {
    expect(LIBRARY_ITEM_TYPES).toContain("starter_rule_table");
    expect(BUILTIN_FIRM_STARTER_RULE_TABLES.length).toBeGreaterThan(0);

    for (const table of BUILTIN_FIRM_STARTER_RULE_TABLES) {
      const parsed = parseItem({ type: "starter_rule_table", body: table });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      const hash = contentHashOf(parsed.item);
      expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(starterRuleTableFromItem(table).entries.length).toBe(table.entries.length);
    }
  });

  it("round-trips through libraryBundleSchema, bundleItems, bundleWithItems, and defaults missing section to []", () => {
    const sample = BUILTIN_FIRM_STARTER_RULE_TABLES[0]!;
    const bundle = libraryBundleSchema.parse({
      format: "mutinybim-library",
      version: 1,
      id: "firm-starter-lib",
      name: "Firm Starter Library",
      publisher: "Test Firm",
      revision: 1,
      starterRuleTables: [sample],
    });
    const items = bundleItems(bundle);
    expect(items.filter((i) => i.type === "starter_rule_table")).toHaveLength(1);
    expect(bundleWithItems(bundle, items).starterRuleTables).toEqual([sample]);

    const legacy = libraryBundleSchema.parse({
      format: "mutinybim-library",
      version: 1,
      id: "legacy-lib",
      name: "Legacy",
      publisher: "Test Firm",
      revision: 1,
    });
    expect(legacy.starterRuleTables).toEqual([]);
  });

  it("loads and publishes reviewed revisions via FileLibraryProvider and refuses invalid tables", async () => {
    const item = starterRuleTableItemBody({
      key: "firm:starter.bay_v1",
      name: "Firm Bay Starter",
      templateKey: "warehouse_bay",
      unitSystem: "imperial",
      entries: [
        {
          key: "bay.width",
          label: "Bay width",
          value: 40,
          unit: "ft",
          basis: "firm_standard",
          source: "Firm standard guide",
          min: 20,
          max: 80,
        },
      ],
    });

    const provider = new FileLibraryProvider({
      sources: [
        {
          scope: { id: "firm", kind: "firm", name: "Firm Library" },
          kind: "bundle",
          writable: true,
          bundle: {
            format: "mutinybim-library",
            version: 1,
            id: "firm-lib",
            name: "Firm Library",
            publisher: "Firm",
            revision: 1,
            starterRuleTables: [],
          },
        },
      ],
      env: { formula: bimFormulaEngine, units: bimUnitsCatalog },
    });

    const published = await provider.publish("firm", makeItem("starter_rule_table", item), 0);
    expect(published.ok).toBe(true);
    if (published.ok) {
      expect(published.summary.type).toBe("starter_rule_table");
      expect(published.summary.revision).toBe(1);
      expect(published.summary.contentHash).toMatch(/^sha256:/);
    }

    const listed = await provider.list("firm", { type: "starter_rule_table" });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.key).toBe("firm:starter.bay_v1");

    // Publishing an invalid table (duplicate key / out of bounds) must be refused.
    const invalid = {
      ...item,
      id: "starter_rule_table:firm:starter.broken",
      key: "firm:starter.broken",
      entries: [
        { ...item.entries[0]!, value: 120, min: 20, max: 80 },
      ],
    };
    const rejected = await provider.publish("firm", makeItem("starter_rule_table", invalid), 0);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.code).toBe("invalid");
      expect(rejected.message).toContain("exceeds max");
    }
  });
});
