/**
 * @jest-environment node
 *
 * The starter trace (#2264): each stamp compared with the element as it is now,
 * at the exact boundary, with stamps it can't read reported rather than dropped.
 */
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import {
  STARTER_ASSUMED_VALUES_RULE, STARTER_SAME_WITHIN_MM, STARTER_TRACE_KEY,
  checkUnconfirmedStarterValues, encodeStarterStamp, readStarterStamp, readStarterTrace, starterAssumedValuesRule, starterRuleProblems, starterValueBasis,
  type StarterStamp,
} from "../src";

const stamp = (fields: StarterStamp["fields"], starter = "warehouse_bay"): string => encodeStarterStamp({ v: 1, starter, fields });
const wall = (id: string, heightMm: number, values: Record<string, unknown> = {}): BimElement =>
  ({ id, kind: "wall", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness: 200, height: heightMm, values }) as unknown as BimElement;
const tall = (id: string, nowMm: number) => wall(id, nowMm, { [STARTER_TRACE_KEY]: stamp([{ field: "height", key: "bay.clear_height", from: "rule", source: "firm", value: 3000 }]) });

describe("readStarterTrace", () => {
  it("keeps a firm rule named given distinct from a person and reads additional stamp metadata", () => {
    const stored = { v: 1, starter: "sample", extra: true, fields: [{ field: "height", key: "given", from: "rule", source: "firm", value: 3000, newer: 7 }] };
    const a = wall("a", 3000, { [STARTER_TRACE_KEY]: JSON.stringify(stored) });
    expect(readStarterStamp(a)).toMatchObject(stored);
    expect(readStarterTrace({ a }).rows).toEqual([expect.objectContaining({ key: "given", from: "rule", source: "firm", asWritten: 1 })]);
  });

  it("counts a height within 0.5 mm of the value written as written, and 0.6 mm off as changed", () => {
    expect(STARTER_SAME_WITHIN_MM).toBe(0.5);
    const read = readStarterTrace({ a: tall("a", 3000), b: tall("b", 3000.5), c: tall("c", 2999.5), d: tall("d", 3000.6), e: tall("e", 2999.4) });
    expect(Object.fromEntries(read.entries.map((e) => [e.elementId, e.status]))).toEqual({ a: "as_written", b: "as_written", c: "as_written", d: "changed", e: "changed" });
    expect(read.rows).toEqual([expect.objectContaining({ key: "bay.clear_height", source: "firm", set: 5, asWritten: 3, changed: 2, unreadable: 0, fields: ["wall.height"] })]);
    expect(read.totals).toEqual({ elements: 5, fields: 5, asWritten: 3, changed: 2, unreadable: 0 });
  });

  it("reports a field the element no longer has, and stamps it can't read, by element", () => {
    const later = JSON.stringify({ v: 2, starter: "warehouse_bay", fields: [] });
    const read = readStarterTrace({
      a: wall("a", 3000, { [STARTER_TRACE_KEY]: stamp([{ field: "use", key: "office.use", from: "rule", source: "code", cite: "Table 1", value: "office_space" }]) }),
      b: wall("b", 3000, { [STARTER_TRACE_KEY]: "{" }),
      c: wall("c", 3000, { [STARTER_TRACE_KEY]: later }),
      d: wall("d", 3000, { [STARTER_TRACE_KEY]: 7 }),
      e: wall("e", 3000, { [STARTER_TRACE_KEY]: JSON.stringify({ v: 1, starter: "warehouse_bay", fields: [{ field: "height", key: "bay.clear_height", from: "rule", value: 3000 }] }) }),
      f: wall("f", 3000),
    });
    expect(read.entries.map((e) => [e.elementId, e.status, e.now])).toEqual([["a", "unreadable", null]]);
    expect(read.problems).toEqual([
      { elementId: "b", problem: "its starter trace isn't valid JSON" },
      { elementId: "c", problem: "its starter trace is version 2, which this release doesn't read" },
      { elementId: "d", problem: "its starter trace isn't text" },
      { elementId: "e", problem: "its starter trace can't be read (bay.clear_height came from a rule with no source)" },
    ]);
    expect(read.totals.unreadable).toBe(1);
  });

  it("keeps one starter's stamps, and refuses an empty starter name rather than read it as all", () => {
    const els = { a: tall("a", 3000), b: wall("b", 3000, { [STARTER_TRACE_KEY]: stamp([{ field: "height", key: "h", from: "given", value: 3000 }], "classroom") }) };
    expect(readStarterTrace(els, { starter: "classroom" }).entries.map((e) => [e.elementId, e.from, e.source])).toEqual([["b", "given", "given"]]);
    expect(readStarterTrace(els).totals.elements).toBe(2);
    expect(() => readStarterTrace(els, { starter: "" })).toThrow(/isn't a starter name/);
  });
});

describe("stamps and rules", () => {
  it("won't store a stamp that wouldn't read back", () => {
    expect(() => stamp([{ field: "height", key: "h", from: "rule", value: 1 }])).toThrow(/no source/);
    expect(() => stamp([{ field: "use", key: "u", from: "rule", source: "code", value: "office_space" }])).toThrow(/no citation/);
    expect(() => stamp([{ field: "height", key: "h", from: "given", value: 1 }, { field: "height", key: "h", from: "given", value: 2 }])).toThrow(/traces height twice/);
    expect(() => stamp([{ field: "use", key: "u", from: "given", value: 3 }])).toThrow(/use takes words/);
    expect(readStarterStamp(tall("a", 1))).toMatchObject({ v: 1, starter: "warehouse_bay" });
    expect(readStarterStamp(wall("a", 1))).toBeNull();
  });

  it("names every problem in a rule table", () => {
    expect(starterRuleProblems([])).toEqual(["A starter needs at least one rule."]);
    expect(starterRuleProblems([{ id: "bay.width", value: 1, kind: "length" }])).toEqual([expect.stringMatching(/^bay\.width has no source/)]);
    expect(starterRuleProblems([{ id: "office.use", value: "office_space", kind: "text", source: "code" }])).toEqual([expect.stringMatching(/needs the citation/)]);
    expect(starterRuleProblems([{ id: "a", value: -1, kind: "length", source: "firm" }])).toEqual([expect.stringMatching(/more than zero/)]);
    expect(starterRuleProblems([{ id: "a", value: 1, kind: "length", source: "firm" }, { id: "a", value: 1, kind: "length", source: "firm" }])).toEqual(["a is in the table twice."]);
  });

  it("gives each value the basis it would carry", () => {
    expect(starterValueBasis({ from: "given", key: "bay.width" })).toEqual({ maturity: "selected", source: { kind: "person", ref: "bay.width" } });
    expect(starterValueBasis({ from: "rule", source: "code", cite: "Table 1", key: "office.use" })).toEqual({ maturity: "rule_of_thumb", source: { kind: "code", ref: "Table 1" } });
    expect(starterValueBasis({ from: "rule", source: "firm", key: "bay.width" }).maturity).toBe("rule_of_thumb");
    expect(starterValueBasis({ from: "rule", source: "rule_of_thumb", key: "dock.door_width" }).maturity).toBe("assumed");
  });

  it("reads ceiling height and slab thickness through STARTER_FIELDS", () => {
    const slab = { id: "s1", kind: "slab", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }], thickness: 152.4, values: { [STARTER_TRACE_KEY]: stamp([{ field: "thickness", key: "slab.thickness", from: "rule", source: "rule_of_thumb", value: 152.4 }], "housing_unit") } } as unknown as BimElement;
    const ceiling = { id: "c1", kind: "ceiling", levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }], form: "flat", heightMm: 2743.2, values: { [STARTER_TRACE_KEY]: stamp([{ field: "height", key: "unit.ceiling_height", from: "rule", source: "firm", value: 2743.2 }], "housing_unit") } } as unknown as BimElement;
    const read = readStarterTrace({ s1: slab, c1: ceiling });
    expect(read.entries.map((e) => [e.elementId, e.field, e.status])).toEqual([["c1", "height", "as_written"], ["s1", "thickness", "as_written"]]);
  });
});

