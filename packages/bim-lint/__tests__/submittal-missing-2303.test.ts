/**
 * @jest-environment node
 *
 * #2303 Later Step 3: opt-in `submittal-missing` lint rule.
 * Strictly off by default in every ruleset; when enabled, flags any in-scope
 * type with no submittal and highlights long-lead urgency if lead-time metadata
 * is present.
 */
import {
  commandSchema,
  executeCommand,
  withLeadTime,
  withUpgradePolicy,
  type Actor,
  type Command,
  type ModelState,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import {
  ALL_RULES,
  DEFAULT_LINT_CONFIG,
  LintEngine,
  RULESETS,
  SUBMITTAL_MISSING_RULE,
  inspectLintRules,
  ruleInRuleset,
  type LintConfig,
} from "../src";
import { floor } from "../../bim-kernel/__tests__/g7-fixtures";

const GC: Actor = { id: "user-gc", name: "Contractor PM", kind: "human" };
const REVIEWER: Actor = { id: "user-rev", name: "K. Reviewer", kind: "human" };

function run(m: ModelState, command: Record<string, unknown>, actor: Actor = GC): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command as Command), { actorId: actor.id, actor, at: "2026-12-28T12:00:00.000Z" }));
  if (!r.ok) throw new Error(`${String(command.type)}: ${r.error.message}`);
  return r.model;
}

const partDef = (familyName: string, typeName: string, category: PartTypeDefinition["category"]): PartTypeDefinition => ({
  familyName,
  typeName,
  category,
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [1000, 600] }],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

function modelWithEquipment(): ModelState {
  let m = floor("lint-submittal-missing");
  const crah = withLeadTime(partDef("Air handler", "300 kW", "mechanical_equipment"), { weeks: 26, source: "Quote Q-10" });
  const cdu = withLeadTime(partDef("Cooling unit", "600 kW", "mechanical_equipment"), { weeks: 20, source: "Quote Q-11" });
  const panel = partDef("Panelboard", "400 A", "electrical_equipment");
  m = run(m, {
    type: "save_part_types",
    types: [
      { typeId: "t.crah", definition: crah },
      { typeId: "t.cdu", definition: cdu },
      { typeId: "t.panel", definition: panel },
    ],
  });
  m = run(m, { type: "place_part", partId: "p-crah-1", typeId: "t.crah", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CRAH-1", values: {} });
  m = run(m, { type: "place_part", partId: "p-cdu-1", typeId: "t.cdu", levelId: "L1", position: { x: 3000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CDU-1", values: {} });
  m = run(m, { type: "place_part", partId: "p-cdu-2", typeId: "t.cdu", levelId: "L1", position: { x: 5000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "CDU-2", values: {} });
  m = run(m, { type: "place_part", partId: "p-panel-1", typeId: "t.panel", levelId: "L1", position: { x: 8000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "LP-1", values: {} });
  // Only CRAH has a submittal; CDU and Panel have none.
  m = run(m, {
    type: "add_submittal",
    submittalId: "SUB-1",
    title: "SUB-1 CRAH",
    revision: "0",
    offeredFor: { typeIds: ["t.crah"] },
    items: [{ id: "1", label: "CRAH-1", offeredFor: { typeIds: ["t.crah"] } }],
  });
  return m;
}

function check(m: ModelState, config: LintConfig) {
  const engine = new LintEngine();
  engine.build(m);
  return engine.check({ config }).filter((f) => f.rule === SUBMITTAL_MISSING_RULE);
}

describe("submittal-missing opt-in lint rule (#2303 step 3)", () => {
  it("is strictly off by default in every ruleset", () => {
    const rule = ALL_RULES.find((r) => r.id === SUBMITTAL_MISSING_RULE)!;
    expect(rule).toBeDefined();
    expect(rule.offByDefault).toBe(true);
    const m = modelWithEquipment();
    for (const ruleset of RULESETS) {
      expect(ruleInRuleset(rule, ruleset)).toBe(false);
      const entry = inspectLintRules(ALL_RULES, { ruleset, disabled_rules: [] }).find((r) => r.id === SUBMITTAL_MISSING_RULE)!;
      expect(entry.inRuleset).toBe(false);
      expect(entry.enabled).toBe(false);
      expect(check(m, { ...DEFAULT_LINT_CONFIG, ruleset })).toEqual([]);
    }
  });

  it("fires when enabled for uncovered in-scope types and highlights long-lead urgency", () => {
    const m = modelWithEquipment();
    const findings = check(m, {
      ...DEFAULT_LINT_CONFIG,
      rule_overrides: {
        [SUBMITTAL_MISSING_RULE]: {
          enabled: true,
          params: { categories: ["mechanical_equipment"], longLeadOverWeeks: 12 },
        },
      },
    });
    // Only CDU is mechanical_equipment without a submittal; CRAH is covered, Panel is out of category scope.
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: SUBMITTAL_MISSING_RULE,
      severity: "warning",
      elementIds: ["t.cdu"],
    });
    expect(findings[0]?.message).toContain("LONG LEAD (20 wk > 12 wk, Quote Q-11)");
    expect(findings[0]?.message).toContain("2 placed");
  });

  it("checks every placed part type when enabled with empty scope params", () => {
    const m = modelWithEquipment();
    const findings = check(m, {
      ...DEFAULT_LINT_CONFIG,
      rule_overrides: {
        [SUBMITTAL_MISSING_RULE]: { enabled: true },
      },
    });
    expect(findings.map((f) => f.elementIds[0]).sort()).toEqual(["t.cdu", "t.panel"]);
    // Without longLeadOverWeeks, still mentions the stored lead time on CDU.
    expect(findings.find((f) => f.elementIds[0] === "t.cdu")?.message).toContain("lead time: 20 wk, Quote Q-11");
  });

  it("passes once an uncovered type gets a submittal or an approved substitution", () => {
    let m = modelWithEquipment();
    m = run(m, {
      type: "record_divergence",
      divergenceId: "DIV-CDU",
      designBasis: { typeIds: ["t.cdu"] },
      approvedProduct: { label: "Approved alternate CDU" },
      notes: "Approved equal.",
    }, REVIEWER);
    const findings = check(m, {
      ...DEFAULT_LINT_CONFIG,
      rule_overrides: {
        [SUBMITTAL_MISSING_RULE]: {
          enabled: true,
          params: { categories: ["mechanical_equipment"], longLeadOverWeeks: 12 },
        },
      },
    });
    expect(findings).toEqual([]);
  });
});
