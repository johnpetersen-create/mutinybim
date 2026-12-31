/**
 * @jest-environment node
 *
 * Per-rule settings kept with the model (#1128, item 10): the settings schema
 * carries `rule_overrides`; the model's "Firm" and "Project" `lint_settings`
 * records merge under a session's own; a rule's declared parameters reach it;
 * and the stored settings behave like any other model record (reload, branch
 * merge, undo).
 */
import {
  DEFAULT_SETTINGS,
  LINT_SETTINGS_FIRM_ID,
  LINT_SETTINGS_PROJECT_ID,
  commandSchema,
  planCommit,
  threeWayMerge,
  type BimElement,
  type Changeset,
  type Command,
  type ElementId,
  type LintSettingsEntry,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  ALL_RULES,
  DEFAULT_LINT_CONFIG,
  LintEngine,
  effectiveLintConfig,
  evaluateRuleParamBasis,
  inspectLintRules,
  lintConfigSchema,
  planRuleSettings,
  readLintConfig,
  ruleOverrideProblems,
  ruleSettingSources,
  ruleSettingsEntryProblem,
  rulesFor,
  rulesTurnedOff,
  storedRuleOverrides,
  type LintConfig,
  type RuleDef,
} from "../src";

const FT = 304.8;
const RULE = "custom.level-height";

/** A stand-in for any add-on's rule: one declared number, read from `ctx.params`. */
const heightRule: RuleDef = {
  id: RULE,
  version: 2,
  pack: "custom_addon",
  severity: "warning",
  title: "Level above the height the project allows",
  scope: "element",
  kinds: ["level"],
  params: {
    maxElevationFt: { type: "number", default: 100, unit: "ft", min: 0, max: 1000, description: "Levels above this elevation are reported." },
    note: { type: "string", default: "", description: "Words added to the message." },
  },
  run: (ctx, el) => {
    if (el.kind !== "level") return;
    const max = ctx.params.maxElevationFt;
    if (typeof max !== "number" || el.elevationMm / FT <= max) return;
    ctx.emit({ rule: RULE, severity: "warning", elementIds: [el.id], at: { level: el.name, x_ft: 0, y_ft: 0, z_ft: 0 }, message: `${el.name} is above ${max} ft${ctx.params.note ? ` (${String(ctx.params.note)})` : ""}` });
  },
};

const RULES = [...ALL_RULES, heightRule];

