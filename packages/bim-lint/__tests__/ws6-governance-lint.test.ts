/**
 * @jest-environment node
 *
 * WS-6 (#210) kernel-neutral governance lint rules & extensible rule configuration:
 *   1. `linked-detail-stale` (documents pack)
 *   2. `equipment-requirements-drift` (systems pack)
 *   3. Extensible rule configuration lookup (`inspectLintRules`, `resolveRuleConfig`,
 *      `resolveRuleParams`, `mergeRuleOverrides`, `rulesFor` with `rule_overrides`)
 */
import {
  DEFAULT_SETTINGS,
  EQUIPMENT_BASELINE_PARAM,
  asElementId,
  serializeEquipmentBaseline,
  type BimElement,
  type ModelState,
  type PartInstance,
  type PartTypeElement,
  type Revision,
  type ViewElement,
} from "@permitzip/bim-kernel";
import {
  ALL_RULES,
  DEFAULT_LINT_CONFIG,
  LintEngine,
  inspectLintRules,
  mergeRuleOverrides,
  resolveRuleParams,
  rulesFor,
  type ExtensibleRuleConfig,
  type RuleDef,
} from "../src";

const eid = (s: string) => asElementId(s);

function baseModel(elements: Record<string, BimElement>, revision = 1): ModelState {
  return {
    modelId: "ws6-lint-test",
    revision: revision as Revision,
    elements: {
      "lvl-1": { id: eid("lvl-1"), kind: "level", version: 1, authoredRev: { elevationMm: 1 }, name: "Level 1", elevationMm: 0 },
      ...elements,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function genericPartType(typeId: string): PartTypeElement {
  return {
    id: eid(typeId),
    kind: "part_type",
    version: 1,
    authoredRev: {},
    definition: {
      familyName: "Equipment Unit",
      typeName: "Standard Unit",
      category: "generic",
      typeParams: [],
      instanceParams: [
        { name: "capacity", label: "Capacity", kind: "number", default: 100 },
        { name: EQUIPMENT_BASELINE_PARAM, label: "Baseline", kind: "text", default: "" },
      ],
      typeValues: {},
      geometry: [{ kind: "box", center: [0, 0, 500], size: [600, 600, 1000] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
      tagFields: [],
      source: { kind: "builtin", libraryVersion: "1.0.0" },
      connectors: [
        {
          id: "main",
          label: "Main Service",
          domain: "pipe",
          systemKind: "service_a",
          position: [0, 0, 500],
          direction: [1, 0, 0],
          shape: "round",
          diameter: 50,
        },
      ],
    },
  };
}

function makePart(
  partId: string,
  over: Partial<PartInstance> = {},
): PartInstance {
  return {
    id: eid(partId),
    kind: "part",
    typeId: eid("type-eq"),
    levelId: eid("lvl-1"),
    position: { x: 1000, y: 1000 },
    offsetMm: 0,
    rotationDeg: 0,
    mark: "EQ-1",
    values: { capacity: 100 },
    version: 1,
    authoredRev: { position: 2 },
    ...over,
  };
}

function detailView(viewId: string, over: Partial<ViewElement> = {}): ViewElement {
  return {
    id: eid(viewId),
    kind: "view",
    version: 1,
    authoredRev: {},
    name: "Typical Assembly Detail",
    viewType: "detail",
    cropMin: { x: 0, y: 0 },
    cropMax: { x: 3000, y: 3000 },
    props: {},
    ...over,
  };
}

describe("linked-detail-stale rule", () => {
  it("fires when a linked element has been modified after lastReviewedRevision", () => {
    const model = baseModel(
      {
        "type-eq": genericPartType("type-eq"),
        "eq-1": makePart("eq-1", { authoredRev: { values: 8 } }),
        "det-1": detailView("det-1", {
          props: { linkedElementIds: [eid("eq-1")], lastReviewedRevision: 5 },
        }),
      },
      8,
    );
    const engine = new LintEngine(ALL_RULES);
    engine.build(model, []);
    const hits = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "linked-detail-stale");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.elementIds).toContain("det-1");
    expect(hits[0]?.message).toMatch(/Typical Assembly Detail.*stale/i);
    expect(hits[0]?.message).toMatch(/since rev 5/);
  });

  it("stays quiet when lastReviewedRevision is caught up to or past the linked element revision", () => {
    const model = baseModel(
      {
        "type-eq": genericPartType("type-eq"),
        "eq-1": makePart("eq-1", { authoredRev: { values: 5 } }),
        "det-1": detailView("det-1", {
          props: { linkedElementIds: [eid("eq-1")], lastReviewedRevision: 5 },
        }),
      },
      5,
    );
    const engine = new LintEngine(ALL_RULES);
    engine.build(model, []);
    const hits = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "linked-detail-stale");
    expect(hits).toEqual([]);
  });

  it("fires when a linked element no longer exists (even without lastReviewedRevision)", () => {
    const model = baseModel({
      "det-1": detailView("det-1", {
        props: { linkedElementIds: [eid("eq-deleted")] },
      }),
    });
    const engine = new LintEngine(ALL_RULES);
    engine.build(model, []);
    const hits = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "linked-detail-stale");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toMatch(/deleted.*eq-deleted/i);
  });

  it("fires when a member of a linkedSystemIds system changed after lastReviewedRevision", () => {
    const model = baseModel(
      {
        "seg-1": {
          id: eid("seg-1"),
          kind: "run_segment",
          version: 2,
          authoredRev: { size: 7 },
          domain: "pipe",
          systemId: eid("sys-main"),
          levelId: eid("lvl-1"),
          start: { x: 0, y: 0, z: 2400 },
          end: { x: 3000, y: 0, z: 2400 },
          size: { shape: "round", diameter: 50 },
          links: {},
          branches: [],
        } as unknown as BimElement,
        "det-sys": detailView("det-sys", {
          name: "Main Distribution Detail",
          props: { linkedSystemIds: [eid("sys-main")], lastReviewedRevision: 4 },
        }),
      },
      7,
    );
    const engine = new LintEngine(ALL_RULES);
    engine.build(model, []);
    const hits = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "linked-detail-stale");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toMatch(/Main Distribution Detail.*linked system/i);
  });
});

