/**
 * @jest-environment node
 *
 * Independent manager-controlled branch review submission rules (#4417):
 * - Unconfigured default asks every time (empty pattern list)
 * - Exact name & glob (*, ?) matching, never matching Main
 * - Strict pattern validation & canonicalization
 * - Main-only command with optimistic expected-value concurrency
 * - Independent of branchApprovals (unattended edits)
 * - Stripped on independentFork, drawingSetupOf, portable packages, and 3-way settings merges
 */
import {
  BRANCH_REVIEW_RULES_ON_MAIN_ONLY,
  DEFAULT_BRANCH_APPROVALS,
  DEFAULT_BRANCH_REVIEW_RULES,
  DEFAULT_SETTINGS,
  asRevision,
  branchApprovalsOf,
  branchNameMatchesReviewRules,
  branchReviewRulesOf,
  createPortableNativePackage,
  drawingSetupOf,
  executeCommand,
  independentFork,
  matchBranchPattern,
  normalizeBranchReviewPatterns,
  readModelSettings,
  writeModelSettings,
  readPortableNativePackage,
  sameBranchReviewRules,
  serializePortableNativePackage,
  threeWayMergeSettings,
  type ModelState,
} from "../src/index";

const makeModel = (modelId = "sample-model", settings = DEFAULT_SETTINGS): ModelState => ({
  modelId,
  revision: asRevision(1),
  elements: {},
  connections: [],
  settings,
});

