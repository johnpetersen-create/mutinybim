import {
  DEFAULT_SETTINGS,
  approvalEvaluator,
  asElementId,
  asRevision,
  buildHistoryGraph,
  collapseHistoryRows,
  executeCommand,
  rebaseCommands,
  resolveThreeWayMerge,
  summarizeChangeset,
  threeWayMerge,
  withUpgradePolicy,
  type BimElement,
  type BranchRef,
  type Changeset,
  type Command,
  type ElementId,
  type ModelState,
} from "../src/index";

function emptyModel(id: string): ModelState {
  return {
    id,
    revision: asRevision(1),
    settings: DEFAULT_SETTINGS,
    elements: {},
    connections: [],
  } as unknown as ModelState;
}

function makePart(id: string, values: Record<string, unknown>, mark = id): BimElement {
  return {
    id: asElementId(id),
    kind: "part",
    typeId: "t-equip",
    discipline: "discipline_a",
    mark,
    values,
    version: 1,
  } as unknown as BimElement;
}

describe("field-level threeWayMerge, resolveThreeWayMerge & rebaseCommands", () => {
  test("auto-merges disjoint field edits on the same element without false conflict", () => {
    const id = asElementId("equip-1");
    const base = makePart("equip-1", { serves: "Zone A", chw_loop: "Loop 1", cfm: 300 });
    const main = makePart("equip-1", { serves: "Zone A (2N Primary)", chw_loop: "Loop 1", cfm: 300 });
    const branch = makePart("equip-1", { serves: "Zone A", chw_loop: "Loop 1 (Verified)", cfm: 300 });
    const at = (el: BimElement) => (k: ElementId) => (k === id ? el : null);

    const out = threeWayMerge(at(base), at(main), at(branch), [id], [id]);
    expect(out.conflicts).toHaveLength(0);
    expect(out.autoMerged).toEqual([id]);
    expect(out.writes).toHaveLength(1);
    const mergedVals = (out.writes[0]?.record as unknown as { values: Record<string, unknown> }).values;
    expect(mergedVals.serves).toBe("Zone A (2N Primary)");
    expect(mergedVals.chw_loop).toBe("Loop 1 (Verified)");
    expect(mergedVals.cfm).toBe(300);
  });

  test("reports structured per-field conflicts and lets an agent resolve them deterministically", () => {
    const id = asElementId("equip-1");
    const base = makePart("equip-1", { serves: "Zone A", cfm: 300 });
    const main = makePart("equip-1", { serves: "Zone A (Main)", cfm: 400 });
    const branch = makePart("equip-1", { serves: "Zone A (Branch)", cfm: 425 });
    const at = (el: BimElement) => (k: ElementId) => (k === id ? el : null);

    const initial = threeWayMerge(at(base), at(main), at(branch), [id], [id]);
    expect(initial.conflicts).toHaveLength(1);
    expect(initial.conflicts[0]?.kind).toBe("both_modified");
    expect(initial.conflicts[0]?.fields).toEqual(
      expect.arrayContaining([
        { path: "values.serves", base: "Zone A", ours: "Zone A (Main)", theirs: "Zone A (Branch)" },
        { path: "values.cfm", base: 300, ours: 400, theirs: 425 },
      ]),
    );

    const resolved = resolveThreeWayMerge(at(base), at(main), at(branch), [id], [id], [
      { elementId: id, field: "values.serves", choose: "theirs" },
      { elementId: id, field: "values.cfm", choose: "custom", value: 450 },
    ]);
    expect(resolved.conflicts).toHaveLength(0);
    expect(resolved.writes).toHaveLength(1);
    const vals = (resolved.writes[0]?.record as unknown as { values: Record<string, unknown> }).values;
    expect(vals.serves).toBe("Zone A (Branch)");
    expect(vals.cfm).toBe(450);
  });

  test("rebaseCommands preserves originalDiff on governance conflict and rebases cleanly with overrideDeterminationIds", () => {
    let base: ModelState = emptyModel("rebase-test");
    const run = (m: ModelState, cmd: Command): ModelState => {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    };
    base = run(base, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    base = run(base, { type: "create_sheet", sheetId: "sheet-1", number: "G-001", title: "General Notes", size: "ARCH_D" } as unknown as Command);
    base = run(base, { type: "set_strict_provenance", enabled: true });
    base = run(base, {
      type: "create_text_note",
      itemId: "note-1",
      ownerId: "sheet-1",
      at: { x: 10, y: 10 },
      width: 100,
      paragraphs: [{ runs: [{ text: "Line 1 original." }] }],
    });

    const head = run(base, {
      type: "record_determination",
      determinationId: "det-head-lock",
      subject: { kind: "element", id: "note-1" },
      key: "review_lock",
      title: "Locked Review Note",
      value: "Approved",
      reasoning: "Reviewed",
      publicNote: "Locked by reviewer",
      decidedBy: "Reviewer",
      confidence: "high",
    });

    const proposalCmds: Command[] = [
      {
        type: "edit_text_note",
        itemId: "note-1",
        expectedContent: "0000000000000000",
        replace: [{ old: "original", new: "updated" }],
      } as Command,
    ];

    const blocked = withUpgradePolicy(() => true, () => rebaseCommands(base, head, proposalCmds));
    expect(blocked.status).toBe("conflict");
    expect(blocked.conflicts).toHaveLength(1);
    expect(blocked.allBlockingDeterminationIds).toContain("det-head-lock");
    expect(blocked.canAutoRebaseWithOverrides).toBe(true);

    const rebased = withUpgradePolicy(() => true, () =>
      rebaseCommands(base, head, proposalCmds, { overrideDeterminationIds: ["det-head-lock"] }),
    );
    expect(rebased.status).toBe("rebased");
    expect(rebased.conflicts).toHaveLength(0);
    expect(rebased.rebasedDiff?.changedIds).toContain("note-1");
  });

  test("buildHistoryGraph computes deterministic swimlanes, fork edges, ahead/behind counts and saved version tags", () => {
    const branches: BranchRef[] = [
      {
        branchId: "br-mep",
        modelId: "showcase~br-mep",
        baseModelId: "showcase",
        baseRevision: 1919,
        name: "MEP option: 2N CRAH study",
        createdBy: "firm:mep-eor",
        createdAt: "2026-12-06T12:00:00.000Z",
        state: "open",
      },
      {
        branchId: "br-gc",
        modelId: "showcase~br-gc",
        baseModelId: "showcase",
        baseRevision: 1919,
        name: "GC busway coordination",
        createdBy: "firm:gc",
        createdAt: "2026-12-06T12:05:00.000Z",
        state: "open",
      },
    ];
    const graph = buildHistoryGraph({
      mainModelId: "showcase",
      mainHead: 1920,
      mainCommits: [
        {
          revision: 1920,
          lineageId: "main",
          actorName: "Reviewer",
          actorKind: "human",
          committedAt: "2026-12-06T12:15:00.000Z",
          summary: "Approved CRAH-1B standby unit",
          commandType: "batch_edits",
          elementCount: 3,
          changedIds: ["dc-crah-1", "dc-crah-1b"],
          rebased: false,
        },
      ],
      branches,
      branchCommits: {
        "br-mep": [
          {
            revision: 1920,
            lineageId: "br-mep",
            actorName: "firm:mep-eor",
            actorKind: "human",
            committedAt: "2026-12-06T12:01:00.000Z",
            summary: "Updated dc-crah-1 (serves)",
            commandType: "set_parameters",
            elementCount: 1,
            changedIds: ["dc-crah-1"],
            rebased: false,
          },
          {
            revision: 1921,
            lineageId: "br-mep",
            actorName: "firm:mep-eor",
            actorKind: "human",
            committedAt: "2026-12-06T12:02:00.000Z",
            summary: "Placed CRAH-1S",
            commandType: "place_part",
            elementCount: 1,
            changedIds: ["dc-crah-2n-opt"],
            rebased: false,
          },
        ],
        "br-gc": [],
      },
      versions: [
        {
          versionId: "v-dd",
          modelId: "showcase",
          revision: 1919,
          name: "DD Coordination Freeze",
          savedBy: "Project Lead",
          savedAt: "2026-12-06T11:59:00.000Z",
        },
      ],
    });
    expect(graph.lanes.map((l) => l.lineageId)).toEqual(["main", "br-mep", "br-gc"]);
    const mepLane = graph.lanes.find((l) => l.lineageId === "br-mep");
    expect(mepLane?.aheadCount).toBe(2);
    expect(mepLane?.behindCount).toBe(1);
    const forkEdges = graph.edges.filter((e) => e.kind === "fork");
    expect(forkEdges).toHaveLength(2);
    const baseNode = graph.nodes.find((n) => n.id === "main@1919");
    expect(baseNode?.tags.map((t) => t.name)).toEqual(["DD Coordination Freeze"]);
    expect(baseNode?.isForkPoint).toBe(true);
  });

  test("auto-merges when only one side edits a graph-coupling field and the other edits orthogonal metadata", () => {
    const id = asElementId("part-panel-1");
    const base = {
      ...makePart("part-panel-1", { rating: 200 }, "P-1"),
      feeds: ["link-1"],
    } as unknown as BimElement;
    const main = {
      ...base,
      feeds: ["link-1", "link-2"],
      version: 2,
    } as unknown as BimElement;
    const branch = {
      ...base,
      constructionStageId: "stage-3",
      version: 2,
    } as unknown as BimElement;
    const at = (el: BimElement | null) => (k: ElementId) => (k === id ? el : null);

    const out = threeWayMerge(at(base), at(main), at(branch), [id], [id]);
    expect(out.conflicts).toHaveLength(0);
    expect(out.autoMerged).toEqual([id]);
    expect(out.writes).toHaveLength(1);
    const rec = out.writes[0]?.record as unknown as { feeds: string[]; constructionStageId?: string };
    expect(rec.feeds).toEqual(["link-1", "link-2"]);
    expect(rec.constructionStageId).toBe("stage-3");
  });

  test("still blocks auto-merge when BOTH sides modify graph-coupling fields differently", () => {
    const id = asElementId("part-panel-2");
    const base = {
      ...makePart("part-panel-2", { rating: 200 }, "P-2"),
      feeds: ["link-1"],
      servedBy: "source-a",
    } as unknown as BimElement;
    const main = { ...base, feeds: ["link-1", "link-2"], version: 2 } as unknown as BimElement;
    const branch = { ...base, servedBy: "source-b", version: 2 } as unknown as BimElement;
    const at = (el: BimElement | null) => (k: ElementId) => (k === id ? el : null);

    const out = threeWayMerge(at(base), at(main), at(branch), [id], [id]);
    expect(out.conflicts).toHaveLength(1);
    expect(out.conflicts[0]?.kind).toBe("both_modified");
    expect(out.conflicts[0]?.fields?.map((f) => f.path)).toEqual(expect.arrayContaining(["feeds", "servedBy"]));
  });

  test("treats edits reverted back to base state as semantic no-ops instead of deadlocking on deleted_on_main or both_modified", () => {
    const deletedId = asElementId("part-deleted-on-main");
    const modifiedId = asElementId("part-modified-on-main");
    const mainRevertedId = asElementId("part-reverted-on-main");
    const baseDeleted = makePart("part-deleted-on-main", { note: "orig" }, "D-1");
    const baseModified = { ...makePart("part-modified-on-main", { note: "orig" }, "M-1"), feeds: ["link-1"] } as unknown as BimElement;
    const baseMainRev = makePart("part-reverted-on-main", { note: "orig" }, "R-1");

    const baseMap: Record<string, BimElement | null> = {
      [deletedId]: baseDeleted,
      [modifiedId]: baseModified,
      [mainRevertedId]: baseMainRev,
    };
    const mainMap: Record<string, BimElement | null> = {
      [deletedId]: null,
      [modifiedId]: { ...baseModified, feeds: ["link-1", "link-2"], version: 5 } as unknown as BimElement,
      [mainRevertedId]: { ...baseMainRev, version: 5 },
    };
    const branchMap: Record<string, BimElement | null> = {
      // Both deletedId and modifiedId were edited then reverted back to base (different version counter only)
      [deletedId]: { ...baseDeleted, version: 4 },
      [modifiedId]: { ...baseModified, version: 4 },
      // mainRevertedId was actually changed on the branch while Main reverted to base
      [mainRevertedId]: makePart("part-reverted-on-main", { note: "branch-edit" }, "R-1"),
    };

    const out = threeWayMerge(
      (k) => baseMap[k] ?? null,
      (k) => mainMap[k] ?? null,
      (k) => branchMap[k] ?? null,
      [deletedId, modifiedId, mainRevertedId],
      [deletedId, modifiedId, mainRevertedId],
    );
    expect(out.conflicts).toHaveLength(0);
    expect(out.alreadyOnMain).toEqual(expect.arrayContaining([deletedId, modifiedId]));
    expect(out.writes.map((w) => w.elementId)).toEqual([mainRevertedId]);
  });

  test("resolveThreeWayMerge resolves deleted_on_main with choose: ours (accept delete) or theirs (keep branch)", () => {
    const id = asElementId("part-gone");
    const base = makePart("part-gone", { note: "orig" }, "G-1");
    const branch = { ...base, constructionStageId: "stage-2", version: 2 } as unknown as BimElement;
    const at = (el: BimElement | null) => (k: ElementId) => (k === id ? el : null);

    const acceptDelete = resolveThreeWayMerge(at(base), at(null), at(branch), [id], [id], [{ elementId: id, choose: "ours" }]);
    expect(acceptDelete.conflicts).toHaveLength(0);
    expect(acceptDelete.writes).toHaveLength(0);
    expect(acceptDelete.alreadyOnMain).toEqual([id]);

    const keepBranch = resolveThreeWayMerge(at(base), at(null), at(branch), [id], [id], [{ elementId: id, choose: "theirs" }]);
    expect(keepBranch.conflicts).toHaveLength(0);
    expect(keepBranch.writes).toHaveLength(1);
    expect((keepBranch.writes[0]?.record as unknown as { constructionStageId?: string })?.constructionStageId).toBe("stage-2");
  });

  test("summarizeChangeset & buildHistoryGraph emit true merge edges for both partial and full branch merges, and collapseHistoryRows groups repetitive micro-commits", () => {
    const mergeCs: Changeset = {
      revision: asRevision(205),
      baseRevision: asRevision(204),
      idempotencyKey: "merge-1",
      actor: { id: "u-lead", name: "Lead Reviewer", kind: "human" },
      command: {
        type: "merge_branch_part",
        branchModelId: "demo~br-sheets",
        discipline: "mechanical",
        label: "Merge Sheet Cleanup: Mechanical",
      },
      elements: [],
      removedIds: [asElementId("note-1")],
      addedConnections: [],
      removedConnections: [],
      readSet: {},
      authored: [],
      intents: [],
      rebased: false,
      committedAt: "2026-12-09T16:47:00.000Z",
    };
    const sum = summarizeChangeset(mergeCs, "main");
    expect(sum.mergedFromBranchId).toBe("br-sheets");
    expect(sum.mergedDiscipline).toBe("mechanical");
    expect(sum.summary).toContain("Merge Sheet Cleanup: Mechanical");

    const branches: BranchRef[] = [
      {
        branchId: "br-sheets",
        modelId: "demo~br-sheets",
        baseModelId: "demo",
        baseRevision: 200,
        name: "Sheet Cleanup",
        createdBy: "Engineer A",
        createdAt: "2026-12-09T16:40:00.000Z",
        state: "merged",
      },
    ];
    const mainCommits = [
      ...[201, 202, 203, 204].map((rev) => ({
        revision: rev,
        lineageId: "main",
        actorName: "Engineer A",
        actorKind: "human" as const,
        committedAt: `2026-12-09T16:4${rev - 200}:00.000Z`,
        summary: "Delete drawing item (1 record)",
        commandType: "delete_drawing_item",
        elementCount: 1,
        changedIds: [`item-${rev}`],
        rebased: false,
      })),
      sum,
    ];
    const graph = buildHistoryGraph({
      mainModelId: "demo",
      mainHead: 205,
      mainCommits,
      branches,
      branchCommits: {
        "br-sheets": [
          {
            revision: 201,
            lineageId: "br-sheets",
            actorName: "Engineer A",
            actorKind: "human",
            committedAt: "2026-12-09T16:45:00.000Z",
            summary: "Cleaned title notes",
            commandType: "edit_text_note",
            elementCount: 2,
            changedIds: ["n-1", "n-2"],
            rebased: false,
          },
        ],
      },
      versions: [],
    });

    const mergeEdges = graph.edges.filter((e) => e.kind === "merge");
    expect(mergeEdges).toHaveLength(1);
    expect(mergeEdges[0]).toMatchObject({
      fromNodeId: "br-sheets@201",
      toNodeId: "main@205",
      toLane: 0,
      lineageId: "br-sheets",
    });
    expect(graph.nodes.find((n) => n.id === "main@205")?.isMergeCommit).toBe(true);

    // 3 consecutive identical delete_drawing_item commits above the interleaved branch commit collapse into 1 expandable group, while merge/fork/tip nodes stay visible.
    const collapsed = collapseHistoryRows(graph.nodes, graph.edges);
    const groupRow = collapsed.rows.find((r) => r.kind === "group");
    expect(groupRow).toBeDefined();
    expect(groupRow?.kind === "group" && groupRow.count).toBe(3);
    expect(groupRow?.kind === "group" && groupRow.summary).toBe("Delete drawing item ×3");

    const expanded = collapseHistoryRows(graph.nodes, graph.edges, {
      expandedGroupIds: new Set(groupRow ? [groupRow.id] : []),
    });
    expect(expanded.rows.some((r) => r.kind === "group")).toBe(false);
    expect(expanded.rows.length).toBe(graph.nodes.length);
  });

  test("approvalEvaluator supports opt-in project lead override while keeping original discipline approvers in the audit trail", () => {
    const part = {
      discipline: "architecture",
      responsibilityIds: ["resp-1", "resp-2"],
      elementIds: [asElementId("wall-1")],
    };
    const baseInputs = {
      responsibilities: [
        { id: "resp-1", party: { kind: "person" as const, ref: "u-a", label: "Reviewer A" }, discipline: "architecture", acceptedAt: "2026-12-01T00:00:00Z" },
        { id: "resp-2", party: { kind: "person" as const, ref: "u-b", label: "Reviewer B" }, discipline: "architecture", acceptedAt: "2026-12-01T00:00:00Z" },
      ],
      approvals: [
        {
          responsibilityId: null,
          approverRef: "u-lead",
          approverLabel: "Lead EOR",
          decision: "approved" as const,
          seenBranchHead: 10,
          deltaDigest: "d-1",
          decidedAt: "2026-12-09T17:00:00Z",
        },
      ],
      leads: [{ ref: "u-lead", label: "Lead EOR" }],
      ruleFor: () => "each" as const,
      changedSince: () => new Set<ElementId>(),
      digestOf: () => "d-1",
    };

    // Strict default (leadOverride omitted/false): still waits for both named discipline approvers.
    const strict = approvalEvaluator([part], baseInputs);
    expect(strict.gate(part)).toHaveLength(1);

    // With leadOverride: true, the project lead approval unblocks the gate AND preserves original discipline rows in approversOf.
    const withOverride = approvalEvaluator([part], { ...baseInputs, leadOverride: true });
    expect(withOverride.gate(part)).toHaveLength(0);
    const approvers = withOverride.approversOf(part);
    expect(approvers.some((a) => a.label === "Reviewer A" && a.state === "waiting")).toBe(true);
    expect(approvers.some((a) => a.label === "Reviewer B" && a.state === "waiting")).toBe(true);
    expect(approvers.some((a) => a.label === "Lead EOR (project lead override)" && a.state === "approved")).toBe(true);
  });
});
