// SPDX-License-Identifier: Apache-2.0
/**
 * Independent, manager-controlled branch review submission rule (#4417).
 *
 * Read from Main's settings and set on Main by a model manager via
 * `set_branch_review_rules`. Completely independent of `branchApprovals`
 * (unattended edits): allowing unattended edits does not auto-submit reviews,
 * and allowing automatic review submission/updates does not allow unattended
 * edits or merge approval/landing.
 *
 * Unconfigured models have an empty `autoSubmitBranches` list, preserving the
 * existing default (every review submission asks for confirmation).
 */

/** Maximum number of source branch names or patterns a model may store. */
export const MAX_BRANCH_REVIEW_PATTERNS = 50;

/** Maximum length of one source branch name or glob pattern. */
export const MAX_BRANCH_REVIEW_PATTERN_LENGTH = 80;

/**
 * Which open development branches may submit and update merge reviews
 * automatically without a separate confirmation (#4417).
 */
export interface BranchReviewRules {
  /**
   * Source branch names or glob patterns (`*` matches zero or more characters;
   * `?` matches one character; matched case-insensitively against the branch
   * name, never matching `"main"`). Empty: every submission asks (default).
   */
  readonly autoSubmitBranches: readonly string[];
}

/** Existing and new models ask before submitting or updating a review until a manager configures Main. */
export const DEFAULT_BRANCH_REVIEW_RULES: BranchReviewRules = {
  autoSubmitBranches: [],
};

/** Why `set_branch_review_rules` is refused on a branch: the rule belongs to Main and its owner. */
export const BRANCH_REVIEW_RULES_ON_MAIN_ONLY =
  "The branch review submission rule is set on Main by the model's owner, not on a branch. Switch to Main to change it.";

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates one source branch name or pattern. Rejects empty strings, control
 * characters, overly long values, and literal `"main"` (Main is never a source
 * branch for a review).
 */
export function validateBranchReviewPattern(
  raw: unknown,
): { readonly ok: true; readonly pattern: string } | { readonly ok: false; readonly message: string } {
  if (typeof raw !== "string") {
    return { ok: false, message: "Each branch review pattern must be a non-empty string." };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Branch review patterns must not be empty." };
  }
  if (trimmed.length > MAX_BRANCH_REVIEW_PATTERN_LENGTH) {
    return {
      ok: false,
      message: `Each branch review pattern must be at most ${MAX_BRANCH_REVIEW_PATTERN_LENGTH} characters (got ${trimmed.length}).`,
    };
  }
  if (hasControlCharacters(trimmed)) {
    return { ok: false, message: "Branch review patterns must not contain control characters." };
  }
  if (trimmed.toLowerCase() === "main") {
    return {
      ok: false,
      message: 'Main cannot be matched by a branch review submission rule. Name an open development branch or pattern (for example "agent/*" or "option-*").',
    };
  }
  // Collapse consecutive `*` wildcards so normalized patterns stay concise and canonical.
  const collapsed = trimmed.replace(/\*{2,}/g, "*");
  return { ok: true, pattern: collapsed };
}

/**
 * Validates and canonicalizes a list of branch names or glob patterns: trims,
 * collapses consecutive `*`, and deduplicates case-insensitively while keeping
 * first-seen order and casing.
 */
export function normalizeBranchReviewPatterns(
  raw: readonly unknown[],
): { readonly ok: true; readonly patterns: readonly string[] } | { readonly ok: false; readonly message: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, message: "autoSubmitBranches must be an array of branch names or patterns." };
  }
  if (raw.length > MAX_BRANCH_REVIEW_PATTERNS) {
    return {
      ok: false,
      message: `At most ${MAX_BRANCH_REVIEW_PATTERNS} branch review patterns are allowed (got ${raw.length}).`,
    };
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const checked = validateBranchReviewPattern(entry);
    if (!checked.ok) return checked;
    const key = checked.pattern.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(checked.pattern);
    }
  }
  return { ok: true, patterns: out };
}

/**
 * Linear-time wildcard matcher (`*` = 0+ chars, `?` = 1 char), case-insensitive
 * on trimmed strings. Never uses backtracking regexes.
 */
export function matchBranchPattern(branchName: string, pattern: string): boolean {
  const text = branchName.trim().toLowerCase();
  const pat = pattern.trim().toLowerCase();
  if (!text || !pat) return false;
  let ti = 0;
  let pi = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (ti < text.length) {
    if (pi < pat.length && (pat[pi] === "?" || pat[pi] === text[ti])) {
      ti += 1;
      pi += 1;
    } else if (pi < pat.length && pat[pi] === "*") {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < pat.length && pat[pi] === "*") {
    pi += 1;
  }
  return pi === pat.length;
}

/**
 * Whether `branchName` matches Main's branch review submission rule.
 * Always returns `false` for blank names, `"main"` (case-insensitive), or an
 * unconfigured/empty rule. Callers must still verify that the branch is an
 * open development branch (never a private/external copy) and check access to
 * both source and target branches.
 */
export function branchNameMatchesReviewRules(
  branchName: string,
  rules: BranchReviewRules | undefined,
): boolean {
  const trimmed = branchName.trim();
  if (!trimmed || trimmed.toLowerCase() === "main") return false;
  const patterns = rules?.autoSubmitBranches;
  if (!patterns || patterns.length === 0) return false;
  for (const pattern of patterns) {
    if (matchBranchPattern(trimmed, pattern)) return true;
  }
  return false;
}

/** Sanitizes a stored `branchReviewRules` value from persisted settings. */
export function readBranchReviewRules(raw: unknown): BranchReviewRules | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const list = (raw as { autoSubmitBranches?: unknown }).autoSubmitBranches;
  if (!Array.isArray(list)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (out.length >= MAX_BRANCH_REVIEW_PATTERNS) break;
    const checked = validateBranchReviewPattern(entry);
    if (!checked.ok) continue;
    const key = checked.pattern.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(checked.pattern);
    }
  }
  return { autoSubmitBranches: out };
}

/** The branch review submission rule in force on a model, read from its Main settings. */
export function branchReviewRulesOf(
  settings: { readonly branchReviewRules?: BranchReviewRules } | undefined,
): BranchReviewRules {
  return settings?.branchReviewRules
    ? { autoSubmitBranches: [...settings.branchReviewRules.autoSubmitBranches] }
    : DEFAULT_BRANCH_REVIEW_RULES;
}

/** Whether two branch review rules match the exact same normalized pattern set (case-insensitively, order-sensitive for display clarity). */
export function sameBranchReviewRules(
  a: BranchReviewRules | undefined,
  b: BranchReviewRules | undefined,
): boolean {
  const la = branchReviewRulesOf(a ? { branchReviewRules: a } : undefined).autoSubmitBranches;
  const lb = branchReviewRulesOf(b ? { branchReviewRules: b } : undefined).autoSubmitBranches;
  if (la.length !== lb.length) return false;
  for (let i = 0; i < la.length; i += 1) {
    if ((la[i] ?? "").toLowerCase() !== (lb[i] ?? "").toLowerCase()) return false;
  }
  return true;
}

/** Human-readable description of a branch review rule. */
export function branchReviewRulesWords(rules: BranchReviewRules): string {
  const patterns = rules.autoSubmitBranches;
  if (patterns.length === 0) {
    return "require confirmation before submitting or updating any branch review";
  }
  const shown = patterns.slice(0, 5).map((p) => `"${p}"`).join(", ");
  const more = patterns.length > 5 ? `, and ${patterns.length - 5} more` : "";
  return `allow automatic review submissions and updates for branches matching ${shown}${more}`;
}
