/**
 * @jest-environment node
 * @mutinybim-bare-kernel
 */
import {
  STARTER_RULE_TABLE_MAX_ENTRIES,
  resolveStarterRuleTable,
  starterRuleBasisToValueBasis,
  starterRuleTableProblems,
  type StarterRuleTable,
} from "@permitzip/bim-kernel/policy";

function sampleTable(): StarterRuleTable {
  return {
    id: "starter_rule_table:firm:starter.module_a",
    key: "firm:starter.module_a",
    revision: 2,
    contentHash: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    name: "Firm Module A Starter Rules",
    templateKey: "module_a",
    category: "standard",
    unitSystem: "imperial",
    edition: "Firm Guide 2026",
    entries: [
      {
        key: "span.primary",
        label: "Primary span",
        value: 40,
        unit: "ft",
        basis: "firm_standard",
        source: "Firm planning manual section 3",
        min: 20,
        max: 80,
      },
      {
        key: "height.nominal",
        label: "Nominal height",
        value: 32,
        unit: "ft",
        basis: "rule_of_thumb",
        source: "Preliminary layout rule of thumb",
        min: 12,
        max: 60,
      },
      {
        key: "thickness.shell",
        label: "Shell thickness",
        value: 8,
        unit: "in",
        basis: "assumed",
        source: "Early placeholder prior to engineering sizing",
        min: 4,
        max: 24,
      },
      {
        key: "code.min_clearance",
        label: "Minimum clearance",
        value: 10,
        unit: "ft",
        basis: "code_minimum",
        source: "Adopted reference table 4.2",
        min: 8,
        max: 20,
        reviewRequired: false,
      },
      {
        key: "profile.mode",
        label: "Default profile mode",
        value: "standard_grid",
        basis: "firm_standard",
        source: "Firm standard profile map",
      },
      {
        key: "flags.include_core",
        label: "Include core zone",
        value: true,
        basis: "owner_brief",
        source: "Owner template brief v1",
      },
    ],
  };
}

describe("starterRuleTableProblems", () => {
  it("accepts a valid starter rule table", () => {
    expect(starterRuleTableProblems(sampleTable())).toEqual([]);
  });

  it("refuses missing or empty source citations", () => {
    const base = sampleTable();
    const bad: StarterRuleTable = {
      ...base,
      entries: base.entries.map((e, i) => (i === 0 ? { ...e, source: "   " } : e)),
    };
    const problems = starterRuleTableProblems(bad);
    expect(problems.some((p) => p.includes("source is required"))).toBe(true);
  });

  it("refuses duplicate entry keys", () => {
    const base = sampleTable();
    const dup: StarterRuleTable = {
      ...base,
      entries: [...base.entries, { ...base.entries[0]! }],
    };
    const problems = starterRuleTableProblems(dup);
    expect(problems.some((p) => p.includes('duplicate entry key "span.primary"'))).toBe(true);
  });

  it("refuses non-finite numbers, invalid min/max bounds, and out-of-bounds values", () => {
    const base = sampleTable();
    const badNumbers: StarterRuleTable = {
      ...base,
      entries: [
        { ...base.entries[0]!, value: Number.NaN },
        { ...base.entries[1]!, min: 50, max: 20 },
        { ...base.entries[2]!, value: 30, min: 4, max: 24 },
        { ...base.entries[4]!, min: 1 },
      ],
    };
    const problems = starterRuleTableProblems(badNumbers);
    expect(problems.some((p) => p.includes("finite number"))).toBe(true);
    expect(problems.some((p) => p.includes("min (50) exceeds max (20)"))).toBe(true);
    expect(problems.some((p) => p.includes("value (30) exceeds max (24)"))).toBe(true);
    expect(problems.some((p) => p.includes("min/max bounds are only valid on numeric entries"))).toBe(true);
  });

  it("refuses empty or oversized tables", () => {
    const base = sampleTable();
    expect(starterRuleTableProblems({ ...base, entries: [] }).some((p) => p.includes("at least one rule entry"))).toBe(true);
    const tooMany = Array.from({ length: STARTER_RULE_TABLE_MAX_ENTRIES + 1 }, (_, i) => ({
      key: `entry.${i}`,
      label: `Entry ${i}`,
      value: i,
      basis: "firm_standard" as const,
      source: "Firm catalog",
    }));
    expect(starterRuleTableProblems({ ...base, entries: tooMany }).some((p) => p.includes("exceeding the maximum"))).toBe(true);
  });
});

