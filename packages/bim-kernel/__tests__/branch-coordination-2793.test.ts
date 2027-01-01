/**
 * @jest-environment node
 *
 * Unit tests for #2793 trade-neutral coordination primitives in bim-kernel.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  asElementId,
  asRevision,
  compareCoordinationBaseline,
  coordinationOwnerKey,
  coordinationPolicyOf,
  DEFAULT_COORDINATION_POLICY,
  DEFAULT_SETTINGS,
  DOCUMENTS_SHEET_SETS_FEATURE,
  detectCoordinationImpacts,
  diffElementFields,
  emptyCoordinationRecord,
  executeCommand,
  filterCoordinationForViewer,
  findOverlappingAssignments,
  ownerFromActorId,
  scopesOverlap,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelCoordinationRecord,
  type ModelState,
} from "../src";

function baseModel(elements: Record<string, BimElement>, connections: ModelState["connections"] = [], modelId = "m-coord"): ModelState {
  return {
    modelId,
    revision: asRevision(1),
    elements,
    connections,
    settings: DEFAULT_SETTINGS,
  };
}

function makePart(id: string, mark: string, levelId: string, discipline: string, values: Record<string, unknown>, extra: Record<string, unknown> = {}): BimElement {
  return {
    id: asElementId(id),
    kind: "part",
    version: 1,
    authoredRev: {},
    typeId: "t-unit",
    levelId: asElementId(levelId),
    discipline,
    position: { x: 1000, y: 2000 },
    offsetMm: 0,
    rotationDeg: 0,
    mark,
    values,
    ...extra,
  } as unknown as BimElement;
}

describe("bim-kernel cross-branch coordination (#2793)", () => {
  it("contains zero trade-specific words in packages/bim-kernel/src/branches/coordination.ts", () => {
    const src = readFileSync(resolve(__dirname, "../src/branches/coordination.ts"), "utf8");
    const forbidden = /\b(hvac|mechanical|electrical|plumbing|structural|sprinkler|duct|pipe|beam|rtu|crah|panelboard|busway|receptacle|conduit)\b/i;
    expect(src.match(forbidden)).toBeNull();
  });

  it("compares just the watched values, including first assignment, clearing and removal", () => {
    const part = makePart("p", "P", "L1", "alpha", { load: 12 });
    const compare = (before: Record<string, unknown>) => compareCoordinationBaseline(before, part, ["values.load", "values.limit"]);
    expect(compare({ "values.load": 12, mark: "old" })).toEqual([]);
    expect(compare({ "values.limit": 20 })).toEqual([
      { field: "values.load", previous: null, current: 12 },
      { field: "values.limit", previous: 20, current: null },
    ]);
    expect(compareCoordinationBaseline({}, undefined)).toEqual([{ field: "existence", previous: "present", current: "removed" }]);
  });

  it.each<[string, Command, Command]>([
    ["view", { type: "create_view", viewId: "doc", name: "Detail", viewType: "detail", props: { scale: 12 } }, { type: "delete_view", viewId: "doc" }],
    ["sheet set", { type: "create_sheet_set", setId: "doc", name: "Detail", sheetIds: [] }, { type: "delete_sheet_set", setId: "doc" }],
  ])("reports a soft-deleted %s as removed even when only its name is watched", (_, create, remove) => {
    const allow = (feature: string) => feature === DOCUMENTS_SHEET_SETS_FEATURE;
    const made = withUpgradePolicy(allow, () => executeCommand(baseModel({}), create));
    if (!made.ok) throw new Error(made.error.message);
    const removed = withUpgradePolicy(allow, () => executeCommand(made.model, remove));
    if (!removed.ok) throw new Error(removed.error.message);
    const before = made.model.elements.doc;
    const after = removed.model.elements.doc;
    expect(after).toMatchObject({ deleted: true });
    const compare = (el: BimElement | undefined) => compareCoordinationBaseline({ name: "Detail" }, el, ["name"]);
    expect(compare(before)).toEqual([]);
    expect(compare(after)).toEqual(compare(undefined));
    expect(diffElementFields(before, after, ["name"])).toEqual(compare(undefined));
    expect(diffElementFields(after, after)).toEqual([]);
    expect(diffElementFields(after, before)).toEqual([{ field: "existence", previous: "absent", current: "created" }]);
  });

  it("keys ownership by stable accountId + agentLabel so display-name renames keep control", () => {
    const humanA = ownerFromActorId("user-42", "Alex Old");
    const humanARenamed = ownerFromActorId("user-42", "Alex New");
    const agentForA = ownerFromActorId("agent:user-42:run-1", "Alex's Assistant");
    const otherAgentForA = ownerFromActorId("agent:user-42:run-2", "Alex's Assistant");

    expect(coordinationOwnerKey(humanA)).toBe(coordinationOwnerKey(humanARenamed));
    expect(coordinationOwnerKey(humanA)).not.toBe(coordinationOwnerKey(agentForA));
    expect(coordinationOwnerKey(agentForA)).not.toBe(coordinationOwnerKey(otherAgentForA));
  });

  it("detects overlapping claims, allows clean scope division (zoneTags), and keeps 10 unrelated scopes silent", () => {
    // Same discipline + level overlaps
    expect(scopesOverlap(
      { disciplines: ["alpha"], levelIds: ["Roof"] },
      { disciplines: ["alpha"], levelIds: ["Roof"] },
    ).overlaps).toBe(true);

    // Divided by zoneTags (e.g. interior vs exterior) -> NO overlap
    expect(scopesOverlap(
      { disciplines: ["alpha"], zoneTags: ["interior"] },
      { disciplines: ["alpha"], zoneTags: ["exterior"] },
    ).overlaps).toBe(false);

    // Distinct disciplines on same level -> NO overlap unless shared elements
    expect(scopesOverlap(
      { disciplines: ["alpha"], levelIds: ["Roof"] },
      { disciplines: ["beta"], levelIds: ["Roof"] },
    ).overlaps).toBe(false);

    // Shared element IDs ALWAYS overlap
    expect(scopesOverlap(
      { disciplines: ["alpha"], elementIds: ["el-1"] },
      { disciplines: ["beta"], elementIds: ["el-1"] },
    ).overlaps).toBe(true);

    // 10 unrelated assignments generate zero overlaps
    const unrelated = Array.from({ length: 10 }, (_, i) => ({
      id: `asgn-${i + 1}`,
      seq: i + 1,
      branchId: `br-${i + 1}`,
      branchName: `Branch ${i + 1}`,
      owner: ownerFromActorId(`agent:u${i}:a${i}`),
      status: "active" as const,
      role: "lead" as const,
      summary: `Scope ${i + 1}`,
      scope: { disciplines: [`disc-${i}`], levelIds: [`L${i + 1}`], zoneTags: [`zone-${i}`] },
      claimedAt: "2026-12-30T00:00:00Z",
      updatedAt: "2026-12-30T00:00:00Z",
    }));
    for (const a of unrelated) {
      expect(findOverlappingAssignments(a.scope, unrelated, { excludeAssignmentId: a.id, excludeBranchId: a.branchId })).toEqual([]);
    }
  });

  it("propagates element weight/value changes to both explicit dependencies and deterministically inferred connected/hosted disciplines", () => {
    const beforeUnit = makePart("unit-3", "U-3", "Roof", "disc-a", { weight: 10800, power: 40 });
    const afterUnit = makePart("unit-3", "U-3", "Roof", "disc-a", { weight: 12400, power: 48 });
    const support = makePart("sup-1", "SUP-1", "Roof", "disc-b", {}, { host: { elementId: "unit-3" } });
    const feeder = makePart("feed-1", "F-1", "Roof", "disc-c", {});
    const unrelated = makePart("other-1", "O-1", "L1", "disc-z", {});

    const conn = {
      id: "conn-1" as unknown as ModelState["connections"][number]["id"],
      a: { elementId: asElementId("unit-3"), port: "p1" },
      b: { elementId: asElementId("feed-1"), port: "p1" },
    } as unknown as ModelState["connections"][number];

    const before = baseModel({ "unit-3": beforeUnit, "sup-1": support, "feed-1": feeder, "other-1": unrelated }, [conn]);
    const after = baseModel({ "unit-3": afterUnit, "sup-1": support, "feed-1": feeder, "other-1": unrelated }, [conn]);

    const record: ModelCoordinationRecord = {
      ...emptyCoordinationRecord(),
      nextSeq: 10,
      assignments: [
        {
          id: "asgn-b", seq: 1, branchId: "br-b", branchName: "Branch B",
          owner: ownerFromActorId("agent:sam:b"), status: "active", role: "lead",
          summary: "Support framing", scope: { disciplines: ["disc-b"], levelIds: ["Roof"] },
          claimedAt: "2026-12-30T00:00:00Z", updatedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "asgn-c", seq: 2, branchId: "br-c", branchName: "Branch C",
          owner: ownerFromActorId("agent:pat:c"), status: "active", role: "lead",
          summary: "Connected feed", scope: { disciplines: ["disc-c"], levelIds: ["Roof"] },
          claimedAt: "2026-12-30T00:00:00Z", updatedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "asgn-z", seq: 3, branchId: "br-z", branchName: "Branch Z (unrelated)",
          owner: ownerFromActorId("agent:lee:z"), status: "active", role: "lead",
          summary: "Unrelated L1 work", scope: { disciplines: ["disc-z"], levelIds: ["L1"] },
          claimedAt: "2026-12-30T00:00:00Z", updatedAt: "2026-12-30T00:00:00Z",
        },
      ],
      dependencies: [
        {
          id: "dep-b", seq: 4, branchId: "br-b", branchName: "Branch B",
          owner: ownerFromActorId("agent:sam:b"), source: "declared",
          target: { elementId: "unit-3", fields: ["values.weight"] },
          assumption: "Supports sized for 10,800 lb",
          baseline: { "values.weight": 10800 },
          status: "active", createdAt: "2026-12-30T00:00:00Z", updatedAt: "2026-12-30T00:00:00Z",
        },
      ],
    };

    const impact = detectCoordinationImpacts({
      record,
      sourceBranchId: "br-a",
      sourceBranchName: "Branch A",
      sourceRevision: 5,
      beforeModel: before,
      afterModel: after,
      changedIds: ["unit-3"],
      removedIds: [],
      allowInferred: true,
      now: "2026-12-30T01:00:00Z",
    });

    // Branch B gets explicit dependency_changed with previous/new weight (not duplicated by inferred)
    const noticeB = impact.notices.filter((n) => n.targetBranchId === "br-b");
    expect(noticeB).toHaveLength(1);
    expect(noticeB[0]!.kind).toBe("dependency_changed");
    expect(noticeB[0]!.inferred).toBe(false);
    expect(noticeB[0]!.changes).toEqual([{ field: "values.weight", previous: 10800, current: 12400 }]);
    expect(impact.staleDependencyIds).toEqual(["dep-b"]);

    // Branch C declared NO explicit dependency, yet receives inferred_impact via deterministic connection graph!
    const noticeC = impact.notices.filter((n) => n.targetBranchId === "br-c");
    expect(noticeC).toHaveLength(1);
    expect(noticeC[0]!.kind).toBe("inferred_impact");
    expect(noticeC[0]!.inferred).toBe(true);

    // Unrelated Branch Z receives ZERO notices!
    expect(impact.notices.filter((n) => n.targetBranchId === "br-z")).toHaveLength(0);
  });

  it("filters restricted branches and restricted source citations strictly", () => {
    const record: ModelCoordinationRecord = {
      ...emptyCoordinationRecord(),
      nextSeq: 6,
      assignments: [
        {
          id: "asgn-pub", seq: 1, branchId: "br-open", branchName: "Open",
          owner: ownerFromActorId("u1"), status: "active", role: "lead",
          summary: "Public work", scope: { disciplines: ["alpha"] },
          claimedAt: "2026-12-30T00:00:00Z", updatedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "asgn-priv", seq: 2, branchId: "br-secret", branchName: "Secret",
          owner: ownerFromActorId("u2"), status: "active", role: "lead",
          summary: "Restricted option", scope: { disciplines: ["alpha"] },
          claimedAt: "2026-12-30T00:00:00Z", updatedAt: "2026-12-30T00:00:00Z",
        },
      ],
      notices: [
        {
          id: "ntc-secret", seq: 3, createdAt: "2026-12-30T00:00:00Z",
          kind: "inferred_impact", sourceBranchId: "br-secret", sourceBranchName: "Secret",
          targetBranchId: "br-open", summary: "Secret change",
        },
      ],
      proposals: [
        {
          id: "qprop-1", seq: 4, createdAt: "2026-12-30T00:00:00Z", updatedAt: "2026-12-30T00:00:00Z",
          questionId: "q-1", sourceBranchId: "br-open", sourceBranchName: "Open",
          proposedBy: ownerFromActorId("u1"), proposedAnswer: "Answer from confidential doc",
          sources: [{ kind: "document", title: "Confidential Memo", reference: "memo-9", restricted: true }],
          status: "pending_confirmation",
        },
      ],
    };

    const restrictedViewer = filterCoordinationForViewer(record, {
      readableBranchIds: new Set(["main", "br-open"]),
      canReadRestrictedSources: false,
      branchId: "br-open",
    });
    expect(restrictedViewer.assignments.map((a) => a.id)).toEqual(["asgn-pub"]);
    expect(restrictedViewer.notices).toHaveLength(0);
    expect(restrictedViewer.proposals).toHaveLength(0);

    const privilegedViewer = filterCoordinationForViewer(record, {
      readableBranchIds: new Set(["main", "br-open", "br-secret"]),
      canReadRestrictedSources: true,
      branchId: "br-open",
    });
    expect(privilegedViewer.assignments).toHaveLength(2);
    expect(privilegedViewer.notices).toHaveLength(1);
    expect(privilegedViewer.proposals).toHaveLength(1);
  });

  it("executes set_coordination_policy on Main only with conflict protection", () => {
    const main = baseModel({});
    const branch = baseModel({}, [], "m-coord~b1");
    const nextPolicy = { ...DEFAULT_COORDINATION_POLICY, assignments: "require_approval" as const };

    const refusedOnBranch = executeCommand(branch, { type: "set_coordination_policy", policy: nextPolicy, expected: DEFAULT_COORDINATION_POLICY });
    expect(refusedOnBranch.ok).toBe(false);

    const applied = executeCommand(main, { type: "set_coordination_policy", policy: nextPolicy, expected: DEFAULT_COORDINATION_POLICY });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(coordinationPolicyOf(applied.model.settings)).toEqual(nextPolicy);

    const stale = executeCommand(applied.model, { type: "set_coordination_policy", policy: DEFAULT_COORDINATION_POLICY, expected: DEFAULT_COORDINATION_POLICY });
    expect(stale.ok).toBe(false);
  });
});
