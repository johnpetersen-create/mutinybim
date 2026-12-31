/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { serverProtocol } from "@permitzip/bim-sync";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { cost, defineScript, runScript, schedule, sliceModel, type CostRateTableImport, type PricedTakeoff, type ScriptContext } from "../src";

function buildModel(commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let model: ModelState = { modelId: "kit-rate-table", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of commands) {
      const res = executeCommand(model, command);
      if (!res.ok) throw new Error(`Command failed: ${res.error.message}`);
      model = res.model;
    }
    return model;
  });
}

const sampleModel = () =>
  buildModel([
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "create_element", elementId: "w1", levelId: "L1", kind: "wall",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3048, y: 0 } },
    },
    {
      type: "create_element", elementId: "w2", levelId: "L1", kind: "wall",
      size: { thicknessMm: 200, heightMm: 3000 },
      placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 3048, y: 4000 } },
    },
    { type: "set_classification", elementIds: ["w1"], system: "firm:csi_2018", code: "03 30 00" },
    { type: "set_classification", elementIds: ["w2"], system: "firm:csi_2018", code: "05 12 00" },
  ]);

const TABLE = [
  "Code,Item,Measure,Unit,Rate,Mat,LabHrs,LabRate,Equip",
  "03 30 00,Wall,qto.length,LF,150.00,80.00,0.5,100.00,10.00",
  "09 91 00,Unused painting,qto.area,SF,4.50,,,,",
].join("\n");

const BASE_SPEC = {
  id: "gc-unit-rates",
  party: { kind: "gc" as const, id: "gc-1", label: "Example GC" },
  basis: "estimate" as const,
  currency: "USD",
  effectiveDate: "2027-03-01",
  visibility: { kind: "party_only" as const },
  columns: {
    code: "Code", description: "Item", measure: "Measure", per: "Unit", rate: "Rate",
    breakdown: { material: "Mat", laborHours: "LabHrs", laborRate: "LabRate", equipment: "Equip" },
  },
  target: { system: "firm:csi_2018" },
  unitSpellings: { LF: "ft", SF: "ft2" },
};

async function runWith(reads: { all?: boolean; levels?: boolean }, body: (ctx: ScriptContext) => unknown) {
  const model = sampleModel();
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => void ctx.report("out", body(ctx) as never) });
  return runScript(script, { slice: sliceModel(model, reads, [], [...serverProtocol().features]), values: {}, scriptHash: "kit-rate-table" });
}

describe("cost.sourceFromTable from a script", () => {
  it("links staged quantities, time and materials from one working takeoff", async () => {
    const output = await runWith({ all: true }, (ctx) => {
      const { source } = cost.sourceFromTable(ctx, TABLE.replace("150.00", "140.00"), BASE_SPEC);
      const estimate = () => cost.constructionEstimate(ctx, cost.price(ctx, source.id, "gc-1", { sources: [source] }));
      const first = estimate();
      schedule.addStage(ctx, { id: "shell", name: "Shell", elementIds: ["w1"], plannedStart: "2027-03-02", plannedFinish: "2027-03-04" });
      return { first, revised: estimate() };
    });
    const result = output.report?.[0]?.value as Record<"first" | "revised", ReturnType<typeof cost.constructionEstimate>>;
    expect(result.first.stages).toMatchObject([{ stageId: null, amount: 140000 }]);
    expect(result.revised.stages).toMatchObject([{
      stageId: "shell", name: "Shell", plannedStart: "2027-03-02", plannedFinish: "2027-03-04",
      laborHours: 5, labor: 50000, material: 80000, equipment: 10000, amount: 140000,
    }]);
    expect(result.revised.total).toEqual(result.first.total);
    expect(result.revised.summary).toEqual(result.first.summary);
  });

  it("imports breakdown columns, reports coverage and breakdownGaps, and prices with breakdownTotals", async () => {
    const output = await runWith({ all: true }, (ctx) => {
      const imported = cost.sourceFromTable(ctx, TABLE, { ...BASE_SPEC, coverage: true });
      const priced = cost.price(ctx, imported.source.id, "gc-1", { sources: [imported.source] });
      return { report: imported.report, priced };
    });
    const out = output.report?.[0]?.value as { report: CostRateTableImport["report"]; priced: PricedTakeoff };
    expect(out.report.breakdownGaps).toHaveLength(1);
    expect(out.report.breakdownGaps?.[0]).toMatchObject({ code: "03 30 00", gapMinor: 1_000 });
    expect(out.report.coverage).toEqual({
      modelKeys: 2,
      matchedModelKeys: 1,
      unmatchedModelKeys: [{ key: "05 12 00", groupLabel: "05 12 00", measures: expect.arrayContaining(["qto.length"]), elementCount: 1 }],
      unusedTableRows: [{ row: 3, code: "09 91 00", measure: "qto.area", per: "ft2", description: "Unused painting" }],
      untargetedElementCount: 0,
    });
    expect(out.priced.breakdownGaps).toHaveLength(1);
    expect(out.priced.breakdownTotals?.laborHours).toBeCloseTo(5, 2);
    expect(out.priced.total).toEqual({ minor: 150_000, currency: "USD" });
  });

  it("refuses coverage: true when reads are partial, while plain import still works on partial reads", async () => {
    await expect(runWith({ levels: true }, (ctx) => cost.sourceFromTable(ctx, TABLE, { ...BASE_SPEC, coverage: true }))).rejects.toThrow(/reads: \{ all: true \}/);
    const plain = await runWith({ levels: true }, (ctx) => cost.sourceFromTable(ctx, TABLE, BASE_SPEC).report);
    expect((plain.report?.[0]?.value as CostRateTableImport["report"]).accepted).toBe(2);
  });

  it("refuses unknown option keys on columns.breakdown and coverage", async () => {
    await expect(
      runWith({ all: true }, (ctx) =>
        cost.sourceFromTable(ctx, TABLE, {
          ...BASE_SPEC,
          columns: { ...BASE_SPEC.columns, breakdown: { material: "Mat", materials: "Mat" } as never },
        }),
      ),
    ).rejects.toThrow(/materials/);
    await expect(
      runWith({ all: true }, (ctx) =>
        cost.sourceFromTable(ctx, TABLE, { ...BASE_SPEC, coverage: { phase: "phase-1" } as never }),
      ),
    ).rejects.toThrow(/phase/);
  });
});
