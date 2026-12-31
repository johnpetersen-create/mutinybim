/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  carbonQuantityDeltas,
  changeSummary,
  changeSummaryNoteCommands,
  executeCommand,
  sheetProof,
  type DeltaCarbonFactorSourceDef,
  type Command,
  type ModelState,
  type PricedDelta,
  type QuantityDeltaEvidence,
  type Revision,
} from "../src";

const SAMPLE_LINES: readonly QuantityDeltaEvidence[] = [
  {
    group: "class:test.inlet",
    classId: "test.inlet",
    measure: "qto.count",
    unit: "ea",
    delta: 2,
    label: "+2 storm inlet",
    contributors: [
      { elementId: "ci-1", before: 0, after: 1, existsBefore: false, existsAfter: true, changedHostedIds: [] },
      { elementId: "ci-2", before: 0, after: 1, existsBefore: false, existsAfter: true, changedHostedIds: [] },
    ],
  },
  {
    group: "class:test.outfall",
    classId: "test.outfall",
    measure: "qto.count",
    unit: "ea",
    delta: 1,
    label: "+1 outfall",
    contributors: [
      { elementId: "of-1", before: 0, after: 1, existsBefore: false, existsAfter: true, changedHostedIds: [] },
    ],
  },
];

const SAMPLE_ELEMENTS = {
  added: 3,
  modified: 0,
  removed: 0,
  byKind: [{ kind: "part", added: 3, modified: 0, removed: 0 }],
};

const SAMPLE_PRICED: PricedDelta = {
  source: {
    id: "gc-book-2026",
    party: { kind: "gc", id: "gc-1", label: "Acme GC" },
    basis: "estimate",
    currency: "USD",
    effectiveDate: "2026-12-01",
  },
  lines: [
    {
      group: "class:test.inlet",
      measure: "qto.count",
      label: "+2 storm inlet",
      quantity: 2,
      per: "ea",
      unitRate: { minor: 400_000, currency: "USD" },
      amount: { minor: 800_000, currency: "USD" },
    },
  ],
  noRate: [{ group: "class:test.outfall", label: "+1 outfall" }],
  unchanged: [],
  total: { minor: 800_000, currency: "USD" },
  coverage: { status: "partial", pricedCount: 1, unpricedCount: 1 },
};

const SAMPLE_CARBON_SOURCE: DeltaCarbonFactorSourceDef = {
  id: "epd-sample",
  source: "Sample A1-A3 EPDs",
  version: "2026.1",
  factors: () => [
    { id: "fac-inlet", classId: "test.inlet", measure: "qto.count", per: "ea", kgCO2ePerUnit: 450, module: "A1-A3" },
  ],
};

