import {
  asElementId,
  asRevision,
  builtinRegistry,
  DEFAULT_SETTINGS,
  type BimElement,
  type FieldProvider,
  type ModelState,
  type ScheduleDefinitionV2,
} from "@permitzip/bim-kernel";
import {
  bindModelPolicy,
  createPolicyContext,
  createUnavailablePolicyContext,
  modelPolicyFor,
  POLICY_LIFECYCLE_STAGE_TOPIC,
  policyDependencyChanged,
  policyDesignLimitTopic,
  policyForModel,
  policyLookupTableTopic,
  resolvePolicyLookupTable,
  unbindModelPolicy,
  withModelPolicy,
  type LookupTable,
  type PolicyContext,
} from "@permitzip/bim-kernel/policy";
import { openSchedule, scheduleRowsOf } from "@permitzip/bim-kernel/schedules";

const SLOT_A = "test_pack.slot_a";
const SLOT_B = "test_pack.slot_b";

function sampleTable(slot: string, limitValue: number, name = "Synthetic Limit Table", stages?: string[]): LookupTable {
  return {
    id: `firm:${slot}`,
    slot,
    name,
    columns: [
      { key: "category", label: "Category" },
      { key: "limit", label: "Limit" },
    ],
    rows: [["standard", limitValue]],
    citation: { source: "Synthetic test policy", section: "§1.0" },
    ...(stages ? { stages } : {}),
  };
}

function modelWithRooms(modelId: string): ModelState {
  const lvl = asElementId("lvl-1");
  const r1 = asElementId("room-1");
  const r2 = asElementId("room-2");
  return {
    modelId,
    revision: asRevision(1),
    settings: { ...DEFAULT_SETTINGS },
    connections: [],
    elements: {
      [lvl]: { id: lvl, kind: "level", version: 1, name: "Level 1", elevationMm: 0 },
      [r1]: {
        id: r1,
        kind: "room",
        version: 1,
        name: "Room A",
        number: "101",
        levelId: lvl,
        polygon: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }],
      },
      [r2]: {
        id: r2,
        kind: "room",
        version: 1,
        name: "Room B",
        number: "102",
        levelId: lvl,
        polygon: [{ x: 4000, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 4000 }, { x: 4000, y: 4000 }],
      },
    } as ModelState["elements"],
  };
}

