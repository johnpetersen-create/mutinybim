/**
 * @jest-environment node
 *
 * Issue #2387 — Per-stage severity floors (`author`, `review`, `issue`),
 * firm floor enforcement, and `requireAvailable: true` across bim-lint
 * (`effectiveLintConfig`, `planRuleSettings`, `ruleSettingsEntryProblem`,
 * `LintEngine`, and `constructabilityReview`).
 */
import {
  DEFAULT_SETTINGS,
  LINT_SETTINGS_FIRM_ID,
  LINT_SETTINGS_PROJECT_ID,
  planCommit,
  type Changeset,
  type Command,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  ALL_RULES,
  DEFAULT_LINT_CONFIG,
  LintEngine,
  RULE_UNAVAILABLE_SUBJECT,
  constructabilityReview,
  effectiveLintConfig,
  inspectLintRules,
  planRuleSettings,
  readLintConfig,
  ruleSettingSources,
  ruleSettingsEntryProblem,
  type LintConfig,
  type LintStage,
  type RuleDef,
} from "../src";

const FT = 304.8;
const INFO_RULE_ID = "custom.stage-info";
const WARN_RULE_ID = "custom.stage-warn";
const ERR_RULE_ID = "custom.stage-error";
const UNAVAIL_RULE_ID = "custom.stage-needs-ceilings";

const infoRule: RuleDef = {
  id: INFO_RULE_ID,
  version: 1,
  pack: "custom_addon",
  severity: "info",
  title: "Informational level check",
  scope: "element",
  kinds: ["level"],
  run: (ctx, el) => {
    if (el.kind !== "level" || el.elevationMm <= 0) return;
    ctx.emit({
      rule: INFO_RULE_ID,
      severity: "info",
      elementIds: [el.id],
      at: { level: el.name, x_ft: 0, y_ft: 0, z_ft: 0 },
      message: `${el.name} noted`,
    });
  },
};

const warnRule: RuleDef = {
  id: WARN_RULE_ID,
  version: 1,
  pack: "custom_addon",
  severity: "warning",
  title: "Warning level check",
  scope: "element",
  kinds: ["level"],
  run: (ctx, el) => {
    if (el.kind !== "level" || el.elevationMm <= 0) return;
    ctx.emit({
      rule: WARN_RULE_ID,
      severity: "warning",
      elementIds: [el.id],
      at: { level: el.name, x_ft: 0, y_ft: 0, z_ft: 0 },
      message: `${el.name} warning`,
    });
  },
};

const errRule: RuleDef = {
  id: ERR_RULE_ID,
  version: 1,
  pack: "custom_addon",
  severity: "error",
  title: "Error level check",
  scope: "element",
  kinds: ["level"],
  run: (ctx, el) => {
    if (el.kind !== "level" || el.elevationMm <= 0) return;
    ctx.emit({
      rule: ERR_RULE_ID,
      severity: "error",
      elementIds: [el.id],
      at: { level: el.name, x_ft: 0, y_ft: 0, z_ft: 0 },
      message: `${el.name} error`,
    });
  },
};

const unavailableRule: RuleDef = {
  id: UNAVAIL_RULE_ID,
  version: 1,
  pack: "custom_addon",
  severity: "warning",
  title: "Requires native ceilings to check",
  scope: "element",
  kinds: ["level"],
  available: (ctx) => (ctx.hasNativeCeilings ? null : "The model has no ceilings to check against"),
  run: (ctx, el) => {
    if (el.kind !== "level" || el.elevationMm <= 0) return;
    ctx.emit({
      rule: UNAVAIL_RULE_ID,
      severity: "warning",
      elementIds: [el.id],
      at: { level: el.name, x_ft: 0, y_ft: 0, z_ft: 0 },
      message: `${el.name} checked with ceilings`,
    });
  },
};

const RULES = [...ALL_RULES, infoRule, warnRule, errRule, unavailableRule];