/** The model server's own commit path, with the log an undo needs. */
class Model {
  head: ModelState = { modelId: "sample-warehouse", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  private readonly log: Changeset[] = [];
  private seq = 0;

  constructor() {
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    this.ok({ type: "create_level", levelId: "lvl-roof", name: "ROOF", elevationMm: 24.5 * FT });
  }

  ok(command: Command): Changeset {
    const r = this.try(command);
    if (typeof r === "string") throw new Error(`expected ${command.type} to commit: ${r}`);
    return r;
  }

  try(command: Command): Changeset | string {
    this.seq += 1;
    const d = planCommit(this.head, this.log, { idempotencyKey: `rule-settings-${this.seq}-key`, baseRevision: this.head.revision, actor: { id: "user:reviewer", name: "Reviewer", kind: "human" }, command });
    if (!d.ok) return d.error.message;
    this.head = d.model;
    this.log.push(d.changeset);
    return d.changeset;
  }

  settings(name: "Firm" | "Project", rules: Record<string, unknown>): Changeset {
    return this.ok({ type: "save_catalog_entry", entry: { type: "lint_settings", name, rules } } as Command);
  }
}

function heights(model: ModelState, config: LintConfig = DEFAULT_LINT_CONFIG) {
  const engine = new LintEngine(RULES);
  engine.build(model, []);
  return engine.check({ config }).filter((f) => f.rule === RULE);
}

describe("the settings schema carries per-rule overrides (#1128)", () => {
  it("reads rule_overrides and keeps them, where it used to refuse the key", () => {
    const config = readLintConfig({ rule_overrides: { "clash-soft": { severity: "error" }, [RULE]: { enabled: false, params: { maxElevationFt: 20 } } } });
    expect(config.rule_overrides).toEqual({ "clash-soft": { severity: "error" }, [RULE]: { enabled: false, params: { maxElevationFt: 20 } } });
    // Settings saved before overrides existed read exactly as before.
    expect(readLintConfig({})).toEqual(DEFAULT_LINT_CONFIG);
    expect(DEFAULT_LINT_CONFIG.rule_overrides).toBeUndefined();
  });

  it("still refuses what it can't read, in words", () => {
    expect(() => readLintConfig({ rule_overrides: { "clash-soft": { severity: "fatal" } } })).toThrow(/Lint settings aren't readable \(rule_overrides\.clash-soft\.severity/);
    expect(() => readLintConfig({ rule_overrides: { "clash-soft": { sevrity: "error" } } })).toThrow(/rule_overrides\.clash-soft/);
    expect(lintConfigSchema.safeParse({ rule_overrides: { x: { params: { a: { nested: 1 } } } } }).success).toBe(false);
  });

  it("applies a session's override in a check: off, severity and a parameter", () => {
    const m = new Model();
    expect(heights(m.head)).toEqual([]);
    const lowered = readLintConfig({ rule_overrides: { [RULE]: { severity: "error", params: { maxElevationFt: 20 } } } });
    expect(heights(m.head, lowered)).toEqual([expect.objectContaining({ rule: RULE, severity: "error", elementIds: ["lvl-roof"], message: "ROOF is above 20 ft" })]);
    expect(heights(m.head, readLintConfig({ rule_overrides: { [RULE]: { enabled: false, params: { maxElevationFt: 20 } } } }))).toEqual([]);
  });
});

describe("a rule's declared parameters (#1128)", () => {
  it("reach the rule: the default when nothing is set, the stored value when one is", () => {
    const m = new Model();
    // Control: the default of 100 ft clears a 24.5 ft roof.
    expect(heights(m.head)).toEqual([]);
    m.settings("Project", { [RULE]: { params: { maxElevationFt: 20, note: "zoning" } } });
    expect(heights(m.head)).toEqual([expect.objectContaining({ elementIds: ["lvl-roof"], message: "ROOF is above 20 ft (zoning)", severity: "warning" })]);
  });

  it("skip a stored value of the wrong type or out of range, so the default applies and the other values still do", () => {
    const m = new Model();
    m.settings("Project", { [RULE]: { params: { maxElevationFt: -5, note: "kept" } } });
    expect(heights(m.head)).toEqual([]);
    m.settings("Project", { [RULE]: { params: { maxElevationFt: "twenty" } } });
    expect(heights(m.head)).toEqual([]);
  });

  it("are listed with their type, default, unit and the value in force", () => {
    const m = new Model();
    m.settings("Firm", { [RULE]: { params: { maxElevationFt: 60 } } });
    m.settings("Project", { [RULE]: { severity: "error" } });
    const config = effectiveLintConfig(m.head, DEFAULT_LINT_CONFIG);
    const entry = inspectLintRules(RULES, config, new Set(ALL_RULES.map((r) => r.id)), ruleSettingSources(m.head, DEFAULT_LINT_CONFIG)).find((e) => e.id === RULE);
    expect(entry).toMatchObject({
      id: RULE,
      version: 2,
      pack: "custom_addon",
      source: "addon",
      defaultSeverity: "warning",
      severity: "error",
      enabled: true,
      hasOverride: true,
      setBy: ["firm", "project"],
      params: { maxElevationFt: 60, note: "" },
    });
    expect(entry?.parameters).toEqual([
      { name: "maxElevationFt", type: "number", default: 100, unit: "ft", min: 0, max: 1000, description: "Levels above this elevation are reported.", value: 60, overridden: true },
      { name: "note", type: "string", default: "", description: "Words added to the message.", value: "", overridden: false },
    ]);
    // A built-in rule declares its own: the drift check's tolerances.
    const drift = inspectLintRules(ALL_RULES, DEFAULT_LINT_CONFIG).find((e) => e.id === "equipment-requirements-drift");
    expect(drift?.parameters.map((p) => [p.name, p.default])).toEqual([["numericRelativeTolerance", 1e-4], ["numericAbsoluteTolerance", 1e-6], ["loadParameterKeys", []]]);
  });

  it("are checked by a strict writer: an unknown name, a wrong type and a value out of range are each said in words", () => {
    expect(ruleOverrideProblems(heightRule, { params: { maxElevationFt: 20 } })).toEqual([]);
    expect(ruleOverrideProblems(heightRule, { params: { maxHeight: 20 } })).toEqual([`${RULE} has no parameter "maxHeight" (it takes maxElevationFt, note)`]);
    expect(ruleOverrideProblems(heightRule, { params: { maxElevationFt: "20" } })).toEqual([`${RULE}: maxElevationFt is a number in ft`]);
    expect(ruleOverrideProblems(heightRule, { params: { maxElevationFt: 5000 } })).toEqual([`${RULE}: maxElevationFt can't be more than 1000 ft; 5000 was given`]);
    const bare: RuleDef = { ...heightRule, id: "custom.bare", params: undefined };
    expect(ruleOverrideProblems(bare, { params: { anything: 1 } })).toEqual(['custom.bare has no parameter "anything" (it takes none)']);
  });
});

describe("firm, then project, then session (#1128)", () => {
  it("merges rule by rule and part by part, the later layer winning", () => {
    const m = new Model();
    m.settings("Firm", { [RULE]: { severity: "error", params: { maxElevationFt: 20, note: "firm" } } });
    expect(heights(m.head)).toEqual([expect.objectContaining({ severity: "error", message: "ROOF is above 20 ft (firm)" })]);

    // The project changes the severity and one parameter; the firm's other parameter stays.
    m.settings("Project", { [RULE]: { severity: "info", params: { maxElevationFt: 24 } } });
    expect(heights(m.head)).toEqual([expect.objectContaining({ severity: "info", message: "ROOF is above 24 ft (firm)" })]);
    expect(storedRuleOverrides(m.head)).toEqual({
      firm: { [RULE]: { severity: "error", params: { maxElevationFt: 20, note: "firm" } } },
      project: { [RULE]: { severity: "info", params: { maxElevationFt: 24 } } },
    });

    // A session's own setting wins over both, for that session only.
    const session = readLintConfig({ rule_overrides: { [RULE]: { severity: "warning", params: { maxElevationFt: 30 } } } });
    expect(heights(m.head, session)).toEqual([]);
    expect(heights(m.head, readLintConfig({ rule_overrides: { [RULE]: { severity: "warning", params: { maxElevationFt: 10 } } } }))).toEqual([
      expect.objectContaining({ severity: "warning", message: "ROOF is above 10 ft (firm)" }),
    ]);
    expect(heights(m.head)).toEqual([expect.objectContaining({ severity: "info" })]);
  });

  it("a project turns a rule off for everyone, back on over the firm, and a session can still skip it", () => {
    const m = new Model();
    m.settings("Firm", { [RULE]: { enabled: false, params: { maxElevationFt: 20 } } });
    expect(heights(m.head)).toEqual([]);
    m.settings("Project", { [RULE]: { enabled: true } });
    expect(heights(m.head)).toHaveLength(1);
    expect(heights(m.head, { ...DEFAULT_LINT_CONFIG, disabled_rules: [RULE] })).toEqual([]);
  });

  it("a stored 'on' never adds a rule to a ruleset that leaves it out; only a session's own does", () => {
    const m = new Model();
    m.settings("Project", { [RULE]: { enabled: true, params: { maxElevationFt: 20 } } });
    const documents: LintConfig = { ...DEFAULT_LINT_CONFIG, ruleset: "documents" };
    expect(rulesFor(RULES, effectiveLintConfig(m.head, documents)).some((r) => r.id === RULE)).toBe(false);
    expect(heights(m.head, documents)).toEqual([]);
    expect(heights(m.head, { ...documents, rule_overrides: { [RULE]: { enabled: true } } })).toHaveLength(1);
  });

  it("every caller sees the same rules: availability lists what the stored settings leave on", () => {
    const m = new Model();
    const engine = new LintEngine(RULES);
    engine.build(m.head, []);
    expect(engine.availability(DEFAULT_LINT_CONFIG).some((r) => r.rule === RULE)).toBe(true);
    m.settings("Project", { [RULE]: { enabled: false } });
    engine.build(m.head, []);
    expect(engine.availability(DEFAULT_LINT_CONFIG).some((r) => r.rule === RULE)).toBe(false);
  });

  it("a model with no settings checks with the caller's settings untouched", () => {
    const m = new Model();
    expect(effectiveLintConfig(m.head, DEFAULT_LINT_CONFIG)).toBe(DEFAULT_LINT_CONFIG);
    m.settings("Project", { [RULE]: { severity: "error" } });
    const merged = effectiveLintConfig(m.head, DEFAULT_LINT_CONFIG);
    expect(merged).not.toBe(DEFAULT_LINT_CONFIG);
    // The same model and settings give the same object back, so a per-settings cache in a rule holds.
    expect(effectiveLintConfig(m.head, DEFAULT_LINT_CONFIG)).toBe(merged);
    expect(DEFAULT_LINT_CONFIG.rule_overrides).toBeUndefined();
  });
});

describe("stored settings are model records (#1128)", () => {
  const LOW = { [RULE]: { severity: "error", params: { maxElevationFt: 20 } } };

  it("are two records found by id, and the writer refuses what it can't read", () => {
    const m = new Model();
    m.settings("Firm", {});
    m.settings("Project", LOW);
    expect(m.head.elements[LINT_SETTINGS_FIRM_ID]).toMatchObject({ kind: "service_catalog", trade: "general", entry: { type: "lint_settings", name: "Firm", rules: {} } });
    expect(m.head.elements[LINT_SETTINGS_PROJECT_ID]).toMatchObject({ kind: "service_catalog", entry: { type: "lint_settings", name: "Project", rules: LOW } });
    // Every host reads a command through the command schema before it commits: that is the strict writer.
    const save = (entry: unknown) => commandSchema.safeParse({ type: "save_catalog_entry", entry });
    expect(save({ type: "lint_settings", name: "Project", rules: LOW }).success).toBe(true);
    expect(save({ type: "lint_settings", name: "Project", rules: { [RULE]: { severity: "fatal" } } }).success).toBe(false);
    expect(save({ type: "lint_settings", name: "Project", rules: { [RULE]: { params: { limit: { nested: 1 } } } } }).success).toBe(false);
    expect(save({ type: "lint_settings", name: "Team", rules: {} }).success).toBe(false);
    expect(save({ type: "lint_settings", name: "Project", rules: {}, extra: 1 }).success).toBe(false);
  });

  it("survive a save and reload", () => {
    const m = new Model();
    m.settings("Project", LOW);
    const reloaded = JSON.parse(JSON.stringify(m.head)) as ModelState;
    expect(heights(reloaded)).toEqual(heights(m.head));
    expect(heights(reloaded)).toEqual([expect.objectContaining({ severity: "error", message: "ROOF is above 20 ft" })]);
  });

  it("stay on the branch that changed them until it merges", () => {
    const main = new Model();
    const base = main.head;
    // A branch from here sets the project's rule; Main moves on with something else.
    const branch = new Model();
    branch.head = base;
    branch.settings("Project", LOW);
    main.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 12 * FT });

    expect(heights(branch.head)).toHaveLength(1);
    expect(heights(main.head)).toEqual([]);

    const at = (state: ModelState) => (id: ElementId): BimElement | null => state.elements[id] ?? null;
    const merge = threeWayMerge(at(base), at(main.head), at(branch.head), [LINT_SETTINGS_PROJECT_ID], []);
    expect(merge.conflicts).toEqual([]);
    expect(merge.writes.map((w) => w.elementId)).toEqual([LINT_SETTINGS_PROJECT_ID]);
    const elements = { ...main.head.elements };
    for (const w of merge.writes) if (w.record) elements[w.elementId] = w.record;
    const merged: ModelState = { ...main.head, elements, revision: (main.head.revision + 1) as ModelState["revision"] };
    expect(heights(merged)).toEqual([expect.objectContaining({ elementIds: ["lvl-roof"], severity: "error" })]);
  });

  it("two branches that set the same rule differently conflict instead of one silently winning", () => {
    const main = new Model();
    main.settings("Project", {});
    const base = main.head;
    const branch = new Model();
    branch.head = base;
    branch.settings("Project", LOW);
    main.settings("Project", { [RULE]: { enabled: false } });
    const at = (state: ModelState) => (id: ElementId): BimElement | null => state.elements[id] ?? null;
    const merge = threeWayMerge(at(base), at(main.head), at(branch.head), [LINT_SETTINGS_PROJECT_ID], [LINT_SETTINGS_PROJECT_ID]);
    expect(merge.conflicts.map((c) => c.elementId)).toEqual([LINT_SETTINGS_PROJECT_ID]);
    expect(merge.writes).toEqual([]);
  });

  it("undo in one step", () => {
    const m = new Model();
    const first = m.settings("Project", LOW);
    expect(heights(m.head)).toHaveLength(1);
    const second = m.settings("Project", { [RULE]: { enabled: false } });
    expect(heights(m.head)).toEqual([]);
    m.ok({ type: "undo", revision: second.revision });
    expect(heights(m.head)).toEqual([expect.objectContaining({ severity: "error" })]);
    m.ok({ type: "undo", revision: first.revision });
    expect(m.head.elements[LINT_SETTINGS_PROJECT_ID]).toBeUndefined();
    expect(heights(m.head)).toEqual([]);
  });

  it("lists settings under open rule IDs, including names inherited by ordinary objects", () => {
    const m = new Model();
    m.settings("Project", { constructor: { severity: "info" }, ...LOW });
    const session = readLintConfig({ disabled_rules: ["constructor", "toString"] });
    const sources = ruleSettingSources(m.head, session);
    expect(sources["constructor"]).toEqual(["project", "session"]);
    expect(sources["toString"]).toEqual(["session"]);
    expect(heights(m.head, session)).toHaveLength(1);
  });

  it("refuses malformed replacements and accepts an explicit empty rule map to clear a layer", () => {
    const m = new Model();
    m.settings("Project", LOW);
    const replace = (rules: unknown) => planRuleSettings(m.head, RULES, { layer: "Project", replace: true, rules: rules as never });
    for (const rules of [[], { [RULE]: [] }, { [RULE]: { params: [] } }, { [RULE]: { severty: "info" } }]) {
      expect(replace(rules)).toMatchObject({ ok: false });
    }
    expect(replace({})).toMatchObject({ ok: true, changed: [RULE], entry: { rules: {} } });
  });

  it("checks every changed rule of a full catalog write, even one named like an object's own property", () => {
    const { head } = new Model();
    const problem = (rules: LintSettingsEntry["rules"]) => ruleSettingsEntryProblem(head, RULES, { type: "lint_settings", name: "Project", rules });
    expect(problem({ [RULE]: { params: { maxElevationFt: 20 } } })).toBeNull();
    expect(problem({ ["__proto__"]: { severity: "info" } })).toContain('no rule "__proto__"');
    expect(problem({ constructor: { severity: "info" as const } })).toContain('no rule "constructor"');
  });

  it("saves its own copy of a list parameter", () => {
    const listRule: RuleDef = { ...heightRule, params: { names: { type: "string_list", default: [], description: "Level names to skip." } } };
    const names = ["ROOF"];
    const plan = planRuleSettings(new Model().head, [listRule], { layer: "Project", rules: { [RULE]: { params: { names } } } });
    names.push("Level 1");
    expect(plan).toMatchObject({ ok: true, entry: { rules: { [RULE]: { params: { names: ["ROOF"] } } } } });
  });

  it("preserves future rule IDs and untouched parameters without accepting new undeclared parameters", () => {
    const m = new Model();
    const future = { "future.rule": { severity: "info" } };
    m.settings("Project", { ...future, [RULE]: { params: { futureLimit: 12 } } });
    const plan = planRuleSettings(m.head, RULES, { layer: "Project", rules: { [RULE]: { severity: "info" } } });
    expect(plan).toMatchObject({ ok: true, changed: [RULE], entry: { rules: { ...future, [RULE]: { severity: "info", params: { futureLimit: 12 } } } } });
    const invalid = planRuleSettings(m.head, RULES, { layer: "Project", rules: { [RULE]: { params: { futureLimit: 40 } } } });
    expect(invalid).toMatchObject({ ok: false, problem: expect.stringContaining("futureLimit") });
  });

  it("keeps a rule this build doesn't know and refuses to discard unreadable settings on an unrelated edit", () => {
    const m = new Model();
    m.settings("Project", { "future.rule": { severity: "error", params: { limit: 3 } }, ...LOW });
    // A record a newer build wrote, with a part this one can't read.
    const stored = m.head.elements[LINT_SETTINGS_PROJECT_ID] as BimElement & { entry: { rules: Record<string, unknown> } };
    const newer = { ...stored, entry: { ...stored.entry, rules: { ...stored.entry.rules, "clash-soft": { severity: "blocker" } } } } as unknown as BimElement;
    const head: ModelState = { ...m.head, elements: { ...m.head.elements, [LINT_SETTINGS_PROJECT_ID]: newer } };
    expect(Object.keys(storedRuleOverrides(head).project).sort()).toEqual([RULE, "future.rule"]);
    expect(heights(head)).toHaveLength(1);
    expect(planRuleSettings(head, RULES, { layer: "Project", rules: { [RULE]: { severity: "info" } } })).toMatchObject({
      ok: false,
      problem: expect.stringContaining("Project"),
    });
  });
});

