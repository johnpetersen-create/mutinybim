/**
 * @jest-environment node
 *
 * #2263 (Later Step 3): Script kit tests for `schedule.compareAssetRegisters`.
 * Covers comparing two registers directly, comparing a baseline register against
 * the live model (`current: "model"` or omitted), copy-role reporting, partial
 * slice refusal, discovery search, and strict upfront option validation.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type PartTypeDefinition, type Revision } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, runScript, schedule, searchReference, sliceModel, type AssetRegister, type ScriptContext } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);

const partType = (familyName: string, typeName: string, manufacturer: string, modelNumber?: string): PartTypeDefinition => ({
  familyName,
  typeName,
  category: "mechanical_equipment",
  typeParams: [
    { name: "manufacturer", label: "Manufacturer", kind: "text" },
    ...(modelNumber ? [{ name: "model_number", label: "Model", kind: "text" as const }] : []),
  ],
  typeValues: {
    manufacturer,
    ...(modelNumber ? { model_number: modelNumber } : {}),
  },
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [800, 600, 1000] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

const el = (e: Record<string, unknown>) => ({ version: 1, authoredRev: {}, ...e }) as unknown as BimElement;

function buildFixtureModel(opts: { readonly addSecond?: boolean; readonly modelNumber?: string; readonly revision?: number }): ModelState {
  const elements: Record<string, BimElement> = {
    L1: el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    "t.pump": el({ id: "t.pump", kind: "part_type", definition: partType("Circulating pump", "Inline", "Example Pumps", opts.modelNumber) }),
    "p-1": el({ id: "p-1", kind: "part", typeId: "t.pump", levelId: "L1", position: { x: 1000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "P-1", values: {} }),
  };
  if (opts.addSecond) {
    elements["p-2"] = el({ id: "p-2", kind: "part", typeId: "t.pump", levelId: "L1", position: { x: 3000, y: 1000 }, offsetMm: 0, rotationDeg: 0, mark: "P-2", values: {} });
  }
  return {
    modelId: "ops-diff-demo",
    revision: (opts.revision ?? 1) as Revision,
    elements,
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

async function runOn(
  model: ModelState,
  body: (ctx: Ctx) => void,
  reads: Parameters<typeof defineScript>[0]["reads"] = { all: true },
) {
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      body(ctx);
      ctx.report("done", true);
    },
  });
  return runScript(script, { slice: sliceModel(model, reads, [], FEATURES), values: {}, scriptHash: "sha256:asset-register-diff-kit" });
}

describe("schedule.compareAssetRegisters (#2263 Later Step 3)", () => {
  it("compares an as-built baseline register against the live model when current is omitted or 'model'", async () => {
    const asBuiltModel = buildFixtureModel({ addSecond: false, revision: 10 });
    const opsModel = buildFixtureModel({ addSecond: true, modelNumber: "CP-200", revision: 14 });

    let baseline!: AssetRegister;
    await runOn(asBuiltModel, (ctx) => {
      baseline = schedule.assetRegister(ctx);
    });

    let diff!: ReturnType<typeof schedule.compareAssetRegisters>;
    const opsRun = await runOn(opsModel, (ctx) => {
      diff = schedule.compareAssetRegisters(ctx, {
        baseline,
        current: "model",
        baselineLabel: "As-built copy",
        currentLabel: "Operations copy",
        baselineRole: "as_built",
        baselineRevision: 10,
        expectRoles: { baseline: "as_built", current: "operations" },
      });
    });

    expect(opsRun.kind).toBe("edits");
    if (opsRun.kind === "edits") expect(opsRun.steps).toBe(0); // strictly read-only
    expect(diff.counts).toMatchObject({
      baselineAssets: 1,
      currentAssets: 2,
      added: 1,
      removed: 0,
      changed: 1,
      rekeyed: 0,
      unchanged: 0,
    });
    expect(diff.added.map((r) => r.elementId)).toEqual(["p-2"]);
    expect(diff.changed[0]?.changes).toEqual([
      { field: "model", before: null, after: "CP-200", beforeSource: "missing", afterSource: "type" },
    ]);
    // Live slice had no branch role -> honestly reported as "unset" and warned against expectRoles.current = "operations".
    expect(diff.current.copyRole).toBe("unset");
    expect(diff.current.revision).toBe(14);
    expect(diff.warnings.some((w) => w.includes('Current copy role is unset; expected "operations"'))).toBe(true);
    // Missing model count dropped from 1 -> 0 (-1).
    expect(diff.gaps.delta.model).toBe(-1);
  });

  it("compares two AssetRegister objects directly without requiring a live model read", async () => {
    const m1 = buildFixtureModel({ addSecond: false, revision: 1 });
    const m2 = buildFixtureModel({ addSecond: false, modelNumber: "CP-99", revision: 2 });

    let r1!: AssetRegister;
    let r2!: AssetRegister;
    await runOn(m1, (ctx) => { r1 = schedule.assetRegister(ctx); });
    await runOn(m2, (ctx) => { r2 = schedule.assetRegister(ctx); });

    let diff!: ReturnType<typeof schedule.compareAssetRegisters>;
    const res = await runOn(m2, (ctx) => {
      diff = schedule.compareAssetRegisters(ctx, {
        baseline: r1,
        current: r2,
        baselineRole: "as_built",
        currentRole: "operations",
        expectRoles: { baseline: "as_built", current: "operations" },
      });
    }, { levels: true });

    expect(res.kind).toBe("edits");
    if (res.kind === "edits") expect(res.steps).toBe(0);
    expect(diff.baseline.copyRole).toBe("as_built");
    expect(diff.current.copyRole).toBe("operations");
    expect(diff.warnings).toEqual([]);
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0]?.changes[0]?.field).toBe("model");
  });

  it("refuses a partial slice when reading current from the live model", async () => {
    const base = buildFixtureModel({ addSecond: false, revision: 1 });
    const m: ModelState = {
      ...base,
      elements: {
        ...base.elements,
        "sp-1": el({
          id: "sp-1",
          kind: "space",
          number: "101",
          name: "Plant",
          levelId: "L1",
          bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }] },
          origin: { kind: "drawn" },
        }),
      },
    };
    let baseline!: AssetRegister;
    await runOn(m, (ctx) => { baseline = schedule.assetRegister(ctx); });

    await expect(
      runOn(m, (ctx) => {
        schedule.compareAssetRegisters(ctx, { baseline, current: "model" });
      }, { levels: true, kinds: ["part"] }),
    ).rejects.toThrow(/reads\.kinds|reads: \{ all: true \}/);
  });

  it("is discoverable via reference search without hurting unrelated queries", () => {
    const opsHits = searchReference("compare operations copy asset register with as-built");
    expect(opsHits.slice(0, 3).map((h) => h.name)).toContain("schedule.compareAssetRegisters");
    const pdfHits = searchReference("which PDF pages are linked");
    expect(pdfHits.slice(0, 3).map((h) => h.name)).toContain("documents.underlays");
  });

  it("refuses unknown options, misspelled nested options, and filter with explicit current register", () => {
    const ctx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
    const emptyReg: AssetRegister = {
      rows: [],
      missing: {
        level: 0,
        space: 0,
        system: 0,
        manufacturer: 0,
        model: 0,
        warrantyEnd: 0,
        expectedLifeYears: 0,
        maintenance: 0,
      },
      summary: [],
      problems: [],
      notPlaced: [],
    };

    expect(() => schedule.compareAssetRegisters(ctx, { baseline: emptyReg, bogusOpt: true } as never)).toThrow(/bogusOpt/);
    expect(() => schedule.compareAssetRegisters(ctx, { baseline: emptyReg, expectRoles: { basline: "as_built" } as never })).toThrow(/basline/);
    expect(() => schedule.compareAssetRegisters(ctx, { baseline: emptyReg, current: "model", filter: { catgories: [] } as never })).toThrow(/catgories/);
    expect(() => schedule.compareAssetRegisters(ctx, { baseline: emptyReg, current: emptyReg, filter: { families: ["Pump"] } })).toThrow(/filter only applies/);
  });
});