describe("resolveStarterRuleTable", () => {
  it("resolves firm table defaults with provenance, unverified keys, and kernel-compatible ValueBasis", () => {
    const res = resolveStarterRuleTable(sampleTable());
    expect(res.values["span.primary"]).toBe(40);
    expect(res.values["profile.mode"]).toBe("standard_grid");
    expect(res.values["flags.include_core"]).toBe(true);
    expect(res.overridesApplied).toEqual([]);
    expect(res.unverifiedKeys).toEqual(["height.nominal", "thickness.shell"]);
    expect(res.provenance).toHaveLength(6);
    expect(res.provenance.every((row) => row.origin === "firm_table" && !row.overridden)).toBe(true);
    expect(res.basisByKey["thickness.shell"]).toEqual(
      starterRuleBasisToValueBasis({ basis: "assumed", source: "Early placeholder prior to engineering sizing" }),
    );
    expect(res.basisByKey["thickness.shell"]?.maturity).toBe("assumed");
    expect(res.basisByKey["thickness.shell"]?.source?.kind).toBe("person");
    expect(res.summary).toContain("6 rules resolved (0 overridden, 2 need review)");
  });

  it("merges caller overrides, tracks provenance, converts override units for bounds checks, and updates unverifiedKeys", () => {
    const res = resolveStarterRuleTable(sampleTable(), {
      overrides: {
        "height.nominal": {
          value: 36,
          basis: "owner_brief",
          source: "Owner brief rev B",
          note: "High-rack clearance",
        },
        "thickness.shell": {
          value: 254,
          unit: "mm",
          basis: "firm_standard",
          source: "Structural preliminary memo",
        },
      },
    });
    expect(res.values["height.nominal"]).toBe(36);
    expect(res.values["thickness.shell"]).toBe(10); // 254 mm -> 10 in
    expect(res.overridesApplied).toEqual(["height.nominal", "thickness.shell"]);
    expect(res.unverifiedKeys).toEqual([]);
    const heightRow = res.provenance.find((r) => r.key === "height.nominal");
    expect(heightRow).toMatchObject({
      origin: "caller_override",
      overridden: true,
      basis: "owner_brief",
      source: "Owner brief rev B",
      note: "High-rack clearance",
      reviewRequired: false,
    });
    const heightEntry = res.entries.find((e) => e.key === "height.nominal");
    expect(heightEntry?.tableValue).toBe(32);
    expect(heightEntry?.tableBasis).toBe("rule_of_thumb");
  });

  it("converts units cleanly when targetUnitSystem is requested", () => {
    const res = resolveStarterRuleTable(sampleTable(), { targetUnitSystem: "metric" });
    expect(res.table.unitSystem).toBe("metric");
    expect(res.values["span.primary"]).toBeCloseTo(12.192, 3);
    expect(res.entries.find((e) => e.key === "span.primary")?.unit).toBe("m");
    expect(res.values["thickness.shell"]).toBeCloseTo(203.2, 1);
    expect(res.entries.find((e) => e.key === "thickness.shell")?.unit).toBe("mm");
    expect(res.values["profile.mode"]).toBe("standard_grid");
  });

  it("refuses unknown override keys, type mismatches, incompatible override units, and out-of-bounds overrides", () => {
    const table = sampleTable();
    expect(() => resolveStarterRuleTable(table, { overrides: { "unknown.key": { value: 1 } } })).toThrow(/not defined in starter rule table/);
    expect(() => resolveStarterRuleTable(table, { overrides: { "span.primary": { value: "forty" } } })).toThrow(/expected number/);
    expect(() => resolveStarterRuleTable(table, { overrides: { "span.primary": { value: 120 } } })).toThrow(/exceeds max \(80 ft\)/);
    expect(() => resolveStarterRuleTable(table, { overrides: { "span.primary": { value: 10 } } })).toThrow(/below min \(20 ft\)/);
    expect(() => resolveStarterRuleTable(table, { overrides: { "span.primary": { value: 10, unit: "kg" } } })).toThrow(/cannot be converted to table unit "ft"/);
    expect(() => resolveStarterRuleTable(table, { overrides: { "span.primary": { value: 45, source: "   " } } })).toThrow(/source must be a non-empty string/);
  });
});
