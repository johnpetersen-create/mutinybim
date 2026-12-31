/**
 * @jest-environment node
 *
 * Issue #2387 — Script kit integration tests for per-stage rule settings
 * (`author`, `review`, `issue`), firm floors that projects can raise but not lower,
 * `requireAvailable: true`, and `stage` options across `checks.*` and `bim_run_script`.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { checks, clashOptionsIssue, defineScript, runScript, searchReference, sliceModel, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "../src";
import { serverProtocol } from "@permitzip/bim-sync";
import stageRuleSettingsExample from "../examples/stage-rule-settings";

installFirstPartyAddOns();

function runCmds(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function exec(model: ModelState, script: ScriptDefinition): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:issue-2387" }));
  return { output, model: output.kind === "edits" ? runCmds(model, output.batches) : model };
}

const report = <T>(output: ScriptOutput, label: string): T => {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row "${label}"`);
  return row.value as T;
};

const emptyModel = (): ModelState => ({
  modelId: "script-stage-2387",
  revision: 0 as Revision,
  elements: {},
  connections: [],
  settings: DEFAULT_SETTINGS,
});

describe("script kit stage rule settings & firm floors (#2387)", () => {
  it("runs the stage-rule-settings worked example end-to-end", async () => {
    const { output, model } = await exec(emptyModel(), stageRuleSettingsExample);
    expect(output.kind).toBe("edits");

    const refusals = report<{ lowerStageFloor: string; clearRequireAvailable: string }>(
      output,
      "Refused project attempts to weaken firm floor",
    );
    expect(refusals.lowerStageFloor).toMatch(/cannot lower.*"review".*"info".*firm.*"warning"/i);
    expect(refusals.clearRequireAvailable).toMatch(/cannot set requireAvailable to false/i);

    const severities = report<{ omitted: string[]; author: string[]; review: string[]; issue: string[] }>(
      output,
      "Label collision severities by stage",
    );
    expect(severities.omitted).toEqual(["warning"]);
    // author floor is "info" — floor-only never lowers natural "warning".
    expect(severities.author).toEqual(["warning"]);
    expect(severities.review).toEqual(["warning"]);
    // issue floor is "error" — raises natural "warning" to "error".
    expect(severities.issue).toEqual(["error"]);

    // On empty model without ceilings, no-host with requireAvailable: true emits an error finding.
    const hostCheck = report<{ total: number; bySeverity: { error: number }; firstFinding: string | null }>(
      output,
      "Required availability check (no-host at issue stage)",
    );
    expect(hostCheck.total).toBe(1);
    expect(hostCheck.bySeverity.error).toBe(1);
    expect(hostCheck.firstFinding).toMatch(/Required rule "no-host" could not run/);

    const rules = report<Array<{ id: string; severity: string; stages?: Record<string, string>; requireAvailable?: boolean }>>(
      output,
      "Effective rules at issue stage",
    );
    expect(rules.find((r) => r.id === "labels-collide-on-sheet")).toMatchObject({
      severity: "error",
      stages: { author: "info", review: "warning", issue: "error" },
    });
    expect(rules.find((r) => r.id === "no-host")).toMatchObject({
      severity: "error",
      stages: { issue: "error" },
      requireAvailable: true,
    });

    // Fresh read-back on saved model confirms persistence and project raising succeeds.
    const verify = defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        const raised = checks.configureRules(ctx, {
          layer: "project",
          rules: { "labels-collide-on-sheet": { stages: { review: "error" } } },
        });
        ctx.report("raised", raised.rules[0]);
        ctx.report(
          "reviewAfterRaise",
          checks.clashReport(ctx, { ruleset: "documents", onlyRules: ["labels-collide-on-sheet"], stage: "review" }).by_severity,
        );
      },
    });
    const after = await exec(model, verify);
    expect(report<{ stages?: Record<string, string> }>(after.output, "raised")).toMatchObject({
      stages: { author: "info", review: "error", issue: "error" },
    });
    expect(report<{ error: number; warning: number }>(after.output, "reviewAfterRaise").error).toBeGreaterThanOrEqual(1);
  });

  it("refuses unknown stage values strictly across checks.rules, checks.clashes, checks.clashReport, checks.constructability, and clashOptionsIssue", async () => {
    expect(clashOptionsIssue({ stage: "reveiw" }, "tool")).toMatch(/stage is "author", "review" or "issue".*Did you mean stage: "review"/);
    expect(clashOptionsIssue({ stage: "author" }, "tool")).toBeNull();
    expect(clashOptionsIssue({ stage: "review" }, "script")).toBeNull();
    expect(clashOptionsIssue({ stage: "issue" }, "script")).toBeNull();

    const runBad = (fn: (ctx: ScriptContext) => void) =>
      exec(
        emptyModel(),
        defineScript({ kind: "check", reads: { all: true }, parameters: {}, run: fn }),
      );

    await expect(runBad((ctx) => void checks.rules(ctx, { stage: "permit" as never }))).rejects.toThrow(/stage is "author", "review" or "issue"/);
    await expect(runBad((ctx) => void checks.clashes(ctx, { stage: "permit" as never }))).rejects.toThrow(/stage is "author", "review" or "issue"/);
    await expect(runBad((ctx) => void checks.clashReport(ctx, { stage: "permit" as never }))).rejects.toThrow(/stage is "author", "review" or "issue"/);
    await expect(runBad((ctx) => void checks.constructability(ctx, { stage: "permit" as never }))).rejects.toThrow(/stage is "author", "review" or "issue"/);
  });

  it("discovers checks.configureRules and stage-rule-settings via searchReference", () => {
    expect(searchReference("firm floor per stage author review issue", 3).map((h) => h.name)).toContain("checks.configureRules");
    expect(searchReference("stage rule settings firm floor", 5).map((h) => h.name)).toEqual(
      expect.arrayContaining(["checks.configureRules", "stage-rule-settings"]),
    );
    expect(searchReference("requireAvailable check rule unavailable", 3).map((h) => h.name)).toContain("checks.configureRules");
  });
});