class TestModel {
  head: ModelState = {
    modelId: "lint-stage-2387",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  private readonly log: Changeset[] = [];
  private seq = 0;

  constructor() {
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    this.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 12 * FT });
  }

  ok(command: Command): Changeset {
    this.seq += 1;
    const res = planCommit(this.head, this.log, {
      idempotencyKey: `lint-stage-${this.seq}`,
      baseRevision: this.head.revision,
      actor: { id: "user:manager", name: "Manager", kind: "human" },
      command,
    });
    if (!res.ok) throw new Error(`Expected ${command.type} to commit: ${res.error.message}`);
    this.head = res.model;
    this.log.push(res.changeset);
    return res.changeset;
  }

  configure(layer: "Firm" | "Project", rules: Record<string, unknown>, replace?: boolean) {
    const plan = planRuleSettings(this.head, RULES, { layer, rules: rules as never, ...(replace ? { replace } : {}) });
    if (!plan.ok) return plan;
    if (plan.entry) this.ok({ type: "save_catalog_entry", entry: plan.entry } as Command);
    return plan;
  }
}

function runCustom(model: ModelState, stage?: LintStage, config: LintConfig = DEFAULT_LINT_CONFIG, level?: string) {
  const engine = new LintEngine(RULES);
  engine.build(model, []);
  return engine
    .check({ config, ...(stage ? { stage } : {}), ...(level ? { level } : {}) })
    .filter((f) => [INFO_RULE_ID, WARN_RULE_ID, ERR_RULE_ID, UNAVAIL_RULE_ID].includes(f.rule));
}

