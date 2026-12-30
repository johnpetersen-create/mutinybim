/** @jest-environment node */
import {
  DEFAULT_SETTINGS,
  asElementId,
  discoverIndirectWrites,
  evaluateCheckpointPolicy,
  executeCommand,
  inheritCheckpointPolicy,
  inheritEditLockPolicy,
  stableFindingKey,
  validateEditLockPolicy,
  withUpgradePolicy,
  type AuthorRef,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
} from "../src";

const FT = 304.8;
const IN = 25.4;

const HUMAN: AuthorRef = { provider: "host", subject: "user-pat", kind: "person", displayName: "Pat" };
const AGENT: AuthorRef = { provider: "host", subject: "agent-bot", kind: "agent", displayName: "Bot" };

const exec = (model: ModelState, command: Command, actor: { readonly id: string; readonly name: string; readonly kind: "human" | "agent" } = { id: "pat", name: "Pat", kind: "human" }) =>
  withUpgradePolicy(() => true, () => executeCommand(model, command, { actor, at: "2026-12-30T00:00:00.000Z" }));

const must = (model: ModelState, command: Command, actor?: { readonly id: string; readonly name: string; readonly kind: "human" | "agent" }): ModelState => {
  const r = exec(model, command, actor);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
};

const UNIT_BOX_DEF = {
  familyName: "Equipment Unit",
  typeName: "24 in. Unit",
  category: "mechanical_equipment",
  typeParams: [{ name: "rated_flow", label: "Rated flow", kind: "number", default: 400 }],
  typeValues: { rated_flow: 400 },
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 12 * IN, 12 * IN], size: [24 * IN, 24 * IN, 24 * IN] }],
  symbol: [{ kind: "rect", center: [0, 12 * IN], size: [24 * IN, 24 * IN] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
} as unknown as PartTypeDefinition;

function baseModel(): ModelState {
  let m: ModelState = { modelId: "locks-886", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = must(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = must(m, {
    type: "create_element",
    kind: "wall",
    elementId: "wall-core",
    levelId: "L1",
    placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 20 * FT, y: 0 } },
    size: { thicknessMm: 150 },
  } as Command);
  m = must(m, {
    type: "place_part",
    partId: "unit-locked",
    typeId: "test:unit-box@1",
    partType: UNIT_BOX_DEF,
    levelId: "L1",
    position: { x: 10 * FT, y: 0 },
    offsetMm: 0,
    rotationDeg: 0,
    host: { kind: "wall_face", elementId: "wall-core", stationMm: Math.round(10 * FT), side: 1 },
    mark: "EQ-1",
  });
  m = must(m, {
    type: "place_part",
    partId: "unit-free",
    typeId: "test:unit-box@1",
    levelId: "L1",
    position: { x: 40 * FT, y: 40 * FT },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "EQ-2",
  });
  return m;
}

describe("indirect writes to locked instances (#886)", () => {
  test("editing a shared part_type is refused when an instance of that type is organization-locked", () => {
    const locked = must(baseModel(), { type: "set_element_locks", ids: ["unit-locked"], locked: true } as Command);
    const res = exec(locked, { type: "set_parameters", id: "test:unit-box@1", scope: "type", values: { rated_flow: 600 } });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("locked");
      expect(res.error.elementIds).toContain("unit-locked");
      expect(res.error.elementIds).toContain("test:unit-box@1");
      expect(res.error.message).toMatch(/indirectly modify/i);
    }
  });

  test("editing a shared element_type is refused when an instance of that type is element-locked", () => {
    let m = baseModel();
    m = must(m, {
      type: "create_element_type",
      typeId: "wt-core",
      name: "Core Wall Type",
      forKinds: ["wall"],
      values: { fire_rating: "2-hour" },
    } as Command);
    m = must(m, { type: "set_element_type", elementIds: ["wall-core"], typeId: "wt-core" } as Command);
    const locked = must(m, {
      type: "lock_elements",
      elementIds: ["wall-core"],
      state: "existing",
      reason: "Existing core wall",
    } as Command);
    const res = exec(locked, { type: "set_element_values", elementIds: ["wt-core"], values: { fire_rating: "1-hour" } } as Command);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("locked");
      expect(res.error.elementIds).toContain("wall-core");
      expect(res.error.elementIds).toContain("wt-core");
      expect(res.error.message).toMatch(/indirectly modify/i);
    }
  });

  test("editing a shared part_type succeeds when no instance is locked", () => {
    const res = exec(baseModel(), { type: "set_parameters", id: "test:unit-box@1", scope: "type", values: { rated_flow: 600 } });
    expect(res.ok).toBe(true);
  });

  test("deleting a host wall is refused when a mounted part on that wall is locked", () => {
    const locked = must(baseModel(), { type: "set_element_locks", ids: ["unit-locked"], locked: true } as Command);
    const res = exec(locked, { type: "delete_elements", ids: ["wall-core"], policy: "disconnect" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("locked");
      expect(res.error.elementIds).toContain("unit-locked");
      expect(res.error.elementIds).toContain("wall-core");
    }
  });

  test("moving a level's elevation is refused when a core element on that level is element-locked", () => {
    const locked = must(baseModel(), { type: "lock_elements", elementIds: ["wall-core"], state: "existing", reason: "Existing core wall" } as Command);
    const res = exec(locked, { type: "update_level", levelId: "L1", elevationMm: 300 } as Command);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("locked");
      expect(res.error.elementIds).toContain("wall-core");
      expect(res.error.elementIds).toContain("L1");
    }
  });

  test("discoverIndirectWrites finds shared part_type, host, and level dependents cleanly", () => {
    const m = baseModel();
    const afterType = must(m, { type: "set_parameters", id: "test:unit-box@1", scope: "type", values: { rated_flow: 550 } });
    const indirect = discoverIndirectWrites(m, afterType.elements, [asElementId("test:unit-box@1")]);
    expect(indirect.map((w) => [w.protectedElementId, w.triggerElementId, w.via])).toEqual([
      ["unit-free", "test:unit-box@1", "part_type"],
      ["unit-locked", "test:unit-box@1", "part_type"],
    ]);
  });
});