describe("equipment-requirements-drift rule", () => {
  it("fires when modeled part parameters drift from req_baseline or required service is unconnected", () => {
    const baseline = serializeEquipmentBaseline({
      mark: "EQ-1",
      values: { capacity: 150 },
      requiredServices: ["service_a"],
    });
    const model = baseModel({
      "type-eq": genericPartType("type-eq"),
      "eq-1": makePart("eq-1", {
        values: { capacity: 100, [EQUIPMENT_BASELINE_PARAM]: baseline },
      }),
    });
    const engine = new LintEngine(ALL_RULES);
    engine.build(model, []);
    const hits = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "equipment-requirements-drift");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.severity).toBe("error"); // unconnected_system escalates to error
    expect(hits[0]?.elementIds).toEqual(["eq-1"]);
    expect(hits[0]?.message).toMatch(/EQ-1/);
    expect(hits[0]?.message).toMatch(/service_a/);
    // Explicitly choosing the declared severity must also cover escalated findings.
    const config = { ...DEFAULT_LINT_CONFIG, rule_overrides: { "equipment-requirements-drift": { severity: "warning" as const } } };
    const listed = inspectLintRules(ALL_RULES, config).find((rule) => rule.id === "equipment-requirements-drift");
    expect(listed).toMatchObject({ severity: "warning", hasOverride: true });
    expect(engine.check({ config }).find((f) => f.id === hits[0]?.id)?.severity).toBe("warning");
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).find((f) => f.id === hits[0]?.id)?.severity).toBe("error");
  });

  it("stays quiet when modeled values and connected services satisfy req_baseline", () => {
    const baseline = serializeEquipmentBaseline({
      mark: "EQ-1",
      values: { capacity: 100 },
      requiredServices: ["service_a"],
    });
    const model = baseModel({
      "type-eq": genericPartType("type-eq"),
      "seg-1": {
        id: eid("seg-1"),
        kind: "run_segment",
        version: 1,
        authoredRev: {},
        domain: "pipe",
        systemId: eid("service_a"),
        levelId: eid("lvl-1"),
        start: { x: 1000, y: 1000, z: 500 },
        end: { x: 4000, y: 1000, z: 500 },
        size: { shape: "round", diameter: 50 },
        links: {},
        branches: [],
      } as unknown as BimElement,
      "eq-1": makePart("eq-1", {
        values: { capacity: 100, [EQUIPMENT_BASELINE_PARAM]: baseline },
        links: { main: { elementId: eid("seg-1"), port: "start" } },
      }),
    });
    const engine = new LintEngine(ALL_RULES);
    engine.build(model, []);
    const hits = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "equipment-requirements-drift");
    expect(hits).toEqual([]);
  });

  it("respects numericRelativeTolerance parameter override from extensible rule config", () => {
    const baseline = serializeEquipmentBaseline({
      mark: "EQ-1",
      values: { capacity: 100 },
    });
    const model = baseModel({
      "type-eq": genericPartType("type-eq"),
      "eq-1": makePart("eq-1", {
        values: { capacity: 104, [EQUIPMENT_BASELINE_PARAM]: baseline },
      }),
    });
    const engine = new LintEngine(ALL_RULES);
    engine.build(model, []);
    // Default tight tolerance flags 104 vs 100
    expect(engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule === "equipment-requirements-drift")).toHaveLength(1);
    // Project/firm 5% tolerance override clears 104 vs 100
    const relaxedConfig = {
      ...DEFAULT_LINT_CONFIG,
      rule_overrides: {
        "equipment-requirements-drift": { params: { numericRelativeTolerance: 0.05 } },
      },
    } as typeof DEFAULT_LINT_CONFIG & ExtensibleRuleConfig;
    expect(engine.check({ config: relaxedConfig }).filter((f) => f.rule === "equipment-requirements-drift")).toEqual([]);
  });
});