describe("per-stage severity floors (floor-only semantics) (#2387)", () => {
  it("omitting stage leaves behavior identical to today", () => {
    const m = new TestModel();
    expect(
      m.configure("Firm", {
        [INFO_RULE_ID]: { stages: { author: "info", review: "warning", issue: "error" } },
        [WARN_RULE_ID]: { stages: { review: "warning", issue: "error" } },
        [ERR_RULE_ID]: { stages: { author: "info", review: "warning" } },
      }),
    ).toMatchObject({ ok: true });

    // No stage -> exact natural severities, no severityFrom/setBy.
    const findings = runCustom(m.head);
    expect(findings.find((f) => f.rule === INFO_RULE_ID)).toMatchObject({ severity: "info" });
    expect(findings.find((f) => f.rule === INFO_RULE_ID)).not.toHaveProperty("severityFrom");
    expect(findings.find((f) => f.rule === WARN_RULE_ID)).toMatchObject({ severity: "warning" });
    expect(findings.find((f) => f.rule === ERR_RULE_ID)).toMatchObject({ severity: "error" });
  });

  it("stage floors raise severity only and never lower natural or configured severity", () => {
    const m = new TestModel();
    m.configure("Firm", {
      [INFO_RULE_ID]: { stages: { author: "info", review: "warning", issue: "error" } },
      [WARN_RULE_ID]: { stages: { author: "info", review: "warning", issue: "error" } },
      [ERR_RULE_ID]: { stages: { author: "info", review: "warning" } },
    });

    // At author stage (floor: "info"): info stays info, warning stays warning (NOT lowered), error stays error (NOT lowered).
    const author = runCustom(m.head, "author");
    expect(author.find((f) => f.rule === INFO_RULE_ID)?.severity).toBe("info");
    expect(author.find((f) => f.rule === WARN_RULE_ID)?.severity).toBe("warning");
    expect(author.find((f) => f.rule === ERR_RULE_ID)?.severity).toBe("error");
    expect(author.find((f) => f.rule === ERR_RULE_ID)).not.toHaveProperty("severityFrom");

    // At review stage (floor: "warning"): info -> warning (with severityFrom + setBy), warning stays warning, error stays error (NOT lowered).
    const review = runCustom(m.head, "review");
    expect(review.find((f) => f.rule === INFO_RULE_ID)).toMatchObject({
      severity: "warning",
      severityFrom: "info",
      setBy: ["firm"],
    });
    expect(review.find((f) => f.rule === WARN_RULE_ID)?.severity).toBe("warning");
    expect(review.find((f) => f.rule === ERR_RULE_ID)?.severity).toBe("error");

    // At issue stage (floor: "error"): info -> error, warning -> error, error stays error.
    const issue = runCustom(m.head, "issue");
    expect(issue.find((f) => f.rule === INFO_RULE_ID)).toMatchObject({
      severity: "error",
      severityFrom: "info",
      setBy: ["firm"],
    });
    expect(issue.find((f) => f.rule === WARN_RULE_ID)).toMatchObject({
      severity: "error",
      severityFrom: "warning",
      setBy: ["firm"],
    });
    expect(issue.find((f) => f.rule === ERR_RULE_ID)?.severity).toBe("error");

    // A configured base severity of "error" is NEVER lowered by an "info" stage floor.
    const m2 = new TestModel();
    m2.configure("Firm", {
      [INFO_RULE_ID]: { severity: "error", stages: { author: "info" } },
    });
    expect(runCustom(m2.head, "author").find((f) => f.rule === INFO_RULE_ID)).toMatchObject({
      severity: "error",
      severityFrom: "info",
      setBy: ["firm"],
    });
  });

  it("project can raise a firm stage floor or add an unset stage, and is refused when lowering", () => {
    const m = new TestModel();
    m.configure("Firm", {
      [INFO_RULE_ID]: { stages: { review: "warning", issue: "error" } },
      [UNAVAIL_RULE_ID]: { requireAvailable: true },
    });

    // Refused: lowering review below firm warning.
    expect(m.configure("Project", { [INFO_RULE_ID]: { stages: { review: "info" } } })).toEqual({
      ok: false,
      problem: expect.stringMatching(/cannot lower.*"review".*"info".*firm.*"warning"/i),
    });

    // Refused: disabling a firm-staged rule.
    expect(m.configure("Project", { [INFO_RULE_ID]: { enabled: false } })).toEqual({
      ok: false,
      problem: expect.stringMatching(/cannot disable.*firm stage floor/i),
    });

    // Refused: clearing requireAvailable below firm true.
    expect(m.configure("Project", { [UNAVAIL_RULE_ID]: { requireAvailable: false } })).toEqual({
      ok: false,
      problem: expect.stringMatching(/cannot set requireAvailable to false/i),
    });

    // Refused via ruleSettingsEntryProblem too (full catalog write validation).
    expect(
      ruleSettingsEntryProblem(m.head, RULES, {
        type: "lint_settings",
        name: "Project",
        rules: { [INFO_RULE_ID]: { stages: { issue: "warning" } } },
      }),
    ).toMatch(/cannot lower.*"issue".*"warning".*firm.*"error"/i);

    // Allowed: project raises review to error and adds author: warning.
    expect(
      m.configure("Project", {
        [INFO_RULE_ID]: { stages: { author: "warning", review: "error" } },
      }),
    ).toMatchObject({ ok: true, changed: [INFO_RULE_ID] });

    // Effective check: author -> warning (project), review -> error (project raised firm), issue -> error (inherited from firm).
    expect(runCustom(m.head, "author").find((f) => f.rule === INFO_RULE_ID)).toMatchObject({
      severity: "warning",
      severityFrom: "info",
      setBy: ["project"],
    });
    expect(runCustom(m.head, "review").find((f) => f.rule === INFO_RULE_ID)).toMatchObject({
      severity: "error",
      severityFrom: "info",
      setBy: ["firm", "project"],
    });
    expect(runCustom(m.head, "issue").find((f) => f.rule === INFO_RULE_ID)).toMatchObject({
      severity: "error",
      severityFrom: "info",
      setBy: ["firm"],
    });

    // Allowed: project clears its review override with null (restoring firm's review: warning).
    expect(m.configure("Project", { [INFO_RULE_ID]: { stages: { review: null } } })).toMatchObject({ ok: true });
    expect(runCustom(m.head, "review").find((f) => f.rule === INFO_RULE_ID)?.severity).toBe("warning");
  });

  it("defense in depth: if firm raises a floor after project already saved a looser floor, runtime never weakens the firm floor", () => {
    const m = new TestModel();
    // Project sets review: info before firm sets any floor.
    expect(m.configure("Project", { [INFO_RULE_ID]: { stages: { review: "info" } } })).toMatchObject({ ok: true });
    // Later firm sets review: error.
    expect(m.configure("Firm", { [INFO_RULE_ID]: { stages: { review: "error" } } })).toMatchObject({ ok: true });
    expect(m.head.elements[LINT_SETTINGS_FIRM_ID]).toBeDefined();
    expect(m.head.elements[LINT_SETTINGS_PROJECT_ID]).toBeDefined();
    // Runtime effective floor is error (never weakened by earlier project record).
    expect(runCustom(m.head, "review").find((f) => f.rule === INFO_RULE_ID)?.severity).toBe("error");
  });

  it("surfaces effective stages and requireAvailable in inspectLintRules", () => {
    const m = new TestModel();
    m.configure("Firm", {
      [INFO_RULE_ID]: { stages: { review: "warning", issue: "error" }, requireAvailable: true },
    });
    const configNoStage = effectiveLintConfig(m.head, DEFAULT_LINT_CONFIG);
    const entryNoStage = inspectLintRules(RULES, configNoStage, undefined, ruleSettingSources(m.head, DEFAULT_LINT_CONFIG)).find(
      (e) => e.id === INFO_RULE_ID,
    );
    expect(entryNoStage).toMatchObject({
      severity: "info",
      defaultSeverity: "info",
      stages: { review: "warning", issue: "error" },
      requireAvailable: true,
      setBy: ["firm"],
    });

    const configIssue = effectiveLintConfig(m.head, DEFAULT_LINT_CONFIG, "issue");
    const entryIssue = inspectLintRules(RULES, configIssue).find((e) => e.id === INFO_RULE_ID);
    expect(entryIssue).toMatchObject({
      severity: "error",
      defaultSeverity: "info",
      stages: { review: "warning", issue: "error" },
      requireAvailable: true,
    });
  });

  it("requireAvailable: true emits an error finding with the unavailable reason instead of silently passing", () => {
    const m = new TestModel();
    // Without requireAvailable, unavailable rule emits 0 findings.
    expect(runCustom(m.head).filter((f) => f.rule === UNAVAIL_RULE_ID)).toEqual([]);

    // With requireAvailable: true, unavailable rule emits an error finding naming the reason.
    m.configure("Firm", { [UNAVAIL_RULE_ID]: { requireAvailable: true } });
    const findings = runCustom(m.head);
    expect(findings.filter((f) => f.rule === UNAVAIL_RULE_ID)).toEqual([
      expect.objectContaining({
        rule: UNAVAIL_RULE_ID,
        severity: "error",
        subject: RULE_UNAVAILABLE_SUBJECT,
        message: expect.stringContaining("The model has no ceilings to check against"),
      }),
    ]);

    // Still surfaced even when checking a single level (never silently dropped by level filter).
    const onLevel = runCustom(m.head, "issue", DEFAULT_LINT_CONFIG, "Level 1");
    expect(onLevel.filter((f) => f.rule === UNAVAIL_RULE_ID)).toHaveLength(1);
  });

  it("validates stage strictly across readLintConfig, effectiveLintConfig, LintEngine.check, planRuleSettings, and constructabilityReview", () => {
    const m = new TestModel();
    expect(() => readLintConfig({ stage: "permit" })).toThrow(/Lint settings aren't readable/);
    expect(() => effectiveLintConfig(m.head, DEFAULT_LINT_CONFIG, "permit" as LintStage)).toThrow(/stage is "author", "review" or "issue"/);
    expect(() => runCustom(m.head, "permit" as LintStage)).toThrow(/stage is "author", "review" or "issue"/);
    expect(() => constructabilityReview(m.head, { stage: "permit" as LintStage })).toThrow(/stage is "author", "review" or "issue"/);
    expect(m.configure("Firm", { [INFO_RULE_ID]: { stages: { permit: "error" } } })).toEqual({
      ok: false,
      problem: expect.stringContaining('has no stage "permit"'),
    });
    expect(m.configure("Firm", { [INFO_RULE_ID]: { stages: { review: "fatal" } } })).toEqual({
      ok: false,
      problem: expect.stringContaining('stages.review is "error", "warning", "info" or null'),
    });
  });

  it("constructabilityReview applies stage floors and surfaces requireAvailable errors cleanly", () => {
    const m = new TestModel();
    // no-host is in constructability ("unsupported") and unavailable when the model has no ceilings.
    const baseline = constructabilityReview(m.head);
    expect(baseline.findings.filter((f) => f.rule === "no-host")).toEqual([]);

    const plan = planRuleSettings(m.head, ALL_RULES, {
      layer: "Firm",
      rules: { "no-host": { stages: { issue: "error" }, requireAvailable: true } },
    });
    expect(plan.ok).toBe(true);
    if (plan.ok && plan.entry) m.ok({ type: "save_catalog_entry", entry: plan.entry } as Command);

    const review = constructabilityReview(m.head, { stage: "issue", levels: ["Level 1"] });
    const hostFindings = review.findings.filter((f) => f.rule === "no-host");
    expect(hostFindings).toEqual([
      expect.objectContaining({
        rule: "no-host",
        category: "unsupported",
        severity: "error",
        message: expect.stringContaining("Required rule \"no-host\" could not run"),
      }),
    ]);
  });
});