describe("PolicyContext contract, missing-data states, isolation, and invalidation", () => {
  afterEach(() => {
    unbindModelPolicy("model-a");
    unbindModelPolicy("model-b");
  });

  it("distinguishes unavailable_library, missing_table, invalid_table, and ok explicitly", () => {
    // 1. Unavailable when policy is absent
    const absent = resolvePolicyLookupTable(undefined, SLOT_A);
    expect(absent.status).toBe("unavailable_library");

    // 2. Unavailable when library load failed / disconnected
    const unavailCtx = createUnavailablePolicyContext({ scopeKey: "project:p1", projectId: "p1", reason: "Library offline" });
    const unavail = resolvePolicyLookupTable(unavailCtx, SLOT_A);
    expect(unavail.status).toBe("unavailable_library");
    if (unavail.status === "unavailable_library") expect(unavail.reason).toContain("Library offline");

    // 3. Missing table when library is ready but slot is absent
    const emptyReady = createPolicyContext({ scopeKey: "project:p1", projectId: "p1", availability: "ready" });
    const missing = resolvePolicyLookupTable(emptyReady, SLOT_A);
    expect(missing.status).toBe("missing_table");

    // 4. Missing table when table exists only for another lifecycle stage
    const stageOnly = createPolicyContext({
      scopeKey: "project:p1",
      lifecycleStage: "sd",
      lookupTables: { firm: [sampleTable(SLOT_A, 100, "CD Table", ["cd"])] },
    });
    expect(resolvePolicyLookupTable(stageOnly, SLOT_A).status).toBe("missing_table");

    // 5. Invalid table: structural row mismatch
    const badRows: LookupTable = {
      ...sampleTable(SLOT_A, 100, "Broken Rows"),
      rows: [["standard"]],
    };
    const badStructCtx = createPolicyContext({ scopeKey: "project:p1", lookupTables: { firm: [badRows] } });
    const badStruct = resolvePolicyLookupTable(badStructCtx, SLOT_A);
    expect(badStruct.status).toBe("invalid_table");

    // 6. Invalid table: caller domain validator fails
    const domainBadCtx = createPolicyContext({ scopeKey: "project:p1", lookupTables: { firm: [sampleTable(SLOT_A, -5)] } });
    const domainBad = resolvePolicyLookupTable(domainBadCtx, SLOT_A, {
      validate: (t) => (typeof t.rows[0]?.[1] === "number" && t.rows[0][1] > 0 ? [] : ["limit must be positive"]),
    });
    expect(domainBad.status).toBe("invalid_table");
    if (domainBad.status === "invalid_table") expect(domainBad.problems).toContain("limit must be positive");

    // 7. Invalid project override is reported as invalid_table and NOT silently masked by a valid firm fallback
    const badProjectOverride = createPolicyContext({
      scopeKey: "project:p1",
      lookupTables: { firm: [sampleTable(SLOT_A, 250, "Valid Firm Table")] },
      invalidLookupTables: [{ slot: SLOT_A, layer: "project", reason: "Corrupt project table JSON" }],
    });
    const maskedCheck = resolvePolicyLookupTable(badProjectOverride, SLOT_A);
    expect(maskedCheck.status).toBe("invalid_table");
    if (maskedCheck.status === "invalid_table") expect(maskedCheck.layer).toBe("project");

    // 8. Valid project override wins over firm table
    const okCtx = createPolicyContext({
      scopeKey: "project:p1",
      lookupTables: {
        firm: [sampleTable(SLOT_A, 250, "Firm Table")],
        project: [sampleTable(SLOT_A, 400, "Project Table")],
      },
    });
    const resolved = resolvePolicyLookupTable(okCtx, SLOT_A);
    expect(resolved.status).toBe("ok");
    if (resolved.status === "ok") {
      expect(resolved.layer).toBe("project");
      expect(resolved.table.name).toBe("Project Table");
      expect(resolved.table.rows[0]?.[1]).toBe(400);
    }
  });

  it("tracks granular topic digests and never spuriously invalidates policy-independent or unrelated-topic consumers", () => {
    const p1 = createPolicyContext({
      scopeKey: "project:p1",
      lifecycleStage: "dd",
      lookupTables: { firm: [sampleTable(SLOT_A, 100), sampleTable(SLOT_B, 50)] },
    });
    const p2Same = createPolicyContext({
      scopeKey: "project:p1",
      lifecycleStage: "dd",
      lookupTables: { firm: [sampleTable(SLOT_A, 100), sampleTable(SLOT_B, 50)] },
    });
    const p3SlotBChanged = createPolicyContext({
      scopeKey: "project:p1",
      lifecycleStage: "dd",
      lookupTables: { firm: [sampleTable(SLOT_A, 100), sampleTable(SLOT_B, 999)] },
    });
    const p4SlotAChanged = createPolicyContext({
      scopeKey: "project:p1",
      lifecycleStage: "dd",
      lookupTables: { firm: [sampleTable(SLOT_A, 200), sampleTable(SLOT_B, 999)] },
    });
    const p5StageChanged = createPolicyContext({
      scopeKey: "project:p1",
      lifecycleStage: "cd",
      lookupTables: { firm: [sampleTable(SLOT_A, 200), sampleTable(SLOT_B, 999)] },
    });

    expect(p1.revision).toBe(p2Same.revision);
    expect(p3SlotBChanged.revision).not.toBe(p1.revision);

    // Policy-independent never invalidates
    expect(policyDependencyChanged(undefined, p1, p4SlotAChanged)).toBe(false);
    expect(policyDependencyChanged([], p1, p4SlotAChanged)).toBe(false);

    // Watching SLOT_A ignores SLOT_B change
    const watchA = [policyLookupTableTopic(SLOT_A)] as const;
    expect(policyDependencyChanged(watchA, p1, p3SlotBChanged)).toBe(false);
    expect(policyDependencyChanged(watchA, p3SlotBChanged, p4SlotAChanged)).toBe(true);

    // Watching lifecycle stage catches stage change
    expect(policyDependencyChanged([POLICY_LIFECYCLE_STAGE_TOPIC], p4SlotAChanged, p5StageChanged)).toBe(true);
    expect(policyDependencyChanged([policyDesignLimitTopic("length")], p4SlotAChanged, p5StageChanged)).toBe(false);

    // Wildcard `true` catches any revision change
    expect(policyDependencyChanged(true, p1, p3SlotBChanged)).toBe(true);
    expect(policyDependencyChanged(true, p1, p2Same)).toBe(false);
  });

  it("invalidates policy-dependent schedule rows deterministically with zero spurious reads on policy-independent schedules", () => {
    let policyFieldReads = 0;
    let independentFieldReads = 0;

    const provider: FieldProvider = {
      id: "test.policy_provider",
      fields: [
        {
          path: "test_policy_limit",
          label: "Test policy limit",
          classes: ["arch.room"],
          valueType: "text",
          writer: { kind: "none", reason: "Policy-driven" },
          deps: { policy: [policyLookupTableTopic(SLOT_A)] },
          read: (_el: BimElement, ctx) => {
            policyFieldReads += 1;
            const res = resolvePolicyLookupTable(ctx.policy, SLOT_A);
            if (res.status !== "ok") return res.status;
            return `${res.table.name}:${String(res.table.rows[0]?.[1])}`;
          },
        },
        {
          path: "test_independent",
          label: "Test independent",
          classes: ["arch.room"],
          valueType: "text",
          writer: { kind: "none", reason: "Model-only" },
          read: (el: BimElement) => {
            independentFieldReads += 1;
            return el.kind === "room" ? `Room:${el.number}` : null;
          },
        },
      ],
    };

    const registry = builtinRegistry().extend().addProvider(provider).build();
    const model = modelWithRooms("model-a");

    const policySchedule: ScheduleDefinitionV2 = {
      name: "Policy Schedule",
      source: { kind: "classes", classes: ["arch.room"], includeSubclasses: false },
      columns: [
        { id: "name", kind: "field", path: "name", heading: "NAME" },
        { id: "lim", kind: "field", path: "test_policy_limit", heading: "LIMIT" },
      ],
      filters: [],
      sort: [{ path: "name", direction: "asc" }],
      groups: [],
      grandTotals: false,
      itemize: true,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.3, emptyText: "NONE" },
    };

    const independentSchedule: ScheduleDefinitionV2 = {
      ...policySchedule,
      name: "Independent Schedule",
      columns: [
        { id: "name", kind: "field", path: "name", heading: "NAME" },
        { id: "ind", kind: "field", path: "test_independent", heading: "IND" },
      ],
    };

    const pol1 = createPolicyContext({ scopeKey: "project:a", modelId: "model-a", lookupTables: { firm: [sampleTable(SLOT_A, 100)] } });
    const pol2Unrelated = createPolicyContext({
      scopeKey: "project:a",
      modelId: "model-a",
      lookupTables: { firm: [sampleTable(SLOT_A, 100), sampleTable(SLOT_B, 777)] },
    });
    const pol3SlotAChanged = createPolicyContext({
      scopeKey: "project:a",
      modelId: "model-a",
      lookupTables: { firm: [sampleTable(SLOT_A, 360), sampleTable(SLOT_B, 777)] },
    });

    const polSession = openSchedule(model, policySchedule, { viewId: "v-pol", revision: 1, registry, policy: pol1 });
    const indSession = openSchedule(model, independentSchedule, { viewId: "v-ind", revision: 1, registry, policy: pol1 });

    expect(polSession.reads?.()?.policy).toEqual([policyLookupTableTopic(SLOT_A)]);
    expect(indSession.reads?.()?.policy).toBeUndefined();
    expect(polSession.rows().values.get("lim")).toEqual({ type: "text", values: ["Synthetic Limit Table:100", "Synthetic Limit Table:100"] });

    const polReadsAfterOpen = policyFieldReads;
    const indReadsAfterOpen = independentFieldReads;

    // Unrelated SLOT_B edit causes ZERO re-reads on either schedule
    const patchUnrelatedPol = polSession.apply({ model, revision: 1, changedIds: [], policy: pol2Unrelated });
    const patchUnrelatedInd = indSession.apply({ model, revision: 1, changedIds: [], policy: pol2Unrelated });
    expect(patchUnrelatedPol.upserts).toHaveLength(0);
    expect(patchUnrelatedInd.upserts).toHaveLength(0);
    expect(policyFieldReads).toBe(polReadsAfterOpen);
    expect(independentFieldReads).toBe(indReadsAfterOpen);

    // Watched SLOT_A edit re-reads ONLY the policy-dependent schedule, never the independent schedule
    const patchChangedPol = polSession.apply({ model, revision: 1, changedIds: [], policy: pol3SlotAChanged });
    const patchChangedInd = indSession.apply({ model, revision: 1, changedIds: [], policy: pol3SlotAChanged });
    expect(patchChangedPol.upserts).toHaveLength(2);
    expect(patchChangedInd.upserts).toHaveLength(0);
    expect(policyFieldReads).toBeGreaterThan(polReadsAfterOpen);
    expect(independentFieldReads).toBe(indReadsAfterOpen);
    expect(polSession.rows().values.get("lim")).toEqual({ type: "text", values: ["Synthetic Limit Table:360", "Synthetic Limit Table:360"] });
  });

  it("enforces strict project and model isolation so Project A policy never leaks into Project B", () => {
    const policyA: PolicyContext = createPolicyContext({
      scopeKey: "project:proj-a",
      projectId: "proj-a",
      modelId: "model-a",
      lookupTables: { project: [sampleTable(SLOT_A, 999, "Project A Private Policy")] },
    });

    bindModelPolicy("model-a", policyA);
    expect(modelPolicyFor("model-a")?.scopeKey).toBe("project:proj-a");
    expect(modelPolicyFor("model-b")).toBeUndefined();

    // Binding Project A's model-bound policy onto Model B is refused
    expect(() => bindModelPolicy("model-b", policyA)).toThrow(/cannot|Refused/i);

    // Passing Project A's policy while evaluating Model B yields an explicit unavailable snapshot (never leaks)
    const guarded = policyForModel(policyA, "model-b");
    expect(guarded?.availability).toBe("unavailable");
    expect(resolvePolicyLookupTable(guarded, SLOT_A).status).toBe("unavailable_library");

    // withModelPolicy isolates by exact modelId
    const seenForB = withModelPolicy("model-a", policyA, () => modelPolicyFor("model-b"));
    expect(seenForB).toBeUndefined();

    // scheduleRowsOf respects model isolation too
    const modelA = modelWithRooms("model-a");
    const modelB = modelWithRooms("model-b");
    const simpleDef: ScheduleDefinitionV2 = {
      name: "Room List",
      source: { kind: "classes", classes: ["arch.room"], includeSubclasses: false },
      columns: [{ id: "name", kind: "field", path: "name", heading: "NAME" }],
      filters: [],
      sort: [{ path: "name", direction: "asc" }],
      groups: [],
      grandTotals: false,
      itemize: true,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.3, emptyText: "NONE" },
    };
    const rowsA = scheduleRowsOf(modelA, simpleDef, {}, policyA);
    const rowsB = scheduleRowsOf(modelB, simpleDef, {}, policyA);
    expect(rowsA.rows.rowCount).toBe(2);
    expect(rowsB.rows.rowCount).toBe(2);
  });
});
