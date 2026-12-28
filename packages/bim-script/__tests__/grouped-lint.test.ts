/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import type { RuleDef } from "@permitzip/bim-lint";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, checks, defineScript, evaluateClashes, evaluateClashReport, jsonBytes, routes, runScript, sliceModel, units, type GroupedLintOptions, type GroupedLintReport, type ScriptDefinition } from "../src";
import { evaluateGroupedLint } from "@permitzip/bim-lint";

const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

async function seed(): Promise<ModelState> {
  const empty: ModelState = { modelId: "lint", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "route",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const ft = units.ft;
      const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
      for (const [label, height] of [["Ground", 0], ["Upper", 15]] as const) {
        const level = building.level(ctx, { name: label, elevation: ft(height) });
        const size = routes.rect(units.in(20), units.in(12));
        routes.along(ctx, { level, domain: "duct", size, system: { id: `supply-${label}`, kind: "supply_air" }, height: ft(9), points: [at(2, 10), at(28, 10)] });
        routes.along(ctx, { level, domain: "duct", size, system: { id: `return-${label}`, kind: "return_air" }, height: ft(9), points: [at(15, 2), at(15, 18)] });
      }
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The lint fixture did not build.");
  return built;
}

async function run(model: ModelState, ids: string[], options: GroupedLintOptions): Promise<GroupedLintReport> {
  const script = defineScript({
    kind: "layout",
    reads: { ids },
    parameters: {},
    run(ctx) { ctx.report("Grouped lint findings", checks.groupedClashReport(ctx, options)); },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected an edit-capable script's reports.");
  expect(output.batches).toEqual([]);
  const result = output.report?.[0]?.value;
  if (!result) throw new Error("No grouped lint report.");
  return result as GroupedLintReport;
}

let model: ModelState;
beforeAll(async () => { model = await seed(); });

it("groups the same actual lint instances by rule and level without changing severity or findings", async () => {
  const result = await run(model, Object.keys(model.elements), { ruleset: "default" });
  const instances = evaluateClashes(model, { ruleset: "default" });
  expect(result).toMatchObject({ modelCoverage: "complete_native_model", linkedModels: "excluded", total: instances.length, omittedFindings: 0, omittedGroups: 0 });
  expect(result.groups.filter((g) => g.rule === "clash-hard").sort((a, b) => a.level.localeCompare(b.level))).toMatchObject([
    { count: 1, bySeverity: { error: 1 }, level: "Ground" },
    { count: 1, bySeverity: { error: 1 }, level: "Upper" },
  ]);
  expect(result.groups.reduce((n, g) => n + g.count, 0)).toBe(instances.length);
  for (const g of result.groups) {
    const raw = instances.filter((f) => f.rule === g.rule && f.at.level === g.level);
    expect(g.count).toBe(raw.length);
    expect(g.bySeverity).toEqual({
      error: raw.filter((f) => f.severity === "error").length,
      warning: raw.filter((f) => f.severity === "warning").length,
      info: raw.filter((f) => f.severity === "info").length,
    });
    expect(g.sample?.id).toBe(raw[0]?.id);
  }
});

it("reports a stored rule as disabled until the project restores it, even with targets", async () => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const report = (label: string) => {
        const result = checks.groupedClashReport(ctx);
        ctx.report(label, {
          coverage: result.coverage.rules.find((r) => r.rule === "clash-hard"),
          findings: result.groups.filter((g) => g.rule === "clash-hard").length,
        });
      };
      checks.configureRules(ctx, { layer: "firm", rules: { "clash-hard": { enabled: false } } });
      report("Firm disabled");
      checks.configureRules(ctx, { layer: "project", rules: { "clash-hard": { enabled: true } } });
      report("Project restored");
    },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected settings edits.");
  expect(output.report).toMatchObject([
    { value: { coverage: { status: "skipped", reason: "disabled" }, findings: 0 } },
    { value: { coverage: { status: "checked", subjects: 4 }, findings: 2 } },
  ]);
});

it("distinguishes actual invocations from skipped and unavailable rules", async () => {
  const result = await run(model, Object.keys(model.elements), { skipRules: ["clash-hard"] });
  expect(result.groups.some((g) => g.rule === "clash-hard")).toBe(false);
  const check = (rule: string) => result.coverage.rules.find((r) => r.rule === rule);
  expect(check("clash-hard")).toMatchObject({ status: "skipped", reason: "disabled" });
  expect(check("clash-soft")).toMatchObject({ status: "checked", subjects: 4 });
  expect(result.coverage.rules.some((r) => r.status === "skipped" && r.reason === "outside_ruleset")).toBe(true);
  expect(result.coverage.rules.some((r) => r.status === "skipped" && r.reason === "no_targets")).toBe(true);
  expect(result.coverage.unsupported).toBeGreaterThan(0);
  expect(result.coverage.rules.some((r) => r.status === "unsupported" && r.reason.includes("ceiling"))).toBe(true);
  expect(result.coverage.checked + result.coverage.skipped + result.coverage.unsupported)
    .toBe(result.coverage.rules.length + result.coverage.omittedRules);
});

it("never labels an incomplete script slice a complete model", async () => {
  const selected = Object.values(model.elements).find((el) => el.kind === "run_segment")?.id;
  if (!selected) throw new Error("No run fixture.");
  const result = await run(model, [selected], {});
  expect(result.modelCoverage).toBe("script_slice_only");
  expect(result.linkedModels).toBe("excluded");
  expect(result.groups.some((g) => g.rule === "clash-hard")).toBe(false);
});

it("keeps exact counts when detailed groups and rule evidence do not fit", () => {
  const rules: RuleDef[] = Array.from({ length: 60 }, (_, i) => ({
    id: `group-${i}`, version: 1, pack: "coordination", scope: "element", kinds: ["run_segment"],
    title: "Test", severity: "warning",
    run(ctx, el) {
      ctx.emit({ rule: `group-${i}`, severity: "warning", elementIds: [el.id], at: { level: ctx.levelNameOf(el), x_ft: 0, y_ft: 0, z_ft: 0 }, message: "Warning".repeat(12) });
    },
  }));
  rules.push({
    id: "unsupported-long-reason", version: 1, pack: "coordination", scope: "element", title: "Not available", severity: "info",
    available: () => "😀".repeat(5000), run() { throw new Error("Unavailable rule ran."); },
  });
  const report = evaluateGroupedLint(model, {}, true, rules);
  expect(report.total).toBe(240);
  expect(report.groups.length).toBeLessThan(120);
  expect(report.groups.length + report.omittedGroups).toBe(120);
  expect(report.omittedFindings + report.groups.reduce((sum, group) => sum + group.count, 0)).toBe(240);
  expect(report.coverage).toMatchObject({ checked: 60, unsupported: 1, skipped: 0 });
  expect(report.coverage.rules.length + report.coverage.omittedRules).toBe(61);
  expect(jsonBytes([{ label: "Grouped lint findings", value: report }])).toBeLessThan(16 * 1024);
});

describe("a document check that crashes (#1465)", () => {
  const doc = { version: 0, authoredRev: {}, partition: { level: "project", zone: "documents", discipline: "mechanical" } };
  const schedule = (id: string, props: object) => ({ ...doc, id, kind: "view", name: id, viewType: "schedule", cropMin: { x: 0, y: 0 }, cropMax: { x: 1, y: 1 }, props: { schedule: props } });
  const placed = (viewId: string, x: number) => ({ ...doc, id: `vp-${viewId}`, kind: "viewport", sheetId: "s-1", viewId, center: { x, y: 150 }, size: { x: 100, y: 100 }, scale: 48 });
  const RULE = "empty-schedule-on-sheet";
  const withSchedules = (...ids: ("empty" | "broken")[]): ModelState => {
    const records = [
      { ...doc, id: "s-1", kind: "sheet", number: "M-601", title: "Schedules", viewIds: [], props: {} },
      ...ids.flatMap((id, i) => [schedule(id, id === "empty" ? { category: "plumbing_fixture", columns: [{ field: "mark" }] } : { category: "plumbing_fixture" }), placed(id, 150 + i * 200)]),
    ];
    return { ...model, elements: { ...model.elements, ...Object.fromEntries(records.map((r) => [r.id, r])) } } as ModelState;
  };
  let logged: jest.SpyInstance;
  beforeEach(() => { logged = jest.spyOn(console, "error").mockImplementation(() => undefined); });
  afterEach(() => logged.mockRestore());

  it("is counted apart from the real findings of its rule, and not as something checked", () => {
    const report = evaluateGroupedLint(withSchedules("empty", "broken"), { ruleset: "documents" }, true);
    expect(report.groups.filter((g) => g.rule === RULE)).toEqual([
      expect.objectContaining({ count: 1, sample: expect.objectContaining({ elements: ["broken"], message: expect.stringMatching(/^Schedule broken not checked for rows\. The check failed/) }) }),
      expect.objectContaining({ count: 1, sample: expect.objectContaining({ elements: ["empty"], message: expect.stringMatching(/with no rows/) }) }),
    ]);
    expect(report.coverage.rules.find((r) => r.rule === RULE)).toEqual({ rule: RULE, status: "checked", subjects: 1 });

    const only = evaluateGroupedLint(withSchedules("broken"), { ruleset: "documents" }, true);
    expect(only.coverage.rules.find((r) => r.rule === RULE)).toEqual({ rule: RULE, status: "unsupported", reason: "The check failed on everything it read" });
  });

  it("does not count plans, unplaced schedules or forms as successful row checks", () => {
    const base = withSchedules("broken");
    const unrelated = [
      { ...schedule("plan", {}), viewType: "floor_plan", props: {} },
      schedule("unplaced", { category: "plumbing_fixture", columns: [{ field: "mark" }] }),
      { ...schedule("form", {}), props: { scheduleV2: { presentation: { kind: "form" } } } },
      placed("form", 350),
    ];
    const mixed = { ...base, elements: { ...base.elements, ...Object.fromEntries(unrelated.map((r) => [r.id, r])) } } as ModelState;
    const report = evaluateGroupedLint(mixed, { ruleset: "documents" }, true);
    expect(report.coverage.rules.find((r) => r.rule === RULE)).toMatchObject({ status: "unsupported" });
    expect(report.groups.filter((g) => g.rule === RULE)).toMatchObject([{ count: 1, sample: { elements: ["broken"] } }]);
  });

  it("is named in the warning of a clash report that lists no findings", () => {
    const options = { onlyRules: [RULE], detail: "summary" } as const;
    expect(evaluateClashReport(withSchedules("empty", "broken"), options)).toMatchObject({ total: 2, shown: 0, warning: expect.stringMatching(/^Schedule broken not checked for rows\. The check failed: .+\.$/) });
    expect(evaluateClashReport(withSchedules("empty"), options).warning).toBeUndefined();
  });
});

describe("a page of one group's findings (#2351)", () => {
  /** 60 findings of one rule on Ground: one per segment, many times over. */
  const many = (repeat: number, message = "Warning", from = 0): RuleDef[] => [{
    id: "many", version: 1, pack: "coordination", scope: "element", kinds: ["run_segment"], title: "Test", severity: "warning",
    run(ctx, el) {
      for (let i = from; i < repeat; i++) ctx.emit({ rule: "many", severity: "warning", elementIds: [el.id, `copy-${String(i).padStart(2, "0")}`], at: { level: ctx.levelNameOf(el), x_ft: 0, y_ft: 0, z_ft: 0 }, message });
    },
  }];
  const pageOf = (report: GroupedLintReport) => {
    if (report.page?.status !== "available") throw new Error(`Expected a page, got ${JSON.stringify(report.page)}`);
    return report.page;
  };

  it("returns two complete pages from one rule pass and preserves both cursors", () => {
    const rules = many(6);
    const rule = rules[0]!;
    const spy = jest.spyOn(rule, "run");
    const request = { group: { rule: "many", level: "Ground" }, limit: 2 };
    const ordinary = evaluateGroupedLint(model, { page: request }, true, rules);
    expect(ordinary.nextPage).toBeUndefined();
    const visits = spy.mock.calls.length;
    expect(visits).toBeGreaterThan(0);
    spy.mockClear();
    const result = evaluateGroupedLint(model, { page: { ...request, includeNext: true } }, true, rules);
    expect(spy).toHaveBeenCalledTimes(visits);
    const first = pageOf(ordinary);
    const second = pageOf(evaluateGroupedLint(model, { page: { ...request, after: first.next! } }, true, rules));
    expect(result).toEqual({ ...ordinary, nextPage: second });
    const third = pageOf(evaluateGroupedLint(model, { page: { ...request, after: second.next! } }, true, rules));
    expect(third.offset).toBe(4);
    const stale = evaluateGroupedLint({ ...model, revision: (model.revision + 1) as Revision }, { page: { ...request, includeNext: true, after: first.next! } }, true, rules);
    expect(stale.page).toMatchObject({ status: "stale_cursor", reason: "model_changed" });
    expect(stale.nextPage).toBeUndefined();
    spy.mockRestore();
  });

  it("leaves continuation to the cursor when two full pages would exceed the byte budget", () => {
    const rules = many(6, "A".repeat(1050));
    const request = { group: { rule: "many", level: "Ground" }, limit: 2, includeNext: true };
    const report = evaluateGroupedLint(model, { page: request }, true, rules);
    const first = pageOf(report);
    expect(first.findings).toHaveLength(2);
    expect(report.nextPage).toBeUndefined();
    const second = pageOf(evaluateGroupedLint(model, { page: { ...request, after: first.next! } }, true, rules));
    expect(second.offset).toBe(2);
    expect(second.findings).toHaveLength(2);
    expect(jsonBytes({ page: first, nextPage: second })).toBeGreaterThan(4_000);
  });

  it("pins a page to its model and accepts an exact level id", () => {
    const rules = many(3);
    const group = { rule: "many", level: "Ground" };
    const first = pageOf(evaluateGroupedLint(model, { page: { group, limit: 2 } }, true, rules));
    const level = Object.values(model.elements).find(e => e.kind === "level" && e.name === "Ground");
    if (!level || !first.next) throw new Error("Missing level or page");
    expect(pageOf(evaluateGroupedLint(model, { page: { group: { ...group, level: level.id }, limit: 2 } }, true, rules))).toEqual(first);
    const page = { group, after: first.next };
    expect(pageOf(evaluateGroupedLint({ ...model }, { page }, true, rules)).offset).toBe(2);
    expect(evaluateGroupedLint({ ...model, modelId: model.modelId + "-copy" }, { page }, true, rules).page).toMatchObject({ status: "stale_cursor" });
  });

  it("reads every finding once, in the engine's order, page after page, and the last page has no next", () => {
    const rules = many(15);
    const whole = evaluateGroupedLint(model, {}, true, rules);
    const group = { rule: "many", level: "Ground" };
    const expected = whole.groups.find((g) => g.rule === "many" && g.level === "Ground")?.count;
    expect(expected).toBe(30);
    const seen: string[] = [];
    let after: NonNullable<ReturnType<typeof pageOf>["next"]> | undefined;
    let pages = 0;
    do {
      const page = pageOf(evaluateGroupedLint(model, { page: { group, limit: 7, ...(after ? { after } : {}) } }, true, rules));
      expect(page).toMatchObject({ total: 30, offset: seen.length, revision: model.revision });
      expect(page.findings.length).toBeLessThanOrEqual(7);
      expect(page.findings.every((f) => f.rule === "many" && f.level === "Ground")).toBe(true);
      seen.push(...page.findings.map((f) => f.id));
      after = page.next;
      pages++;
      if (!after) expect(seen).toHaveLength(30);
    } while (after);
    expect(pages).toBe(5);
    expect(new Set(seen).size).toBe(30);
    // The same order as the page with no group, filtered to the group.
    const all: string[] = [];
    for (let next: ReturnType<typeof pageOf>["next"], first = true; first || next; first = false) {
      const page = pageOf(evaluateGroupedLint(model, { page: { limit: 50, ...(next ? { after: next } : {}) } }, true, rules));
      all.push(...page.findings.filter((f) => f.level === "Ground").map((f) => f.id));
      next = page.next;
    }
    expect(all).toEqual(seen);
  });

  it("gives the same page after the model is serialized, reloaded and read in another order", async () => {
    const ids = Object.keys(model.elements);
    const first = (await run(model, ids, { ruleset: "default", page: { limit: 1 } })).page;
    if (first?.status !== "available" || !first.next) throw new Error("Missing first page.");
    const reloaded = JSON.parse(JSON.stringify(model)) as ModelState;
    expect((await run(reloaded, [...ids].reverse(), { ruleset: "default", page: { limit: 1 } })).page).toEqual(first);
    const second = (await run(reloaded, ids, { ruleset: "default", page: { limit: 1, after: first.next } })).page;
    if (second?.status !== "available") throw new Error("Missing next page.");
    const expected = evaluateClashes(model, { ruleset: "default" });
    expect([...first.findings, ...second.findings].map((f) => f.id)).toEqual(expected.slice(0, 2).map((f) => f.id));
    expect(second.offset).toBe(1);
  });

  it("refuses a cursor from another revision, a changed list, or one past the end, instead of a shifted page", () => {
    const rules = many(3);
    const group = { rule: "many", level: "Ground" };
    const first = pageOf(evaluateGroupedLint(model, { page: { group, limit: 2 } }, true, rules));
    const cursor = first.next!;
    expect(cursor).toEqual({ revision: model.revision, offset: 2, lastId: first.findings[1]!.id, listDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const same = pageOf(evaluateGroupedLint(model, { page: { group, after: cursor } }, true, rules));
    expect(same.offset).toBe(2);
    // Replacing just the first ID in the group keeps the boundary and row count intact.
    const replacement: RuleDef[] = [{ ...rules[0]!, run(ctx, el) {
      for (let i = 0; i < 3; i++) {
        const ids = [el.id, `copy-${String(i).padStart(2, "0")}`];
        if (first.findings[0]!.elements.every((id) => ids.includes(id))) ids[1] = "copy-00-alternate";
        ctx.emit({ rule: "many", severity: "warning", elementIds: ids, at: { level: ctx.levelNameOf(el), x_ft: 0, y_ft: 0, z_ft: 0 }, message: "Warning" });
      }
    } }];
    const changed = pageOf(evaluateGroupedLint(model, { page: { group, limit: 2 } }, true, replacement));
    expect(changed.total).toBe(first.total);
    expect(changed.findings[0]!.id).not.toBe(first.findings[0]!.id);
    expect(changed.next!.lastId).toBe(cursor.lastId);
    expect(evaluateGroupedLint(model, { page: { group, after: cursor } }, true, replacement).page)
      .toMatchObject({ status: "stale_cursor", reason: "list_changed" });
    expect(evaluateGroupedLint({ ...model, revision: (model.revision + 1) as Revision }, { page: { group, after: cursor } }, true, rules).page)
      .toEqual({ status: "stale_cursor", reason: "model_changed", revision: model.revision + 1 });
    expect(evaluateGroupedLint(model, { page: { group: { rule: "many", level: "Upper" }, after: cursor } }, true, rules).page)
      .toMatchObject({ status: "stale_cursor", reason: "list_changed" });
    // A finding before the cursor is gone (the script edited the model): the list moved under it.
    const fewer = many(3, "Warning", 1);
    expect(evaluateGroupedLint(model, { page: { group, after: cursor } }, true, fewer).page).toMatchObject({ status: "stale_cursor", reason: "list_changed" });
    const last = pageOf(evaluateGroupedLint(model, { page: { group, limit: 6 } }, true, rules));
    expect(last.findings).toHaveLength(6);
    expect(last).not.toHaveProperty("next");
    expect(evaluateGroupedLint(model, { page: { group, after: { ...cursor, offset: 6, lastId: last.findings[5]!.id } } }, true, rules).page)
      .toMatchObject({ status: "stale_cursor", reason: "past_end" });
    expect(evaluateGroupedLint(model, { page: { group, after: { ...cursor, offset: 99 } } }, true, rules).page)
      .toMatchObject({ status: "stale_cursor", reason: "list_changed" });
  });

  it("returns an empty first page for a known rule with nothing on that level, and refuses an unknown rule or level", async () => {
    const rules = many(1);
    expect(evaluateGroupedLint(model, { skipRules: ["many"], page: { group: { rule: "many", level: "Ground" } } }, true, rules).page)
      .toEqual({ status: "available", total: 0, offset: 0, revision: model.revision, findings: [] });
    expect(() => evaluateGroupedLint(model, { page: { group: { rule: "mnay", level: "Ground" } } }, true, rules)).toThrow(/No lint rule is called "mnay"/);
    expect(() => evaluateGroupedLint(model, { page: { group: { rule: "many", level: "Gruond" } } }, true, rules)).toThrow(/No level is called "Gruond"; the levels are "Ground", "Upper"/);
    const ids = Object.keys(model.elements);
    await expect(run(model, ids, { page: { group: { rule: "clash-hard", level: "Level 9" } } })).rejects.toThrow(/checks\.groupedClashReport: No level is called "Level 9"/);
  });

  it("refuses a page size, cursor, key or budget it does not take", () => {
    const rules = many(1);
    for (const limit of [0, 51, 2.5, Number.NaN]) {
      expect(() => evaluateGroupedLint(model, { page: { limit } }, true, rules)).toThrow(/page\.limit is a whole number from 1 to 50/);
    }
    expect(() => evaluateGroupedLint(model, { page: { after: { revision: 0, offset: 0, lastId: "x", listDigest: "a".repeat(64) } } }, true, rules)).toThrow(/page\.after is the `next`/);
    expect(() => evaluateGroupedLint(model, { page: { offset: 3 } as never }, true, rules)).toThrow(/page takes group, limit, after and includeNext\. offset isn't one of them/);
    expect(() => evaluateGroupedLint(model, { page: { includeNext: "yes" } as never }, true, rules)).toThrow(/page\.includeNext must be true or false/);
    for (const budgetMs of [0, -1, 10_001, Number.POSITIVE_INFINITY]) {
      expect(() => evaluateGroupedLint(model, { budgetMs }, true, rules)).toThrow(/budgetMs is a time in milliseconds/);
    }
  });

  it("stops a page before about 4 KB of rows, and carries on from there", () => {
    const rules = many(15, "Long message. ".repeat(12));
    const group = { rule: "many", level: "Ground" };
    const first = pageOf(evaluateGroupedLint(model, { page: { group, limit: 50 } }, true, rules));
    expect(first.findings.length).toBeLessThan(30);
    expect(first.next?.offset).toBe(first.findings.length);
    expect(jsonBytes(first.findings)).toBeLessThanOrEqual(4_000);
    const report = evaluateGroupedLint(model, { page: { group, limit: 50, after: first.next! } }, true, rules);
    expect(pageOf(report).offset).toBe(first.findings.length);
    expect(jsonBytes([{ label: "Grouped lint findings", value: report }])).toBeLessThan(16 * 1024);
  });

  it("names a finding too large for any page, and its next skips it", () => {
    const rules: RuleDef[] = [{
      id: "too-many-ids", version: 1, pack: "coordination", scope: "element", kinds: ["run_segment"], title: "Test", severity: "warning",
      run(ctx, el) {
        const huge = el.id === Object.values(model.elements).find((e) => e.kind === "run_segment")?.id;
        ctx.emit({ rule: "too-many-ids", severity: "warning", elementIds: huge ? Array.from({ length: 140 }, (_, i) => `synthetic-long-element-id-${i}`) : [el.id],
          at: { level: "Ground", x_ft: 0, y_ft: 0, z_ft: 0 }, message: huge ? "Too many ids to fit" : "Fits" });
      },
    }];
    // Read every page: the rows that fit are listed, the one that cannot is named, and nothing is stepped over.
    const listed: string[] = [];
    const oversized: string[] = [];
    let after: NonNullable<ReturnType<typeof pageOf>["next"]> | undefined;
    do {
      const report = evaluateGroupedLint(model, { page: { limit: 50, ...(after ? { after } : {}) } }, true, rules);
      expect(jsonBytes(report)).toBeLessThan(16 * 1024);
      const page = report.page;
      if (page?.status === "oversized_finding") {
        expect(page).toMatchObject({ total: 4, offset: listed.length + oversized.length, findingId: expect.stringMatching(/^too-many-ids:/) });
        oversized.push(page.findingId);
        after = page.next;
      } else {
        const rows = pageOf(report);
        listed.push(...rows.findings.map((f) => f.id));
        after = rows.next;
      }
    } while (after);
    expect(oversized).toHaveLength(1);
    expect(listed).toHaveLength(3);
    expect(listed).not.toContain(oversized[0]);
  });

  it("says the time budget ran out instead of returning a short page that looks complete", () => {
    const clock = jest.spyOn(performance, "now");
    let time = 0;
    clock.mockImplementation(() => time += 5);
    try {
      expect(evaluateGroupedLint(model, { budgetMs: 11, page: { group: { rule: "clash-hard", level: "Ground" } } }, true)).toMatchObject({
        evaluation: "time_budget_exceeded", total: null, groups: [], page: { status: "time_budget_exceeded" }, coverage: { checked: 0 },
      });
    } finally { clock.mockRestore(); }
    expect(evaluateGroupedLint(model, { budgetMs: 10_000 }, true)).toMatchObject({ evaluation: "finished", total: expect.any(Number) });
  });

  it("pages a script slice it labels as a slice, with the findings it can see", async () => {
    const selected = Object.values(model.elements).find((el) => el.kind === "run_segment")?.id;
    if (!selected) throw new Error("No run fixture.");
    const result = await run(model, [selected], { page: {} });
    expect(result).toMatchObject({ modelCoverage: "script_slice_only", page: { status: "available", offset: 0 } });
    if (result.page?.status !== "available") throw new Error("Missing page.");
    expect(result.page.total).toBe(result.total);
  });
});
