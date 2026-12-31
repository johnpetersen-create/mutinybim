/** @jest-environment node */
import { serverProtocol } from "@permitzip/bim-sync";
import {
  DEFAULT_SETTINGS,
  asElementId,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { resolveSetSheetsChecked } from "@permitzip/bim-sheets";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import {
  cost,
  defineScript,
  documents,
  runScript,
  sliceModel,
  type DeltaCarbonFactorSourceDef,
  type CostSourceDef,
} from "../src";

function applyAll(start: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let model = start;
    for (const cmd of commands) {
      const res = executeCommand(model, cmd);
      if (!res.ok) throw new Error(res.error.message);
      model = res.model;
    }
    return model;
  });
}

function baseModel(modelId: string): ModelState {
  const empty: ModelState = {
    modelId,
    revision: 5 as Revision,
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const commands: Command[] = [
    { type: "create_level", levelId: asElementId("L1"), name: "Level 1", elevationMm: 0 },
    {
      type: "create_element",
      elementId: asElementId("w-1"),
      kind: "wall",
      levelId: asElementId("L1"),
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } },
      size: { thicknessMm: 200 },
    } as Command,
    {
      type: "create_element",
      elementId: asElementId("w-2"),
      kind: "wall",
      levelId: asElementId("L1"),
      placement: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 3000, y: 4000 } },
      size: { thicknessMm: 200 },
    } as Command,
    { type: "create_sheet", sheetId: "sheet-a101", number: "A-101", name: "FLOOR PLAN", discipline: "architecture", group: "Architecture" },
    { type: "create_sheet_set", setId: "set-permit", name: "Permit Set", sheetIds: ["sheet-a101"], purpose: "Permit issuance" },
  ];
  return applyAll(empty, commands);
}