describe("inherited edit-lock policy and exceptions (#886)", () => {
  test("child policy inherits parent locks and cannot widen parent editableScope", () => {
    const parent = {
      scopeId: "parent-study",
      locks: [{ id: "lock-unit", selector: { elementIds: ["unit-locked"] }, reason: "Existing anchored equipment" }],
      editableScope: { elementIds: ["unit-free", "wall-core"] },
    };
    const child = inheritEditLockPolicy(parent, {
      scopeId: "child-reroute",
      locks: [{ id: "lock-wall", selector: { elementIds: ["wall-core"] }, reason: "Keep core wall fixed" }],
      // Child attempts to widen editableScope to include unit-locked; inheritance intersects with parent!
      editableScope: { elementIds: ["unit-locked", "unit-free"] },
    });
    expect(child.inheritedFrom).toEqual(["parent-study"]);
    expect(child.locks.find((l) => l.id === "lock-unit")).toMatchObject({ inherited: true, originScopeId: "parent-study" });
    expect(child.locks.find((l) => l.id === "lock-wall")).toMatchObject({ inherited: false, originScopeId: "child-reroute" });
    expect(child.editableScope?.elementIds).toEqual(["unit-free"]);

    // Indirect write to unit-locked via its shared part_type fails under the inherited parent lock!
    const before = baseModel();
    const after = must(before, { type: "set_parameters", id: "test:unit-box@1", scope: "type", values: { rated_flow: 550 } });
    const evalRes = validateEditLockPolicy(before, after, child, [asElementId("test:unit-box@1")]);
    expect(evalRes.status).toBe("fail");
    expect(evalRes.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          protectedElementId: "unit-locked",
          triggerElementId: "test:unit-box@1",
          writeKind: "indirect",
          via: "part_type",
          lockId: "lock-unit",
          scopeId: "parent-study",
          inherited: true,
        }),
      ]),
    );
  });

  test("only a person may grant a traceable lock exception; agent exceptions are rejected", () => {
    const before = baseModel();
    const after = must(before, { type: "set_parameters", id: "test:unit-box@1", scope: "type", values: { rated_flow: 550 } });

    const withAgentEx = validateEditLockPolicy(before, after, {
      scopeId: "study",
      locks: [{ id: "lock-unit", selector: { elementIds: ["unit-locked"] }, reason: "Existing unit" }],
      exceptions: [{
        id: "ex-agent",
        lockId: "lock-unit",
        elementIds: ["unit-locked"],
        reason: "Agent tried to self-approve",
        by: AGENT,
        at: "2026-12-30T00:00:00.000Z",
      }],
    }, [asElementId("test:unit-box@1")]);
    expect(withAgentEx.status).toBe("fail");
    expect(withAgentEx.rejectedExceptions).toHaveLength(1);
    expect(withAgentEx.appliedExceptions).toHaveLength(0);

    const withHumanEx = validateEditLockPolicy(before, after, {
      scopeId: "study",
      locks: [{ id: "lock-unit", selector: { elementIds: ["unit-locked"] }, reason: "Existing unit" }],
      exceptions: [{
        id: "ex-human",
        lockId: "lock-unit",
        elementIds: ["unit-locked"],
        reason: "Approved type capacity update per bulletin 4",
        by: HUMAN,
        at: "2026-12-30T00:00:00.000Z",
      }],
    }, [asElementId("test:unit-box@1")]);
    expect(withHumanEx.status).toBe("pass");
    expect(withHumanEx.appliedExceptions).toEqual([
      expect.objectContaining({
        exceptionId: "ex-human",
        lockId: "lock-unit",
        protectedElementId: "unit-locked",
        triggerElementId: "test:unit-box@1",
        writeKind: "indirect",
        by: HUMAN,
      }),
    ]);
  });
});

