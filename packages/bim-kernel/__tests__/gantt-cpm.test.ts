import {
  asElementId,
  computeGanttSchedule,
  GLOBAL_PARTITION,
  previewStageCascadeShift,
  type ConstructionStageElement,
} from "@permitzip/bim-kernel";

function makeStage(
  id: string,
  name: string,
  order: number,
  extra: Partial<ConstructionStageElement["stage"]> = {},
): ConstructionStageElement {
  return {
    id: asElementId(id),
    kind: "construction_stage",
    version: 1,
    authoredRev: {},
    partition: GLOBAL_PARTITION,
    stage: { name, order, ...extra },
  };
}

describe("computeGanttSchedule & previewStageCascadeShift (CPM + edge cases)", () => {
  it("computes critical path, float on parallel tracks, milestones, baseline variance, split segments, and WBS phase rollups", () => {
    const stages: ConstructionStageElement[] = [
      makeStage("s1", "Site Clearing", 0, {
        phaseId: "ph-1",
        plannedStart: "2026-04-01",
        plannedFinish: "2026-05-01",
        baselineStart: "2026-04-01",
        baselineFinish: "2026-05-01",
        percentComplete: 100,
      }),
      makeStage("s2", "Data Hall Shell", 1, {
        phaseId: "ph-2",
        plannedStart: "2026-05-06",
        plannedFinish: "2026-07-05",
        baselineStart: "2026-05-06",
        baselineFinish: "2026-07-05",
        percentComplete: 40,
        dependencies: [{ predecessorId: "s1", type: "FS", lagDays: 5 }],
      }),
      makeStage("ms-dryin", "Building B Dry-In", 2, {
        kind: "milestone",
        phaseId: "ph-2",
        plannedStart: "2026-07-05",
        plannedFinish: "2026-07-05",
        baselineStart: "2026-07-05",
        baselineFinish: "2026-07-05",
        dependencies: [{ predecessorId: "s2", type: "FS" }],
      }),
      makeStage("s-parallel", "Bldg A Studio Fit-out (Parallel)", 3, {
        phaseId: "ph-2",
        plannedStart: "2026-05-11",
        plannedFinish: "2026-06-20",
        baselineStart: "2026-05-11",
        baselineFinish: "2026-06-25",
        percentComplete: 50,
        dependencies: [{ predecessorId: "s1", type: "FS", lagDays: 10 }],
      }),
      makeStage("s3", "2N Busway & Cooling (Split + Slipped)", 4, {
        phaseId: "ph-2",
        plannedStart: "2026-06-25",
        plannedFinish: "2026-09-01",
        baselineStart: "2026-06-25",
        baselineFinish: "2026-08-20",
        percentComplete: 10,
        dependencies: [{ predecessorId: "s2", type: "FS", lagDays: -10 }],
        segments: [
          { start: "2026-06-25", finish: "2026-07-20", label: "Rough-In" },
          { start: "2026-08-01", finish: "2026-09-01", label: "Post-Submittal Trim" },
        ],
      }),
      makeStage("s-unsched", "Phase 3 Future Expansion", 5, {
        phaseId: "ph-3",
      }),
    ];

    const result = computeGanttSchedule(stages, {
      dataDate: "2026-06-15",
      elementCounts: new Map([
        ["s1", 6],
        ["s2", 120],
        ["s-parallel", 42],
        ["s3", 160],
      ]),
      phases: [
        { id: "ph-1", name: "Phase 1 — Site" },
        { id: "ph-2", name: "Phase 2 — Campus Build" },
        { id: "ph-3", name: "Phase 3 — Future" },
      ],
    });

    expect(result.cycles).toEqual([]);
    expect(result.dependencyViolations).toEqual([]);
    expect(result.unscheduledStageIds).toEqual(["s-unsched"]);
    expect(result.projectStart).toBe("2026-04-01");
    expect(result.projectFinish).toBe("2026-09-01");

    const byId = new Map(result.stages.map((s) => [s.id, s]));
    expect(byId.get("s1")?.isCritical).toBe(true);
    expect(byId.get("s2")?.isCritical).toBe(true);
    expect(byId.get("s3")?.isCritical).toBe(true);
    expect(byId.get("s3")?.slipStatus).toBe("slipped");
    expect(byId.get("s3")?.finishVarianceDays).toBe(12);
    expect(byId.get("s3")?.segments).toHaveLength(2);

    expect(byId.get("s-parallel")?.isCritical).toBe(false);
    expect(byId.get("s-parallel")?.totalFloatDays).toBeGreaterThan(30);
    expect(byId.get("s-parallel")?.slipStatus).toBe("ahead");

    expect(byId.get("ms-dryin")?.kind).toBe("milestone");
    expect(byId.get("ms-dryin")?.durationDays).toBe(0);

    const ph2 = result.phaseRollups.find((p) => p.phaseId === "ph-2");
    expect(ph2?.plannedStart).toBe("2026-05-06");
    expect(ph2?.plannedFinish).toBe("2026-09-01");
    expect(ph2?.elementCount).toBe(322);
    expect(ph2?.hasCritical).toBe(true);
  });

  it("flags dependency violations, detects circular dependencies, and previews cascading shifts", () => {
    const violating = [
      makeStage("a", "Task A", 0, { plannedStart: "2026-06-01", plannedFinish: "2026-06-20" }),
      makeStage("b", "Task B", 1, {
        plannedStart: "2026-06-15",
        plannedFinish: "2026-07-05",
        dependencies: [{ predecessorId: "a", type: "FS", lagDays: 2 }],
      }),
    ];
    const check = computeGanttSchedule(violating);
    expect(check.dependencyViolations).toHaveLength(1);
    expect(check.dependencyViolations[0]?.violationDays).toBe(7);

    const cascade = previewStageCascadeShift(
      [
        makeStage("a", "Task A", 0, { plannedStart: "2026-06-01", plannedFinish: "2026-06-10" }),
        makeStage("b", "Task B", 1, {
          plannedStart: "2026-06-10",
          plannedFinish: "2026-06-20",
          dependencies: [{ predecessorId: "a", type: "FS" }],
        }),
        makeStage("c", "Milestone C", 2, {
          kind: "milestone",
          plannedStart: "2026-06-20",
          plannedFinish: "2026-06-20",
          dependencies: [{ predecessorId: "b", type: "FF" }],
        }),
      ],
      "a",
      14,
    );
    expect(cascade.updates.map((u) => [u.stageId, u.afterStart, u.afterFinish])).toEqual([
      ["a", "2026-06-15", "2026-06-24"],
      ["b", "2026-06-24", "2026-07-04"],
      ["c", "2026-07-04", "2026-07-04"],
    ]);

    const cyclic = [
      makeStage("x", "X", 0, { plannedStart: "2026-06-01", plannedFinish: "2026-06-10", dependencies: [{ predecessorId: "y", type: "FS" }] }),
      makeStage("y", "Y", 1, { plannedStart: "2026-06-10", plannedFinish: "2026-06-20", dependencies: [{ predecessorId: "x", type: "FS" }] }),
    ];
    const cycRes = computeGanttSchedule(cyclic);
    expect(cycRes.cycles.length).toBeGreaterThan(0);

    // A shift that reaches a dependency cycle must not produce cascade writes.
    const cycleDownstream = previewStageCascadeShift(
      [
        makeStage("x", "X", 0, { plannedStart: "2026-06-01", plannedFinish: "2026-06-10", dependencies: [{ predecessorId: "y", type: "FS" }] }),
        makeStage("y", "Y", 1, { plannedStart: "2026-06-10", plannedFinish: "2026-06-20", dependencies: [{ predecessorId: "x", type: "FS" }] }),
        makeStage("z", "Z", 2, { plannedStart: "2026-06-20", plannedFinish: "2026-06-30", dependencies: [{ predecessorId: "y", type: "FS" }] }),
      ],
      "x",
      1,
    );
    expect(cycleDownstream.updates).toHaveLength(0);
  });

  it("keeps a stage without a start undated when another stage shares its id", () => {
    const result = computeGanttSchedule([
      makeStage("s1", "Dated", 0, { plannedStart: "2026-03-02", plannedFinish: "2026-03-06" }),
      makeStage("s1", "Undated twin", 1),
    ]);
    expect(result.unscheduledStageIds).toEqual(["s1"]);
    expect(result.stages[0]).toMatchObject({ scheduled: true, earlyStart: "2026-03-02", durationDays: 4 });
    const twin = result.stages[1];
    expect(twin).toMatchObject({ scheduled: false, isCritical: false, totalFloatDays: null, freeFloatDays: null, durationDays: 4 });
    expect(twin).not.toHaveProperty("earlyStart");
    expect(twin).not.toHaveProperty("lateFinish");
  });
});