describe("extensible rule configuration lookup", () => {
  const addonRule: RuleDef = {
    id: "custom.code-check",
    version: 1,
    pack: "custom_addon",
    severity: "warning",
    title: "Custom jurisdiction rule from add-on",
    scope: "element",
    run: (ctx, el) => {
      if (el.kind === "level") {
        ctx.emit({
          rule: "custom.code-check",
          severity: "warning",
          elementIds: [el.id],
          at: { level: el.name, x_ft: 0, y_ft: 0, z_ft: 0 },
          message: "Custom check hit",
        });
      }
    },
  };

  it("includes opt-in add-on junctions in coordination checks and their configuration report", () => {
    const junction: RuleDef = { ...addonRule, id: "custom.contact", coordinationGroup: "junctions" };
    const rules = [addonRule, junction];
    for (const ruleset of ["default", "issue", "coordination", "documents"] as const) {
      const cfg: ExtensibleRuleConfig = { ruleset, disabled_rules: [] };
      const expected = ruleset === "documents" ? [] : ruleset === "coordination" ? [junction] : rules;
      expect(rulesFor(rules, cfg)).toEqual(expected);
      expect(inspectLintRules(rules, cfg).filter(rule => rule.inRuleset).map(rule => rule.id)).toEqual(expected.map(rule => rule.id));
    }
    expect(rulesFor(rules, { ruleset: "coordination", disabled_rules: [junction.id] })).toEqual([]);
  });

  it("inspects active rules with source (kernel vs addon), severity, and layered overrides", () => {
    const firmOverrides = {
      "linked-detail-stale": { severity: "error" as const, params: { maxAgeRevs: 3 } },
      "custom.code-check": { params: { threshold: 10 } },
    };
    const projectOverrides = {
      "custom.code-check": { enabled: false, params: { threshold: 20 } },
    };
    const merged = mergeRuleOverrides(firmOverrides, projectOverrides);
    const cfg: ExtensibleRuleConfig = {
      ruleset: "default",
      disabled_rules: [],
      rule_overrides: merged,
    };
    const builtinIds = new Set(ALL_RULES.map((r) => r.id));
    const entries = inspectLintRules([...ALL_RULES, addonRule], cfg, builtinIds);

    const stale = entries.find((e) => e.id === "linked-detail-stale");
    expect(stale).toMatchObject({
      source: "kernel",
      defaultSeverity: "warning",
      severity: "error",
      enabled: true,
      hasOverride: true,
      params: { maxAgeRevs: 3 },
    });

    const custom = entries.find((e) => e.id === "custom.code-check");
    expect(custom).toMatchObject({
      source: "addon",
      enabled: false,
      hasOverride: true,
      params: { threshold: 20 },
    });

    expect(resolveRuleParams(cfg, "custom.code-check", { threshold: 5, fallback: "ok" })).toEqual({
      threshold: 20,
      fallback: "ok",
    });
  });

  it("applies enable/disable and severity overrides in rulesFor and LintEngine execution", () => {
    const cfg: ExtensibleRuleConfig = {
      ruleset: "documents",
      disabled_rules: [],
      rule_overrides: {
        // Opt-in an add-on rule even under the narrow "documents" ruleset and elevate to error
        "custom.code-check": { enabled: true, severity: "error" },
      },
    };
    const selected = rulesFor([...ALL_RULES, addonRule], cfg);
    expect(selected.some((r) => r.id === "custom.code-check" && r.severity === "error")).toBe(true);

    const engine = new LintEngine([...ALL_RULES, addonRule]);
    engine.build(baseModel({}), []);
    const findings = engine.check({ config: { ...DEFAULT_LINT_CONFIG, ...cfg } as typeof DEFAULT_LINT_CONFIG });
    const hit = findings.find((f) => f.rule === "custom.code-check");
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe("error");
  });
});
