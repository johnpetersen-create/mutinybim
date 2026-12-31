import {
  asElementId,
  executeCommand,
  fieldProviderRegistry,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type ScheduleDefinitionV2,
} from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  bindModelPolicy,
  createPolicyContext,
  createUnavailablePolicyContext,
  unbindModelPolicy,
  type LookupTable,
  type PolicyContext,
} from "@permitzip/bim-kernel/policy";
import { openScheduleWithFallback, scheduleRowsOf } from "@permitzip/bim-kernel/schedules";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import {
  BEAM_SERVICEABILITY_RULE_ID,
  STRUCTURAL_CODE_OF_RECORD_KEY,
  STRUCTURAL_DEFLECTION_LIMITS_SLOT,
  evaluateBeamServiceability,
} from "@permitzip/bim-pack-structural";
import { defineScript, runScript, sliceModel, structural, checks, documents } from "@permitzip/bim-script";
import { kernelScheduleEvaluator } from "@permitzip/bim-sync";
import { twoBayFrame } from "../../bim-pack-structural/__tests__/two-bay-frame";

installFirstPartyAddOns();

const BEAM_B2 = asElementId("B2");

function deflectionTable(opts: {
  readonly id?: string;
  readonly name?: string;
  readonly liveDenom: number;
  readonly totalDenom?: number;
  readonly deadPlusLiveDenom?: number;
  readonly creepFactor?: number | null;
  readonly codeEdition?: string | null;
  readonly maxAbsIn?: number | null;
}): LookupTable {
  const columns = [
    { key: "member_application", label: "Member Application" },
    { key: "load_case", label: "Load Case" },
    { key: "max_ratio_denominator", label: "Max Ratio (L/n)" },
    ...(opts.maxAbsIn !== undefined ? [{ key: "max_abs_in", label: "Max Abs (in)", unit: "in" }] : []),
    ...(opts.creepFactor !== undefined ? [{ key: "creep_factor", label: "Kcr" }] : []),
    ...(opts.codeEdition !== undefined ? [{ key: "code_edition", label: "Code Edition" }] : []),
  ];
  const makeRow = (loadCase: string, denom: number, creep: number | null = null) => [
    "floor",
    loadCase,
    denom,
    ...(opts.maxAbsIn !== undefined ? [opts.maxAbsIn] : []),
    ...(opts.creepFactor !== undefined ? [creep] : []),
    ...(opts.codeEdition !== undefined ? [opts.codeEdition] : []),
  ];
  const rows: (string | number | null)[][] = [makeRow("live", opts.liveDenom)];
  if (opts.totalDenom !== undefined) rows.push(makeRow("total", opts.totalDenom));
  if (opts.deadPlusLiveDenom !== undefined) rows.push(makeRow("dead_plus_live", opts.deadPlusLiveDenom, opts.creepFactor ?? null));
  return {
    id: opts.id ?? "project:deflection_limits",
    slot: STRUCTURAL_DEFLECTION_LIMITS_SLOT,
    name: opts.name ?? "Synthetic Project Deflection Criteria",
    columns,
    rows,
    citation: { source: "Synthetic Firm Structural Criteria", edition: opts.codeEdition ?? "2024", section: "Table S-1" },
  };
}

function configuredFrame(opts: {
  readonly modelId?: string;
  readonly memberApplication?: string | null;
  readonly includeCodeOfRecord?: boolean;
  readonly elasticModulusKsi?: number;
  readonly creepFactor?: number;
  readonly beamClassId?: string;
} = {}): ModelState {
  const base = twoBayFrame();
  let model: ModelState = { ...base, modelId: opts.modelId ?? "proj-struct-a" };
  const beam = model.elements[BEAM_B2];
  if (beam && beam.kind === "beam") {
    const nextValues: Record<string, unknown> = {
      ...(beam.values ?? {}),
      "struct.elastic_modulus": opts.elasticModulusKsi ?? 29_000,
    };
    if (opts.memberApplication !== null) {
      nextValues["struct.serviceability.member_application"] = opts.memberApplication ?? "floor";
    }
    if (opts.creepFactor !== undefined) {
      nextValues["struct.serviceability.creep_factor"] = opts.creepFactor;
    }
    model = {
      ...model,
      elements: {
        ...model.elements,
        [BEAM_B2]: {
          ...beam,
          ...(opts.beamClassId ? { classId: opts.beamClassId } : {}),
          values: nextValues as typeof beam.values,
        },
      },
    };
  }
  if (opts.includeCodeOfRecord) {
    const cmd: Command = {
      type: "record_determination",
      determinationId: "det-struct-code-2024",
      subject: { kind: "model" },
      key: STRUCTURAL_CODE_OF_RECORD_KEY,
      title: "Structural Code of Record (Synthetic)",
      value: "IBC 2024",
      status: "recorded",
      reasoning: "Synthetic test project code of record",
      decidedBy: "Test Engineer",
      confidence: "high",
      inputs: [
        { key: "instrument", value: "IBC" },
        { key: "edition", value: "2024" },
        { key: "source_reference", value: "Synthetic local adoption" },
      ],
    };
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  }
  return model;
}