/** A rule whose title cites a code clause, and one that cites none. */
const clauseRule: RuleDef = {
  ...heightRule,
  id: "custom.clause-height",
  title: "Level above the height IPC 903.5 allows",
  severity: "error",
  run: (ctx, el) => heightRule.run({ ...ctx, emit: (f) => ctx.emit({ ...f, rule: "custom.clause-height", severity: "error" }) }, el),
};
const CLAUSE_RULES = [...RULES, clauseRule];
const clauseFindings = (model: ModelState, config: LintConfig = DEFAULT_LINT_CONFIG) => {
  const engine = new LintEngine(CLAUSE_RULES);
  engine.build(model, []);
  return engine.check({ config }).filter((f) => f.rule === clauseRule.id || f.rule === RULE);
};

describe("a departure from the shipped rule is visible (#1128)", () => {
  it("a finding whose severity a setting changed carries the rule's own severity and who changed it", () => {
    const m = new Model();
    m.settings("Firm", { [RULE]: { params: { maxElevationFt: 20 } } });
    m.settings("Project", { [RULE]: { severity: "error" } });
    expect(heights(m.head)).toEqual([expect.objectContaining({ severity: "error", severityFrom: "warning", setBy: ["project"] })]);
    // A session's own severity is named too.
    expect(heights(m.head, readLintConfig({ rule_overrides: { [RULE]: { severity: "info" } } }))).toEqual([
      expect.objectContaining({ severity: "info", severityFrom: "warning", setBy: ["project", "session"] }),
    ]);
    // Control: a layer that only sets parameters changes no severity, and the finding says nothing.
    const control = new Model();
    control.settings("Project", { [RULE]: { params: { maxElevationFt: 20 } } });
    const [plain] = heights(control.head);
    expect(plain?.severity).toBe("warning");
    expect(plain).not.toHaveProperty("severityFrom");
    expect(plain).not.toHaveProperty("setBy");
  });

  it("lists the rules the stored settings turned off, with who and why, and not a session's own skips", () => {
    const m = new Model();
    expect(rulesTurnedOff(m.head, DEFAULT_LINT_CONFIG, RULES)).toEqual([]);
    m.settings("Firm", { "clash-soft": { enabled: false, note: "Firm standard FS-2" }, [RULE]: { enabled: false } });
    m.settings("Project", { [RULE]: { enabled: true }, "clash-hard": { enabled: false, note: "Variance V-12" } });
    expect(rulesTurnedOff(m.head, DEFAULT_LINT_CONFIG, RULES)).toEqual([
      { rule: "clash-hard", title: expect.any(String), setBy: "project", note: "Variance V-12" },
      { rule: "clash-soft", title: expect.any(String), setBy: "firm", note: "Firm standard FS-2" },
    ]);
    // The session skipping a rule itself, or naming it, is its own choice.
    expect(rulesTurnedOff(m.head, { ...DEFAULT_LINT_CONFIG, disabled_rules: ["clash-hard"] }, RULES).map((r) => r.rule)).toEqual(["clash-soft"]);
    // A rule the ruleset doesn't run isn't listed as turned off.
    expect(rulesTurnedOff(m.head, { ...DEFAULT_LINT_CONFIG, ruleset: "documents" }, RULES)).toEqual([]);
  });

  it("turning off or lowering a rule that cites a code clause needs a note; raising it, or a rule that cites none, does not", () => {
    const m = new Model();
    const plan = (rules: Record<string, unknown>) => planRuleSettings(m.head, CLAUSE_RULES, { layer: "Project", rules: rules as never });
    expect(plan({ [clauseRule.id]: { enabled: false } })).toEqual({ ok: false, problem: expect.stringContaining("needs a note saying why") });
    expect(plan({ [clauseRule.id]: { severity: "warning" } })).toEqual({ ok: false, problem: expect.stringContaining("needs a note saying why") });
    expect(plan({ [clauseRule.id]: { severity: "warning", note: "  " } })).toMatchObject({ ok: false });
    expect(plan({ [clauseRule.id]: { severity: "warning", note: "AHJ variance V-12" } })).toMatchObject({ ok: true, entry: { rules: { [clauseRule.id]: { severity: "warning", note: "AHJ variance V-12" } } } });
    // Controls.
    expect(plan({ [clauseRule.id]: { severity: "error" } })).toMatchObject({ ok: true });
    expect(plan({ [clauseRule.id]: { params: { maxElevationFt: 20 } } })).toMatchObject({ ok: true });
    expect(plan({ [RULE]: { enabled: false } })).toMatchObject({ ok: true });
  });

  it("checks trimmed reasons against the stored limit before staging an edit", () => {
    const m = new Model();
    const reason = "a".repeat(240);
    const plan = (note: string) => planRuleSettings(m.head, CLAUSE_RULES, { layer: "Project", rules: { [clauseRule.id]: { enabled: false, note } } });
    expect(plan(` ${reason} `)).toMatchObject({ ok: true, entry: { rules: { [clauseRule.id]: { note: reason } } } });
    expect(plan(reason + "x")).toMatchObject({ ok: false, problem: expect.stringContaining("240") });
    expect(planRuleSettings(m.head, CLAUSE_RULES, { layer: "Project", rules: {}, note: reason + "x" })).toMatchObject({ ok: false, problem: expect.stringContaining("240") });
  });

  it("keeps the saved reason on an identical override, but asks again for a new departure", () => {
    const m = new Model();
    m.settings("Project", { [clauseRule.id]: { enabled: false, severity: "warning", note: "Variance A" } });
    const plan = (patch: { enabled?: boolean; severity?: "warning" | "info"; note?: null }) =>
      planRuleSettings(m.head, CLAUSE_RULES, { layer: "Project", rules: { [clauseRule.id]: patch } });
    expect(plan({ enabled: false })).toEqual({ ok: true, entry: null, changed: [] });
    expect(plan({ severity: "warning" })).toEqual({ ok: true, entry: null, changed: [] });
    expect(plan({ severity: "info" })).toMatchObject({ ok: false });
    expect(plan({ enabled: false, note: null })).toMatchObject({ ok: false });
  });

  it("a note never outlives the setting it explained", () => {
    const m = new Model();
    const save = (rules: Record<string, unknown>) => {
      const p = planRuleSettings(m.head, CLAUSE_RULES, { layer: "Project", rules: rules as never });
      if (!p.ok) throw new Error(p.problem);
      if (p.entry) m.ok({ type: "save_catalog_entry", entry: p.entry } as Command);
      return storedRuleOverrides(m.head).project[clauseRule.id];
    };
    expect(save({ [clauseRule.id]: { enabled: false, note: "Variance V-12" } })).toEqual({ enabled: false, note: "Variance V-12" });
    // A parameter change keeps the reason for the departure.
    expect(save({ [clauseRule.id]: { params: { maxElevationFt: 20 } } })).toEqual({ enabled: false, params: { maxElevationFt: 20 }, note: "Variance V-12" });
    // Turning it back on drops the old reason.
    expect(save({ [clauseRule.id]: { enabled: null } })).toEqual({ params: { maxElevationFt: 20 } });
    // And lowering it again cannot reuse it.
    expect(planRuleSettings(m.head, CLAUSE_RULES, { layer: "Project", rules: { [clauseRule.id]: { severity: "info" } } })).toMatchObject({ ok: false });
    // A reason can be added to an existing departure on its own.
    expect(save({ [clauseRule.id]: { severity: "info", note: "Variance V-13" } })).toEqual({ severity: "info", params: { maxElevationFt: 20 }, note: "Variance V-13" });
    expect(save({ [clauseRule.id]: { note: "Variance V-13, renewed" } })).toEqual({ severity: "info", params: { maxElevationFt: 20 }, note: "Variance V-13, renewed" });
    expect(clauseFindings(m.head).find((f) => f.rule === clauseRule.id)).toMatchObject({ severity: "info", severityFrom: "error", setBy: ["project"] });
  });
});