describe("checkUnconfirmedStarterValues and starter-assumed-values lint rule", () => {
  const modelOf = (elements: Record<string, BimElement>): ModelState => ({
    modelId: "starter-check",
    revision: 1 as Revision,
    elements: {
      L1: { id: "L1", kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement,
      ...elements,
    },
    connections: [],
    settings: DEFAULT_SETTINGS,
  });

  const makeWall = (id: string, heightMm: number, thicknessMm: number, fields: StarterStamp["fields"], starter = "housing_unit", extra: Record<string, unknown> = {}): BimElement =>
    ({
      id,
      kind: "wall",
      levelId: "L1",
      start: { x: 0, y: 0 },
      end: { x: 4000, y: 0 },
      thickness: thicknessMm,
      height: heightMm,
      values: { [STARTER_TRACE_KEY]: stamp(fields, starter) },
      ...extra,
    }) as unknown as BimElement;

  it("lists rule_of_thumb/assumed values, excludes given/firm/code and human edits beyond 0.5 mm", () => {
    const m = modelOf({
      "w-default": makeWall("w-default", 3000, 127, [
        { field: "height", key: "unit.wall_height", from: "rule", source: "firm", value: 3000 },
        { field: "thickness", key: "partition.thickness", from: "rule", source: "rule_of_thumb", value: 127 },
      ]),
      "w-given": makeWall("w-given", 3000, 150, [
        { field: "thickness", key: "partition.thickness", from: "given", value: 150 },
      ]),
      "w-edited": makeWall("w-edited", 3000, 127.6, [
        { field: "thickness", key: "partition.thickness", from: "rule", source: "rule_of_thumb", value: 127 },
      ]),
      "w-within-tol": makeWall("w-within-tol", 3000, 127.4, [
        { field: "thickness", key: "partition.thickness", from: "rule", source: "rule_of_thumb", value: 127 },
      ]),
      "sp-code": {
        id: "sp-code",
        kind: "space",
        levelId: "L1",
        number: "101",
        name: "Classroom",
        bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }, { x: 0, y: 3000 }] },
        use: { libraryId: "builtin:space-uses", useId: "classroom_9_plus", name: "Classrooms" },
        values: { [STARTER_TRACE_KEY]: stamp([{ field: "use", key: "classroom.use", from: "rule", source: "code", cite: "IMC 2021 Table 403.3.1.1", value: "classroom_9_plus" }], "classroom") },
      } as unknown as BimElement,
      "w-basis": {
        id: "w-basis",
        kind: "wall",
        levelId: "L1",
        start: { x: 0, y: 1000 },
        end: { x: 3000, y: 1000 },
        thickness: 200,
        height: 3000,
        values: { r_value: 19, confirmed_param: 42 },
        valueBasis: {
          r_value: { maturity: "assumed", source: { kind: "agent", ref: "envelope.default_r" } },
          confirmed_param: { maturity: "selected", source: { kind: "person", ref: "spec" } },
        },
      } as unknown as BimElement,
      "w-corrupt": wall("w-corrupt", 3000, { [STARTER_TRACE_KEY]: "{bad" }),
    });

    const report = checkUnconfirmedStarterValues(m);
    expect(report.items.map((i) => [i.elementId, i.starter, i.field, i.key, i.source, i.basis.maturity])).toEqual([
      ["w-basis", null, "r_value", "envelope.default_r", "value_basis", "assumed"],
      ["w-default", "housing_unit", "thickness", "partition.thickness", "rule_of_thumb", "assumed"],
      ["w-within-tol", "housing_unit", "thickness", "partition.thickness", "rule_of_thumb", "assumed"],
    ]);
    expect(report.problems).toEqual([{ elementId: "w-corrupt", problem: "its starter trace isn't valid JSON" }]);
    expect(report.totals).toEqual({
      total: 3,
      elements: 3,
      byStarter: { "(none)": 1, housing_unit: 2 },
      bySource: { rule_of_thumb: 2, value_basis: 1 },
      byMaturity: { assumed: 3 },
    });

    // Filtering by starter keeps only that starter's elements.
    const onlyHousing = checkUnconfirmedStarterValues(m, { starter: "housing_unit" });
    expect(onlyHousing.items.map((i) => i.elementId)).toEqual(["w-default", "w-within-tol"]);

    // Expanding sources includes firm and code defaults when requested.
    const allSources = checkUnconfirmedStarterValues(m, { sources: ["rule_of_thumb", "firm", "code"], includeValueBasis: false });
    expect(allSources.items.map((i) => [i.elementId, i.source])).toEqual([
      ["sp-code", "code"],
      ["w-default", "firm"],
      ["w-default", "rule_of_thumb"],
      ["w-within-tol", "rule_of_thumb"],
    ]);

    expect(() => checkUnconfirmedStarterValues(m, { starter: "" })).toThrow(/isn't a starter name/);
    expect(() => checkUnconfirmedStarterValues(m, { sources: ["guess" as never] })).toThrow(/Unknown starter source/);
  });

  it("starter-assumed-values lint rule is offByDefault and reports unconfirmed values when enabled", () => {
    expect(starterAssumedValuesRule.offByDefault).toBe(true);
    const m = modelOf({
      "w-rot": makeWall("w-rot", 3000, 127, [
        { field: "height", key: "unit.wall_height", from: "rule", source: "firm", value: 3000 },
        { field: "thickness", key: "partition.thickness", from: "rule", source: "rule_of_thumb", value: 127 },
      ]),
      "w-edited": makeWall("w-edited", 3000, 150, [
        { field: "thickness", key: "partition.thickness", from: "rule", source: "rule_of_thumb", value: 127 },
      ]),
    });

    const engine = new LintEngine([starterAssumedValuesRule]);
    engine.build(m);

    // Off in both default and issue rulesets unless opted in.
    expect(engine.check({ config: DEFAULT_LINT_CONFIG })).toEqual([]);
    expect(engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } })).toEqual([]);

    // Fires when explicitly requested via onlyRules or enabled via rule_overrides.
    const viaOnly = engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [STARTER_ASSUMED_VALUES_RULE] });
    expect(viaOnly).toHaveLength(1);
    expect(viaOnly[0]).toMatchObject({
      rule: STARTER_ASSUMED_VALUES_RULE,
      severity: "warning",
      elementIds: ["w-rot"],
      subject: "thickness:partition.thickness",
    });

    const viaOverride = engine.check({
      config: { ...DEFAULT_LINT_CONFIG, rule_overrides: { [STARTER_ASSUMED_VALUES_RULE]: { enabled: true } } },
    });
    expect(viaOverride).toHaveLength(1);
    expect(viaOverride[0]?.elementIds).toEqual(["w-rot"]);
  });
});
