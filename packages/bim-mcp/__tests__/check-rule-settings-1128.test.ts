/**
 * @jest-environment node
 *
 * Check rule settings through the core tools (#1128, item 10): a script lists
 * the rules, stages a project setting with `checks.configureRules`, the
 * preview shows the one record it would save and saves nothing, the apply
 * waits for the person, a declined apply lands nothing, and after an approved
 * apply a fresh client's check runs with the setting, whatever its reads name.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LINT_SETTINGS_FIRM_ID, LINT_SETTINGS_PROJECT_ID, type ModelState } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { CORE_TOOLS, LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { localToolPacks } from "@permitzip/bim-mcp-packs";
import { runExample } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const text = content.map((c) => c.text ?? "").join("\n");
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

const script = (body: string, reads = "{ levels: true }") => [
  'import { checks, defineScript } from "@permitzip/bim-script";',
  "export default defineScript({",
  '  kind: "layout",',
  `  reads: ${reads},`,
  "  parameters: {},",
  "  run(ctx) {",
  body,
  "  },",
  "});",
  "",
].join("\n");

const SET = script([
  '    const set = checks.configureRules(ctx, { rules: { "clash-soft": { severity: "error" }, "equipment-requirements-drift": { params: { numericRelativeTolerance: 0.05 } } }, note: "Sample standard" });',
  '    ctx.report("set", { changed: set.changed, rules: set.rules.map((r) => ({ id: r.id, severity: r.severity, setBy: r.setBy, values: Object.fromEntries(r.parameters.map((p) => [p.name, p.value])) })) });',
].join("\n"));

const LIST = script([
  '    const rules = checks.rules(ctx);',
  '    const soft = rules.find((r) => r.id === "clash-soft");',
  '    const drift = rules.find((r) => r.id === "equipment-requirements-drift");',
  '    ctx.report("rules", { total: rules.length, changed: checks.rules(ctx, { changedOnly: true }).map((r) => r.id), soft, tolerance: drift?.parameters.find((p) => p.name === "numericRelativeTolerance") });',
].join("\n"));

const reported = (answer: Body, label: string): unknown => (answer.report as { label: string; value: unknown }[] | undefined)?.find((r) => r.label === label)?.value;

describe("check rule settings through the core tools (#1128)", () => {
  let models: LocalModelServer;
  let answer: "approve" | "decline" = "approve";
  const asked: string[] = [];

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    await models.seed(starterModel("rules-demo"));
  });
  afterAll(() => models.close());

  async function connect(): Promise<{ client: Client; call: (name: string, args: Body) => Promise<Body> }> {
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "ask" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const client = new Client({ name: "rule-settings", version: "1.0.0" }, { capabilities: { elicitation: {} } });
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      asked.push(request.params.message);
      return answer === "approve" ? { action: "accept", content: { approve: true } } : { action: "decline" };
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return { client, call: async (name, args) => bodyOf(await client.callTool({ name, arguments: args })) };
  }

  const head = async (): Promise<ModelState> => {
    const model = await models.head("rules-demo");
    if (!model) throw new Error("no model");
    return model;
  };

  it("adds no tool: the core pack is unchanged", async () => {
    const { client } = await connect();
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual([...CORE_TOOLS]);
    await client.close();
  });

  it("lists every rule as shipped on a model with no settings", async () => {
    const { client, call } = await connect();
    const listed = await call("bim_run_script", { model_id: "rules-demo", script: { source: LIST } });
    expect(listed.status).toBe("reported");
    expect(reported(listed, "rules")).toMatchObject({
      changed: [],
      soft: { id: "clash-soft", pack: "coordination", source: "kernel", version: expect.any(Number), defaultSeverity: "warning", severity: "warning", setBy: [], title: expect.any(String) },
      tolerance: { name: "numericRelativeTolerance", type: "number", default: 0.0001, value: 0.0001, overridden: false, unit: "ratio", description: expect.any(String) },
    });
    expect((reported(listed, "rules") as { total: number }).total).toBeGreaterThan(100);
    await client.close();
  });

  it("previews the change as one record and saves nothing; a declined apply lands nothing", async () => {
    const { client, call } = await connect();
    const before = await head();
    expect((await call("bim_check_output", { model_id: "rules-demo", script: { source: SET } })).findings).toEqual([]);
    const preview = await call("bim_run_script", { model_id: "rules-demo", script: { source: SET } });
    expect(preview).toMatchObject({ status: "previewed", kind: "edits", changes: { creates: 1, edits: 0, deletes: 0 } });
    // The preview already shows the rules as they would apply.
    expect(reported(preview, "set")).toEqual({
      changed: ["clash-soft", "equipment-requirements-drift"],
      rules: [
        { id: "clash-soft", severity: "error", setBy: ["project"], values: {} },
        { id: "equipment-requirements-drift", severity: "warning", setBy: ["project"], values: { numericRelativeTolerance: 0.05, numericAbsoluteTolerance: 0.000001, loadParameterKeys: [] } },
      ],
    });
    expect(await head()).toEqual(before);

    answer = "decline";
    asked.length = 0;
    const declined = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(declined).toMatchObject({ status: "not_approved", nothing_changed: true });
    expect(asked).toHaveLength(1);
    expect(await head()).toEqual(before);
    expect(before.elements[LINT_SETTINGS_PROJECT_ID]).toBeUndefined();
    await client.close();
  });

  it("saves after the person approves, and a fresh client reads the setting back with reads that name no catalog record", async () => {
    answer = "approve";
    const first = await connect();
    const preview = await first.call("bim_run_script", { model_id: "rules-demo", script: { source: SET } });
    const applied = await first.call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(applied).toMatchObject({ status: "saved" });
    await first.client.close();

    const saved = await head();
    expect(saved.elements[LINT_SETTINGS_PROJECT_ID]).toMatchObject({
      kind: "service_catalog",
      entry: { type: "lint_settings", name: "Project", note: "Sample standard", rules: { "clash-soft": { severity: "error" }, "equipment-requirements-drift": { params: { numericRelativeTolerance: 0.05 } } } },
    });
    expect(saved.elements[LINT_SETTINGS_FIRM_ID]).toBeUndefined();

    const fresh = await connect();
    const listed = await fresh.call("bim_run_script", { model_id: "rules-demo", script: { source: LIST } });
    expect(reported(listed, "rules")).toMatchObject({
      changed: ["clash-soft", "equipment-requirements-drift"],
      soft: { severity: "error", defaultSeverity: "warning", setBy: ["project"] },
      tolerance: { default: 0.0001, value: 0.05, overridden: true },
    });
    // Staging the same settings again changes nothing, so there is nothing to approve.
    const again = await fresh.call("bim_run_script", { model_id: "rules-demo", script: { source: SET } });
    expect(again.status).toBe("reported");
    expect(reported(again, "set")).toMatchObject({ changed: [] });
    await fresh.client.close();
  });

  it("reports no named rules for an explicit empty replacement and leaves the saved layer untouched in preview", async () => {
    const { client, call } = await connect();
    try {
      const before = await head();
      const source = script('    const cleared = checks.configureRules(ctx, { rules: {}, replace: true }); ctx.report("count", cleared.rules.length);');
      const result = await call("bim_run_script", { model_id: "rules-demo", script: { source } });
      expect(reported(result, "count")).toBe(0);
      expect((await head()).revision).toBe(before.revision);
    } finally {
      await client.close();
    }
  });

  it("refuses a text replacement flag before a script can stage removal of stored settings", async () => {
    const { client, call } = await connect();
    try {
      const source = script('    checks.configureRules(ctx, { rules: {}, replace: "false" });');
      const result = await call("bim_run_script", { model_id: "rules-demo", script: { source } });
      expect(result.apply_with).toBeUndefined();
      expect(JSON.stringify(result)).toContain("replace must be true or false");
    } finally {
      await client.close();
    }
  });

  it("refuses a rule the model doesn't run and a parameter the rule doesn't declare, in words, before anything is staged", async () => {
    const { client, call } = await connect();
    const unknownRule = await call("bim_run_script", { model_id: "rules-demo", script: { source: script('    checks.configureRules(ctx, { rules: { "clash-sof": { severity: "error" } } });') } });
    expect(JSON.stringify(unknownRule)).toMatch(/this model runs no rule \\"clash-sof\\" \(did you mean clash-soft\?\)/);
    const unknownParam = await call("bim_run_script", { model_id: "rules-demo", script: { source: script('    checks.configureRules(ctx, { rules: { "clash-soft": { params: { gapIn: 2 } } } });') } });
    expect(JSON.stringify(unknownParam)).toMatch(/clash-soft has no parameter \\"gapIn\\" \(it takes none\)/);
    const outOfRange = await call("bim_run_script", { model_id: "rules-demo", script: { source: script('    checks.configureRules(ctx, { rules: { "equipment-requirements-drift": { params: { numericRelativeTolerance: 4 } } } });') } });
    expect(JSON.stringify(outOfRange)).toMatch(/numericRelativeTolerance can't be more than 1 ratio; 4 was given/);
    for (const answerBody of [unknownRule, unknownParam, outOfRange]) expect(answerBody.status).not.toBe("previewed");
    await client.close();
  });

  it("the firm layer sits under the project's, and null removes a layer's setting", async () => {
    answer = "approve";
    const { client, call } = await connect();
    const firm = script([
      '    checks.configureRules(ctx, { layer: "firm", rules: { "clash-soft": { severity: "info", enabled: false }, "clash-hard": { severity: "warning" } } });',
      '    const after = checks.rules(ctx, { ids: ["clash-soft", "clash-hard"] });',
      '    ctx.report("after", after.map((r) => ({ id: r.id, severity: r.severity, enabled: r.enabled, setBy: r.setBy })));',
    ].join("\n"));
    const preview = await call("bim_run_script", { model_id: "rules-demo", script: { source: firm } });
    // The project's severity wins for clash-soft; the firm's "off" still applies because the project says nothing about it.
    expect(reported(preview, "after")).toEqual([
      { id: "clash-hard", severity: "warning", enabled: true, setBy: ["firm"] },
      { id: "clash-soft", severity: "error", enabled: false, setBy: ["firm", "project"] },
    ]);
    expect(await call("bim_apply_output", (preview.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });

    const clear = script([
      '    const set = checks.configureRules(ctx, { layer: "firm", rules: { "clash-soft": null, "clash-hard": null } });',
      '    ctx.report("cleared", { changed: set.changed, rules: set.rules.map((r) => ({ id: r.id, severity: r.severity, enabled: r.enabled, setBy: r.setBy })) });',
    ].join("\n"));
    const cleared = await call("bim_run_script", { model_id: "rules-demo", script: { source: clear } });
    expect(reported(cleared, "cleared")).toEqual({
      changed: ["clash-hard", "clash-soft"],
      rules: [
        { id: "clash-hard", severity: "error", enabled: true, setBy: [] },
        { id: "clash-soft", severity: "error", enabled: true, setBy: ["project"] },
      ],
    });
    await client.close();
  });

  it("reports each skipped rule once when repeated checks expand from coordination to issue", async () => {
    const { client, call } = await connect();
    try {
      const before = await head();
      const source = script([
        '    checks.configureRules(ctx, { rules: { "clash-soft": { enabled: false }, "trap-arm-length": { enabled: false, note: "Sample variance V-12" } } });',
        '    checks.clashes(ctx, { ruleset: "coordination" });',
        '    checks.clashes(ctx, { ruleset: "coordination" });',
        '    checks.clashes(ctx, { ruleset: "issue" });',
        '    checks.clashes(ctx, { ruleset: "issue" });',
      ].join("\n"), "{ all: true }");
      const preview = await call("bim_run_script", { model_id: "rules-demo", script: { source } });
      expect(preview.status).toBe("previewed");
      const reports = preview.report as { label: string; value: unknown }[];
      expect(reports.filter((row) => row.label === "Rules the stored settings turned off").map((row) => row.value)).toEqual([
        [expect.objectContaining({ rule: "clash-soft", setBy: "project" })],
        [expect.objectContaining({ rule: "trap-arm-length", setBy: "project", note: "Sample variance V-12" })],
      ]);
      expect((await head()).revision).toBe(before.revision);
    } finally {
      await client.close();
    }
  });

  it("a departure is visible: a check lists the rules stored settings turned off, and turning off a clause rule needs a reason", async () => {
    answer = "approve";
    const { client, call } = await connect();
    // A rule that cites a code clause can't be turned off without saying why.
    const bare = await call("bim_run_script", { model_id: "rules-demo", script: { source: script('    checks.configureRules(ctx, { rules: { "trap-arm-length": { enabled: false } } });') } });
    expect(bare.status).not.toBe("previewed");
    expect(JSON.stringify(bare)).toMatch(/trap-arm-length checks a code clause .* needs a note saying why/);

    const set = script([
      '    ctx.note({ publicNote: "QC: departures are listed." });',
      '    checks.configureRules(ctx, { rules: { "trap-arm-length": { enabled: false, note: "Variance V-12 from the plumbing official" }, "clash-hard": { severity: "warning" } } });',
    ].join("\n"));
    const preview = await call("bim_run_script", { model_id: "rules-demo", script: { source: set } });
    expect(preview.status).toBe("previewed");
    expect(await call("bim_apply_output", (preview.apply_with as { args: Body }).args)).toMatchObject({ status: "saved" });

    const report = script('    ctx.report("issue", checks.clashReport(ctx, { ruleset: "issue", detail: "summary" }));\n    checks.clashes(ctx, { ruleset: "issue" });');
    const read = await call("bim_run_script", { model_id: "rules-demo", script: { source: report } });
    // An earlier test here left the firm's "off" on clash-soft, which is listed too.
    expect(reported(read, "issue")).toMatchObject({ turned_off: expect.arrayContaining([{ rule: "trap-arm-length", setBy: "project", note: "Variance V-12 from the plumbing official", title: expect.stringMatching(/IPC/) }]) });
    expect(reported(read, "Rules the stored settings turned off")).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "trap-arm-length", setBy: "project" })]));
    // Control: the coordination rule set doesn't run that rule, so nothing is listed as turned off there.
    const coordination = await call("bim_run_script", { model_id: "rules-demo", script: { source: script('    ctx.report("c", checks.clashReport(ctx, { detail: "summary" }));') } });
    expect(JSON.stringify(reported(coordination, "c"))).not.toContain("trap-arm-length");
    await client.close();
  });

  it("the opt-in bim_lint_configure tool carries a thread's own rule_overrides, where it used to drop the key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rule-settings-"));
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, packs: [localToolPacks(host, dir)], families: "all" });
    const client = new Client({ name: "rule-settings-legacy", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    try {
      const target = { project_id: "00000000-0000-4000-8000-000000000001", model_id: "rules-demo" };
      const saved = bodyOf(await client.callTool({ name: "bim_lint_configure", arguments: { ...target, rule_overrides: { "clash-hard": { enabled: false }, "clash-soft": { severity: "info" } } } }));
      expect(saved).toMatchObject({ status: "saved", settings: { rule_overrides: { "clash-hard": { enabled: false }, "clash-soft": { severity: "info" } } } });
      // A later call that names other settings keeps them.
      const kept = bodyOf(await client.callTool({ name: "bim_lint_configure", arguments: { ...target, tolerance_in: 1 } }));
      expect(kept).toMatchObject({ settings: { tolerance_in: 1, rule_overrides: { "clash-hard": { enabled: false } } } });
      // The check names the rules the model's stored settings turned off, with who and why.
      const checked = bodyOf(await client.callTool({ name: "bim_lint_check", arguments: { ...target, ruleset: "issue" } }));
      expect(checked).toMatchObject({ turned_off: expect.arrayContaining([expect.objectContaining({ rule: "trap-arm-length", setBy: "project", note: expect.any(String) })]) });
      const refused = await client.callTool({ name: "bim_lint_configure", arguments: { ...target, rule_overrides: { "clash-hard": { severity: "fatal" } } } });
      expect(JSON.stringify(refused)).toMatch(/rule_overrides/);
      expect(bodyOf(refused).status).not.toBe("saved");
    } finally {
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the example also runs on the Showcase, which already has rooms and project settings", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-rule-settings"] ?? "", { repoRoot: REPO_ROOT, modelId: "showcase-demo", start: "showcase" });
    expect(result.report?.[0]).toEqual({ label: "Label collisions before and after the project's setting", value: { before: ["warning"], after: ["error"] } });
  }, 300_000);

  it("the example runs through the core tools: the project's setting turns the collision warnings into errors", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-rule-settings"] ?? "", { repoRoot: REPO_ROOT, modelId: "check-rule-settings" });
    expect(result.label).toBe("Set a check rule's severity and a parameter for this project");
    expect(result.report).toEqual([
      { label: "Label collisions before and after the project's setting", value: { before: ["warning"], after: ["error"] } },
      { label: "Rules the project changed", value: [
        { id: "labels-collide-on-sheet", pack: "documents", defaultSeverity: "warning", severity: "error", setBy: ["project"], parameters: [] },
        { id: "equipment-requirements-drift", pack: "systems", defaultSeverity: "warning", severity: "warning", setBy: ["project"], parameters: [{ name: "numericRelativeTolerance", default: 0.0001, value: 0.02, unit: "ratio" }] },
      ] },
      // Rules are listed in the order they run.
      { label: "Rules with stored settings", value: ["labels-collide-on-sheet", "equipment-requirements-drift"] },
    ]);
    expect(result.model.elements[LINT_SETTINGS_PROJECT_ID]).toMatchObject({ entry: { type: "lint_settings", name: "Project", note: "Sample project standard" } });
  }, 120_000);
});