describe("branch review submission rules (#4417)", () => {
  test("unconfigured models default to empty rules and match no branch", () => {
    expect(branchReviewRulesOf(undefined)).toEqual(DEFAULT_BRANCH_REVIEW_RULES);
    expect(branchReviewRulesOf(DEFAULT_SETTINGS)).toEqual({ autoSubmitBranches: [] });
    expect(branchNameMatchesReviewRules("agent/run-1", DEFAULT_BRANCH_REVIEW_RULES)).toBe(false);
    expect(branchNameMatchesReviewRules("Option A", undefined)).toBe(false);
  });

  test("matches exact branch names and glob patterns (* and ?) case-insensitively and never matches Main", () => {
    const rules = { autoSubmitBranches: ["agent/*", "Option ?", "Coord A", "*-draft"] };
    expect(branchNameMatchesReviewRules("agent/task-1", rules)).toBe(true);
    expect(branchNameMatchesReviewRules("AGENT/sub/deep", rules)).toBe(true);
    expect(branchNameMatchesReviewRules("option b", rules)).toBe(true);
    expect(branchNameMatchesReviewRules("Option AB", rules)).toBe(false);
    expect(branchNameMatchesReviewRules("  coord a  ", rules)).toBe(true);
    expect(branchNameMatchesReviewRules("level-2-draft", rules)).toBe(true);
    expect(branchNameMatchesReviewRules("manual-branch", rules)).toBe(false);
    // Main is never matched, even by a wildcard "*"
    expect(branchNameMatchesReviewRules("main", { autoSubmitBranches: ["*"] })).toBe(false);
    expect(branchNameMatchesReviewRules("MAIN", { autoSubmitBranches: ["*"] })).toBe(false);
    expect(branchNameMatchesReviewRules("   ", { autoSubmitBranches: ["*"] })).toBe(false);

    // Pathological repeated wildcards stay linear-time (no catastrophic backtracking)
    const start = Date.now();
    expect(matchBranchPattern("a".repeat(80) + "b", "*a*a*a*a*a*a*a*a*c")).toBe(false);
    expect(Date.now() - start).toBeLessThan(100);
  });

  test("validates and canonicalizes patterns strictly", () => {
    expect(normalizeBranchReviewPatterns(["  agent/** ", "AGENT/*", "Option ?"])).toEqual({
      ok: true,
      patterns: ["agent/*", "Option ?"],
    });
    expect(normalizeBranchReviewPatterns([""]).ok).toBe(false);
    expect(normalizeBranchReviewPatterns(["   "]).ok).toBe(false);
    expect(normalizeBranchReviewPatterns(["main"]).ok).toBe(false);
    expect(normalizeBranchReviewPatterns(["Main"]).ok).toBe(false);
    expect(normalizeBranchReviewPatterns(["bad\nname"]).ok).toBe(false);
    expect(normalizeBranchReviewPatterns(["x".repeat(81)]).ok).toBe(false);
    expect(normalizeBranchReviewPatterns(Array.from({ length: 51 }, (_, i) => `b-${i}`)).ok).toBe(false);
  });

  test("set_branch_review_rules runs on Main only, checks expected value, and stays independent of branchApprovals", () => {
    const base = makeModel();
    const onBranch = executeCommand(makeModel("sample-model~b1"), {
      type: "set_branch_review_rules",
      autoSubmitBranches: ["agent/*"],
      expected: [],
    });
    expect(onBranch).toMatchObject({ ok: false, error: { code: "forbidden", message: BRANCH_REVIEW_RULES_ON_MAIN_ONLY } });

    const set = executeCommand(base, {
      type: "set_branch_review_rules",
      autoSubmitBranches: ["agent/*", "Coord A"],
      expected: [],
    });
    if (!set.ok) throw new Error(set.error.message);
    expect(branchReviewRulesOf(set.model.settings)).toEqual({ autoSubmitBranches: ["agent/*", "Coord A"] });
    // Independent of unattended edits: branchApprovals stays "each_step"
    expect(branchApprovalsOf(set.model.settings)).toBe(DEFAULT_BRANCH_APPROVALS);

    // Stale expected value is refused as conflict
    const stale = executeCommand(set.model, {
      type: "set_branch_review_rules",
      autoSubmitBranches: [],
      expected: [],
    });
    expect(stale).toMatchObject({ ok: false, error: { code: "conflict" } });

    // No-op is refused as invalid_value
    const noop = executeCommand(set.model, {
      type: "set_branch_review_rules",
      autoSubmitBranches: ["AGENT/*", "coord a"],
      expected: ["agent/*", "Coord A"],
    });
    expect(noop).toMatchObject({ ok: false, error: { code: "invalid_value" } });

    // Changing branchApprovals does not disturb branchReviewRules
    const withEdits = executeCommand(set.model, {
      type: "set_branch_approvals",
      approvals: "none",
      expected: "each_step",
    });
    if (!withEdits.ok) throw new Error(withEdits.error.message);
    expect(branchApprovalsOf(withEdits.model.settings)).toBe("none");
    expect(branchReviewRulesOf(withEdits.model.settings)).toEqual({ autoSubmitBranches: ["agent/*", "Coord A"] });

    // Restoring to empty list works cleanly
    const cleared = executeCommand(withEdits.model, {
      type: "set_branch_review_rules",
      autoSubmitBranches: [],
      expected: ["agent/*", "Coord A"],
    });
    if (!cleared.ok) throw new Error(cleared.error.message);
    expect(branchReviewRulesOf(cleared.model.settings)).toEqual({ autoSubmitBranches: [] });
    expect(branchApprovalsOf(cleared.model.settings)).toBe("none");
    expect(sameBranchReviewRules(branchReviewRulesOf(cleared.model.settings), DEFAULT_BRANCH_REVIEW_RULES)).toBe(true);
  });

  test("merge permission requires an exact opt-in on Main and does not change auto-submission rules", () => {
    const before = makeModel("source", { ...DEFAULT_SETTINGS, branchApprovals: "none" });
    const enable = { type: "set_branch_approvals", approvals: "none_including_merges", expected: "none" } as const;
    const updated = executeCommand(before, enable);
    if (!updated.ok) throw new Error(updated.error.message);
    expect(updated.summary?.join(" ")).toContain("approving merges into Main");
    expect(branchReviewRulesOf(updated.model.settings)).toEqual(DEFAULT_BRANCH_REVIEW_RULES);
    const stored = writeModelSettings(updated.model.settings);
    expect(branchApprovalsOf(readModelSettings(JSON.stringify(stored)))).toBe("none_including_merges");
    expect(branchApprovalsOf(readModelSettings({ ...stored, branchApprovals: "unknown" }))).toBe("each_step");
    expect(executeCommand(updated.model, { ...enable, approvals: "each_step" })).toMatchObject({ ok: false, error: { code: "conflict" } });
    const revoked = { ...DEFAULT_SETTINGS, branchApprovals: "each_step" } as const;
    expect(threeWayMergeSettings(before.settings, revoked, updated.model.settings).nextSettings).toBeNull();
  });

  test("readModelSettings sanitizes stored branchReviewRules and drops malformed entries", () => {
    const read = readModelSettings({
      ...DEFAULT_SETTINGS,
      branchReviewRules: { autoSubmitBranches: ["agent/*", "main", "", "Option ?", "AGENT/*"] },
    });
    expect(branchReviewRulesOf(read)).toEqual({ autoSubmitBranches: ["agent/*", "Option ?"] });
  });

  test("stripped on independentFork, drawingSetupOf, portable packages, and 3-way settings merges", async () => {
    const configured = makeModel("source-model", {
      ...DEFAULT_SETTINGS,
      unitSystem: "metric",
      branchApprovals: "none_including_merges",
      branchReviewRules: { autoSubmitBranches: ["agent/*", "Coord A"] },
    });

    for (const copy of [independentFork(configured, "fork"), drawingSetupOf(configured, "setup")]) {
      expect(branchReviewRulesOf(copy.settings)).toEqual({ autoSubmitBranches: [] });
      expect(copy.settings.unitSystem).toBe("metric");
    }

    // Portable native package strips on export and import
    const pkg = createPortableNativePackage({
      model: configured,
      source: { scope: "main", label: "Portable test", revision: configured.revision },
      exportedAt: "2026-12-30T00:00:00.000Z",
    });
    expect(branchApprovalsOf(pkg.model.settings)).toBe(DEFAULT_BRANCH_APPROVALS);
    expect(branchReviewRulesOf(pkg.model.settings)).toEqual({ autoSubmitBranches: [] });
    const parsed = await readPortableNativePackage(serializePortableNativePackage(pkg));
    expect(parsed).toMatchObject({ ok: true });
    if (parsed.ok) {
      expect(branchApprovalsOf(parsed.model.settings)).toBe(DEFAULT_BRANCH_APPROVALS);
      expect(branchReviewRulesOf(parsed.model.settings)).toEqual({ autoSubmitBranches: [] });
    }

    // Three-way merge on Main never lets a stale branch snapshot carry or restore review rules
    const baseSettings = { ...DEFAULT_SETTINGS, branchReviewRules: { autoSubmitBranches: ["agent/*"] } };
    const mainRevoked = { ...DEFAULT_SETTINGS, branchReviewRules: { autoSubmitBranches: [] } };
    const branchSnapshot = { ...DEFAULT_SETTINGS, branchReviewRules: { autoSubmitBranches: ["agent/*", "extra-*"] } };
    const merged = threeWayMergeSettings(baseSettings, mainRevoked, branchSnapshot);
    expect(merged.conflict).toBeNull();
    expect(merged.nextSettings).toBeNull();
    expect(branchReviewRulesOf(merged.nextSettings ?? mainRevoked)).toEqual({ autoSubmitBranches: [] });
  });
});
