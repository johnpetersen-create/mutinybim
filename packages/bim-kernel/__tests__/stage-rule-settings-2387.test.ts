/**
 * @jest-environment node
 *
 * Issue #2387 — Firm and project rule settings per stage (author, review, issue)
 * and `requireAvailable`, enforced at the kernel catalog command layer so every
 * caller (scripts, editor, sync clients) obeys the same firm-floor invariant.
 */
import {
  CHECK_RULE_STAGES,
  DEFAULT_SETTINGS,
  LINT_SETTINGS_FIRM_ID,
  LINT_SETTINGS_PROJECT_ID,
  commandSchema,
  lintSettingsFloorProblem,
  planCommit,
  storedCheckRuleOverrides,
  type Changeset,
  type Command,
  type ModelState,
} from "../src";

class KernelModel {
  head: ModelState = {
    modelId: "kernel-stage-rules-2387",
    revision: 0 as ModelState["revision"],
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  private readonly log: Changeset[] = [];
  private seq = 0;

  try(command: Command): { ok: true; changeset: Changeset } | { ok: false; message: string } {
    this.seq += 1;
    const res = planCommit(this.head, this.log, {
      idempotencyKey: `stage-2387-${this.seq}`,
      baseRevision: this.head.revision,
      actor: { id: "user:manager", name: "Manager", kind: "human" },
      command,
    });
    if (!res.ok) return { ok: false, message: res.error.message };
    this.head = res.model;
    this.log.push(res.changeset);
    return { ok: true, changeset: res.changeset };
  }

  ok(command: Command): Changeset {
    const res = this.try(command);
    if (!res.ok) throw new Error(`Expected ${command.type} to succeed: ${res.message}`);
    return res.changeset;
  }

  saveLint(name: "Firm" | "Project", rules: Record<string, unknown>) {
    return this.try({
      type: "save_catalog_entry",
      entry: { type: "lint_settings", name, rules },
    } as Command);
  }
}

describe("kernel lint_settings stage floors and firm-floor enforcement (#2387)", () => {
  it("validates stages (author, review, issue) and requireAvailable in commandSchema", () => {
    expect(CHECK_RULE_STAGES).toEqual(["author", "review", "issue"]);
    const parse = (rules: unknown) =>
      commandSchema.safeParse({ type: "save_catalog_entry", entry: { type: "lint_settings", name: "Firm", rules } });

    expect(parse({ "rule-a": { stages: { author: "info", review: "warning", issue: "error" }, requireAvailable: true } }).success).toBe(true);
    expect(parse({ "rule-a": { stages: { permit: "error" } } }).success).toBe(false);
    expect(parse({ "rule-a": { stages: { review: "fatal" } } }).success).toBe(false);
    expect(parse({ "rule-a": { requireAvailable: "yes" } }).success).toBe(false);
  });

  it("refuses project settings that weaken firm stage floors, disable staged/required rules, or clear requireAvailable", () => {
    const m = new KernelModel();
    expect(
      m.saveLint("Firm", {
        "rule-staged": { stages: { review: "warning", issue: "error" } },
        "rule-required": { requireAvailable: true },
        "rule-both": { stages: { issue: "warning" }, requireAvailable: true },
      }),
    ).toMatchObject({ ok: true });

    expect(storedCheckRuleOverrides(m.head.elements, "Firm")).toEqual({
      "rule-staged": { stages: { review: "warning", issue: "error" } },
      "rule-required": { requireAvailable: true },
      "rule-both": { stages: { issue: "warning" }, requireAvailable: true },
    });
    expect(m.head.elements[LINT_SETTINGS_FIRM_ID]).toBeDefined();

    // Lowering firm review floor warning -> info is refused in plain words.
    const lowerReview = m.saveLint("Project", { "rule-staged": { stages: { review: "info" } } });
    expect(lowerReview).toEqual({
      ok: false,
      message: expect.stringMatching(/rule-staged.*cannot lower.*"review".*"info".*firm.*"warning"/i),
    });

    // Lowering firm issue floor error -> warning is refused.
    const lowerIssue = m.saveLint("Project", { "rule-staged": { stages: { issue: "warning" } } });
    expect(lowerIssue).toEqual({
      ok: false,
      message: expect.stringMatching(/rule-staged.*cannot lower.*"issue".*"warning".*firm.*"error"/i),
    });

    // Disabling a firm-staged rule is refused.
    const disableStaged = m.saveLint("Project", { "rule-staged": { enabled: false } });
    expect(disableStaged).toEqual({
      ok: false,
      message: expect.stringMatching(/rule-staged.*cannot disable.*firm stage floor/i),
    });

    // Disabling a firm-required rule is refused.
    const disableRequired = m.saveLint("Project", { "rule-required": { enabled: false } });
    expect(disableRequired).toEqual({
      ok: false,
      message: expect.stringMatching(/rule-required.*cannot disable.*requireAvailable: true/i),
    });

    // Clearing requireAvailable: false below firm true is refused.
    const clearRequired = m.saveLint("Project", { "rule-required": { requireAvailable: false } });
    expect(clearRequired).toEqual({
      ok: false,
      message: expect.stringMatching(/rule-required.*cannot set requireAvailable to false.*firm/i),
    });

    // Disabling a rule with both stage floor and requireAvailable mentions both.
    const disableBoth = m.saveLint("Project", { "rule-both": { enabled: false } });
    expect(disableBoth).toEqual({
      ok: false,
      message: expect.stringMatching(/rule-both.*cannot disable.*stage floors.*requireAvailable: true/i),
    });

    // Nothing was written to Project on any refusal.
    expect(m.head.elements[LINT_SETTINGS_PROJECT_ID]).toBeUndefined();
  });

  it("allows project settings that raise firm stage floors, match them, or add floors on unset stages", () => {
    const m = new KernelModel();
    m.saveLint("Firm", {
      "rule-staged": { stages: { review: "warning", issue: "error" } },
      "rule-required": { requireAvailable: true },
    });

    const raised = m.saveLint("Project", {
      "rule-staged": { stages: { author: "info", review: "error", issue: "error" } },
      "rule-required": { stages: { review: "warning" }, requireAvailable: true },
    });
    expect(raised).toMatchObject({ ok: true });
    expect(storedCheckRuleOverrides(m.head.elements, "Project")).toEqual({
      "rule-staged": { stages: { author: "info", review: "error", issue: "error" } },
      "rule-required": { stages: { review: "warning" }, requireAvailable: true },
    });

    // Clearing project overrides (falling back to firm) succeeds.
    expect(m.saveLint("Project", {})).toMatchObject({ ok: true });
    expect(storedCheckRuleOverrides(m.head.elements, "Project")).toEqual({});
  });

  it("lintSettingsFloorProblem allows project overrides when firm sets no stages or requireAvailable", () => {
    expect(
      lintSettingsFloorProblem(
        { "rule-plain": { severity: "error" } },
        { "rule-plain": { enabled: false, severity: "info" } },
      ),
    ).toBeNull();
  });
});
