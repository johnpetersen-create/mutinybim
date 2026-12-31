/**
 * @jest-environment node
 *
 * #2350 Later Step 2 / #2291 in the script kit: `schedule.progressVsBaseline`
 * feeds saved stage assignment history (`schedule.stageAt` / `schedule.stageNow` /
 * `StageAtSnapshot`) into installed-status progress (`schedule.progress`).
 */
import { DEFAULT_SETTINGS, gatedRecordFeatures, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { wallRecord } from "../../bim-kernel/__tests__/q7-fixtures";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import {
  building,
  defineScript,
  kitDeclarations,
  runScript,
  schedule,
  searchReference,
  sliceModel,
  units,
  type ProgressVsBaselineResult,
  type ScriptStageAt,
} from "../src";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function baseModel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  const type = { id: "T1", version: 1, authoredRev: {}, kind: "element_type", name: "Partition", forKinds: ["wall"] } as unknown as BimElement;
  return { modelId: "progress-baseline-kit", revision: 5 as Revision, elements: { L1: level, T1: type }, connections: [], settings: DEFAULT_SETTINGS };
}

type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];
const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

async function run(
  body: (ctx: Ctx) => void,
  options: {
    reads?: Parameters<typeof defineScript>[0]["reads"];
    areaOnly?: boolean;
    stageAt?: ScriptStageAt;
    model?: ModelState;
  } = {},
) {
  const reads = options.reads ?? { all: true };
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  const slice = sliceModel(options.model ?? baseModel(), reads, [], FEATURES, {}, options.stageAt ? { stageAt: options.stageAt } : {});
  return runScript(script, { slice: options.areaOnly ? { ...slice, areaOnly: true } : slice, values: {}, scriptHash: "sha256:progress-baseline-kit" });
}