const BOOK: CostSourceDef = {
  id: "gc-private-book",
  party: { kind: "gc", id: "gc-party", label: "Private GC" },
  visibility: { kind: "party_only" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  rates: () => [
    {
      groupKey: "class:arch.wall",
      measure: "qto.length",
      per: "m",
      unitRate: { minor: 25_000, currency: "USD" },
      provenance: { ownedBy: { party: "gc-party" }, source: "Private GC", date: "2026-12-01" },
    },
    {
      groupKey: "kind:wall",
      measure: "qto.length",
      per: "m",
      unitRate: { minor: 25_000, currency: "USD" },
      provenance: { ownedBy: { party: "gc-party" }, source: "Private GC", date: "2026-12-01" },
    },
  ],
};

const CARBON: DeltaCarbonFactorSourceDef = {
  id: "epd-walls-2026",
  source: "Project EPD Table",
  version: "2026.1",
  factors: () => [
    {
      id: "fac-arch-wall-m",
      groupKey: "class:arch.wall",
      measure: "qto.length",
      per: "m",
      kgCO2ePerUnit: 110,
      module: "A1-A3",
    },
    {
      id: "fac-wall-m",
      groupKey: "kind:wall",
      measure: "qto.length",
      per: "m",
      kgCO2ePerUnit: 110,
      module: "A1-A3",
    },
  ],
};

describe("cost.carbonDelta and documents.changeSummarySheet (#2274)", () => {
  it("withholds prices by default, computes carbon A1-A3, attaches to a saved sheet set, and passes Print Proof", async () => {
    const packs = PackSet.create([]);
    const model = baseModel("chg-summary-default");
    bindModelPacks(model.modelId, packs);

    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const change = cost.quantityChange(ctx, { added: ["w-2"] });
        const priced = cost.priceDelta(ctx, change.lines, BOOK.id, "gc-party", { sources: [BOOK] });
        const carbon = cost.carbonDelta(change.lines, CARBON);
        const page = documents.changeSummarySheet(ctx, {
          id: "sheet-chg-1",
          number: "G-936",
          change,
          from: "Issue 1",
          to: "Issue 2",
          priced,
          // showAmounts omitted -> defaults to false (withheld!)
          carbon,
          sheetSet: "Permit Set",
          sheetSetPosition: "start",
        });
        const proof = documents.proofSheet(ctx, page.sheetId);
        ctx.report("page", page);
        ctx.report("proof", proof.counts);
      },
    });

    const result = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features),
      scriptHash: "sha256:chg-default",
      values: {},
      packs,
    });
    if (result.kind !== "edits") throw new Error(`Expected edits, got ${result.kind}`);
    const page = result.report?.find((r) => r.label === "page")?.value as {
      sheetId: string;
      cost: { state: string; totalText: string | null };
      carbon: { state: string; totalKgCO2e: number | null };
      sheetSet?: { id: string; sheetIds: string[] };
    };
    expect(page.cost.state).toBe("withheld");
    expect(page.cost.totalText).toBeNull();
    expect(page.carbon.state).toBe("computed");
    expect(page.carbon.totalKgCO2e).toBeCloseTo(330, 6); // 3 m * 110 kgCO2e/m
    expect(page.sheetSet).toEqual({ id: "set-permit", name: "Permit Set", sheetIds: ["sheet-chg-1", "sheet-a101"] });
    expect(result.report?.find((r) => r.label === "proof")?.value).toMatchObject({ collision: 0, note_overhang: 0 });

    // No monetary text may exist in any emitted command when showAmounts is false!
    const allCommands = result.batches.flatMap((b) => b.commands);
    expect(JSON.stringify(allCommands)).not.toMatch(/\$|USD|750\.00|Private GC/);

    // Applying to the model attaches the sheet so drawing-set issuance resolves it cleanly in print order.
    const updatedModel = applyAll(model, allCommands);
    const updatedSet = updatedModel.elements["set-permit"];
    if (!updatedSet || updatedSet.kind !== "sheet_set") throw new Error("missing sheet_set");
    const resolved = resolveSetSheetsChecked(updatedModel, updatedSet.sheetIds);
    expect(resolved.missing).toEqual([]);
    expect(resolved.duplicateNumber).toBeNull();
    expect(resolved.sheets.map((s) => s.number)).toEqual(["G-936", "A-101"]);
  });

  it("prints opt-in priced columns and reads from cost.versionDelta when showAmounts: true", async () => {
    const packs = PackSet.create([]);
    const model = baseModel("chg-summary-version-delta");
    bindModelPacks(model.modelId, packs);

    const script = defineScript({
      kind: "layout",
      reads: { all: true, versionDelta: { from: "Issue 1", to: "Issue 2" } },
      parameters: {},
      run(ctx) {
        const change = cost.versionDelta(ctx);
        const priced = cost.priceDelta(ctx, change.lines, BOOK.id, "gc-party", { sources: [BOOK] });
        const page = documents.changeSummarySheet(ctx, {
          id: "sheet-chg-priced",
          number: "G-936P",
          titleBlock: "ansi_b_mutinybim",
          change,
          priced,
          showAmounts: true,
          // carbon omitted -> "Not estimated"
          sheetSet: "set-permit",
        });
        ctx.report("page", page);
        ctx.report("proof", documents.proofSheet(ctx, page.sheetId).counts);
      },
    });

    const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features, {}, {
      versionDelta: {
        modelId: model.modelId,
        from: { versionId: "v-1", name: "Issue 1", revision: 2 },
        to: { versionId: "v-2", name: "Issue 2", revision: 5 },
        changedCount: 1,
        elements: { added: 1, modified: 0, removed: 0, byKind: [{ kind: "wall", added: 1, modified: 0, removed: 0 }] },
        lines: [
          {
            group: "kind:wall",
            measure: "qto.length",
            unit: "m",
            delta: 3,
            label: "+9.8 ft of wall",
            contributors: [{ elementId: "w-2", before: 0, after: 3, existsBefore: false, existsAfter: true, changedHostedIds: [] }],
          },
        ],
        digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
      },
    });

    const result = await runScript(script, { slice, scriptHash: "sha256:chg-vdelta", values: {}, packs });
    if (result.kind !== "edits") throw new Error(`Expected edits, got ${result.kind}`);
    const page = result.report?.find((r) => r.label === "page")?.value as {
      cost: { state: string; totalText: string };
      carbon: { state: string; totalText: string };
      sheetSet: { sheetIds: string[] };
    };
    expect(page.cost.state).toBe("computed");
    expect(page.cost.totalText).toBe("+$750.00");
    expect(page.carbon.state).toBe("not_estimated");
    expect(page.carbon.totalText).toBe("Not estimated");
    expect(page.sheetSet.sheetIds).toEqual(["sheet-a101", "sheet-chg-priced"]);
    expect(result.report?.find((r) => r.label === "proof")?.value).toMatchObject({ collision: 0, note_overhang: 0 });
  });

  it("refuses unknown sheet sets and invalid options cleanly before mutating", async () => {
    const packs = PackSet.create([]);
    const model = baseModel("chg-summary-refuse");
    bindModelPacks(model.modelId, packs);

    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const change = cost.quantityChange(ctx, { added: ["w-2"] });
        const errors: string[] = [];
        for (const fn of [
          () => documents.changeSummarySheet(ctx, { number: "G-936", change, sheetSet: "No Such Set" }),
          () => documents.changeSummarySheet(ctx, { number: "", change }),
          () => documents.changeSummarySheet(ctx, { number: "G-936", change, showAmounts: "yes" as unknown as boolean }),
        ]) {
          try {
            fn();
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          }
        }
        ctx.report("errors", errors);
      },
    });

    const result = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], serverProtocol().features),
      scriptHash: "sha256:chg-refuse",
      values: {},
      packs,
    });
    if (result.kind !== "edits") throw new Error(`Expected edits, got ${result.kind}`);
    expect(result.batches.flatMap((b) => b.commands)).toEqual([]);
    const errors = result.report?.find((r) => r.label === "errors")?.value as string[];
    expect(errors).toHaveLength(3);
    expect(errors[0]).toMatch(/Sheet set.*does not exist/i);
    expect(errors[1]).toMatch(/sheet a number/i);
    expect(errors[2]).toMatch(/showAmounts must be true or false/i);
  });
});