function sheetModelWith(commands: readonly Command[], sheetId: string, titleBlock?: "arch_d_mutinybim" | "ansi_b_mutinybim"): ModelState {
  let model: ModelState = { modelId: "change-summary-test", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const create: Command = {
    type: "create_sheet",
    sheetId,
    number: "G-936",
    name: "CHANGE SUMMARY",
    discipline: "general",
    group: "General",
    ...(titleBlock ? { titleBlock } : {}),
  };
  for (const cmd of [create, ...commands]) {
    const applied = executeCommand(model, cmd);
    if (!applied.ok) throw new Error(applied.error.message);
    model = applied.model;
  }
  return model;
}

describe("changeSummary and changeSummaryNoteCommands (#2274)", () => {
  it("prints quantities only by default with zero monetary text and Not estimated carbon", () => {
    const summary = changeSummary({
      basis: { modelId: "m1", revision: 12 },
      source: "version_delta",
      fromLabel: "Issue 1",
      toLabel: "Issue 2",
      fromRevision: 4,
      toRevision: 12,
      changedCount: 3,
      elements: SAMPLE_ELEMENTS,
      lines: SAMPLE_LINES,
      digest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    });

    expect(summary.cost.state).toBe("not_set");
    expect(summary.cost.showAmounts).toBe(false);
    expect(summary.cost.totalText).toBeNull();
    expect(summary.carbon.state).toBe("not_estimated");
    expect(summary.carbon.totalKgCO2e).toBeNull();
    expect(summary.carbon.totalText).toBe("Not estimated");
    expect(summary.rows.every((r) => r.amount === undefined && r.costState === "not_set")).toBe(true);

    const commands = changeSummaryNoteCommands(summary, "sheet-1", "chg");
    const serialized = JSON.stringify(commands);
    expect(serialized).not.toMatch(/\$|USD/);
    expect(serialized).toContain("Not estimated");
    expect(serialized).not.toContain("0 kgCO2e");

    const model = sheetModelWith(commands, "sheet-1");
    expect(sheetProof(model, "sheet-1").findings).toEqual([]);
  });

  it("withholds monetary amounts when priced is passed without showAmounts: true", () => {
    const summary = changeSummary({
      basis: { modelId: "m1", revision: 12 },
      source: "version_delta",
      fromLabel: "Issue 1",
      toLabel: "Issue 2",
      elements: SAMPLE_ELEMENTS,
      lines: SAMPLE_LINES,
      digest: "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
      priced: SAMPLE_PRICED,
      showAmounts: false,
    });

    expect(summary.cost.state).toBe("withheld");
    expect(summary.cost.totalText).toBeNull();
    expect(summary.rows.every((r) => r.amount === undefined && r.costState === "withheld")).toBe(true);

    const commands = changeSummaryNoteCommands(summary, "sheet-2", "chg2");
    const serialized = JSON.stringify(commands);
    expect(serialized).not.toMatch(/\$|USD|8,000|Acme GC/);
    expect(serialized).toContain("WITHHELD");
  });

  it("renders opt-in priced columns, explicit unpriced lines, and partial carbon A1-A3 cleanly on Arch D and ANSI B", () => {
    const carbon = carbonQuantityDeltas(SAMPLE_LINES, SAMPLE_CARBON_SOURCE);
    const summary = changeSummary({
      basis: { modelId: "m1", revision: 12 },
      source: "version_delta",
      fromLabel: "Issue 1",
      toLabel: "Issue 2",
      fromRevision: 4,
      toRevision: 12,
      elements: SAMPLE_ELEMENTS,
      lines: SAMPLE_LINES,
      digest: "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
      priced: SAMPLE_PRICED,
      showAmounts: true,
      carbon,
    });

    expect(summary.cost.state).toBe("partial");
    expect(summary.cost.totalText).toBe("+$8,000.00");
    expect(summary.cost.unpricedLabels).toEqual(["+1 outfall"]);
    expect(summary.rows[0]).toMatchObject({ amount: "+$8,000.00", costState: "priced", kgCO2e: 900, carbonState: "factored" });
    expect(summary.rows[1]).toMatchObject({ costState: "unpriced", carbonState: "unfactored", carbonText: "UNFACTORED" });
    expect(summary.carbon.state).toBe("partial");
    expect(summary.carbon.totalKgCO2e).toBe(900);
    expect(summary.carbon.unfactoredLabels).toEqual(["+1 outfall"]);

    for (const tb of ["arch_d_mutinybim", "ansi_b_mutinybim"] as const) {
      const sheetId = `sheet-${tb}`;
      const commands = changeSummaryNoteCommands(summary, sheetId, `chg-${tb}`, tb);
      const serialized = JSON.stringify(commands);
      expect(serialized).toContain("+$8,000.00");
      expect(serialized).toContain("Acme GC");
      expect(serialized).toContain("UNPRICED");
      expect(serialized).toContain("+900 kgCO2e");
      expect(serialized).toContain("UNFACTORED");
      const model = sheetModelWith(commands, sheetId, tb);
      expect(sheetProof(model, sheetId).findings).toEqual([]);
    }
  });

  it("reports Not estimated (never 0 kgCO2e) when carbon source matches zero lines", () => {
    const emptyCarbon = carbonQuantityDeltas(SAMPLE_LINES, {
      id: "empty-epd",
      source: "Empty Source",
      version: "1.0",
      factors: () => [],
    });
    const summary = changeSummary({
      basis: { modelId: "m1", revision: 12 },
      source: "quantity_change",
      fromLabel: "Before",
      toLabel: "After",
      elements: SAMPLE_ELEMENTS,
      lines: SAMPLE_LINES,
      digest: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      carbon: emptyCarbon,
    });
    expect(summary.carbon.state).toBe("not_estimated");
    expect(summary.carbon.totalKgCO2e).toBeNull();
    expect(summary.carbon.totalText).toBe("Not estimated");
    expect(summary.carbon.unfactoredLabels).toEqual(["+2 storm inlet", "+1 outfall"]);
  });

  it("refuses with RangeError before creating commands when too many rows overflow the sheet", () => {
    const manyLines: QuantityDeltaEvidence[] = Array.from({ length: 120 }, (_, i) => ({
      group: `class:test.item_${i}`,
      measure: "qto.count",
      unit: "ea",
      delta: i + 1,
      label: `+${i + 1} synthetic element group number ${i}`,
    }));
    const summary = changeSummary({
      basis: { modelId: "m1", revision: 1 },
      source: "quantity_change",
      fromLabel: "A",
      toLabel: "B",
      elements: SAMPLE_ELEMENTS,
      lines: manyLines,
      digest: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
    });
    expect(() => changeSummaryNoteCommands(summary, "sheet-overflow", "ovf", "ansi_b_mutinybim")).toThrow(/does not fit on one sheet/);
  });
});
