// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS, applyScenarioOverlay, executeCommand, withUpgradePolicy,
  type CompareToBaseReview, type CostSourceDef, type ModelState, type Revision, type ScenarioOverlay,
} from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import {
  branches, building, checks, defineScript, runScript, sliceModel, units,
  type CompareToBaseMetricsResult, type DesignOptionCarbonSource, type ScriptContext, type ScriptDefinition, type SliceCompareToBaseSnapshots, type SliceSavedVersionGuard,
} from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});

const empty: ModelState = { modelId: "branch-metrics", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const DOUBLE = "opt-win-double";
const TRIPLE = "opt-win-triple";
const SPECIAL = "opt-win-special";

function buildOfficeBase(): ModelState {
  const { mm } = units;
  const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
  const script = defineScript({
    kind: "layout",
    reads: { all: true },
    parameters: {},
    run(ctx) {
      building.setSiteLocation(ctx, { climate: { climateZone: "4A" } });
      for (const [typeId, name, u, shgc] of [
        [DOUBLE, "Double window", 2.8, 0.4],
        [TRIPLE, "Triple window", 1.0, 0.25],
        [SPECIAL, "Special window", 0.8, 0.2],
      ] as const) {
        ctx.edit({ type: "create_element_type", typeId, name, forKinds: ["opening"], values: { "architecture.thermal_transmittance": u, "architecture.shgc": shgc } });
      }
      const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
      const outline = [at(0, 0), at(9000, 0), at(9000, 7000), at(0, 7000)];
      const walls = building.walls(ctx, { level, points: outline, closed: true, thickness: mm(278), height: mm(3000), values: { "material.layer_set": "architecture.ext_wall_stucco_r20", "architecture.is_external": true } });
      building.roof(ctx, { level, form: "flat", baseOffset: mm(3000), points: outline, values: { "material.layer_set": "architecture.roof_standing_seam_r30" } });
      for (const along of [1500, 4500, 7500]) building.window(ctx, { wall: walls.element(1), along: mm(along), width: mm(1800), height: mm(1500), sill: mm(900), typeId: DOUBLE });
      building.spaceInWalls(ctx, { level, inside: at(4500, 3500), number: "101", name: "Office" });
    },
  });
  let state = empty;
  const out = runScript(script, { slice: sliceModel(state, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "build" });
  return out.then((res) => {
    if (res.kind !== "edits") throw new Error("Expected edits");
    for (const batch of res.batches) {
      const cmds = batch.type === "batch_edits" ? batch.commands : [batch];
      for (const cmd of cmds) {
        const ran = withUpgradePolicy(() => true, () => executeCommand(state, cmd));
        if (!ran.ok) throw new Error(ran.error.message);
        state = ran.model;
      }
    }
    return state;
  }) as unknown as ModelState;
}

const priceBook: CostSourceDef = {
  id: "test-branch-book",
  party: { kind: "owner", id: "owner-1", label: "Owner" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () =>
    [[DOUBLE, 85_000], [TRIPLE, 125_000]].map(([typeId, minor]) => ({
      typeId: String(typeId),
      unitRate: { minor: Number(minor), currency: "USD" },
      measure: "qto.count",
      per: "ea",
      provenance: { ownedBy: { party: "owner-1" }, source: "test-branch-book", date: "2026-12-01" },
    })),
};

const carbonBook: DesignOptionCarbonSource = {
  id: "test-branch-epd",
  label: "Illustrative window EPD",
  effectiveDate: "2026-12-01",
  factors: [
    { id: "f-double", typeId: DOUBLE, kgCo2ePerUnit: 180, per: "ea", measure: "qto.count", source: "Illustrative EPD" },
    { id: "f-triple", typeId: TRIPLE, kgCo2ePerUnit: 240, per: "ea", measure: "qto.count", source: "Illustrative EPD" },
  ],
};

describe("branches.compareToBaseMetrics (#2353 / #2262)", () => {
  it("validates reads.compareToBase.metrics and options strictly via assertKnownOptions", async () => {
    const run = (fn: (ctx: ScriptContext) => void, reads: Record<string, unknown> = {}) => {
      const def: ScriptDefinition = defineScript({ kind: "layout", reads, parameters: {}, run: fn });
      return runScript(def, { slice: sliceModel(empty, def.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "t" });
    };
    await expect(run((ctx) => void branches.compareToBaseMetrics(ctx), {})).rejects.toThrow(/declare reads\.compareToBase with metrics: true/);
    const baseReads = {
      compareToBase: {
        base: { lineageId: "main", versionId: "v0", revision: 0 },
        options: [{ id: "west", saved: { lineageId: "b-west", versionId: "v1", revision: 1 } }],
        elementIds: ["w-1"],
      },
    };
    await expect(run((ctx) => void branches.compareToBaseMetrics(ctx), baseReads)).rejects.toThrow(/metrics: true/);
    await expect(run((ctx) => void branches.compareToBaseMetrics(ctx, { bogus: true } as never), { compareToBase: { ...baseReads.compareToBase, metrics: true } })).rejects.toThrow(/bogus/);
  });

  it("evaluates energy, quantities, cost and embodied carbon matching checks.compareOptions while refusing non-comparable branches", async () => {
    const baseModel = await (buildOfficeBase() as unknown as Promise<ModelState>);
    const tripleOverlay: ScenarioOverlay = {
      scenario: { id: "triple", label: "Triple glazing", kind: "alternative" },
      selectors: [{ where: { typeId: DOUBLE }, typeId: TRIPLE }],
    };
    const specialOverlay: ScenarioOverlay = {
      scenario: { id: "special", label: "Special glazing", kind: "alternative" },
      selectors: [{ where: { typeId: DOUBLE }, typeId: SPECIAL }],
    };
    const tripleApplied = applyScenarioOverlay(baseModel, tripleOverlay);
    const specialApplied = applyScenarioOverlay(baseModel, specialOverlay);

    // Reference numbers directly from #2262 checks.compareOptions on the same model:
    const refScript = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        ctx.report("ref", checks.compareOptions(ctx, { options: [tripleOverlay, specialOverlay], cost: { source: priceBook }, carbon: { source: carbonBook } }));
      },
    });
    const refOut = await runScript(refScript, { slice: sliceModel(baseModel, refScript.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "ref" });
    if (refOut.kind !== "edits") throw new Error("Expected report");
    const refTable = refOut.report?.[0]?.value as {
      rows: { option: string; energy?: unknown; cost?: unknown; carbon?: unknown; notCompared: { metric: string; reason: string }[] }[];
      rankedBy: { energy?: string[]; cost?: string[]; carbon?: string[] };
    };

    const windowIds = [...tripleApplied.changedIds];
    const compareToBase: CompareToBaseReview = {
      state: "compared",
      purpose: "review_only",
      base: { lineageId: "main", versionId: "base-v1", revision: Number(baseModel.revision) },
      options: [
        {
          id: "triple",
          state: "compared",
          saved: { lineageId: "b-triple", versionId: "v-triple", revision: Number(baseModel.revision) + 1 },
          added: [],
          removed: [],
          changed: windowIds.map((id) => ({ id, kind: "opening", categories: ["type"] })),
          unchanged: [],
          unresolved: [],
          interfaces: [],
        },
        {
          id: "special",
          state: "compared",
          saved: { lineageId: "b-special", versionId: "v-special", revision: Number(baseModel.revision) + 1 },
          added: [],
          removed: [],
          changed: windowIds.map((id) => ({ id, kind: "opening", categories: ["type"] })),
          unchanged: [],
          unresolved: [],
          interfaces: [],
        },
        {
          id: "wrong-base",
          state: "not_comparable",
          reason: "lineage",
        },
      ],
    };
    const compareToBaseSnapshots: SliceCompareToBaseSnapshots = {
      available: true,
      base: baseModel,
      options: [
        { id: "triple", saved: { lineageId: "b-triple", versionId: "v-triple", revision: Number(baseModel.revision) + 1 }, model: tripleApplied.after, changedIds: tripleApplied.changedIds },
        { id: "special", saved: { lineageId: "b-special", versionId: "v-special", revision: Number(baseModel.revision) + 1 }, model: specialApplied.after, changedIds: specialApplied.changedIds },
      ],
    };

    const branchScript = defineScript({
      kind: "layout",
      reads: {
        compareToBase: {
          base: { lineageId: "main", versionId: "base-v1", revision: Number(baseModel.revision) },
          options: [
            { id: "triple", saved: { lineageId: "b-triple", versionId: "v-triple", revision: Number(baseModel.revision) + 1 } },
            { id: "special", saved: { lineageId: "b-special", versionId: "v-special", revision: Number(baseModel.revision) + 1 } },
            { id: "wrong-base", saved: { lineageId: "b-wrong", versionId: "v-wrong", revision: Number(baseModel.revision) + 2 } },
          ],
          elementIds: windowIds,
          metrics: true,
        },
      },
      parameters: {},
      run(ctx) {
        const res = branches.compareToBaseMetrics(ctx, {
          cost: { source: priceBook },
          carbon: { source: carbonBook },
          options: [
            { id: "triple", title: "Triple glazing" },
            { id: "special", title: "Special glazing" },
            { id: "wrong-base", title: "From later base" },
          ],
        });
        ctx.report("metrics", res);
      },
    });
    const slice = sliceModel(baseModel, branchScript.manifest.reads, [], SERVER_FEATURES, undefined, { compareToBase, compareToBaseSnapshots });
    const out = await runScript(branchScript, { slice, values: {}, scriptHash: "branch" });
    if (out.kind !== "edits") throw new Error("Expected report");
    const result = out.report?.[0]?.value as CompareToBaseMetricsResult;
    expect(result.state).toBe("compared");
    if (result.state !== "compared") throw new Error("Expected compared");

    const tripleOpt = result.options.find((o) => o.id === "triple");
    const specialOpt = result.options.find((o) => o.id === "special");
    const wrongBaseOpt = result.options.find((o) => o.id === "wrong-base");

    expect(tripleOpt?.state).toBe("compared");
    if (tripleOpt?.state === "compared") {
      expect(tripleOpt.energy).toEqual(refTable.rows[0]?.energy);
      expect(tripleOpt.cost).toEqual(refTable.rows[0]?.cost);
      expect(tripleOpt.carbon).toEqual(refTable.rows[0]?.carbon);
      expect(tripleOpt.notCompared).toEqual([]);
    }
    expect(specialOpt?.state).toBe("compared");
    if (specialOpt?.state === "compared") {
      expect(specialOpt.cost).toBeUndefined();
      expect(specialOpt.carbon).toBeUndefined();
      expect(specialOpt.notCompared.map((n) => n.metric).sort()).toEqual(["carbon", "cost"]);
    }
    // Option not branched from declared base stays not_comparable and is NEVER ranked or evaluated.
    expect(wrongBaseOpt).toMatchObject({ id: "wrong-base", title: "From later base", state: "not_comparable", reason: "lineage" });
    expect(result.rankedBy.energy).not.toContain("wrong-base");
    expect(result.rankedBy.cost).toEqual(refTable.rankedBy.cost);
    expect(result.rankedBy.carbon).toEqual(refTable.rankedBy.carbon);
  });
});

describe("branches.savedVersionGuard (#2353 / #3485)", () => {
  const runGuard = (guard: SliceSavedVersionGuard | undefined, spec?: Record<string, unknown>) => {
    const def = defineScript({
      kind: "layout",
      reads: { savedVersionGuard: { version: "West v2" } },
      parameters: {},
      run(ctx) {
        ctx.report("guard", branches.savedVersionGuard(ctx, spec as never));
      },
    });
    const slice = sliceModel(empty, def.manifest.reads, [], SERVER_FEATURES, undefined, guard ? { savedVersionGuard: guard } : {});
    return runScript(def, { slice, values: {}, scriptHash: "g" });
  };

  it("returns clean or refused verdicts and enforces requireClean and assertKnownOptions", async () => {
    const clean: SliceSavedVersionGuard = {
      status: "clean", branchId: "b1", branchName: "West", revision: 5, versionId: "v2", versionName: "West v2", fromRevision: 2, checkedRevisions: 3,
    };
    const outClean = await runGuard(clean, { requireClean: true });
    expect(outClean.kind === "edits" && outClean.report?.[0]?.value).toEqual(clean);

    const refused: SliceSavedVersionGuard = {
      status: "refused", reason: "intervening_edits", message: "Another editor made 1 intervening edit (r4) between revision 2 and revision 5.",
      branchId: "b1", branchName: "West", revision: 5, versionId: "v2", versionName: "West v2", fromRevision: 2, interveningRevisions: [4], interveningActorCount: 1,
    };
    const outRefused = await runGuard(refused);
    expect(outRefused.kind === "edits" && outRefused.report?.[0]?.value).toEqual(refused);
    await expect(runGuard(refused, { requireClean: true })).rejects.toThrow(/Another editor made 1 intervening edit/);
    await expect(runGuard(clean, { unknownFlag: true })).rejects.toThrow(/unknownFlag/);
  });
});