describe("schedule.progressVsBaseline (#2350 / #2291)", () => {
  it("captures stage reassignment drift and deferred incomplete elements after schedule edits", async () => {
    let report: ProgressVsBaselineResult | undefined;
    await run((ctx) => {
      const w1 = building.wall(ctx, { level: "L1", from: at(0, 0), to: at(0, 4000), thickness: units.mm(150), height: units.m(3) });
      const w2 = building.wall(ctx, { level: "L1", from: at(3000, 0), to: at(3000, 4000), thickness: units.mm(150), height: units.m(3) });
      const w3 = building.wall(ctx, { level: "L1", from: at(6000, 0), to: at(6000, 4000), thickness: units.mm(150), height: units.m(3) });
      const w4 = building.wall(ctx, { level: "L1", from: at(9000, 0), to: at(9000, 4000), thickness: units.mm(150), height: units.m(3) });
      schedule.addStage(ctx, { id: "st-a", name: "Stage A", plannedStart: "2027-01-01", plannedFinish: "2027-01-20", elementIds: [w1, w2] });
      schedule.addStage(ctx, { id: "st-b", name: "Stage B", plannedStart: "2027-02-01", plannedFinish: "2027-02-28", elementIds: [w3] });

      // Capture baseline stage snapshot before re-staging edits
      const baseline = schedule.stageNow(ctx, [w1, w2, w3, w4]);

      // Install w1, defer incomplete w2 from Stage A to Stage B, unstage w3, newly stage w4 into Stage A, shift Stage A finish
      schedule.setInstallStatus(ctx, [w1], { status: "installed", on: "2027-01-10", by: "Crew A" });
      schedule.assignElements(ctx, "st-b", [w2]);
      schedule.assignElements(ctx, null, [w3]);
      schedule.assignElements(ctx, "st-a", [w4]);
      schedule.editStage(ctx, "st-a", { plannedFinish: "2027-01-25" });

      report = schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline });
    });

    expect(report).toBeDefined();
    expect(report!.baseline).toBeNull();
    expect(report!.currentRevision).toBe(5);
    expect(report!.progress.totals).toMatchObject({ elements: 3, installed: 1, late: 1 });

    const stA = report!.stageHistory.stages.find((s) => s.stageId === "st-a")!;
    const stB = report!.stageHistory.stages.find((s) => s.stageId === "st-b")!;
    expect(stA.baselineCount).toBe(2);
    expect(stA.currentCount).toBe(2);
    expect(stA.deferredIncompleteCount).toBe(1);
    expect(stA.reassignedOut).toHaveLength(1);
    expect(stA.reassignedOut[0]).toMatchObject({
      fromStageId: "st-a",
      toStageId: "st-b",
      installStatus: "not_started",
      deferredIncomplete: true,
      movedLater: true,
      wasLateUnderBaselineStage: true,
    });
    expect(stA.newlyStaged).toHaveLength(1);
    expect(stA.plannedDatesShift).toEqual({
      baselineStart: "2027-01-01",
      baselineFinish: "2027-01-20",
      currentStart: "2027-01-01",
      currentFinish: "2027-01-25",
      changed: true,
      startDeltaDays: 0,
      finishDeltaDays: 5,
    });
    expect(stB.reassignedIn).toHaveLength(1);
    expect(stB.unstaged).toHaveLength(1);
    expect(report!.stageHistory.totals).toMatchObject({
      assessed: 4,
      notAssessed: 0,
      changed: 3,
      unchanged: 1,
      unread: 0,
      reassignedIn: 1,
      reassignedOut: 1,
      newlyStaged: 1,
      unstaged: 1,
      deferredIncomplete: 1,
      stagesWithDateShift: 1,
    });
  });

  it("consumes schedule.stageAt directly, carries baseline revision metadata, stays read-only, and warns on identical revision", async () => {
    const base = baseModel();
    const model: ModelState = {
      ...base,
      revision: 5 as Revision,
      elements: {
        ...base.elements,
        "st-1": { id: "st-1", version: 1, authoredRev: {}, kind: "construction_stage", stage: { name: "Shell", order: 0, plannedStart: "2027-01-01", plannedFinish: "2027-01-20" } } as unknown as BimElement,
        "st-2": { id: "st-2", version: 1, authoredRev: {}, kind: "construction_stage", stage: { name: "Fit-out", order: 1, plannedStart: "2027-02-01", plannedFinish: "2027-02-28" } } as unknown as BimElement,
        "w-1": { ...wallRecord("w-1", { x: 0, y: 0 }, { x: 4000, y: 0 }), constructionStageId: "st-2" } as unknown as BimElement,
      },
    };
    const stageAt: ScriptStageAt = {
      modelId: model.modelId,
      head: 5,
      notAssessed: [],
      revisions: [
        {
          at: "Stage plan A",
          revision: 2,
          versionId: "v-a",
          name: "Stage plan A",
          rows: [{ id: "w-1", state: "assigned", kind: "wall", stageId: "st-1", stage: { id: "st-1", name: "Shell", order: 0, start: "2027-01-01", finish: "2027-01-20" } }],
        },
        {
          at: "Current snapshot",
          revision: 5,
          versionId: "v-now",
          name: "Current snapshot",
          rows: [{ id: "w-1", state: "assigned", kind: "wall", stageId: "st-2", stage: { id: "st-2", name: "Fit-out", order: 1, start: "2027-02-01", finish: "2027-02-28" } }],
        },
      ],
    };

    let diffResult: ProgressVsBaselineResult | undefined;
    let sameResult: ProgressVsBaselineResult | undefined;
    const out = await run(
      (ctx) => {
        const baselineA = schedule.stageAt(ctx, { at: "Stage plan A" });
        const baselineSame = schedule.stageAt(ctx, { at: "Current snapshot" });
        diffResult = schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline: baselineA });
        sameResult = schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline: baselineSame });
        ctx.report("diff", diffResult.stageHistory.totals);
      },
      {
        model,
        reads: { all: true, stageAt: { ids: ["w-1"], at: ["Stage plan A", "Current snapshot"] } },
        stageAt,
      },
    );

    // Strictly read-only: no edits emitted
    expect(out.kind).toBe("edits");
    if (out.kind === "edits") expect(out.batches).toEqual([]);
    expect(diffResult!.baseline).toEqual({ at: "Stage plan A", revision: 2, versionId: "v-a", name: "Stage plan A" });
    expect(diffResult!.currentRevision).toBe(5);
    expect(diffResult!.stageHistory.totals.deferredIncomplete).toBe(1);
    expect(diffResult!.stageHistory.warnings).toEqual([]);

    expect(sameResult!.baseline).toEqual({ at: "Current snapshot", revision: 5, versionId: "v-now", name: "Current snapshot" });
    expect(sameResult!.stageHistory.warnings).toEqual([
      expect.stringContaining("Baseline revision (5) matches the current revision (5)"),
    ]);
  });

  it("refuses unknown options, bad dates, malformed baselines, invalid limits, and incomplete slices", async () => {
    const empty = { rows: [] };
    await expect(run((ctx) => { schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline: empty, stage: ["st-a"] } as never); })).rejects.toThrow(/option "stage".*did you mean "stages"/);
    await expect(run((ctx) => { schedule.progressVsBaseline(ctx, { on: "tomorrow", baseline: empty }); })).rejects.toThrow(/never reads the clock/);
    await expect(run((ctx) => { schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline: {} as never }); })).rejects.toThrow(/baseline\.rows/);
    await expect(run((ctx) => { schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline: empty, limit: 41 }); })).rejects.toThrow(/whole number from 1 to 40/);
    await expect(run((ctx) => { schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline: empty, disagreeOver: 150 }); })).rejects.toThrow(/percentage points from 0 to 100/);
    await expect(run((ctx) => { schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline: empty, ids: [""] }); })).rejects.toThrow(/ids must be a list of non-empty element ids/);
    await expect(run((ctx) => { schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline: empty }); }, { reads: { levels: true, kinds: ["wall", "construction_stage"] } })).rejects.toThrow(/reads: \{ all: true \}/);
    await expect(run((ctx) => { schedule.progressVsBaseline(ctx, { on: "2027-01-31", baseline: empty }); }, { reads: { all: true }, areaOnly: true })).rejects.toThrow(/needs the whole model/);
  });

  it("is exposed in declarations and discoverable in the script reference", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("progressVsBaseline(ctx: ScriptContext, spec: ProgressVsBaselineSpec): ProgressVsBaselineResult");
    expect(decl).toContain("export interface StageProgressHistory");
    expect(searchReference("stage history install progress baseline").map((h) => h.name)).toEqual(
      expect.arrayContaining(["schedule.progressVsBaseline"]),
    );
    expect(searchReference("deferred incomplete reassigned elements late work").map((h) => h.name)).toEqual(
      expect.arrayContaining(["schedule.progressVsBaseline"]),
    );
  });
});