describe("checkpoint policy, stable finding identity, exceptions and pass/fail/unknown (#886)", () => {
  test("stableFindingKey is invariant to element order and message wording", () => {
    const k1 = stableFindingKey({ rule: "clearance-intrusion", elementIds: ["b", "a"], subject: "working_space" });
    const k2 = stableFindingKey({ rule: "clearance-intrusion", elementIds: ["a", "b"], subject: "working_space" });
    expect(k1).toBe(k2);
  });

  test("preserves baseline clashes, traces ledger dispositions and blocks pass on unknown evidence", () => {
    const base = baseModel();
    const withDisposition = must(base, {
      type: "record_finding_disposition",
      findingId: "lint_rule:clearance-intrusion:e1|e2",
      sourceVersion: "4",
      action: "accepted_known",
      reason: "Field-verified clearance exception approved on coordination call",
      elementIds: ["e1", "e2"],
    } as Command);

    const baselineFinding = {
      id: "clash-hard:old-a|old-b",
      rule: "clash-hard",
      ruleVersion: "1",
      severity: "error" as const,
      elementIds: ["old-a", "old-b"],
      message: "Pre-existing clash between old-a and old-b",
    };
    const exceptedFinding = {
      id: "clearance-intrusion:e1|e2",
      rule: "clearance-intrusion",
      ruleVersion: "4",
      severity: "error" as const,
      elementIds: ["e1", "e2"],
      message: "e1 enters e2 clearance",
    };

    const parent = {
      scopeId: "parent",
      requiredChecks: ["clash-hard", "clearance-intrusion"],
      requireLinksReadable: true,
    };
    const child = inheritCheckpointPolicy(parent, {
      scopeId: "child",
      requiredChecks: [{ id: "connector-open-end", blockingSeverity: "warning" }],
    });

    // Clean pass with baseline clash + ledger exception both preserved and traceable
    const passReport = evaluateCheckpointPolicy({
      baselineModel: base,
      candidateModel: withDisposition,
      policy: child,
      baselineFindings: [baselineFinding],
      candidateFindings: [baselineFinding, exceptedFinding],
    });
    expect(passReport.verdict).toBe("pass");
    expect(passReport.findings.baseline).toHaveLength(1);
    expect(passReport.findings.baseline[0]?.id).toBe("clash-hard:old-a|old-b");
    expect(passReport.findings.excepted).toHaveLength(1);
    expect(passReport.findings.excepted[0]?.exception?.source).toBe("finding_disposition");
    expect(passReport.findings.excepted[0]?.exception?.reason).toContain("Field-verified clearance exception");

    // Missing link produces explicit unknown (never pass)
    const unknownReport = evaluateCheckpointPolicy({
      baselineModel: base,
      candidateModel: withDisposition,
      policy: child,
      baselineFindings: [baselineFinding],
      candidateFindings: [baselineFinding, exceptedFinding],
      unknowns: [{ kind: "missing_link", subject: "Arch.ifc", elementIds: [], reason: "Linked model Arch.ifc could not be read." }],
    });
    expect(unknownReport.verdict).toBe("unknown");
    expect(unknownReport.unknowns).toHaveLength(1);
    expect(unknownReport.findings.baseline).toHaveLength(1);
    expect(unknownReport.findings.excepted).toHaveLength(1);
  });

  test("root policy may opt out of requireLinksReadable/enforceModelLocks, while a child cannot weaken a parent's true requirement", () => {
    const rootOptOut = inheritCheckpointPolicy(
      { scopeId: "root-opt-out", requireLinksReadable: false, requireCompleteSlice: false, editLocks: { scopeId: "root-opt-out", enforceModelLocks: false } },
      { scopeId: "child-opt-out", requireLinksReadable: false, requireCompleteSlice: false, editLocks: { scopeId: "child-opt-out", enforceModelLocks: false } },
    );
    expect(rootOptOut.requireLinksReadable).toBe(false);
    expect(rootOptOut.requireCompleteSlice).toBe(false);
    expect(rootOptOut.editLocks.enforceModelLocks).toBe(false);

    const parentStrict = inheritCheckpointPolicy(
      { scopeId: "parent-strict", requireLinksReadable: true, requireCompleteSlice: true, editLocks: { scopeId: "parent-strict", enforceModelLocks: true } },
      { scopeId: "child-weaken-attempt", requireLinksReadable: false, requireCompleteSlice: false, editLocks: { scopeId: "child-weaken-attempt", enforceModelLocks: false } },
    );
    expect(parentStrict.requireLinksReadable).toBe(true);
    expect(parentStrict.requireCompleteSlice).toBe(true);
    expect(parentStrict.editLocks.enforceModelLocks).toBe(true);
  });

  test("no-op part_type edit with identical definition does not trigger false indirect lock refusal", () => {
    const locked = must(baseModel(), { type: "set_element_locks", ids: ["unit-locked"], locked: true } as Command);
    const noop = exec(locked, { type: "set_parameters", id: "test:unit-box@1", scope: "type", values: { rated_flow: 400 } });
    expect(noop.ok).toBe(true);
  });
});