const SERVICEABILITY_SCHEDULE: ScheduleDefinitionV2 = {
  name: "BEAM SERVICEABILITY SCHEDULE",
  source: { kind: "classes", classes: ["struct.beam"], includeSubclasses: true },
  columns: [
    { id: "mark", kind: "field", path: "mark", heading: "MARK" },
    { id: "status", kind: "field", path: "serviceability_status", heading: "SERVICEABILITY" },
    { id: "util", kind: "field", path: "serviceability_utilization", heading: "UTILIZATION" },
    { id: "allow", kind: "field", path: "serviceability_allowable_deflection", heading: "ALLOWABLE" },
    { id: "gov", kind: "field", path: "serviceability_governing_criterion", heading: "GOVERNING" },
  ],
  filters: [],
  sort: [{ path: "mark", direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.3, emptyText: "NONE" },
};

function textCell(col: { readonly type: string; readonly values: ArrayLike<unknown> } | undefined, idx: number): string | null {
  return col?.type === "text" ? (col.values[idx] as string | null) : null;
}

describe("Structural serviceability via shared PolicyContext across Inspector, Schedule v2, Lint, and BIMScript", () => {
  afterEach(() => {
    unbindModelPolicy("proj-struct-a");
    unbindModelPolicy("proj-struct-b");
  });

  it("distinguishes unavailable_library, missing_table, and invalid_table across Inspector, Schedule, Lint, and Script (never passing silently)", async () => {
    const model = configuredFrame();
    const beam = model.elements[BEAM_B2];
    if (!beam) throw new Error("missing beam-B2");

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly policy: PolicyContext | undefined;
      readonly expectedState: "unavailable_library" | "missing_table" | "invalid_table";
      readonly expectedText: RegExp;
    }> = [
      {
        label: "absent policy (unavailable_library)",
        policy: undefined,
        expectedState: "unavailable_library",
        expectedText: /library unavailable/i,
      },
      {
        label: "explicit unavailable policy",
        policy: createUnavailablePolicyContext({ scopeKey: "project:a", modelId: model.modelId, reason: "Library offline" }),
        expectedState: "unavailable_library",
        expectedText: /library unavailable/i,
      },
      {
        label: "ready library with absent table (missing_table)",
        policy: createPolicyContext({ scopeKey: "project:a", modelId: model.modelId, availability: "ready" }),
        expectedState: "missing_table",
        expectedText: /missing deflection table/i,
      },
      {
        label: "ready library with invalid table (invalid_table)",
        policy: createPolicyContext({
          scopeKey: "project:a",
          modelId: model.modelId,
          availability: "ready",
          lookupTables: {
            project: [{
              id: "project:bad_defl",
              slot: STRUCTURAL_DEFLECTION_LIMITS_SLOT,
              name: "Corrupt Table",
              columns: [{ key: "member_application", label: "App" }, { key: "load_case", label: "Case" }, { key: "max_ratio_denominator", label: "Ratio" }],
              rows: [["floor", "live", -360]],
              citation: { source: "Synthetic bad table" },
            }],
          },
        }),
        expectedState: "invalid_table",
        expectedText: /invalid deflection table/i,
      },
    ];

    const statusField = fieldProviderRegistry().field("struct.beam_steel", "serviceability_status");
    expect(statusField?.read).toBeDefined();

    for (const c of cases) {
      // 1. Direct / Inspector FieldReadContext
      const direct = evaluateBeamServiceability(model.elements, beam, c.policy, model.settings.connectorToleranceMm);
      expect(direct.status).toBe("unevaluated");
      expect(direct.missingDataState).toBe(c.expectedState);
      const fieldText = statusField?.read?.(beam, { elements: model.elements, connectorToleranceMm: model.settings.connectorToleranceMm, ...(c.policy ? { policy: c.policy } : {}) });
      expect(String(fieldText)).toMatch(c.expectedText);

      // 2. Schedule v2
      const rows = scheduleRowsOf(model, SERVICEABILITY_SCHEDULE, {}, c.policy).rows;
      const b2Index = rows.elementIds.indexOf(BEAM_B2);
      expect(b2Index).toBeGreaterThanOrEqual(0);
      const statusCol = rows.values.get("status");
      expect(statusCol?.type).toBe("text");
      if (statusCol?.type === "text") expect(String(statusCol.values[b2Index])).toMatch(c.expectedText);

      // 3. Lint RuleContext (emits warning, never silent pass)
      const engine = new LintEngine();
      engine.build(model);
      const findings = engine.check({
        config: DEFAULT_LINT_CONFIG,
        onlyRules: [BEAM_SERVICEABILITY_RULE_ID],
        ...(c.policy ? { policy: c.policy } : {}),
      });
      const b2Finding = findings.find((f) => f.elementIds.includes(BEAM_B2));
      expect(b2Finding).toBeDefined();
      expect(b2Finding?.severity).toBe("warning");
      expect(b2Finding?.message).toMatch(c.expectedText);

      // 4. BIMScript pack read
      const script = defineScript({
        kind: "layout",
        reads: { all: true },
        parameters: {},
        run(ctx) {
          ctx.report("svc", structural.serviceability(ctx, { beamId: BEAM_B2 }));
        },
      });
      const slice = sliceModel(model, { all: true }, [], [], {}, { ...(c.policy ? { policy: c.policy } : {}) });
      const res = await runScript(script, { slice, values: {}, scriptHash: "test-missing" });
      expect(res.kind).toBe("edits");
      const data = res.report?.[0]?.value as { tableStatus: string; beams: Array<{ status: string; missingDataState: string }> };
      expect(data.tableStatus).toBe(c.expectedState);
      expect(data.beams[0]?.status).toBe("unevaluated");
      expect(data.beams[0]?.missingDataState).toBe(c.expectedState);
    }
  });

  it("evaluates pass -> fail consistently across Inspector, Schedule v2 live patch, Lint, and BIMScript when policy limits tighten", async () => {
    const model = configuredFrame({ includeCodeOfRecord: true });
    const beam = model.elements[BEAM_B2];
    if (!beam) throw new Error("missing beam-B2");

    // Relaxed synthetic project criterion: L/180 live -> beam passes
    const relaxedPolicy = createPolicyContext({
      scopeKey: "project:proj-struct-a",
      projectId: "proj-struct-a",
      modelId: model.modelId,
      lookupTables: {
        project: [deflectionTable({ liveDenom: 180, totalDenom: 120, codeEdition: "IBC 2024" })],
      },
    });

    // Tightened synthetic project criterion: L/2500 live -> beam fails
    const tightPolicy = createPolicyContext({
      scopeKey: "project:proj-struct-a",
      projectId: "proj-struct-a",
      modelId: model.modelId,
      lookupTables: {
        project: [deflectionTable({ liveDenom: 2500, totalDenom: 2000, codeEdition: "IBC 2024" })],
      },
    });

    // 1. Inspector fields
    const statusField = fieldProviderRegistry().field("struct.beam_steel", "serviceability_status");
    const utilField = fieldProviderRegistry().field("struct.beam_steel", "serviceability_utilization");
    expect(statusField?.read?.(beam, { elements: model.elements, connectorToleranceMm: model.settings.connectorToleranceMm, policy: relaxedPolicy })).toBe("Pass");
    const relaxedUtil = utilField?.read?.(beam, { elements: model.elements, connectorToleranceMm: model.settings.connectorToleranceMm, policy: relaxedPolicy });
    expect(typeof relaxedUtil).toBe("number");
    expect(relaxedUtil as number).toBeLessThanOrEqual(1);

    expect(statusField?.read?.(beam, { elements: model.elements, connectorToleranceMm: model.settings.connectorToleranceMm, policy: tightPolicy })).toBe("Fail");
    const tightUtil = utilField?.read?.(beam, { elements: model.elements, connectorToleranceMm: model.settings.connectorToleranceMm, policy: tightPolicy });
    expect(typeof tightUtil).toBe("number");
    expect(tightUtil as number).toBeGreaterThan(1);

    // 2. Schedule v2 live incremental invalidation (both direct openScheduleWithFallback and kernelScheduleEvaluator)
    const session = openScheduleWithFallback(model, SERVICEABILITY_SCHEDULE, { viewId: "sched-svc", revision: model.revision, policy: relaxedPolicy });
    const rowIdx = session.rows().elementIds.indexOf(BEAM_B2);
    expect(session.rows().values.get("status")?.type).toBe("text");
    expect(textCell(session.rows().values.get("status"), rowIdx)).toBe("Pass");

    const patch = session.apply({ model, revision: model.revision, changedIds: [], policy: tightPolicy });
    expect(patch.upserts.some((u) => u.elementId === BEAM_B2 && u.values.status === "Fail")).toBe(true);
    expect(textCell(session.rows().values.get("status"), rowIdx)).toBe("Fail");

    // Verify Sync kernelScheduleEvaluator live refresh via bindModelPolicy
    bindModelPolicy(model.modelId, relaxedPolicy);
    const evaluator = kernelScheduleEvaluator();
    const opened = evaluator.open(model, { definition: SERVICEABILITY_SCHEDULE as unknown as Record<string, unknown> });
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      const idx = opened.instance.rows().elementIds.indexOf(BEAM_B2);
      expect(textCell(opened.instance.rows().values.get("status"), idx)).toBe("Pass");
      bindModelPolicy(model.modelId, tightPolicy);
      const res = opened.instance.apply(model, []);
      expect(res.kind).toBe("patch");
      expect(textCell(opened.instance.rows().values.get("status"), idx)).toBe("Fail");
    }

    // 3. Lint RuleContext (0 findings on pass, error finding on fail)
    const engine = new LintEngine();
    engine.build(model);
    const passFindings = engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [BEAM_SERVICEABILITY_RULE_ID], policy: relaxedPolicy });
    expect(passFindings.filter((f) => f.elementIds.includes(BEAM_B2))).toHaveLength(0);

    const failFindings = engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [BEAM_SERVICEABILITY_RULE_ID], policy: tightPolicy });
    const b2Err = failFindings.find((f) => f.elementIds.includes(BEAM_B2));
    expect(b2Err?.severity).toBe("error");
    expect(b2Err?.message).toMatch(/exceeds/i);

    // 4. BIMScript: structural.serviceability + documents.scheduleRows + checks.clashReport all agree!
    const withSchedCmd: Command = {
      type: "create_view",
      viewId: "view-svc-sched",
      name: "Serviceability Schedule",
      viewType: "schedule",
      props: { discipline: "structure", scheduleV2: SERVICEABILITY_SCHEDULE },
    };
    const withSched = executeCommand(model, withSchedCmd);
    if (!withSched.ok) throw new Error(withSched.error.message);

    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const svc = structural.serviceability(ctx, { beamId: BEAM_B2 });
        const sched = documents.scheduleRows(ctx, "view-svc-sched");
        const report = checks.clashReport(ctx, { onlyRules: [BEAM_SERVICEABILITY_RULE_ID] });
        if (!report.findings) throw new Error("Expected detailed serviceability findings");
        ctx.report("all", {
          svcStatus: svc.beams[0]?.status,
          schedStatus: sched.rows.find((r) => r.element === BEAM_B2)?.cells.status,
          lintCount: report.findings.filter((f) => f.elementIds.includes(BEAM_B2)).length,
        });
      },
    });

    const runRelaxed = await runScript(script, { slice: sliceModel(withSched.model, { all: true }, [], [], {}, { policy: relaxedPolicy }), values: {}, scriptHash: "test-relaxed" });
    expect(runRelaxed.report?.[0]?.value).toEqual({ svcStatus: "pass", schedStatus: "Pass", lintCount: 0 });

    const runTight = await runScript(script, { slice: sliceModel(withSched.model, { all: true }, [], [], {}, { policy: tightPolicy }), values: {}, scriptHash: "test-tight" });
    expect(runTight.report?.[0]?.value).toEqual({ svcStatus: "fail", schedStatus: "Fail", lintCount: 1 });
  });

  it("enforces project isolation so Project A policy never leaks into Project B in Lint, Schedule, or Script", async () => {
    const modelB = configuredFrame({ modelId: "proj-struct-b" });
    const policyA = createPolicyContext({
      scopeKey: "project:proj-struct-a",
      projectId: "proj-struct-a",
      modelId: "proj-struct-a",
      lookupTables: { project: [deflectionTable({ liveDenom: 180 })] },
    });

    bindModelPolicy("proj-struct-a", policyA);

    // Passing Project A's policy to Model B in Schedule yields unavailable_library
    const rowsB = scheduleRowsOf(modelB, SERVICEABILITY_SCHEDULE, {}, policyA).rows;
    const b2Idx = rowsB.elementIds.indexOf(BEAM_B2);
    expect(textCell(rowsB.values.get("status"), b2Idx)).toMatch(/library unavailable/i);

    // Passing Project A's policy to Model B in Lint yields unavailable warning (never passes with A's table)
    const engine = new LintEngine();
    engine.build(modelB);
    const findings = engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [BEAM_SERVICEABILITY_RULE_ID], policy: policyA });
    const b2Find = findings.find((f) => f.elementIds.includes(BEAM_B2));
    expect(b2Find?.severity).toBe("warning");
    expect(b2Find?.message).toMatch(/library unavailable/i);

    // Passing Project A's policy to Model B in Script slice yields unavailable_library
    const script = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        ctx.report("svc", structural.serviceability(ctx, { beamId: BEAM_B2 }));
      },
    });
    const res = await runScript(script, { slice: sliceModel(modelB, { all: true }, [], [], {}, { policy: policyA }), values: {}, scriptHash: "test-iso" });
    const data = res.report?.[0]?.value as { tableStatus: string; policyAvailability: string };
    expect(data.policyAvailability).toBe("unavailable");
    expect(data.tableStatus).toBe("unavailable_library");
  });

  it("handles creep-aware dead_plus_live deflection (zero-creep permitted for steel, explicit Kcr required otherwise)", () => {
    const steelModel = configuredFrame();
    const woodModel = configuredFrame({ beamClassId: "struct.beam_wood" });
    const woodWithKcr = configuredFrame({ beamClassId: "struct.beam_wood", creepFactor: 1.5 });

    const creepPolicy = createPolicyContext({
      scopeKey: "project:creep",
      lookupTables: {
        project: [deflectionTable({ liveDenom: 180, deadPlusLiveDenom: 200 })],
      },
    });

    const steelBeam = steelModel.elements[BEAM_B2]!;
    const steelEval = evaluateBeamServiceability(steelModel.elements, steelBeam, creepPolicy, steelModel.settings.connectorToleranceMm);
    expect(steelEval.status).toBe("pass");
    expect(steelEval.checks.find((c) => c.loadCase === "dead_plus_live")?.creepFactorUsed).toBe(0);

    const woodBeam = woodModel.elements[BEAM_B2]!;
    const woodEvalMissing = evaluateBeamServiceability(woodModel.elements, woodBeam, creepPolicy, woodModel.settings.connectorToleranceMm);
    expect(woodEvalMissing.status).toBe("unevaluated");
    expect(woodEvalMissing.missingDataState).toBe("missing_creep_factor");

    const woodBeamKcr = woodWithKcr.elements[BEAM_B2]!;
    const woodEvalOk = evaluateBeamServiceability(woodWithKcr.elements, woodBeamKcr, creepPolicy, woodWithKcr.settings.connectorToleranceMm);
    expect(woodEvalOk.status).not.toBe("unevaluated");
    expect(woodEvalOk.checks.find((c) => c.loadCase === "dead_plus_live")?.creepFactorUsed).toBe(1.5);
  });
});
