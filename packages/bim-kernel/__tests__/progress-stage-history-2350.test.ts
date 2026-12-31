/** @jest-environment node */
import {
  STAGE_AT_LIMIT,
  compareProgressToStageBaseline,
  installProgress,
  installProgressWithStageHistory,
  stageAtRowsInModel,
  type BimElement,
  type StageAtRow,
  type StageAtSnapshot,
} from "../src";

const el = (record: Record<string, unknown>) => record as unknown as BimElement;
const stage = (id: string, body: Record<string, unknown>) => el({ id, kind: "construction_stage", stage: body });
const item = (id: string, extra: Record<string, unknown> = {}) => el({ id, kind: "generic_item", ...extra });

describe("installProgressWithStageHistory (#2350 Later Step 2 / #2291)", () => {
  it("tracks reassignedIn, reassignedOut, deferredIncompleteCount, newlyStaged, unstaged, and plannedDatesShift", () => {
    const baselineElements: Record<string, BimElement> = {
      "st-1": stage("st-1", { name: "Phase 1", order: 0, plannedStart: "2027-01-01", plannedFinish: "2027-01-20" }),
      "st-2": stage("st-2", { name: "Phase 2", order: 1, plannedStart: "2027-01-21", plannedFinish: "2027-02-20" }),
      // e-1 stays in st-1 and is installed on time
      "e-1": item("e-1", { constructionStageId: "st-1" }),
      // e-2 was in st-1 at baseline, is NOT installed by 2027-01-31, and gets deferred to st-2 ("hiding late work")
      "e-2": item("e-2", { constructionStageId: "st-1" }),
      // e-3 was in st-1 at baseline, IS installed by 2027-01-31, and gets moved to st-2 (not deferredIncomplete)
      "e-3": item("e-3", { constructionStageId: "st-1" }),
      // e-4 was in st-1 at baseline and gets unstaged (cleared)
      "e-4": item("e-4", { constructionStageId: "st-1" }),
      // e-5 was unassigned at baseline and gets newly staged into st-2
      "e-5": item("e-5"),
      // e-6 did not exist at baseline (absent) and gets newly staged into st-1
    };

    const trackedIds = ["e-1", "e-2", "e-3", "e-4", "e-5", "e-6"];
    const baseline = stageAtRowsInModel(baselineElements, trackedIds);

    const currentElements: Record<string, BimElement> = {
      // st-1 finish pushed out by 10 days (2027-01-20 -> 2027-01-30)
      "st-1": stage("st-1", { name: "Phase 1", order: 0, plannedStart: "2027-01-01", plannedFinish: "2027-01-30" }),
      "st-2": stage("st-2", { name: "Phase 2", order: 1, plannedStart: "2027-01-21", plannedFinish: "2027-02-20" }),
      "e-1": item("e-1", { constructionStageId: "st-1", installStatus: { installed: { on: "2027-01-15" } } }),
      "e-2": item("e-2", { constructionStageId: "st-2" }),
      "e-3": item("e-3", { constructionStageId: "st-2", installStatus: { installed: { on: "2027-01-18" }, inspected: { on: "2027-01-19" } } }),
      "e-4": item("e-4"),
      "e-5": item("e-5", { constructionStageId: "st-2" }),
      "e-6": item("e-6", { constructionStageId: "st-1" }),
    };

    const report = installProgressWithStageHistory(currentElements, "2027-01-31", baseline, {
      baselineRevision: 2,
      currentRevision: 5,
    });

    expect(report.on).toBe("2027-01-31");
    expect(report.progress.totals).toEqual({
      elements: 5,
      installed: 2,
      inspected: 1,
      late: 1,
      percentByCount: 40,
    });

    const st1 = report.stageHistory.stages.find((s) => s.stageId === "st-1")!;
    const st2 = report.stageHistory.stages.find((s) => s.stageId === "st-2")!;

    expect(st1.baselineCount).toBe(4);
    expect(st1.currentCount).toBe(2);
    expect(st1.deferredIncompleteCount).toBe(1);
    expect(st1.reassignedOut).toEqual([
      {
        elementId: "e-2",
        fromStageId: "st-1",
        toStageId: "st-2",
        toStageName: "Phase 2",
        toStageOrder: 1,
        toPlannedFinish: "2027-02-20",
        installStatus: "not_started",
        deferredIncomplete: true,
        movedLater: true,
        wasLateUnderBaselineStage: true,
      },
      {
        elementId: "e-3",
        fromStageId: "st-1",
        toStageId: "st-2",
        toStageName: "Phase 2",
        toStageOrder: 1,
        toPlannedFinish: "2027-02-20",
        installStatus: "inspected",
        deferredIncomplete: false,
        movedLater: true,
        wasLateUnderBaselineStage: false,
      },
    ]);
    expect(st1.newlyStaged).toEqual([
      { elementId: "e-6", fromState: "absent", installStatus: "not_started" },
    ]);
    expect(st1.unstaged).toEqual([
      { elementId: "e-4", toState: "unassigned", installStatus: "not_started", wasLateUnderBaselineStage: true },
    ]);
    expect(st1.plannedDatesShift).toEqual({
      baselineStart: "2027-01-01",
      baselineFinish: "2027-01-20",
      currentStart: "2027-01-01",
      currentFinish: "2027-01-30",
      changed: true,
      startDeltaDays: 0,
      finishDeltaDays: 10,
    });

    expect(st2.baselineCount).toBe(0);
    expect(st2.currentCount).toBe(3);
    expect(st2.deferredIncompleteCount).toBe(0);
    expect(st2.reassignedIn).toEqual([
      {
        elementId: "e-2",
        fromStageId: "st-1",
        fromStageName: "Phase 1",
        fromStageOrder: 0,
        fromPlannedFinish: "2027-01-20",
        toStageId: "st-2",
        installStatus: "not_started",
      },
      {
        elementId: "e-3",
        fromStageId: "st-1",
        fromStageName: "Phase 1",
        fromStageOrder: 0,
        fromPlannedFinish: "2027-01-20",
        toStageId: "st-2",
        installStatus: "inspected",
      },
    ]);
    expect(st2.newlyStaged).toEqual([
      { elementId: "e-5", fromState: "unassigned", installStatus: "not_started" },
    ]);
    expect(st2.plannedDatesShift).toBeNull();

    // Algebraic balance holds for every reported stage:
    // baselineCount + reassignedIn + newlyStaged - reassignedOut - unstaged === currentCount
    for (const s of report.stageHistory.stages) {
      expect(s.baselineCount + s.reassignedIn.length + s.newlyStaged.length - s.reassignedOut.length - s.unstaged.length).toBe(s.currentCount);
    }

    expect(report.stageHistory.totals).toEqual({
      assessed: 6,
      notAssessed: 0,
      changed: 5,
      unchanged: 1,
      unread: 0,
      reassignedIn: 2,
      reassignedOut: 2,
      newlyStaged: 2,
      unstaged: 1,
      deferredIncomplete: 1,
      stagesWithDateShift: 1,
    });
    expect(report.stageHistory.warnings).toEqual([]);
  });

  it("reports removed baseline stages when all stages are read", () => {
    const baselineElements: Record<string, BimElement> = {
      "st-old": stage("st-old", { name: "Legacy Stage", order: 0, plannedStart: "2027-01-01", plannedFinish: "2027-01-15" }),
      "st-new": stage("st-new", { name: "Active Stage", order: 1, plannedStart: "2027-02-01", plannedFinish: "2027-02-28" }),
      "e-1": item("e-1", { constructionStageId: "st-old" }),
      "e-2": item("e-2", { constructionStageId: "st-old" }),
    };
    const baseline = stageAtRowsInModel(baselineElements, ["e-1", "e-2"]);
    const currentElements: Record<string, BimElement> = {
      "st-new": stage("st-new", { name: "Active Stage", order: 1, plannedStart: "2027-02-01", plannedFinish: "2027-02-28" }),
      "e-1": item("e-1", { constructionStageId: "st-new" }),
      // e-2 deleted from current model
    };

    const report = installProgressWithStageHistory(currentElements, "2027-01-31", baseline);
    expect(report.stageHistory.removedBaselineStages).toEqual([
      {
        stageId: "st-old",
        baselineName: "Legacy Stage",
        baselineCount: 2,
        reassignedOut: [
          {
            elementId: "e-1",
            fromStageId: "st-old",
            toStageId: "st-new",
            toStageName: "Active Stage",
            toStageOrder: 1,
            toPlannedFinish: "2027-02-28",
            installStatus: "not_started",
            deferredIncomplete: true,
            movedLater: true,
            wasLateUnderBaselineStage: true,
          },
        ],
        unstaged: [
          {
            elementId: "e-2",
            toState: "absent",
            installStatus: "not_started",
            wasLateUnderBaselineStage: true,
          },
        ],
        deferredIncompleteCount: 1,
      },
    ]);
  });

  it("warns honestly on identical revision, zero assessed elements, partial coverage, cap overflow, and unread rows", () => {
    const elements: Record<string, BimElement> = {
      "st-1": stage("st-1", { name: "Stage 1", order: 0, plannedStart: "2027-01-01", plannedFinish: "2027-01-20" }),
      "e-1": item("e-1", { constructionStageId: "st-1" }),
      "e-2": item("e-2", { constructionStageId: "st-1" }),
      "e-3": item("e-3", { constructionStageId: "st-1" }),
    };

    const sameRev = installProgressWithStageHistory(elements, "2027-01-31", stageAtRowsInModel(elements, ["e-1", "e-2", "e-3"]), {
      baselineRevision: 7,
      currentRevision: 7,
    });
    expect(sameRev.stageHistory.counts).toEqual({ changed: 0, unchanged: 3, unread: 0 });
    expect(sameRev.stageHistory.warnings).toEqual([
      expect.stringContaining("Baseline revision (7) matches the current revision (7)"),
    ]);

    const emptyBaseline = installProgressWithStageHistory(elements, "2027-01-31", { rows: [] });
    expect(emptyBaseline.stageHistory.totals.assessed).toBe(0);
    expect(emptyBaseline.stageHistory.warnings).toEqual([
      expect.stringContaining("0 elements were assessed"),
    ]);

    // Explicit limit caps assessed elements and keeps overflow in notAssessed + warns on partial coverage
    const capped = installProgressWithStageHistory(elements, "2027-01-31", stageAtRowsInModel(elements, ["e-1", "e-2", "e-3"]), {
      limit: 2,
    });
    expect(capped.stageHistory.assessed).toEqual(["e-1", "e-2"]);
    expect(capped.stageHistory.notAssessed).toEqual(["e-3"]);
    expect(capped.stageHistory.warnings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("1 element(s) exceeded the assessment limit (2)"),
        expect.stringContaining("Stage history covers 2 assessed element(s)"),
      ]),
    );

    // Unread rows fail closed: never counted as changed/unchanged/reassigned
    const withUnread: StageAtSnapshot = {
      rows: [
        { id: "e-1", state: "unread" },
        { id: "e-2", state: "assigned", kind: "generic_item", stageId: "st-1", stage: { id: "st-1", name: "Stage 1", order: 0 } },
      ],
    };
    const unreadReport = installProgressWithStageHistory(elements, "2027-01-31", withUnread);
    expect(unreadReport.stageHistory.unread).toEqual(["e-1"]);
    expect(unreadReport.stageHistory.counts).toEqual({ changed: 0, unchanged: 1, unread: 1 });
    expect(unreadReport.stageHistory.stages[0]?.baselineCount).toBe(1);
    expect(unreadReport.stageHistory.stages[0]?.currentCount).toBe(1);
    expect(unreadReport.stageHistory.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("1 assessed element(s) had unreadable stage history")]),
    );
  });

  it("enforces STAGE_AT_LIMIT across >40 elements and preserves baseline notAssessed", () => {
    const ids = Array.from({ length: STAGE_AT_LIMIT + 5 }, (_, i) => `item-${String(i).padStart(2, "0")}`);
    const elements: Record<string, BimElement> = {
      "st-1": stage("st-1", { name: "Stage 1", order: 0 }),
      ...Object.fromEntries(ids.map((id) => [id, item(id, { constructionStageId: "st-1" })])),
    };
    const baselineRows: StageAtRow[] = ids.slice(0, STAGE_AT_LIMIT).map((id) => ({
      id,
      state: "assigned",
      kind: "generic_item",
      stageId: "st-1",
      stage: { id: "st-1", name: "Stage 1", order: 0 },
    }));
    const baseline: StageAtSnapshot = {
      rows: baselineRows,
      notAssessed: ids.slice(STAGE_AT_LIMIT),
    };
    const report = installProgressWithStageHistory(elements, "2027-01-31", baseline);
    expect(report.stageHistory.assessed).toHaveLength(STAGE_AT_LIMIT);
    expect(report.stageHistory.notAssessed).toEqual(ids.slice(STAGE_AT_LIMIT));
  });

  it("supports direct compareProgressToStageBaseline join with an explicit current snapshot", () => {
    const elements: Record<string, BimElement> = {
      "st-1": stage("st-1", { name: "Stage 1", order: 0, plannedStart: "2027-01-01", plannedFinish: "2027-01-20" }),
      "st-2": stage("st-2", { name: "Stage 2", order: 1, plannedStart: "2027-02-01", plannedFinish: "2027-02-20" }),
      "e-1": item("e-1", { constructionStageId: "st-2" }),
    };
    const progress = installProgress(elements, "2027-01-31");
    const baseline: StageAtSnapshot = {
      rows: [{ id: "e-1", state: "assigned", kind: "generic_item", stageId: "st-1", stage: { id: "st-1", name: "Stage 1", order: 0, start: "2027-01-01", finish: "2027-01-20" } }],
    };
    const current: StageAtSnapshot = {
      rows: [{ id: "e-1", state: "assigned", kind: "generic_item", stageId: "st-2", stage: { id: "st-2", name: "Stage 2", order: 1, start: "2027-02-01", finish: "2027-02-20" } }],
    };
    const joined = compareProgressToStageBaseline(progress, baseline, current, elements);
    expect(joined.stageHistory.totals.deferredIncomplete).toBe(1);
    expect(joined.stageHistory.stages.find((s) => s.stageId === "st-1")?.deferredIncompleteCount).toBe(1);
  });

  it("fails closed on invalid dates, malformed snapshots, bad limits, and unknown options", () => {
    const elements: Record<string, BimElement> = {
      "st-1": stage("st-1", { name: "Stage 1", order: 0 }),
    };
    const validBaseline: StageAtSnapshot = { rows: [] };
    expect(() => installProgressWithStageHistory(elements, "today", validBaseline)).toThrow(/is not a date/);
    expect(() => installProgressWithStageHistory(elements, "2027-02-30", validBaseline)).toThrow(/is not a date/);
    expect(() => installProgressWithStageHistory(elements, "2027-01-31", null as never)).toThrow(/stage snapshot object/);
    expect(() => installProgressWithStageHistory(elements, "2027-01-31", { rows: [{ id: "e-1", state: "bogus" }] } as never)).toThrow(/assigned, unassigned, absent, or unread/);
    expect(() => installProgressWithStageHistory(elements, "2027-01-31", validBaseline, { limit: 0 })).toThrow(/whole number from 1 to 40/);
    expect(() => installProgressWithStageHistory(elements, "2027-01-31", validBaseline, { limit: 41 })).toThrow(/whole number from 1 to 40/);
    expect(() => installProgressWithStageHistory(elements, "2027-01-31", validBaseline, { bogus: true } as never)).toThrow(/isn't an option/);
  });
});