describe("per-parameter ValueBasis on lint rule overrides (#2315)", () => {
  it("stores, merges, inspects, and rolls up paramBasis across Firm, Project, and Session layers", () => {
    const m = new Model();
    // Backward compatibility: no paramBasis returns null.
    m.settings("Project", { [RULE]: { params: { maxElevationFt: 20 } } });
    expect(evaluateRuleParamBasis(m.head, DEFAULT_LINT_CONFIG, [heightRule])).toBeNull();

    // Save a placeholder basis on Firm and a measured basis on Project.
    const firmPlan = planRuleSettings(m.head, RULES, {
      layer: "Firm",
      rules: {
        [RULE]: {
          params: { maxElevationFt: 60, note: "firm-std" },
          paramBasis: {
            maxElevationFt: { maturity: "measured", source: { kind: "vendor_doc", ref: "Firm manual §4" } },
            note: { maturity: "assumed", source: { kind: "person", ref: "Placeholder note" } },
          },
        },
      },
    });
    expect(firmPlan.ok).toBe(true);
    if (!firmPlan.ok || !firmPlan.entry) throw new Error("expected firm entry");
    m.ok({ type: "save_catalog_entry", entry: firmPlan.entry } as Command);

    // Project overrides maxElevationFt WITHOUT a new basis -> honesty invariant drops Firm's measured basis!
    const report = evaluateRuleParamBasis(m.head, DEFAULT_LINT_CONFIG, [heightRule]);
    expect(report).not.toBeNull();
    expect(report?.parameters).toEqual([
      { rule: RULE, parameter: "maxElevationFt", value: 20, setBy: "project", basis: null, words: "not recorded" },
      { rule: RULE, parameter: "note", value: "firm-std", setBy: "firm", basis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder note" } }, words: "Assumed" },
    ]);
    expect(report?.summary.weakest).toBe("assumed");
    expect(report?.summary.counts).toEqual({ total: 2, notRecorded: 1, placeholder: 1, unranked: 0, byMaturity: { assumed: 1 } });

    // Session supplies a measured basis on maxElevationFt; inspectLintRules shows it on RuleParamEntry.
    const sessionCfg = readLintConfig({
      rule_overrides: {
        [RULE]: {
          params: { maxElevationFt: 25 },
          paramBasis: { maxElevationFt: { maturity: "measured", source: { kind: "survey", ref: "Ordinance §3.2" } } },
        },
      },
    });
    const inspected = inspectLintRules(RULES, effectiveLintConfig(m.head, sessionCfg)).find((r) => r.id === RULE);
    expect(inspected?.parameters.find((p) => p.name === "maxElevationFt")?.basis).toEqual({
      maturity: "measured",
      source: { kind: "survey", ref: "Ordinance §3.2" },
    });
    const sessionReport = evaluateRuleParamBasis(m.head, sessionCfg, [heightRule]);
    expect(sessionReport?.summary.counts).toEqual({ total: 2, notRecorded: 0, placeholder: 1, unranked: 0, byMaturity: { measured: 1, assumed: 1 } });
  });

  it("drops stale paramBasis when a parameter value changes or is cleared in the same layer", () => {
    const m = new Model();
    const save = (patch: Record<string, unknown>) => {
      const p = planRuleSettings(m.head, RULES, { layer: "Project", rules: { [RULE]: patch as never } });
      if (!p.ok) throw new Error(p.problem);
      if (p.entry) m.ok({ type: "save_catalog_entry", entry: p.entry } as Command);
      return storedRuleOverrides(m.head).project[RULE];
    };
    expect(save({
      params: { maxElevationFt: 30 },
      paramBasis: { maxElevationFt: { maturity: "measured", source: { kind: "calc", ref: "Calc-1" } } },
    })).toEqual({
      params: { maxElevationFt: 30 },
      paramBasis: { maxElevationFt: { maturity: "measured", source: { kind: "calc", ref: "Calc-1" } } },
    });
    // Changing the number without a new basis drops the old measured basis.
    expect(save({ params: { maxElevationFt: 45 } })).toEqual({ params: { maxElevationFt: 45 } });
  });

  it("refuses malformed paramBasis rungs, unknown source kinds, and undeclared parameter names", () => {
    const m = new Model();
    const plan = (patch: Record<string, unknown>) => planRuleSettings(m.head, RULES, { layer: "Project", rules: { [RULE]: patch as never } });
    expect(plan({ paramBasis: { maxElevationFt: { maturity: "bogus_rung" } } })).toMatchObject({ ok: false, problem: expect.stringContaining("isn't a rung") });
    expect(plan({ paramBasis: { maxElevationFt: { maturity: "measured", source: { kind: "rumor" } } } })).toMatchObject({ ok: false, problem: expect.stringContaining("isn't a known source") });
    expect(plan({ paramBasis: { noSuchParam: { maturity: "measured" } } })).toMatchObject({ ok: false, problem: expect.stringContaining('has no parameter "noSuchParam"') });
  });
});
